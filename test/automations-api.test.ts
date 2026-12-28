import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

const schedule = { frequency: "daily", hour: 9, minute: 15, weekday: 1, timezone: "UTC" };
type Item = { id: string; name: string; trigger: "webhook" | "schedule"; nextRun: number | null; enabled: boolean; lastRun: unknown; lastDelivery: unknown; context: string; ownerNodeId: string | null; hideFromHistory: boolean };

test("one automation is created, run, switched between a schedule and a webhook, given context and deleted through one API", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "automations-api-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    child = await startDevNode(environment, node);
    const session = await signIn(environment, node);
    const projectId = node.projects[0].id;
    const target = { kind: "project", projectId, engine: "claude" };
    const options = await api<{ harnesses: Array<{ id: string }> }>(node, session, "GET", "/automations/options");
    assert.equal(options.body.harnesses.some(harness => harness.id === "antigravity"), false);
    for (const trigger of ["schedule", "webhook"]) {
      const unavailable = await api(node, session, "POST", "/automations", { name: "Unavailable agent", target: { ...target, engine: "antigravity" }, context: "Check", trigger, ...(trigger === "schedule" ? { schedule } : {}) });
      assert.equal(unavailable.status, 400, JSON.stringify(unavailable.body));
    }

    const missingModel = await api(node, session, "POST", "/automations", { name: "Missing model", target, model: { provider: "claude", modelId: "nonexistent-model" }, trigger: "webhook" });
    assert.equal(missingModel.status, 400, JSON.stringify(missingModel.body));

    // AgentCore runs any harness, for either trigger; the setting is stored and listed.
    // Git is a prerequisite: a project without an origin cannot be saved to run there.
    const noGit = await api<{ error: string }>(node, session, "POST", "/automations", { name: "Cloud run", context: "Check", trigger: "webhook", executionTarget: "agentcore", target });
    assert.equal(noGit.status, 409, JSON.stringify(noGit.body));
    assert.match(noGit.body.error, /git project with an origin remote/);
    execFileSync("git", ["init", "-q"], { cwd: node.projects[0].path });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/owner/repo.git"], { cwd: node.projects[0].path });
    for (const trigger of ["schedule", "webhook"]) {
      const body = { name: "Cloud run", context: "Check", trigger, executionTarget: "agentcore", ...(trigger === "schedule" ? { schedule } : {}) };
      const cloud = await api<{ automation: Item & { executionTarget: string } }>(node, session, "POST", "/automations", { ...body, target });
      assert.equal(cloud.status, 201, JSON.stringify(cloud.body));
      assert.equal(cloud.body.automation.executionTarget, "agentcore");
      const removed = await fetch(`${node.url}/api/automations/${cloud.body.automation.id}`, { method: "DELETE", headers: { Cookie: session.cookie, "x-csrf-token": session.csrfToken } });
      assert.equal(removed.status, 204);
    }

    // A scheduled automation has no address and a next run.
    const created = await api<{ automation: Item; secret: string | null; bases: unknown[] }>(node, session, "POST", "/automations", { name: "Nightly check [date]", target, context: "Check the build", trigger: "schedule", schedule });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.secret, null);
    assert.equal(created.body.automation.trigger, "schedule");
    assert.equal(created.body.automation.ownerNodeId, node.nodeId);
    assert.ok((created.body.automation.nextRun ?? 0) > Date.now());
    const id = created.body.automation.id;
    const unavailableUpdate = await api(node, session, "PUT", `/automations/${id}`, { name: "Nightly check [date]", target: { ...target, engine: "antigravity" }, context: "Check the build", trigger: "schedule", schedule });
    assert.equal(unavailableUpdate.status, 400, JSON.stringify(unavailableUpdate.body));
    // A pool the creator does not have here (deleted, or the editor's own) is the person's to change, not a server error.
    const autoRespond = { harnessId: "claude", provider: "claude", modelId: "claude-sonnet-5-5", thinkingLevel: "default", instructions: "Reply", stopInstructions: "", maxResponses: 3 };
    for (const assignment of [{ providerPoolId: randomUUID() }, { autoRespond: { ...autoRespond, providerPoolId: randomUUID() } }]) {
      const missingPool = await api<{ error: string }>(node, session, "PUT", `/automations/${id}`, { name: "Nightly check [date]", target, context: "Check the build", trigger: "schedule", schedule, ...assignment });
      assert.equal(missingPool.status, 400, JSON.stringify(missingPool.body));
      assert.match(missingPool.body.error, /choose another pool/);
    }

    // A webhook automation has a secret address.
    const hook = await api<{ automation: Item; secret: string }>(node, session, "POST", "/automations", { name: "GitHub issues", target, context: "Triage it", trigger: "webhook" });
    assert.equal(hook.status, 201, JSON.stringify(hook.body));
    assert.match(hook.body.secret, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(hook.body.automation.nextRun, null);
    assert.equal((await fetch(`${node.url}/hooks/${hook.body.secret}`, { method: "POST", body: "{}" })).status, 202, "the webhook accepts a call");
    for (const secret of [hook.body.secret, "x".repeat(43)]) assert.equal((await fetch(`${node.url}/hooks/${secret}`, { method: "HEAD" })).status, 200, "a test call passes and tells nothing about the address");
    assert.equal((await fetch(`${node.url}/hooks/${"x".repeat(43)}`, { method: "POST", body: "{}" })).status, 404);

    // One list holds both.
    const listed = await api<{ automations: Item[] }>(node, session, "GET", "/automations");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.automations.map(item => item.trigger).sort(), ["schedule", "webhook"]);

    // A scheduled automation can have files, which a schedule could not before.
    const file = await api<{ resource: { id: string; name: string } }>(node, session, "POST", `/automations/${id}/resources`, { kind: "file", name: "customers.csv", description: "Customer list", mimeType: "text/csv", data: Buffer.from("id,name\n1,Acme\n").toString("base64") });
    assert.equal(file.status, 201, JSON.stringify(file.body));
    const files = await api<{ resources: Array<{ name: string }> }>(node, session, "GET", `/automations/${id}/resources`);
    assert.deepEqual(files.body.resources.map(item => item.name), ["customers.csv"]);
    assert.equal((await api(node, session, "POST", `/automations/${id}/memory`, { action: "enable", enabled: true })).status, 200);

    // Saving other settings keeps the next run; "Run now" brings it forward.
    const renamed = await api<{ automation: Item }>(node, session, "PUT", `/automations/${id}`, { name: "Nightly build check", target, context: "Check the build", trigger: "schedule", schedule });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.automation.nextRun, created.body.automation.nextRun);
    const ran = await api<{ automation: Item }>(node, session, "POST", `/automations/${id}/run`, {});
    assert.equal(ran.status, 200, JSON.stringify(ran.body));
    const history = await api<{ calls: unknown[]; runs: unknown[] }>(node, session, "GET", `/automations/${id}/history`);
    assert.equal(history.status, 200);
    assert.ok(Array.isArray(history.body.runs) && Array.isArray(history.body.calls));

    // Switching the trigger of the webhook: its old address stops working, and a way back makes a new one.
    const toSchedule = await api<{ automation: Item; secret: string | null }>(node, session, "PUT", `/automations/${hook.body.automation.id}`, { name: "GitHub issues", target, context: "Triage it", trigger: "schedule", schedule });
    assert.equal(toSchedule.status, 200, JSON.stringify(toSchedule.body));
    assert.equal(toSchedule.body.secret, null);
    assert.equal((await fetch(`${node.url}/hooks/${hook.body.secret}`, { method: "POST", body: "{}" })).status, 404, "the address of a scheduled automation is gone");
    const regenerate = await api(node, session, "POST", `/automations/${hook.body.automation.id}/regenerate`, {});
    assert.equal(regenerate.status, 409, "a scheduled automation has no address to replace");
    const back = await api<{ automation: Item; secret: string }>(node, session, "PUT", `/automations/${hook.body.automation.id}`, { name: "GitHub issues", target, context: "Triage it", trigger: "webhook" });
    assert.match(back.body.secret, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(back.body.secret, hook.body.secret);

    // The address given out before the switch can be taken back, so its caller needs no change.
    const restore = (secret: string) => api(node, session, "POST", `/automations/${hook.body.automation.id}/restore-address`, { secret });
    const shown = () => api<{ secret: string }>(node, session, "GET", `/automations/${hook.body.automation.id}/address`);
    assert.equal((await shown()).body.secret, back.body.secret);
    assert.equal((await restore("too-short")).status, 400);
    assert.equal((await restore(hook.body.secret)).status, 200);
    assert.equal((await shown()).body.secret, hook.body.secret);
    assert.notEqual((await fetch(`${node.url}/hooks/${hook.body.secret}`, { method: "POST", body: "{}" })).status, 404);
    assert.equal((await fetch(`${node.url}/hooks/${back.body.secret}`, { method: "POST", body: "{}" })).status, 404, "the replaced address is gone");

    // A schedule needs instructions and a schedule; a webhook has none.
    assert.equal((await api(node, session, "POST", "/automations", { name: "No schedule", target, context: "x", trigger: "schedule" })).status, 400);
    assert.equal((await api(node, session, "POST", "/automations", { name: "Webhook with a schedule", target, context: "x", trigger: "webhook", schedule })).status, 400);

    // The history list asks which scheduled automations hide their conversations.
    const hidden = await api<{ automations: Array<{ id: string; hideFromHistory: boolean }> }>(node, session, "GET", `/projects/${projectId}/automations`);
    assert.equal(hidden.status, 200);
    assert.ok(hidden.body.automations.some(item => item.id === id && item.hideFromHistory === false));

    // A saved pool the creator no longer has (deleted since) is the person's to change, not a server error.
    const poolDb = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try { poolDb.prepare("UPDATE webhooks SET provider_pool_id=? WHERE id=?").run(randomUUID(), hook.body.automation.id); } finally { poolDb.close(); }
    const effective = await api<{ error: string }>(node, session, "GET", `/automations/${hook.body.automation.id}/effective-settings`);
    assert.equal(effective.status, 409, JSON.stringify(effective.body));
    assert.match(effective.body.error, /choose another pool/);

    // Deleting removes it from the list. (The scheduled one may be running, which holds back its deletion.)
    const doomed = hook.body.automation.id;
    const deleted = await fetch(`${node.url}/api/automations/${doomed}`, { method: "DELETE", headers: { Cookie: session.cookie, "x-csrf-token": session.csrfToken } });
    assert.equal(deleted.status, 204);
    const after = await api<{ automations: Item[] }>(node, session, "GET", "/automations");
    assert.ok(!after.body.automations.some(item => item.id === doomed));
    assert.ok(after.body.automations.some(item => item.id === id));
  } finally {
    if (child) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});

test("a schedule that runs in fresh worktrees can be paused and resumed without its old conversation", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "automation-toggle-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    child = await startDevNode(environment, node);
    const session = await signIn(environment, node);
    const project = { projectId: node.projects[0].id, engine: "claude" };
    const input = { name: "Daily briefing", target: { ...project, kind: "project" }, trigger: "schedule", schedule, context: "Summarize", runInWorktree: true };
    const created = await api<{ automation: Item }>(node, session, "POST", "/automations", input);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { id } = created.body.automation;
    const sessionId = randomUUID();
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try {
      // Simulate an existing schedule whose original conversation no longer opens.
      db.prepare("UPDATE webhooks SET target_kind='conversation', session_id=? WHERE id=?").run(sessionId, id);
      for (const enabled of [false, true]) {
        const toggled = await api<{ row: { enabled: boolean } }>(node, session, "PUT", `/control-center/automations/schedule/${id}/enabled`, { enabled });
        assert.equal(toggled.status, 200, JSON.stringify(toggled.body));
        assert.equal(toggled.body.row.enabled, enabled);
        const saved = db.prepare("SELECT enabled, session_id FROM webhooks WHERE id=?").get(id);
        assert.equal(saved?.enabled, Number(enabled));
        assert.equal(saved?.session_id, sessionId);
      }
      assert.equal(db.prepare("SELECT 1 FROM conversation_records WHERE session_id=?").get(sessionId), undefined, "saving never recreates the unused conversation");
    } finally { db.close(); }
    const reuse = await api(node, session, "PUT", `/automations/${id}`, { ...input, runInWorktree: false, target: { ...project, kind: "conversation", sessionId } });
    assert.equal(reuse.status, 404, JSON.stringify(reuse.body));
  } finally {
    if (child) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});

test("command automations execute shell commands on schedule and webhook triggers without creating conversations", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "automation-command-api-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    child = await startDevNode(environment, node);
    const session = await signIn(environment, node);
    const projectId = node.projects[0].id;
    const schedOut = path.join(root, "sched-out.txt");
    const hookOut = path.join(root, "hook-out.txt");

    // 1. Scheduled command automation
    const sched = await api<{ automation: Item & { executionMode: string }; secret: string | null }>(node, session, "POST", "/automations", {
      name: "Scheduled script",
      trigger: "schedule",
      executionMode: "command",
      target: { kind: "project", projectId },
      context: `printf '%s:%s' "$JOINT_BOB_AUTOMATION_TRIGGER" "$JOINT_BOB_PROJECT_ID" > ${JSON.stringify(schedOut)}`,
      runInWorktree: false,
      schedule,
    });
    assert.equal(sched.status, 201, JSON.stringify(sched.body));
    assert.equal(sched.body.automation.executionMode, "command");
    assert.equal(sched.body.secret, null);
    assert.equal((await api(node, session, "POST", `/automations/${sched.body.automation.id}/run`, {})).status, 200);

    let schedRun: { status: string; sessionId: string | null; error: string | null } | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const history = await api<{ runs: Array<{ status: string; sessionId: string | null; error: string | null }> }>(node, session, "GET", `/automations/${sched.body.automation.id}/history`);
      schedRun = history.body.runs[0];
      if (schedRun && (schedRun.status === "succeeded" || schedRun.status === "failed")) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(schedRun?.status, "succeeded", JSON.stringify(schedRun));
    assert.equal(schedRun?.sessionId, null);
    const flow = await api<{ rows: Array<{ id: string; latestExecution?: { status: string; startedAt: string; finishedAt: string } }> }>(
      node, session, "GET", "/control-center/automations");
    const execution = flow.body.rows.find(row => row.id === sched.body.automation.id)?.latestExecution;
    assert.equal(execution?.status, "succeeded");
    assert.ok(execution.startedAt && execution.finishedAt);
    assert.equal(await readFile(schedOut, "utf8"), `schedule:${projectId}`);

    // 2. Webhook command automation (success + payload via stdin)
    const hook = await api<{ automation: Item & { executionMode: string }; secret: string }>(node, session, "POST", "/automations", {
      name: "Webhook script",
      trigger: "webhook",
      executionMode: "command",
      target: { kind: "project", projectId },
      context: `cat > ${JSON.stringify(hookOut)}; echo "saved payload"`,
      runInWorktree: false,
    });
    assert.equal(hook.status, 201, JSON.stringify(hook.body));
    assert.equal(hook.body.automation.executionMode, "command");
    assert.equal((await fetch(`${node.url}/hooks/${hook.body.secret}`, { method: "POST", body: '{"ping":"pong"}' })).status, 202);

    let delivery: { status: string; detail: string; sessionId: string | null } | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const history = await api<{ calls: Array<{ status: string; detail: string; sessionId: string | null }> }>(node, session, "GET", `/automations/${hook.body.automation.id}/history`);
      delivery = history.body.calls[0];
      if (delivery) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(delivery?.status, "delivered", JSON.stringify(delivery));
    assert.equal(delivery?.detail, "saved payload");
    assert.equal(delivery?.sessionId, null);
    assert.equal(await readFile(hookOut, "utf8"), '{"ping":"pong"}');

    // 3. Failing webhook command records failure
    const failing = await api<{ automation: Item; secret: string }>(node, session, "POST", "/automations", {
      name: "Failing script",
      trigger: "webhook",
      executionMode: "command",
      target: { kind: "project", projectId },
      context: "echo boom >&2; exit 7",
      runInWorktree: false,
    });
    assert.equal(failing.status, 201, JSON.stringify(failing.body));
    assert.equal((await fetch(`${node.url}/hooks/${failing.body.secret}`, { method: "POST", body: "" })).status, 202);
    let failedCall: { status: string; detail: string } | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const history = await api<{ calls: Array<{ status: string; detail: string }> }>(node, session, "GET", `/automations/${failing.body.automation.id}/history`);
      failedCall = history.body.calls[0];
      if (failedCall) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(failedCall?.status, "failed", JSON.stringify(failedCall));
    assert.match(failedCall?.detail ?? "", /exited with code 7.*boom/i);
    const alerts = await api<{ rows: Array<{ id: string; recentIssues: Array<{ status: string }> }> }>(node, session, "GET", "/control-center/automations");
    assert.deepEqual(alerts.body.rows.find(row => row.id === failing.body.automation.id)?.recentIssues.map(issue => issue.status), ["failed"]);
    assert.deepEqual(alerts.body.rows.find(row => row.id === sched.body.automation.id)?.recentIssues, []);
  } finally {
    if (child) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});
