import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

test("cleanup is opt-in, persists across triggers and rejects shared or preserved files", async () => {
  const { createAutomation, updateAutomation, webhookInputSchema, getWebhook } = await import("../src/webhooks.js");
  const { CronStore, cronInputOf, cronInputSchema } = await import("../src/cron.js");
  const db = new DatabaseSync(":memory:");
  try {
    const base = { name: "Disposable", target: { kind: "project", projectId: "project", engine: "claude" }, context: "Check files" };
    const old = createAutomation(db, webhookInputSchema.parse(base)).webhook;
    assert.equal(old.cleanupAfterRun, false);
    const input = webhookInputSchema.parse({ ...base, cleanupAfterRun: true });
    const hook = updateAutomation(db, old.id, input).webhook;
    assert.equal(getWebhook(db, hook.id)!.cleanupAfterRun, true);
    const owner = randomUUID();
    const scheduled = webhookInputSchema.parse({ ...input, trigger: "schedule", schedule });
    updateAutomation(db, hook.id, scheduled, { ownerNodeId: owner });
    const store = new CronStore(db);
    assert.equal(store.get(hook.id)!.cleanupAfterRun, true);
    assert.equal(cronInputSchema.parse(cronInputOf(scheduled, owner, "claude")).cleanupAfterRun, true);
    const { id, nextRun, lastRun, ...task } = store.get(hook.id)!;
    store.update(id, { ...task, enabled: false });
    assert.equal(getWebhook(db, id)!.cleanupAfterRun, true);
    assert.throws(() => webhookInputSchema.parse({ ...input, runInWorktree: false }), /Cleanup requires a fresh worktree/);
    assert.throws(() => webhookInputSchema.parse({ ...input, preserveFiles: true }), /Cleanup cannot keep files between runs/);
    assert.throws(() => cronInputSchema.parse({ ...task, runInWorktree: false }), /Cleanup requires a fresh worktree/);
  } finally { db.close(); }
});

test("an automation runs on this machine unless it is set to AgentCore, which round-trips through both triggers", async () => {
  const { createAutomation, updateAutomation, webhookInputSchema, getWebhook, listWebhooks } = await import("../src/webhooks.js");
  const { CronStore, cronInputOf, cronInputSchema } = await import("../src/cron.js");
  const db = new DatabaseSync(":memory:");
  try {
    const base = { name: "Cloud", target: { kind: "project", projectId: "project", engine: "claude" }, context: "Check files" };
    const local = createAutomation(db, webhookInputSchema.parse(base)).webhook;
    assert.equal(local.executionTarget, "local");
    const input = webhookInputSchema.parse({ ...base, executionTarget: "agentcore" });
    const cloud = updateAutomation(db, local.id, input).webhook;
    assert.equal(getWebhook(db, cloud.id)!.executionTarget, "agentcore");
    assert.equal(listWebhooks(db)[0]!.executionTarget, "agentcore");
    const owner = randomUUID();
    const scheduled = webhookInputSchema.parse({ ...input, trigger: "schedule", schedule });
    updateAutomation(db, cloud.id, scheduled, { ownerNodeId: owner });
    const store = new CronStore(db);
    assert.equal(store.get(cloud.id)!.executionTarget, "agentcore");
    assert.equal(cronInputSchema.parse(cronInputOf(scheduled, owner, "claude")).executionTarget, "agentcore");
    const { id, nextRun, lastRun, ...task } = store.get(cloud.id)!;
    store.update(id, { ...task, executionTarget: "local" });
    assert.equal(getWebhook(db, id)!.executionTarget, "local");
  } finally { db.close(); }
});

test("an automation table of an older build gains the execution target column, defaulting to this machine", async () => {
  const { ensureWebhookSchema, getWebhook } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    ensureWebhookSchema(db);
    db.exec("ALTER TABLE webhooks DROP COLUMN execution_target");
    assert.equal((db.prepare("PRAGMA table_info(webhooks)").all() as Array<{ name: string }>).some(column => column.name === "execution_target"), false);
    const id = randomUUID();
    db.prepare("INSERT INTO webhooks(id,name,target_kind,project_id,context,secret_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run(id, "Old", "project", "project", "Check", "hash", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    ensureWebhookSchema(db);
    assert.equal(getWebhook(db, id)!.executionTarget, "local");
  } finally { db.close(); }
});

test("AgentCore runs need an agent and a fresh worktree, and never run for an assistant", async () => {
  const { webhookInputSchema } = await import("../src/webhooks.js");
  const { cronInputSchema } = await import("../src/cron.js");
  const base = { name: "Cloud", target: { kind: "project", projectId: "project", engine: "claude" }, context: "Check files", executionTarget: "agentcore" };
  assert.equal(webhookInputSchema.parse(base).executionTarget, "agentcore");
  assert.throws(() => webhookInputSchema.parse({ ...base, executionMode: "command" }), /AgentCore runs need an agent automation/);
  assert.throws(() => webhookInputSchema.parse({ ...base, runInWorktree: false }), /AgentCore runs need a fresh worktree/);
  assert.throws(() => webhookInputSchema.parse({ ...base, target: { kind: "assistant", projectId: "project", assistantId: randomUUID() } }), /Assistant automations run on this machine/);
  assert.throws(() => webhookInputSchema.parse({ ...base, executionTarget: "elsewhere" }));
  const task = { name: "Cloud", prompt: "Check files", projectId: "project", ownerNodeId: randomUUID(), engine: "claude", sessionId: null, assistantId: null, enabled: true, schedule, executionTarget: "agentcore" };
  assert.equal(cronInputSchema.parse(task).executionTarget, "agentcore");
  assert.throws(() => cronInputSchema.parse({ ...task, runInWorktree: false }), /AgentCore runs need a fresh worktree/);
  assert.equal(cronInputSchema.parse({ ...task, engine: "pi" }).executionTarget, "agentcore");
  assert.throws(() => cronInputSchema.parse({ ...task, executionMode: "command", engine: null }), /AgentCore runs need an agent automation/);
});

const schedule = { frequency: "daily" as const, hour: 9, minute: 15, weekday: 1, timezone: "UTC" };
const legacyTask = (id: string, extra: Record<string, unknown> = {}) => ({
  name: "Nightly check", prompt: "Check the build", projectId: "project", ownerNodeId: randomUUID(), engine: "claude", sessionId: null, assistantId: null, enabled: true,
  pauseOnFailure: true, markForReview: true, hideFromHistory: false, bypassGuardian: false, runInWorktree: true, schedule,
  model: { provider: "claude", modelId: "claude-opus-5-5", reasoning: "high" }, tags: { managedTagIds: [], manualTags: ["nightly"] }, ...extra, id,
});

function seedLegacy(db: DatabaseSync, tasks: Array<ReturnType<typeof legacyTask>>): void {
  db.exec("CREATE TABLE cron_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_node_id TEXT NOT NULL, input TEXT NOT NULL, next_run INTEGER NOT NULL)");
  for (const { id, ...input } of tasks) db.prepare("INSERT INTO cron_tasks VALUES (?, ?, ?, ?, ?)").run(id, input.projectId, input.ownerNodeId, JSON.stringify(input), 1_900_000_000_000);
}

test("scheduled tasks of an older build become automations with the same id, schedule and next run, and the old table is kept as a copy", async () => {
  const { ensureWebhookSchema, getWebhook, listWebhooks } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const task = legacyTask(randomUUID());
    seedLegacy(db, [task]);
    ensureWebhookSchema(db);
    const automation = getWebhook(db, task.id)!;
    assert.equal(automation.trigger, "schedule");
    assert.deepEqual(automation.schedule, schedule);
    assert.equal(automation.nextRun, 1_900_000_000_000);
    assert.equal(automation.context, "Check the build");
    assert.equal(automation.pauseOnFailure, true);
    assert.equal(automation.ownerNodeId, task.ownerNodeId);
    assert.deepEqual(automation.model, { provider: "claude", modelId: "claude-opus-5-5" }, "the automation's model has no reasoning of its own");
    assert.equal(automation.reasoning, "high", "the reasoning level moves out of the model");
    assert.deepEqual(automation.tags.manualTags, ["nightly"]);
    assert.equal(listWebhooks(db).length, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM cron_tasks_premerge").get()!.n, 1, "the old rows stay as a copy");
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cron_tasks'").get(), undefined);
    ensureWebhookSchema(db);
    assert.equal(listWebhooks(db).length, 1, "starting again moves nothing twice");
  } finally { db.close(); }
});

test("a migrated scheduled task keeps its run history and no address can reach it", async () => {
  const { CronStore } = await import("../src/cron.js");
  const { hashWebhookSecret, webhookForSecret } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const task = legacyTask(randomUUID());
    seedLegacy(db, [task]);
    db.exec("CREATE TABLE cron_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, session_id TEXT, finished_at INTEGER, tags TEXT NOT NULL DEFAULT '[]', UNIQUE(task_id, due_at))");
    db.prepare("INSERT INTO cron_runs(id,task_id,due_at,status,error,session_id,finished_at) VALUES(?,?,?,'succeeded',NULL,'session',?)").run(randomUUID(), task.id, 1, 2);
    const store = new CronStore(db);
    const migrated = store.get(task.id)!;
    assert.equal(migrated.name, "Nightly check");
    assert.equal(migrated.lastRun?.status, "succeeded");
    assert.equal(store.list().length, 1);
    const stored = db.prepare("SELECT secret_hash FROM webhooks WHERE id = ?").get(task.id) as { secret_hash: string };
    assert.match(stored.secret_hash, /^[a-f0-9]{64}$/);
    assert.equal(webhookForSecret(db, "x".repeat(43)), undefined);
    assert.notEqual(stored.secret_hash, hashWebhookSecret("x".repeat(43)));
  } finally { db.close(); }
});

test("a webhook of an older build is untouched and keeps its address", async () => {
  const { ensureWebhookSchema, createWebhook, webhookForSecret, webhookInputSchema, getWebhook } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    ensureWebhookSchema(db);
    const { webhook, secret } = createWebhook(db, webhookInputSchema.parse({ name: "GitHub issues", target: { kind: "project", projectId: "project" }, context: "Triage it" }));
    ensureWebhookSchema(db);
    assert.equal(webhookForSecret(db, secret)?.id, webhook.id);
    assert.equal(getWebhook(db, webhook.id)!.trigger, "webhook");
    assert.equal(getWebhook(db, webhook.id)!.schedule, null);
  } finally { db.close(); }
});

test("an automation switches trigger: a webhook becomes scheduled and loses its address, then gets a new one back", async () => {
  const { createWebhook, updateAutomation, webhookForSecret, webhookInputSchema, getWebhook } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const base = { name: "Nightly", target: { kind: "project", projectId: "project", engine: "claude" }, context: "Check the build" };
    const { webhook, secret } = createWebhook(db, webhookInputSchema.parse(base));
    const scheduled = updateAutomation(db, webhook.id, webhookInputSchema.parse({ ...base, trigger: "schedule", schedule }), { now: Date.parse("2026-11-17T08:00:00Z") });
    assert.equal(scheduled.secret, null);
    assert.equal(scheduled.webhook.trigger, "schedule");
    assert.equal(scheduled.webhook.nextRun, Date.parse("2026-11-17T09:15:00Z"));
    assert.equal(webhookForSecret(db, secret), undefined, "the old address stops working");
    const again = updateAutomation(db, webhook.id, webhookInputSchema.parse({ ...base, trigger: "webhook" }));
    assert.ok(again.secret, "going back to a webhook makes a new address");
    assert.notEqual(again.secret, secret);
    assert.equal(webhookForSecret(db, again.secret!)?.id, webhook.id);
    assert.equal(getWebhook(db, webhook.id)!.nextRun, null);
  } finally { db.close(); }
});

test("an unchanged schedule keeps its next run when other settings are saved", async () => {
  const { createAutomation, updateAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const input = { name: "Nightly", target: { kind: "project", projectId: "project", engine: "claude" }, context: "Check the build", trigger: "schedule", schedule };
    const { webhook } = createAutomation(db, webhookInputSchema.parse(input), { ownerNodeId: randomUUID(), now: Date.parse("2026-11-17T08:00:00Z") });
    const renamed = updateAutomation(db, webhook.id, webhookInputSchema.parse({ ...input, name: "Nightly build check" }), { now: Date.parse("2026-11-17T12:00:00Z") });
    assert.equal(renamed.webhook.nextRun, webhook.nextRun);
    const moved = updateAutomation(db, webhook.id, webhookInputSchema.parse({ ...input, schedule: { ...schedule, hour: 10 } }), { now: Date.parse("2026-11-17T12:00:00Z") });
    assert.equal(moved.webhook.nextRun, Date.parse("2026-11-18T10:15:00Z"));
  } finally { db.close(); }
});

test("an automation's trigger decides which fields it may carry", async () => {
  const { webhookInputSchema } = await import("../src/webhooks.js");
  const base = { name: "x", target: { kind: "project", projectId: "p" }, context: "Do it" };
  assert.throws(() => webhookInputSchema.parse({ ...base, trigger: "schedule" }), /Choose when it runs/);
  assert.throws(() => webhookInputSchema.parse({ ...base, trigger: "webhook", schedule }), /Only a scheduled automation/);
  assert.throws(() => webhookInputSchema.parse({ ...base, trigger: "schedule", schedule, context: "" }), /needs instructions/);
  assert.throws(() => webhookInputSchema.parse({ ...base, trigger: "schedule", schedule, attachments: true }), /belong to webhook calls/);
  assert.throws(() => webhookInputSchema.parse({ ...base, trigger: "schedule", schedule, senders: { fields: ["a"], allowed: [] } }), /belong to webhook calls/);
  assert.equal(webhookInputSchema.parse({ ...base, trigger: "schedule", schedule }).trigger, "schedule");
  assert.equal(webhookInputSchema.parse(base).trigger, "webhook", "an input that names no trigger is a webhook, as before");
});

test("scheduled and webhook automations of one machine are listed together, and their id spaces do not meet", async () => {
  const { CronStore } = await import("../src/cron.js");
  const { createWebhook, listWebhooks, webhookInputSchema } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const store = new CronStore(db);
    const task = store.create({ name: "Report", prompt: "Report progress", projectId: "project", ownerNodeId: randomUUID(), engine: "claude", sessionId: null, assistantId: null, enabled: true, schedule } as never);
    const { webhook } = createWebhook(db, webhookInputSchema.parse({ name: "Hook", target: { kind: "project", projectId: "project" } }));
    assert.deepEqual(listWebhooks(db).map(item => [item.id, item.trigger]).sort(), [[task.id, "schedule"], [webhook.id, "webhook"]].sort());
    assert.deepEqual(store.list().map(item => item.id), [task.id], "the scheduler never sees a webhook");
    store.delete(task.id);
    assert.equal(listWebhooks(db).length, 1, "deleting a task leaves the webhook");
  } finally { db.close(); }
});

test("a schedule without a harness is refused when saved, because the scheduler could not read it back", async () => {
  const { createAutomation, updateAutomation, webhookInputSchema } = await import("../src/webhooks.js");
  const db = new DatabaseSync(":memory:");
  try {
    const base = { name: "Briefing", target: { kind: "assistant", projectId: "project", assistantId: randomUUID() }, context: "Brief me", runInWorktree: false };
    const scheduled = webhookInputSchema.parse({ ...base, trigger: "schedule", schedule });
    assert.throws(() => createAutomation(db, scheduled, { ownerNodeId: randomUUID() }), /needs an agent to run on/);
    const { webhook } = createAutomation(db, webhookInputSchema.parse(base));
    assert.throws(() => updateAutomation(db, webhook.id, scheduled, { ownerNodeId: randomUUID() }), /needs an agent to run on/);
    assert.equal(createAutomation(db, scheduled, { ownerNodeId: randomUUID(), engine: "claude" }).webhook.trigger, "schedule");
  } finally { db.close(); }
});
