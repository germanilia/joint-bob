import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AutomationGate, AutomationQueueFull, DEFAULT_NODE_RUNS_AT_ONCE, DEFAULT_RUNS_AT_ONCE, DEFAULT_RUNS_WAITING, QueueStore, runsAtOnce, runsWaiting } from "../src/automation-concurrency.js";

/** A run that stays open until `finish` is called, and records when it started. */
function openRun(started: string[], name: string) {
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  return { finish, work: async () => { started.push(name); await done; } };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("the global limit holds extra runs in line and starts them in order as slots free", async () => {
  const gate = new AutomationGate({ global: () => 2, perAutomation: () => 0, waiting: () => 15 });
  const started: string[] = [];
  const runs = ["a", "b", "c", "d"].map(name => openRun(started, name));
  const all = runs.map((run, index) => gate.run({ requestId: `r${index}`, automationId: `auto${index}` }, run.work));
  await tick();
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(gate.counts(), { running: 2, waiting: 2 });
  runs[1].finish();
  await tick();
  assert.deepEqual(started, ["a", "b", "c"]);
  runs[0].finish(); runs[2].finish(); runs[3].finish();
  await Promise.all(all);
  assert.deepEqual(started, ["a", "b", "c", "d"]);
  assert.deepEqual(gate.counts(), { running: 0, waiting: 0 });
});

test("a per-automation limit does not hold up other automations", async () => {
  const gate = new AutomationGate({ global: () => 0, perAutomation: id => id === "busy" ? 1 : 0, waiting: () => 15 });
  const started: string[] = [];
  const first = openRun(started, "busy-1");
  const second = openRun(started, "busy-2");
  const other = openRun(started, "other");
  const all = [
    gate.run({ requestId: "1", automationId: "busy" }, first.work),
    gate.run({ requestId: "2", automationId: "busy" }, second.work),
    gate.run({ requestId: "3", automationId: "other" }, other.work),
  ];
  await tick();
  assert.deepEqual(started, ["busy-1", "other"]);
  first.finish();
  await tick();
  assert.deepEqual(started, ["busy-1", "other", "busy-2"]);
  second.finish(); other.finish();
  await Promise.all(all);
});

test("a failed run frees its slot, and raising the limit starts waiting runs", async () => {
  let global = 1;
  const gate = new AutomationGate({ global: () => global, perAutomation: () => 0, waiting: () => 15 });
  const started: string[] = [];
  const failing = gate.run({ requestId: "1", automationId: "a" }, async () => { started.push("failing"); throw new Error("boom"); });
  const holder = openRun(started, "holder");
  const held = gate.run({ requestId: "2", automationId: "b" }, holder.work);
  const waiting = openRun(started, "waiting");
  const queued = gate.run({ requestId: "3", automationId: "c" }, waiting.work);
  await assert.rejects(failing, /boom/);
  await tick();
  assert.deepEqual(started, ["failing", "holder"]);
  global = 2;
  gate.pump();
  await tick();
  assert.deepEqual(started, ["failing", "holder", "waiting"]);
  holder.finish(); waiting.finish();
  await Promise.all([held, queued]);
});

test("hooks tell when a run waits and when it gets its slot, and adopted runs count against the limit", async () => {
  const gate = new AutomationGate({ global: () => 1, perAutomation: () => 0, waiting: () => 15 });
  let release!: () => void;
  const recovered = gate.adopt({ requestId: "old", automationId: "a" }, new Promise<void>(resolve => { release = resolve; }));
  const events: string[] = [];
  const run = gate.run({ requestId: "new", automationId: "b" }, async () => { events.push("work"); }, { onWait: () => events.push("wait"), onStart: () => events.push("start") });
  await tick();
  assert.deepEqual(events, ["wait"]);
  release();
  await Promise.all([recovered, run]);
  assert.deepEqual(events, ["wait", "start", "work"]);
  const free = await (async () => { const seen: string[] = []; await gate.run({ requestId: "x", automationId: "b" }, async () => {}, { onWait: () => seen.push("wait") }); return seen; })();
  assert.deepEqual(free, []);
});

test("the defaults are 4 runs at once and 15 waiting per automation and 15 at once per node, and a stored 0 means the default", () => {
  assert.deepEqual([DEFAULT_RUNS_AT_ONCE, DEFAULT_RUNS_WAITING, DEFAULT_NODE_RUNS_AT_ONCE], [4, 15, 15]);
  assert.deepEqual([runsAtOnce(0), runsAtOnce(2), runsWaiting(0), runsWaiting(3)], [4, 2, 15, 3]);
});

test("a run that finds its automation's line full is refused and takes no place in line", async () => {
  const gate = new AutomationGate({ global: () => 1, perAutomation: () => 0, waiting: id => id === "small" ? 2 : 15 });
  const started: string[] = [];
  const holder = openRun(started, "holder");
  const held = gate.run({ requestId: "h", automationId: "small" }, holder.work);
  const waits: string[] = [];
  const queued = ["a", "b"].map(name => gate.run({ requestId: name, automationId: "small" }, async () => { started.push(name); }, { onWait: () => waits.push(name) }));
  await tick();
  await assert.rejects(gate.run({ requestId: "c", automationId: "small" }, async () => { started.push("c"); }, { onWait: () => waits.push("c") }), (error: unknown) => error instanceof AutomationQueueFull && error.limit === 2);
  const other = gate.run({ requestId: "o", automationId: "other" }, async () => { started.push("o"); }, { onWait: () => waits.push("o") });
  await tick();
  assert.deepEqual(waits, ["a", "b", "o"], "the refused run was never written down");
  assert.deepEqual(gate.counts(), { running: 1, waiting: 3 });
  holder.finish();
  await Promise.all([held, ...queued, other]);
  assert.deepEqual(started, ["holder", "a", "b", "o"]);
});

test("the queue keeps waiting runs in order until they start", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const queue = new QueueStore(db);
    queue.add("r1", "webhook", "w1", "{\"body\":\"x\"}");
    queue.add("r2", "scheduled", "s1", null);
    queue.add("r1", "webhook", "w1", "{\"body\":\"changed\"}");
    assert.deepEqual(queue.list().map(entry => [entry.requestId, entry.kind, entry.payload]), [["r1", "webhook", "{\"body\":\"x\"}"], ["r2", "scheduled", null]]);
    assert.equal(queue.has("r1"), true);
    queue.remove("r1");
    assert.equal(queue.has("r1"), false);
    assert.deepEqual(queue.list().map(entry => entry.requestId), ["r2"]);
  } finally { db.close(); }
});

test("after a restart, a webhook call still waiting for a slot starts again instead of being settled as interrupted", async () => {
  const { randomUUID } = await import("node:crypto");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { getClusterNode } = await import("../src/cluster.js");
  const { createAutomationExecution, automationRunOf } = await import("../src/automation-executions.js");
  const { createAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const { recoverWebhookRuns } = await import("../src/server/automation-recovery.js");
  const { resumeQueuedWebhookRuns } = await import("../src/server/webhooks.js");
  const { automationQueue } = await import("../src/server/automation-gate.js");
  const db = await clusterV2Database();
  const owner = (await getClusterNode()).id;
  const { webhook } = createAutomation(db, webhookInputSchema.parse({ name: "Waiting", executionMode: "command", target: { kind: "project", projectId: "test-project" }, context: "true", runInWorktree: false }));
  const waiting = randomUUID();
  const lost = randomUUID();
  const duplicate = randomUUID();
  const distinct = randomUUID();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  for (const id of [waiting, duplicate, distinct, lost]) createAutomationExecution(db, { id, requestId: id, sourceKind: "webhook", sourceId: webhook.id, sourceName: "Waiting", ownerNodeId: owner, projectId: "test-project", workspaceId: null,
    engine: "command", sessionId: null, tags: [], status: "queued", error: null, acceptedAt: earlier, startedAt: null, finishedAt: null });
  for (const requestId of [waiting, duplicate, distinct]) {
    const headers = { "x-github-delivery": requestId === distinct ? "other" : "same" };
    automationQueue().add(requestId, "webhook", webhook.id, JSON.stringify({ method: "POST", headers, query: "", body: "{}", requestId,
      attachments: [{ name: "a.txt", mimeType: "text/plain", data: Buffer.from("hi").toString("base64") }] }));
  }
  await recoverWebhookRuns();
  assert.equal(automationRunOf(db, lost)?.status, "interrupted", "a call that never made the line is settled as before");
  assert.equal(automationRunOf(db, waiting)?.status, "queued", "a call in line is not settled by recovery");
  await resumeQueuedWebhookRuns();
  for (let i = 0; i < 100 && ["queued", "running"].includes(automationRunOf(db, waiting)!.status); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(!["queued", "interrupted"].includes(automationRunOf(db, waiting)!.status), "it started: " + JSON.stringify(automationRunOf(db, waiting)));
  assert.equal(automationQueue().has(waiting), false);
  assert.equal(automationRunOf(db, duplicate)?.status, "cancelled");
  assert.match(automationRunOf(db, duplicate)?.error ?? "", /duplicate GitHub delivery/i);
  assert.equal(automationQueue().has(duplicate), false);
  assert.notEqual(automationRunOf(db, distinct)?.status, "cancelled");
});

test("a Telegram call waiting for a slot is rebuilt with its reply callbacks after a restart, and cancelled when its bot connection is gone", async () => {
  const { randomUUID } = await import("node:crypto");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { getClusterNode } = await import("../src/cluster.js");
  const { createAutomationExecution, automationRunOf } = await import("../src/automation-executions.js");
  const { createAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const { saveTelegramConnection } = await import("../src/assistant-telegram.js");
  const { savePersonalAssistant } = await import("../src/personal-assistants.js");
  const { resumeQueuedWebhookRuns } = await import("../src/server/webhooks.js");
  const { automationQueue } = await import("../src/server/automation-gate.js");
  const db = await clusterV2Database();
  const owner = (await getClusterNode()).id;
  const assistant = await savePersonalAssistant("account-1", { projectId: "test-project", engine: "claude", sessionId: randomUUID(), name: "Tg", instructions: "x" });
  const connected = createAutomation(db, webhookInputSchema.parse({ name: "Telegram", target: { kind: "project", projectId: "test-project" }, context: "x", runInWorktree: false })).webhook;
  const disconnected = createAutomation(db, webhookInputSchema.parse({ name: "Telegram gone", target: { kind: "project", projectId: "test-project" }, context: "x", runInWorktree: false })).webhook;
  saveTelegramConnection(db, { assistantId: assistant.id, webhookId: connected.id, tokenAccountId: "token", botId: "1", botUsername: "bot", readsAllGroupMessages: false, headerSecret: "secret" });
  const earlier = new Date(Date.now() - 60_000).toISOString();
  const queue = (webhookId: string): string => {
    const id = randomUUID();
    createAutomationExecution(db, { id, requestId: id, sourceKind: "webhook", sourceId: webhookId, sourceName: "Telegram", ownerNodeId: owner, projectId: "test-project", workspaceId: null,
      engine: null, sessionId: null, tags: [], status: "queued", error: null, acceptedAt: earlier, startedAt: null, finishedAt: null });
    automationQueue().add(id, "webhook", webhookId, JSON.stringify({ method: "POST", headers: {}, query: "", body: "hi", requestId: id,
      telegram: { message: "hi there", routing: { scope: null, message: "hi" }, chat: { chatId: "42", senderId: "7", isGroup: false, replyTo: null, wantsVoice: false, replyFolder: path.join(os.tmpdir(), `tg-reply-${id}`) } } }));
    return id;
  };
  const kept = queue(connected.id);
  const lost = queue(disconnected.id);
  await resumeQueuedWebhookRuns();
  assert.equal(automationRunOf(db, lost)?.status, "cancelled");
  assert.match(automationRunOf(db, lost)?.error ?? "", /Telegram connection was removed/);
  assert.equal(automationQueue().has(lost), false);
  for (let i = 0; i < 100 && ["queued", "running"].includes(automationRunOf(db, kept)!.status); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.notEqual(automationRunOf(db, kept)?.status, "cancelled", "a call whose bot connection exists is started again, not cancelled");
  assert.equal(automationQueue().has(kept), false);
});
