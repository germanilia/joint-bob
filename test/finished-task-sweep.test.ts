// Every shell an agent runs is a supervised task with a log file and a row. Nothing removed them
// while their conversation lived, so a machine collected 105,000 logs and a 224 MB supervisor.db.
// The hourly sweep removes tasks that finished more than three days ago, and only those.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

const exists = (file: string) => access(file).then(() => true, () => false);
const DAY = 86_400_000;

interface SupervisorStore {
  reserveTask(task: { id: string; identity: string; name: string; executable: string; args: string[]; cwd: string }): unknown;
  completeTask(id: string, result: { status: string; exitCode: number | null; signal: string | null; error: string | null }): unknown;
  close(): void;
}

test("the sweep removes tasks finished over three days ago and keeps recent and running ones", async () => {
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const root = resolveDataDirectory();
  const supervisorModule = "../scripts/supervisor-store.mjs";
  const { openSupervisorStore } = await import(supervisorModule) as { openSupervisorStore: (dataDirectory: string) => SupervisorStore };
  const { sweepFinishedTasks, FINISHED_TASK_RETENTION_MS, retentionDatabase } = await import("../src/server/conversation-delete.js");
  assert.equal(FINISHED_TASK_RETENTION_MS, 3 * DAY);

  const old = randomUUID(), recent = randomUUID(), running = randomUUID(), oldRunning = randomUUID();
  const store = openSupervisorStore(root);
  try {
    for (const id of [old, recent, running, oldRunning]) store.reserveTask({ id, identity: JSON.stringify(["project", "conversation"]), name: "A task", executable: "/bin/true", args: [], cwd: root });
    for (const id of [old, recent]) store.completeTask(id, { status: "completed", exitCode: 0, signal: null, error: null });
  } finally { store.close(); }
  const now = Date.now();
  const supervisor = new DatabaseSync(path.join(root, "supervisor.db"));
  try {
    const stamp = new Date(now - 4 * DAY).toISOString();
    supervisor.prepare("UPDATE supervisor_tasks SET started_at = ?, ended_at = ? WHERE id = ?").run(stamp, stamp, old);
    supervisor.prepare("UPDATE supervisor_completions SET created_at = ? WHERE task_id = ?").run(stamp, old);
    // A task that has run for four days has no completion and is never taken.
    supervisor.prepare("UPDATE supervisor_tasks SET started_at = ? WHERE id = ?").run(stamp, oldRunning);
  } finally { supervisor.close(); }

  const node = openNodeDatabase(path.join(root, "node.db"));
  node.exec("CREATE TABLE IF NOT EXISTS supervised_shell_calls(task_id TEXT PRIMARY KEY,state TEXT NOT NULL,foreground_until INTEGER NOT NULL)");
  for (const id of [old, recent, running, oldRunning]) node.prepare("INSERT INTO supervised_shell_calls VALUES (?, 'returned', 0)").run(id);
  node.close();
  const files = (id: string) => [path.join(root, "background-tasks", `${id}.log`), path.join(root, "shell-exits", id)];
  for (const id of [old, recent, running, oldRunning]) for (const file of files(id)) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, "output\n"); }

  assert.equal(await sweepFinishedTasks(now, root), 1);

  for (const file of files(old)) assert.equal(await exists(file), false, `${file} is gone`);
  for (const id of [recent, running, oldRunning]) for (const file of files(id)) assert.equal(await exists(file), true, `${file} stays`);
  const after = new DatabaseSync(path.join(root, "supervisor.db"), { readOnly: true });
  try {
    assert.deepEqual((after.prepare("SELECT id FROM supervisor_tasks ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id), [recent, running, oldRunning].sort());
    assert.deepEqual((after.prepare("SELECT task_id FROM supervisor_completions").all() as Array<{ task_id: string }>).map((row) => row.task_id), [recent]);
  } finally { after.close(); }
  assert.deepEqual((retentionDatabase().prepare("SELECT task_id FROM supervised_shell_calls ORDER BY task_id").all() as Array<{ task_id: string }>).map((row) => row.task_id), [recent, running, oldRunning].sort());
  // A second sweep finds nothing left to take.
  assert.equal(await sweepFinishedTasks(now, root), 0);
});

test("the sweep does nothing on a machine that has never supervised a task", async () => {
  const { sweepFinishedTasks } = await import("../src/server/conversation-delete.js");
  assert.equal(await sweepFinishedTasks(Date.now(), path.join((await import("../src/data-directory.js")).resolveDataDirectory(), "absent")), 0);
});
