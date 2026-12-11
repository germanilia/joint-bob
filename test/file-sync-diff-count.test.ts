// 2026-12-11: worktree pairs held 0.5–2.4 million differences, every status refresh counted all of them from the
// table, and the user's Mac read 130–160 MB/s for it. A pair's differences are now counted from their own index,
// and a status stops counting past COUNTED_DIFFERENCES.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { FileSyncDb, HIDDEN_DIFF, MIGRATIONS, SCHEMA_VERSION } from "../src/file-sync/db.js";
import { COUNTED_DIFFERENCES, NeedEngine, type NeedShare } from "../src/file-sync/need.js";

const SHARE = "worktrees:p1";

test("a status counts a pair's settled differences up to its limit and stores one more for 'more than'", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-fs-diff-count-"));
  const db = new FileSyncDb(path.join(dir, "file-sync.db"), "node-b");
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  db.writeTx(() => {
    db.insertShare({ share: SHARE, projectId: "p1", kind: "worktrees", root: dir, indexId: "gen1" });
    for (let i = 0; i < COUNTED_DIFFERENCES + 50; i++) db.putDiff(SHARE, "node-a", `w/${String(i).padStart(6, "0")}`, now - 60_000, "only-there");
    db.putDiff(SHARE, "node-a", "w/recent", now, "only-here");
    db.putDiff(SHARE, "node-a", "w/hidden", now - 60_000, HIDDEN_DIFF);
    db.putDiff(SHARE, "node-c", "w/other", now - 60_000, "only-here");
    db.putShadowClean(SHARE, "node-a", null, 0, now);
  });

  assert.equal(db.diffCount(SHARE, "node-a"), COUNTED_DIFFERENCES + 51, "every counted difference of the pair; the hidden one and node-c's are not");
  assert.equal(db.diffCount(SHARE, "node-a", now - 1000), COUNTED_DIFFERENCES + 50, "only those settled by then");
  assert.equal(db.diffCount(SHARE, "node-a", now - 1000, 7), 7, "a limit stops the count");
  assert.equal(db.diffCount(SHARE, "node-z", now - 1000, 7), 0);
  assert.equal(db.hasPendingDiff(SHARE, "node-a"), true);
  assert.equal(db.hasPendingDiff(SHARE, "node-z"), false);

  const counted: number[] = [];
  const share: NeedShare = { key: SHARE, phase: "shadow", rulesHash: "h", peers: () => ["node-a"], ignored: () => false };
  const need = new NeedEngine({
    db, nodeId: "node-b", clock: { now: () => now, setTimeout: () => ({ cancel() {} }) }, settleMs: 1000,
    share: (key) => key === SHARE ? share : undefined,
    localChanged: () => {}, comparisonChanged: (_key, _peer, differences) => { counted.push(differences); },
  });
  t.after(() => need.close());
  need.refresh(SHARE);
  assert.deepEqual(need.comparison(SHARE, "node-a"), { differences: COUNTED_DIFFERENCES + 1, cleanSince: null }, "more than the limit is stored as one more");
  assert.deepEqual(counted, [COUNTED_DIFFERENCES + 1]);
  assert.equal(need.differences(SHARE, "node-a", 0, 3).total, COUNTED_DIFFERENCES + 50, "the list of differences still has the exact total");
});

test("a file-sync database from before the counting index gains it when opened", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-fs-diff-index-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "file-sync.db");
  // A database as schema 6 left it: the migrations before the counting index, and nothing after.
  const raw = new DatabaseSync(file);
  raw.exec("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)");
  for (const script of MIGRATIONS.slice(0, 6)) raw.exec(script);
  raw.exec("INSERT INTO meta VALUES ('schema_version', '6'), ('node_id', 'node-b')");
  raw.close();
  const db = new FileSyncDb(file, "node-b");
  t.after(() => db.close());
  assert.equal(db.meta("schema_version"), String(SCHEMA_VERSION));
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    assert.ok(check.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'diffs_counted'").get(), "the index exists again");
  } finally { check.close(); }
});
