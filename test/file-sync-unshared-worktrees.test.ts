// A worktree file that differs only because one machine does not hold its worktree is no difference: 2026-12-11 such
// files were most of the Mac's 0.5–2.4 million differences per machine, and every table and status refresh grew with
// them. The pair is recorded in unshared_roots instead, which keeps the digest check off while the indexes cannot agree.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { FileSyncDb, type LocalEntry } from "../src/file-sync/db.js";
import { NeedEngine, type NeedShare } from "../src/file-sync/need.js";
import { FILE, type IndexEntry } from "../src/file-sync/types.js";

const KEY = "worktrees:p1";
const PEER = "p1";
const SHA = "a".repeat(64);
const SHA_2 = "b".repeat(64);

function entry(fields: Partial<IndexEntry>): IndexEntry {
  return { path: "f.txt", type: FILE, size: 1, mtimeMs: 1_000, mode: 0o644, sha256: SHA, target: null, deleted: false, version: {}, modifiedBy: PEER, seq: 1, ...fields };
}

function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-fs-unshared-"));
  const db = new FileSyncDb(path.join(dir, "file-sync.db"), "node-b");
  db.writeTx(() => {
    db.insertShare({ share: KEY, projectId: "p1", kind: "worktrees", root: dir, indexId: "gen1" });
    db.updateShare(KEY, { fullScanAt: 1, rulesHash: "h" });
  });
  const share = (): NeedShare => ({ key: KEY, phase: "builtin", rulesHash: "h", kind: "worktrees", peers: () => [PEER], available: () => true, ignored: () => false });
  const engines: NeedEngine[] = [];
  const start = () => {
    const need = new NeedEngine({
      db, nodeId: "node-b", clock: { now: () => 10_000_000, setTimeout: () => ({ cancel() {} }) }, settleMs: 1000,
      share: (key) => key === KEY ? share() : undefined, localChanged: () => {}, comparisonChanged: () => {},
    });
    engines.push(need);
    need.syncNeed(KEY);
    return need;
  };
  t.after(() => { for (const need of engines) need.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  let peerSeq = 0;
  const pull = async (need: NeedEngine, rows: Array<Partial<IndexEntry>>) => {
    const since = db.cursor(KEY, PEER)?.seq ?? 0;
    const entries = rows.map((fields) => entry({ ...fields, version: { [PEER]: ++peerSeq }, seq: peerSeq }));
    await need.storeRemote(KEY, PEER, since, { indexId: "peer-gen", maxSeq: peerSeq, digest: "0".repeat(64), prunedBelow: 0, builtinSince: 0, rulesHash: "h", entries, more: false });
  };
  const local = (need: NeedEngine, relative: string) => db.writeTx(() => {
    const row = db.share(KEY)!;
    const base = entry({ path: relative, sha256: SHA_2, version: { "node-b": row.maxSeq + 1 }, modifiedBy: "node-b" });
    const next: LocalEntry = { ...base, fsName: null, ino: 7, ctimeMs: 1, fsMtimeMs: base.mtimeMs, deletedAt: null, seq: row.maxSeq + 1 };
    db.putEntry(KEY, next);
    db.updateShare(KEY, { maxSeq: next.seq });
    need.localChangesInTx(KEY, [{ path: relative, after: next }]);
  });
  const diffs = () => db.diffsPage(KEY, PEER, Number.MAX_SAFE_INTEGER, 0, 100).map((row) => `${row.kind} ${row.path}`).sort();
  return { db, start, pull, local, diffs };
}

test("only worktrees both machines hold have differences; a worktree one of them starts to hold gets them", async (t) => {
  const { db, start, pull, local, diffs } = setup(t);
  const need = start();
  // This node uses "mine" and "both"; the peer holds "theirs" and "both", and of "mine" only its metadata.
  need.want(KEY, "mine/");
  need.want(KEY, "both/");
  local(need, "mine/a.ts");
  local(need, "both/d.ts");
  await pull(need, [{ path: "mine/.joint-bob-worktree/worktree.json" }, { path: "theirs/b.ts" }, { path: "both/c.ts" }]);
  need.syncComparison(KEY);
  await need.idle();
  assert.deepEqual(diffs(), ["only-here both/d.ts", "only-there both/c.ts", "only-there mine/.joint-bob-worktree/worktree.json"],
    "theirs/b.ts is not downloaded here and the peer holds nothing of mine/: no difference");
  assert.deepEqual(db.unsharedRoots(KEY, PEER), ["mine", "theirs"]);
  assert.equal(db.hasPendingDiff(KEY, PEER), true, "the indexes cannot agree: the digest check stays off");

  // The peer starts to hold "mine": this node's file there is a difference now.
  await pull(need, [{ path: "mine/x.ts" }]);
  assert.ok(diffs().includes("only-here mine/a.ts"));
  assert.ok(diffs().includes("only-there mine/x.ts"));
  assert.deepEqual(db.unsharedRoots(KEY, PEER), ["theirs"]);
  // A new file of this node in a worktree the peer does not hold stays out, and so does a new one of the peer's.
  local(need, "own/new.ts");
  await pull(need, [{ path: "theirs/e.ts" }]);
  assert.ok(!diffs().some((row) => row.endsWith("own/new.ts") || row.startsWith("only-there theirs/")));
  assert.deepEqual(db.unsharedRoots(KEY, PEER), ["own", "theirs"]);

  // This node starts to use "theirs": what the peer has there is a difference now.
  need.want(KEY, "theirs/");
  assert.ok(diffs().includes("only-there theirs/b.ts") && diffs().includes("only-there theirs/e.ts"));
  assert.deepEqual(db.unsharedRoots(KEY, PEER), ["own"]);
});

test("differences an older version stored for unshared worktrees go once, and the pair is marked unshared", async (t) => {
  const { db, start, pull, local, diffs } = setup(t);
  const first = start();
  first.want(KEY, "both/");
  first.want(KEY, "mine/");
  local(first, "mine/a.ts");
  await pull(first, [{ path: "theirs/b.ts" }, { path: "both/c.ts" }]);
  first.syncComparison(KEY);
  await first.idle();
  first.close();
  // What the version before this one stored: every one-sided worktree file was a difference.
  db.writeTx(() => {
    db.putDiff(KEY, PEER, "theirs/b.ts", 1, "only-there");
    db.putDiff(KEY, PEER, "mine/a.ts", 1, "only-here");
    // More than one cleanup transaction takes.
    for (let i = 0; i < 4_500; i++) db.putDiff(KEY, PEER, `theirs/bulk/${String(i).padStart(5, "0")}.ts`, 1, "only-there");
    db.deleteUnsharedRoot(KEY, PEER, "theirs");
    db.deleteUnsharedRoot(KEY, PEER, "mine");
    db.setMeta(`unshared_diffs:${KEY}`, "0");
  });
  assert.equal(db.diffCount(KEY, PEER), 4_503);
  const second = start();
  second.syncComparison(KEY);
  await second.idle();
  assert.deepEqual(diffs(), ["only-there both/c.ts"]);
  assert.deepEqual(db.unsharedRoots(KEY, PEER), ["mine", "theirs"]);
  assert.equal(db.meta(`unshared_diffs:${KEY}`), "1", "done once");
});
