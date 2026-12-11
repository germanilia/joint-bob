// Handing a project to another node (see src/project-owner-transfer.ts).
import type { DatabaseSync } from "node:sqlite";
import { getClusterNode } from "../cluster.js";
import { peerEndpoint } from "../cluster-peer-endpoints.js";
import { signClusterRequest } from "../cluster-protocol.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { z } from "zod";
import {
  acknowledgeOwnerTransferNotice, applyOwnerTransfer, OwnerTransferError, ownerTransferCandidates,
  ownerTransferCertificateSchema, pendingOwnerTransferNotices, signOwnerTransfer, type OwnerTransferCertificate,
} from "../project-owner-transfer.js";
import { peerAway } from "../peer-presence.js";
import { fetchPeer, PeerUnreachableError, whilePeerOptional } from "./peer-availability.js";
import { flushProjectMetadataDeliveries } from "./project-metadata.js";
import { flushResourcePolicyDeliveries } from "./resource-policy.js";

const TARGET = "/api/cluster/v2/project-owner-transfer";
const noticeSchema = z.object({ certificate: ownerTransferCertificateSchema }).strict();

async function postNotice(db: DatabaseSync, local: string, peer: string, context: { kind: "cluster" | "twin"; id: string }, certificate: OwnerTransferCertificate): Promise<Response> {
  const endpoint = peerEndpoint(db, context.kind, context.id, peer);
  const body = Buffer.from(JSON.stringify({ certificate }));
  return whilePeerOptional(() => fetchPeer(db, peer, new URL(TARGET, endpoint.url), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000), body: new Uint8Array(body),
    headers: { "Content-Type": "application/json", Authorization: signClusterRequest(db, local, peer, "POST", TARGET, body) },
  }));
}

/** Policy and metadata that waited on the notice go now, without their refusal backoff. */
async function flushFor(peer: string): Promise<void> {
  await flushResourcePolicyDeliveries(peer);
  await flushProjectMetadataDeliveries(peer);
}

export async function ownerTransferTargets(projectId: string): Promise<Array<{ nodeId: string; clusterIds: string[] }>> {
  return ownerTransferCandidates(await clusterV2Database(), (await getClusterNode()).id, projectId);
}

/**
 * The owner hands `projectId` to `toNodeId`. The new owner accepts first: when it cannot be reached
 * or refuses, nothing changes here. Then this node gives the project up and tells the other holders.
 */
export async function transferProjectOwner(projectId: string, toNodeId: string, transferId: string): Promise<{ pendingNotices: number }> {
  const db = await clusterV2Database(), local = (await getClusterNode()).id;
  const certificate = signOwnerTransfer(db, local, projectId, toNodeId, transferId);
  const clusterId = ownerTransferCandidates(db, local, projectId).find((candidate) => candidate.nodeId === toNodeId)?.clusterIds[0];
  // A retry after this node already gave the project up has nothing left to send.
  if (clusterId) {
    let response: Response;
    try { response = await postNotice(db, local, toNodeId, { kind: "cluster", id: clusterId }, certificate); }
    catch { throw new OwnerTransferError("The new owner could not be reached. Nothing changed.", 503); }
    if (!response.ok) {
      const detail = await response.json().then((value: { error?: string }) => value.error, () => undefined);
      throw new OwnerTransferError(`The new owner refused the project${detail ? `: ${detail}` : ""}. Nothing changed.`, response.status >= 500 ? 503 : 409);
    }
    await response.body?.cancel();
  }
  applyOwnerTransfer(db, local, certificate);
  await flushOwnerTransferNotices();
  await flushFor(toNodeId);
  return { pendingNotices: pendingOwnerTransferNotices(db).filter((notice) => notice.transferId === certificate.body.transferId).length };
}

/** A holder of the project learns its new owner. Only the old or the new owner sends this. */
export async function receiveOwnerTransfer(sender: string, input: unknown): Promise<void> {
  const db = await clusterV2Database(), local = (await getClusterNode()).id;
  const { certificate } = noticeSchema.parse(input);
  if (sender !== certificate.body.fromNodeId && sender !== certificate.body.toNodeId) {
    throw new OwnerTransferError("Only the old or the new owner sends an ownership transfer", 403);
  }
  const changed = applyOwnerTransfer(db, local, certificate);
  if (changed && local === certificate.body.toNodeId) {
    void flushOwnerTransferNotices().catch((error) => console.warn("Ownership transfer notice delivery failed", error));
  }
}

let flushing = false;
/** Retries notices until every holder has one: a holder without it refuses the new owner's policy. */
export async function flushOwnerTransferNotices(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const db = await clusterV2Database(), local = (await getClusterNode()).id;
    for (const notice of pendingOwnerTransferNotices(db)) {
      if (peerAway(notice.peerId)) continue;
      try {
        const response = await postNotice(db, local, notice.peerId, { kind: notice.contextKind, id: notice.contextId }, notice.certificate);
        await response.body?.cancel();
        // 404: the peer no longer has the project, so there is nothing to tell it.
        if (!response.ok && response.status !== 404) {
          console.warn(`Ownership transfer notice ${notice.transferId} to ${notice.peerId} failed (${response.status})`);
          continue;
        }
      } catch (error) {
        if (!(error instanceof PeerUnreachableError)) console.warn(`Ownership transfer notice ${notice.transferId} to ${notice.peerId} is pending: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      acknowledgeOwnerTransferNotice(db, notice.transferId, notice.peerId);
      await flushFor(notice.peerId);
    }
  } finally { flushing = false; }
}
