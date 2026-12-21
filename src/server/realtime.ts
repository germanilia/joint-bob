import { randomUUID } from "node:crypto";
import { drainTeamOutbox } from "../assistant-teams/delivery.js";
import { conversationPrivacy, privateConversationVisible } from "../conversation-privacy.js";
import { visibleTaskMessages } from "../background-task-messages.js";
import WebSocket from "ws";
import { accountIdForUser, emailForUser } from "../auth.js";
import { getClusterNode } from "../cluster.js";
import { getUserPreferences } from "../preferences.js";
import { claimConversationNotification, conversationNotifications, finishConversationNotification, notificationConversationId } from "../conversation-notifications.js";
import { listPushSubscriberUserIds, notifyConversationReview, reviewNotificationBody } from "../push.js";
import { type ReplicationBatch, replicationInvalidations } from "../replication.js";
import { getHarness, refreshHarnessSessions } from "../harnesses.js";
import { getProject, listProjects, projectVisible } from "../store.js";
import { activeTurnRecovery, listPendingUpdateRecoveries, saveUpdateRecoveries, type UpdateRecoveryRecord } from "../update-recovery.js";
import { UpdateRefusalError } from "../updater.js";
import { automationBlocksUpdate, automationGate } from "./automation-gate.js";
import { harnessChatConnections, drainHarnessPromptQueue } from "./harness-chat.js";
import { disposeHarnessSession, harnessSessionBusy, harnessSessions, refreshHarnessTranscripts, sendHarnessStatus, type SharedHarnessSession } from "./harness-sessions.js";
import { listProjectSessionsWithReviewState } from "./sessions-helpers.js";
import { conversationIdProjects, conversationProjects, conversationsChanged, listingsChanged, sessionListingChanged } from "../session-listing-revisions.js";
import { flushReplicationOutbox } from "./maintenance.js";
import { flags, server, socketAccounts, watchClients, webSocketServer } from "./state.js";

let updateRestartTimer: NodeJS.Timeout | undefined;
server.on("close", () => {
  clearTimeout(updateRestartTimer);
  clearTimeout(usageAnnouncement);
  for (const shared of [...harnessSessions.values()]) if (!harnessSessionBusy(shared)) disposeHarnessSession(shared);
});

export function chatErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Command failed";
  return /already processing/i.test(message) ? "Agent is still working on your previous message. Wait for it to finish or press Stop, then send again." : message;
}
export function send(socket: WebSocket, payload: unknown): void { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload)); }
export function broadcast(session: SharedHarnessSession, payload: unknown): void { for (const client of session.clients) send(client, payload); }
export function parseSessionPath(value: string | null): string | undefined { return !value || value === "new" || value.endsWith(":new") ? undefined : value; }
export function sessionKey(cwd: string, sessionPath: string | undefined): string { return `${cwd}\n${sessionPath ?? "new"}`; }

/** Instructions changed: every open session reloads before its next message. Claude and Kiro start
    a fresh process each turn and read them anyway; Pi holds them between turns. */
export function markHarnessSessionsStale(): void {
  for (const shared of harnessSessions.values()) shared.skillsStale = true;
}

/** The instructions agents read changed on this node: sessions reload them and open pages redraw them. */
export function instructionsChanged(): void {
  markHarnessSessionsStale();
  announceToAllClients({ type: "instructionsChanged" });
}

export async function reloadSharedSkills(): Promise<{ reloaded: number; skipped: number; failed: Array<{ sessionId: string; error: string }> }> {
  // A relay that enforces skills publishes their digests; any change to this node's skills makes them stale.
  void import("../relay/enabled-snapshot.js").then(({ republishRelayResources }) => republishRelayResources())
    .catch((error) => console.warn("Publishing relay resources failed", error));
  let reloaded = 0;
  let skipped = 0;
  const failed: Array<{ sessionId: string; error: string }> = [];
  for (const shared of harnessSessions.values()) {
    if (harnessSessionBusy(shared)) { shared.skillsStale = true; skipped += 1; continue; }
    try {
      shared.skillsStale = false;
      await shared.session.reload();
      sendHarnessStatus(shared);
      broadcast(shared, { type: "tools", supported: true, tools: shared.session.tools() });
      reloaded += 1;
    } catch (error) {
      shared.skillsStale = true;
      failed.push({ sessionId: shared.session.id, error: error instanceof Error ? error.message : String(error) });
    } finally {
      const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared);
      if (connection) await drainHarnessPromptQueue(connection);
    }
  }
  return { reloaded, skipped, failed };
}

export function broadcastToProject(projectId: string, payload: unknown): void {
  // Whatever pages are told about a project may have changed its conversation list.
  sessionListingChanged(projectId);
  const sockets = new Set<WebSocket>(watchClients.get(projectId) ?? []);
  for (const session of harnessSessions.values()) if (session.projectId === projectId) for (const client of session.clients) sockets.add(client);
  // A page rescans every project for a conversation notice that names none.
  const scoped = (payload as { type?: unknown }).type === "sessionsChanged" ? { ...(payload as object), projectId } : payload;
  const conversationId = (payload as { conversationId?: string }).conversationId;
  const privacy = conversationId && conversationPrivacy(conversationId);
  for (const socket of sockets) {
    const account = socketAccounts.get(socket);
    if (!privacy || account && privateConversationVisible(privacy.sessionId, account)) send(socket, scoped);
  }
}
/* Notices about Bob, the board and a person's profile. They still mark every list, since some
   board actions change what a list shows without marking it themselves. They say nothing about
   this machine's transcripts, though, so peers are not asked to pull them again. */
const NOTICE_ONLY = new Set(["controlCenterChanged", "profileChanged", "pinsChanged", "recentsChanged"]);
/** `accountId` limits an event to one person's sockets: their pins, recents and shortcuts
    are nobody else's business, not even that they changed. */
export function broadcastToAllClients(payload: unknown, accountId?: string): void {
  const type = (payload as { type?: unknown } | null)?.type;
  sessionListingChanged(undefined, typeof type === "string" && NOTICE_ONLY.has(type) ? "notice" : "local");
  announceToAllClients(payload, accountId);
}
/** Push transient updates without invalidating the conversation listings. */
export function announceToAllClients(payload: unknown, accountId?: string): void {
  for (const socket of clientSockets()) if (!accountId || socketAccounts.get(socket)?.accountId === accountId) send(socket, payload);
}

export function announceToNodeAdmins(payload: unknown): void {
  for (const socket of clientSockets()) {
    const account = socketAccounts.get(socket);
    if (account?.role === "admin" && !account.isRemoteLogin && account.userId) send(socket, payload);
  }
}

function clientSockets(): Set<WebSocket> {
  const sockets = new Set<WebSocket>();
  for (const clients of watchClients.values()) for (const client of clients) sockets.add(client);
  for (const session of harnessSessions.values()) for (const client of session.clients) sockets.add(client);
  return sockets;
}
/**
 * The open pages of the people who can see a project, as it is now: who to tell that the
 * project list changed. Asked before a delete, it still names them afterwards. Nobody else
 * learns that anything happened.
 */
export async function projectAudience(projectId: string): Promise<(payload: unknown) => void> {
  const sockets = new Set<WebSocket>();
  for (const clients of watchClients.values()) for (const client of clients) sockets.add(client);
  for (const session of harnessSessions.values()) for (const client of session.clients) sockets.add(client);
  const sees = new Map<string, boolean>();
  const audience: WebSocket[] = [];
  for (const socket of sockets) {
    const account = socketAccounts.get(socket);
    if (!account) { audience.push(socket); continue; } // A peer's socket: the node's own business.
    if (!sees.has(account.accountId)) sees.set(account.accountId, await projectVisible(projectId, account));
    if (sees.get(account.accountId)) audience.push(socket);
  }
  return (payload) => { for (const socket of audience) send(socket, payload); };
}
export function broadcastSessionsChangedToAllProjects(): void { broadcastToAllClients({ type: "sessionsChanged" }); }
/**
 * Tells every page that conversations of these projects changed (of any project when undefined). Each page learns only
 * which of the projects it shows are among them, never the others, and a page whose own project is not among them does
 * not read its conversation list again. On 2026-12-10 these notices came about 40 times a minute from conversations
 * running on other machines, named no project, and every open page read its own project's list again for each.
 */
function announceSessionsChanged(projectIds: Iterable<string> | undefined): void {
  if (!projectIds) { announceToAllClients({ type: "sessionsChanged" }); return; }
  const changed = new Set(projectIds);
  const shown = new Map<WebSocket, Set<string>>();
  const show = (socket: WebSocket, projectId: string): void => {
    const projects = shown.get(socket) ?? new Set<string>();
    projects.add(projectId);
    shown.set(socket, projects);
  };
  for (const [projectId, clients] of watchClients) for (const client of clients) show(client, projectId);
  for (const session of harnessSessions.values()) for (const client of session.clients) show(client, session.projectId);
  for (const [socket, projects] of shown) send(socket, { type: "sessionsChanged", projectIds: [...projects].filter((id) => changed.has(id)) });
}
/** Tells every page that conversations changed, as above, but marks only the lists of the
    projects those conversations belong to (session-listing-revisions.ts). */
export function announceConversationsChanged(conversations: Iterable<{ engine: string; sessionId: string }>): void {
  const list = [...conversations];
  conversationsChanged(list);
  announceSessionsChanged(conversationProjects(list));
}
/** Review notifications for the projects these conversations belong to; for every project when one cannot be placed. */
export async function scheduleReviewNotificationsFor(conversations: Iterable<{ engine: string; sessionId: string }>): Promise<void> {
  const placed = conversationProjects(conversations);
  for (const projectId of placed ?? (await listProjects()).map((project) => project.id)) scheduleReviewNotifications(projectId);
}
export function wakeQueuedConversations(): void {
  for (const connection of harnessChatConnections) void drainHarnessPromptQueue(connection)
    .catch((error) => send(connection.socket, { type: "error", error: chatErrorMessage(error) }));
}
/* A twin replicates a usage record for every model call of every conversation it runs, and
   each batch used to mark every project's conversation list as changed. Only the kinds of
   event that change a conversation list (or which conversations a person's list includes)
   mark the lists kept in session-listing-revisions.ts, and most of them name their project;
   one that names none marks them all. Pages are told as before. */
const LISTING_EVENTS = new Set(["name.override", "conversation.ownership", "conversation.record", "conversation.author", "conversation.queue", "conversation.goal", "conversation.review", "conversation.notification", "user.pin", "user.recent"]);
/* Ownership and name events name a conversation, not its project. Each one used to mark every
   project: on 2026-12-08 a busy cluster member's conversations did that about 50 times a
   minute, and the homeserver rebuilt ~550 lists a minute with its event loop at 100%. They
   are placed through the conversation's records; only one that cannot be placed marks all. */
const NAMED_CONVERSATION_SCOPES = new Set(["sessions", "session_colors", "session_classifications", "session_done", "session_feedback"]);
function replicatedEventProjects(event: ReplicationBatch["events"][number]): Iterable<string> | undefined {
  const payload = (event.payload ?? {}) as { projectId?: unknown; engine?: unknown; sessionId?: unknown; scope?: unknown; key?: unknown };
  if (typeof payload.projectId === "string" && payload.projectId) return [payload.projectId];
  if (event.entityType === "conversation.ownership" && typeof payload.engine === "string" && typeof payload.sessionId === "string" && payload.sessionId) {
    return conversationProjects([{ engine: payload.engine, sessionId: payload.sessionId }]);
  }
  if (event.entityType === "name.override" && typeof payload.key === "string" && payload.key) {
    if (payload.scope === "projects") return [payload.key];
    if (typeof payload.scope === "string" && NAMED_CONVERSATION_SCOPES.has(payload.scope)) return conversationIdProjects([payload.key]);
  }
  return undefined;
}
export function broadcastReplicationInvalidations(events: ReplicationBatch["events"]): void {
  const changed = new Set<string>();
  let everywhere = false;
  for (const event of events) {
    if (!LISTING_EVENTS.has(event.entityType)) continue;
    const placed = replicatedEventProjects(event);
    if (!placed) everywhere = true;
    else for (const projectId of placed) changed.add(projectId);
  }
  listingsChanged(changed, everywhere, "replicated");
  // Another machine saved the global AGENTS.md: open sessions read it before their next message.
  if (events.some((event) => event.entityType === "instructions.global")) markHarnessSessionsStale();
  const usage = events.filter((event) => USAGE_EVENTS.has(event.entityType));
  const immediate = replicationInvalidations(events.filter((event) => !USAGE_EVENTS.has(event.entityType)));
  // A review check names no project; every other event that changes conversations was placed above, or set `everywhere`.
  const placedOnly = !everywhere && !events.some((event) => event.entityType === "control.reviewCheck");
  for (const type of immediate) {
    // Usage waiting for this notice is for every page's list, so a notice to some pages leaves it waiting.
    if (type === "sessionsChanged" && placedOnly) { announceSessionsChanged(changed); continue; }
    announceToAllClients({ type });
    deferredUsageInvalidations.delete(type);
  }
  deferUsageInvalidations(replicationInvalidations(usage).filter((type) => !immediate.includes(type)));
  if (events.some((event) => event.entityType === "conversation.record" && event.operation === "delete")) announceToAllClients({ type: "conversationsRemoved" });
}

/* A twin replicates a usage record for every model call, about twenty batches a minute while
   anything runs, and each one told every open page that its projects and conversations changed:
   every page then fetched its project list, its conversation list, its worktrees, the running
   list and the review inbox again, only to update cost badges. Usage alone is announced at most
   once per interval; whatever else a batch carries is still announced at once, and covers the
   usage waiting for the same notice. */
const USAGE_EVENTS = new Set(["model.usage", "usage.difficulty"]);
export const USAGE_ANNOUNCE_MS = 30_000;
const deferredUsageInvalidations = new Set<string>();
let usageAnnouncement: NodeJS.Timeout | undefined;
function deferUsageInvalidations(types: string[]): void {
  for (const type of types) deferredUsageInvalidations.add(type);
  if (!deferredUsageInvalidations.size || usageAnnouncement) return;
  usageAnnouncement = setTimeout(() => {
    usageAnnouncement = undefined;
    const pending = [...deferredUsageInvalidations];
    deferredUsageInvalidations.clear();
    for (const type of pending) announceToAllClients({ type });
  }, USAGE_ANNOUNCE_MS);
  usageAnnouncement.unref?.();
}

const REVIEW_NOTIFICATION_QUIET_MS = 10_000;
const reviewNotificationTimers = new Map<string, NodeJS.Timeout>();
export async function notifyPendingReviews(projectId: string): Promise<void> {
  const userIds = await listPushSubscriberUserIds(projectId);
  if (!userIds.length) return;
  const project = await getProject(projectId);
  if (!project) return;
  const local = await getClusterNode();
  for (const userId of userIds) {
    const username = accountIdForUser(userId);
    if (!username) continue;
    const email = emailForUser(userId);
    const sessions = await listProjectSessionsWithReviewState(project, userId, username);
    const preferences = conversationNotifications(username, projectId);
    // "Only conversations I'm in" (Settings → Notifications, on unless turned off): a conversation others wrote in and the person
    // did not stays quiet. One with no recorded author is nobody else's, so a notification turned on for it still comes.
    const onlyMine = getUserPreferences(userId).notifyOnlyMine;
    for (const session of sessions.filter((candidate) => candidate.reviewState === "needs_review" && !candidate.running && candidate.updatedAt)) {
      if (onlyMine && session.authorIds?.length && !session.authorIds.includes(username) && !(email && session.authorIds.includes(email))) continue;
      const conversationId = notificationConversationId(session);
      const preference = preferences.get(conversationId);
      if (!preference?.enabled) continue;
      if (session.executionNodeId ? session.executionNodeId !== local.id : preference.originNodeId !== local.id) continue;
      if (!claimConversationNotification(username, projectId, conversationId, session.updatedAt!)) continue;
      let delivered = false;
      try {
        const messages = await getHarness(session.harnessId).sessions.loadMessages(project, session.path).catch(() => []);
        const visible = visibleTaskMessages(messages);
        if (messages.length && visible.at(-1) !== messages.at(-1)) continue;
        delivered = await notifyConversationReview(userId, projectId, conversationId, session.title || project.name, reviewNotificationBody(visible));
      } finally {
        finishConversationNotification(username, projectId, conversationId, session.updatedAt!, delivered, local.id);
        if (delivered) flushReplicationOutbox().catch((error) => console.warn("Notification delivery flush failed", error));
      }
    }
  }
}
export function scheduleReviewNotifications(projectId: string): void {
  const pending = reviewNotificationTimers.get(projectId);
  if (pending) clearTimeout(pending);
  const timer = setTimeout(() => {
    reviewNotificationTimers.delete(projectId);
    notifyPendingReviews(projectId).catch((error) => console.warn("Review notification failed", error));
  }, REVIEW_NOTIFICATION_QUIET_MS);
  timer.unref();
  reviewNotificationTimers.set(projectId, timer);
}

export function handleSessionChange(projectId: string, changedFiles: string[]): void {
  refreshHarnessSessions(projectId, changedFiles)
    .then(() => broadcastToProject(projectId, { type: "sessionsChanged" }))
    .catch((error) => console.warn("Conversation catalog refresh failed", error));
  refreshHarnessTranscripts(projectId, changedFiles);
  scheduleReviewNotifications(projectId);
}

function updateRecoveryRecord(values: Omit<UpdateRecoveryRecord, "id" | "createdAt">): UpdateRecoveryRecord {
  // A turn that has not reached its agent yet (or never will) has no transcript to resume from after the restart.
  if (!values.sessionId || !values.sessionPath) throw new UpdateRefusalError("A running conversation has no transcript to resume from yet; wait before updating again");
  return { ...values, id: randomUUID(), createdAt: new Date().toISOString() };
}

async function activeUpdateRecoveries(): Promise<Array<UpdateRecoveryRecord | null>> {
  const active: Array<UpdateRecoveryRecord | null> = [];
  for (const shared of harnessSessions.values()) {
    if (!harnessSessionBusy(shared)) continue;
    const checkpointed = await activeTurnRecovery(shared.projectId, shared.engine, shared.session.id);
    if (!harnessSessionBusy(shared)) continue;
    if (checkpointed) { active.push(null); continue; }
    const settings = shared.session.settings();
    active.push(updateRecoveryRecord({
      kind: "chat", engine: shared.engine, projectId: shared.projectId, cwd: shared.cwd,
      sessionId: shared.session.id, sessionPath: shared.session.file ?? "", queuedPrompts: shared.session.queuedPrompts(), settings, model: settings.modelId || null, effort: settings.reasoning || null,
      accountId: shared.turnAccountId ?? null,
    }));
  }
  return active;
}

function broadcastUpdatePreparing(): void {
  for (const client of webSocketServer.clients) send(client, { type: "updatePreparing", message: "Joint Bob is restarting. Work will resume automatically." });
}
export function prepareForUpdate(): Promise<number> {
  if (!flags.updatePreparation) flags.updatePreparation = performUpdatePreparation();
  return flags.updatePreparation;
}
async function performUpdatePreparation(): Promise<number> {
  flags.updatePreparing = true;
  automationGate.setPaused(true);
  // Open pages get half a second to show that work will resume, counted from now.
  const shown = new Promise((resolve) => setTimeout(resolve, 500));
  let active: Awaited<ReturnType<typeof activeUpdateRecoveries>>;
  let announced = false;
  try {
    // Asked before anyone is told. A refusal used to tell every open page that the node was
    // restarting and then drop its connection, each time a deployment found the node busy.
    if ((await listPendingUpdateRecoveries()).length) throw new UpdateRefusalError("Interrupted work is still recovering; wait before updating again");
    if (automationBlocksUpdate()) throw new UpdateRefusalError("An automation is still working. Wait for it to finish before updating.");
    await activeUpdateRecoveries();
    announced = true;
    broadcastUpdatePreparing();
    await shown;
    active = await activeUpdateRecoveries();
    await saveUpdateRecoveries(active.filter(record => record !== null));
  } catch (error) {
    flags.updatePreparing = false;
    flags.updatePreparation = null;
    automationGate.setPaused(false);
    if (announced) for (const client of webSocketServer.clients) client.close(1012, "Update preparation failed; reconnecting");
    throw error;
  }
  // Recovery records are durable and preparation can no longer be refused before stopping work.
  flags.updateStopping = true;
  const busySessions = [...harnessSessions.values()].filter(harnessSessionBusy);
  // Start the recovery deadline before stopping sessions. A hung stop must not
  // leave the node permanently fenced; the service manager restarts it and the
  // node resumes from durable recovery records.
  updateRestartTimer = setTimeout(() => {
    console.error("Prepared update was not activated after 180 seconds; restarting to recover interrupted work");
    process.exit(1);
  }, 180_000);
  updateRestartTimer.unref();
  await Promise.all([drainTeamOutbox(), ...busySessions.map(({ session }) => session.stopForUpdate())]);
  return active.length;
}
