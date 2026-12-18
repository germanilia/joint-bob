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

test("a turn keeps the flow of its request, and speech Bob did not act on is a turn of its own", () => {
  const trace = [
    { at: -2300, kind: "heard", text: "First words", detail: "Open" },
    { at: -40, kind: "heard", text: "End of the request", detail: "Quiet for 1.3 s after the last phrase. Bob waits 1.3 s." },
    { at: 0, kind: "route", text: "An app, by its name", detail: "Step: open · Calculator", ms: 180 },
    { at: 190, kind: "ask", text: "Press “Send” in Mail?", detail: "Not allowed", ms: 4200, failed: true },
    { at: 4400, kind: "reply", text: "my password is hunter2", detail: "Shown in the panel" },
  ];
  const turn = { sessionId: randomUUID(), id: randomUUID(), startedAt: "2026-12-18T16:01:00Z", durationMs: 4400,
    request: "Open the calculator", result: "", status: "failed", planner: "test", actions: ["Opening Calculator…"], trace };
  recordTurn(historyTurn.parse(turn));
  const stored = masterHistory(turn.sessionId)[0].trace!;
  assert.deepEqual(stored.slice(0, 4), trace.slice(0, 4));
  assert.equal(stored[4].text, "[Sensitive text omitted]");
  const missed = { ...turn, id: randomUUID(), status: "ignored", request: "Speech Bob did not act on",
    trace: [{ at: -900, kind: "heard", text: "Sound without words", failed: true }] };
  recordTurn(historyTurn.parse(missed));
  assert.equal(masterHistory(turn.sessionId)[1].status, "ignored");
  // The list of calls names a call after its first request, also when Bob recorded missed speech before it.
  const noisy = randomUUID(), quiet = randomUUID();
  recordTurn(historyTurn.parse({ ...missed, id: randomUUID(), sessionId: noisy, startedAt: "2026-12-18T16:02:00Z" }));
  recordTurn(historyTurn.parse({ ...turn, id: randomUUID(), sessionId: noisy, startedAt: "2026-12-18T16:03:00Z", request: "Open Notes" }));
  recordTurn(historyTurn.parse({ ...missed, id: randomUUID(), sessionId: quiet }));
  const calls = masterSessions(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(calls.filter(call => [noisy, quiet].includes(call.sessionId)).map(call => [call.request, call.startedAt, call.turns]),
    [["Speech Bob did not act on", "2026-12-18T16:01:00Z", 1], ["Open Notes", "2026-12-18T16:03:00Z", 2]]);
  assert.throws(() => historyTurn.parse({ ...turn, trace: [{ at: 0, kind: "audio", text: "raw" }] }));
  assert.throws(() => historyTurn.parse({ ...turn, trace: Array.from({ length: 201 }, () => trace[0]) }));
});
