// 2026-12-11: releases merged one after another restarted the user's Mac six times between 15:37
// and 16:02; each restart's first update check, two minutes later, found the next release. An
// automatic update now waits until the newest release has been out 15 minutes (the user's choice).
import assert from "node:assert/strict";
import test from "node:test";
import { releaseSettlesIn, scheduledUpdateStep } from "../src/updater.js";

const MINUTE = 60_000;

test("an automatic update waits until the newest release has been out 15 minutes, so a run of releases ends in one restart", () => {
  const now = Date.parse("2026-12-11T15:39:44.000Z");
  const published = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE).toISOString();
  const step = (releasePublishedAt: string | null, extra: Partial<Parameters<typeof scheduledUpdateStep>[0]> = {}) =>
    scheduledUpdateStep({ last: null, now, newer: true, turnsRecovering: 0, teamWorkRunning: 0, teamWaitedMs: 0, releasePublishedAt, ...extra });

  assert.equal(step(published(3)), "settle", "a release out three minutes may be followed by another");
  assert.equal(releaseSettlesIn(published(3), now), 12 * MINUTE, "the scheduler looks again when it has been out 15 minutes");
  assert.equal(step(published(15)), "install");
  assert.equal(releaseSettlesIn(published(15), now), 0);
  assert.equal(step(null), "install", "a release without a publish time is not held back");
  assert.equal(step(published(3), { newer: false }), "nothing");
  assert.equal(step(published(3), { last: { state: "failed", error: "Updater helper exited with 1", updatedAt: published(60) } }), "backoff", "a real failure still backs off first");
  assert.equal(step(published(20), { turnsRecovering: 1 }), "wait", "a settled release still waits for interrupted turns");
  assert.equal(releaseSettlesIn(new Date(now + 3 * 60 * MINUTE).toISOString(), now), 15 * MINUTE, "a clock behind the release feed waits one period at most");
});
