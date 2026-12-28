import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { onPeerReturned, resetPeerAvailability } from "../peer-presence.js";
import { resetDirectFailures } from "../relay/transport.js";
import { forgetHubRefusal, pullFromHubs } from "./cluster-hubs.js";
import { pullTwinAssistants } from "../assistant-collaboration/twin-sync.js";
import { conversationRunnerTransport, replicationPeers, signedPeerPost } from "./replication-v2.js";
import { quickNotesAfterReturn, syncSharedQuickNotes } from "./shared-quick-notes.js";
import { resetSharedTranscriptPulls } from "./shared-transcripts.js";
import { resendScopedCredentials } from "./scoped-credentials.js";
import { catchUpConversationRunnerAttachments } from "../secret-replication.js";
import { onConversationRunElsewhere } from "../conversation-ownership.js";

/**
 * Coming back. Background sync stops sending to a machine that does not answer
 * (peer-presence.ts), so a machine that returns says so instead of waiting to be found:
 *
 * - When this machine starts, or wakes from sleep, it tells every peer in its clusters and
 *   twins that it is back, and asks for what it missed (the cluster catch-up and the
 *   conversation history pulls run at once instead of on their next timer).
 * - When a peer says it is back, or simply answers again, whatever is queued for it goes out
 *   on the next pass instead of at each item's own retry time, which can be an hour away.
 */

function makeDue(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): void {
  // Each queue's table is created by its own module on first use.
  try { db.prepare(sql).run(...values); } catch { /* nothing queued there yet */ }
}

/** Makes everything queued for a peer due now: replicated events, push subscriptions, routing configurations and hub deliveries. */
export async function resumeDeliveriesTo(peerId: string): Promise<void> {
  const db = await clusterV2Database(), now = new Date().toISOString();
  // It may have been updated since it last refused this node's events as a hub.
  forgetHubRefusal(peerId);
  makeDue(db, "UPDATE replication_deliveries SET next_attempt_at=? WHERE peer_id=? AND delivered_at IS NULL AND next_attempt_at>?", now, peerId, now);
  makeDue(db, "UPDATE push_subscription_deliveries SET next_attempt_at=? WHERE peer_id=? AND delivered_at IS NULL AND next_attempt_at>?", now, peerId, now);
  makeDue(db, "UPDATE routing_config_deliveries SET next_attempt_at=? WHERE target_node_id=? AND next_attempt_at>?", now, peerId, now);
  // Hub deliveries are queued per cluster, not per member; any member returning may be the hub they wait for.
  makeDue(db, "UPDATE cluster_v2_hub_queue SET next_attempt_at=? WHERE delivered_at IS NULL AND next_attempt_at>?", now, now);
}

/** Attachments made here to conversations other machines run. Twin sync never carries them, so a machine is told again whenever it is heard from. */
export async function catchUpConversationSecrets(owner?: string): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  if (owner === local.id) return;
  await catchUpConversationRunnerAttachments(conversationRunnerTransport(db, local.id), owner);
}

let listening = false;
/** Resumes deliveries whenever a peer that was away answers again. */
export function resumeDeliveriesOnReturn(): void {
  if (listening) return;
  listening = true;
  // A conversation that comes to run on another machine takes the secrets attached here to it.
  onConversationRunElsewhere((record) => {
    void catchUpConversationSecrets(record.ownerNodeId).catch((error) => console.warn(`Giving ${record.ownerNodeId} the secrets of the conversation it now runs failed`, error));
  });
  onPeerReturned((peerId) => {
    resendScopedCredentials(peerId);
    void catchUpConversationSecrets(peerId).catch((error) => console.warn(`Giving ${peerId} the secrets of its conversations failed`, error));
    void import("./skill-sharing.js").then(({ refreshSkillsFrom }) => refreshSkillsFrom(peerId)).catch((error) => console.warn(`Fetching skills from ${peerId} failed`, error));
    void resumeDeliveriesTo(peerId).catch((error) => console.warn(`Resuming deliveries to ${peerId} failed`, error));
    void quickNotesAfterReturn(peerId).catch((error) => console.warn(`Fetching quick notes from ${peerId} failed`, error));
    void pullTwinAssistants(peerId).catch((error) => console.warn(`Fetching assistants from ${peerId} failed`, error));
    void import("./twin-automations.js").then(({ catchUpTwinAutomations }) => catchUpTwinAutomations(peerId)).catch((error) => console.warn(`Catching up automations with ${peerId} failed`, error));
    // What this machine owes it about a team's request, and what it owes this machine.
    void import("./team-notices.js").then(({ flushTeamNotices }) => flushTeamNotices({ home: peerId })).catch((error) => console.warn(`Telling ${peerId} its team requests ended failed`, error));
    void import("./team-follows.js").then(({ resumeTeamFollows }) => resumeTeamFollows({ hostNodeId: peerId })).catch((error) => console.warn(`Asking ${peerId} about team requests failed`, error));
  });
}

/** fix (file sync): this machine's engine was turned on or off: every peer hears its hello now, without the catch-up of a return. */
export async function helloPeers(): Promise<void> {
  const db = await clusterV2Database(), local = await getClusterNode();
  const fileSync = await import("../file-sync/index.js");
  const hello = await fileSync.fileSyncHelloBody();
  await Promise.all(replicationPeers(db, local.id).map((peer) => signedPeerPost(peer, "/api/cluster/v2/hello", hello)
    .then((answer) => fileSync.fileSyncHelloAnswered(peer.nodeId, answer), () => undefined)));
}

let announcing: Promise<void> | undefined;
/**
 * Tells every peer this machine is back and catches up from them. `slept` is true after a
 * sleep rather than a start: what this machine believed about its peers is then stale too.
 */
export function announceReturn(slept: boolean): Promise<void> {
  announcing ??= (async () => {
    if (slept) { resetPeerAvailability(); resetDirectFailures(); }
    const db = await clusterV2Database(), local = await getClusterNode();
    const fileSync = await import("../file-sync/index.js").catch((error) => { console.warn("Loading file sync failed", error); return undefined; });
    // Older receivers ignore the body and answer {ok: true}, which says they have no file sync engine.
    const hello = await fileSync?.fileSyncHelloBody().catch(() => undefined) ?? {};
    // A real attempt at every peer: one that answers is known to be there, one that does not is left alone from here on.
    await Promise.all(replicationPeers(db, local.id).map((peer) => signedPeerPost(peer, "/api/cluster/v2/hello", hello)
      .then((answer) => fileSync?.fileSyncHelloAnswered(peer.nodeId, answer), () => undefined)));
    // With what the peers just said about their engines, it asks them what changed while it was away.
    fileSync?.fileSyncAnnounce(slept);
    resetSharedTranscriptPulls();
    // Drafts are no longer fetched on a timer: what peers offer is fetched now.
    await syncSharedQuickNotes().catch((error) => console.warn("Fetching peers' quick notes failed", error));
    await pullFromHubs().catch((error) => console.warn("Hub pull failed", error));
    await pullTwinAssistants().catch((error) => console.warn("Fetching twins' assistants failed", error));
    await import("./twin-automations.js").then(({ catchUpTwinAutomations }) => catchUpTwinAutomations()).catch((error) => console.warn("Catching up twins' automations failed", error));
    await import("./team-follows.js").then(({ resumeTeamFollows }) => resumeTeamFollows()).catch((error) => console.warn("Asking hosts about team requests failed", error));
    await catchUpConversationSecrets().catch((error) => console.warn("Giving machines the secrets of their conversations failed", error));
  })().finally(() => { announcing = undefined; });
  return announcing;
}
