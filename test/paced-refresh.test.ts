import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createPageActivity, IDLE_POLL_PAUSE_MS, paced } from "../public/app/paced.js";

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

test("page activity pauses background polling in hidden or unattended open tabs and wakes once on return", () => {
  let now = 10_000;
  let hidden = false;
  const page = createPageActivity({ now: () => now, isHidden: () => hidden });
  let wakes = 0;
  const stop = page.onWake(() => { wakes += 1; });

  assert.equal(page.active(), true);
  page.noteActivity();
  assert.equal(wakes, 0, "activity while already active does not trigger a wake");

  // Hidden tab pauses immediately and wakes once when visible again.
  hidden = true;
  assert.equal(page.active(), false);
  page.noteActivity();
  assert.equal(wakes, 0, "events while hidden do not wake polling");
  hidden = false;
  page.noteVisibility();
  assert.equal(page.active(), true);
  assert.equal(wakes, 1);

  // Open foreground / browser-executor tab left untouched past IDLE_POLL_PAUSE_MS pauses even while visible.
  now += IDLE_POLL_PAUSE_MS;
  assert.equal(page.active(), false);
  now += 60_000;
  page.noteActivity();
  assert.equal(page.active(), true);
  assert.equal(wakes, 2);

  // Even if no poller queried active() after the idle threshold elapsed, returning still fires wake once.
  now += IDLE_POLL_PAUSE_MS + 30_000;
  page.noteActivity();
  assert.equal(wakes, 3);

  stop();
  now += IDLE_POLL_PAUSE_MS + 1;
  page.noteActivity();
  assert.equal(wakes, 3, "unsubscribed wake listener is not called");
});
