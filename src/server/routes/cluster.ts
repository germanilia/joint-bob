import { getClusterNode, updateClusterNode } from "../../cluster.js";
import { getConversationOwnership } from "../../conversation-ownership.js";
import { applyRuntimeLeaseSnapshot, conversationOfKey, conversationRuntimeDatabase, holdEndedRun, liveRuntimeLeases, releaseEndedRun, type RuntimeLeaseInput } from "../../conversation-runtime.js";
import { receiveReplicationEvents, type ReplicationBatch } from "../../replication.js";
import { removeTranscriptsDeletedBy } from "../deleted-transcripts.js";
import { catchUpSharedTranscript } from "../shared-transcripts.js";
import { resumeDeliveriesTo } from "../peer-return.js";
import { syncSharedQuickNotes } from "../shared-quick-notes.js";
import { type PushSubscriptionEvent, receivePushSubscriptionEvents } from "../../push.js";
import type { HarnessId } from "../../types.js";
import { sendError } from "../http-auth.js";
import { announceConversationsChanged, broadcastReplicationInvalidations } from "../realtime.js";
import { clusterNodeSchema, pushSubscriptionBatchSchema, replicationBatchSchema, runtimeSnapshotSchema } from "../schemas.js";
import { app } from "../state.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { z } from "zod";
import { conversationEventPrivacy, keepConversationPrivate, privateConversationMayTravel } from "../../conversation-privacy.js";
import { acceptableReplicationEvents, mayReplicateEvent, replicationPeers, signedPeerPost } from "../replication-v2.js";
import { listTwinUpdateTargets } from "../../twin-updates.js";
import { publishNodeDescriptor } from "../cluster-v2.js";
import { setRelayNodeName } from "../../relay/index.js";
import { receiveRelay, relayPage, relayPullSchema, relayRequestSchema } from "../cluster-hubs.js";
import { ClusterV2HttpError } from "../../cluster-v2-errors.js";
import { isTrustedTwin } from "../../cluster-sharing-policy.js";
import { replicatedPoolDeletionId } from "../../provider-profiles/pools.js";
import { clearHostedPoolAssignments } from "./cluster-v2.js";
import { withoutDiskFlush } from "../../sqlite-statements.js";

app.get("/api/cluster/node", async (_request, response, next) => {
  try {
    response.json({ node: await getClusterNode() });
  } catch (error) {
    next(error);
  }
});

app.put("/api/cluster/node", async (request, response, next) => {
  try {
    const payload = clusterNodeSchema.parse(request.body);
    const node = await updateClusterNode(payload.name, payload.url);
    setRelayNodeName(node.name);
    // Saved here either way; a cluster or twin that was not reachable is named so the page can say so.
    const { unreached } = await publishNodeDescriptor();
    response.json({ node, unreached });
  } catch (error) {
    next(error);
  }
});

/** The Settings > Updates node list: this node and every active twin, the nodes
    "Update all nodes" installs on. */
app.get("/api/cluster/inventory", async (_request, response, next) => {
  try {
    const local = await getClusterNode();
    const remote = await Promise.all(listTwinUpdateTargets(await clusterV2Database(), local.id).map(async (twin) => {
      const identity = { peerId: twin.nodeId, name: twin.name, url: twin.url };
      try {
        return { ...identity, reachable: true, inventory: await signedPeerPost(twin, "/api/cluster/v2/update/inventory", {}) };
      } catch (error) {
        return { ...identity, reachable: false, error: error instanceof Error ? error.message : "Peer unavailable" };
      }
    }));
    response.json({ local, remote, generatedAt: new Date().toISOString() });
  } catch (error) {
    next(error);
  }
});

const privateBatchSchema = replicationBatchSchema.extend({ privacy: z.array(z.object({ sessionId: z.string().min(1).max(300), homeNodeId: z.string().uuid(), accountId: z.null() }).strict()).min(1).max(1000) });

app.post(["/api/cluster/v2/events", "/api/cluster/v2/system-ai/events", "/api/cluster/v2/private-conversations/events"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) {
      sendError(response, 401, "Unauthorized");
      return;
    }
    const db = await clusterV2Database(), local = await getClusterNode(), sender = response.locals.machineNodeId as string;
    const privateBatch = request.path.endsWith("/private-conversations/events") ? privateBatchSchema.parse(request.body) : undefined;
    const batch = (privateBatch ?? replicationBatchSchema.parse(request.body)) as ReplicationBatch;
    if (privateBatch) {
      if (batch.events.some(event => event.originNodeId !== sender) || privateBatch.privacy.some(marker => !privateConversationMayTravel(db, local.id, sender, marker))) {
        sendError(response, 403, "Private conversations are not shared with this node"); return;
      }
      for (const marker of privateBatch.privacy) keepConversationPrivate(marker, db);
    }
    const accepted = acceptableReplicationEvents(db, local.id, sender, batch.events)?.filter(event => Boolean(conversationEventPrivacy(db, event)) === Boolean(privateBatch));
    if (!accepted) {
      sendError(response, 403, "Replication event is outside the authenticated peer's sharing scope");
      return;
    }
    const ready = [];
    for (const event of accepted) {
      const poolId = event.entityType === "provider.pool" ? replicatedPoolDeletionId(db, event) : undefined;
      if (poolId) {
        try { await clearHostedPoolAssignments(db, local.id, poolId); }
        catch (error) {
          // Leave the deletion unacknowledged until the cluster manager can clear its assignments.
          if (error instanceof ClusterV2HttpError && [409, 503].includes(error.statusCode)) continue;
          throw error;
        }
      }
      ready.push(event);
    }
    // Each event is taken on its own: one that cannot be applied is answered with its reason and sent again later,
    // and does not hold back the rest of the batch.
    const { received, unapplied } = await receiveReplicationEvents({ ...batch, events: ready });
    const applied = batch.events.filter((event) => received.includes(event.id));
    await removeTranscriptsDeletedBy(applied);
    broadcastReplicationInvalidations(applied);
    response.json({ received, unapplied });
  } catch (error) {
    next(error);
  }
});

/** Shows each ended run until this node holds its transcript; see holdEndedRun. */
async function catchUpEndedRuns(nodeId: string, ended: RuntimeLeaseInput[]): Promise<void> {
  for (const lease of ended) holdEndedRun(lease.engine, lease.sessionId, Boolean(lease.backgroundRunning));
  await Promise.all(ended.map(async (lease) => {
    try { await catchUpSharedTranscript(nodeId, lease.engine, lease.sessionId); }
    catch (error) { console.warn(`Transcript catch-up for ${lease.engine} conversation ${lease.sessionId} failed: ${error instanceof Error ? error.message : "transfer failed"}`); }
    finally { releaseEndedRun(lease.engine, lease.sessionId); }
  }));
  announceConversationsChanged(ended);
}

/** A peer's current conversation running set; see conversation-runtime.ts for the lease rules. */
app.post(["/api/cluster/sessions/runtime-snapshot", "/api/cluster/v2/runtime/sessions/runtime-snapshot"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) {
      sendError(response, 401, "Unauthorized");
      return;
    }
    const snapshot = runtimeSnapshotSchema.parse(request.body);
    // The authenticated machine identity, not the payload, says whose leases these are.
    if (snapshot.nodeId !== response.locals.machineNodeId) {
      sendError(response, 403, "Runtime snapshot nodeId does not match the authenticated peer");
      return;
    }
    const ownerships = new Map(await Promise.all([...new Set(snapshot.leases.map((lease) => `${lease.engine}\n${lease.sessionId}`))]
      .map(async (key) => [key, await getConversationOwnership(key.slice(0, key.indexOf("\n")) as HarnessId, key.slice(key.indexOf("\n") + 1))] as const)));
    // Authoritative ownership beats stale heartbeats: keep a lease only when the
    // ownership table is absent, older than the lease's epoch, or agrees with it.
    const leases: RuntimeLeaseInput[] = snapshot.leases.flatMap((lease) => {
      const ownership = ownerships.get(`${lease.engine}\n${lease.sessionId}`);
      const allowed = !ownership
        || ownership.epoch < lease.ownershipEpoch
        || (ownership.epoch === lease.ownershipEpoch && ownership.ownerNodeId === snapshot.nodeId);
      return allowed ? [{ ...lease, ownerNodeId: snapshot.nodeId }] : [];
    });
    const db = conversationRuntimeDatabase();
    const before = liveRuntimeLeases(db, snapshot.nodeId);
    // Peers send their running set every two seconds and leases expire, so a power cut may lose one.
    const changed = new Set(withoutDiskFlush(db, () => applyRuntimeLeaseSnapshot(db, snapshot.nodeId, snapshot.generatedAt, leases)));
    const continuing = new Set(leases.map((lease) => `${lease.engine}\n${lease.sessionId}`));
    const ended = before.filter((lease) => changed.has(`${lease.engine}\n${lease.sessionId}`) && !continuing.has(`${lease.engine}\n${lease.sessionId}`));
    if (ended.length) catchUpEndedRuns(snapshot.nodeId, ended).catch((error) => console.warn("Ended run catch-up failed", error));
    if (changed.size) announceConversationsChanged([...changed].map(conversationOfKey));
    response.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/** A peer saying it is back after being off or asleep. Checking its signature already noted
    it as heard from; here what is queued for it becomes due, so it goes out on the next pass.
    The body may say what its file sync engine can do ({fileSync}; older nodes send {}), and the
    answer says the same about this node (older senders ignore it). */
app.post("/api/cluster/v2/hello", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const sender = response.locals.machineNodeId as string;
    await resumeDeliveriesTo(sender);
    // Its drafts are fetched when it says they changed; one it sent while unreachable is made up for here.
    void syncSharedQuickNotes(undefined, sender).catch((error) => console.warn(`Fetching quick notes from ${sender} failed`, error));
    response.json({ ok: true, ...await fileSyncHello(sender, request.body) });
  } catch (error) {
    next(error);
  }
});

/** Never fails the hello: without its file sync part the answer is what an older node gives. */
async function fileSyncHello(sender: string, body: unknown): Promise<{ fileSync?: unknown }> {
  try {
    // Loaded lazily: the engine's module graph stays out of this route's import chain.
    const { fileSyncHelloReceived } = await import("../../file-sync/index.js");
    return { fileSync: await fileSyncHelloReceived(sender, body) };
  } catch (error) {
    console.warn(`File sync could not read ${sender}'s hello`, error);
    return {};
  }
}

app.post("/api/cluster/v2/relay", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json({ received: await receiveRelay(response.locals.machineNodeId as string, relayRequestSchema.parse(request.body)) });
  } catch (error) {
    if (error instanceof ClusterV2HttpError) { sendError(response, error.statusCode, error.message); return; }
    next(error);
  }
});

app.post("/api/cluster/v2/relay/pull", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    response.json(await relayPage(response.locals.machineNodeId as string, relayPullSchema.parse(request.body)));
  } catch (error) {
    if (error instanceof ClusterV2HttpError) { sendError(response, error.statusCode, error.message); return; }
    next(error);
  }
});

/** Push subscriptions arrive only from active twins; see push-flush.ts. */
app.post("/api/cluster/v2/push/events", async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const db = await clusterV2Database(), local = await getClusterNode();
    if (!isTrustedTwin(db, local.id, response.locals.machineNodeId as string)) { sendError(response, 403, "Push subscriptions replicate only between twins"); return; }
    const payload = pushSubscriptionBatchSchema.parse(request.body);
    response.json({ received: await receivePushSubscriptionEvents(payload.events as PushSubscriptionEvent[]) });
  } catch (error) { next(error); }
});
