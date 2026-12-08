import { z } from "zod";
import { AuthError, beginAccountMfaEnrollment, confirmAccountMfaEnrollment, listLocalUsers, remoteGatewaySetup, saveRemoteGatewaySetup, visitorClusterIds, verifyAccountMfa, type VerifyRemoteMfa } from "../auth.js";
import { getClusterNode } from "../cluster.js";
import { isTrustedTwin, listSharingMemberships, listSharingClusterMembers } from "../cluster-sharing-policy.js";
import { ClusterV2HttpError } from "../cluster-v2-errors.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { accountSnapshotFor } from "../user-replication.js";
import { replicationPeers, signedPeerPost } from "./replication-v2.js";

export const remoteMfaSchema = z.object({
  accountId: z.string().regex(/^[0-9a-f]{32}$/),
  proof: z.string().regex(/^[0-9a-f]{64}$/),
  code: z.string().trim().min(1).max(64),
}).strict();

/** Only an eligible, signed peer with password proof can ask home to consume a factor. */
export async function receiveRemoteMfa(sender: string, input: unknown): Promise<void> {
  const { accountId, proof, code } = remoteMfaSchema.parse(input);
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!replicationPeers(db, local.id).some(peer => peer.nodeId === sender)
    || !accountSnapshotFor(db, local.id, sender).accounts.some(account => account.accountId === accountId)) {
    throw new AuthError(403, "Sign-in is not available on this node");
  }
  const user = listLocalUsers().find(user => user.accountId === accountId && !user.disabled);
  if (!user) throw new AuthError(403, "Sign-in is not available on this node");
  verifyAccountMfa(user.userId, proof, code);
}

/** Local membership and opt-outs still apply when home cannot answer. */
export async function authorizeRemoteSignIn(homeNodeId: string, accountId: string): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const allowedClusters = new Set(visitorClusterIds(accountId));
  const allowed = isTrustedTwin(db, local.id, homeNodeId) || listSharingMemberships(db, local.id).some(membership =>
    allowedClusters.has(membership.clusterId) && listSharingClusterMembers(db, membership.clusterId).some(member => member.nodeId === homeNodeId));
  if (!allowed || !replicationPeers(db, local.id).some(peer => peer.nodeId === homeNodeId)) throw new AuthError(403, "Sign-in is not available on this node");
}

const enrollmentSchema = z.object({
  accountId: z.string().regex(/^[0-9a-f]{32}$/),
  proof: z.string().regex(/^[0-9a-f]{64}$/),
  code: z.string().trim().min(1).max(64).optional(),
}).strict();

/** Signed machine request plus the visitor's password proof; the factor stays at home. */
export async function receiveRemoteEnrollment(sender: string, input: unknown): Promise<{ secret: string } | { recoveryCodes: string[] }> {
  const { accountId, proof, code } = enrollmentSchema.parse(input);
  const db = await clusterV2Database(), local = await getClusterNode();
  if (!replicationPeers(db, local.id).some(peer => peer.nodeId === sender)
    || !accountSnapshotFor(db, local.id, sender).accounts.some(account => account.accountId === accountId)) {
    throw new AuthError(403, "Sign-in is not available on this node");
  }
  const user = listLocalUsers().find(user => user.accountId === accountId && !user.disabled);
  if (!user) throw new AuthError(403, "Sign-in is not available on this node");
  return code === undefined ? beginAccountMfaEnrollment(user.userId, proof, sender) : confirmAccountMfaEnrollment(user.userId, proof, sender, code);
}

async function sendEnrollment(homeNodeId: string, accountId: string, proof: string, code?: string): Promise<unknown> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const peer = replicationPeers(db, local.id).find(peer => peer.nodeId === homeNodeId)!;
  try {
    return await signedPeerPost(peer, "/api/cluster/v2/accounts/mfa/enroll", { accountId, proof, ...(code === undefined ? {} : { code }) });
  } catch (error) {
    if (error instanceof ClusterV2HttpError && [400, 401, 403, 409, 429].includes(error.statusCode)) {
      throw new AuthError(error.statusCode, error.message);
    }
    throw new AuthError(503, "Your home node must be online and updated to set up MFA here");
  }
}

export async function beginRemoteGatewayEnrollment(challenge: string): Promise<{ secret: string }> {
  const visitor = remoteGatewaySetup(challenge);
  await authorizeRemoteSignIn(visitor.homeNodeId, visitor.accountId);
  const reply = z.object({ secret: z.string().regex(/^[A-Z2-7]{32}$/) }).parse(await sendEnrollment(visitor.homeNodeId, visitor.accountId, visitor.proof));
  const secret = reply.secret;
  saveRemoteGatewaySetup(challenge, secret);
  return { secret };
}

export async function confirmRemoteGatewayEnrollment(challenge: string, code: string): Promise<string[]> {
  const visitor = remoteGatewaySetup(challenge, true);
  await authorizeRemoteSignIn(visitor.homeNodeId, visitor.accountId);
  const reply = await sendEnrollment(visitor.homeNodeId, visitor.accountId, visitor.proof, code);
  return z.object({ recoveryCodes: z.array(z.string()).length(10) }).parse(reply).recoveryCodes;
}

export const verifyRemoteMfa: VerifyRemoteMfa = async (homeNodeId, accountId, proof, code) => {
  const db = await clusterV2Database(), local = await getClusterNode();
  const peer = replicationPeers(db, local.id).find(peer => peer.nodeId === homeNodeId);
  if (!peer) throw new AuthError(403, "Sign-in is not available on this node");
  try {
    const reply = await signedPeerPost(peer, "/api/cluster/v2/accounts/mfa", { accountId, proof, code });
    if (!reply || typeof reply !== "object" || !("verified" in reply) || reply.verified !== true) throw new Error("Invalid MFA response");
  } catch (error) {
    if (error instanceof ClusterV2HttpError) {
      if (error.statusCode === 429) throw new AuthError(429, "Too many MFA attempts. Try again in 15 minutes");
      if (error.statusCode === 401) throw new AuthError(401, "Invalid or already used code. Use a fresh authenticator code or an unused recovery code");
      if (error.statusCode === 403) throw new AuthError(403, "Sign-in is not available on this node");
    }
    throw new AuthError(503, "Your home node must be online and updated to verify this code. Use an authenticator code if MFA has synced here; recovery codes always need home online");
  }
  // A block or membership change while home answered must not create a session.
  if (!replicationPeers(db, local.id).some(peer => peer.nodeId === homeNodeId)) throw new AuthError(403, "Sign-in is not available on this node");
};
