import assert from "node:assert/strict";
import test from "node:test";
import { pendingReviewsSignature, runningSignature } from "../public/app/running-signature.js";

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

test("the pending-reviews signature stays still on unchanged polls and moves when reviewable work changes", () => {
  const review = (overrides: Record<string, unknown> = {}) => ({
    id: "c1", path: "/c1.jsonl", title: "Fix it", agentId: "claude", agentLabel: "Claude Code",
    updatedAt: "2026-12-14T05:30:00.000Z", ...overrides,
  });
  const before = pendingReviewsSignature([project([review()])]);
  assert.equal(pendingReviewsSignature([project([review()])]), before, "an identical poll is no change");
  assert.equal(
    pendingReviewsSignature([project([review()]), project([review({ id: "c2", path: "/c2.jsonl" })], "p2")].reverse()),
    pendingReviewsSignature([project([review()]), project([review({ id: "c2", path: "/c2.jsonl" })], "p2")]),
    "project order is no change",
  );
  for (const changed of [
    review({ updatedAt: "2026-12-14T05:35:00.000Z" }),
    review({ title: "Renamed" }),
    review({ doneAt: "2026-12-14T05:36:00.000Z" }),
  ]) {
    assert.notEqual(pendingReviewsSignature([project([changed])]), before, JSON.stringify(changed));
  }
  assert.notEqual(pendingReviewsSignature([]), before, "clearing reviews changes the signature");
  assert.equal(pendingReviewsSignature(undefined), "");
});
