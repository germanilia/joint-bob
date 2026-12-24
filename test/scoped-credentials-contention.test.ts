import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { ensurePeerEndpointSchema } from "../src/cluster-peer-endpoints.js";
import { addSharingMember, createSharingCluster } from "../src/cluster-sharing-policy.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { openNodeDatabase } from "../src/node-database.js";
import { receiveScopedCredentials } from "../src/server/scoped-credentials.js";

test("received credentials take the write lock before they read, so another process writing meanwhile does not fail them", async (context) => {
  const peer = randomUUID(), clusterId = randomUUID(), accountId = randomUUID();
  const localId = (await getClusterNode()).id;
  const db = await clusterV2Database();
  createSharingCluster(db, { id: clusterId, name: "Fixture" }, localId);
  addSharingMember(db, clusterId, localId, peer, 1);
  ensurePeerEndpointSchema(db);
  db.prepare("INSERT INTO cluster_v2_peer_endpoints(context_kind,context_id,node_id,name,url) VALUES('cluster',?,?,'Peer','http://127.0.0.1:9')").run(clusterId, peer);
  const account = {
    id: accountId, label: "Original", provider: "custom", scopes: [], grants: [{ clusterId, nodeId: localId }],
    variables: [{ name: "SYNTHETIC_KEY", kind: "value", value: "synthetic" }], updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const label = () => (db.prepare("SELECT label FROM secret_accounts WHERE id=?").get(accountId) as { label: string } | undefined)?.label;
  await receiveScopedCredentials(peer, { accounts: [account] });
  assert.equal(label(), "Original");

  const competing = openNodeDatabase(path.join(process.env.PI_WEB_DATA_DIR!, "node.db"));
  try {
    competing.exec("PRAGMA busy_timeout=0; CREATE TABLE contention_probe(value INTEGER); INSERT INTO contention_probe VALUES(0)");
    let attempted = false;
    let blocked = false;
    const prepare = DatabaseSync.prototype.prepare;
    const interception = context.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
      if (!attempted && sql.startsWith("INSERT INTO secret_accounts")) {
        attempted = true;
        // Another process commits after this delivery read its rules and before it writes.
        try { competing.exec("UPDATE contention_probe SET value=value+1"); }
        catch (error) { assert.equal((error as { errcode: number }).errcode, 5); blocked = true; }
      }
      return prepare.call(this, sql);
    });
    try { await receiveScopedCredentials(peer, { accounts: [{ ...account, label: "Updated" }] }); }
    finally { interception.mock.restore(); }
    assert.equal(attempted, true, "exercise the interleaving before the first write");
    assert.equal(blocked, true, "the delivery owns the write lock before it reads");
    assert.equal(label(), "Updated");

    // A refused delivery undoes what it already wrote and gives the lock back.
    await assert.rejects(receiveScopedCredentials(peer, {
      accounts: [{ ...account, label: "Must roll back" }, { ...account, id: randomUUID(), grants: [{ clusterId: randomUUID(), nodeId: null }] }],
    }), /Credential destination is not authorized/);
    assert.equal(label(), "Updated");
    competing.exec("UPDATE contention_probe SET value=value+1");
  } finally { competing.close(); }
});
