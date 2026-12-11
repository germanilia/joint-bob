import { getClusterAgentPolicy } from "../cluster-agent-policy.js";
import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getClusterNode } from "../cluster.js";
import { clusterPublicKeyFingerprint, pinClusterPublicKey } from "../cluster-identity.js";
import { applyMembershipSnapshot, ensureMembershipSchema, updateMembershipDescriptor, listMembershipDeliveries, acknowledgeMembershipDelivery, prepareMembershipJoin, redeemMembershipInvitation, type MembershipInvitation, type MembershipJoinRequest, type SignedMembershipSnapshot } from "../cluster-membership.js";
import { ClusterProtocolError, signClusterRequest, verifyClusterRequest } from "../cluster-protocol.js";
import { getSharingCluster, listSharingClusterMembers, listSharingMemberships } from "../cluster-sharing-policy.js";
import { listTwinUpdateTargets } from "../twin-updates.js";
import { signedPeerPost } from "./replication-v2.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { getClusterSubscriptionPool } from "../provider-profiles/pool-sharing.js";
import { ClusterV2HttpError } from "../cluster-v2-errors.js";
import { clusterRequestRawBody, isClusterOriginUrl, sendError, assertRelayChannelSender } from "./http-auth.js";
import { listDifficultyClassifiers } from "../classifiers/registry.js";
import { applyUserReplication } from "../user-replication.js";
import { advertisedNodeUrl } from "../relay/index.js";
import { peerFetch } from "../relay/transport.js";
import { fetchPeer, isPeerUnreachable, PeerUnreachableError, whilePeerOptional } from "./peer-availability.js";
import { settled, warnOnChange } from "./quiet-log.js";

const uuid = z.string().uuid().regex(/^[0-9a-f-]+$/);
const origin = z.string().transform((value, context) => {
  try {
    const parsed = new URL(value);
    if (!isClusterOriginUrl(value)) throw new Error();
    return parsed.origin;
  } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid cluster origin" });
    return z.NEVER;
  }
});
const publicKey = z.string().max(4096).superRefine((value, context) => {
  try { clusterPublicKeyFingerprint(value); }
  catch { context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid Ed25519 public key" }); }
});
const nodeSchema = z.object({ nodeId: uuid, name: z.string().trim().min(1).max(80), url: origin, publicKey }).strict();
const joinRequestSchema = z.object({ invitationId: uuid, clusterId: uuid, requestId: uuid, member: nodeSchema, classifierIds: z.array(z.string().trim().min(1).max(80)).max(50), features: z.array(z.string().trim().min(1).max(80)).max(20).optional(), signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) }).strict();
const redeemSchema = z.object({ request: joinRequestSchema, secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const positive = z.number().int().safe().positive();
const invitationSchema = z.object({
  body: z.object({
    invitationId: uuid,
    clusterId: uuid,
    manager: nodeSchema,
    managerEpoch: positive,
    expiresAt: positive,
    requiredFeatures: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  }).strict(),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();

export function ensureV2HttpSchema(db: DatabaseSync): void {
  ensureMembershipSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cluster_v2_join_results(request_id TEXT PRIMARY KEY,invitation_id TEXT NOT NULL,cluster_id TEXT NOT NULL,invitation_hash TEXT NOT NULL,snapshot TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cluster_v2_join_attempts(request_id TEXT PRIMARY KEY,invitation_id TEXT NOT NULL,cluster_id TEXT NOT NULL,invitation_hash TEXT NOT NULL,request TEXT NOT NULL)`);
}

export function invitationHash(invitation: MembershipInvitation): string {
  return createHash("sha256").update(JSON.stringify({ body: invitation.body, signature: invitation.signature })).digest("hex");
}

export async function localMembershipDescriptor(): Promise<{ nodeId: string; name: string; url: string }> {
  const node = await getClusterNode();
  // A machine without a direct URL is reachable through its relays (RELAY-PLAN.md §4.5).
  const url = await advertisedNodeUrl(node);
  if (!url || !isClusterOriginUrl(url)) throw new ClusterV2HttpError(409, "Set this machine's HTTPS URL or join a relay before joining clusters");
  return { nodeId: node.id, name: node.name, url: new URL(url).origin };
}

export function parseV2InvitationLink(link: string): { invitation: MembershipInvitation; fingerprint: string; secret: string } {
  if (typeof link !== "string" || link.length > 32768) throw new ClusterV2HttpError(400, "Invalid cluster request");
  let url: URL;
  try { url = new URL(link); } catch { throw new ClusterV2HttpError(400, "Invalid cluster request"); }
  const fields = url.hash.slice(1).split(".");
  if (!isClusterOriginUrl(url.origin) || url.pathname !== "/join" || url.search || url.username || url.password || fields.length !== 3 || fields[0] !== "v2") throw new ClusterV2HttpError(400, "Invalid cluster request");
  const encoded = fields[2];
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new ClusterV2HttpError(400, "Invalid cluster request");
  const decoded = Buffer.from(encoded, "base64url");
  if (decoded.toString("base64url") !== encoded) throw new ClusterV2HttpError(400, "Invalid cluster request");
  let invitation: MembershipInvitation;
  try { invitation = invitationSchema.parse(JSON.parse(decoded.toString("utf8"))); } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) throw new ClusterV2HttpError(400, "Invalid cluster request");
    throw error;
  }
  if (invitation.body.manager.url !== url.origin || clusterPublicKeyFingerprint(invitation.body.manager.publicKey) !== fields[1]) throw new ClusterV2HttpError(401, "Unauthorized");
  return { invitation, fingerprint: fields[1], secret: invitation.secret };
}

export function invitationLink(invitation: MembershipInvitation): string {
  const fingerprint = clusterPublicKeyFingerprint(invitation.body.manager.publicKey);
  return `${invitation.body.manager.url}/join#v2.${fingerprint}.${Buffer.from(JSON.stringify(invitation)).toString("base64url")}`;
}

function memberDescriptor(db: DatabaseSync, clusterId: string, nodeId: string): { url: string } {
  const pending = db.prepare(`SELECT n.url FROM cluster_v2_membership_joins j
    JOIN cluster_v2_membership_nodes n ON n.cluster_id=j.cluster_id AND n.node_id=j.manager_id
    WHERE j.cluster_id=? AND j.manager_id=?`).get(clusterId, nodeId) as { url: string } | undefined;
  if (pending) return pending;
  const row = db.prepare("SELECT url FROM cluster_v2_membership_nodes WHERE cluster_id=? AND node_id=?").get(clusterId, nodeId) as { url: string } | undefined;
  if (!row || !listSharingClusterMembers(db, clusterId).some((member) => member.nodeId === nodeId)) throw new ClusterV2HttpError(403, "Forbidden");
  return row;
}

/** A signed request to a cluster member whose answer, a stream included, the caller reads itself. */
export async function signedFetch(db: DatabaseSync, senderNodeId: string, recipientNodeId: string, clusterId: string, target: string, payload: unknown, signal: AbortSignal): Promise<globalThis.Response> {
  const body = Buffer.from(JSON.stringify(payload));
  const peer = memberDescriptor(db, clusterId, recipientNodeId);
  return peerFetch(new URL(target, peer.url), { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", Authorization: signClusterRequest(db, senderNodeId, recipientNodeId, "POST", target, body) }, body, signal }, recipientNodeId);
}

export async function signedPost<T>(db: DatabaseSync, senderNodeId: string, recipientNodeId: string, clusterId: string, target: string, payload: unknown): Promise<T> {
  let response: globalThis.Response;
  try {
    response = await signedFetch(db, senderNodeId, recipientNodeId, clusterId, target, payload, AbortSignal.timeout(10_000));
  } catch (error) {
    if (error instanceof ClusterV2HttpError) throw error;
    throw new ClusterV2HttpError(503, "Cluster peer is unavailable");
  }
  if (!response.ok) throw new ClusterV2HttpError(response.status >= 400 && response.status < 500 ? response.status : 503, `Cluster peer request failed (${response.status})`);
  try { return await response.json() as T; } catch { throw new ClusterV2HttpError(503, "Cluster peer returned an invalid response"); }
}

interface JoinOperationResult { snapshot: SignedMembershipSnapshot; created: boolean }
const pendingJoinOperations = new Map<string, { hash: string; promise: Promise<JoinOperationResult> }>();

export async function joinV2Membership(link: string, requestId: string): Promise<JoinOperationResult> {
  const parsed = parseV2InvitationLink(link), hash = invitationHash(parsed.invitation);
  const active = pendingJoinOperations.get(requestId);
  if (active) {
    if (active.hash !== hash) throw new ClusterV2HttpError(409, "Request ID reuse conflict");
    return active.promise;
  }
  const promise = executeJoinV2Membership(parsed, hash, requestId);
  pendingJoinOperations.set(requestId, { hash, promise });
  try { return await promise; }
  finally { pendingJoinOperations.delete(requestId); }
}

async function executeJoinV2Membership(parsed: ReturnType<typeof parseV2InvitationLink>, hash: string, requestId: string): Promise<JoinOperationResult> {
  const db = await clusterV2Database(); ensureV2HttpSchema(db);
  const completed = db.prepare("SELECT invitation_id,invitation_hash,snapshot FROM cluster_v2_join_results WHERE request_id=?").get(requestId) as { invitation_id: string; invitation_hash: string; snapshot: string } | undefined;
  if (completed) {
    if (completed.invitation_id !== parsed.invitation.body.invitationId || completed.invitation_hash !== hash) throw new ClusterV2HttpError(409, "Request ID reuse conflict");
    return { snapshot: JSON.parse(completed.snapshot) as SignedMembershipSnapshot, created: false };
  }
  const prior = db.prepare("SELECT invitation_id,cluster_id,invitation_hash,request FROM cluster_v2_join_attempts WHERE request_id=?").get(requestId) as { invitation_id: string; cluster_id: string; invitation_hash: string; request: string } | undefined;
  if (prior && (prior.invitation_id !== parsed.invitation.body.invitationId || prior.cluster_id !== parsed.invitation.body.clusterId || prior.invitation_hash !== hash)) throw new ClusterV2HttpError(409, "Request ID reuse conflict");
  let joinRequest: MembershipJoinRequest;
  if (prior) joinRequest = joinRequestSchema.parse(JSON.parse(prior.request));
  else {
    const local = await localMembershipDescriptor();
    db.exec("SAVEPOINT cluster_v2_prepare_join");
    try {
      joinRequest = prepareMembershipJoin(db, local, parsed.invitation, parsed.fingerprint, requestId, Date.now(), listDifficultyClassifiers().map(({ id }) => id));
      db.prepare("INSERT OR IGNORE INTO cluster_v2_membership_nodes VALUES(?,?,?,?,?,NULL)").run(joinRequest.clusterId, parsed.invitation.body.manager.nodeId, parsed.invitation.body.manager.name, parsed.invitation.body.manager.url, parsed.invitation.body.manager.publicKey);
      // The attempt this one replaced is over: its request id must not resend the old request.
      db.prepare("DELETE FROM cluster_v2_join_attempts WHERE cluster_id=? AND request_id<>?").run(joinRequest.clusterId, requestId);
      db.prepare("INSERT INTO cluster_v2_join_attempts VALUES(?,?,?,?,?)").run(requestId, joinRequest.invitationId, joinRequest.clusterId, hash, JSON.stringify(joinRequest));
      db.exec("RELEASE cluster_v2_prepare_join");
    } catch (error) { db.exec("ROLLBACK TO cluster_v2_prepare_join; RELEASE cluster_v2_prepare_join"); throw error; }
  }
  const result = await signedPost<{ snapshot: SignedMembershipSnapshot }>(db, joinRequest.member.nodeId, parsed.invitation.body.manager.nodeId, joinRequest.clusterId, "/api/cluster/v2/membership/redeem", { request: joinRequest, secret: parsed.secret });
  db.exec("SAVEPOINT cluster_v2_finish_join");
  try {
    applyMembershipSnapshot(db, joinRequest.member.nodeId, result.snapshot);
    db.prepare("INSERT INTO cluster_v2_join_results VALUES(?,?,?,?,?)").run(requestId, joinRequest.invitationId, joinRequest.clusterId, hash, JSON.stringify(result.snapshot));
    db.prepare("DELETE FROM cluster_v2_join_attempts WHERE request_id=?").run(requestId);
    db.exec("RELEASE cluster_v2_finish_join");
    return { snapshot: result.snapshot, created: true };
  } catch (error) { db.exec("ROLLBACK TO cluster_v2_finish_join; RELEASE cluster_v2_finish_join"); throw error; }
}

export function mapV2Error(error: unknown, response: Response, next: NextFunction): void {
  if (error instanceof z.ZodError) { sendError(response, 400, "Invalid cluster request"); return; }
  if (error instanceof ClusterProtocolError) { sendError(response, 401, "Unauthorized"); return; }
  if (error instanceof ClusterV2HttpError) { sendError(response, error.statusCode, error.message); return; }
  if (!(error instanceof Error)) { next(error); return; }
  const message = error.message;
  if (/expired|already used/i.test(message)) { sendError(response, 410, message); return; }
  const lowerMessage = message.toLowerCase();
  const invalidAt = lowerMessage.indexOf("invalid ");
  if (invalidAt !== -1 && /(?:secret|proof|fingerprint|signature)/.test(lowerMessage.slice(invalidAt + 8))) { sendError(response, 401, "Unauthorized"); return; }
  if (/Unknown manager transfer/i.test(message)) { sendError(response, 404, "Unknown manager transfer"); return; }
  if (/Unknown (cluster|membership snapshot)/i.test(message)) { sendError(response, 404, "Unknown cluster"); return; }
  if (/not found/i.test(message)) { sendError(response, 404, message); return; }
  if (/older|not a member|permission|feature support|pool owner|Only (the named successor|the current manager|an older)/i.test(message)) { sendError(response, 403, "Forbidden"); return; }
  if (/authority|pending|conflict|different pool|assignment|limit|at most|transfer|Already active|active member|requires migration/i.test(message)) { sendError(response, 409, message); return; }
  next(error);
}

export async function redeemV2Membership(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const payload = redeemSchema.parse(request.body);
    const raw = clusterRequestRawBody(request);
    const local = await getClusterNode();
    const db = await clusterV2Database();
    ensureV2HttpSchema(db);
    if (db.prepare("SELECT 1 FROM relay_sharing_groups WHERE cluster_id=?").get(payload.request.clusterId)) throw new ClusterV2HttpError(403, "Relay membership is managed through the relay");
    db.exec("SAVEPOINT cluster_v2_bootstrap");
    try {
      pinClusterPublicKey(db, payload.request.member.nodeId, payload.request.member.publicKey);
      const sender = verifyClusterRequest(db, local.id, request.method, request.originalUrl, raw, request.header("authorization"));
      if (sender !== payload.request.member.nodeId) throw new ClusterProtocolError("Invalid cluster request");
      assertRelayChannelSender(request, sender);
      const activePool = getClusterSubscriptionPool(db, payload.request.clusterId);
      if (activePool && !payload.request.features?.includes("subscription-pools-v1")) throw new ClusterV2HttpError(403, "Pool protocol support is required to join this cluster");
      if (getClusterAgentPolicy(db, payload.request.clusterId) && !payload.request.features?.includes("cluster-agent-policy-v1")) throw new ClusterV2HttpError(403, "Cluster policy protocol support is required to join this cluster");
      const snapshot = redeemMembershipInvitation(db, local.id, payload.request as MembershipJoinRequest, payload.secret);
      db.exec("RELEASE cluster_v2_bootstrap");
      // Routing configurations are shared explicitly and are never part of the join:
      // a joiner starts with no configuration and selects its own.
      response.status(201).json({ snapshot });
    } catch (error) { db.exec("ROLLBACK TO cluster_v2_bootstrap; RELEASE cluster_v2_bootstrap"); throw error; }
  } catch (error) { mapV2Error(error, response, next); }
}

let flushing = false;
export async function flushV2MembershipOutbox(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const db = await clusterV2Database();
    const local = await getClusterNode();
    const deliveries = listMembershipDeliveries(db);
    const latest = new Map<string, (typeof deliveries)[number]>();
    for (const delivery of deliveries) latest.set(`${delivery.clusterId}:${delivery.peerId}`, delivery);
    for (const delivery of latest.values()) {
      const pendingCertificate = db.prepare(`SELECT 1 FROM cluster_v2_manager_deliveries
        WHERE cluster_id=? AND peer_id=? LIMIT 1`).get(delivery.clusterId, delivery.peerId);
      if (pendingCertificate) continue;
      try {
        const target = "/api/cluster/v2/membership/snapshot";
        const body = Buffer.from(JSON.stringify({ snapshot: delivery.snapshot }));
        // The delivery stays queued, so a peer known to be down is asked once per backoff
        // window instead of on every flush, each of which waited out its connection attempt.
        const response = await whilePeerOptional(() => fetchPeer(db, delivery.peerId, new URL(target, delivery.url), {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body,
          headers: { "Content-Type": "application/json", Authorization: signClusterRequest(db, local.id, delivery.peerId, "POST", target, body) },
        }));
        if (!response.ok) throw new ClusterV2HttpError(response.status, "Membership delivery rejected");
        for (const pending of deliveries) {
          if (pending.clusterId === delivery.clusterId && pending.peerId === delivery.peerId && pending.revision <= delivery.revision) {
            acknowledgeMembershipDelivery(db, pending.clusterId, pending.peerId, pending.revision);
          }
        }
        settled(`membership:${delivery.clusterId}:${delivery.peerId}`);
      } catch (error) {
        if (error instanceof PeerUnreachableError) continue;
        // A machine that does not answer is "unreachable", not an HTTP 500 it never sent.
        const reason = error instanceof ClusterV2HttpError ? String(error.statusCode) : isPeerUnreachable(error) ? "unreachable" : "500";
        warnOnChange(`membership:${delivery.clusterId}:${delivery.peerId}`, `V2 membership delivery to ${delivery.peerId} failed (${reason})`);
      }
    }
  } finally { flushing = false; }
}

export function clusterManager(db: DatabaseSync, clusterId: string): string {
  const manager = getSharingCluster(db, clusterId).managerNodeId;
  if (!manager) throw new ClusterV2HttpError(409, "Cluster is closed");
  return manager;
}

/** A cluster or twin that did not hear this node's new name and URL. */
export interface UnreachedDescriptorTarget { kind: "cluster" | "twin"; id: string; name: string }

/** Sends this node's current name and URL to every peer that stores it: each cluster
    through its manager, which republishes the signed membership, and each twin directly.
    One that cannot be reached is skipped and named in `unreached`, not waited on by the
    rest. 2026-12-11: ai-kms-test had been off since the day before and its cluster sorted
    first, so a saved address never reached the Home or Contigos clusters after it.
    `onlyStale` sends only to clusters whose membership still lists another name or URL
    for this node. That is the catch-up at start (publishStaleNodeDescriptor). Twins are
    left out of it: nothing here records which address a twin holds. */
export async function publishNodeDescriptor(options: { onlyStale?: boolean } = {}): Promise<{ unreached: UnreachedDescriptorTarget[] }> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const url = await advertisedNodeUrl(local);
  const unreached: UnreachedDescriptorTarget[] = [];
  if (!url) return { unreached };
  const descriptor = { name: local.name, url };
  const attempt = async (target: UnreachedDescriptorTarget, send: () => Promise<unknown>): Promise<void> => {
    try { await send(); } catch (error) {
      unreached.push(target);
      console.warn(`This machine's address did not reach ${target.kind} ${target.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const membership of listSharingMemberships(db, local.id)) {
    if (options.onlyStale && listsDescriptor(db, membership.clusterId, local.id, descriptor)) continue;
    const target = { kind: "cluster" as const, id: membership.clusterId, name: getSharingCluster(db, membership.clusterId).name };
    await attempt(target, async () => {
      const manager = clusterManager(db, membership.clusterId);
      if (manager === local.id) updateMembershipDescriptor(db, local.id, membership.clusterId, { nodeId: local.id, ...descriptor });
      else await signedPost(db, local.id, manager, membership.clusterId, "/api/cluster/v2/membership/descriptor", { clusterId: membership.clusterId, ...descriptor });
    });
  }
  if (!options.onlyStale) {
    for (const twin of listTwinUpdateTargets(db, local.id)) {
      await attempt({ kind: "twin", id: twin.relationshipId, name: twin.name }, () => signedPeerPost(twin, "/api/cluster/v2/twins/descriptor", { relationshipId: twin.relationshipId, ...descriptor }));
    }
  }
  await flushV2MembershipOutbox();
  return { unreached };
}

/** Whether the cluster's signed membership already lists this node under `descriptor`. */
function listsDescriptor(db: DatabaseSync, clusterId: string, nodeId: string, descriptor: { name: string; url: string }): boolean {
  const listed = db.prepare("SELECT name, url FROM cluster_v2_membership_nodes WHERE cluster_id=? AND node_id=?").get(clusterId, nodeId) as { name: string; url: string } | undefined;
  return Boolean(listed && listed.name === descriptor.name && sameOrigin(listed.url, descriptor.url));
}

function sameOrigin(a: string, b: string): boolean {
  try { return new URL(a).origin === new URL(b).origin; } catch { return a === b; }
}

let staleDescriptorRun: Promise<void> | undefined;
let staleDescriptorAgain = false;

/** Catch-up after a start or a relay (re)connect: clusters whose manager missed this node's
    address, because it was off or the save failed, get it now. One run at a time; a call
    during a run makes one more run after it, as the relays that just came up may reach a
    manager the running one could not. */
export function publishStaleNodeDescriptor(): Promise<void> {
  if (staleDescriptorRun) { staleDescriptorAgain = true; return staleDescriptorRun; }
  staleDescriptorRun = (async () => {
    do {
      staleDescriptorAgain = false;
      await publishNodeDescriptor({ onlyStale: true }).catch((error) => console.warn("Publishing this machine's address failed", error));
    } while (staleDescriptorAgain);
  })().finally(() => { staleDescriptorRun = undefined; });
  return staleDescriptorRun;
}


/** Receives the one home user an older node sends; see applyUserReplication. */
export async function receiveUserReplication(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const senderNodeId = response.locals.machineNodeId as string | undefined;
    if (!senderNodeId) throw new ClusterV2HttpError(401, "Unauthorized");
    await applyUserReplication(request.body);
    response.json({ received: true });
  } catch (error) { mapV2Error(error, response, next); }
}
