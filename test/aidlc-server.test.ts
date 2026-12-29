import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { installFakeAidlc } from "./fake-aidlc.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

const execFileAsync = promisify(execFile);

test("AI-DLC server API covers catalog, preview, apply, repo commit, managed automations, sync, legacy wipe, suggest, launch-prompt, and handoff", { timeout: 120_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-aidlc-srv-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const bin = await mkdtemp(path.join(root, "bin-"));
  await installFakeAidlc(bin);
  const server = await startDevNode(environment, node, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  t.after(async () => {
    try { await stopDevNode(server); }
    finally { await rm(root, { recursive: true, force: true }); }
  });

  const session = await signIn(environment, node);

  // 1. Catalog returns roles, work types, modules, recommended config
  const catalogRes = await api<{
    roles: Array<{ id: string }>;
    workTypes: Array<{ id: string }>;
    modules: Array<{ id: string }>;
    recommended: Record<string, unknown>;
  }>(node, session, "GET", "/aidlc/catalog");
  assert.equal(catalogRes.status, 200);
  assert.ok(catalogRes.body.roles.length >= 6);
  assert.ok(catalogRes.body.workTypes.some((item) => item.id === "auto"));
  assert.equal(catalogRes.body.modules.length, 5);

  // 2. Pick a seeded project and initialize git + seed legacy AI-DLC files
  const projectsRes = await api<{ projects: Array<{ id: string; name: string; path: string; aidlcEnabled?: boolean }> }>(node, session, "GET", "/projects");
  assert.equal(projectsRes.status, 200);
  const project = projectsRes.body.projects[0];
  assert.equal(project.aidlcEnabled, false);

  await execFileAsync("git", ["init", "-b", "main"], { cwd: project.path });
  await execFileAsync("git", ["config", "user.email", "test@example.test"], { cwd: project.path });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: project.path });
  await writeFile(path.join(project.path, ".aidlc-version"), "2.5.64\n", "utf8");
  await mkdir(path.join(project.path, "aidlc-docs"), { recursive: true });
  await writeFile(path.join(project.path, "aidlc-docs", "aidlc-state.md"), "legacy", "utf8");
  await execFileAsync("git", ["add", "."], { cwd: project.path });
  await execFileAsync("git", ["commit", "-m", "chore: seed legacy"], { cwd: project.path });

  // 3. GET project AI-DLC detects legacy files
  const statusBefore = await api<{ enabled: boolean; legacyDetected: boolean; legacyPaths: string[] }>(
    node, session, "GET", `/projects/${encodeURIComponent(project.id)}/aidlc`,
  );
  assert.equal(statusBefore.status, 200);
  assert.equal(statusBefore.body.enabled, false);
  assert.equal(statusBefore.body.legacyDetected, true);
  assert.ok(statusBefore.body.legacyPaths.includes(".aidlc-version"));

  // The wizard is told which server a GitLab account signs in to, and nothing else from it.
  const made = await api<{ account: { id: string } }>(node, session, "POST", "/secrets/accounts", { label: "Company GitLab", provider: "gitlab", replicate: false, variables: [{ name: "GITLAB_URL", kind: "value", value: "https://git.acme.test/gitlab/" }, { name: "GITLAB_TOKEN", kind: "value", value: "fake-gitlab-value" }] });
  const withServer = await api<{ gitlabServers: Record<string, string> }>(node, session, "GET", `/projects/${encodeURIComponent(project.id)}/aidlc`);
  assert.deepEqual(withServer.body.gitlabServers, { [made.body.account.id]: "https://git.acme.test/gitlab" });
  assert.ok(!JSON.stringify(withServer.body).includes("fake-gitlab-value"));

  // 4. Preview returns files to write & legacy paths to delete
  const previewRes = await api<{ filesToWrite: Array<{ path: string }>; pathsToDelete: string[]; automationsCount: number }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/preview`,
    { config: catalogRes.body.recommended, replaceLegacy: true },
  );
  assert.equal(previewRes.status, 200);
  assert.ok(previewRes.body.filesToWrite.some((file) => file.path === ".aidlc/config.json"));
  assert.ok(previewRes.body.pathsToDelete.includes(".aidlc-version"));
  assert.equal(previewRes.body.automationsCount, 5);

  // The plan lists what saving would create, and creates none of it.
  interface Plan { missing: string | null; files: { write: string[] }; automations: { save: Array<{ slotKey: string; changes: string[] | null }>; remove: unknown[] }; webhooks: { create: unknown[]; remove: unknown[]; manual: unknown[] } }
  const planOf = async (body: object) => (await api<Plan>(node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/plan`, body)).body;
  const wanted = { config: catalogRes.body.recommended, bindings: { repoSlug: "example/demo" }, connect: true };
  const planned = await planOf(wanted);
  assert.equal(planned.automations.save.length, 5);
  assert.ok(planned.automations.save.every((item) => item.changes === null));
  assert.ok(planned.files.write.includes(".aidlc/config.json"));
  assert.ok(planned.webhooks.manual.length > 0, "without an account every webhook is the person's to add");
  assert.deepEqual(planned.webhooks.create, []);
  assert.deepEqual((await api<{ automations: unknown[] }>(node, session, "GET", "/automations")).body.automations, []);

  // Local only commits what conversations need and makes no automation; the full setup below can follow it.
  const onlyHere = { config: catalogRes.body.recommended, bindings: { repoSlug: "example/demo", automate: false }, connect: true };
  const localPlan = await planOf(onlyHere);
  assert.deepEqual([localPlan.automations.save, localPlan.webhooks.create, localPlan.webhooks.manual], [[], [], []]);
  assert.ok(!localPlan.files.write.some((file) => file.startsWith(".github/")));
  const local = await api<{ repo: { committed: boolean; writtenPaths: string[] }; managedAutomations: unknown[]; bindings: { automate: boolean } }>(node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/apply`, { ...onlyHere, commit: true });
  assert.equal(local.status, 200);
  assert.equal(local.body.repo.committed, true);
  assert.ok(local.body.repo.writtenPaths.includes(".aidlc/config.json"));
  assert.ok(!local.body.repo.writtenPaths.some((file) => file.startsWith(".github/")));
  assert.deepEqual([local.body.bindings.automate, local.body.managedAutomations], [false, []]);
  assert.deepEqual((await api<{ automations: unknown[] }>(node, session, "GET", "/automations")).body.automations, []);
  const localPrompt = await api<{ prompt: string }>(node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/launch-prompt`, { workType: "auto", roles: "auto", initialSpecs: "Add a help modal" });
  assert.match(localPrompt.body.prompt, /build it here on this machine/);
  assert.doesNotMatch(localPrompt.body.prompt, /Hand off to automation/);

  const applyRes = await api<{
    enabled: boolean;
    repo: { committed: boolean; commitSha: string | null; deletedPaths: string[]; writtenPaths: string[] };
    reconcile: { createdCount: number; updatedCount: number; deletedCount: number };
    connections: Array<{ slotKey: string; places: Array<{ connected: boolean }>; address: string | null }>;
    managedAutomations: Array<{ slotKey: string; webhook: { enabled: boolean } }>;
  }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/apply`,
    {
      config: catalogRes.body.recommended,
      bindings: { repoSlug: "example/demo", implementerAccountId: null, reviewerAccountId: null, tasksAccountId: null, notificationsAccountId: null, engine: null },
      replaceLegacy: true,
      commit: true,
    },
  );
  assert.equal(applyRes.status, 200);
  assert.equal(applyRes.body.enabled, true);
  assert.equal(applyRes.body.repo.committed, true);
  assert.ok(applyRes.body.repo.commitSha);
  assert.ok(applyRes.body.repo.deletedPaths.includes(".aidlc-version"));
  assert.equal(applyRes.body.reconcile.createdCount, 5);
  assert.equal(applyRes.body.managedAutomations.length, 5);

  // GitHub's test call carries the address itself, so it is answered and starts nothing; HEAD is Trello's test.
  const address = applyRes.body.connections[0].address!;
  const ping = await fetch(address, { method: "POST", headers: { "content-type": "application/json", "x-github-event": "ping" }, body: JSON.stringify({ hook: { config: { url: address } } }) });
  assert.equal(ping.status, 200);
  const called = await api<{ automations: Array<{ name: string; receivedCount: number }> }>(node, session, "GET", "/automations");
  assert.deepEqual(called.body.automations.filter((item) => item.receivedCount > 0), []);

  // A half-filled notification channel is reported while looking, and refused when saving.
  const unfinished = { config: catalogRes.body.recommended, bindings: { notifications: { channel: "ntfy", serviceId: null, destination: "" } } };
  const looked = await api<{ missing: string | null; automations: unknown[] }>(node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/preview`, unfinished);
  assert.equal(looked.status, 200);
  assert.match(looked.body.missing!, /choose the ntfy server and a topic/);
  assert.ok(looked.body.automations.length > 0);
  const saved = await api(node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/apply`, unfinished);
  assert.equal(saved.status, 400);

  // Project list now reports aidlcEnabled: true
  // Planning the same settings again finds nothing to change: the plan and the save decide alike.
  const again = await planOf({ config: catalogRes.body.recommended, bindings: { repoSlug: "example/demo" }, connect: true });
  assert.deepEqual(again.automations.save.map((item) => item.changes), [[], [], [], [], []]);
  assert.deepEqual([again.automations.remove, again.webhooks.create, again.webhooks.remove, again.webhooks.manual], [[], [], [], []]);

  const projectsAfter = await api<{ projects: Array<{ id: string; aidlcEnabled?: boolean }> }>(node, session, "GET", "/projects");
  assert.equal(projectsAfter.body.projects.find((item) => item.id === project.id)?.aidlcEnabled, true);

  // 6. Manual edit to .aidlc/config.json + saving it updates managed automations cleanly
  const configPath = path.join(project.path, ".aidlc", "config.json");
  const edited = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown> & { modules: Record<string, { enabled: boolean }> };
  edited.modules.selfHealing.enabled = false;
  edited.modules.incidentIntake.enabled = true;
  await writeFile(configPath, JSON.stringify(edited, null, 2), "utf8");

  const syncRes = await api<{ reconcile: { createdCount: number; deletedCount: number }; managedAutomations: Array<{ slotKey: string }> }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/apply`,
    { config: (await api<{ config: object }>(node, session, "GET", `/projects/${encodeURIComponent(project.id)}/aidlc`)).body.config },
  );
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.body.reconcile.createdCount, 1);
  assert.equal(syncRes.body.reconcile.deletedCount, 2);
  assert.ok(syncRes.body.managedAutomations.some((item) => item.slotKey === "incident.error_intake"));

  // 7. Auto-suggest and launch prompt
  const suggestRes = await api<{ workType: string; roles: string[]; reason: string }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/suggest`,
    { initialSpecs: "Fix broken login redirect bug on Safari" },
  );
  assert.equal(suggestRes.status, 200);
  assert.equal(suggestRes.body.workType, "bugfix");

  const promptRes = await api<{ prompt: string }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/launch-prompt`,
    { workType: "auto", roles: "auto", initialSpecs: "Add keyboard shortcut help modal" },
  );
  assert.equal(promptRes.status, 200);
  assert.match(promptRes.body.prompt, /awslabs\/aidlc-workflows/);
  assert.match(promptRes.body.prompt, /Implement locally/i);

  // 8. Handoff payload packaging + path traversal 400
  await mkdir(path.join(project.path, ".aidlc", "intents", "demo"), { recursive: true });
  await writeFile(path.join(project.path, ".aidlc", "intents", "demo", "spec.md"), "# Spec\nDetails here.\n", "utf8");

  const handoffRes = await api<{ payload: { title: string; labels: string[]; comments: string[] } }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/handoff`,
    {
      title: "Keyboard shortcut modal",
      summary: "Planned modal spec",
      workType: "feature",
      roles: ["tech_lead", "qa_reviewer"],
      artifactPaths: [".aidlc/intents/demo/spec.md"],
    },
  );
  assert.equal(handoffRes.status, 200);
  assert.ok(handoffRes.body.payload.labels.includes("aidlc-handoff"));
  assert.equal(handoffRes.body.payload.comments.length, 1);

  const pocHandoff = await api<{ error: string }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/handoff`,
    { title: "Claims demo", summary: "Customer demo", workType: "poc", roles: ["designer"] },
  );
  assert.equal(pocHandoff.status, 400, "a PoC is never handed to the delivery automations");

  const traversalRes = await api<{ error: string }>(
    node, session, "POST", `/projects/${encodeURIComponent(project.id)}/aidlc/handoff`,
    {
      title: "Escape",
      summary: "Bad",
      workType: "bugfix",
      roles: ["tech_lead"],
      artifactPaths: ["../../etc/passwd"],
    },
  );
  assert.equal(traversalRes.status, 400);

  // 9. AWS's framework: its files are no leftovers once the project is set up, and a pin runs in the background
  const configured = await api<{ enabled: boolean; legacyDetected: boolean }>(node, session, "GET", `/projects/${encodeURIComponent(project.id)}/aidlc`);
  assert.deepEqual([configured.body.enabled, configured.body.legacyDetected], [true, false]);
  const framework = `/projects/${encodeURIComponent(project.id)}/aidlc/framework`;
  type Framework = { working?: boolean; installed: string; latest: string; pinned: string | null; outcome: { ok: boolean } | null };
  const settled = async () => {
    for (;;) {
      const { body } = await api<Framework>(node, session, "GET", framework);
      if (!body.working) return body;
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  };
  const before = await settled();
  assert.deepEqual([before.installed, before.latest, before.pinned], ["2.11.5", "2.12.0", null]);
  assert.equal((await api(node, session, "POST", framework, { action: "pin", version: "2.9; rm" })).status, 400);
  assert.equal((await api(node, session, "POST", framework, { action: "pin", version: "2.9.0" })).status, 202);
  const pinned = await settled();
  assert.deepEqual([pinned.pinned, pinned.outcome?.ok], ["2.9.0", true]);
  assert.equal((await api(node, session, "POST", framework, { action: "update" })).status, 202);
  assert.equal((await settled()).installed, "2.12.0");

  // 10. A project that is at GitLab is offered GitLab for its code and tasks
  const other = projectsRes.body.projects[1];
  await execFileAsync("git", ["init", "-q"], { cwd: other.path });
  await execFileAsync("git", ["remote", "add", "origin", "https://git.acme.test/gitlab/team/app.git"], { cwd: other.path });
  const first = await api<{ config: { connections: { code: { provider: string }; tasks: { provider: string } } } }>(node, session, "GET", `/projects/${encodeURIComponent(other.id)}/aidlc`);
  assert.deepEqual([first.body.config.connections.code.provider, first.body.config.connections.tasks.provider], ["gitlab", "gitlab"]);
});
