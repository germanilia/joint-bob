import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settingsDatabase } from "../src/settings-store.js";
import { historyTurn, recordTurn, masterSessions, masterHistory, deleteMasterSession } from "../src/bob-master/history.js";

test("Master Bob keeps encrypted local sessions with failures, redaction and targeted deletion", () => {
  const base = { sessionId: randomUUID(), id: randomUUID(), startedAt: "2026-12-17T13:01:00Z", durationMs: 312,
    request: "Find birds", result: "Opened search", status: "completed", planner: "test", actions: ["browser"] };
  recordTurn(historyTurn.parse(base));
  recordTurn(historyTurn.parse({ ...base, id: randomUUID(), startedAt: "2026-12-17T13:02:00Z",
    status: "failed", error: "No matching links", request: "password=private-marker" }));
  const other = { ...base, sessionId: randomUUID(), id: randomUUID(), status: "interrupted" };
  recordTurn(historyTurn.parse(other));
  const turns = masterHistory(base.sessionId);
  const sessions = masterSessions(Number.MAX_SAFE_INTEGER);
  assert.equal(sessions.length, 2);
  assert.equal(masterSessions(sessions[0].position)[0].turns, 2);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].error, "No matching links");
  assert.doesNotMatch(JSON.stringify(turns), /private-marker/);
  assert.doesNotMatch(JSON.stringify(settingsDatabase().prepare("SELECT * FROM bob_master_turns").all()), /Find birds|private-marker|Opened search/);
  assert.throws(() => historyTurn.parse({ ...base, audio: "no raw inputs" }));
  deleteMasterSession(base.sessionId);
  assert.deepEqual(masterHistory(base.sessionId), []);
  assert.deepEqual(masterHistory(other.sessionId), [other]);
});
