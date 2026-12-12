/* Scale guard for work that runs again and again: a status refresh after every change to a share's differences, and
   the transfer loop's look at its queue. On 2026-12-11 both read whole tables each time. A refresh counted all of a
   pair's differences (0.5–2.4 million per peer on the Mac), and every minute 30,600 downloads blocked for disk space
   were unblocked, offered, refused and blocked again. The Mac read 130–160 MB/s from disk. The other file-sync tests
   seed a handful of rows, where reading a whole table costs nothing, so none of them noticed; the same count had been
   fixed once already, for 550,000 rows, and came back when the table grew.

   A time budget cannot tell these apart in a test: a test database sits in memory, where a full count of 300,000 rows
   is quick, while the Mac read it from a 15.7 GB file. So each guard measures the same work at two sizes, ten times
   apart. The cost may not grow with the table: the old code took about ten times as long at the larger size. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test, { type TestContext } from "node:test";
import { FileSyncDb } from "../src/file-sync/db.js";
import { NeedEngine, type NeedShare } from "../src/file-sync/need.js";
import { FILE, type IndexEntry } from "../src/file-sync/types.js";

const KEY = "worktrees:p1";

async function setup(t: TestContext, room: () => boolean = () => true) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-fs-hot-"));
  const db = new FileSyncDb(path.join(dir, "file-sync.db"), "node-b");
  db.writeTx(() => {
    db.insertShare({ share: KEY, projectId: "p1", kind: "worktrees", root: dir, indexId: "gen1" });
    db.updateShare(KEY, { fullScanAt: 1, rulesHash: "h" });
  });
  let now = 10_000_000;
  const share: NeedShare = { key: KEY, phase: "builtin", rulesHash: "h", kind: "worktrees", peers: () => ["p1"], available: () => true, ignored: () => false };
  const need = new NeedEngine({
    db, nodeId: "node-b", clock: { now: () => now, setTimeout: () => ({ cancel() {} }) }, settleMs: 1000,
    share: (key) => key === KEY ? share : undefined, localChanged: () => {}, comparisonChanged: () => {}, roomFor: room, shareKeys: () => [KEY],
  });
  t.after(() => { need.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  // The share's index is complete: its queue is kept (an empty one, computed now; the tests fill it).
  need.syncNeed(KEY);
  await need.idle();
  return { db, need, advance: (ms: number) => { now += ms; }, now: () => now };
}

function timed(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

/** The larger table may cost a little more (noise, a deeper index), never in proportion to its size. */
function assertFlat(what: string, small: number, large: number, floorMs: number): void {
  assert.ok(large < small * 3 + floorMs, `${what} grew with the table: ${Math.round(small)} ms, then ${Math.round(large)} ms with ten times the rows`);
}

test("a status refresh costs the same with 30,000 or 300,000 differences", { timeout: 180_000 }, async (t) => {
  const cost = async (rows: number) => {
    const { db, need, advance, now } = await setup(t);
    db.writeTx(() => {
      for (let i = 0; i < rows; i++) db.putDiff(KEY, "p1", `wt-${i % 300}/folder/file-${i}.ts`, now() - 60_000, "content");
      db.putShadowClean(KEY, "p1", null, 0, now());
    });
    need.refresh(KEY);
    assert.equal(need.comparison(KEY, "p1")?.differences, 10_001, "more than the counted limit");
    return timed(() => { for (let i = 0; i < 100; i++) { advance(1); need.refresh(KEY); } });
  };
  assertFlat("100 status refreshes", await cost(30_000), await cost(300_000), 150);
});

test("downloads blocked for disk space cost the same, 2,000 or 20,000 of them, while the disk has no room", { timeout: 180_000 }, async (t) => {
  const cost = async (rows: number) => {
    let room = false;
    const { db, need, advance, now } = await setup(t, () => room);
    db.writeTx(() => {
      for (let i = 0; i < rows; i++) {
        const target: IndexEntry = { path: `wt/f-${i}`, type: FILE, size: 10, mtimeMs: 1, mode: 0o644, sha256: i.toString(16).padStart(64, "0"), target: null, deleted: false, version: { p1: 1 }, modifiedBy: "p1", seq: i + 1 };
        db.putRemote(KEY, "p1", target);
        db.putNeed(KEY, { path: target.path, action: "fetch", fromPath: null, conflict: false, priority: 1, attempts: 1, nextAt: now() + 60_000, lastError: "Not enough free disk space", blocked: true, blockedAt: now(), target: { ...target, seq: 0 } });
      }
    });
    // The transfer loop: whatever it is offered is refused for space and blocked again, until nothing is left.
    const round = () => {
      for (;;) {
        const { items } = need.nextNeeds({ limit: 32 });
        if (!items.length) return;
        for (const item of items) need.block(KEY, item.path, "Not enough free disk space", { retryAfterMs: 60_000 });
      }
    };
    const ms = timed(() => { for (let i = 0; i < 5; i++) { advance(60_000); round(); } });
    assert.equal(db.needSummary(KEY).blocked, rows, "each still blocked");
    room = true;
    advance(60_000);
    assert.equal(need.nextNeeds({ limit: 32 }).items.length, 32, "room again: offered at the next look");
    return ms;
  };
  assertFlat("5 minutes of the transfer loop", await cost(2_000), await cost(20_000), 100);
});

// 2026-12-12: Contigos removed about 335 worktrees and the Mac queued 348,000 deletes in a worktrees share that stayed
// mid-pull while the deletes arrived. Every transfer pass read each of those deletes and kept none (the share was not
// handed out), and read the whole need table for the next retry time, twice per pass. The worker stayed at 100 %, its
// pull never ended, and the main thread's requests to it timed out after 60 s.
test("deletes of a share that is not handed out cost the same, 20,000 or 200,000 of them", { timeout: 180_000 }, async (t) => {
  const OPEN = "worktrees:open";
  const cost = async (rows: number) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "jb-fs-hot-"));
    const db = new FileSyncDb(path.join(dir, "file-sync.db"), "node-b");
    db.writeTx(() => {
      for (const key of [KEY, OPEN]) {
        db.insertShare({ share: key, projectId: key, kind: "worktrees", root: path.join(dir, key), indexId: "gen1" });
        db.updateShare(key, { fullScanAt: 1, rulesHash: "h" });
      }
    });
    const now = 10_000_000;
    const share = (key: string): NeedShare => ({ key, phase: "builtin", rulesHash: "h", kind: "worktrees", peers: () => ["p1"], available: () => true, ignored: () => false });
    const need = new NeedEngine({
      db, nodeId: "node-b", clock: { now: () => now, setTimeout: () => ({ cancel() {} }) }, settleMs: 1000,
      share: (key) => key === KEY || key === OPEN ? share(key) : undefined, localChanged: () => {}, comparisonChanged: () => {}, roomFor: () => true, shareKeys: () => [KEY, OPEN],
    });
    t.after(() => { need.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
    need.syncNeed(KEY);
    need.syncNeed(OPEN);
    await need.idle();
    db.writeTx(() => {
      for (let i = 0; i < rows; i++) {
        const target: IndexEntry = { path: `wt-${i % 300}/f-${i}`, type: FILE, size: 0, mtimeMs: 1, mode: 0o644, sha256: null, target: null, deleted: true, version: { p1: 2 }, modifiedBy: "p1", seq: 0 };
        db.putNeed(KEY, { path: target.path, action: "delete", fromPath: null, conflict: false, priority: 1 + (i % 2) * 4, attempts: 0, nextAt: 0, lastError: null, blocked: false, blockedAt: null, target });
      }
    });
    // The transfer loop's two looks per pass, with only the other share handed out.
    const ms = timed(() => {
      for (let i = 0; i < 50; i++) {
        need.nextNeeds({ limit: 32, actions: "fetch", shares: [OPEN] });
        assert.equal(need.nextNeeds({ limit: 32, actions: "local", shares: [OPEN] }).items.length, 0);
      }
    });
    assert.equal(need.nextNeeds({ limit: 32, actions: "local", shares: [KEY, OPEN] }).items.length, 32, "handed out again: its deletes are offered");
    return ms;
  };
  assertFlat("50 transfer passes", await cost(20_000), await cost(200_000), 100);
});
