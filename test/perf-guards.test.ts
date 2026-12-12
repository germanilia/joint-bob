import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureConversationRecordSchema } from "../src/conversation-records.js";
import { ensureHubSchema } from "../src/server/cluster-hubs.js";
import { ensureSecretSchema } from "../src/secrets.js";
import { EVENT_HISTORY_DAYS } from "../src/server/replication-housekeeping.js";

/* Guards for costs that came back after being fixed (2026-11-10 review): the fixes made one row cheaper
   while the tables kept growing. Each guard pins how a hot query reaches its rows on a table of the size
   a busy node really has, so a change that turns it back into a scan fails here and not in production.
   Plans are pinned rather than wall time: this suite runs on loaded machines. */

function plan(db: DatabaseSync, sql: string, ...values: string[]): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map((row) => row.detail).join("; ");
}

test("a conversation's projects are found through an index, not by reading every conversation record", () => {
  const db = new DatabaseSync(":memory:");
  ensureConversationRecordSchema(db);
  const insert = db.prepare("INSERT INTO conversation_records(project_id, engine, session_id, created_at, updated_at) VALUES(?, 'claude', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  db.exec("BEGIN");
  for (let index = 0; index < 20_000; index++) insert.run(`project-${index % 25}`, `session-${index}`);
  db.exec("COMMIT");
  // Used every two seconds per credential scope (scoped-credentials.ts) and on every conversation change (server.ts).
  const sql = "SELECT DISTINCT project_id FROM conversation_records WHERE engine=? AND session_id=?";
  const detail = plan(db, sql, "claude", "session-7");
  assert.match(detail, /SEARCH .*conversation_records_session/, detail);
  assert.deepEqual(db.prepare(sql).all("claude", "session-7").map((row) => row.project_id), ["project-7"]);
  const started = process.hrtime.bigint();
  for (let index = 0; index < 2_000; index++) db.prepare(sql).all("claude", `session-${index}`);
  // A scan of 20,000 rows 2,000 times takes seconds; the index takes a few milliseconds. The bound is loose on purpose.
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1_500, "2,000 lookups stay well under the cost of one scan each");
});

test("expiring old replicated events reaches them through the expiry indexes", () => {
  const db = new DatabaseSync(":memory:");
  ensureHubSchema(db);
  db.exec(`CREATE INDEX IF NOT EXISTS replication_outbox_expiry ON replication_outbox(entity_type, created_at);
    CREATE INDEX IF NOT EXISTS cluster_v2_relay_log_expiry ON cluster_v2_relay_log(json_extract(event,'$.entityType'), json_extract(event,'$.createdAt'));`);
  assert.match(plan(db, "SELECT event_id FROM replication_outbox WHERE entity_type=? AND created_at<? LIMIT 500", "model.usage", "2026-01-01"), /replication_outbox_expiry/);
  assert.match(plan(db, "SELECT cluster_id, event_id FROM cluster_v2_relay_log WHERE json_extract(event,'$.entityType')=? AND json_extract(event,'$.createdAt')<? LIMIT 500", "model.usage", "2026-01-01"), /cluster_v2_relay_log_expiry/);
});

test("replicated usage history stays bounded", () => {
  // Usage events were 78% of the relay log at a 30-day window. Raising the window again needs a reason and a measurement.
  assert.ok(EVENT_HISTORY_DAYS["model.usage"] <= 14);
  assert.ok(EVENT_HISTORY_DAYS["user.recent"] <= 7);
});

test("a page of a cluster's relay log starts where the last one ended instead of sorting the whole cluster", () => {
  const db = new DatabaseSync(":memory:");
  ensureHubSchema(db);
  const detail = plan(db, "SELECT seq,event,signature FROM cluster_v2_relay_log WHERE cluster_id=? AND seq>0 ORDER BY seq LIMIT 100", "cluster");
  assert.match(detail, /cluster_v2_relay_log_page \(cluster_id=\? AND seq>\?\)/);
  assert.doesNotMatch(detail, /TEMP B-TREE/);
});

test("the projects of every conversation a credential is assigned to are read in one statement through the session index", () => {
  const db = new DatabaseSync(":memory:");
  ensureConversationRecordSchema(db);
  ensureSecretSchema(db);
  const record = db.prepare("INSERT INTO conversation_records(project_id, engine, session_id, created_at, updated_at) VALUES(?, 'claude', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  const assign = db.prepare("INSERT INTO secret_assignments(scope_type, scope_id, account_id) VALUES('conversation', ?, ?)");
  db.exec("BEGIN");
  for (let index = 0; index < 20_000; index++) record.run(`project-${index % 25}`, `session-${index}`);
  for (let index = 0; index < 2_000; index++) assign.run(`claude:session-${index * 7}`, `account-${index % 3}`);
  assign.run("no-colon", "account-0");
  db.exec("COMMIT");
  // scoped-credentials.ts signatureRows: on 2026-12-12 the Mac ran one query per assignment (2,170) for each peer on
  // every administration pass. One statement reaches each assignment's records through conversation_records_session.
  const sql = `SELECT DISTINCT a.scope_id,r.project_id FROM secret_assignments a JOIN conversation_records r
    ON r.engine=substr(a.scope_id,1,instr(a.scope_id,':')-1) AND r.session_id=substr(a.scope_id,instr(a.scope_id,':')+1)
    WHERE a.scope_type='conversation' AND instr(a.scope_id,':')>0 ORDER BY a.scope_id,r.project_id`;
  const detail = plan(db, sql);
  assert.match(detail, /SEARCH r USING INDEX conversation_records_session \(engine=\? AND session_id=\?\)/, detail);
  assert.doesNotMatch(detail, /SCAN r\b/, detail);
  const rows = db.prepare(sql).all() as Array<{ scope_id: string; project_id: string }>;
  assert.equal(rows.length, 2_000);
  assert.deepEqual({ ...rows.find((row) => row.scope_id === "claude:session-7") }, { scope_id: "claude:session-7", project_id: "project-7" });
});
