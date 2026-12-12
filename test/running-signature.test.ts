import assert from "node:assert/strict";
import test from "node:test";
import { runningSignature } from "../public/app/running-signature.js";

const project = (sessions: Array<Record<string, unknown>>, projectId = "p1") => ({ projectId, projectName: "Joint Bob", sessions });
const turn = (overrides: Record<string, unknown> = {}) => ({ id: "c1", path: "/c1.jsonl", harnessId: "claude", title: "Fix it", turnRunning: true, backgroundRunning: false, updatedAt: "2026-12-12T20:00:00.000Z", ...overrides });

// 2026-12-12: every read of the running list (5 s, and every change notice) made each open page read the board, the Inbox,
// the system strip and the moves check again. Those readers follow a change to what runs, not a read.
test("the running list's signature moves with what runs, not with each line a running turn writes", () => {
  const before = runningSignature([project([turn()])]);
  assert.equal(runningSignature([project([turn({ updatedAt: "2026-12-12T20:00:05.000Z" })])]), before, "a turn that wrote another line is no change");
  assert.equal(runningSignature([project([turn()]), project([], "p2")].reverse()), runningSignature([project([turn()]), project([], "p2")]), "order is no change");
  for (const changed of [turn({ turnRunning: false }), turn({ backgroundRunning: true }), turn({ title: "Fixed" }), turn({ doneAt: "2026-12-12T20:01:00.000Z" }), turn({ executionNodeId: "homeserver" })]) {
    assert.notEqual(runningSignature([project([changed])]), before, JSON.stringify(changed));
  }
  assert.notEqual(runningSignature([project([turn(), turn({ id: "c2", path: "/c2.jsonl" })])]), before, "another conversation started");
  assert.notEqual(runningSignature([project([])]), before, "it stopped");
  assert.notEqual(runningSignature([]), runningSignature([project([])]), "a project came or went");
  assert.equal(runningSignature(undefined), "");
});
