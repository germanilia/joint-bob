import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { addSharingMember, createSharingCluster, listResourceShares } from "../src/cluster-sharing-policy.js";
import { getOrCreateClusterIdentity, pinClusterPublicKey } from "../src/cluster-identity.js";
import {
  applyResourcePolicy, ensureResourceSharingSchema, getResourcePolicyState, listResourcePolicyDeliveries,
  registerLocalSharingResource, updateResourceSharing,
} from "../src/cluster-sharing.js";
import {
  applyOwnerTransfer, ownerTransferCandidates, pendingOwnerTransferNotices, signOwnerTransfer,
} from "../src/project-owner-transfer.js";

const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002", C = "00000000-0000-4000-8000-000000000003";
const D = "00000000-0000-4000-8000-000000000004";
const X = "10000000-0000-4000-8000-000000000001";
const T1 = "20000000-0000-4000-8000-000000000001", T2 = "20000000-0000-4000-8000-000000000002";

function node(id: string): DatabaseSync {
  const db = new DatabaseSync(":memory:"); db.exec("PRAGMA foreign_keys=ON");
  ensureResourceSharingSchema(db); getOrCreateClusterIdentity(db, id);
  db.exec("CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY)");
  createSharingCluster(db, { id: X, name: "X" }, A); addSharingMember(db, X, A, B, 1); addSharingMember(db, X, A, C, 1);
  return db;
}
/** Three members of X; A owns p and shares it with X; B and C hold A's statements. */
function cluster() {
  const nodes = { [A]: node(A), [B]: node(B), [C]: node(C) };
  for (const [id, db] of Object.entries(nodes)) for (const [other, peer] of Object.entries(nodes)) {
    if (id !== other) pinClusterPublicKey(peer, id, getOrCreateClusterIdentity(db, id).publicKey);
  }
  const a = nodes[A];
  a.prepare("INSERT INTO projects VALUES('p')").run();
  registerLocalSharingResource(a, A, { kind: "project", id: "p" });
  updateResourceSharing(a, A, "project", "p", 1, [{ clusterId: X, projectId: null }]);
  for (const peer of [B, C]) {
    deliver(a, A, nodes[peer], peer);
    nodes[peer].prepare("INSERT INTO projects VALUES('p')").run();
  }
  return { a, b: nodes[B], c: nodes[C], close: () => Object.values(nodes).forEach((db) => db.close()) };
}
function deliver(from: DatabaseSync, sender: string, to: DatabaseSync, recipient: string): void {
  for (const delivery of listResourcePolicyDeliveries(from).filter((item) => item.peerId === recipient)) applyResourcePolicy(to, recipient, sender, delivery.statement);
}

test("only members of a cluster the project is shared in can take it over", () => {
  const { a, b, close } = cluster();
  try {
    assert.deepEqual(ownerTransferCandidates(a, A, "p").map((candidate) => candidate.nodeId), [B, C]);
    assert.deepEqual(ownerTransferCandidates(b, B, "p"), []);
    assert.throws(() => signOwnerTransfer(a, A, "p", D, T1), /member of a cluster/);
    assert.throws(() => signOwnerTransfer(b, B, "p", C, T1), /Only the project's owner/);
  } finally { close(); }
});

test("the new owner takes the project over and every holder follows the signed transfer", () => {
  const { a, b, c, close } = cluster();
  try {
    const certificate = signOwnerTransfer(a, A, "p", B, T1);
    assert.equal(getResourcePolicyState(a, "project", "p").ownerNodeId, A, "signing alone changes nothing");

    assert.equal(applyOwnerTransfer(b, B, certificate), true);
    assert.deepEqual(getResourcePolicyState(b, "project", "p"), { kind: "project", resourceId: "p", ownerNodeId: B, generation: 3, deleted: false });
    assert.deepEqual(listResourceShares(b, "project", "p"), [{ clusterId: X, projectId: null }]);
    assert.deepEqual(pendingOwnerTransferNotices(b).map((notice) => notice.peerId).sort(), [A, C]);

    // A holder that has not heard of the transfer refuses the new owner's policy.
    assert.throws(() => deliver(b, B, c, C), /original owner cannot be changed/);
    assert.equal(applyOwnerTransfer(c, C, certificate), true);
    deliver(b, B, c, C);
    assert.equal(getResourcePolicyState(c, "project", "p").ownerNodeId, B);
    assert.deepEqual(listResourceShares(c, "project", "p"), [{ clusterId: X, projectId: null }]);

    assert.equal(applyOwnerTransfer(a, A, certificate), true);
    assert.deepEqual(pendingOwnerTransferNotices(a).map((notice) => notice.peerId), [C], "the old owner tells its other holders");
    assert.equal(listResourcePolicyDeliveries(a).length, 0, "the old owner's own statements are withdrawn");
    deliver(b, B, a, A);
    assert.deepEqual(getResourcePolicyState(a, "project", "p"), { kind: "project", resourceId: "p", ownerNodeId: B, generation: 3, deleted: false });

    // The new owner now changes sharing; the old one cannot.
    assert.equal(updateResourceSharing(b, B, "project", "p", 3, []).generation, 4);
    assert.throws(() => updateResourceSharing(a, A, "project", "p", 3, []), /original owner/);
    assert.throws(() => signOwnerTransfer(a, A, "p", C, T2), /Only the project's owner/);
  } finally { close(); }
});

test("transfers are idempotent and refuse tampering, stale and unknown state", () => {
  const { a, b, c, close } = cluster();
  try {
    const certificate = signOwnerTransfer(a, A, "p", B, T1);
    assert.deepEqual(signOwnerTransfer(a, A, "p", B, T1).body, certificate.body);
    assert.throws(() => applyOwnerTransfer(c, C, { ...certificate, body: { ...certificate.body, toNodeId: C } }), /signature/);
    b.prepare("DELETE FROM projects").run();
    assert.throws(() => applyOwnerTransfer(b, B, certificate), /does not have the project yet/);
    b.prepare("INSERT INTO projects VALUES('p')").run();
    assert.equal(applyOwnerTransfer(b, B, certificate), true);
    assert.equal(applyOwnerTransfer(b, B, certificate), false);
    // A retry with a new transfer id for the same hand-over is the same transfer.
    assert.equal(applyOwnerTransfer(b, B, signOwnerTransfer(a, A, "p", B, T2)), false);
    // A later sharing change on the owner makes an older certificate stale.
    updateResourceSharing(a, A, "project", "p", 2, [{ clusterId: X, projectId: null, nodeIds: [C] }]);
    deliver(a, A, c, C);
    assert.throws(() => applyOwnerTransfer(c, C, certificate), /Stale ownership transfer/);
  } finally { close(); }
});

test("the new owner leaves out shares into clusters it does not know", () => {
  const { a, b, close } = cluster();
  try {
    const H = "10000000-0000-4000-8000-000000000002";
    // A also shares p into a cluster only A belongs to; B has never heard of it.
    createSharingCluster(a, { id: H, name: "Home" }, A);
    updateResourceSharing(a, A, "project", "p", 2, [{ clusterId: X, projectId: null }, { clusterId: H, projectId: null }]);
    deliver(a, A, b, B);
    const certificate = signOwnerTransfer(a, A, "p", B, T1);
    assert.deepEqual(certificate.body.shares.map((share) => share.clusterId).sort(), [X, H].sort());
    assert.equal(applyOwnerTransfer(b, B, certificate), true);
    assert.equal(getResourcePolicyState(b, "project", "p").ownerNodeId, B);
    assert.deepEqual(listResourceShares(b, "project", "p"), [{ clusterId: X, projectId: null }]);
  } finally { close(); }
});
