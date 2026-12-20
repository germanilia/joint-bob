import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createAutomationExecution, automationExecutions, transitionAutomationExecution, type AutomationExecution } from "../src/automation-executions.js";

const execution = (): AutomationExecution => ({ id: randomUUID(), sourceKind: "scheduled", sourceId: randomUUID(), sourceName: "Nightly", workspaceId: "w", projectId: "p", ownerNodeId: randomUUID(), engine: "pi", requestId: randomUUID(), sessionId: null, tags: [{ key: "nightly", name: "Nightly", managedTagId: null }], status: "queued", error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null });

test("execution records retain tag snapshots and do not regress after completion", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const item = execution();
    createAutomationExecution(db, item);
    transitionAutomationExecution(db, item.requestId, "running", null, "session");
    transitionAutomationExecution(db, item.requestId, "succeeded");
    transitionAutomationExecution(db, item.requestId, "running");
    const row = automationExecutions(db, "w")[0];
    assert.deepEqual(row.tags, item.tags);
    assert.equal(row.status, "succeeded");
    assert.equal(row.sessionId, "session");
    assert.ok(row.startedAt && row.finishedAt);
  } finally { db.close(); }
});

test("duplicate identical execution creates are idempotent and conflicting IDs fail", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const item = execution();
    createAutomationExecution(db, item);
    createAutomationExecution(db, item);
    assert.equal(automationExecutions(db, "w").length, 1);
    assert.throws(() => createAutomationExecution(db, { ...item, tags: [{ key: "other", name: "Other", managedTagId: null }] }), /Conflicting/);
  } finally { db.close(); }
});

test("a reporting monitor takes over only its own source until its next check is overdue", async () => {
  const { hasAutomationAlertMonitor, monitorAutomationAlerts } = await import("../src/automation-executions.js");
  const db = new DatabaseSync(":memory:");
  try {
    assert.equal(hasAutomationAlertMonitor(db, "one"), false);
    monitorAutomationAlerts(db, "one", Date.now() + 60000);
    assert.equal(hasAutomationAlertMonitor(db, "one"), true);
    assert.equal(hasAutomationAlertMonitor(db, "two"), false);
    monitorAutomationAlerts(db, "one", Date.now() - 1);
    assert.equal(hasAutomationAlertMonitor(db, "one"), false);
  } finally {
    db.close();
  }
});

test("only a failed run with the same schedule request or webhook error owns the delivery alert", async () => {
  const { matchesAutomationFailure } = await import("../src/automation-executions.js");
  const db = new DatabaseSync(":memory:");
  try {
    const job = execution();
    createAutomationExecution(db, job);
    transitionAutomationExecution(db, job.requestId, "interrupted", "interrupted");
    assert.equal(matchesAutomationFailure(db, job.sourceId, { id: job.requestId }), true);
    assert.equal(matchesAutomationFailure(db, job.sourceId, { id: "another" }), false);
    const hook = { ...execution(), sourceKind: "webhook" } as const;
    createAutomationExecution(db, hook);
    transitionAutomationExecution(db, hook.requestId, "failed", "command failed");
    const delivery = { at: new Date().toISOString(), detail: "command failed" };
    assert.equal(matchesAutomationFailure(db, hook.sourceId, delivery), true);
    assert.equal(matchesAutomationFailure(db, hook.sourceId, { ...delivery, detail: "reply failed" }), false);
    assert.equal(matchesAutomationFailure(db, hook.sourceId, { ...delivery, at: new Date(Date.now() + 60000).toISOString() }), false);
  } finally {
    db.close();
  }
});
