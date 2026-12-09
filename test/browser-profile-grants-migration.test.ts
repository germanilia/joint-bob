import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BrowserStore } from "../src/browser-store.js";
import { openNodeDatabase } from "../src/node-database.js";

test("grant migrations preserve profile access across an upgrade and restart without widening it", (t) => {
  const previous = process.env.PI_WEB_DATA_DIR;
  const root = mkdtempSync(path.join(os.tmpdir(), "joint-bob-grants-migration-"));
  process.env.PI_WEB_DATA_DIR = root;
  t.after(() => { process.env.PI_WEB_DATA_DIR = previous; rmSync(root, { recursive: true, force: true }); });
  const node = randomUUID(), otherNode = randomUUID();
  const at = (projectId: string, conversationId = randomUUID(), nodeId = node) => ({ nodeId, projectId, conversationId, workspaceId: null });
  const file = path.join(root, "node.db");
  const db = openNodeDatabase(file);
  db.exec(`CREATE TABLE browser_sessions (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL, engine TEXT NOT NULL, conversationId TEXT NOT NULL,
    appNodeId TEXT NOT NULL, url TEXT, profileId TEXT, state TEXT NOT NULL,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, error TEXT);
    CREATE TABLE browser_profiles (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, label TEXT NOT NULL,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, stateEncrypted TEXT NOT NULL);
    CREATE TABLE cluster_node (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO cluster_node VALUES (1, '${node}', 'Home', 'http://home', 'then', 'then');
    INSERT INTO browser_profiles VALUES ('legacy-a','alpha','Alpha login','then','then','');
    INSERT INTO browser_profiles VALUES ('legacy-b','beta','Beta login','then','then','');
    INSERT INTO browser_sessions VALUES ('a','alpha','pi','conversation-a','node','https://example.com','legacy-a','closed','then','then',NULL);
    INSERT INTO browser_sessions VALUES ('a2','alpha','claude','conversation-a2','node','https://example.com','legacy-a','interrupted','then','then',NULL);
    INSERT INTO browser_sessions VALUES ('a3','alpha','pi','conversation-a','node','https://example.com','legacy-a','closed','then','later',NULL);`);
  db.close();

  for (let startup = 0; startup < 2; startup++) {
    const store = new BrowserStore();
    try {
      assert.deepEqual(store.profileGrants("legacy-a").map(({ scope, projectId, conversationId }) => ({ scope, projectId, conversationId })), [
        { scope: "conversation", projectId: "alpha", conversationId: "conversation-a" },
        { scope: "conversation", projectId: "alpha", conversationId: "conversation-a2" },
      ]);
      assert.deepEqual(store.profileGrants("legacy-b"), [], "unused profiles stay unshared");
      assert.equal(store.profileUsable("legacy-a", at("alpha", "conversation-a")), true);
      assert.equal(store.profileUsable("legacy-a", at("alpha", "conversation-a", otherNode)), true);
      assert.equal(store.profileUsable("legacy-a", at("alpha")), false);
    } finally { store.close(); }
  }

  // Restore the old sharing scopes before running the sharing migration.
  const upgraded = openNodeDatabase(file);
  upgraded.exec(`DELETE FROM browser_migrations WHERE id = 'profile-grants-sharing-scopes';
    INSERT INTO browser_profiles (id, projectId, label, createdAt, updatedAt, stateEncrypted, persistent, crossNodeAccess) VALUES ('island','gamma','Island login','then','then','',1,0);
    INSERT INTO browser_profile_grants (profileId, scope, projectId, conversationId, createdAt) VALUES ('island','global',NULL,NULL,'then'), ('island','project','gamma',NULL,'then'), ('legacy-b','global',NULL,NULL,'then');`);
  upgraded.close();
  for (let startup = 0; startup < 2; startup++) {
    const store = new BrowserStore();
    try {
      assert.deepEqual(store.profileGrants("island").map(({ scope, projectId, nodeId }) => ({ scope, projectId, nodeId })), [
        { scope: "node", projectId: undefined, nodeId: node },
        { scope: "project", projectId: "gamma", nodeId: node },
      ]);
      assert.equal(store.profileUsable("island", at("gamma")), true);
      assert.equal(store.profileUsable("island", at("gamma", undefined, otherNode)), false);
      assert.equal(store.profileUsable("legacy-b", at("alpha")), true, "global became this machine");
      assert.equal(store.profileUsable("legacy-b", at("alpha", undefined, otherNode)), false);
    } finally { store.close(); }
  }
});
