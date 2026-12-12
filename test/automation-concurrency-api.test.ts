import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("a webhook with a limit of one runs its second call only after the first ends, and nothing is left waiting", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "automation-concurrency-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    child = await startDevNode(environment, node);
    const session = await signIn(environment, node);
    const created = await api<{ secret: string; automation: { id: string; maxConcurrent: number } }>(node, session, "POST", "/automations", {
      name: "Slow command", trigger: "webhook", executionMode: "command", target: { kind: "project", projectId: node.projects[0].id },
      context: "sleep 3", runInWorktree: false, maxConcurrent: 1,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.automation.maxConcurrent, 1);
    for (let call = 0; call < 2; call++) {
      const accepted = await fetch(`${node.url}/hooks/${created.body.secret}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.equal(accepted.status, 202);
    }
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try {
      const statuses = () => (db.prepare("SELECT status FROM automation_executions WHERE source_id = ? ORDER BY status").all(created.body.automation.id) as Array<{ status: string }>).map(row => row.status);
      const until = async (wanted: string[]) => { for (let i = 0; i < 100 && statuses().join() !== wanted.join(); i++) await sleep(100); assert.deepEqual(statuses(), wanted); };
      await until(["queued", "running"]);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM automation_wait_queue").get() as { n: number }).n, 1, "the waiting call is written down");
      await until(["succeeded", "succeeded"]);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM automation_wait_queue").get() as { n: number }).n, 0, "nothing stays in line once the runs ended");
    } finally { db.close(); }
  } finally {
    if (child) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});

test("a webhook whose line is full answers the next call with 429 and records it, while the calls in line still run", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "automation-queue-full-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    child = await startDevNode(environment, node);
    const session = await signIn(environment, node);
    const created = await api<{ secret: string; automation: { id: string; maxConcurrent: number; maxQueued: number } }>(node, session, "POST", "/automations", {
      name: "Small line", trigger: "webhook", executionMode: "command", target: { kind: "project", projectId: node.projects[0].id },
      context: "sleep 3", runInWorktree: false, maxConcurrent: 1, maxQueued: 1, pauseOnFailure: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.automation.maxConcurrent, created.body.automation.maxQueued], [1, 1]);
    const call = () => fetch(`${node.url}/hooks/${created.body.secret}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal((await call()).status, 202, "the first call starts");
    assert.equal((await call()).status, 202, "the second waits in line");
    const refused = await call();
    assert.equal(refused.status, 429, "the third finds the line full");
    assert.match(await refused.text(), /1 runs of this automation are already waiting/);
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try {
      const statuses = () => (db.prepare("SELECT status FROM automation_executions WHERE source_id = ? ORDER BY status").all(created.body.automation.id) as Array<{ status: string }>).map(row => row.status);
      const until = async (wanted: string[]) => { for (let i = 0; i < 100 && statuses().join() !== wanted.join(); i++) await sleep(100); assert.deepEqual(statuses(), wanted); };
      await until(["queued", "running"]);
      assert.equal(db.prepare("SELECT 1 FROM webhook_deliveries WHERE webhook_id = ? AND status = 'refused'").all(created.body.automation.id).length, 1, "the refusal is in the call history");
      await until(["succeeded", "succeeded"]);
      assert.equal((db.prepare("SELECT enabled FROM webhooks WHERE id = ?").get(created.body.automation.id) as { enabled: number }).enabled, 1, "a refused run does not pause the automation");
    } finally { db.close(); }
  } finally {
    if (child) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});
