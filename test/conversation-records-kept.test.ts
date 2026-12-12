import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureConversationRecord, listConversationRecords } from "../src/conversation-records.js";
import { resolveDataDirectory } from "../src/data-directory.js";

// 2026-12-12: each list build and each worktree cleanup check read and built every record of the project: about
// 1.6 million records an hour on the Mac, and garbage collection paused the server for over a second.
test("a project's records are read once until conversation_records changes, on any connection", async () => {
  const projectId = `kept-${randomUUID()}`;
  const first = randomUUID(), second = randomUUID();
  await ensureConversationRecord(projectId, "pi", first, "fixture-node");
  const listed = await listConversationRecords(projectId);
  assert.deepEqual(listed.map((record) => record.sessionId), [first]);
  assert.equal(await listConversationRecords(projectId), listed, "an unchanged table answers from what was read");

  await ensureConversationRecord(projectId, "pi", second, "fixture-node");
  assert.deepEqual(new Set((await listConversationRecords(projectId)).map((record) => record.sessionId)), new Set([first, second]));

  const other = new DatabaseSync(path.join(resolveDataDirectory(), "node.db"));
  try { other.prepare("UPDATE conversation_records SET updated_at = ? WHERE project_id = ? AND session_id = ?").run("2030-01-01T00:00:00.000Z", projectId, first); }
  finally { other.close(); }
  const changed = await listConversationRecords(projectId);
  assert.equal(changed[0].sessionId, first, "another connection's write is seen, newest first");
  assert.equal(changed[0].updatedAt, "2030-01-01T00:00:00.000Z");
});
