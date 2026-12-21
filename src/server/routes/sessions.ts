import { actingAccount } from "../../account-context.js";
import { conversationPrivacy, keepConversationPrivate, privateConversationMayTravel, privateConversationVisible } from "../../conversation-privacy.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { mayReplicateEvent } from "../replication-v2.js";
import { conversationOfAnotherProject } from "./projects.js";
import { projectAdditionalPaths } from "../session-scope.js";
import { randomUUID } from "node:crypto";
import { copyFile, lstat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { AuthSession } from "../../auth.js";
import { createByTheWayLease, deleteByTheWayLease, getByTheWayLease, getByTheWayLeaseByToken, listByTheWayLeases } from "../../by-the-way-leases.js";
import { type ClusterPeer, getClusterNode } from "../../cluster.js";
import { acceptOwnerTranscript, assertSharedTranscriptReady } from '../shared-transcripts.js';
import { getRuntimePeer, listRuntimePeers, runtimeFetch } from "../runtime-peers.js";
import { beginConversationRecovery, compareAndSetConversationOwnership, type ConversationEngine, type ConversationOwnership, ConversationOwnershipError, finishConversationRecovery, getConversationOwnership, type OwnershipApplyResult, sameConversationOwnership } from "../../conversation-ownership.js";
import { deletedConversationKeys, getConversationRecord } from "../../conversation-records.js";
import { deleteConversationCompletely, type ConversationSegment, type FilesByHarness } from "../conversation-delete.js";
import { dropBrowserConversationGrants } from "../../browser-store.js";
import { askBobRecheck } from "../../control-center/bob-store.js";
import { markConversationReviewed, markConversationsReviewed } from "../../conversation-reviews.js";
import { notificationConversationId, setConversationNotification } from "../../conversation-notifications.js";
import { clearHarnessSessionCache, getHarness, listHarnessSessions } from "../../harnesses.js";
import { conversationWorktreeMissingHere } from "../../project-worktrees.js";
import { getNtfyService } from "../../ntfy.js";
import { deleteNtfySubscriptions, ntfySubscription, savePushSubscription } from "../../push.js";
import { listQueuedPrompts, queuedPromptSnapshot, setPromptQueuePaused } from "../../prompt-queue.js";
import { recordTurnFailure } from "../../turn-failures.js";
import { wakePersistedConversationQueue } from "../conversation-prompt.js";
import { receiveReplicationBatch, type ReplicationEvent } from "../../replication.js";
import { resolveLocalSessionPath } from "../../session-paths.js";
import { getProject, touchProject } from "../../store.js";
import type { ProjectRecord, SessionSummary } from "../../types.js";
import { promptQueueIsDraining } from "../chat.js";
import { peerMayRunHere } from "../cluster-helpers.js";
import { sendError } from "../http-auth.js";
import { isPeerUnreachable } from "../peer-availability.js";
import { callerLeftTakeover, takeoverSignal } from "../takeover-cancel.js";
import { flushReplicationOutbox } from "../maintenance.js";
import { flushPushSubscriptionOutbox } from "../push-flush.js";
import { ConversationForkError, forkLocalConversation } from "../conversation-fork.js";
import { ConversationDeleteMessageError, deleteLocalConversationMessage } from "../conversation-delete-message.js";
import { waitForOwnerTakeback } from "../conversation-takeback.js";
import { assertProjectEditable, projectsWithSharedNames } from "../projects.js";
import { broadcastToAllClients, broadcastToProject, scheduleReviewNotifications, send } from "../realtime.js";
import { disposeHarnessSession, findHarnessSession, harnessSessionBusy, harnessTurnBusy } from "../harness-sessions.js";
import { ownershipSchema, registeredHarnessIdSchema, routedSessionTakeOwnershipSchema, sessionDeleteSchema, sessionNtfySchema, sessionRecoverySchema, sessionReviewedSchema, sessionReviewNotificationsSchema, sessionsReviewedSchema, sessionTakeOwnershipSchema } from "../schemas.js";
import { stopConversationBackgroundTasks } from "../background-tasks.js";
import { conversationWaitActive } from "../../conversation-waits.js";
import { ConversationTransferError, listProjectSessionsWithReviewState, listReviewScopeSessions, requireLocalConversationOwner, noteUnannouncedRunChanges, sharedProjectSessions } from "../sessions-helpers.js";
import { app } from "../state.js";
import { projectListingRevision } from "../../session-listing-revisions.js";

/* One page polling a project with something running rebuilt its whole list every 2.7 s (22 a
   minute at about a second each on the Mac, 2026-11-22). The version a poll compares changes
   whenever the project's list is marked changed, and every OPEN_LIST_POLL_MS anyway: a backstop
   for what changes without being announced, as the kept lists have their age limit. */
export const OPEN_LIST_POLL_MS = 15_000;
function openListRevision(projectId: string, accountId: string, now = Date.now()): string {
  return `${projectListingRevision(projectId)}:${accountId}:${Math.floor(now / OPEN_LIST_POLL_MS)}`;
}

app.use("/api/projects/:projectId/sessions", (request, response, next) => {
  const ids = [request.query.sessionId, request.body?.sessionId, request.body?.conversationId];
  if (ids.some(id => typeof id === "string" && !privateConversationVisible(id))) {
    sendError(response, 404, "Conversation not found"); return;
  }
  next();
});

app.get("/api/projects/:projectId/sessions", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) {
      sendError(response, 404, "Project not found");
      return;
    }
    await touchProject(project.id);
    const authSession = response.locals.authSession as AuthSession;
    const sessionId = z.string().min(1).max(240).optional().parse(request.query.sessionId);
    if (sessionId) {
      const sessions = await listProjectSessionsWithReviewState(project, authSession.userId, authSession.accountId, 0, undefined, Infinity, sessionId);
      response.json({ sessions });
      return;
    }
    const token = typeof request.query.byTheWayToken === "string" ? request.query.byTheWayToken : undefined;
    const temporary = token ? await getByTheWayLeaseByToken(project.id, token) : undefined;
    if (temporary) {
      response.json({ sessions: await listProjectSessionsWithReviewState(project, authSession.userId, authSession.accountId, undefined, temporary.sessionId) });
      return;
    }
    // Every open page asks for this after each change and every two seconds while something
    // runs, alongside the running list and the review inbox. Requests that overlap share one
    // listing, so a slow machine no longer builds the same list several times at once. The
    // two-second poll sends the version it holds (`since`): read once what changes unannounced,
    // and when nothing is marked changed, it is told so instead of the list being built again.
    const since = typeof request.query.since === "string" ? request.query.since : undefined;
    if (since) await noteUnannouncedRunChanges();
    const revision = openListRevision(project.id, authSession.accountId);
    if (since === revision) { response.json({ unchanged: true, revision }); return; }
    // `all=1` lifts the cap on the newest conversations: the Inbox lists every one, and opens an older one from this.
    response.json({ sessions: await sharedProjectSessions(project, authSession.userId, authSession.accountId, true, request.query.all === "1" ? Infinity : undefined), revision });
  } catch (error) {
    next(error);
  }
});

app.put("/api/projects/:projectId/sessions/review-notifications", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionReviewNotificationsSchema.parse(request.body);
    const authSession = response.locals.authSession as AuthSession;
    const sessions = await listProjectSessionsWithReviewState(project, authSession.userId, authSession.accountId);
    const session = sessions.find((candidate) => (candidate.path === payload.sessionPath || candidate.segments?.some((segment) => segment.path === payload.sessionPath)) && !candidate.readOnly);
    if (!session) {
      sendError(response, 404, "Conversation not found");
      return;
    }
    const local = await getClusterNode();
    setConversationNotification(authSession.accountId, project.id, notificationConversationId(session), payload.enabled, local.id);
    flushReplicationOutbox().catch((error) => console.warn("Notification preference flush failed", error));
    broadcastToProject(project.id, { type: "sessionsChanged" });
    if (payload.enabled) scheduleReviewNotifications(project.id);
    response.json({ enabled: payload.enabled });
  } catch (error) {
    next(error);
  }
});

app.put("/api/projects/:projectId/sessions/ntfy", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionNtfySchema.parse(request.body);
    const authSession = response.locals.authSession as AuthSession;
    const sessions = await listProjectSessionsWithReviewState(project, authSession.userId, authSession.accountId);
    const session = sessions.find((candidate) => candidate.path === payload.sessionPath && !candidate.readOnly);
    if (!session) { sendError(response, 404, "Conversation not found"); return; }
    if (payload.enabled) {
      if (!payload.serviceId || !payload.topic) { sendError(response, 400, "Enabling ntfy publishing needs a service and a topic"); return; }
      const service = getNtfyService(payload.serviceId);
      if (!service) { sendError(response, 404, "ntfy service not found"); return; }
      const conversationId = notificationConversationId(session);
      await deleteNtfySubscriptions(authSession.userId, project.id, conversationId);
      await savePushSubscription(ntfySubscription(service.url, payload.topic, service.token, project.id, conversationId), authSession.userId, project.id, conversationId, session.title || project.name, authSession.accountId);
      // Publishing reviews is a review notification, so opting in implies the review preference.
      const local = await getClusterNode();
      setConversationNotification(authSession.accountId, project.id, conversationId, true, local.id);
      flushReplicationOutbox().catch((error) => console.warn("Notification preference flush failed", error));
      scheduleReviewNotifications(project.id);
    } else {
      await deleteNtfySubscriptions(authSession.userId, project.id, notificationConversationId(session));
    }
    flushPushSubscriptionOutbox().catch((error) => console.warn("Push subscription flush failed", error));
    broadcastToProject(project.id, { type: "sessionsChanged" });
    response.json({ enabled: payload.enabled });
  } catch (error) {
    next(error);
  }
});

const privateStartSchema = z.object({ sessionId: z.string().uuid(), nodeId: z.string().uuid(), engine: registeredHarnessIdSchema, title: z.string().trim().min(1).max(120), secretAccountIds: z.array(z.string().uuid()).max(100) }).strict();

app.post("/api/projects/:projectId/sessions/private-start", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const { nodeId, ...input } = privateStartSchema.parse(request.body);
    const actor = actingAccount(), local = await getClusterNode(), db = await clusterV2Database();
    const privacy = { sessionId: input.sessionId, homeNodeId: local.id, accountId: actor?.role === "admin" ? null : actor?.accountId ?? null };
    if (!actor || actor.isRemoteLogin || actor.viaLiveRelay || !privateConversationMayTravel(db, local.id, nodeId, privacy)) {
      sendError(response, 403, "Private conversations can only run on your own machines"); return;
    }
    if (await getConversationRecord(project.id, input.engine, input.sessionId) && !conversationPrivacy(input.sessionId, db)) {
      sendError(response, 409, "Conversation visibility cannot change after creation"); return;
    }
    keepConversationPrivate(privacy, db);
    if (nodeId !== local.id) {
      const peer = await getRuntimePeer(nodeId);
      if (!peer) { sendError(response, 409, "The selected twin is unavailable"); return; }
      const prepared = await runtimeFetch(`${peer.url}/api/cluster/quick-notes/prepare`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, projectId: project.id, privateConversation: true }), signal: AbortSignal.timeout(15_000),
      });
      if (!prepared.ok) { sendError(response, 409, "The selected twin could not prepare a private conversation"); return; }
    }
    response.status(201).json({ visibility: "private" });
  } catch (error) { next(error); }
});

const sessionForkSchema = z.object({ engine: registeredHarnessIdSchema, sessionId: z.string().min(1).max(240) }).strict();

app.post("/api/projects/:projectId/sessions/fork", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionForkSchema.parse(request.body);
    const local = await getClusterNode();
    const ownership = await getConversationOwnership(payload.engine, payload.sessionId);
    if (ownership && ownership.ownerNodeId !== local.id) {
      const peer = await getRuntimePeer(ownership.ownerNodeId);
      if (!peer) throw new ConversationForkError(409, "Conversation owner is unavailable");
      let routed: globalThis.Response;
      try {
        routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/fork`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.timeout(30_000),
        });
      } catch { throw new ConversationForkError(409, "Conversation owner is unavailable; fork was not confirmed"); }
      response.status(routed.status).json(await routed.json());
      if (routed.ok) broadcastToProject(project.id, { type: "sessionsChanged" });
      return;
    }
    const authSession = response.locals.authSession as AuthSession;
    const session = await forkLocalConversation(project, payload.engine, payload.sessionId, "[F]", { userId: authSession.userId, username: authSession.accountId });
    broadcastToProject(project.id, { type: "sessionsChanged" });
    response.status(201).json({ session });
  } catch (error) {
    if (error instanceof ConversationForkError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post(["/api/cluster/sessions/fork", "/api/cluster/v2/runtime/sessions/fork"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = sessionForkSchema.extend({ projectId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const session = await forkLocalConversation(project, payload.engine, payload.sessionId);
    broadcastToProject(project.id, { type: "sessionsChanged" });
    response.status(201).json({ session });
  } catch (error) {
    if (error instanceof ConversationForkError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

const sessionDeleteMessageSchema = z.object({
  engine: registeredHarnessIdSchema,
  sessionId: z.string().min(1).max(240),
  messageId: z.string().min(1).max(240).optional(),
  segmentIndex: z.number().int().min(0).optional(),
  match: z.object({
    role: z.enum(["user", "assistant", "toolResult", "error"]),
    text: z.string().max(200_000),
    occurrenceFromEnd: z.number().int().min(0).optional(),
  }).strict().optional(),
}).strict().refine((value) => Boolean(value.messageId || value.match), { message: "messageId or match is required" });

app.delete("/api/projects/:projectId/sessions/messages", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionDeleteMessageSchema.parse(request.body);
    const local = await getClusterNode();
    const ownership = await getConversationOwnership(payload.engine, payload.sessionId);
    if (ownership && ownership.ownerNodeId !== local.id) {
      const peer = await getRuntimePeer(ownership.ownerNodeId);
      if (!peer) throw new ConversationDeleteMessageError(409, "Conversation owner is unavailable");
      let routed: globalThis.Response;
      try {
        routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/delete-message`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.timeout(30_000),
        });
      } catch { throw new ConversationDeleteMessageError(409, "Conversation owner is unavailable; message delete was not confirmed"); }
      response.status(routed.status).json(await routed.json());
      if (routed.ok) broadcastToProject(project.id, { type: "sessionsChanged" });
      return;
    }
    const authSession = response.locals.authSession as AuthSession;
    const result = await deleteLocalConversationMessage(project, payload, { userId: authSession.userId, username: authSession.accountId });
    response.json(result);
  } catch (error) {
    if (error instanceof ConversationDeleteMessageError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post(["/api/cluster/sessions/delete-message", "/api/cluster/v2/runtime/sessions/delete-message"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = sessionDeleteMessageSchema.safeExtend({ projectId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const result = await deleteLocalConversationMessage(project, payload);
    response.json(result);
  } catch (error) {
    if (error instanceof ConversationDeleteMessageError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

const byTheWayCloseSchema = sessionForkSchema.extend({ token: z.string().uuid(), nodeId: z.string().uuid().optional() });

async function createLocalByTheWay(project: ProjectRecord, engine: ConversationEngine, sessionId: string, viewer?: { userId: string; username: string }): Promise<{ session: SessionSummary; token: string }> {
  const session = await forkLocalConversation(project, engine, sessionId, "[BTW]", viewer);
  try {
    const lease = await createByTheWayLease(project.id, session.harnessId, session.id);
    return { session, token: lease.token };
  } catch (error) {
    await deleteLocalConversation(project, session.harnessId, session.id).catch((cleanupError) => console.warn("Could not roll back By the Way fork", cleanupError));
    throw error;
  }
}

async function closeLocalByTheWay(project: ProjectRecord, engine: ConversationEngine, sessionId: string, token: string): Promise<void> {
  const lease = await getByTheWayLease(project.id, engine, sessionId, token);
  if (!lease) throw new ConversationDeleteError(404, "By the Way conversation not found");
  const shared = findHarnessSession(project.id, engine, sessionId);
  if (shared && harnessSessionBusy(shared)) {
    await shared.session.cancel();
    const deadline = Date.now() + 10_000;
    while (harnessSessionBusy(shared) && Date.now() < deadline) await delay(20);
    if (harnessSessionBusy(shared)) throw new ConversationDeleteError(409, "By the Way conversation is still stopping");
  }
  try {
    await deleteLocalConversation(project, engine, sessionId);
  } catch (error) {
    if (!(error instanceof ConversationDeleteError) || error.status !== 404) throw error;
  }
  await deleteByTheWayLease(lease);
}

export async function cleanupAbandonedByTheWayConversations(): Promise<void> {
  for (const lease of await listByTheWayLeases()) {
    try {
      const project = await getProject(lease.projectId);
      if (project) await closeLocalByTheWay(project, lease.engine, lease.sessionId, lease.token);
      else await deleteByTheWayLease(lease);
    } catch (error) {
      console.warn(`Could not delete abandoned By the Way conversation ${lease.sessionId}`, error);
    }
  }
}

async function byTheWayOwner(engine: ConversationEngine, sessionId: string, requestedNodeId?: string): Promise<ClusterPeer | undefined> {
  const local = await getClusterNode();
  const ownership = await getConversationOwnership(engine, sessionId);
  const ownerNodeId = requestedNodeId ?? ownership?.ownerNodeId;
  if (!ownerNodeId || ownerNodeId === local.id) return undefined;
  const peer = await getRuntimePeer(ownerNodeId);
  if (!peer) throw new ConversationDeleteError(409, "Conversation owner is unavailable");
  return peer;
}

app.post("/api/projects/:projectId/sessions/by-the-way", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionForkSchema.parse(request.body);
    const peer = await byTheWayOwner(payload.engine, payload.sessionId);
    if (peer) {
      const routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/by-the-way`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.timeout(30_000),
      });
      const body = await routed.json();
      if (routed.ok) {
        const result = z.object({ session: z.object({ harnessId: registeredHarnessIdSchema, id: z.string().min(1) }).passthrough(), token: z.string().uuid() }).parse(body);
        try {
          await createByTheWayLease(project.id, result.session.harnessId, result.session.id, result.token);
        } catch (error) {
          await runtimeFetch(`${peer.url}/api/cluster/sessions/by-the-way/close`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: project.id, engine: result.session.harnessId, sessionId: result.session.id, token: result.token }), signal: AbortSignal.timeout(30_000),
          }).catch((cleanupError) => console.warn("Could not roll back remote By the Way fork", cleanupError));
          throw error;
        }
      }
      response.status(routed.status).json(body);
      return;
    }
    const authSession = response.locals.authSession as AuthSession;
    response.status(201).json(await createLocalByTheWay(project, payload.engine, payload.sessionId, { userId: authSession.userId, username: authSession.accountId }));
  } catch (error) {
    if (error instanceof ConversationForkError || error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post(["/api/cluster/sessions/by-the-way", "/api/cluster/v2/runtime/sessions/by-the-way"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = sessionForkSchema.extend({ projectId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    response.status(201).json(await createLocalByTheWay(project, payload.engine, payload.sessionId));
  } catch (error) {
    if (error instanceof ConversationForkError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post("/api/projects/:projectId/sessions/by-the-way/close", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = byTheWayCloseSchema.parse(request.body);
    const peer = await byTheWayOwner(payload.engine, payload.sessionId, payload.nodeId);
    if (peer) {
      const routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/by-the-way/close`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.timeout(30_000),
      });
      const body = await routed.json();
      if (routed.ok) {
        const shadow = await getByTheWayLease(project.id, payload.engine, payload.sessionId, payload.token);
        if (shadow) await deleteByTheWayLease(shadow);
      }
      response.status(routed.status).json(body);
      return;
    }
    await closeLocalByTheWay(project, payload.engine, payload.sessionId, payload.token);
    response.json({ closed: true });
  } catch (error) {
    if (error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post(["/api/cluster/sessions/by-the-way/close", "/api/cluster/v2/runtime/sessions/by-the-way/close"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = byTheWayCloseSchema.extend({ projectId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    await closeLocalByTheWay(project, payload.engine, payload.sessionId, payload.token);
    response.json({ closed: true });
  } catch (error) {
    if (error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

function ownershipEvent(record: ConversationOwnership, originNodeId: string) {
  return {
    id: randomUUID(), originNodeId, entityType: "conversation.ownership", entityKey: `${record.engine}:${record.sessionId}`,
    operation: "upsert", payload: { ...record, originNodeId }, createdAt: new Date().toISOString(),
  };
}

// Peers reached through a Tailscale relay take several seconds per request.
const TAKEOVER_PEER_TIMEOUT_MS = 15_000;

const RUNTIME_SHARING_REFUSAL = "Runtime resource is not shared with this node";

class OwnershipAcknowledgementError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function applyOwnershipToPeer(peer: ClusterPeer, record: ConversationOwnership, originNodeId: string): Promise<OwnershipApplyResult> {
  const response = await runtimeFetch(`${peer.url}/api/cluster/sessions/ownership/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ record, originNodeId }), signal: AbortSignal.timeout(TAKEOVER_PEER_TIMEOUT_MS),
  });
  const result = await response.json() as OwnershipApplyResult & { error?: string };
  if (!response.ok) throw new OwnershipAcknowledgementError(result.error || `Ownership acknowledgement failed from ${peer.name}`, response.status);
  return result;
}

app.get(["/api/cluster/sessions/ownership", "/api/cluster/v2/runtime/sessions/ownership"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const engine = registeredHarnessIdSchema.parse(request.query.engine);
    const sessionId = z.string().min(1).max(240).parse(request.query.sessionId);
    response.json({ ownership: await getConversationOwnership(engine, sessionId) ?? null });
  } catch (error) { next(error); }
});

app.post(["/api/cluster/sessions/ownership/apply", "/api/cluster/v2/runtime/sessions/ownership/apply"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = z.object({ record: ownershipSchema, originNodeId: z.string().uuid() }).parse(request.body);
    const originNodeId = response.locals.machineNodeId as string;
    if (payload.originNodeId !== originNodeId) { sendError(response, 403, "Ownership origin does not match authenticated peer"); return; }
    await receiveReplicationBatch({ events: [ownershipEvent(payload.record, originNodeId)] });
    const current = await getConversationOwnership(payload.record.engine, payload.record.sessionId) ?? null;
    response.json({ accepted: sameConversationOwnership(current ?? undefined, payload.record), current });
  } catch (error) { next(error); }
});

interface ConversationTranscriptPresence { found: boolean; hasTranscript: boolean }

/**
 * Worktree conversations live outside the project folder; a lookup that misses them sees only their draft record.
 * Every conversation is listed: these lookups find one by id, and an older one is past a history list's 50.
 */
async function listProjectScopeSessions(project: ProjectRecord): Promise<SessionSummary[]> {
  return listHarnessSessions({ ...project, additionalPaths: await projectAdditionalPaths(project.id) }, [], [], Infinity, { usage: false });
}

async function localConversationTranscriptPresence(project: ProjectRecord, engine: ConversationEngine, sessionId: string): Promise<ConversationTranscriptPresence> {
  const session = (await listProjectScopeSessions(project)).find((candidate) => candidate.harnessId === engine && candidate.id === sessionId);
  return { found: Boolean(session), hasTranscript: Boolean(session && !session.draft) };
}

app.get(["/api/cluster/sessions/transcript-presence", "/api/cluster/v2/runtime/sessions/transcript-presence"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const query = z.object({ projectId: z.string().min(1), engine: registeredHarnessIdSchema, sessionId: z.string().min(1).max(240) }).parse(request.query);
    const project = await getProject(query.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    response.json(await localConversationTranscriptPresence(project, query.engine, query.sessionId));
  } catch (error) { next(error); }
});

function conversationIsActive(projectId: string, engine: ConversationEngine, sessionId: string, _sessionPath: string): boolean {
  const shared = findHarnessSession(projectId, engine, sessionId);
  return Boolean(shared && harnessSessionBusy(shared));
}

function conversationSessionIsOpen(projectId: string, engine: ConversationEngine, sessionId: string, _sessionPath: string): boolean {
  return Boolean(findHarnessSession(projectId, engine, sessionId));
}

async function replicateExactOwnership(peers: ClusterPeer[], record: ConversationOwnership, originNodeId: string): Promise<void> {
  const results = await Promise.all(peers.map((peer) => applyOwnershipToPeer(peer, record, originNodeId)));
  const rejected = results.find((result) => !result.accepted || !sameConversationOwnership(result.current ?? undefined, record));
  if (rejected) throw new Error(`Peer rejected ownership state: ${JSON.stringify(rejected.current)}`);
}

async function assertDraftTakeoverReady(project: ProjectRecord, matching: SessionSummary, localId: string, peers: ClusterPeer[]): Promise<void> {
  if (!matching.draft) return;
  const ownership = await getConversationOwnership(matching.harnessId, matching.id);
  if (!ownership || ownership.ownerNodeId === localId) return;
  const owner = peers.find((peer) => peer.id === ownership.ownerNodeId);
  if (!owner) throw new ConversationTransferError("Conversation owner is not a peer for this project; cannot verify transcript synchronization");
  const url = new URL("/api/cluster/sessions/transcript-presence", owner.url);
  url.searchParams.set("projectId", project.id);
  url.searchParams.set("engine", matching.harnessId);
  url.searchParams.set("sessionId", matching.id);
  let response: globalThis.Response;
  try {
    response = await runtimeFetch(url, { signal: AbortSignal.timeout(TAKEOVER_PEER_TIMEOUT_MS) });
  } catch (error) {
    if (!peerIsUnreachable(error)) throw error;
    throw new ConversationTransferError(`${owner.name} did not answer the transcript check; cannot verify transcript synchronization`);
  }
  if (!response.ok) throw new Error(`Transcript presence check failed on ${owner.name}`);
  const presence = z.object({ found: z.boolean(), hasTranscript: z.boolean() }).parse(await response.json());
  if (!presence.found || presence.hasTranscript) throw new ConversationTransferError("Wait for the conversation transcript to synchronize to this node before taking ownership");
}

app.post(["/api/cluster/sessions/queue-transfer", "/api/cluster/v2/runtime/sessions/queue-transfer"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = z.object({ projectId: z.string().min(1), engine: registeredHarnessIdSchema, sessionId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const listed = await listProjectScopeSessions(project);
    if (!listed.some((session) => session.id === payload.sessionId && session.harnessId === payload.engine)) throw new ConversationTransferError("Queue conversation is not the active segment in this project");
    const local = await getClusterNode();
    const destination = response.locals.machineNodeId as string;
    const current = await getConversationOwnership(payload.engine, payload.sessionId);
    if (!current || current.ownerNodeId !== local.id || !["owned", "transferring", "conflict"].includes(current.status)) throw new ConversationTransferError("Queue transfer requires its current owner");
    if (current.status === "transferring" && current.transferToNodeId !== destination) throw new ConversationTransferError("Conversation is transferring to another node");
    const record = await getConversationRecord(project.id, payload.engine, payload.sessionId);
    const conversationId = record?.conversationId ?? payload.sessionId;
    if (conversationWaitActive(project.id, conversationId)) throw new ConversationTransferError("Cancel the conversation's wait before transferring it to another node");
    const key = `${project.id}:${conversationId}`;
    const transferSession = async () => (await listProjectSessionsWithReviewState(project, "", "")).find(session => session.id === payload.sessionId);
    let listedSession = await transferSession();
    if (promptQueueIsDraining(key) || listedSession?.turnRunning) throw new ConversationTransferError("Wait for the current queue dispatch to finish before transferring");
    // Background tasks belong to the node that runs them and cannot follow the
    // conversation, so the owner stops them rather than refusing the transfer.
    if (listedSession?.running) {
      await stopConversationBackgroundTasks(record?.conversationId ?? payload.sessionId);
      listedSession = await transferSession();
      if (promptQueueIsDraining(key) || listedSession?.running) throw new ConversationTransferError("Background work is still running in this conversation; wait for it to finish before transferring");
    }
    const fenced = { ...current, status: "transferring" as const, transferToNodeId: destination };
    const result = await compareAndSetConversationOwnership(current, fenced, local.id);
    if (!result.accepted) throw new ConversationTransferError("Conversation owner changed during queue transfer");
    if (promptQueueIsDraining(key) || conversationWaitActive(project.id, conversationId)) {
      await compareAndSetConversationOwnership(fenced, { ...fenced, epoch: fenced.epoch + 1, status: "owned", transferToNodeId: null }, local.id);
      throw new ConversationTransferError("Queue dispatch is settling; retry transfer");
    }
    response.json({ events: [ownershipEvent(fenced, local.id), ...queuedPromptSnapshot(key)] });
  } catch (error) { next(error); }
});

// The source arbitrates completion against cancellation using the exact fence.
// A destination must not commit independently at the same epoch as a cancellation.
app.post(["/api/cluster/sessions/queue-transfer/cancel", "/api/cluster/v2/runtime/sessions/queue-transfer/cancel", "/api/cluster/sessions/queue-transfer/complete", "/api/cluster/v2/runtime/sessions/queue-transfer/complete"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const { projectId, record } = z.object({ projectId: z.string().min(1), record: ownershipSchema }).parse(request.body);
    if (!await getConversationRecord(projectId, record.engine, record.sessionId)) { sendError(response, 404, "Conversation not found in this project"); return; }
    const local = await getClusterNode();
    if (record.ownerNodeId !== local.id || record.status !== "transferring" || record.transferToNodeId !== response.locals.machineNodeId) {
      sendError(response, 403, "Only the transfer destination may cancel its fence"); return;
    }
    const restored = { ...record, ownerNodeId: request.path.endsWith("/complete") ? record.transferToNodeId! : local.id, epoch: record.epoch + 1, status: "owned" as const, transferToNodeId: null };
    response.json(await compareAndSetConversationOwnership(record, restored, local.id));
  } catch (error) { next(error); }
});

async function settleQueueTransfer(projectId: string, record: ConversationOwnership, peers: ClusterPeer[], action: "cancel" | "complete"): Promise<OwnershipApplyResult> {
  const source = peers.find(peer => peer.id === record.ownerNodeId);
  if (!source) throw new Error(`Cannot ${action} transfer: source node is unavailable`);
  const response = await runtimeFetch(`${source.url}/api/cluster/sessions/queue-transfer/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, record }), signal: AbortSignal.timeout(TAKEOVER_PEER_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Could not ${action} transfer (${response.status})`);
  const result = await response.json() as OwnershipApplyResult;
  if (result.current) await receiveReplicationBatch({ events: [ownershipEvent(result.current, source.id)] });
  return result;
}

function peerIsUnreachable(error: unknown): boolean {
  return error instanceof TypeError || error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name);
}

async function synchronizeQueueBeforeTakeover(projectId: string, engine: ConversationEngine, sessionId: string, localId: string, peers: ClusterPeer[], requireOnline = false, offlineOwnerNodeId?: string) {
  const unavailable = new Set<string>();
  const refused = new Map<string, string>();
  const current = await getConversationOwnership(engine, sessionId);
  if (current?.ownerNodeId === localId && current.status === "owned") return { unavailable, refused };
  await Promise.all(peers.map(async (peer) => {
    const url = new URL("/api/cluster/sessions/ownership", peer.url);
    url.searchParams.set("engine", engine); url.searchParams.set("sessionId", sessionId);
    let body: unknown;
    try {
      const reply = await runtimeFetch(url, { signal: AbortSignal.timeout(TAKEOVER_PEER_TIMEOUT_MS) });
      if (!reply.ok) {
        const refusal = await reply.json().catch(() => ({})) as { error?: string };
        const message = `Cannot verify queue ownership on ${peer.name} (${reply.status}${refusal.error ? `: ${refusal.error}` : ""})`;
        if (reply.status === 403 && refusal.error === RUNTIME_SHARING_REFUSAL && !requireOnline) {
          refused.set(peer.id, message);
          return;
        }
        throw new ConversationTransferError(message);
      }
      body = await reply.json();
    } catch (error) {
      if (!peerIsUnreachable(error)) throw error;
      unavailable.add(peer.id);
      return;
    }
    const remote = z.object({ ownership: ownershipSchema.nullable() }).parse(body).ownership;
    if (remote) await receiveReplicationBatch({ events: [ownershipEvent(remote, peer.id)] });
  }));
  if (requireOnline && unavailable.size) throw new ConversationTransferError("Scheduled ownership transfer requires all peers online");
  const previous = await getConversationOwnership(engine, sessionId);
  // Check after merging replies so a peer confirmed as owner can still refuse.
  const ownerRefusal = previous && refused.get(previous.ownerNodeId);
  if (ownerRefusal) throw new ConversationTransferError(ownerRefusal);
  if (offlineOwnerNodeId) {
    if (previous?.ownerNodeId !== offlineOwnerNodeId || !unavailable.has(offlineOwnerNodeId)) {
      throw new ConversationTransferError("The owner changed or is reachable again. Reopen the conversation before taking ownership");
    }
    return { unavailable, refused };
  }
  if (requireOnline && previous && previous.ownerNodeId !== localId && !peers.some(peer => peer.id === previous.ownerNodeId)) throw new ConversationTransferError("Conversation owner is unavailable");
  if (!previous || previous.ownerNodeId === localId) return { unavailable, refused };
  const source = peers.find((peer) => peer.id === previous.ownerNodeId);
  // Offline takeover uses the last replicated queue. The higher ownership epoch
  // and its durable outbox event fence the old owner when it reconnects.
  if (!source || unavailable.has(source.id)) return { unavailable, refused };
  let snapshot: { events: ReplicationEvent[] };
  let acknowledged = false;
  try {
    const response = await runtimeFetch(`${source.url}/api/cluster/sessions/queue-transfer`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      // The owner may stop background tasks first, which can take several seconds.
      body: JSON.stringify({ projectId, engine, sessionId }), signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const refusal = await response.json().catch(() => ({})) as { error?: string };
      throw new ConversationTransferError(`Queue transfer was not acknowledged by its owner${refusal.error ? `: ${refusal.error}` : "; wait for dispatch to finish and retry"}`);
    }
    acknowledged = true;
    snapshot = await response.json() as { events: ReplicationEvent[] };
    // The source answers with this conversation's ownership and queue, and nothing else.
    const db = await clusterV2Database();
    const events = snapshot.events.filter(event => ["conversation.ownership", "conversation.queue"].includes(event.entityType)
      && event.originNodeId === source.id && mayReplicateEvent(db, localId, source.id, event));
    await receiveReplicationBatch({ ...snapshot, events });
  } catch (error) {
    if (peerIsUnreachable(error) && !requireOnline) { unavailable.add(source.id); return { unavailable, refused }; }
    if (acknowledged || peerIsUnreachable(error)) {
      await settleQueueTransfer(projectId, { ...previous, status: "transferring", transferToNodeId: localId }, peers, "cancel");
    }
    throw error;
  }
  return { unavailable, refused };
}

// Fence before cancelling: a cancelled turn must not dispatch the next queued prompt.
async function prepareForcedOwnership(project: ProjectRecord, session: SessionSummary, fence: ConversationOwnership): Promise<string> {
  const current = await getConversationOwnership(session.harnessId, session.id);
  const local = await getClusterNode();
  if (!sameConversationOwnership(current, fence)) {
    if (current && current.epoch >= fence.epoch) throw new ConversationTransferError("Ownership changed during force transfer; check again");
    const applied = await compareAndSetConversationOwnership(current, fence, local.id);
    if (!applied.accepted) throw new ConversationTransferError("Ownership changed during force transfer; check again");
  }
  const live = findHarnessSession(project.id, session.harnessId, session.id);
  if (live && harnessTurnBusy(live)) await live.session.cancel("Stopped by an explicit force ownership transfer");
  const record = await getConversationRecord(project.id, session.harnessId, session.id);
  await stopConversationBackgroundTasks(record?.conversationId ?? session.id);
  const deadline = Date.now() + 10_000;
  while (live && harnessSessionBusy(live) && Date.now() < deadline) await delay(50);
  if (live && harnessSessionBusy(live)) throw new ConversationTransferError("The running conversation did not stop; ownership remains fenced");
  const file = getHarness(session.harnessId).paths.transcriptFile?.(session.path);
  if (!file || session.draft) throw new ConversationTransferError("A local transcript is required for force transfer");
  const saved = `${file}.force-transfer-${randomUUID()}.bak`;
  await copyFile(file, saved);
  return saved;
}

app.post(["/api/cluster/sessions/force-prepare", "/api/cluster/v2/runtime/sessions/force-prepare"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const { projectId, record } = z.object({ projectId: z.string().min(1), record: ownershipSchema }).parse(request.body);
    if (record.ownerNodeId !== response.locals.machineNodeId || record.status !== "recovering") { sendError(response, 403, "Force transfer must be fenced by its destination"); return; }
    const project = await getProject(projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const session = (await listProjectScopeSessions(project)).find(item => item.id === record.sessionId && item.harnessId === record.engine);
    if (!session) { sendError(response, 404, "Conversation not found"); return; }
    response.json({ saved: await prepareForcedOwnership(project, session, record) });
  } catch (error) { next(error); }
});

async function forceLocalSessionOwnership(project: ProjectRecord, session: SessionSummary, localId: string, peers: ClusterPeer[], title: string, signal: AbortSignal) {
  const unavailable = new Set<string>();
  const refused = new Map<string, string>();
  // Read every peer, including when this node is already the recorded owner.
  // The live runner can be a different machine from the recorded owner.
  await Promise.all(peers.map(async peer => {
    try {
      const query = new URLSearchParams({ engine: session.harnessId, sessionId: session.id });
      const reply = await runtimeFetch(`${peer.url}/api/cluster/sessions/ownership?${query}`, { signal: AbortSignal.timeout(TAKEOVER_PEER_TIMEOUT_MS) });
      if (reply.status === 403) {
        refused.set(peer.id, `Cannot check ownership on ${peer.name} (${reply.status})`);
        return;
      }
      if (!reply.ok) throw new Error(`Cannot check ownership on ${peer.name} (${reply.status})`);
      const remote = z.object({ ownership: ownershipSchema.nullable() }).parse(await reply.json()).ownership;
      if (remote) await receiveReplicationBatch({ events: [ownershipEvent(remote, peer.id)] });
    } catch (error) { if (!peerIsUnreachable(error)) throw error; unavailable.add(peer.id); }
  }));
  const expected = await getConversationOwnership(session.harnessId, session.id);
  // An access refusal from the owner cannot stand in for its chance to veto.
  const ownerRefusal = expected && refused.get(expected.ownerNodeId);
  if (ownerRefusal) throw new ConversationTransferError(ownerRefusal);
  for (const peerId of refused.keys()) unavailable.add(peerId);
  if (expected && expected.ownerNodeId !== localId) {
    const owner = peers.find(peer => peer.id === expected.ownerNodeId);
    if (!owner) throw new ConversationTransferError("The controlling node is no longer a project peer");
    if (!unavailable.has(owner.id)) await waitForOwnerTakeback(project.id, expected, owner, title, signal);
  }
  signal.throwIfAborted();
  const fence: ConversationOwnership = { engine: session.harnessId, sessionId: session.id, ownerNodeId: localId, epoch: (expected?.epoch ?? 0) + 1, status: "recovering", transferToNodeId: null };
  const fenced = await compareAndSetConversationOwnership(expected, fence, localId);
  if (!fenced.accepted) throw new ConversationTransferError("Ownership changed during force transfer; check again");
  const saved = await prepareForcedOwnership(project, session, fence);
  await Promise.all(peers.filter(peer => !unavailable.has(peer.id)).map(async peer => {
    try {
      const reply = await runtimeFetch(`${peer.url}/api/cluster/sessions/force-prepare`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, record: fence }), signal: AbortSignal.timeout(30_000),
      });
      if (!reply.ok) throw new Error(`Could not stop and preserve the conversation on ${peer.name} (${reply.status}); ownership remains fenced`);
    } catch (error) { if (!peerIsUnreachable(error)) throw error; unavailable.add(peer.id); }
  }));
  const ownership: ConversationOwnership = { ...fence, epoch: fence.epoch + 1, status: "owned" };
  const committed = await compareAndSetConversationOwnership(fence, ownership, localId);
  if (!committed.accepted) throw new ConversationTransferError("Ownership changed during force transfer; check again");
  await Promise.all(peers.filter(peer => !unavailable.has(peer.id)).map(async peer => {
    try {
      const result = await applyOwnershipToPeer(peer, ownership, localId);
      if (!result.accepted) throw new Error(`Ownership transferred, but ${peer.name} reports a different owner; check again`);
    } catch (error) { if (!peerIsUnreachable(error)) throw error; unavailable.add(peer.id); }
  }));
  return { sessionPath: session.path, ownership, pendingPeerIds: [...unavailable], saved };
}

type TakeoverResult = { sessionPath: string; ownership: ConversationOwnership; pendingPeerIds: string[]; saved?: string };
type Takeover = { kind: string; promise: Promise<TakeoverResult>; controller: AbortController; callers: number };
const transferringSessions = new Map<string, Takeover>();

/**
 * Waits for a takeover with everyone else who asked for it. It is cancelled only once every caller has gone:
 * one page closing must not undo a transfer another page still waits for.
 */
async function shareTakeover(takeover: Takeover, caller?: AbortSignal): Promise<TakeoverResult> {
  takeover.callers++;
  const leave = () => { if (--takeover.callers === 0) takeover.controller.abort(caller!.reason); };
  if (caller?.aborted) leave(); else caller?.addEventListener("abort", leave, { once: true });
  try { return await takeover.promise; } finally { caller?.removeEventListener("abort", leave); }
}

export async function takeLocalSessionOwnership(project: ProjectRecord, payload: z.infer<typeof routedSessionTakeOwnershipSchema>, requireOnline = false, caller?: AbortSignal): Promise<TakeoverResult> {
  const [local, sessions, projectPeers] = await Promise.all([getClusterNode(), listProjectScopeSessions(project), listRuntimePeers(project.id)]);
  if (payload.peerId !== local.id) throw new Error("Takeover destination is not this node");
  const matching = payload.sessionId ? sessions.find((session) => session.id === payload.sessionId) : sessions.find((session) => session.path === payload.sessionPath);
  if (!matching) throw new ConversationTransferError("Conversation was not found on the destination node");
  const privacy = conversationPrivacy(matching.id);
  const db = await clusterV2Database();
  const peers = privacy ? projectPeers.filter(peer => privateConversationMayTravel(db, local.id, peer.id, privacy)) : projectPeers;
  if (payload.force && payload.offlineOwnerNodeId) throw new ConversationTransferError("Choose either force transfer or an offline takeover");
  if (payload.force && matching.draft) throw new ConversationTransferError("Wait for the conversation transcript to synchronize before forcing ownership");
  await assertDraftTakeoverReady(project, matching, local.id, peers);
  // Owned here without its worktree, the conversation would run in the project's own folder.
  const missingWorktree = await conversationWorktreeMissingHere(project.id, matching.harnessId, matching.id);
  if (missingWorktree) throw new ConversationTransferError(`Wait for the worktree "${missingWorktree.name}" to synchronize to this node before taking ownership: the conversation works in it`);
  const engine: ConversationEngine = matching.harnessId;
  const sessionId = matching.id;
  if (!payload.force && conversationIsActive(project.id, engine, sessionId, matching.path)) throw new ConversationTransferError("Wait for the current turn to finish before taking ownership");
  const key = `${engine}:${sessionId}`;
  const kind = JSON.stringify([Boolean(payload.force), payload.historyOwnerNodeId ?? null, requireOnline, payload.offlineOwnerNodeId ?? null]);
  const running = transferringSessions.get(key);
  if (running) {
    // The same takeover asked for again (a second click, another window, the page switching by itself) is one transfer.
    if (running.kind !== kind) throw new ConversationTransferError("A different transfer is already in progress for this conversation");
    if (running.controller.signal.aborted) throw new ConversationTransferError("The previous transfer of this conversation is still being cancelled; try again in a moment");
    return shareTakeover(running, caller);
  }
  const controller = new AbortController();
  const signal = controller.signal;
  const takeover: Takeover = { kind, controller, callers: 0, promise: undefined as unknown as Promise<TakeoverResult> };
  transferringSessions.set(key, takeover);
  takeover.promise = (async (): Promise<TakeoverResult> => {
  try {
  signal.throwIfAborted();
  if (payload.force) return await forceLocalSessionOwnership(project, matching, local.id, peers, (payload.sessionName || matching.title || "Conversation").slice(0, 120), signal);
  const { unavailable, refused } = await synchronizeQueueBeforeTakeover(project.id, engine, sessionId, local.id, peers, requireOnline, payload.offlineOwnerNodeId);
  const expected = await getConversationOwnership(engine, sessionId);
  const ownerRefusal = expected && refused.get(expected.ownerNodeId);
  if (ownerRefusal) throw new ConversationTransferError(ownerRefusal);
  if (payload.offlineOwnerNodeId && (expected?.ownerNodeId !== payload.offlineOwnerNodeId || !unavailable.has(payload.offlineOwnerNodeId))) {
    throw new ConversationTransferError("The owner changed or is reachable again. Reopen the conversation before taking ownership");
  }
  let saved: string | undefined;
  let ownership: ConversationOwnership;
  let committing = false;
  const transferred = expected && expected.ownerNodeId !== local.id;
  const offline = Boolean(transferred && unavailable.has(expected.ownerNodeId));
  const recoveryRecord = transferred ? await getConversationRecord(project.id, engine, sessionId) : undefined;
  const recoveryConversation = recoveryRecord?.conversationId ?? sessionId;
  try {
    signal?.throwIfAborted();
    // An explicit history choice is bound to the owner the person selected.
    if (payload.historyOwnerNodeId && (expected?.ownerNodeId !== payload.historyOwnerNodeId || unavailable.has(payload.historyOwnerNodeId))) throw new ConversationTransferError("The selected history owner changed or is unavailable; check again");
    if (!matching.draft && !(expected && unavailable.has(expected.ownerNodeId))) {
      try { await assertSharedTranscriptReady(project.id, matching.path, undefined, signal); }
      catch (error) {
        if (!payload.historyOwnerNodeId || !(error instanceof Error) || !/Divergent transcript requires review/.test(error.message)) throw error;
        signal?.throwIfAborted();
        const live = findHarnessSession(project.id, engine, sessionId);
        if (live && harnessSessionBusy(live)) throw new ConversationTransferError("This conversation is running on this machine; stop it first");
        ({ saved } = await acceptOwnerTranscript(payload.historyOwnerNodeId, project.id, engine, sessionId, signal));
        if (live) disposeHarnessSession(live);
        await assertSharedTranscriptReady(project.id, matching.path, undefined, signal);
      }
    }
    signal?.throwIfAborted();
    committing = true;
    if (expected?.status === "transferring" && expected.ownerNodeId !== local.id && !unavailable.has(expected.ownerNodeId)) {
      const result = await settleQueueTransfer(project.id, expected, peers, "complete");
      if (!result.accepted || result.current?.ownerNodeId !== local.id) throw new ConversationTransferError("Conversation transfer was cancelled or ownership changed; check again");
      ownership = result.current;
    } else {
      ownership = expected?.ownerNodeId === local.id && expected.status === "owned" ? expected
        : { engine, sessionId, ownerNodeId: local.id, epoch: (expected?.epoch ?? 0) + 1, status: "owned", transferToNodeId: null };
      const queue = `${project.id}:${recoveryConversation}`;
      const uncertainQueue = offline && listQueuedPrompts(queue).length > 0;
      if (uncertainQueue) setPromptQueuePaused(queue, true,"Uncertain prompt start");
      const result = await compareAndSetConversationOwnership(expected, ownership, local.id);
      if (!result.accepted) throw new ConversationTransferError("Conversation ownership changed during transfer; check again");
      if (uncertainQueue) recordTurnFailure(engine, sessionId, "The previous owner could not confirm its queue. Check what ran before resuming these prompts.");
    }
  } catch (error) {
    if (committing) throw new ConversationTransferError(`Transfer completion could not be confirmed. Reopen the conversation to check its owner. ${error instanceof Error ? error.message : error}`);
    if (expected && expected.ownerNodeId !== local.id && (expected.status === "transferring" && expected.transferToNodeId === local.id || unavailable.has(expected.ownerNodeId))) {
      // The owner may have fenced the queue even if its reply was lost.
      const fence = { ...expected, status: "transferring" as const, transferToNodeId: local.id };
      try { await settleQueueTransfer(project.id, fence, peers, "cancel"); }
      catch (failure) { throw new Error(`${error instanceof Error ? error.message : error}. Transfer cancellation failed: ${failure instanceof Error ? failure.message : failure}`); }
    }
    throw error;
  }
  const reachable = peers.filter((peer) => !unavailable.has(peer.id) && !refused.has(peer.id));
  const settled = await Promise.allSettled(reachable.map((peer) => applyOwnershipToPeer(peer, ownership, local.id)));
  const pendingPeerIds = [...unavailable, ...refused.keys()];
  for (const [index, result] of settled.entries()) {
    if (result.status === "rejected") {
      const error = result.reason;
      if (peerIsUnreachable(error) || error instanceof OwnershipAcknowledgementError && error.status === 403 && error.message === RUNTIME_SHARING_REFUSAL) {
        pendingPeerIds.push(reachable[index].id);
        continue;
      }
      throw new Error(`Ownership transferred, but peer acknowledgement failed: ${error instanceof Error ? error.message : error}`);
    }
    if (!result.value.accepted || !sameConversationOwnership(result.value.current ?? undefined, ownership)) {
      throw new Error("Ownership transferred, but a peer reports a different owner; reopen the conversation to check");
    }
  }
  if (transferred && !offline) void wakePersistedConversationQueue(project.id, recoveryConversation).catch(error => console.warn("Transferred conversation queue recovery failed", error));
  return { sessionPath: matching.path, ownership, pendingPeerIds, ...(saved ? { saved } : {}) };
  } finally { transferringSessions.delete(key); }
  })();
  return shareTakeover(takeover, caller);
}

app.put("/api/projects/:projectId/sessions/reviewed", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) {
      sendError(response, 404, "Project not found");
      return;
    }
    const submitted = sessionReviewedSchema.parse(request.body);
    const authSession = response.locals.authSession as AuthSession;
    const sessions = await listReviewScopeSessions(project, authSession.userId, authSession.accountId);
    const session = sessions.find((candidate) => candidate.path === submitted.sessionPath);
    if (!session) { sendError(response, 404, "Conversation not found"); return; }
    if (!session.updatedAt || submitted.updatedAt > session.updatedAt) { sendError(response, 409, "Conversation review watermark is newer than current activity"); return; }
    const local = await getClusterNode();
    markConversationReviewed(authSession.userId, authSession.accountId, project.id, { path: session.path, engine: session.harnessId, sessionId: session.id, updatedAt: submitted.updatedAt }, local.id);
    // Review marks are the person's own: only their pages refresh, and Bob's items about what they looked at are cleared.
    broadcastToAllClients({ type: "sessionsChanged" }, authSession.accountId);
    askBobRecheck(authSession.accountId);
    flushReplicationOutbox().catch((error) => console.warn("Review watermark flush failed", error));
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

app.put("/api/projects/:projectId/sessions/reviewed-all", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) {
      sendError(response, 404, "Project not found");
      return;
    }
    const { sessions: submitted } = sessionsReviewedSchema.parse(request.body);
    const authSession = response.locals.authSession as AuthSession;
    const sessions = await listReviewScopeSessions(project, authSession.userId, authSession.accountId);
    const currentByPath = new Map(sessions.map((session) => [session.path, session]));
    const invalid = submitted.find((watermark) => {
      const current = currentByPath.get(watermark.sessionPath);
      return !current || !current.updatedAt || watermark.updatedAt > current.updatedAt;
    });
    if (invalid) { sendError(response, 409, `Conversation review watermark is stale or missing: ${invalid.sessionPath}`); return; }
    const local = await getClusterNode();
    markConversationsReviewed(authSession.userId, authSession.accountId, project.id, submitted.flatMap((watermark) => {
      const current = currentByPath.get(watermark.sessionPath)!;
      return [{ path: watermark.sessionPath, engine: current.harnessId, sessionId: current.id, updatedAt: watermark.updatedAt }];
    }), local.id);
    // Review marks are the person's own: only their pages refresh, and Bob's items about what they looked at are cleared.
    broadcastToAllClients({ type: "sessionsChanged" }, authSession.accountId);
    askBobRecheck(authSession.accountId);
    flushReplicationOutbox().catch((error) => console.warn("Review watermark flush failed", error));
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

/**
 * The review inbox spans every project, so it scans them all. Sessions without an `updatedAt`
 * carry no watermark and could never be marked reviewed, so they are left out.
 */
app.get("/api/reviews/pending", async (_request, response, next) => {
  try {
    const authSession = response.locals.authSession as AuthSession;
    const [projects] = await Promise.all([projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }), noteUnannouncedRunChanges()]);
    const groups = await Promise.all(projects.map(async (project) => {
      const sessions = await sharedProjectSessions(project, authSession.userId, authSession.accountId);
      return {
        projectId: project.id,
        projectName: project.name,
        sessions: sessions
          .filter((session) => session.reviewState === "needs_review" && !session.running && session.updatedAt)
          .map((session) => ({
            id: session.id,
            path: session.path,
            title: session.title,
            agentId: session.agentId,
            agentLabel: session.agentLabel,
            updatedAt: session.updatedAt,
            cronTaskId: session.cronTaskId,
            webhookHistory: session.webhookHistory,
            doneAt: session.doneAt,
          })),
      };
    }));
    response.json({ projects: groups.filter((group) => group.sessions.length > 0) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/running", async (_request, response, next) => {
  try {
    const authSession = response.locals.authSession as AuthSession;
    const [projects] = await Promise.all([projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }), noteUnannouncedRunChanges()]);
    const groups = await Promise.all(projects.map(async (project) => {
      const sessions = await sharedProjectSessions(project, authSession.userId, authSession.accountId);
      return {
        projectId: project.id,
        projectName: project.name,
        sessions: sessions.filter((session) => session.running).map((session) => ({
          id: session.id,
          path: session.path,
          color: session.color,
          harnessId: session.harnessId,
          title: session.title,
          agentId: session.agentId,
          agentLabel: session.agentLabel,
          agentModel: session.agentModel,
          updatedAt: session.updatedAt,
          executionNodeId: session.executionNodeId,
          turnRunning: session.turnRunning,
          backgroundRunning: session.backgroundRunning,
          cronTaskId: session.cronTaskId,
          webhookHistory: session.webhookHistory,
          doneAt: session.doneAt,
          running: true,
        })),
      };
    }));
    response.json({ projects: groups.filter((group) => group.sessions.length > 0) });
  } catch (error) {
    next(error);
  }
});

app.post(["/api/cluster/sessions/take-ownership", "/api/cluster/v2/runtime/sessions/take-ownership"], async (request, response, next) => {
  const signal = takeoverSignal(response);
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    if (!await peerMayRunHere(response.locals.machineNodeId, "conversations")) { sendError(response, 403, "This node does not accept runs from other nodes"); return; }
    const payload = routedSessionTakeOwnershipSchema.parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    response.json(await takeLocalSessionOwnership(project, payload, false, signal));
  } catch (error) {
    if (callerLeftTakeover(request, signal, error)) return;
    if (error instanceof ConversationTransferError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.post("/api/projects/:projectId/sessions/take-ownership", async (request, response, next) => {
  const signal = takeoverSignal(response);
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionTakeOwnershipSchema.parse(request.body);
    const local = await getClusterNode();
    if (payload.peerId === local.id) { response.json(await takeLocalSessionOwnership(project, { ...payload, projectId: project.id }, false, signal)); return; }
    const peer = await getRuntimePeer(payload.peerId);
    if (!peer) { sendError(response, 404, "Peer not found"); return; }
    let routed: globalThis.Response;
    try {
      routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/take-ownership`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      });
    } catch (error) {
      // An away machine is an answer, not a fault. A timed-out request may still have moved the conversation.
      if (isPeerUnreachable(error)) { sendError(response, 503, `${peer.name} did not answer. Reopen the conversation to check which machine owns it before trying again.`); return; }
      throw error;
    }
    response.status(routed.status).json(await routed.json());
  } catch (error) {
    if (callerLeftTakeover(request, signal, error)) return;
    if (error instanceof ConversationTransferError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.post("/api/projects/:projectId/sessions/recover", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionRecoverySchema.parse(request.body);
    if (await conversationOfAnotherProject(project, payload.engine, payload.sessionId)) { sendError(response, 404, "Conversation not found"); return; }
    const local = await getClusterNode();
    const mapped = resolveLocalSessionPath(payload.sessionPath);
    if (payload.engine !== mapped.engine) throw new Error("Recovery engine does not match the transcript");
    const adapter = getHarness(mapped.engine);
    if (!adapter.sessions.recover) throw new Error(`${adapter.label} does not support transcript conflict recovery`);
    if (conversationSessionIsOpen(project.id, payload.engine, payload.sessionId, mapped.path)) throw new Error("Close the local conversation before recovery");
    await requireLocalConversationOwner(payload.engine, payload.sessionId);
    const privacy = conversationPrivacy(payload.sessionId);
    const db = await clusterV2Database();
    const peers = (await listRuntimePeers(project.id)).filter(peer => !privacy || privateConversationMayTravel(db, local.id, peer.id, privacy));
    const fenced = await beginConversationRecovery(payload.engine, payload.sessionId, local.id);
    await replicateExactOwnership(peers, fenced, local.id);
    if (conversationSessionIsOpen(project.id, payload.engine, payload.sessionId, mapped.path)) throw new Error("Conversation opened during recovery fencing");
    await adapter.sessions.recover(mapped.path, project.path);
    const owned = await finishConversationRecovery(payload.engine, payload.sessionId, local.id);
    await replicateExactOwnership(peers, owned, local.id);
    response.json({ ownership: owned, sessionPath: mapped.path });
  } catch (error) { next(error); }
});

export class ConversationDeleteError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** The page shows this refusal as a warning (public/app/api.js), so the text must stay the same there. */
export const CONFLICTED_DELETE_REFUSAL = "Two machines claim this conversation: open it and choose Take ownership, then delete it";

export async function deleteLocalConversation(project: ProjectRecord, engine: ConversationEngine, sessionId: string): Promise<void> {
  await assertProjectEditable(project);
  // The Inbox lists every conversation (no cap on roots), so the lookup must not stop at the newest ones either.
  const sessions = await listHarnessSessions({ ...project, additionalPaths: await projectAdditionalPaths(project.id) }, [], [], Infinity);
  const session = sessions.find((candidate) => candidate.id === sessionId && candidate.harnessId === engine);
  if (!session) throw new ConversationDeleteError(404, "Session not found");
  // What the list showed for this conversation must be a transcript of its own. A link, or anything else
  // that is not a regular file, is refused as it always was: a person's delete must never be the way to
  // make an entry that points elsewhere vanish. A transcript that is already gone is fine: the record goes.
  if (!session.draft && !session.path.startsWith("draft:")) {
    const listed = getHarness(engine).paths.transcriptFile?.(session.path);
    const found = listed ? await lstat(listed).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined; throw error; }) : undefined;
    if (found && (!found.isFile() || found.isSymbolicLink())) throw new ConversationDeleteError(400, "Session path is not a regular file");
  }
  // Harness-switched segments are one conversation; removing it removes every segment.
  await deleteOwnedConversation(project, engine, sessionId, (session.segments ?? []).map((segment) => ({ engine: segment.engine, sessionId: segment.sessionId })));
}

/**
 * Deletes a conversation this machine owns, with everything it holds about it: records, rows,
 * transcripts wherever they lie, the Claude session folder, transfer leftovers and background task
 * logs (conversation-delete.ts has the order). The caller has decided that it may go; this refuses
 * only what must never be interrupted: a conversation another machine owns, or one with a turn running.
 * `files` is a reading of the harness folders the caller already has.
 */
export async function deleteOwnedConversation(project: ProjectRecord, engine: ConversationEngine, sessionId: string, segments: ConversationSegment[] = [], files?: FilesByHarness): Promise<void> {
  // A fenced conversation is refused like a running one, as an answer the person can act on: a conflict
  // two machines both claim is settled from the conversation's Take ownership banner, not by a delete.
  await requireLocalConversationOwner(engine, sessionId).catch((error: unknown) => {
    if (!(error instanceof ConversationOwnershipError)) throw error;
    throw new ConversationDeleteError(409, error.ownership.status === "conflict" ? CONFLICTED_DELETE_REFUSAL : error.message);
  });
  const targets = [...new Map([{ engine, sessionId }, ...segments].map((target) => [`${target.engine}:${target.sessionId}`, target])).values()];
  const open = targets.flatMap((target) => { const shared = findHarnessSession(project.id, target.engine, target.sessionId); return shared ? [shared] : []; });
  if (open.some(harnessSessionBusy)) throw new ConversationDeleteError(409, "Wait for the current turn to finish before deleting");
  for (const shared of open) {
    for (const client of shared.clients) { send(client, { type: "sessionFileChanged" }); client.close(1008, "Conversation deleted"); }
    disposeHarnessSession(shared);
  }
  const deleted = await deleteConversationCompletely(project.id, engine, sessionId, targets, files);
  // A deleted conversation's browser profile assignments go with it. Harness-switched
  // segments are one conversation, so every segment id and the logical conversation id
  // drop their grants; the profile entities themselves stay durable.
  for (const conversationId of new Set([deleted.conversationId, ...deleted.segments.map((segment) => segment.sessionId)])) dropBrowserConversationGrants(project.id, conversationId);
  clearHarnessSessionCache(project.id);
  broadcastToProject(project.id, { type: "sessionsChanged" });
  broadcastToProject(project.id, { type: "conversationsRemoved" });
}

/** Deletes a conversation where it lives: on this machine, or through the machine that owns it. Bob's delete runs it too. */
export async function deleteConversationAsActor(project: ProjectRecord, payload: z.infer<typeof sessionDeleteSchema>): Promise<void> {
  const local = await getClusterNode();
  const ownership = await getConversationOwnership(payload.engine, payload.sessionId);
  if (ownership && ownership.ownerNodeId !== local.id) {
    const peer = await getRuntimePeer(ownership.ownerNodeId);
    if (!peer) throw new ConversationDeleteError(409, "Conversation owner is unavailable");
    let routed: globalThis.Response;
    try {
      // A busy owner (just restarted, or under load) answers only after it has listed every conversation
      // and removed the files, often well past 30 s; giving up earlier told the person a finished delete failed.
      routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/delete`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(120_000),
      });
    } catch {
      // The owner commits the delete before it removes the files, so its tombstone can reach this machine
      // while the owner is still working: the delete stands, and the person must not be told it failed.
      if ((await deletedConversationKeys(project.id)).has(`${payload.engine}:${payload.sessionId}`)) return;
      throw new ConversationDeleteError(409, "Conversation owner is unavailable; delete was not confirmed");
    }
    if (routed.status === 204) return;
    const body = await routed.json().catch(() => null) as { error?: unknown } | null;
    throw new ConversationDeleteError(routed.status, typeof body?.error === "string" ? body.error : "Conversation owner delete failed");
  }
  await deleteLocalConversation(project, payload.engine, payload.sessionId);
}

app.delete("/api/projects/:projectId/sessions", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionDeleteSchema.parse({ projectId: project.id, engine: request.query.engine, sessionId: request.query.sessionId, taskId: request.query.taskId });
    await deleteConversationAsActor(project, payload);
    response.status(204).send();
  } catch (error) {
    if (error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

const sessionTransferSchema = sessionForkSchema.extend({ destinationProjectId: z.string().min(1), mode: z.enum(["copy", "move"]) });

/** Copy writes a fresh-identity snapshot into the destination project. Move then deletes the
 * source; if that fails (busy turn, done ticket) the copy is rolled back so nothing is duplicated.
 * Session ids change because peers refuse an id that moves between projects. */
export async function transferLocalConversation(source: ProjectRecord, destination: ProjectRecord, engine: ConversationEngine, sessionId: string, mode: "copy" | "move", viewer?: { userId: string; username: string }): Promise<SessionSummary> {
  if (source.id === destination.id) throw new ConversationForkError(400, "Choose a different project");
  if (mode === "move") {
    const shared = findHarnessSession(source.id, engine, sessionId);
    if (shared && harnessSessionBusy(shared)) throw new ConversationDeleteError(409, "Wait for the current turn to finish before moving");
  }
  const copy = await forkLocalConversation(source, engine, sessionId, "", viewer, destination);
  if (mode === "copy") return copy;
  try {
    await deleteLocalConversation(source, engine, sessionId);
  } catch (error) {
    await deleteLocalConversation(destination, copy.harnessId, copy.id).catch((cleanupError) => console.warn("Could not roll back moved conversation copy", cleanupError));
    throw error;
  }
  broadcastToProject(source.id, { type: "sessionsChanged" });
  return copy;
}

app.post("/api/projects/:projectId/sessions/transfer", async (request, response, next) => {
  try {
    const project = await getProject(request.params.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const payload = sessionTransferSchema.parse(request.body);
    const destination = await getProject(payload.destinationProjectId);
    if (!destination) { sendError(response, 404, "Destination project not found"); return; }
    const local = await getClusterNode();
    const ownership = await getConversationOwnership(payload.engine, payload.sessionId);
    if (ownership && ownership.ownerNodeId !== local.id) {
      const peer = await getRuntimePeer(ownership.ownerNodeId);
      if (!peer) throw new ConversationForkError(409, "Conversation owner is unavailable");
      let routed: globalThis.Response;
      try {
        routed = await runtimeFetch(`${peer.url}/api/cluster/sessions/transfer`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, projectId: project.id }), signal: AbortSignal.timeout(30_000),
        });
      } catch { throw new ConversationForkError(409, "Conversation owner is unavailable; transfer was not confirmed"); }
      response.status(routed.status).json(await routed.json());
      if (routed.ok) { broadcastToProject(project.id, { type: "sessionsChanged" }); broadcastToProject(destination.id, { type: "sessionsChanged" }); }
      return;
    }
    const authSession = response.locals.authSession as AuthSession;
    const session = await transferLocalConversation(project, destination, payload.engine, payload.sessionId, payload.mode, { userId: authSession.userId, username: authSession.accountId });
    broadcastToProject(destination.id, { type: "sessionsChanged" });
    response.status(201).json({ session, projectId: destination.id });
  } catch (error) {
    if (error instanceof ConversationForkError || error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.post(["/api/cluster/sessions/transfer", "/api/cluster/v2/runtime/sessions/transfer"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = sessionTransferSchema.extend({ projectId: z.string().min(1) }).parse(request.body);
    const project = await getProject(payload.projectId);
    const destination = await getProject(payload.destinationProjectId);
    if (!project || !destination) { sendError(response, 404, "Project not found"); return; }
    const session = await transferLocalConversation(project, destination, payload.engine, payload.sessionId, payload.mode);
    broadcastToProject(destination.id, { type: "sessionsChanged" });
    response.status(201).json({ session, projectId: destination.id });
  } catch (error) {
    if (error instanceof ConversationForkError || error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});

app.delete(["/api/cluster/sessions/delete", "/api/cluster/v2/runtime/sessions/delete"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const payload = sessionDeleteSchema.parse(request.body);
    const project = await getProject(payload.projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    await deleteLocalConversation(project, payload.engine, payload.sessionId);
    response.status(204).send();
  } catch (error) {
    if (error instanceof ConversationDeleteError) { sendError(response, error.status, error.message); return; }
    next(error);
  }
});
