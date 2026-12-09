import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CronStore } from "../src/cron.js";

test("legacy schedules and settled run history survive an upgrade and restart", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE cron_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, owner_node_id TEXT NOT NULL, input TEXT NOT NULL, next_run INTEGER NOT NULL);
    CREATE TABLE cron_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, session_id TEXT, finished_at INTEGER, UNIQUE(task_id, due_at));
    INSERT INTO cron_runs VALUES ('old-run', 'old-task', 10, 'succeeded', NULL, 'old-session', 11);`);
  const legacy = { name: "Report", prompt: "Report progress", projectId: "project", ownerNodeId: "11111111-1111-4111-8111-111111111111", engine: "claude", sessionId: null, enabled: true, schedule: { frequency: "daily", hour: 9, minute: 15, weekday: 1, timezone: "America/New_York" } };
  db.prepare("INSERT INTO cron_tasks VALUES (?, ?, ?, ?, ?)").run("old-task", legacy.projectId, legacy.ownerNodeId, JSON.stringify(legacy), 20);
  const store = new CronStore(db);
  const task = store.get("old-task");
  assert.ok(task);
  assert.deepEqual({ id: task.id, projectId: task.projectId, ownerNodeId: task.ownerNodeId, prompt: task.prompt, schedule: task.schedule, nextRun: task.nextRun, runInWorktree: task.runInWorktree }, {
    id: "old-task", projectId: legacy.projectId, ownerNodeId: legacy.ownerNodeId, prompt: legacy.prompt, schedule: legacy.schedule, nextRun: 20, runInWorktree: true,
  });
  const history = [{ id: "old-run", taskId: "old-task", dueAt: 10, status: "succeeded", error: null, sessionId: "old-session", finishedAt: 11, tags: [] }];
  assert.deepEqual(store.history(task.id), history);
  assert.deepEqual(task.lastRun, history[0]);
  const reopened = new CronStore(db);
  assert.deepEqual(reopened.list(), [task]);
  assert.deepEqual(reopened.history(task.id), history);
});
