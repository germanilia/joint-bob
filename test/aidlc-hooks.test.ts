import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { aidlcProjectBindingsSchema, listManagedAidlcAutomations, reconcileProjectAidlcAutomations, setProjectAidlcBindings, type AidlcAutomationCommands, type AidlcProjectBindings } from "../src/aidlc/automations.js";
import { aidlcConfigSchema, recommendedAidlcConfig, type AidlcConfig } from "../src/aidlc/schema.js";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { addProject } from "../src/store.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { updateClusterNode } from "../src/cluster.js";
import { saveSecretAccount, setScopeSecretAccounts } from "../src/secrets.js";
import { connectAutomation, connectSavedAutomations, removeHooks, repositoryOf } from "../src/server/aidlc-hooks.js";
import { createAutomation, deleteWebhook, regenerateWebhookSecret, updateAutomation } from "../src/webhooks.js";

test("a repository is read from any kind of Git address", () => {
  assert.equal(repositoryOf("https://github.com/acme/app.git"), "acme/app");
  assert.equal(repositoryOf("git@gitlab.com:group/sub/app.git"), "group/sub/app");
  assert.equal(repositoryOf("https://token@gitlab.example.com/group/app/"), "group/app");
});

test("webhooks are created for the right events, remembered, and only those are removed", async (t) => {
  const db: DatabaseSync = await clusterV2Database();
  await updateClusterNode("Test", "https://bob.example.com");
  const project = await addProject("Hooks", await mkdtemp(path.join(os.tmpdir(), "aidlc-hooks-")), { writeInstructions: false });
  const gitlab = await saveSecretAccount({ label: "GitLab", provider: "gitlab", replicate: false, variables: [{ name: "GITLAB_URL", kind: "value", value: "https://gitlab.example.com" }, { name: "GITLAB_TOKEN", kind: "value", value: "fake-token" }] });
  const github = await saveSecretAccount({ label: "GitHub", provider: "github", replicate: false, variables: [{ name: "GH_TOKEN", kind: "value", value: "fake-github" }] });
  await setScopeSecretAccounts("project", project.id, [gitlab.id, github.id]);

  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }> = [];
  let answer = 201;
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method!, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(init.method === "DELETE" ? null : JSON.stringify({ id: 40 + calls.length }), { status: init.method === "DELETE" ? 204 : answer });
  }) as typeof fetch;

  const config = aidlcConfigSchema.parse({ ...recommendedAidlcConfig(), connections: { code: { provider: "gitlab" }, tasks: { provider: "github", location: "acme/tasks" } } });
  const bindings = aidlcProjectBindingsSchema.parse({ repoSlug: "group/app", implementerAccountId: gitlab.id, tasksAccountId: github.id });
  const removed: string[] = [];
  const commands: AidlcAutomationCommands = {
    async create(input) { const saved = createAutomation(db, input, { ownerNodeId: "n", engine: "pi" }); return { id: saved.webhook.id, secret: saved.secret }; },
    async update(id, input) { return { secret: updateAutomation(db, id, input, { ownerNodeId: "n", engine: "pi" }).secret }; },
    async remove(id) { deleteWebhook(db, id); },
    async disconnect(hooks) { removed.push(...await removeHooks(project, hooks)); },
  };
  const { automations } = await reconcileProjectAidlcAutomations(db, project, config, commands);
  const implementer = { slotKey: "core.issue_implementer" as const, webhookId: automations.find((item) => item.slotKey === "core.issue_implementer")!.webhookId };
  const hooksOf = () => listManagedAidlcAutomations(db, project.id).find((item) => item.webhookId === implementer.webhookId)!.hooks;

  const connected = await connectAutomation(project, config, bindings, implementer, "SECRET", true);
  assert.deepEqual(connected.places.map((place) => place.connected), [true, true]);
  assert.equal(connected.address, null, "an address with nothing left to do is not shown");
  assert.equal(calls[0].url, "https://api.github.com/repos/acme/tasks/hooks");
  assert.deepEqual(calls[0].body!.events, ["issues", "issue_comment"]);
  assert.equal((calls[0].body!.config as { url: string }).url, "https://bob.example.com/hooks/SECRET");
  assert.equal(calls[1].url, "https://gitlab.example.com/api/v4/projects/group%2Fapp/hooks");
  assert.deepEqual([calls[1].body!.note_events, calls[1].body!.push_events, calls[1].headers["PRIVATE-TOKEN"]], [true, false, "fake-token"]);
  assert.deepEqual(hooksOf().map((hook) => hook.id), [41, 42]);

  assert.deepEqual(await removeHooks(project, hooksOf()), []);
  assert.deepEqual(calls.slice(2).map((call) => `${call.method} ${call.url}`), ["DELETE https://api.github.com/repos/acme/tasks/hooks/41", "DELETE https://gitlab.example.com/api/v4/projects/group%2Fapp/hooks/42"]);

  // Without the right the person gets the reason and the address, and nothing is remembered.
  answer = 404;
  const refused = await connectAutomation(project, config, bindings, implementer, "SECRET", true);
  assert.match(refused.places[0].problem!, /admin access to the repository/);
  assert.equal(refused.address, "https://bob.example.com/hooks/SECRET");
  assert.deepEqual(hooksOf(), []);

  // Nobody asked for it: no call leaves this machine.
  const count = calls.length;
  await connectAutomation(project, config, bindings, implementer, "SECRET", false);
  assert.equal(calls.length, count);

  // A machine only reachable on a private network says so instead of creating a webhook that never arrives.
  await updateClusterNode("Test", "https://bob.tail1234.ts.net");
  const unreachable = await connectAutomation(project, config, bindings, implementer, "SECRET", true);
  assert.match(unreachable.places[0].problem!, /no public address/);
  assert.equal(calls.length, count);

  // Saving again: an address stays while the places it was given to stay, however they were connected.
  await updateClusterNode("Test", "https://bob.example.com");
  answer = 201;
  const save = async (nextConfig: AidlcConfig, nextBindings: AidlcProjectBindings, create = true) => {
    setProjectAidlcBindings(db, project.id, nextBindings);
    const reconciled = await reconcileProjectAidlcAutomations(db, project, nextConfig, commands);
    calls.length = 0;
    const result = await connectSavedAutomations(project, nextConfig, nextBindings, reconciled, create, { disconnect: commands.disconnect, async regenerate(id) { return regenerateWebhookSecret(db, id).secret; } });
    return { slots: result.connections.map((item) => item.slotKey).sort(), failed: result.failed, methods: calls.map((call) => call.method) };
  };
  await save(config, bindings);
  assert.deepEqual(await save(config, bindings), { slots: [], failed: [], methods: [] });
  assert.deepEqual((await save(config, { ...bindings, tasksAccountId: null })).slots, [], "another account does not change an address");
  const moved = await save(config, { ...bindings, repoSlug: "group/other" });
  assert.deepEqual(moved.slots, ["core.issue_implementer", "core.pr_reviewer", "self_healing.pipeline_fixer"]);
  assert.ok(moved.methods.includes("DELETE") && moved.methods.includes("POST"));

  // The task tool moves inside the same repository: the implementer has to listen for tasks there too.
  const jira = aidlcConfigSchema.parse({ ...config, connections: { code: { provider: "github" }, tasks: { provider: "jira", location: "APP" } } });
  const onGithub = { ...bindings, repoSlug: "acme/app", implementerAccountId: github.id };
  await save(jira, onGithub);
  const issues = aidlcConfigSchema.parse({ ...jira, connections: { code: { provider: "github" }, tasks: { provider: "github" } } });
  assert.deepEqual((await save(issues, onGithub)).slots, ["core.issue_implementer"]);
  assert.deepEqual(calls.filter((call) => call.method === "POST").map((call) => call.body!.events), [["issues", "issue_comment", "pull_request_review", "pull_request_review_comment"]]);
  // Without "create them for me" the address is handed over and no webhook is made.
  const handed = await save(jira, onGithub, false);
  assert.deepEqual([handed.slots, handed.methods], [["core.issue_implementer"], ["DELETE"]]);
  assert.deepEqual(removed, []);
});
