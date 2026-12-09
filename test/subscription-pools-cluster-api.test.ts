import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { signedNodeRequest } from "./signed-node-request.js";
let root: string, environment: DevEnvironment, nodeA: SeededNode, nodeB: SeededNode;
let servers: Awaited<ReturnType<typeof startDevNode>>[] = [];
let sessionA: SignedIn, sessionB: SignedIn;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "jb-cluster-pools-")); environment = await seedDevEnvironment(root, 2); [nodeA, nodeB] = environment.nodes;
  servers = await Promise.all(environment.nodes.map(node => startDevNode(environment, node)));
  [sessionA, sessionB] = await Promise.all([signIn(environment, nodeA), signIn(environment, nodeB)]);
}, { timeout: 120_000 });
after(async () => { await Promise.all(servers.map(stopDevNode)); if (root) await rm(root, { recursive: true, force: true }); });

test("ordinary clusters require host consent and manager selection; revocation refuses cached proxy use", { timeout: 120_000 }, async () => {
  const created = await api<{ snapshot: { body: { clusterId: string } } }>(nodeA, sessionA, "POST", "/clusters", { name: "Pool access" });
  assert.equal(created.status, 201, JSON.stringify(created.body)); const clusterId = created.body.snapshot.body.clusterId;
  const invitation = await api<{ link: string }>(nodeA, sessionA, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
  assert.equal(invitation.status, 201, JSON.stringify(invitation.body));
  const joined = await api(nodeB, sessionB, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() }); assert.equal(joined.status, 201, JSON.stringify(joined.body));
  const managedHere = async (node: typeof nodeA, session: string) => (await api<{ clusters: Array<{ id: string; managedHere: boolean }> }>(node, session, "GET", "/provider-profiles/clusters")).body.clusters.find(({ id }) => id === clusterId)?.managedHere;
  assert.equal(await managedHere(nodeA, sessionA), true, "the manager may assign the cluster pool");
  assert.equal(await managedHere(nodeB, sessionB), false, "a member is told it cannot assign the cluster pool");
  const profile = await api<{ profile: { id: string } }>(nodeB, sessionB, "POST", "/provider-profiles", { label: "Hosted fixture", provider: "claude" }); assert.equal(profile.status, 201);
  const pool = await api<{ pool: { id: string } }>(nodeB, sessionB, "POST", "/provider-profiles/pools", { name: "Hosted pool", profileIds: [profile.body.profile.id], fallbackModels: {} }); assert.equal(pool.status, 201);
  const selection = { poolId: pool.body.pool.id, poolOwnerNodeId: nodeB.nodeId, expectedEpoch: 1 };
  assert.equal((await api(nodeA, sessionA, "POST", `/clusters/${clusterId}/subscription-pool`, selection)).status, 403, "naming a remote pool grants no access");
  assert.equal((await api(nodeB, sessionB, "POST", `/clusters/${clusterId}/subscription-pool`, selection)).status, 403, "host cannot select the cluster pool");
  const grantPath = `/provider-profiles/pools/${pool.body.pool.id}/cluster-grants/${clusterId}`;
  assert.equal((await api(nodeB, sessionB, "PUT", grantPath, { enabled: true })).status, 200);
  const offered = await api<{ pools: Array<{ poolId: string }> }>(nodeA, sessionA, "GET", `/clusters/${clusterId}/available-pools`); assert.equal(offered.status, 200, JSON.stringify(offered.body)); assert.ok(offered.body.pools.some(item => item.poolId === pool.body.pool.id));
  const assigned = await api(nodeA, sessionA, "POST", `/clusters/${clusterId}/subscription-pool`, selection); assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const manifest = { poolId: pool.body.pool.id, name: "Hosted pool", fallbackModels: {}, members: [{ profileId: profile.body.profile.id, provider: "claude", label: "Hosted fixture", position: 0 }] };
  const forged = await signedNodeRequest(environment, nodeB, nodeA, "POST", "/api/cluster/v2/subscription-pools/assign", { clusterId, expectedEpoch: 1, poolOwnerNodeId: nodeB.nodeId, manifest: { ...manifest, poolId: randomUUID() } }); assert.equal(forged.status, 403); await forged.arrayBuffer();
  assert.equal((await api(nodeB, sessionB, "PUT", grantPath, { enabled: false })).status, 200);
  const proxy = await signedNodeRequest(environment, nodeA, nodeB, "POST", "/api/cluster/v2/subscription-pools/proxy", { clusterId, poolId: pool.body.pool.id, profileId: profile.body.profile.id }); assert.equal(proxy.status, 403); await proxy.arrayBuffer();
  const retained = await api<{ assignment: { poolId: string } }>(nodeA, sessionA, "GET", `/clusters/${clusterId}/subscription-pool`); assert.equal(retained.body.assignment.poolId, pool.body.pool.id, "revocation never silently restores personal credentials");
  const removed = await api(nodeB, sessionB, "DELETE", `/provider-profiles/${profile.body.profile.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const emptied = await api<{ assignment: { poolId: string; manifest: { members: unknown[] } } }>(nodeA, sessionA, "GET", `/clusters/${clusterId}/subscription-pool`);
  assert.equal(emptied.body.assignment.poolId, pool.body.pool.id, "deleting the last profile keeps the mandatory pool rule");
  assert.deepEqual(emptied.body.assignment.manifest.members, []);
  const deleted = await api(nodeB, sessionB, "DELETE", `/provider-profiles/pools/${pool.body.pool.id}`);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  const cleared = await api<{ assignment: unknown }>(nodeA, sessionA, "GET", `/clusters/${clusterId}/subscription-pool`);
  assert.equal(cleared.body.assignment, null, "deleting the hosted pool clears the rule at the manager");
  const policy = { rules: [{ name: "blocked-fixture", action: "block", harness: "all" }] };
  assert.equal((await api(nodeB, sessionB, "PUT", `/clusters/${clusterId}/agent-policy`, { expectedEpoch: 1, sourceRelayNodeId: null, policy })).status, 403);
  const saved = await api(nodeA, sessionA, "PUT", `/clusters/${clusterId}/agent-policy`, { expectedEpoch: 1, sourceRelayNodeId: null, policy }); assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const stale = await api(nodeA, sessionA, "PUT", `/clusters/${clusterId}/agent-policy`, { expectedEpoch: 2, sourceRelayNodeId: null, policy }); assert.equal(stale.status, 409, JSON.stringify(stale.body));
});

test("deleting a replicated pool clears assignments hosted on its other twin", { timeout: 90_000 }, async () => {
  await pairTwinNodes(environment);
  const profile = await api<{ profile: { id: string } }>(nodeA, sessionA, "POST", "/provider-profiles", { label: "Twin fixture", provider: "claude" });
  assert.equal(profile.status, 201);
  const createdPool = await api<{ pool: { id: string } }>(nodeA, sessionA, "POST", "/provider-profiles/pools", { name: "Twin pool", profileIds: [profile.body.profile.id] });
  assert.equal(createdPool.status, 201);
  const poolId = createdPool.body.pool.id;
  await deliverPoolEvents(nodeA, nodeB, [profile.body.profile.id, poolId]);
  const replica = await api<{ pools: Array<{ id: string }> }>(nodeB, sessionB, "GET", "/provider-profiles/pools");
  assert.ok(replica.body.pools.some(pool => pool.id === poolId));
  const created = await api<{ snapshot: { body: { clusterId: string } } }>(nodeA, sessionA, "POST", "/clusters", { name: "Pool host cluster" });
  assert.equal(created.status, 201);
  const clusterId = created.body.snapshot.body.clusterId;
  const assigned = await api(nodeA, sessionA, "PUT", "/provider-profiles/pool-selection", { scope: "cluster", scopeId: clusterId, poolId });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const deleted = await api(nodeB, sessionB, "DELETE", `/provider-profiles/pools/${poolId}`);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  await deliverPoolEvents(nodeB, nodeA, [poolId]);
  const cleared = await api<{ assignment: unknown }>(nodeA, sessionA, "GET", `/clusters/${clusterId}/subscription-pool`);
  assert.equal(cleared.body.assignment, null, "the hosted assignment cleared when the deletion replicated");
});

async function deliverPoolEvents(source: SeededNode, target: SeededNode, ids: string[]): Promise<void> {
  const db = new DatabaseSync(path.join(source.dataDir, "node.db"), { readOnly: true });
  const rows = db.prepare(`SELECT event_id AS id,origin_node_id AS originNodeId,entity_type AS entityType,entity_key AS entityKey,operation,payload,created_at AS createdAt
    FROM replication_outbox WHERE origin_node_id=? AND entity_key IN (${ids.map(() => "?").join(",")}) ORDER BY rowid`).all(source.nodeId, ...ids);
  db.close();
  const events = rows.map(row => ({ ...row, payload: JSON.parse(String(row.payload)) }));
  assert.equal(events.length, ids.length);
  // Account sync normally records protocol support before the outbox offers a pool event.
  const peerDb = new DatabaseSync(path.join(target.dataDir, "node.db"));
  peerDb.prepare("INSERT OR IGNORE INTO account_replication_deliveries VALUES (?,?,?)").run(source.nodeId, "fixture", new Date().toISOString());
  peerDb.close();
  const receipt = await signedNodeRequest(environment, source, target, "POST", "/api/cluster/v2/events", { events });
  assert.equal(receipt.status, 200, await receipt.clone().text());
  assert.deepEqual((await receipt.json()).received, events.map(event => event.id));
}
