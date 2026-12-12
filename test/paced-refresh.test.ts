import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { paced } from "../public/app/paced.js";

// 2026-12-12: every change notice started a read of the board, the running list or the conversation list, so each open page
// read them once or twice a second while conversations ran. Notices are paced; the last one is always followed by a read.
test("notice-driven refreshes run at once after a quiet spell, then at most once per gap, and always after the last notice", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  try {
    const runs: number[] = [];
    const schedule = paced(() => runs.push(Date.now()), 2_000, 100);
    schedule();
    mock.timers.tick(100);
    assert.deepEqual(runs, [1_000_100], "the first notice is answered at once");
    for (let at = 0; at < 1_500; at += 100) { schedule(); mock.timers.tick(100); }
    assert.equal(runs.length, 1, "notices inside the gap wait");
    mock.timers.tick(500);
    assert.deepEqual(runs, [1_000_100, 1_002_100], "one catch-up read at the end of the gap covers all of them");
    mock.timers.tick(10_000);
    assert.equal(runs.length, 2, "no read without a notice");
    schedule();
    mock.timers.tick(100);
    assert.equal(runs.length, 3, "after a quiet spell a notice is answered at once again");
  } finally { mock.timers.reset(); }
});
