import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { migrateAccountKeys } from "../src/account-keys.js";
import { accountIdFor } from "../src/accounts.js";

test("the migration moves each local user's rows to their account once", (t) => {
  const local = "11111111-1111-4111-8111-111111111111";
  const account = accountIdFor(local, "noam");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE cluster_node (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL);
    INSERT INTO cluster_node VALUES (1, '${local}');
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, home_node_id TEXT, account_id TEXT);
    INSERT INTO users VALUES ('u1', 'noam', NULL, '${account}');
    CREATE TABLE user_pins (username TEXT NOT NULL COLLATE NOCASE, project_id TEXT NOT NULL, PRIMARY KEY (username, project_id));
    INSERT INTO user_pins VALUES ('Noam', 'p1'), ('dana', 'p2');`);
  migrateAccountKeys(db);
  const rows = db.prepare("SELECT username, project_id FROM user_pins ORDER BY project_id");
  assert.deepEqual(rows.all().map((row) => [row.username, row.project_id]), [[account, "p1"], ["dana", "p2"]], "only local users' rows move");
  db.exec("INSERT INTO user_pins VALUES ('noam', 'p3')");
  const before = rows.all();
  migrateAccountKeys(db);
  assert.deepEqual(rows.all(), before, "it runs once");
});
