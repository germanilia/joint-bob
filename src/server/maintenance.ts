import { failStaleConversationWork, listUnfinishedConversationWork, refreshConversationWork, takeChangedConversationWork } from "../conversation-work.js";
import { activeWaitConversationIds } from "../conversation-waits.js";
import { reconcileAgentResources } from "../agent-resources.js";
import { consolidateAgentInstructions } from "../instruction-migration.js";
import { asNode } from "../account-context.js";
import { migrateProjectKnowledge } from "../project-knowledge.js";
import { getClusterNode } from "../cluster.js";
import { claimConflictForRunningNode, getConversationOwnership } from "../conversation-ownership.js";
import { abandonedShellReason, backgroundTaskConversationId, readActiveBackgroundTaskIdentities, readImplicitShellTasks } from "../background-tasks.js";
import { resolveDataDirectory } from "../data-directory.js";
import { latestConversationSegment } from "../conversation-records.js";
import { conversationOfKey, conversationLeaseRunning, conversationRuntimeDatabase, type RuntimeLeaseInput, sweepExpiredRuntimeLeases } from "../conversation-runtime.js";
import { getHarnessRuntime, listHarnesses } from "../harnesses.js";
import { eventsForPeer, recordPeerFailure, recordPeerReceipt } from "../replication.js";
import { currentRoutingConfigTarget, dueRoutingConfigDeliveries, dropRoutingConfigDelivery, recordRoutingConfigDeliveryFailure, recordRoutingConfigDeliverySuccess, routingConfigDatabase, type PendingRoutingConfigDelivery } from "../routing-configs.js";
import { supervisorRequest } from "../../scripts/supervisor-client.mjs";
import { signedPost } from "./cluster-v2.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { initSystemAiSettings } from "../system-ai-replication.js";
import { isTrustedTwin } from "../cluster-sharing-policy.js";
import { accountEventPeers, mayReplicateEvent, visitorEventAccounts, visitorEventRoute, presentReplicationPeers, replicationDeliveryBatches, sendReplicationV2, signedPeerPost } from "./replication-v2.js";
import { peerAway } from "../peer-presence.js";
import { settled, warnOnChange } from "./quiet-log.js";
import { listRuntimePeers, runtimeFetch } from "./runtime-peers.js";
import { listProjects } from "../store.js";
import { refreshSharedSkills } from "./skill-sharing.js";
import type { HarnessId } from "../types.js";
import { announceConversationsChanged, broadcastSessionsChangedToAllProjects, instructionsChanged, scheduleReviewNotifications, scheduleReviewNotificationsFor, wakeQueuedConversations } from "./realtime.js";
import { replicationReceiptSchema } from "./schemas.js";
import { dropZombieHarnessSessions, harnessSessions, harnessTurnBusy, harnessTurnWorking, reapInactiveHarnessSessions } from "./harness-sessions.js";
import { assertProjectEditable } from "./projects.js";
import { resolutionRoot } from "./routes/project-files.js";
import { flags } from "./state.js";
import { measureOperation } from "./performance-diagnostics.js";

export async function reconcileManagedAgentResources(): Promise<void> {
  const resources = await reconcileAgentResources();
  // Checked every 30 seconds; conflicts that wait for a person are reported when their number changes.
  if (resources.conflicts.length) warnOnChange("agent-resources", `Agent resource reconciliation found ${resources.conflicts.length} conflict(s)`);
  else settled("agent-resources");
  // Instructions only one harness read become part of the global AGENTS.md that every agent reads.
  try {
    if (consolidateAgentInstructions((await getClusterNode()).id)) instructionsChanged();
  } catch (error) { warnOnChange("agent-instructions", `Moving agent instructions into AGENTS.md failed: ${error instanceof Error ? error.message : String(error)}`); }
  try { await refreshSharedSkills(); }
  catch (error) { console.warn("Selective skill refresh failed", error); }
}

async function migrateExistingProjectKnowledge(): Promise<void> {
  await asNode(async () => {
    for (const project of await listProjects()) {
      if (project.locallyOwned === false) continue;
      try {
        await assertProjectEditable(project);
        const root = await resolutionRoot(project.id, project.path);
        migrateProjectKnowledge(root, project.name);
      } catch (error) {
        console.warn(`Project knowledge migration could not finish for ${project.id}`, error);
      }
    }
  });
}

/** Returns true only on the attempt that makes the node ready. */
export async function initializeStartupReadiness(): Promise<boolean> {
  if (flags.startupReady || flags.startupReadinessInProgress) return false;
  flags.startupReadinessInProgress = true;
  try {
    await measureOperation("startup.agentResources", () => reconcileManagedAgentResources());
    await measureOperation("startup.projectKnowledge", migrateExistingProjectKnowledge);
    flags.startupReady = true;
    flags.startupError = undefined;
    console.log("Startup reconciliation completed.");
    // Relay-enforced skills are installed from the stored policy in the background: readiness never waits on a
    // relay download. A relay that is offline keeps them as they are until it pushes its policy again.
    void import("./skill-sharing.js").then(async ({ syncRelaySkills }) => {
      if (await syncRelaySkills()) await (await import("./realtime.js")).reloadSharedSkills();
    }).catch((error) => console.warn("Relay skill sync at startup failed", error));
    return true;
  } catch (error) {
    const failure = error instanceof Error ? error : new Error("Startup reconciliation failed");
    if (flags.startupError?.message !== failure.message) console.warn("Startup reconciliation failed, retrying", failure);
    flags.startupError = failure;
    return false;
  } finally {
    flags.startupReadinessInProgress = false;
  }
}

class RevokedDeliveryTargetError extends Error {
  constructor() { super("Target is no longer an eligible member"); }
}

/** Pushes one pending routing-configuration delivery. Eligibility is re-resolved at
    push time against the node's current clusters and pairings — not the cluster the
    delivery was enrolled under — so a peer that left one shared cluster but remains in
    another still receives its pending event through that one, while a peer with no
    current membership (or a legacy pending after selective mode activated) is dropped
    rather than retried or transmitted. */
async function pushPendingRoutingConfigDelivery(localNodeId: string, delivery: PendingRoutingConfigDelivery): Promise<void> {
  const db = routingConfigDatabase();
  const current = currentRoutingConfigTarget(db, localNodeId, delivery.nodeId);
  if (!current) throw new RevokedDeliveryTargetError();
  if (current.kind === "twin") { await signedPeerPost(current, "/api/cluster/v2/routing-configs", { events: [delivery.event] }); return; }
  await signedPost(db, localNodeId, current.nodeId, current.clusterId!, "/api/cluster/v2/routing-configs", { events: [delivery.event] });
}

let routingConfigFlushInProgress = false;

/** Delivers every due pending routing-configuration event: used by the share, update,
    and delete handlers for an immediate attempt and by the maintenance interval for
    retries while a receiver is offline. A configuration id scopes the flush so one
    share's result reporting describes only that configuration's targets; the
    maintenance interval flushes everything due. */
export async function flushRoutingConfigDeliveries(configId?: string): Promise<Array<{ nodeId: string; name: string; delivered: boolean; error?: string }>> {
  if (routingConfigFlushInProgress) return [];
  routingConfigFlushInProgress = true;
  try {
    const local = await getClusterNode();
    const db = routingConfigDatabase();
    const results: Array<{ nodeId: string; name: string; delivered: boolean; error?: string }> = [];
    for (const delivery of dueRoutingConfigDeliveries(db, new Date(), configId)) {
      // Someone distributing one configuration gets a real attempt; the periodic pass leaves a machine that is away alone.
      if (!configId && peerAway(delivery.nodeId)) continue;
      try {
        await pushPendingRoutingConfigDelivery(local.id, delivery);
        recordRoutingConfigDeliverySuccess(db, delivery.id);
        results.push({ nodeId: delivery.nodeId, name: delivery.name, delivered: true });
      } catch (error) {
        if (error instanceof RevokedDeliveryTargetError) {
          dropRoutingConfigDelivery(db, delivery.id);
          continue;
        }
        const message = error instanceof Error ? error.message : "Distribution failed";
        recordRoutingConfigDeliveryFailure(db, delivery.id, delivery.attempts + 1, message);
        console.warn(`Routing configuration delivery to ${delivery.nodeId} failed: ${message}`);
        results.push({ nodeId: delivery.nodeId, name: delivery.name, delivered: false, error: message });
      }
    }
    return results;
  } finally {
    routingConfigFlushInProgress = false;
  }
}

/** A peer's current conversation running set. See conversation-runtime.ts for the lease rules. */
const RUNTIME_LEASE_TTL_MS = 15_000;

export async function buildRuntimeLeaseSnapshot(localNodeId: string): Promise<RuntimeLeaseInput[]> {
  if (await refreshConversationWork()) {
    // An agent's progress concerns its conversation's project, not every project's list.
    const changed = takeChangedConversationWork();
    announceConversationsChanged(changed);
    wakeQueuedConversations();
    await scheduleReviewNotificationsFor(changed);
  }
  const now = new Date();
  const updatedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + RUNTIME_LEASE_TTL_MS).toISOString();
  const entries = new Map<string, RuntimeLeaseInput>();
  // Advertise only conversations this node is allowed to run: a stale in-flight
  // turn must not borrow the new owner's epoch after a transfer.
  // A conflict this node is named in is claimed by this node, because it is running the
  // conversation, unless the other node advertises a run too; then the person decides.
  const epochFor = async (engine: HarnessId, sessionId: string): Promise<number | null> => {
    let ownership = await getConversationOwnership(engine, sessionId);
    if (ownership?.status === "conflict" && (ownership.ownerNodeId === localNodeId || ownership.transferToNodeId === localNodeId)
      && !conversationLeaseRunning(engine, sessionId, now)) {
      ownership = await claimConflictForRunningNode(ownership, localNodeId);
    }
    if (ownership && ownership.ownerNodeId !== localNodeId) return null;
    return ownership?.epoch ?? 1;
  };
  for (const shared of harnessSessions.values()) {
    if (!harnessTurnBusy(shared)) continue;
    const sessionId = shared.session.id;
    const key = `${shared.engine}\n${sessionId}`;
    const ownershipEpoch = await epochFor(shared.engine, sessionId);
    if (ownershipEpoch === null) continue;
    entries.set(key, { engine: shared.engine, sessionId, ownerNodeId: localNodeId, ownershipEpoch, runId: sessionId, backgroundRunning: !harnessTurnWorking(shared), updatedAt, expiresAt });
  }
  for (const work of listUnfinishedConversationWork()) {
    const key = `${work.engine}\n${work.sessionId}`;
    if (entries.has(key)) continue;
    const ownershipEpoch = await epochFor(work.engine, work.sessionId);
    if (ownershipEpoch === null) continue;
    entries.set(key, {
      engine: work.engine, sessionId: work.sessionId, ownerNodeId: localNodeId,
      ownershipEpoch, runId: work.summary.runId, backgroundRunning: true, updatedAt, expiresAt,
    });
  }
  // A supervised command outlives the turn that started it, so the conversation it
  // belongs to keeps advertising background work until the command ends. The task
  // identity names the logical conversation; the lease names the segment facing it.
  const waiting = activeWaitConversationIds();
  const conversations = new Set([...readActiveBackgroundTaskIdentities(resolveDataDirectory())].map(backgroundTaskConversationId));
  for (const conversationId of new Set([...waiting, ...conversations])) {
    if (!conversationId) continue;
    const segment = await latestConversationSegment(conversationId);
    if (!segment) continue;
    const key = `${segment.engine}\n${segment.sessionId}`;
    const waitActive = waiting.has(conversationId);
    const existing = entries.get(key);
    if (existing) {
      if (existing.backgroundRunning && waitActive) existing.waitActive = true;
      continue;
    }
    const ownershipEpoch = await epochFor(segment.engine, segment.sessionId);
    if (ownershipEpoch === null) continue;
    entries.set(key, {
      engine: segment.engine, sessionId: segment.sessionId, ownerNodeId: localNodeId,
      ownershipEpoch, runId: conversationId, backgroundRunning: true, waitActive, updatedAt, expiresAt,
    });
  }
  for (const adapter of listHarnesses()) {
    if (!adapter.runtime) continue;
    const external = (await getHarnessRuntime(adapter.id)).externalRunning;
    if (!external) continue;
    for (const run of await external()) {
      const key = `${adapter.id}\n${run.sessionId}`;
      if (entries.has(key)) continue;
      const ownershipEpoch = await epochFor(adapter.id, run.sessionId);
      if (ownershipEpoch === null) continue;
      entries.set(key, { engine: adapter.id, sessionId: run.sessionId, ownerNodeId: localNodeId, ownershipEpoch, runId: run.runId, updatedAt, expiresAt });
    }
  }
  return [...entries.values()];
}

let runtimeLeaseBuildInProgress = false;
const runtimeLeasePushesInFlight = new Set<string>();
let localRuntimeLeaseSignature = "[]";

async function pushRuntimeLeaseSnapshot(peer: { id: string; url: string }, body: string): Promise<void> {
  try {
    const response = await runtimeFetch(`${peer.url}/api/cluster/sessions/runtime-snapshot`, {
      method: "POST",
      // Our own machine token, so the receiving peer can bind the snapshot to
      // this node's identity instead of trusting the declared nodeId.
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Peer returned ${response.status}`);
    settled(`lease:${peer.id}`);
  } catch (error) {
    warnOnChange(`lease:${peer.id}`, `Runtime lease push to ${peer.id} failed: ${error instanceof Error ? error.message : "lease replication failed"}`);
  }
}

/** Each peer must apply snapshots in generation order, so a peer whose previous push is
    still in flight skips this one rather than overlapping it. Peers do not wait for each
    other: one that timed out used to stretch every peer's two-second cadence to its
    five-second timeout, and remote running state lagged by as much. */
export function pushToIdlePeers<T extends { id: string }>(peers: T[], push: (peer: T) => Promise<void>): void {
  for (const peer of peers) {
    if (runtimeLeasePushesInFlight.has(peer.id)) continue;
    runtimeLeasePushesInFlight.add(peer.id);
    void push(peer).finally(() => runtimeLeasePushesInFlight.delete(peer.id));
  }
}

export async function pushRuntimeLeaseSnapshots(): Promise<void> {
  if (runtimeLeaseBuildInProgress) return;
  runtimeLeaseBuildInProgress = true;
  try {
    const local = await getClusterNode();
    const leases = await buildRuntimeLeaseSnapshot(local.id);
    const signature = JSON.stringify(leases
      .map(({ engine, sessionId, runId, ownershipEpoch, backgroundRunning, waitActive }) => [engine, sessionId, runId, ownershipEpoch, Boolean(backgroundRunning), Boolean(waitActive)])
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))));
    if (signature !== localRuntimeLeaseSignature) {
      // Only the conversations that started, stopped or changed kind concern their projects' lists.
      const before = new Set(JSON.parse(localRuntimeLeaseSignature).map((entry: unknown[]) => JSON.stringify(entry)));
      const after = new Set(JSON.parse(signature).map((entry: unknown[]) => JSON.stringify(entry)));
      const changed = [...before, ...after].filter((entry) => !before.has(entry) || !after.has(entry))
        .map((entry) => { const [engine, sessionId] = JSON.parse(entry as string) as [string, string]; return { engine, sessionId }; });
      localRuntimeLeaseSignature = signature;
      announceConversationsChanged(changed);
      await scheduleReviewNotificationsFor(changed);
    }
    // A machine that is switched off needs no running set; it gets one as soon as it answers again.
    const peers = (await listRuntimePeers()).filter((peer) => !peerAway(peer.id));
    if (!peers.length) return;
    const generatedAt = leases.length ? leases[0].updatedAt : new Date().toISOString();
    const body = JSON.stringify({ nodeId: local.id, generatedAt, leases });
    pushToIdlePeers(peers, (peer) => pushRuntimeLeaseSnapshot(peer, body));
  } finally {
    runtimeLeaseBuildInProgress = false;
  }
}

let shellReapInProgress = false;

/* Reaps tool-call shells whose turn is never coming back. A job started with
   `joint-bob-task start` is meant to be long-lived and is never reaped. */
export async function reapInactiveConversations(now = Date.now(), data = resolveDataDirectory()): Promise<void> {
  if (shellReapInProgress) return;
  shellReapInProgress = true;
  try {
    const shells = readImplicitShellTasks(data);
    const liveCallers = new Set(shells.filter((shell) => shell.callerUntil > now).map((shell) => shell.identity));
    const { continueStuckTurn } = await import("./stuck-conversations.js");
    for (const stopped of await reapInactiveHarnessSessions(now, liveCallers)) {
      void continueStuckTurn(stopped).catch((error) => console.warn(`Could not continue stuck ${stopped.shared.engine} conversation ${stopped.shared.session.id}`, error));
    }
    await (await import("../budget-guard.js")).enforceRunningBudgets();
    for (const shell of shells) {
      if (shell.callerUntil > now) continue;
      const conversationId = backgroundTaskConversationId(shell.identity);
      const exists = Boolean(conversationId) && Boolean(await latestConversationSegment(conversationId));
      const reason = abandonedShellReason(shell.startedAt, shell.lastOutputAt, exists, now);
      if (!reason) continue;
      try {
        await supervisorRequest(data, { action: "stop", id: shell.id });
        console.warn(`Stopped abandoned shell task ${shell.id}: ${reason}`);
      } catch (error) {
        console.warn(`Could not stop abandoned shell task ${shell.id}`, error);
      }
    }
  } finally {
    shellReapInProgress = false;
  }
}

/** Background work unheard of this long, with no agent process left, is not running. */
export const STALE_WORK_MS = 15 * 60_000;
let staleSweepInProgress = false;

/* Housekeeping for conversations stuck showing "running" when nothing runs: a turn the
   watchdog cancelled that never let go, background work whose process died without
   reporting. Once
   cleared, the normal review rules move the conversation to needs-review. */
export async function sweepStaleConversations(now = Date.now()): Promise<number> {
  if (staleSweepInProgress) return 0;
  staleSweepInProgress = true;
  try {
    const zombies = dropZombieHarnessSessions(now);
    const alive = new Set<string>();
    for (const shared of harnessSessions.values()) if (harnessTurnBusy(shared)) alive.add(`${shared.engine}\n${shared.session.id}`);
    for (const adapter of listHarnesses()) {
      if (!adapter.runtime) continue;
      const external = (await getHarnessRuntime(adapter.id)).externalRunning;
      if (external) for (const run of await external()) alive.add(`${adapter.id}\n${run.sessionId}`);
    }
    for (const identity of readActiveBackgroundTaskIdentities(resolveDataDirectory())) {
      const conversationId = backgroundTaskConversationId(identity);
      const segment = conversationId ? await latestConversationSegment(conversationId) : undefined;
      if (segment) alive.add(`${segment.engine}\n${segment.sessionId}`);
    }
    const failedWork = failStaleConversationWork((engine, sessionId) => alive.has(`${engine}\n${sessionId}`) || conversationLeaseRunning(engine, sessionId), STALE_WORK_MS, now);
    for (const work of failedWork) console.warn(`Cleared stale background work for ${work.engine} conversation ${work.sessionId}`);

    const cleared = zombies.length + failedWork.length;
    if (cleared) {
      broadcastSessionsChangedToAllProjects();
      for (const project of await listProjects()) scheduleReviewNotifications(project.id);
    }
    return cleared;
  } finally {
    staleSweepInProgress = false;
  }
}

/** Notify browsers of expired crash heartbeats. */
export function sweepRuntimeLeases(): void {
  const expired = sweepExpiredRuntimeLeases(conversationRuntimeDatabase());
  if (expired.length) announceConversationsChanged(expired.map(conversationOfKey));
}

export async function flushReplicationOutbox(): Promise<void> {
  if (flags.replicationFlushInProgress) return;
  flags.replicationFlushInProgress = true;
  try {
    const db = await clusterV2Database(), local = await getClusterNode();
    initSystemAiSettings(db, local.id);
    // Twins get every event directly; cluster members get project events through the hubs
    // (cluster-hubs.ts). A visitor's own pins and recents go straight to their home node.
    const own = accountEventPeers(db);
    for (const peer of presentReplicationPeers(db, local.id).filter((peer) => isTrustedTwin(db, local.id, peer.nodeId) || own.has(peer.nodeId))) {
      const twin = isTrustedTwin(db, local.id, peer.nodeId);
      // Any other peer takes only its accounts' events. Without the query narrowed to them, the
      // whole outbox was judged and refused for it on every flush.
      const accounts = twin ? undefined : visitorEventAccounts(db, peer.nodeId);
      if (accounts && !accounts.length) continue;
      const events = await eventsForPeer(peer.nodeId, new Date(), (event) => event.entityType !== "cluster.learning" && event.originNodeId === local.id && (twin || visitorEventRoute(db, local.id, peer.nodeId, event)) && mayReplicateEvent(db, local.id, peer.nodeId, event), accounts);
      if (!events.length) continue;
      for (const batch of replicationDeliveryBatches(events, db)) {
        const logKey = `replication:${peer.nodeId}:${batch[0].entityType === "system.ai" ? "system-ai" : "events"}`;
        try {
          const receipt = replicationReceiptSchema.parse(await sendReplicationV2(peer, batch));
          await recordPeerReceipt(peer.nodeId, receipt.received);
          // The peer took part of the batch. What it left backs off like any failure, so it
          // does not head every later batch and hold back the events the peer does take.
          const taken = new Set(receipt.received);
          // Each event the peer could not apply keeps the peer's reason, so the next look at its retries says why.
          const reasons = new Map((receipt.unapplied ?? []).map((entry) => [entry.id, entry.reason]));
          const left = new Map<string, string[]>();
          for (const event of batch) {
            if (taken.has(event.id)) continue;
            const reason = reasons.has(event.id) ? `Peer did not apply the event: ${reasons.get(event.id)}` : "Peer did not take the event";
            left.set(reason, [...(left.get(reason) ?? []), event.id]);
          }
          for (const [reason, ids] of left) await recordPeerFailure(peer.nodeId, ids, reason);
          settled(logKey);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Peer replication failed";
          await recordPeerFailure(peer.nodeId, batch.map((event) => event.id), message);
          warnOnChange(logKey, `Replication to ${peer.nodeId} failed: ${message}`);
        }
      }
    }
  } finally {
    flags.replicationFlushInProgress = false;
  }
}
