import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { automationChanges, aidlcProjectBindingsSchema, listManagedAidlcAutomations, reconcileProjectAidlcAutomations, setProjectAidlcBindings, type AidlcAutomationCommands, type AidlcProjectBindings } from "../src/aidlc/automations.js";
import { aidlcConfigSchema, recommendedAidlcConfig, type AidlcConfig } from "../src/aidlc/schema.js";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { addProject } from "../src/store.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { updateClusterNode } from "../src/cluster.js";
import { saveSecretAccount, setScopeSecretAccounts } from "../src/secrets.js";
import { webhookPermission } from "../src/server/aidlc-permissions.js";
import { connectAutomation, connectSavedAutomations, planWebhooks, removeHooks, repositoryOf, serverProblems, whyNotConnectable } from "../src/server/aidlc-hooks.js";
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

  // On a private network github.com cannot call this machine, while a GitLab of one's own may share that network.
  await updateClusterNode("Test", "https://bob.tail1234.ts.net");
  const privately = await connectAutomation(project, config, bindings, implementer, "SECRET", true);
  assert.match(privately.places[0].problem!, /no public address/);
  assert.deepEqual(calls.slice(count).map((call) => call.url), ["https://gitlab.example.com/api/v4/projects/group%2Fapp/hooks"]);
  assert.equal(calls[count].body!.url, "https://bob.tail1234.ts.net/hooks/SECRET");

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

test("the right to create a webhook is known beforehand, by reading only", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const methods: string[] = [];
  let answers: Record<string, { status?: number; body?: unknown; scopes?: string }> = {};
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    methods.push(init.method!);
    const answer = answers[String(url).replace("https://api.test/", "")];
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: answer.scopes === undefined ? {} : { "x-oauth-scopes": answer.scopes } });
  }) as typeof fetch;
  const ask = (provider: "github" | "gitlab", path: string) => webhookPermission({ provider, repository: "acme/app", url: `https://api.test/${path}`, headers: {} });
  const admin = { permissions: { admin: true }, private: true };
  const github = async (next: typeof answers) => { answers = next; return ask("github", "repos/acme/app"); };

  assert.equal((await github({ "repos/acme/app": { body: admin, scopes: "repo, workflow" } })).allowed, true);
  assert.match((await github({ "repos/acme/app": { body: admin, scopes: "read:user" } })).reason, /scope/);
  assert.match((await github({ "repos/acme/app": { body: { permissions: { admin: false } }, scopes: "repo" } })).reason, /not an admin/);
  assert.match((await github({ "repos/acme/app": { status: 401 } })).reason, /not valid/);
  // A fine-grained token names no scopes: no access is certain, write access is not.
  assert.equal((await github({ "repos/acme/app": { body: admin }, "repos/acme/app/hooks": { status: 403 } })).allowed, false);
  assert.equal((await github({ "repos/acme/app": { body: admin }, "repos/acme/app/hooks": {} })).allowed, null);
  assert.equal((await github({ "repos/acme/app": { status: 502 } })).allowed, null);

  const gitlab = async (next: typeof answers) => { answers = next; return ask("gitlab", "api/v4/projects/acme%2Fapp"); };
  const hooks = "api/v4/projects/acme%2Fapp/hooks", self = "api/v4/personal_access_tokens/self";
  assert.equal((await gitlab({ [hooks]: {}, [self]: { body: { scopes: ["api"] } } })).allowed, true);
  assert.match((await gitlab({ [hooks]: {}, [self]: { body: { scopes: ["read_api"] } } })).reason, /api scope/);
  assert.match((await gitlab({ [hooks]: { status: 403 } })).reason, /Maintainer/);
  assert.deepEqual([...new Set(methods)], ["GET"]);
});

test("the plan says which webhooks a save creates, removes and cannot create, and changes nothing", async (t) => {
  const db: DatabaseSync = await clusterV2Database();
  await updateClusterNode("Test", "https://bob.example.com");
  const project = await addProject("Planned", await mkdtemp(path.join(os.tmpdir(), "aidlc-plan-")), { writeInstructions: false });
  const github = await saveSecretAccount({ label: "Planner", provider: "github", replicate: false, variables: [{ name: "GH_TOKEN", kind: "value", value: "fake-plan" }] });
  await setScopeSecretAccounts("project", project.id, [github.id]);
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const methods: string[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    methods.push(init.method!);
    return new Response(JSON.stringify({ permissions: { admin: false }, private: true }), { status: 200 });
  }) as typeof fetch;

  const config = recommendedAidlcConfig();
  const bindings = aidlcProjectBindingsSchema.parse({ repoSlug: "acme/app", implementerAccountId: github.id });
  const changes = automationChanges(db, project, config, bindings);
  const plan = await planWebhooks(project, config, bindings, changes, true);
  assert.deepEqual(plan.create.map((hook) => hook.slotKey).sort(), ["core.issue_implementer", "core.pr_reviewer", "self_healing.pipeline_fixer"]);
  assert.ok(plan.create.every((hook) => hook.permission.allowed === false && /not an admin/.test(hook.permission.reason)));
  assert.equal(methods.length, 1, "one account and repository are asked about once");
  assert.match((await whyNotConnectable(project, config, bindings, "core.pr_reviewer"))!, /acme\/app: the account is not an admin/);
  const unticked = await planWebhooks(project, config, bindings, changes, false);
  assert.deepEqual(unticked.create, []);
  assert.ok(unticked.manual.every((item) => item.problem === "You chose to add webhooks yourself"));
  assert.deepEqual([...new Set(methods)], ["GET"]);
  assert.equal(listManagedAidlcAutomations(db, project.id).length, 0);
});

test("a GitLab of one's own: its path, its certificate, its refusals and a wrong account", async (t) => {
  assert.equal(repositoryOf("https://git.acme.test/gitlab/group/app.git", "https://git.acme.test/gitlab"), "group/app");
  assert.equal(repositoryOf("git@git.acme.test:gitlab/app.git", "https://git.acme.test/gitlab"), "gitlab/app", "an SSH address has no server path");
  assert.equal(repositoryOf("group/app", "https://git.acme.test/gitlab"), "group/app");

  const db: DatabaseSync = await clusterV2Database();
  await updateClusterNode("Test", "https://bob.tail1234.ts.net");
  const project = await addProject("Own GitLab", await mkdtemp(path.join(os.tmpdir(), "aidlc-own-")), { writeInstructions: false });
  const account = (label: string, url: string) => saveSecretAccount({ label, provider: "gitlab", replicate: false, variables: [{ name: "GITLAB_URL", kind: "value", value: url }, { name: "GITLAB_TOKEN", kind: "value", value: "fake-own" }] });
  const own = await account("Own", "https://git.acme.test/gitlab/");
  const plain = await account("Plain", "http://git.acme.test");
  await setScopeSecretAccounts("project", project.id, [own.id]);
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let answer: (url: string, method: string) => Response = (url) => new Response(JSON.stringify(url.endsWith("/self") ? { scopes: ["api"] } : []), { status: 200 });
  const urls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { urls.push(String(url)); return answer(String(url), init.method!); }) as typeof fetch;

  const config = aidlcConfigSchema.parse({ ...recommendedAidlcConfig(), connections: { code: { provider: "gitlab" }, tasks: { provider: "gitlab" } } });
  const bindings = aidlcProjectBindingsSchema.parse({ repoSlug: "https://git.acme.test/gitlab/group/app", implementerAccountId: own.id });
  const plan = await planWebhooks(project, config, bindings, automationChanges(db, project, config, bindings), true);
  assert.equal(plan.create.length, 3);
  assert.ok(plan.create.every((hook) => hook.repository === "group/app" && hook.server === "https://git.acme.test/gitlab"));
  assert.ok(plan.create.every((hook) => hook.permission.allowed === true && hook.privately && hook.calls === "https://bob.tail1234.ts.net"));
  assert.ok(urls.includes("https://git.acme.test/gitlab/api/v4/projects/group%2Fapp/hooks"));

  assert.deepEqual(await serverProblems(project, config, bindings), []);
  assert.match((await serverProblems(project, config, { ...bindings, repoSlug: "https://gitlab.com/group/app" }))[0], /^https:\/\/gitlab\.com\/group\/app is on another server.*signs in to https:\/\/git\.acme\.test/);
  assert.match((await serverProblems(project, config, { ...bindings, implementerAccountId: plain.id }))[0], /must start with https/);

  answer = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } }); };
  assert.match((await whyNotConnectable(project, config, bindings, "core.pr_reviewer"))!, /does not accept the certificate of git\.acme\.test/);

  // GitLab refuses an address on its own network until an administrator allows it, and says so.
  answer = () => new Response(JSON.stringify({ error: "Invalid url given" }), { status: 422 });
  const created = createAutomation(db, automationChanges(db, project, config, bindings).save[0].input, { ownerNodeId: "n", engine: "pi" });
  const connected = await connectAutomation(project, config, bindings, { slotKey: "core.pr_reviewer", webhookId: created.webhook.id }, "SECRET", true);
  assert.match(connected.places[0].problem!, /Invalid url given.*Outbound requests/);
});

test("webhooks go to where each source is: another repository, another server, or beside the code", async (t) => {
  const db: DatabaseSync = await clusterV2Database();
  await updateClusterNode("Test", "https://bob.example.com");
  const project = await addProject("Spread", await mkdtemp(path.join(os.tmpdir(), "aidlc-spread-")), { writeInstructions: false });
  const gitlabAt = (label: string, url: string) => saveSecretAccount({ label, provider: "gitlab", replicate: false, variables: [{ name: "GITLAB_URL", kind: "value", value: url }, { name: "GITLAB_TOKEN", kind: "value", value: "fake" }] });
  const code = await gitlabAt("Code", "https://git.acme.test");
  const deploys = await gitlabAt("Deploys", "https://deploy.acme.test");
  await setScopeSecretAccounts("project", project.id, [code.id, deploys.id]);
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const asked = new Set<string>();
  globalThis.fetch = (async (url: string) => {
    asked.add(new URL(String(url)).hostname);
    return new Response(JSON.stringify({ permissions: { project_access: { access_level: 40 }, group_access: null } }), { status: 200 });
  }) as typeof fetch;

  const recommended = recommendedAidlcConfig();
  const modules = Object.fromEntries(Object.keys(recommended.modules).map((id) => [id, { enabled: true }]));
  const config = aidlcConfigSchema.parse({ ...recommended, modules, connections: { code: { provider: "gitlab" }, tasks: { provider: "gitlab" }, deployments: { provider: "gitlab", location: "ops/infra" }, errors: { provider: "grafana", location: "https://grafana.acme.test" } } });
  const bindings = aidlcProjectBindingsSchema.parse({ repoSlug: "shop/app", implementerAccountId: code.id, deploymentsAccountId: deploys.id });
  const plan = await planWebhooks(project, config, bindings, automationChanges(db, project, config, bindings), true);
  const hook = (slotKey: string) => plan.create.filter((item) => item.slotKey === slotKey).map((item) => [item.repository, item.accountId]);
  assert.deepEqual(hook("self_healing.pipeline_fixer"), [["shop/app", code.id]], "pipelines are beside the code until chosen otherwise");
  assert.deepEqual(hook("releases.notes"), [["ops/infra", deploys.id]]);
  assert.match(plan.manual.find((item) => item.slotKey === "incident.error_intake")!.place, /Grafana/);
  assert.deepEqual([...asked].sort(), ["deploy.acme.test", "git.acme.test"]);
});
