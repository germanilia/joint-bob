// On 2026-12-13 a conversation started in Codex and switched straight to Pi. Contigos recorded the Pi segment with its
// link to the conversation; the homeserver, which came by the segment another way, wrote a newer copy without it. That
// copy replaced the link on every machine it reached, and the older copy with the link was then dropped as older: the
// Mac listed only the empty Codex segment and refused to open it. 38 segments Contigos linked had lost the link on the
// Mac and the homeserver.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

type Records = typeof import("../src/conversation-records.ts");
type Event = Parameters<Records["applyConversationRecordEvent"]>[1];

const PROJECT = "project";
const CONVERSATION = "2b5ec593-6095-4bbf-a037-8962d379c886";
const SEGMENT = "c5525ff7-3e4e-461e-b55d-df9f0bf5e1de";

function copyOf(origin: string, updatedAt: string, link?: { conversationId: string; segmentIndex: number }): Event {
  const record = { projectId: PROJECT, engine: "pi", sessionId: SEGMENT, createdAt: updatedAt, updatedAt, originNodeId: origin, taskId: null, ...(link ?? {}) };
  return {
    id: randomUUID(), originNodeId: origin, entityType: "conversation.record", entityKey: `${PROJECT}:pi:${SEGMENT}`, operation: "upsert", createdAt: updatedAt,
    payload: { projectId: PROJECT, engine: "pi", sessionId: SEGMENT, updatedAt, originNodeId: origin, record },
  };
}

function link(db: DatabaseSync): { conversation_id: string | null; segment_index: number } {
  return db.prepare("SELECT conversation_id, segment_index FROM conversation_records WHERE project_id = ? AND engine = 'pi' AND session_id = ?").get(PROJECT, SEGMENT) as { conversation_id: string | null; segment_index: number };
}

test("a newer copy of a segment's record without its conversation link keeps the link, in either order", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-record-links-"));
  const previous = process.env.JOINT_BOB_DATA_DIR;
  process.env.JOINT_BOB_DATA_DIR = path.join(root, "data");
  try {
    const records: Records = await import(`../src/conversation-records.ts?links=${Date.now()}`);
    const contigos = randomUUID(), homeserver = randomUUID();
    const linked = copyOf(contigos, "2026-12-13T15:58:16.547Z", { conversationId: CONVERSATION, segmentIndex: 1 });
    const unaware = copyOf(homeserver, "2026-12-13T15:59:29.670Z");

    const linkedFirst = new DatabaseSync(":memory:");
    records.ensureConversationRecordSchema(linkedFirst);
    records.applyConversationRecordEvent(linkedFirst, linked);
    records.applyConversationRecordEvent(linkedFirst, unaware);
    assert.deepEqual({ ...link(linkedFirst) }, { conversation_id: CONVERSATION, segment_index: 1 }, "the newer copy without the link does not erase it");

    const unawareFirst = new DatabaseSync(":memory:");
    records.ensureConversationRecordSchema(unawareFirst);
    records.applyConversationRecordEvent(unawareFirst, unaware);
    records.applyConversationRecordEvent(unawareFirst, linked);
    assert.deepEqual({ ...link(unawareFirst) }, { conversation_id: CONVERSATION, segment_index: 1 }, "the older copy's link fills the missing one");
    assert.equal((unawareFirst.prepare("SELECT origin_node_id FROM conversation_records").get() as { origin_node_id: string }).origin_node_id, homeserver, "and the newer copy is otherwise kept");
  } finally {
    if (previous === undefined) delete process.env.JOINT_BOB_DATA_DIR; else process.env.JOINT_BOB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("each machine sends the segment links it holds once, so machines that lost one take it back", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-record-links-republish-"));
  const previous = process.env.JOINT_BOB_DATA_DIR;
  process.env.JOINT_BOB_DATA_DIR = path.join(root, "data");
  const local = randomUUID(), homeserver = randomUUID();
  try {
    // A machine from before the fix: it holds the link, the settings table and its node id.
    await mkdir(process.env.JOINT_BOB_DATA_DIR, { recursive: true });
    const before = openNodeDatabase(path.join(process.env.JOINT_BOB_DATA_DIR, "node.db"));
    before.exec(`CREATE TABLE node_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
      CREATE TABLE cluster_node (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE conversation_records (project_id TEXT NOT NULL, engine TEXT NOT NULL, session_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        origin_node_id TEXT NOT NULL DEFAULT '', task_id TEXT, conversation_id TEXT, segment_index INTEGER NOT NULL DEFAULT 0, cron_task_id TEXT, silent_review_from TEXT, silent_review_until TEXT,
        PRIMARY KEY (project_id, engine, session_id))`);
    before.prepare("INSERT INTO cluster_node VALUES (1, ?, 'Contigos EC2', 'https://contigos.invalid', '2026-09-27T06:51:06.267Z', '2026-09-27T06:51:06.267Z')").run(local);
    const insert = before.prepare("INSERT INTO conversation_records (project_id, engine, session_id, created_at, updated_at, origin_node_id, conversation_id, segment_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run(PROJECT, "codex", CONVERSATION, "2026-12-13T15:57:12.625Z", "2026-12-13T15:57:51.910Z", local, null, 0);
    insert.run(PROJECT, "pi", SEGMENT, "2026-12-13T15:58:16.542Z", "2026-12-13T15:58:16.547Z", local, CONVERSATION, 1);
    before.close();

    const records: Records = await import(`../src/conversation-records.ts?links-republish=${Date.now()}`);
    await records.getConversationRecord(PROJECT, "pi", SEGMENT);
    const db = openNodeDatabase(path.join(root, "data", "node.db"));
    const sent = (): Event[] => (db.prepare("SELECT * FROM replication_outbox WHERE entity_type = 'conversation.record' ORDER BY rowid").all() as Array<Record<string, string>>)
      .map((row) => ({ id: row.event_id, originNodeId: row.origin_node_id, entityType: row.entity_type, entityKey: row.entity_key, operation: row.operation, payload: JSON.parse(row.payload), createdAt: row.created_at }));
    const events = sent();
    assert.deepEqual(events.map((event) => event.entityKey), [`${PROJECT}:pi:${SEGMENT}`], "only the linked segment is sent");
    assert.equal((events[0].payload as { updatedAt: string }).updatedAt, "2026-12-13T15:58:16.547Z", "at the record's own date");

    // The Mac holds the homeserver's newer copy without the link, and takes the link from it.
    const mac = new DatabaseSync(":memory:");
    records.ensureConversationRecordSchema(mac);
    records.applyConversationRecordEvent(mac, copyOf(homeserver, "2026-12-13T15:59:29.670Z"));
    records.applyConversationRecordEvent(mac, events[0]);
    assert.deepEqual({ ...link(mac) }, { conversation_id: CONVERSATION, segment_index: 1 });

    // Once: the next start sends nothing again.
    const again: Records = await import(`../src/conversation-records.ts?links-republish-again=${Date.now()}`);
    await again.getConversationRecord(PROJECT, "pi", SEGMENT);
    assert.equal(sent().length, 1);
    db.close();
  } finally {
    if (previous === undefined) delete process.env.JOINT_BOB_DATA_DIR; else process.env.JOINT_BOB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});
