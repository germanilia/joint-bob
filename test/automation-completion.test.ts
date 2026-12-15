import assert from "node:assert/strict";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { automationRetryExhausted, COMPLETION_CHECK_RETRIES, AutomationIncompleteError, automationRunError, automationRunInstruction, completionCheckConfig, completionDecision } from "../src/automation-completion.js";
import { autoRespondConfigSchema, responderPrompt, type AutoRespondTurn } from "../src/conversation-auto-respond.js";
import { openNodeDatabase } from "../src/node-database.js";
import { retryWhileSignInBusy } from "../src/server/update-recovery-runs.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { kiroV3SessionFixture } from "./kiro-v3-fixture.js";
import { temporaryRoot } from "./queued-prompt-harness.js";

const answers = (...texts: string[]): AutoRespondTurn[] => texts.flatMap((text) => [{ role: "user" as const, text: "go" }, { role: "assistant" as const, text }]);

test("a run is pushed until its agent says the task is done", () => {
  assert.equal(completionDecision(answers("Fixed by another run.\nBOB_GOAL_COMPLETE"), 0).decision, "complete");
  assert.equal(completionDecision(answers("The release is still running."), 0).decision, "push");
  assert.equal(completionDecision(answers("Still running."), 10).decision, "give-up");
  assert.equal(completionDecision(answers("Done on the last push.\nBOB_GOAL_COMPLETE"), 10).decision, "complete");
});

test("a blocker is sent back to be resolved a few times before the run gives up", () => {
  const blocked = "I cannot.\nBOB_GOAL_BLOCKED: the browser is offline";
  const first = completionDecision(answers(blocked), 0);
  assert.equal(first.decision, "push");
  assert.match(first.decision === "push" ? first.reply : "", /Try to resolve it now/);
  assert.equal(completionDecision(answers(blocked, blocked, blocked), 2).decision, "push");
  assert.deepEqual(completionDecision(answers(blocked, blocked, blocked, blocked), 3), { decision: "give-up", reason: "Still blocked after 3 attempts to resolve it: the browser is offline" });
});

test("only an unfinished run counts as failed", () => {
  const state = { status: "stopped" as const, stopReason: "why", completionCheck: true as const };
  assert.equal(automationRunError({ ...state, status: "off", stopKind: null }), null);
  assert.ok(automationRunError({ ...state, stopKind: "limit" }) instanceof AutomationIncompleteError);
  assert.ok(automationRunError({ ...state, stopKind: "user-stopped" }) instanceof AutomationIncompleteError);
  assert.equal(automationRunError({ ...state, stopKind: "limit", completionCheck: undefined }), null);
  const failed = automationRunError({ ...state, stopKind: "turn-failed" });
  assert.ok(failed && !(failed instanceof AutomationIncompleteError));
});

test("unattended runs are told to resolve blockers and to accept work done elsewhere", () => {
  const config = completionCheckConfig("pi");
  assert.ok(autoRespondConfigSchema.safeParse(config).success);
  assert.match(automationRunInstruction(config), /another one fixed it[\s\S]*BOB_GOAL_COMPLETE/);
  assert.doesNotMatch(automationRunInstruction({ ...config, completionCheck: undefined }), /BOB_GOAL_COMPLETE/);
  const turns = answers("Blocked by a timeout.");
  assert.match(responderPrompt(config, turns, 1, true), /A blocker is not a reason to STOP/);
  assert.doesNotMatch(responderPrompt(config, turns, 1), /unattended automation run/);
});

test("a resume that finds the sign-in busy is tried again; other failures are not", async () => {
  let calls = 0;
  await retryWhileSignInBusy(async () => { calls += 1; if (calls < 3) throw new Error("Profile authority busy; retry or contact the node administrator"); }, [1, 1, 1]);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retryWhileSignInBusy(async () => { calls += 1; throw new Error("You stopped the turn"); }, [1, 1]), /You stopped/);
  assert.equal(calls, 1);
});

// A scripted agent: it first stops half way, then reports a blocker, and finishes only when sent back to resolve it.
// A task containing HOPELESS stays blocked however often it is pushed.
const agentSource = (stateDir: string) => `#!/usr/bin/env node
${kiroV3SessionFixture}
const fs = require("node:fs");
const readline = require("node:readline");
if (process.argv.includes("--version") || process.argv.includes("whoami")) process.exit(0);
const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
const rl = readline.createInterface({input:process.stdin});
rl.on("line", line => {
  const request = JSON.parse(line);
  if (request.method === "initialize") return send({jsonrpc:"2.0",id:request.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  if (request.method === "session/new") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,"native-" + Date.now())});
  if (request.method === "session/load") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,request.params.sessionId)});
  if (request.method === "session/prompt") {
    const text = request.params.prompt[0].text, sessionId = request.params.sessionId;
    const hopeless = ${JSON.stringify(stateDir)} + "/hopeless-" + sessionId;
    if (text.includes("HOPELESS")) fs.writeFileSync(hopeless, "1");
    let answer = "Half way there.";
    if (fs.existsSync(hopeless)) answer = "No.\\nBOB_GOAL_BLOCKED: only a person can sign in";
    else if (text.includes("Do not stop at this blocker yet")) answer = "Another run fixed it; verified.\\nBOB_GOAL_COMPLETE";
    else if (text.includes("Continue the task until it is done")) answer = "Cannot go on.\\nBOB_GOAL_BLOCKED: the check is pending";
    send({jsonrpc:"2.0",method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:answer}}}});
    setTimeout(() => send({jsonrpc:"2.0",id:request.id,result:{stopReason:"end_turn"}}), text.includes("SLOW") ? 60000 : 80);
  }
});
rl.on("close", () => process.exit(0));
`;

interface Run { status: string; error: string | null; sessionId: string | null }

async function agentNode(root: string) {
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const executable = path.join(environment.home, "bin", "kiro-fixture");
  const configPath = path.join(environment.home, ".kiro");
  const sessionPath = path.join(configPath, "sessions");
  await Promise.all([mkdir(path.dirname(executable), { recursive: true }), mkdir(sessionPath, { recursive: true })]);
  await writeFile(executable, agentSource(root));
  await chmod(executable, 0o700);
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  const save = db.prepare("INSERT INTO node_settings (key, value, is_secret, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  for (const [key, value] of [["kiro.executable", executable], ["kiro.configPath", configPath], ["kiro.sessionPath", sessionPath]]) save.run(key, value, new Date().toISOString());
  db.close();
  return { environment, node };
}

test("a scheduled run without a responder is pushed to completion, and one that stays blocked fails without pausing", { timeout: 300_000 }, async () => {
  const root = await temporaryRoot("automation-completion-");
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const { environment, node } = await agentNode(root);
    server = await startDevNode(environment, node);
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");

    const runOnce = async (context: string) => {
      const created = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
        trigger: "schedule", name: context, context, target: { kind: "project", projectId: project.id, engine: "kiro" },
        enabled: true, runInWorktree: false, pauseOnFailure: true, schedule: { frequency: "daily", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.automation.id;
      assert.equal((await api(node, auth, "POST", `/automations/${id}/run`, {})).status, 200);
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const history = await api<{ runs: Run[] }>(node, auth, "GET", `/automations/${id}/history`);
        const run = history.body.runs[0];
        if (run && ["succeeded", "failed", "interrupted"].includes(run.status)) {
          const listed = await api<{ automations: Array<{ id: string; enabled: boolean }> }>(node, auth, "GET", "/automations");
          return { run, enabled: listed.body.automations.find((item) => item.id === id)!.enabled };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`The run of ${context} did not end`);
    };

    const fixed = await runOnce("Fix the bug");
    assert.deepEqual([fixed.run.status, fixed.run.error], ["succeeded", null]);
    const stuck = await runOnce("HOPELESS task");
    assert.equal(stuck.run.status, "failed");
    assert.equal(stuck.run.error, "Not completed: Still blocked after 3 attempts to resolve it: only a person can sign in");
    assert.equal(stuck.enabled, true, "an unfinished task does not pause its automation");
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("webhook and scheduled responders finish after restart; a stranded webhook without a receipt is marked interrupted", { timeout: 300_000 }, async () => {
  const root = await temporaryRoot("automation-restart-");
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const { environment, node } = await agentNode(root);
    server = await startDevNode(environment, node);
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const hook = await api<{ secret: string }>(node, auth, "POST", "/automations", { trigger: "webhook", name: "Bug", target: { kind: "project", projectId: project.id, engine: "kiro" }, runInWorktree: false });
    assert.equal(hook.status, 201, JSON.stringify(hook.body));
    assert.equal((await fetch(`${node.url}/hooks/${hook.body.secret}`, { method: "POST", body: "SLOW" })).status, 202);
    const query = <T>(sql: string): T[] => {
      const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
      try { return db.prepare(sql).all() as T[]; } finally { db.close(); }
    };
    // The call is answered before its run is recorded, and the table appears with the first run.
    const runs = () => query("SELECT 1 FROM sqlite_master WHERE name = 'automation_executions'").length
      ? query<{ id: string; status: string }>("SELECT id, status FROM automation_executions ORDER BY accepted_at") : [];
    const until = async (done: () => boolean) => {
      for (let attempt = 0; attempt < 600; attempt += 1) {
        if (done()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Timed out: ${JSON.stringify(runs())} ${JSON.stringify(query("SELECT status, stop_reason, config FROM conversation_auto_responders"))}`);
    };
    const scheduled = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
      trigger: "schedule", name: "Audit", context: "SLOW audit", target: { kind: "project", projectId: project.id, engine: "kiro" },
      enabled: true, runInWorktree: false, pauseOnFailure: true, schedule: { frequency: "daily", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
    });
    assert.equal(scheduled.status, 201, JSON.stringify(scheduled.body));
    assert.equal((await api(node, auth, "POST", `/automations/${scheduled.body.automation.id}/run`, {})).status, 200);
    await until(() => runs().filter((run) => run.status === "running").length === 2);
    // Both agents have said something and are still working.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await stopDevNode(server);
    server = undefined;
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    db.prepare(`INSERT INTO automation_executions(id,source_kind,source_id,source_name,project_id,owner_node_id,request_id,tags,status,accepted_at)
      VALUES('old','webhook','old','Old',?,?,'old','[]','running','2020-01-01T00:00:00.000Z')`).run(project.id, node.nodeId);
    db.close();
    server = await startDevNode(environment, node);
    await until(() => runs().slice(1).every((run) => run.status !== "running"));
    assert.deepEqual(runs().map((run) => run.status), ["interrupted", "succeeded", "succeeded"]);
    assert.match(query<{ error: string }>("SELECT error FROM automation_executions WHERE id='old'")[0].error, /could not|recorded an outcome/);
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("an unattended responder gives up on repeated failures and releases the next run", async () => {
  const { AutomationGate } = await import("../src/automation-concurrency.js");
  const gate = new AutomationGate({ global: () => 1, perAutomation: () => 1, waiting: () => 1 });
  const state = { sourceRequestId: "webhook", completionCheck: undefined };
  const reason = "Unknown Google Antigravity tool category";
  const first = gate.run({ automationId: "issues", requestId: "webhook" }, async () => {
    assert.equal(automationRetryExhausted(state, COMPLETION_CHECK_RETRIES, reason), false);
    assert.equal(automationRetryExhausted(state, COMPLETION_CHECK_RETRIES + 1, reason), true);
    const failure = automationRunError({ status: "stopped", stopKind: "responder-failed", stopReason: reason });
    assert.ok(failure instanceof AutomationIncompleteError);
    throw failure;
  });
  const second = gate.run({ automationId: "issues", requestId: "next" }, async () => "processed");
  assert.deepEqual(gate.counts(), { running: 1, waiting: 1 });
  await assert.rejects(first, /Unknown Google Antigravity tool category/);
  assert.equal(await second, "processed");
  assert.deepEqual(gate.counts(), { running: 0, waiting: 0 });
  assert.equal(automationRetryExhausted({ sourceRequestId: null }, 100, reason), false);
});
