import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureHubSchema } from "../src/server/cluster-hubs.js";
import { EVENT_HISTORY_DAYS, housekeepReplication, INBOX_DAYS, SETTLED_PROMPT_DAYS } from "../src/server/replication-housekeeping.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-01T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const expired = (entityType: string) => ago((EVENT_HISTORY_DAYS[entityType] + 1) * DAY);

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  ensureHubSchema(db);
  return db;
}

function outbox(db: DatabaseSync, entityType: string, createdAt: string): string {
  const id = randomUUID();
  db.prepare("INSERT INTO replication_outbox VALUES(?,'node-a',?,?,'upsert','{}',?)").run(id, entityType, randomUUID(), createdAt);
  return id;
}

function relay(db: DatabaseSync, entityType: string, createdAt: string): string {
  const id = randomUUID();
  const event = { id, originNodeId: "node-b", entityType, entityKey: randomUUID(), operation: "upsert", payload: {}, createdAt };
  db.prepare("INSERT INTO cluster_v2_relay_log(cluster_id,event_id,event,signature,from_node_id) VALUES('cluster-1',?,?,'sig','node-b')").run(id, JSON.stringify(event));
  return id;
}

function ids(db: DatabaseSync, sql: string): string[] {
  return (db.prepare(sql).all() as unknown as Array<{ id: string }>).map((row) => row.id).sort();
}

test("usage and recent-conversation events expire after their windows; every other type stays however old", async () => {
  const db = database();
  const oldUsage = outbox(db, "model.usage", expired("model.usage"));
  const oldTask = outbox(db, "task", ago(365 * DAY));
  outbox(db, "user.recent", expired("user.recent"));
  const keptUsage = outbox(db, "model.usage", ago((EVENT_HISTORY_DAYS["model.usage"] - 1) * DAY));
  const freshRecent = outbox(db, "user.recent", ago(DAY));
  const delivery = db.prepare("INSERT INTO replication_deliveries VALUES(?,'peer',1,?,?,NULL)");
  delivery.run(oldUsage, ago(0), ago(0));
  delivery.run(freshRecent, ago(0), ago(0));

  const relayOldUsage = relay(db, "model.usage", expired("model.usage"));
  const relayOldTask = relay(db, "task", ago(365 * DAY));
  const relayOldRecent = relay(db, "user.recent", expired("user.recent"));
  const relayFreshRecent = relay(db, "user.recent", ago(DAY));
  const queue = db.prepare("INSERT INTO cluster_v2_hub_queue(event_id,cluster_id,slot,next_attempt_at) VALUES(?,'cluster-1','low',?)");
  queue.run(relayOldRecent, ago(0));
  queue.run(relayFreshRecent, ago(0));

  const result = await housekeepReplication(db, NOW);

  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_outbox"), [oldTask, keptUsage, freshRecent].sort());
  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_deliveries"), [freshRecent], "an expired event takes its delivery rows along");
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_relay_log"), [relayOldTask, relayFreshRecent].sort());
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_hub_queue"), [relayFreshRecent], "a queue row must not outlive its relay entry");
  assert.deepEqual(result, { expiredOutbox: 2, expiredRelay: 2, repeatedRecents: 0, expiredInbox: 0, deliveredHubQueue: 0, settledPrompts: 0 });
});

test("the newest outbox row stays even when expired, so its rowid is never reused", async () => {
  const db = database();
  const only = outbox(db, "model.usage", expired("model.usage"));
  await housekeepReplication(db, NOW);
  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_outbox"), [only]);

  const next = outbox(db, "task", ago(0));
  await housekeepReplication(db, NOW);
  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_outbox"), [next]);
});

function recentPayload(stamp: string, title: string): Record<string, unknown> {
  return { username: "ilia", projectId: "p", engine: "claude", sessionId: "s1", updatedAt: stamp, originNodeId: "node-a",
    recent: { projectId: "p", engine: "claude", sessionId: "s1", sessionPath: "~/s1.jsonl", title, openedAt: "2026-10-01T10:00:00.000Z", updatedAt: "2026-10-01T10:05:00.000Z" } };
}

function recentOutbox(db: DatabaseSync, payload: Record<string, unknown>, origin = "node-a"): string {
  const id = randomUUID();
  db.prepare("INSERT INTO replication_outbox VALUES(?,?,'user.recent','ilia:p:claude:s1','upsert',?,?)").run(id, origin, JSON.stringify(payload), ago(60_000));
  return id;
}

function recentRelay(db: DatabaseSync, payload: Record<string, unknown>): string {
  const id = randomUUID();
  const event = { id, originNodeId: "node-b", entityType: "user.recent", entityKey: "ilia:p:claude:s1", operation: "upsert", payload, createdAt: ago(60_000) };
  db.prepare("INSERT INTO cluster_v2_relay_log(cluster_id,event_id,event,signature,from_node_id) VALUES('cluster-1',?,?,'sig','node-b')").run(id, JSON.stringify(event));
  return id;
}

test("a recent-conversation event repeated word for word keeps only its highest stamp", async () => {
  const db = database();
  const repeatA = recentOutbox(db, recentPayload("2026-10-01T11:00:00.001Z", "A"));
  const changed = recentOutbox(db, recentPayload("2026-10-01T11:00:00.002Z", "B"));
  recentOutbox(db, recentPayload("2026-10-01T11:00:00.003Z", "A"));
  const otherOrigin = recentOutbox(db, recentPayload("2026-10-01T11:00:00.001Z", "A"), "node-c");
  const keptA = recentOutbox(db, recentPayload("2026-10-01T11:00:00.004Z", "A"));
  const newest = outbox(db, "task", ago(0));
  db.prepare("INSERT INTO replication_deliveries VALUES(?,'peer',1,?,?,NULL)").run(repeatA, ago(0), ago(0));

  // Stamps, not log order, pick the keeper: the copy logged last here is the stale one.
  const relayNewer = recentRelay(db, recentPayload("2026-10-01T11:00:00.009Z", "A"));
  const relayStale = recentRelay(db, recentPayload("2026-10-01T11:00:00.005Z", "A"));
  db.prepare("INSERT INTO cluster_v2_hub_queue(event_id,cluster_id,slot,next_attempt_at) VALUES(?,'cluster-1','low',?)").run(relayStale, ago(0));

  const result = await housekeepReplication(db, NOW);

  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_outbox"), [changed, otherOrigin, keptA, newest].sort());
  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_deliveries"), []);
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_relay_log"), [relayNewer]);
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_hub_queue"), []);
  assert.equal(result.repeatedRecents, 3);
});

test("inbox receipts expire after the inbox window", async () => {
  const db = database();
  const old = randomUUID(), fresh = randomUUID();
  db.prepare("INSERT INTO replication_inbox VALUES(?,'node-b',?)").run(old, ago((INBOX_DAYS + 1) * DAY));
  db.prepare("INSERT INTO replication_inbox VALUES(?,'node-b',?)").run(fresh, ago(DAY));

  const result = await housekeepReplication(db, NOW);

  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_inbox"), [fresh]);
  assert.equal(result.expiredInbox, 1);
});

test("delivered hub queue rows expire, but not while a sibling slot is pending", async () => {
  const db = database();
  const queue = db.prepare("INSERT INTO cluster_v2_hub_queue(event_id,cluster_id,slot,node_id,next_attempt_at,delivered_at) VALUES(?,'cluster-1',?,?,?,?)");
  const done = relay(db, "task", ago(0)), waiting = relay(db, "task", ago(0)), fresh = relay(db, "task", ago(0));
  queue.run(done, "low", "hub-1", ago(2 * DAY), ago(2 * DAY));
  queue.run(done, "high", "hub-2", ago(2 * DAY), ago(2 * DAY));
  queue.run(waiting, "low", "hub-1", ago(2 * DAY), ago(2 * DAY));
  queue.run(waiting, "high", null, ago(0), null);
  queue.run(fresh, "low", "hub-1", ago(60_000), ago(60_000));

  const result = await housekeepReplication(db, NOW);

  const left = (db.prepare("SELECT event_id, slot FROM cluster_v2_hub_queue").all() as unknown as Array<{ event_id: string; slot: string }>)
    .map((row) => `${row.event_id === waiting ? "waiting" : row.event_id === fresh ? "fresh" : "done"}:${row.slot}`).sort();
  assert.deepEqual(left, ["fresh:low", "waiting:high", "waiting:low"]);
  assert.equal(result.deliveredHubQueue, 2);
});

test("relay expiry and the repeat walk use the expiry index, not a scan of the log", async () => {
  const db = database();
  await housekeepReplication(db, NOW);
  const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT cluster_id, event_id FROM cluster_v2_relay_log WHERE json_extract(event,'$.entityType')=? AND json_extract(event,'$.createdAt')<? LIMIT 500`)
    .all("model.usage", ago(0)) as unknown as Array<{ detail: string }>).map((row) => row.detail).join("\n");
  assert.match(plan, /cluster_v2_relay_log_expiry/);
  const walk = (db.prepare(`EXPLAIN QUERY PLAN SELECT seq FROM cluster_v2_relay_log WHERE json_extract(event,'$.entityType')='user.recent' AND json_extract(event,'$.createdAt')>=? AND (json_extract(event,'$.createdAt')>? OR seq>?) ORDER BY json_extract(event,'$.createdAt'), seq LIMIT 500`)
    .all("", "", 0) as unknown as Array<{ detail: string }>).map((row) => row.detail).join("\n");
  assert.match(walk, /cluster_v2_relay_log_expiry \(<expr>=\? AND <expr>>\?\)/, "the repeat walk must resume by range, not rescan from the start");
});

test("a sent or removed queued prompt drops the events that carried its text; its removal and a waiting prompt stay", async () => {
  const db = database();
  db.exec("CREATE TABLE queued_prompt_tombstones (id TEXT PRIMARY KEY, queue_key TEXT NOT NULL)");
  db.prepare("INSERT INTO queued_prompt_tombstones VALUES('sent','project:conversation')").run();
  const old = ago((SETTLED_PROMPT_DAYS + 1) * DAY), fresh = ago(SETTLED_PROMPT_DAYS * DAY / 2);
  const queued = (operation: string, prompt: string, createdAt: string): { outbox: string; relay: string } => {
    const outboxId = randomUUID(), relayId = randomUUID();
    db.prepare("INSERT INTO replication_outbox VALUES(?,'node-a','conversation.queue',?,?,'{}',?)").run(outboxId, prompt, operation, createdAt);
    const event = { id: relayId, originNodeId: "node-b", entityType: "conversation.queue", entityKey: prompt, operation, payload: {}, createdAt };
    db.prepare("INSERT INTO cluster_v2_relay_log(cluster_id,event_id,event,signature,from_node_id) VALUES('cluster-1',?,?,'sig','node-b')").run(relayId, JSON.stringify(event));
    return { outbox: outboxId, relay: relayId };
  };
  const sentText = queued("upsert", "sent", old);
  const sentEdit = queued("upsert", "sent", old);
  const sentRemoval = queued("delete", "sent", old);
  const sentToday = queued("upsert", "sent", fresh);
  const waiting = queued("upsert", "waiting", ago(90 * DAY));
  const settings = queued("settings", "project:conversation", ago(90 * DAY));
  db.prepare("INSERT INTO cluster_v2_hub_queue(event_id,cluster_id,slot,next_attempt_at) VALUES(?,'cluster-1','low',?)").run(sentText.relay, ago(0));
  // The newest outbox row is never removed, whatever it is.
  const newest = outbox(db, "task", ago(0));

  const result = await housekeepReplication(db, NOW);

  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid, event_id, entity_key, created_at FROM replication_outbox WHERE entity_type='conversation.queue' AND created_at<?
    AND (created_at, rowid)>(?, ?) AND operation='upsert' AND rowid<(SELECT max(rowid) FROM replication_outbox) ORDER BY created_at, rowid LIMIT ?`)
    .all(old, "", 0, 500).map(row => row.detail).join("\n");
  assert.match(plan, /SEARCH replication_outbox USING INDEX replication_outbox_queued_prompts/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
  const kept = [sentRemoval, sentToday, waiting, settings];
  assert.deepEqual(ids(db, "SELECT event_id id FROM replication_outbox"), [...kept.map((entry) => entry.outbox), newest].sort());
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_relay_log"), kept.map((entry) => entry.relay).sort());
  assert.deepEqual(ids(db, "SELECT event_id id FROM cluster_v2_hub_queue"), [], "the dropped text is not delivered later either");
  assert.equal(result.settledPrompts, 4);
  assert.ok(sentEdit);

  // A node that never queued a prompt has no tombstone table.
  assert.equal((await housekeepReplication(database(), NOW)).settledPrompts, 0);
});

test("a page takes the write lock before it reads, so another process writing meanwhile does not fail the run", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { Worker } = await import("node:worker_threads");
  const directory = await mkdtemp(path.join(tmpdir(), "housekeeping-"));
  try {
    const file = path.join(directory, "node.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    ensureHubSchema(db);
    db.exec("BEGIN");
    for (let index = 0; index < 6000; index += 1) relay(db, "model.usage", expired("model.usage"));
    db.exec("COMMIT");
    // A second connection on its own thread commits writes all through the run, as the supervisor and workers do.
    const writer = new Worker(`
      const { DatabaseSync } = require("node:sqlite");
      const { workerData, parentPort } = require("node:worker_threads");
      const db = new DatabaseSync(workerData);
      db.exec("PRAGMA busy_timeout=5000");
      const insert = db.prepare("INSERT INTO cluster_v2_relay_log(cluster_id,event_id,event,signature,from_node_id) VALUES('cluster-2',?,'{}','sig','node-c')");
      let n = 0, stop = false;
      parentPort.on("message", () => { stop = true; });
      const tick = () => { if (stop) { db.close(); parentPort.postMessage(n); return; } for (let i = 0; i < 20; i += 1) insert.run("w" + (n += 1)); setImmediate(tick); };
      tick();
    `, { eval: true, workerData: file });
    try {
      const result = await housekeepReplication(db, NOW);
      assert.equal(result.expiredRelay, 6000);
    } finally {
      const written = new Promise<number>((resolve) => writer.once("message", resolve));
      writer.postMessage("stop");
      assert.ok(await written > 0, "the other connection wrote during the run");
      await writer.terminate();
      db.close();
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
