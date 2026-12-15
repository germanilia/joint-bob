import { activeWaitConversationIds } from "../conversation-waits.js";
import { allPendingGuardianReviews } from "../guardian/reviews.js";
import { queuedPromptCandidates, queuedPromptTimes } from "../prompt-queue.js";
import { listTurnFailures } from "../turn-failures.js";
import { worktreeConversations, type ProjectWorktree } from "../project-worktrees.js";
import { recordedConversationWorktrees } from "../conversation-records.js";
import { projectAdditionalPaths } from "./session-scope.js";
import { listByTheWaySessionIds } from "../by-the-way-leases.js";
import { backgroundTaskConversationId, readActiveBackgroundTaskIdentities } from "../background-tasks.js";
import { resolveDataDirectory } from "../data-directory.js";
import { agentWorkActive, applyConversationWork, listConversationWork, refreshConversationWork } from "../conversation-work.js";
import { getClusterNode } from "../cluster.js";
import { getRuntimePeer } from "./runtime-peers.js";
import { claimConversationOwnership, type ConversationEngine, type ConversationOwnership, ConversationOwnershipError, type ConversationOwnershipStatus, getConversationOwnership, healStaleLocalClaim } from "../conversation-ownership.js";
import { conversationReviewNotificationPaths, setConversationReviewNotifications, syncConversationReviewDetails } from "../conversation-reviews.js";
import { conversationNotifications, notificationConversationId, setConversationNotification } from "../conversation-notifications.js";
import { conversationLeaseState, conversationOfKey, leasedConversationKeys } from "../conversation-runtime.js";
import { getHarness, getHarnessRuntime, listHarnesses, listHarnessSessions, type HarnessProject } from "../harnesses.js";
import { getUserPreferences } from "../preferences.js";
import { migratePushConversationSubscriptions, ntfySubscribedSessionPaths } from "../push.js";
import { flushReplicationOutbox } from "./maintenance.js";
import { flushPushSubscriptionOutbox } from "./push-flush.js";
import { listUserRecentSessions } from "../recent-sessions.js";
import { getSettings } from "../settings.js";
import type { HarnessId, ProjectRecord, SessionSummary } from "../types.js";
import { listUserPins } from "../user-pins.js";
import { sessionWatcher } from "./chat.js";
import { findHarnessSession, harnessTurnBusy, harnessTurnWorking } from "./harness-sessions.js";
import { listProjectAutomations } from "./automation-peers.js";
import { measureOperation } from "./performance-diagnostics.js";
import { accountListingRevision, conversationsChanged, sessionListingChanged, sharedProjectListing, sharedProjectListingUse } from "../session-listing-revisions.js";
import { bobDatabase } from "../control-center/bob-store.js";
import { reviewChecksNeedingYou, type ReviewCheck } from "../control-center/review-check.js";

/**
 * Shared by the per-project conversation list and the cross-project review inbox, so both
 * see the same running detection and the same persisted review watermarks. Running is
 * local runtime state or a live lease replicated from the node executing the turn.
 */
async function migratePortableNotifications(userId: string, username: string, projectId: string, sessions: SessionSummary[]): Promise<Map<string, { enabled: boolean; originNodeId: string }>> {
  await migratePushConversationSubscriptions(userId, username, projectId, sessions);
  let notifications = conversationNotifications(username, projectId);
  const legacyPaths = conversationReviewNotificationPaths(userId, projectId);
  const matches = sessions.flatMap((session) => {
    const paths = [session.path, `draft:${session.harnessId}:${session.id}`, ...(session.segments ?? []).flatMap((segment) => [segment.path, `draft:${segment.engine}:${segment.sessionId}`])];
    return paths.filter((candidate) => legacyPaths.has(candidate)).map((legacyPath) => ({ session, legacyPath }));
  });
  if (matches.length) {
    const local = await getClusterNode();
    for (const { session, legacyPath } of matches) {
      const id = notificationConversationId(session);
      if (!notifications.has(id)) setConversationNotification(username, projectId, id, true, local.id);
      setConversationReviewNotifications(userId, projectId, legacyPath, false);
      notifications = conversationNotifications(username, projectId);
    }
  }
  flushPushSubscriptionOutbox().catch((error) => console.warn("Push subscription flush failed", error));
  flushReplicationOutbox().catch((error) => console.warn("Notification migration flush failed", error));
  return notifications;
}

/**
 * The scope every review surface resolves conversations through: pins and recents keep
 * conversations visible past the 50-row listing cap. The watermark routes must use it too —
 * a plain listing drops those conversations and returns 404, so a pending review could
 * never be cleared.
 */
async function reviewScope(project: ProjectRecord, userId: string, username: string, historyDays?: number): Promise<{ project: HarnessProject; includedSessionPaths: string[]; includedSessionIds: string[] }> {
  const pinnedSessionPaths = userId ? getUserPreferences(userId).pinnedSessionPaths : [];
  const pinnedSessionIds = (username ? listUserPins(username).conversations : [])
    .filter((pin) => pin.projectId === project.id)
    .map((pin) => `${pin.engine}:${pin.sessionId}`);
  const recents = username ? listUserRecentSessions(username).filter((recent) => recent.projectId === project.id) : [];
  const includedSessionPaths = [...pinnedSessionPaths, ...recents.map((recent) => recent.sessionPath)];
  const includedSessionIds = [...pinnedSessionIds, ...recents.map((recent) => `${recent.engine}:${recent.sessionId}`)];
  return {
    project: {
      ...project,
      additionalPaths: await projectAdditionalPaths(project.id),
      historyDays: historyDays ?? getSettings().conversationHistoryDays,
      includedSessionPaths,
      includedSessionIds,
    },
    includedSessionPaths,
    includedSessionIds,
  };
}

/**
 * Callers look one conversation up in this list, so it is not capped: a conversation marked
 * done sinks below every live one, and Done and the review mark are sent together.
 */
export async function listReviewScopeSessions(project: ProjectRecord, userId: string, username: string): Promise<SessionSummary[]> {
  const scope = await reviewScope(project, userId, username);
  return listHarnessSessions(scope.project, scope.includedSessionPaths, scope.includedSessionIds, Infinity);
}

/** The conversation was marked done at or after its last activity. */
export function doneCoversActivity(doneAt: string | undefined, updatedAt: string | undefined): boolean {
  if (!doneAt) return false;
  return !updatedAt || Date.parse(updatedAt) <= Date.parse(doneAt);
}

export async function listProjectSessionsWithReviewState(project: ProjectRecord, userId: string, username: string, historyDays = getSettings().conversationHistoryDays, includeTemporarySessionId?: string, rootLimit = 50, lookupSessionId?: string, includeUsage = true): Promise<SessionSummary[]> {
  const scope = await measureOperation("sessions.review_scope", () => reviewScope(project, userId, username, historyDays));
  const searchProject = scope.project;
  sessionWatcher.ensureProject(searchProject);
  const temporarySessionIds = await listByTheWaySessionIds(project.id);
  const catalog = await measureOperation("sessions.transcript_catalog", () => listHarnessSessions(searchProject, scope.includedSessionPaths, scope.includedSessionIds, rootLimit, { usage: includeUsage }));
  const hiddenCronTaskIds = new Set(!lookupSessionId && userId && catalog.some((session) => session.cronTaskId)
    ? (await listProjectAutomations(project.id)).automations.filter((automation) => automation.trigger === "schedule" && automation.hideFromHistory).map((automation) => automation.id)
    : []);
  // Viewer lists exclude hidden runs before review synchronization, badges, and notifications.
  // Internal snapshots still need them for scheduler readiness. Preserve review watermarks.
  // An explicit history link may open its run without unhiding it in conversation lists.
  const sessions = catalog.filter((session) => (lookupSessionId
    ? session.id === lookupSessionId || session.conversationId === lookupSessionId || session.segments?.some(segment => segment.sessionId === lookupSessionId)
    : (!userId || !session.webhookHistory?.hidden) && (!session.cronTaskId || !hiddenCronTaskIds.has(session.cronTaskId)))
    && (!temporarySessionIds.has(session.id) || session.id === includeTemporarySessionId));
  await measureOperation("sessions.agent_dashboards", refreshConversationWork);
  const externalRunning = new Map<string, Set<string>>();
  // A supervised command the agent left running keeps its conversation in the background
  // state. The identity names the logical conversation, which survives a harness switch,
  // so the project half never has to match an alias.
  const backgroundTasks = await measureOperation("sessions.supervisor_tasks", () => readActiveBackgroundTaskIdentities(resolveDataDirectory()));
  const backgroundTaskConversations = new Set([...backgroundTasks]
    .map(backgroundTaskConversationId)
    .filter(Boolean));
  await measureOperation("sessions.external_runtime", () => Promise.all(listHarnesses().map(async (adapter) => {
    if (!adapter.runtime) return;
    const runtime = await getHarnessRuntime(adapter.id);
    if (!runtime.externalRunning) return;
    externalRunning.set(adapter.id, new Set((await runtime.externalRunning()).map((run) => run.sessionId)));
  })));
  // Bob checked these finished turns and found them waiting for the person: the list says so instead of asking for a review.
  const checksForYou = userId ? await measureOperation("sessions.review_checks", async () => reviewChecksNeedingYou(await bobDatabase(), project.id)).catch((error) => {
    console.warn("Bob's review checks unavailable for the conversation list", error);
    return new Map<string, ReviewCheck>();
  }) : new Map<string, ReviewCheck>();
  const { listedSessions, reviewDetails } = await measureOperation("sessions.decoration_review", () => {
    const waitingForGuardian = new Set(allPendingGuardianReviews().filter((review) => review.projectId === project.id).map((review) => review.conversationId));
    // Several queries per conversation on every listing: only the conversations that can have queued prompts are asked.
    const mayHaveQueue = queuedPromptCandidates(project.id);
    const waiting = activeWaitConversationIds();
    // Each conversation's runs, read and parsed once for the listing: applyConversationWork reads the same rows. A
    // conversation can hold 1,400 runs; reading them twice per listed conversation was 0.5 s of every 30 s on the Mac.
    const workRead = new Map<string, ReturnType<typeof listConversationWork>>();
    const readWork = (engine: HarnessId, sessionId: string) => {
      const key = `${engine}\n${sessionId}`;
      let work = workRead.get(key);
      if (!work) workRead.set(key, work = listConversationWork(engine, sessionId));
      return work;
    };
    const listedSessions = applyConversationWork(sessions.map((session) => {
      const shared = findHarnessSession(project.id, session.harnessId, session.id);
      const queued = !mayHaveQueue(session.conversationId ?? session.id) ? [] : queuedPromptTimes(`${project.id}:${session.conversationId ?? session.id}`).filter((prompt) => !prompt.systemEvent);
      const failure = queued.length ? listTurnFailures(session.harnessId, session.id).at(-1) : undefined;
      const promptStartError = failure && queued.some((prompt) => prompt.createdAt <= failure.failedAt) ? failure.error : undefined;
      const agentId = session.harnessId;
      const agentModel = shared?.session.status().model?.label;
      const work = readWork(session.harnessId, session.id);
      const lease = conversationLeaseState(session.harnessId, session.id);
      // A turn that has answered but whose process waits on its own background tasks is background, not working.
      const answeredBusy = Boolean(shared && harnessTurnBusy(shared) && !harnessTurnWorking(shared));
      const waitActive = waiting.has(session.conversationId ?? session.id) || lease.waitActive === true;
      const backgroundRunning = waitActive || answeredBusy || work.some((entry) => agentWorkActive(entry.summary)) || lease.backgroundRunning || backgroundTaskConversations.has(session.conversationId ?? session.id);
      const turnRunning = Boolean(shared && harnessTurnWorking(shared) || externalRunning.get(session.harnessId)?.has(session.id) || lease.running && !lease.backgroundRunning);
      return {
        ...session,
        agentId,
        pendingPromptCount: queued.length,
        promptStartError,
        agentLabel: getHarness(agentId).label,
        ...(agentModel ? { agentModel } : {}),
        agentRuns: work.length ? work.map((entry) => entry.summary).sort((left, right) => left.runId.localeCompare(right.runId)) : undefined,
        turnRunning,
        waitActive,
        guardianPending: waitingForGuardian.has(session.conversationId ?? session.id),
        backgroundRunning,
        running: turnRunning || backgroundRunning,
        engine: session.harnessId,
        sessionId: session.id,
      };
    }), readWork);
    // Internal snapshots do not belong to a viewer and must not create review records.
    // A draft is judged by its activity, not by bookkeeping on its record: a review made where
    // the transcript lives must cover it here too.
    const reviewDetails = userId ? syncConversationReviewDetails(userId, username, project.id, listedSessions.filter((session) => !session.readOnly)
      .map((session) => ({ ...session, updatedAt: session.activityAt ?? session.updatedAt, running: Boolean(session.turnRunning || session.waitActive) }))) : new Map();
    return { listedSessions, reviewDetails };
  });
  const ownership = await measureOperation("sessions.ownership", () => Promise.all(listedSessions.map((session) => getConversationOwnership(session.harnessId, session.id))));
  const { notifications, ntfyPaths } = await measureOperation("sessions.notifications", async () => {
    const notifications = userId
      ? await migratePortableNotifications(userId, username, project.id, listedSessions)
      : new Map<string, { enabled: boolean; originNodeId: string }>();
    const ntfyPaths = userId ? await ntfySubscribedSessionPaths(userId, project.id) : new Set<string>();
    return { notifications, ntfyPaths };
  });
  const { worktrees: localWorktrees, index: worktrees, recorded } = await measureOperation("sessions.worktrees", async () => {
    const [local, recorded] = await Promise.all([
      worktreeConversations(project.id).catch((error) => {
        console.warn("Worktree conversation index unavailable", error);
        return { worktrees: [] as ProjectWorktree[], index: new Map<string, ProjectWorktree>() };
      }),
      recordedConversationWorktrees(project.id),
    ]);
    return { ...local, recorded };
  });
  const localWorktreesById = new Map(localWorktrees.map((worktree) => [worktree.id, worktree]));
  return listedSessions.map((session, index) => {
    const { engine: _engine, sessionId: _sessionId, ...summary } = session;
    const keys = [session, ...(session.segments ?? []).map((segment) => ({ harnessId: segment.engine, id: segment.sessionId }))]
      .map((candidate) => `${candidate.harnessId}:${candidate.id}`);
    // The record names the worktree before file sync brings its folder, or this conversation's marker, here.
    const named = keys.map((key) => worktrees.get(key)).find(Boolean) ?? keys.map((key) => recorded.get(key)).find(Boolean);
    const worktree = named && (localWorktreesById.get(named.id) ?? { ...named, syncing: true as const });
    const review = reviewDetails.get(session.path)?.state;
    const check = checksForYou.get(session.conversationId ?? session.id);
    // As on the board: the turn Bob checked is still the last one, and it neither runs again nor was closed.
    const waitsForYou = check && !session.doneAt && !session.turnRunning && !session.waitActive
      && !(session.updatedAt && Date.parse(session.updatedAt) > Date.parse(check.checkedAt));
    return {
      ...summary,
      ...(waitsForYou ? { waitsForYou: { reason: check.reason } } : {}),
      ...(worktree ? { worktree: { id: worktree.id, name: worktree.name, color: worktree.color, ...("syncing" in worktree ? { syncing: true as const } : {}) } } : {}),
      // Marking it done is the review: nothing that happened up to then waits for the person. What it does after that does.
      reviewState: review === "needs_review" && doneCoversActivity(session.doneAt, session.updatedAt) ? "reviewed" : review,
      reviewedAt: reviewDetails.get(session.path)?.reviewedAt,
      reviewNotificationsEnabled: notifications.get(notificationConversationId(session))?.enabled === true,
      ntfyEnabled: ntfyPaths.has(notificationConversationId(session)),
      executionNodeId: ownership[index]?.ownerNodeId,
    };
  });
}

/**
 * What is running, as far as another process can change it without telling this one: a
 * terminal session's heartbeat, a peer's lease running out, a supervised command ending.
 * Pages hear of it up to two seconds later. A list that spans every project reads it once
 * per request, and whatever differs from the last reading marks the lists of the projects
 * concerned, so kept answers are reused and the list is still right the moment it is asked.
 */
let lastRunState: { conversations: Set<string>; backgroundTasks: Set<string> } | undefined;
export async function noteUnannouncedRunChanges(): Promise<void> {
  const external = await Promise.all(listHarnesses().map(async (adapter) => {
    if (!adapter.runtime) return [];
    const runtime = await getHarnessRuntime(adapter.id);
    return runtime.externalRunning ? (await runtime.externalRunning()).map((run) => `${adapter.id}\n${run.sessionId}`) : [];
  }));
  // Read and compared without yielding: two requests arriving together must not both report the same change.
  const conversations = new Set([...external.flat(), ...leasedConversationKeys()]);
  const backgroundTasks = readActiveBackgroundTaskIdentities(resolveDataDirectory());
  const previous = lastRunState;
  lastRunState = { conversations, backgroundTasks };
  if (!previous) return;
  const differs = <T>(before: Set<T>, after: Set<T>): T[] => [...before, ...after].filter((entry) => !before.has(entry) || !after.has(entry));
  conversationsChanged(differs(previous.conversations, conversations).map(conversationOfKey));
  // A supervised task's identity is [projectId, conversationId].
  for (const identity of differs(previous.backgroundTasks, backgroundTasks)) {
    let projectId: unknown;
    try { projectId = (JSON.parse(identity) as unknown[])[0]; } catch { /* marks them all */ }
    sessionListingChanged(typeof projectId === "string" && projectId ? projectId : undefined);
  }
}

/**
 * A project's conversations for the lists that span every project. The answer is shared
 * between the pages and lists asking for it and kept until the project changes; see
 * session-listing-revisions.ts. The caller runs noteUnannouncedRunChanges() first. Code that
 * acts on one conversation's state at that moment (a takeover, a scheduled run, a review
 * notification) calls listProjectSessionsWithReviewState itself.
 */
export function sharedProjectSessions(project: ProjectRecord, userId: string, username: string, onlyInFlight = false, rootLimit = 50, includeUsage = true): Promise<SessionSummary[]> {
  const key = JSON.stringify([project.id, userId, username, getSettings().conversationHistoryDays, project.path, project.macPath ?? "", project.locations ?? [], rootLimit, ...(includeUsage ? [] : ["no-usage"])]);
  const reusedBefore = sharedProjectListingUse().reused;
  const listing = sharedProjectListing(project.id, key, () => listProjectSessionsWithReviewState(project, userId, username, undefined, undefined, rootLimit, undefined, includeUsage), accountListingRevision(userId, username), Date.now(), onlyInFlight, !onlyInFlight);
  // Counted in the performance log, so what sharing saves can be read there: how many requests
  // built a list, and how many took one that was being built or kept.
  const reused = sharedProjectListingUse().reused > reusedBefore;
  if (onlyInFlight) return reused ? measureOperation("sessions.open_list.reused", () => listing) : measureOperation("sessions.open_list.built", () => listing);
  return reused ? measureOperation("sessions.spanning_list.reused", () => listing) : measureOperation("sessions.spanning_list.built", () => listing);
}

// A leftover `claiming` record is a crashed two-phase claim from this node; no
// protocol can still be holding it, so healing it is safe. A foreign
// `claiming` record may belong to a live old-version protocol, so it stays
// locked behind an explicit takeover instead of being stolen.
export async function claimConversationLocally(engine: ConversationEngine, sessionId: string, localNodeId: string): Promise<ConversationOwnership> {
  const current = await getConversationOwnership(engine, sessionId);
  if (!current) return claimConversationOwnership(engine, sessionId, localNodeId);
  if (current.ownerNodeId === localNodeId && current.status === "owned") return current;
  if (current.status === "claiming" && current.ownerNodeId === localNodeId) return healStaleLocalClaim(engine, sessionId, current);
  throw new ConversationOwnershipError(current);
}

async function assertLocalConversationOwner(engine: ConversationEngine, sessionId: string): Promise<void> {
  const local = await getClusterNode();
  const ownership = await getConversationOwnership(engine, sessionId);
  if (!ownership) throw new Error("Conversation ownership is not established");
  if (ownership.ownerNodeId !== local.id || ownership.status !== "owned") throw new ConversationOwnershipError(ownership);
}

/** A conversation ownership transfer that cannot go ahead now; answered as 409. */
export class ConversationTransferError extends Error {}

export interface ForeignConversationOwner { nodeId: string; nodeName: string; status: ConversationOwnershipStatus }

// The browser locks its composer on this, so a conversation owned elsewhere is
// reported by name instead of letting the user type a prompt that node rejects.
// A conflicted conversation is fenced on both sides, including the node the
// conflict record names as owner, so each side is told about the other node.
export async function describeConversationOwner(ownership: ConversationOwnership, localId: string): Promise<ForeignConversationOwner | null> {
  if (ownership.ownerNodeId === localId && ownership.status !== "conflict") return null;
  const otherNodeId = ownership.status === "conflict" && ownership.ownerNodeId === localId
    ? ownership.transferToNodeId ?? ownership.ownerNodeId
    : ownership.ownerNodeId;
  const peer = await getRuntimePeer(otherNodeId);
  return { nodeId: otherNodeId, nodeName: peer?.name ?? "another node", status: ownership.status };
}

// Opening a conversation is what establishes its owner. Claiming only on the
// first prompt left every unprompted conversation ownerless, so a second node
// had nothing to report and its composer stayed open.
export async function openConversationOwnership(engine: ConversationEngine, sessionId: string, localId: string): Promise<ForeignConversationOwner | null> {
  const current = await getConversationOwnership(engine, sessionId);
  // A stale two-phase claim by this node is healed by claiming again; every
  // other existing record already names an owner and needs no claim.
  if (current && !(current.status === "claiming" && current.ownerNodeId === localId)) {
    return describeConversationOwner(current, localId);
  }
  try {
    await claimConversationLocally(engine, sessionId, localId);
    return null;
  } catch (error) {
    if (!(error instanceof ConversationOwnershipError)) throw error;
    return describeConversationOwner(error.ownership, localId);
  }
}

export async function requireLocalConversationOwner(engine: ConversationEngine, sessionId: string): Promise<void> {
  const local = await getClusterNode();
  if (!await getConversationOwnership(engine, sessionId)) await claimConversationLocally(engine, sessionId, local.id);
  await assertLocalConversationOwner(engine, sessionId);
}
