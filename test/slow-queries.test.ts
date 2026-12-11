import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { FileSyncDb } from "../src/file-sync/db.js";
import { openNodeDatabase } from "../src/node-database.js";
import { callerOf, queryLabel, SLOW_QUERY_MS } from "../src/slow-queries.js";
import { untilNextWrite } from "../src/sqlite-generation.js";
import { watchSlowStatements } from "../src/sqlite-statements.js";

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

test("a slow statement is reported with its text and the function that ran it", (t) => {
  const reports: Array<{ sql: string; caller: string }> = [];
  const db = new DatabaseSync(":memory:");
  t.after(() => { watchSlowStatements(undefined, SLOW_QUERY_MS); db.close(); });
  db.exec("CREATE TABLE things(id INTEGER PRIMARY KEY)");
  db.prepare("INSERT INTO things(id) VALUES (?)").run(7);
  watchSlowStatements((sql, _durationMs) => reports.push({ sql, caller: callerOf() }), 5);
  const slow = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 5000000) SELECT count(*) AS n FROM c";
  function countMany() { return db.prepare(slow).get(); }
  assert.deepEqual({ ...countMany() as object }, { n: 5_000_000 });
  assert.deepEqual({ ...db.prepare("SELECT id FROM things WHERE id = ?").get(7) as object }, { id: 7 }, "fast: answered, not reported");
  assert.deepEqual(reports.map((report) => report.sql), [slow]);
  assert.equal(reports[0].caller, "countMany");
  assert.match(queryLabel(reports[0].sql), FIELD_TEXT);
});

test("node.db opened as the server opens it keeps answers until a table they read changes", (t) => {
  // 2.368.4 handed callers a wrapper around the database to time its statements; sqlite-generation.ts did not know
  // the wrapper as the statements' connection, so every kept answer was worked out again on each call.
  const dir = mkdtempSync(path.join(os.tmpdir(), "jb-slow-node-db-"));
  const db = openNodeDatabase(path.join(dir, "node.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(Object.getPrototypeOf(db), DatabaseSync.prototype);
  db.exec("CREATE TABLE things(id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE other(x)");
  db.prepare("INSERT INTO things(name) VALUES (?)").run("a");
  let computed = 0;
  const names = () => untilNextWrite(db, "slow-queries.names", () => { computed++; return db.prepare("SELECT name FROM things ORDER BY id").all().map((row) => (row as { name: string }).name); });
  assert.deepEqual(names(), ["a"]);
  assert.deepEqual(names(), ["a"]);
  db.prepare("INSERT INTO other(x) VALUES (1)").run();
  assert.deepEqual(names(), ["a"]);
  assert.equal(computed, 1, "kept across reads and a write to another table");
  db.prepare("INSERT INTO things(name) VALUES (?)").run("b");
  assert.deepEqual(names(), ["a", "b"]);
  assert.equal(computed, 2);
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
