// A project's owner hands the project to another member of a cluster it is shared in.
// The owner signs a certificate naming the new owner. Every node that holds the project
// accepts the new owner on that certificate alone, exactly as members accept a lost twin's
// successor (cluster-succession.ts). The old owner keeps its copy and becomes a recipient.
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getOrCreateClusterIdentity, pinnedClusterPublicKey, signClusterMessage, verifyClusterMessage } from "./cluster-identity.js";
import { reissueResourcePolicy } from "./cluster-sharing.js";
import {
  getSharingCluster, listResourceShares, listSharingClusterMembers, setResourceShares, type ResourceShare,
} from "./cluster-sharing-policy.js";
import { ensureSelectedSharingSchema } from "./selected-sharing.js";

const DOMAIN = "project-owner-transfer";
const uuid = z.string().uuid().regex(/^[0-9a-f-]+$/);
const shareSchema = z.object({ clusterId: uuid, projectId: z.null(), nodeIds: z.array(uuid).min(1).max(1000).optional() }).strict();
export const ownerTransferBodySchema = z.object({
  transferId: uuid, projectId: z.string().min(1).max(300), fromNodeId: uuid, toNodeId: uuid,
  generation: z.number().int().safe().positive(), shares: z.array(shareSchema).max(1000),
}).strict();
export const ownerTransferCertificateSchema = z.object({
  body: ownerTransferBodySchema, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
}).strict();
export type OwnerTransferCertificate = z.infer<typeof ownerTransferCertificateSchema>;

export class OwnerTransferError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); }
}

export function ensureOwnerTransferSchema(db: DatabaseSync): void {
  ensureSelectedSharingSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cluster_v2_project_owner_transfers(
      transfer_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, from_node_id TEXT NOT NULL, to_node_id TEXT NOT NULL,
      generation INTEGER NOT NULL, certificate TEXT NOT NULL, recorded_at TEXT NOT NULL, UNIQUE(project_id,generation));
    CREATE TABLE IF NOT EXISTS cluster_v2_project_owner_transfer_deliveries(
      transfer_id TEXT NOT NULL, peer_id TEXT NOT NULL, context_kind TEXT NOT NULL, context_id TEXT NOT NULL,
      PRIMARY KEY(transfer_id,peer_id))`);
}

function policy(db: DatabaseSync, projectId: string): { owner: string; generation: number; deleted: boolean } | undefined {
  const row = db.prepare("SELECT owner_node_id,generation,deleted FROM cluster_v2_resource_policy WHERE kind='project' AND resource_id=?")
    .get(projectId) as { owner_node_id: string; generation: number; deleted: number } | undefined;
  return row && { owner: row.owner_node_id, generation: row.generation, deleted: row.deleted === 1 };
}

/** Open clusters the project is shared in that both nodes belong to. */
function sharedClusters(db: DatabaseSync, local: string, nodeId: string, shares: ResourceShare[]): string[] {
  return [...new Set(shares.map((share) => share.clusterId))].filter((clusterId) => {
    if (getSharingCluster(db, clusterId).closed) return false;
    const members = listSharingClusterMembers(db, clusterId).map((member) => member.nodeId);
    return members.includes(local) && members.includes(nodeId);
  });
}

/** Nodes this owner may hand `projectId` to: members of a cluster it is shared in whose key is pinned. */
export function ownerTransferCandidates(db: DatabaseSync, local: string, projectId: string): Array<{ nodeId: string; clusterIds: string[] }> {
  ensureOwnerTransferSchema(db);
  const state = policy(db, projectId);
  if (!state || state.owner !== local || state.deleted) return [];
  const shares = listResourceShares(db, "project", projectId);
  const nodes = new Set(shares.flatMap((share) => listSharingClusterMembers(db, share.clusterId).map((member) => member.nodeId)));
  nodes.delete(local);
  return [...nodes].sort().flatMap((nodeId) => {
    const clusterIds = sharedClusters(db, local, nodeId, shares);
    return clusterIds.length && pinnedClusterPublicKey(db, nodeId) ? [{ nodeId, clusterIds }] : [];
  });
}

/** The owner signs the hand-over. Nothing changes here until the new owner has accepted it. */
export function signOwnerTransfer(db: DatabaseSync, local: string, projectId: string, toNodeId: string, transferId: string): OwnerTransferCertificate {
  ensureOwnerTransferSchema(db);
  const recorded = db.prepare("SELECT certificate FROM cluster_v2_project_owner_transfers WHERE transfer_id=?").get(transferId) as { certificate: string } | undefined;
  if (recorded) return ownerTransferCertificateSchema.parse(JSON.parse(recorded.certificate));
  const state = policy(db, projectId);
  if (!state || state.deleted) throw new OwnerTransferError("Project not found", 404);
  if (state.owner !== local) throw new OwnerTransferError("Only the project's owner can hand it over", 403);
  if (!ownerTransferCandidates(db, local, projectId).some((candidate) => candidate.nodeId === toNodeId)) {
    throw new OwnerTransferError("The new owner must be a member of a cluster this project is shared in", 409);
  }
  const shares = listResourceShares(db, "project", projectId).map(({ clusterId, nodeIds }) => ({ clusterId, projectId: null, ...(nodeIds ? { nodeIds } : {}) }));
  const body = ownerTransferBodySchema.parse({ transferId, projectId, fromNodeId: local, toNodeId, generation: state.generation, shares });
  return { body, signature: signClusterMessage(db, local, DOMAIN, JSON.stringify(body)) };
}

function verify(db: DatabaseSync, local: string, certificate: OwnerTransferCertificate): void {
  const from = certificate.body.fromNodeId;
  const key = from === local ? getOrCreateClusterIdentity(db, local).publicKey : pinnedClusterPublicKey(db, from);
  if (!key) throw new OwnerTransferError("The old owner's key is not known here", 403);
  if (!verifyClusterMessage(key, DOMAIN, JSON.stringify(certificate.body), certificate.signature)) {
    throw new OwnerTransferError("Invalid ownership transfer signature", 403);
  }
}

/** Nodes `owner` currently shares the project with, each with one context to reach it by
    (SQLite takes the bare columns from the min(rowid) row). */
function activeRecipients(db: DatabaseSync, owner: string, projectId: string): Array<{ peer: string; kind: string; id: string }> {
  return db.prepare(`SELECT recipient_id peer,context_kind kind,context_id id,min(rowid) FROM cluster_v2_resource_contexts
    WHERE kind='project' AND resource_id=? AND active=1 AND json_extract(statement,'$.body.ownerNodeId')=?
    GROUP BY recipient_id`).all(projectId, owner) as unknown as Array<{ peer: string; kind: string; id: string }>;
}

function queueNotices(db: DatabaseSync, transferId: string, recipients: Array<{ peer: string; kind: string; id: string }>, skip: string[]): void {
  const insert = db.prepare("INSERT OR IGNORE INTO cluster_v2_project_owner_transfer_deliveries VALUES(?,?,?,?)");
  for (const recipient of recipients) if (!skip.includes(recipient.peer)) insert.run(transferId, recipient.peer, recipient.kind, recipient.id);
}

/** The shares the new owner can keep: clusters it knows and belongs to, nodes that are still members.
    The old owner may share into clusters the new owner was never in; those are left out. */
function keptShares(db: DatabaseSync, local: string, shares: OwnerTransferCertificate["body"]["shares"]): ResourceShare[] {
  const known = db.prepare("SELECT 1 FROM sharing_clusters WHERE id=?");
  return shares.flatMap((share): ResourceShare[] => {
    if (!known.get(share.clusterId) || getSharingCluster(db, share.clusterId).closed) return [];
    const members = listSharingClusterMembers(db, share.clusterId).map((member) => member.nodeId);
    if (!members.includes(local)) return [];
    if (!share.nodeIds) return [{ clusterId: share.clusterId, projectId: null }];
    const nodeIds = share.nodeIds.filter((nodeId) => members.includes(nodeId));
    return nodeIds.length ? [{ clusterId: share.clusterId, projectId: null, nodeIds }] : [];
  });
}

/**
 * Records the hand-over on this node: the project's policy, its tickets and every statement the old
 * owner made for it now belong to the new owner. On the new owner it takes the old shares it can keep
 * and reissues the policy; on the old and the new owner it queues the notice for the other holders.
 * Returns false when this node already had it.
 */
export function applyOwnerTransfer(db: DatabaseSync, local: string, input: unknown): boolean {
  ensureOwnerTransferSchema(db);
  const certificate = ownerTransferCertificateSchema.parse(input);
  const { transferId, projectId, fromNodeId, toNodeId, generation } = certificate.body;
  verify(db, local, certificate);
  db.exec("SAVEPOINT owner_transfer");
  try {
    const same = db.prepare("SELECT transfer_id FROM cluster_v2_project_owner_transfers WHERE project_id=? AND generation=? AND from_node_id=? AND to_node_id=?")
      .get(projectId, generation, fromNodeId, toNodeId);
    if (same) { db.exec("RELEASE owner_transfer"); return false; }
    const state = policy(db, projectId);
    if (!state) throw new OwnerTransferError("Project not found", 404);
    if (state.deleted) throw new OwnerTransferError("Project is deleted", 409);
    if (state.owner !== fromNodeId) throw new OwnerTransferError("The project has a different owner here", 409);
    if (state.generation > generation) throw new OwnerTransferError("Stale ownership transfer", 409);
    if (local === toNodeId && !db.prepare("SELECT 1 FROM projects WHERE id=?").get(projectId)) {
      throw new OwnerTransferError("This node does not have the project yet", 409);
    }
    const recipients = local === fromNodeId ? activeRecipients(db, fromNodeId, projectId) : [];
    db.prepare("INSERT INTO cluster_v2_project_owner_transfers VALUES(?,?,?,?,?,?,?)")
      .run(transferId, projectId, fromNodeId, toNodeId, generation, JSON.stringify(certificate), new Date().toISOString());
    db.prepare("UPDATE cluster_v2_resource_policy SET owner_node_id=?,generation=? WHERE kind='project' AND resource_id=?").run(toNodeId, generation, projectId);
    db.prepare(`UPDATE sharing_resource_owners SET owner_node_id=? WHERE owner_node_id=?
      AND ((kind='project' AND resource_id=?) OR (kind='ticket' AND project_id=?))`).run(toNodeId, fromNodeId, projectId, projectId);
    db.prepare("DELETE FROM cluster_v2_resource_contexts WHERE kind='project' AND resource_id=? AND json_extract(statement,'$.body.ownerNodeId')=?").run(projectId, fromNodeId);
    db.prepare("DELETE FROM cluster_v2_resource_deliveries WHERE kind='project' AND resource_id=? AND json_extract(statement,'$.body.ownerNodeId')=?").run(projectId, fromNodeId);
    if (local === fromNodeId) {
      // The project leaves this node's own sharing choices; the new owner decides from now on.
      db.prepare("DELETE FROM cluster_v2_share_selections WHERE kind='project' AND resource_id=?").run(projectId);
      db.prepare("DELETE FROM cluster_v2_workspace_inherited_shares WHERE project_id=?").run(projectId);
      queueNotices(db, transferId, recipients, [toNodeId]);
    }
    if (local === toNodeId) {
      setResourceShares(db, local, "project", projectId, keptShares(db, local, certificate.body.shares));
      reissueResourcePolicy(db, local, "project", projectId);
      // The old owner is told too: had the new policy reached it first, it would refuse it.
      queueNotices(db, transferId, activeRecipients(db, local, projectId), []);
    }
    db.exec("RELEASE owner_transfer");
    return true;
  } catch (error) {
    db.exec("ROLLBACK TO owner_transfer; RELEASE owner_transfer");
    throw error;
  }
}

export function pendingOwnerTransferNotices(db: DatabaseSync): Array<{ transferId: string; peerId: string; contextKind: "cluster" | "twin"; contextId: string; certificate: OwnerTransferCertificate }> {
  ensureOwnerTransferSchema(db);
  const rows = db.prepare(`SELECT d.transfer_id,d.peer_id,d.context_kind,d.context_id,t.certificate FROM cluster_v2_project_owner_transfer_deliveries d
    JOIN cluster_v2_project_owner_transfers t ON t.transfer_id=d.transfer_id ORDER BY t.recorded_at,d.peer_id`).all() as unknown as Array<{
    transfer_id: string; peer_id: string; context_kind: "cluster" | "twin"; context_id: string; certificate: string }>;
  return rows.map((row) => ({ transferId: row.transfer_id, peerId: row.peer_id, contextKind: row.context_kind, contextId: row.context_id,
    certificate: ownerTransferCertificateSchema.parse(JSON.parse(row.certificate)) }));
}

export function acknowledgeOwnerTransferNotice(db: DatabaseSync, transferId: string, peerId: string): void {
  db.prepare("DELETE FROM cluster_v2_project_owner_transfer_deliveries WHERE transfer_id=? AND peer_id=?").run(transferId, peerId);
}
