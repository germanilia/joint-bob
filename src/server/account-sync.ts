import type { DatabaseSync } from "node:sqlite";
import { getClusterNode } from "../cluster.js";
import { ensurePeerEndpointSchema, type PeerEndpoint } from "../cluster-peer-endpoints.js";
import { isTrustedTwin, listSharingClusterMembers, listSharingMemberships } from "../cluster-sharing-policy.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { ClusterV2HttpError } from "../cluster-v2-errors.js";
import { applyBlockNotice, ensureNodeBlockSchema, pendingBlockNotices, recordBlockNoticeDelivered, setNodeBlock } from "../node-blocks.js";
import { accountSnapshotsDue, ensureAccountReplicationSchema, recordAccountSnapshotDelivered, removeReplicatedUsersFromNode } from "../user-replication.js";
import { presentReplicationPeers, replicationPeers, signedPeerPost } from "./replication-v2.js";
import { peerAway } from "../peer-presence.js";
import { z } from "zod";
import { adoptTwinAdministrator, refreshLocalAccountIds } from "../auth.js";
import { adminAccountId } from "../ownership.js";
import { invitedTwin } from "./twin-sharing.js";
import { migrateAccountKeys, remapAccountKey } from "../account-keys.js";
import { accountClusterIds } from "../cluster-accounts.js";
import { ensureRelaySharingGroupSchema, relayPeerRequestAllowed } from "../relay/sharing-groups.js";

/** Keeps local account ids current (pairing twins changes them) and moves per-person
    rows along, then runs the one-time move from usernames to account ids. */
export async function syncLocalAccountIds(): Promise<void> {
  const db = await clusterV2Database();
  const changes = refreshLocalAccountIds();
  migrateAccountKeys(db);
  for (const change of changes) remapAccountKey(db, change.from, change.to);
}

const twinAdministratorSchema = z.object({
  username: z.string().min(1).max(80), email: z.string().max(254).nullable(),
  passwordHash: z.string().regex(/^[0-9a-f]+$/i).max(256), passwordSalt: z.string().regex(/^[0-9a-f]+$/i).max(256),
}).strict();
/**
 * Events waiting to go out still name the old account; the twin would file them under nobody.
 * The id is renamed in the key and the payload together: some events are checked for the two
 * agreeing, and one that fails that check is refused with every event sent alongside it.
 */
export function renameAccountInOutbox(db: DatabaseSync, originNodeId: string, from: string, to: string): void {
  db.prepare(`UPDATE replication_outbox SET entity_key = replace(entity_key, ?1, ?2), payload = replace(payload, ?1, ?2)
    WHERE origin_node_id = ?3 AND (instr(entity_key, ?1) > 0 OR instr(payload, ?1) > 0)`).run(from, to, originNodeId);
}

const ADOPT_RETRY_MS = 10 * 60_000;
const adoptAskedAt = new Map<string, number>();

/** Whether this machine already settled a live relationship in which it was the one that asked. Settling as
    the inviter, or on a revoked relationship, took nothing: counting it kept the Homeserver, which invited one
    twin and was invited by another within a minute, on its own administrator. */
export function tookTwinAdministrator(db: DatabaseSync, localNodeId: string): boolean {
  const settled = db.prepare(`SELECT a.relationship_id id FROM twin_administrator_adopted a
    JOIN cluster_v2_twin_relationships r ON r.relationship_id = a.relationship_id
    WHERE r.local_node_id = ? AND r.status = 'active'`).all(localNodeId) as unknown as Array<{ id: string }>;
  return settled.some((row) => invitedTwin(db, row.id, localNodeId));
}

/**
 * A machine that accepted a twin invitation takes the inviting machine's administrator: its
 * name and password. Twins are one person's machines and everything that person owns is
 * keyed by one account; with two names there are two accounts, and each twin refuses the
 * other's data as a stranger's. Asked once per twin relationship, so a password changed here
 * later is not taken back.
 */
export async function adoptTwinAdministrators(): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cluster_v2_twin_relationships'").get()) return;
  db.exec("CREATE TABLE IF NOT EXISTS twin_administrator_adopted (relationship_id TEXT PRIMARY KEY, adopted_at TEXT NOT NULL)");
  const open = db.prepare(`SELECT relationship_id id, peer_node_id peer FROM cluster_v2_twin_relationships
    WHERE local_node_id = ? AND status = 'active' AND relationship_id NOT IN (SELECT relationship_id FROM twin_administrator_adopted)`).all(local.id) as unknown as Array<{ id: string; peer: string }>;
  if (!open.length) return;
  const settle = (id: string): void => { db.prepare("INSERT OR IGNORE INTO twin_administrator_adopted VALUES (?, ?)").run(id, new Date().toISOString()); };
  const twins = open.map((row) => row.peer);
  for (const row of open) {
    // Only the first twin gives a machine its administrator. A later twin would rename it again, away from
    // the first twin's and from everything its sign-ins and data are keyed to.
    if (tookTwinAdministrator(db, local.id)) { settle(row.id); continue; }
    // The inviting machine keeps its administrator; the one that accepted asks.
    if (!invitedTwin(db, row.id, local.id)) { settle(row.id); continue; }
    if (!isTrustedTwin(db, local.id, row.peer) || Date.now() - (adoptAskedAt.get(row.id) ?? 0) < ADOPT_RETRY_MS) continue;
    const peer = presentReplicationPeers(db, local.id).find((item) => item.nodeId === row.peer);
    if (!peer) continue;
    adoptAskedAt.set(row.id, Date.now());
    try {
      const theirs = twinAdministratorSchema.parse(await signedPeerPost(peer, "/api/cluster/v2/twins/administrator", { relationshipId: row.id }));
      const before = adminAccountId(db);
      const change = adoptTwinAdministrator({ username: theirs.username, email: theirs.email, passwordHash: Buffer.from(theirs.passwordHash, "hex"), passwordSalt: Buffer.from(theirs.passwordSalt, "hex"), twinNodeIds: twins });
      const after = adminAccountId(db);
      if (change && before && after && before !== after) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'replication_outbox'").get()) renameAccountInOutbox(db, local.id, before, after);
        console.log(`This machine's administrator ${change.from} is now ${change.to}, the same account as on its twin ${peer.name}`);
      }
      settle(row.id);
    } catch (error) {
      // A twin on an older release has no answer yet (404); asked again later.
      console.warn(`Could not match the administrator with twin ${row.peer}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
}

const ACCOUNT_SYNC_INTERVAL_MS = 15_000;
let accountSyncAt = 0;
let accountSyncRunning = false;

/** Sends each peer the accounts allowed to sign in there, when its copy is stale. */
export async function flushAccountReplication(force = false): Promise<void> {
  if (accountSyncRunning || (!force && Date.now() - accountSyncAt < ACCOUNT_SYNC_INTERVAL_MS)) return;
  accountSyncRunning = true;
  accountSyncAt = Date.now();
  try {
    await adoptTwinAdministrators();
    await syncLocalAccountIds();
    const db = await clusterV2Database(), local = await getClusterNode();
    // A relay box shares only the relay's group with this node, and by design refuses accounts
    // from it (401). Asking every 15 s anyway filled both nodes' logs; send only where the peer
    // would accept, by the same rule it applies.
    ensureRelaySharingGroupSchema(db);
    const peers = presentReplicationPeers(db, local.id).filter((peer) => relayPeerRequestAllowed(db, local.id, peer.nodeId, "/api/cluster/v2/accounts/offline-mfa"));
    for (const due of accountSnapshotsDue(db, local.id, peers.map((peer) => peer.nodeId))) {
      const peer = peers.find((row) => row.nodeId === due.peer)!;
      try {
        try {
          await signedPeerPost(peer, "/api/cluster/v2/accounts/offline-mfa", due.snapshot);
        } catch (error) {
          if (!(error instanceof ClusterV2HttpError) || error.statusCode !== 404) throw error;
          // Older nodes reject unknown fields. Keep their password/MFA policy current,
          // but never send them TOTP material they do not understand.
          await signedPeerPost(peer, "/api/cluster/v2/accounts", {
            version: 2, accounts: due.snapshot.accounts.map(({ mfaSecret: _secret, ...account }) => account),
          });
        }
        recordAccountSnapshotDelivered(db, due.peer, due.digest);
      } catch (error) {
        console.warn(`Account delivery to ${due.peer} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }
  } finally {
    accountSyncRunning = false;
  }
}

/** Every node that shares a cluster with this one, as an endpoint. Blocked nodes are
    included: they need to hear about the block. */
function noticePeers(db: DatabaseSync, local: string): PeerEndpoint[] {
  ensurePeerEndpointSchema(db);
  const members = new Set<string>();
  for (const membership of listSharingMemberships(db, local)) {
    for (const member of listSharingClusterMembers(db, membership.clusterId)) if (member.nodeId !== local) members.add(member.nodeId);
  }
  const endpoints = db.prepare("SELECT node_id nodeId, name, url FROM cluster_v2_peer_endpoints WHERE node_id <> ?").all(local) as unknown as PeerEndpoint[];
  const byNode = new Map(endpoints.map((row) => [row.nodeId, row]));
  return [...members].map((node) => byNode.get(node)).filter((row): row is PeerEndpoint => Boolean(row));
}

export class NodeBlockError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

/** Blocks or unblocks `nodeId` on this node and queues notices to the cluster. */
export async function changeNodeBlock(nodeId: string, blocked: boolean): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  ensureNodeBlockSchema(db);
  ensureAccountReplicationSchema(db);
  if (nodeId === local.id) throw new NodeBlockError(400, "A node can't block itself");
  if (blocked && isTrustedTwin(db, local.id, nodeId)) throw new NodeBlockError(409, "Unpair this twin before blocking it");
  const peers = noticePeers(db, local.id);
  const name = peers.find((peer) => peer.nodeId === nodeId)?.name
    ?? (db.prepare("SELECT name FROM cluster_v2_peer_endpoints WHERE node_id = ? LIMIT 1").get(nodeId) as { name: string } | undefined)?.name;
  if (!name) throw new NodeBlockError(404, "Unknown node");
  setNodeBlock(db, nodeId, name, blocked, peers.map((peer) => peer.nodeId));
  // Either way its copy of our accounts changes: removed now, or re-sent after unblocking.
  db.prepare("DELETE FROM account_replication_deliveries WHERE peer_id = ?").run(nodeId);
  if (blocked) { removeReplicatedUsersFromNode(nodeId); forgetRoamingTo(db, nodeId); }
  await flushBlockNotices();
}

export async function flushBlockNotices(): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const endpoints = new Map(noticePeers(db, local.id).map((peer) => [peer.nodeId, peer]));
  for (const notice of pendingBlockNotices(db)) {
    const peer = endpoints.get(notice.peerId);
    if (!peer) { recordBlockNoticeDelivered(db, notice.peerId, notice.blockedNodeId, notice.updatedAt); continue; }
    if (peerAway(notice.peerId)) continue;
    try {
      await signedPeerPost(peer, "/api/cluster/v2/blocks/notice", { blockedNodeId: notice.blockedNodeId, blocked: notice.blocked, updatedAt: notice.updatedAt });
      recordBlockNoticeDelivered(db, notice.peerId, notice.blockedNodeId, notice.updatedAt);
    } catch (error) {
      console.warn(`Block notice to ${notice.peerId} failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
}

/** A notice from `blocker`. The node it blocks drops the blocker's accounts at once. */
export async function receiveBlockNotice(blocker: string, blockedNodeId: string, blocked: boolean, updatedAt: string): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!applyBlockNotice(db, blocker, blockedNodeId, blocked, updatedAt)) return;
  if (blockedNodeId === local.id) {
    ensureAccountReplicationSchema(db);
    db.prepare("DELETE FROM account_replication_deliveries WHERE peer_id = ?").run(blocker);
    if (blocked) { removeReplicatedUsersFromNode(blocker); forgetRoamingTo(db, blocker); }
  }
}

/** A block ends roaming at once: our people's profiles there are forgotten on both sides
    (that node drops its copies with their sign-in records). */
function forgetRoamingTo(db: DatabaseSync, nodeId: string): void {
  for (const table of ["account_roaming_nodes", "account_profile_deliveries", "account_forget_notices"]) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) db.prepare(`DELETE FROM ${table} WHERE node_id = ?`).run(nodeId);
  }
}

export type AccountNodeStatus = "home" | "signed in" | "can sign in" | "pending" | "not available";

/** The nodes one person can sign in to, as My nodes shows them: the nodes of the clusters
    they joined. A node is "not available" when blocked either way, with no more detail than
    for an offline one, and "signed in" once their profile went there. */
export async function accountNodes(accountId: string): Promise<Array<{ nodeId: string; name: string; status: AccountNodeStatus }>> {
  const db = await clusterV2Database(), local = await getClusterNode();
  ensurePeerEndpointSchema(db);
  ensureAccountReplicationSchema(db);
  const { roamingNodes } = await import("./roaming.js");
  const roaming = new Set(await roamingNodes(accountId));
  const reachable = new Map(replicationPeers(db, local.id).map((peer) => [peer.nodeId, peer]));
  const due = new Set(accountSnapshotsDue(db, local.id, [...reachable.keys()], 0).map((entry) => entry.peer));
  const clusters = accountClusterIds(db, accountId, listSharingMemberships(db, local.id).map((membership) => membership.clusterId));
  const theirs = new Set(clusters.flatMap((clusterId) => listSharingClusterMembers(db, clusterId).map((member) => member.nodeId)));
  const rows: Array<{ nodeId: string; name: string; status: AccountNodeStatus }> = [{ nodeId: local.id, name: local.name, status: "home" }];
  const seen = new Set<string>([local.id]);
  for (const peer of [...reachable.values(), ...noticePeers(db, local.id)]) {
    if (seen.has(peer.nodeId)) continue;
    seen.add(peer.nodeId);
    if (!theirs.has(peer.nodeId) && !isTrustedTwin(db, local.id, peer.nodeId)) continue;
    rows.push({ nodeId: peer.nodeId, name: peer.name, status: !reachable.has(peer.nodeId) ? "not available" : roaming.has(peer.nodeId) ? "signed in" : due.has(peer.nodeId) ? "pending" : "can sign in" });
  }
  return rows;
}
