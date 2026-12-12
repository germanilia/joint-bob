import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

// 2026-12-12: an event its receiver could not apply rolled the whole batch back. The sender gave every event in it the
// same retry time, so they came due together and were refused together again: 5,398 of the Mac's events had not
// reached Contigos since 2026-11-06. Each event now stands alone.
test("a peer's event that cannot be applied is left out of the receipt with its reason, and the rest of its batch is taken", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "joint-bob-replication-unapplied-"));
  const previous = process.env.PI_WEB_DATA_DIR;
  process.env.PI_WEB_DATA_DIR = dataDir;
  try {
    const suffix = Date.now();
    const store = await import(new URL(`../src/store.ts?unapplied=${suffix}`, import.meta.url).href);
    const names = await import(new URL(`../src/names.ts?unapplied=${suffix}`, import.meta.url).href);
    const replication = await import("../src/replication.ts");
    await store.importProject({ id: "project-batch", name: "project-batch", path: "/remote/project-batch", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, path.join(dataDir, "project-batch"));
    const origin = randomUUID();
    const name = (value: string, updatedAt: string) => ({
      id: randomUUID(), originNodeId: origin, entityType: "name.override", entityKey: "projects:project-batch", operation: "upsert" as const,
      payload: { scope: "projects" as const, key: "project-batch", name: value, updatedAt, originNodeId: origin }, createdAt: updatedAt,
    });
    const before = name("Before", "2026-02-01T00:00:00.000Z");
    // Its applier throws: the usage event it carries is missing.
    const malformed = { id: randomUUID(), originNodeId: origin, entityType: "model.usage", entityKey: randomUUID(), operation: "upsert" as const, payload: { projectId: "project-batch", originNodeId: origin }, createdAt: "2026-02-01T00:00:00.000Z" };
    // A kind this node does not know, from a newer peer.
    const unknown = { id: randomUUID(), originNodeId: origin, entityType: "no.such.kind", entityKey: "anything", operation: "upsert" as const, payload: {}, createdAt: "2026-02-01T00:00:00.000Z" };
    const after = name("After", "2026-02-02T00:00:00.000Z");

    const { received, unapplied } = await replication.receiveReplicationEvents({ events: [before, malformed, unknown, after] });
    assert.deepEqual(received, [before.id, after.id]);
    assert.deepEqual(unapplied, [{ id: malformed.id, reason: "Malformed usage replication event" }, { id: unknown.id, reason: "Unsupported replication event" }]);
    assert.equal((await names.projectNameOverrides())["project-batch"], "After");
    const db = openNodeDatabase(path.join(dataDir, "node.db"));
    try {
      const inbox = (db.prepare("SELECT event_id FROM replication_inbox").all() as Array<{ event_id: string }>).map((row) => row.event_id);
      assert.ok(inbox.includes(before.id) && inbox.includes(after.id));
      assert.ok(!inbox.includes(malformed.id) && !inbox.includes(unknown.id), "what was not applied is not marked received, so it can arrive again");
    } finally { db.close(); }
    // Sent again, the events taken stay taken and the others are still left.
    assert.deepEqual((await replication.receiveReplicationEvents({ events: [before, malformed, unknown, after] })).received, [before.id, after.id]);
    // Taken as one batch, as a conversation's move takes its records, any event that fails still fails all of it.
    await assert.rejects(replication.receiveReplicationBatch({ events: [name("Third", "2026-02-03T00:00:00.000Z"), malformed] }), /Malformed usage replication event/);
    assert.equal((await names.projectNameOverrides())["project-batch"], "After");
  } finally {
    if (previous === undefined) delete process.env.PI_WEB_DATA_DIR;
    else process.env.PI_WEB_DATA_DIR = previous;
    await rm(dataDir, { recursive: true, force: true });
  }
});
