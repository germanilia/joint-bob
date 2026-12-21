import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createAutomationExecution, transitionAutomationExecution } from "../src/automation-executions.js";
import { automationGate, automationQueue } from "../src/server/automation-gate.js";
import { settingsDatabase } from "../src/settings-store.js";
import { activeUpdateJob, installLocalRelease, scheduledUpdateStep, UpdateRefusalError } from "../src/updater.js";
import { ensureWebhookSchema } from "../src/webhooks.js";

const api = "https://api.github.com/repos/germanilia/joint-bob-releases";
const release = { version: "99.0.0", tag: "v99.0.0", archiveUrl: api + "/releases/assets/1", checksumUrl: api + "/releases/assets/2", publishedAt: null, htmlUrl: null };
const db = settingsDatabase();
ensureWebhookSchema(db);

function call(engine: string) {
  const requestId = randomUUID();
  createAutomationExecution(db, {
    id: requestId, requestId, sourceKind: "webhook", sourceId: "task", sourceName: "Example",
    workspaceId: null, projectId: "project", ownerNodeId: "local", engine,
    sessionId: null, tags: [], status: "queued", error: null, acceptedAt: new Date().toISOString(),
    startedAt: null, finishedAt: null,
  });
  return { requestId, automationId: "task" };
}

test("slots without supervisor recovery delay installation and new arrivals wait for the update", async t => {
  process.env.JOINT_BOB_RELEASE = "a".repeat(40);
  process.env.JOINT_BOB_RELEASE_API = api;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const child = Object.assign(new EventEmitter(), { unref() {} });
  const spawn = t.mock.method(childProcess, "spawn", () => child as unknown as childProcess.ChildProcess);
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
    delete process.env.JOINT_BOB_RELEASE;
    delete process.env.JOINT_BOB_RELEASE_API;
  });
  const agent = call("antigravity");
  await automationGate.run(agent, async () => {
    assert.throws(() => installLocalRelease(release), UpdateRefusalError);
    assert.equal(activeUpdateJob(), null);
  });
  const command = call("command");
  await automationGate.run(command, async () => {
    assert.throws(() => installLocalRelease(release), UpdateRefusalError);
    transitionAutomationExecution(db, command.requestId, "running");
    assert.throws(() => installLocalRelease(release), UpdateRefusalError, "an unsupervised process would be lost");
  });
  const job = installLocalRelease(release);
  assert.equal(activeUpdateJob()?.id, job.id);
  const next = call("antigravity");
  const queue = automationQueue();
  const started: string[] = [];
  const run = automationGate.run(next, async () => { started.push(next.requestId); }, {
    onWait: () => queue.add(next.requestId, "webhook", next.automationId, "payload"),
    onStart: () => queue.remove(next.requestId),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [], "a delivery during installation stays in the restart queue");
  assert.equal(queue.list()[0].payload, "payload");
  child.emit("exit", 1, null);
  assert.equal(activeUpdateJob(), null);
  t.mock.timers.tick(5_000);
  await run;
  assert.deepEqual(started, [next.requestId], "a failed install releases a waiting call exactly once");
  assert.equal(queue.has(next.requestId), false);
});

test("automatic updates keep rechecking while automation slots need the current process", () => {
  const input = { last: null, now: Date.now(), newer: true, turnsRecovering: 0, teamWorkRunning: 0, teamWaitedMs: 0, automationBusy: true };
  assert.equal(scheduledUpdateStep(input), "wait");
  input.automationBusy = false;
  assert.equal(scheduledUpdateStep(input), "install");
});
