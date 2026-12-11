import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { FileSyncDb } from "../src/file-sync/db.js";
import { openNodeDatabase } from "../src/node-database.js";
import { onSlowNodeQuery, queryLabel, SLOW_QUERY_MS, timedStatement } from "../src/slow-queries.js";

// The worker's metric fields take only this (src/file-sync/bridge.ts FIELD_TEXT).
const FIELD_TEXT = /^[A-Za-z0-9_.:-]{0,32}$/;

test("a statement's label is its verb, first table and a hash of its text, short enough for a metric field", () => {
  const counted = "SELECT COUNT(*) AS n FROM (SELECT 1 FROM diffs INDEXED BY diffs_counted WHERE share = ? AND peer = ? LIMIT ?)";
  assert.match(queryLabel(counted), /^select\.diffs\.[0-9a-f]{8}$/);
  assert.match(queryLabel("INSERT INTO conversation_messages_with_a_long_name(id) VALUES (?)"), /^insert\.conversation_m\.[0-9a-f]{8}$/);
  assert.match(queryLabel("UPDATE need SET blocked = 0"), /^update\.need\./);
  assert.notEqual(queryLabel("SELECT 1 FROM a WHERE x = 1"), queryLabel("SELECT 1 FROM a WHERE x = 2"), "the hash tells statements of one table apart");
  for (const sql of [counted, "PRAGMA journal_mode = WAL", "  with recursive c(x) as (select 1) select x from c"]) assert.match(queryLabel(sql), FIELD_TEXT);
});

test("a timed statement reports a slow call with its label and caller, and answers like the statement", () => {
  const reports: Array<{ label: string; caller: string }> = [];
  const raw = { get: (id: number) => { const until = performance.now() + 5; while (performance.now() < until); return { id }; }, all: () => [1], run: () => ({ changes: 1 }), sourceSQL: "x" };
  const timed = timedStatement(raw, "SELECT id FROM things WHERE id = ?", (label, _durationMs, caller) => reports.push({ label, caller }), 1);
  function readThing() { return timed.get(7); }
  assert.deepEqual(readThing(), { id: 7 });
  assert.deepEqual(timed.all(), [1], "fast: nothing reported");
  assert.equal(timed.sourceSQL, "x", "everything else reaches the statement");
  assert.equal(reports.length, 1);
  assert.match(reports[0].label, /^select\.things\./);
  assert.match(reports[0].caller, /readThing/);
  assert.match(reports[0].caller, FIELD_TEXT);
});

test("an opened node database works as before through the timing wrapper", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-slow-node-db-"));
  const db = openNodeDatabase(path.join(dir, "node.db"));
  t.after(() => { onSlowNodeQuery(undefined); db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.ok(db instanceof DatabaseSync);
  onSlowNodeQuery(() => assert.fail("nothing here is slow"));
  db.exec("CREATE TABLE things(id INTEGER PRIMARY KEY, name TEXT)");
  db.exec("BEGIN");
  assert.equal(db.isTransaction, true);
  assert.equal(Number(db.prepare("INSERT INTO things(name) VALUES (?)").run("a").changes), 1);
  db.prepare("INSERT INTO things(name) VALUES (?)").run("b");
  db.exec("COMMIT");
  assert.deepEqual({ ...db.prepare("SELECT name FROM things WHERE id = ?").get(1) }, { name: "a" });
  assert.deepEqual([...db.prepare("SELECT name FROM things ORDER BY id").iterate()].map((row) => (row as { name: string }).name), ["a", "b"]);
  const statement = db.prepare("SELECT id FROM things");
  statement.setReadBigInts(true);
  assert.equal(typeof (statement.all()[0] as { id: unknown }).id, "bigint");
});

test("the file-sync database reports a write transaction that took too long, with the function that ran it", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-slow-fs-db-"));
  const reports: Array<{ kind: string; durationMs: number; caller: string }> = [];
  const db = new FileSyncDb(path.join(dir, "file-sync.db"), "node-a", { slow: (kind, durationMs, fields) => reports.push({ kind, durationMs, caller: fields.caller }) });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.writeTx(() => db.setMeta("fast", "1"));
  assert.deepEqual(reports, [], "fast work is not reported");
  function holdTheDatabase() { db.writeTx(() => { const until = performance.now() + SLOW_QUERY_MS + 20; while (performance.now() < until); }); }
  holdTheDatabase();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].kind, "transaction");
  assert.ok(reports[0].durationMs >= SLOW_QUERY_MS);
  assert.match(reports[0].caller, /holdTheDatabase/);
});
