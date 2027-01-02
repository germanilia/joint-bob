import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { conversationPrivacy, keepConversationPrivate, privateAttachmentCwd } from "../conversation-privacy.js";
import { runWithAutomationProfile } from "./automation-profile.js";
import { resourceOwner, ownerAsActor } from "../ownership.js";
import { actingAccount, runAsAccount, type ActingAccount } from "../account-context.js";
import { withoutAutomationProfile } from "../provider-profiles/context.js";
import { filterPersonalAssistantTools, personalAssistantContext, personalAssistantSettings, personalAssistantToolBaseline } from "../personal-assistants.js";
import { TEAM_AGENT_TOOL_NAMES } from '../assistant-teams/tools.js';
import { teamQueuedTurn, teamConversation, AssignmentStoppedError, UnassignedTeamPromptError } from '../assistant-teams/runtime.js';
import { revokeBrowserAgentTokens } from "../browser-agent.js";
import { attachMessageAuthors, authoredPromptText, recordMessageAuthor, type MessageAuthor } from "../message-authors.js";
import { isBobsOwnPrompt } from "../control-center/review-check.js";
import { internalTaskPrompt } from "../background-task-messages.js";
import { conversationWaitActive, conversationWaitView } from "../conversation-waits.js";
import { JOINT_BOB_AGENT_TOOL_NAMES, promptEnded, promptStarted } from "../assistant-collaboration/bridge-tools.js";
import { stat, unlink } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { getClusterNode } from "../cluster.js";
import { getMembershipSnapshot } from "../cluster-membership.js";
import { getSharingCluster } from "../cluster-sharing-policy.js";
import { clusterOfAssistantsProject } from "../cluster-assistants.js";
import { clusterSubscriptionMissing } from "../provider-profiles/cluster-assistant-subscriptions.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { memberClusterSubscriptionPools, poolMemberCompatible, projectClusterIds, resolveClusterSubscriptionPools, type ClusterSubscriptionPoolAssignment } from "../provider-profiles/pool-sharing.js";
import { automationFallbackPool, automationSelectablePool, getSubscriptionPool, poolCandidates, resolveSubscriptionChoice } from "../provider-profiles/pools.js";
import { profileSignInRejected, projectProviderProfile } from "../provider-profiles/service.js";
import { withPoolProfile, type AutomationProfileContext, type PoolProfileContext } from "../provider-profiles/context.js";
import { piModelAllowed } from "../pi-model-policy.js";
import { canTryAnotherModel, classifyPoolAttemptFailure, memberModelLadder, PoolAttemptFailure, resolvePoolModelSettings, resolvePoolSwitchModel, runOnModels, runPoolAttempts, usageLimitReached } from "../provider-profiles/pool-execution.js";
import { relayGaveNoAnswer, relayWaitsEndOn } from "../provider-profiles/relay-proxy.js";
import type { ProfileProvider } from "../provider-profiles/store.js";
import { getConversationRecord, ensureConversationRecord, listConversationSegments, setConversationWorktree } from "../conversation-records.js";
import { markSwitchedSegmentWorktree } from "./conversation-worktree.js";
import { beginTurnRecovery, completeUpdateRecovery, discardBudgetRefusedRecovery, failUpdateRecovery, trackRecoveryTools, updateRecoveryPending } from "../update-recovery.js";
import { BudgetExceededError } from "../budgets.js";
import { claudeSessionFilePath } from "../claude-service.js";
import type { UsageDifficulty } from "../usage-types.js";
import { inheritedDifficulty, latestDifficultyForConversation, saveDifficulty } from "../usage-ledger.js";
import { classifyForRouting } from "../routing-decision.js";
import { AllocationEvidenceUnavailable } from "../model-allocation-runtime.js";
import { prepareConversationAllocation, completeAllocationAttempt, modelAllocationStore, assertAllocationRecovery, nextAllocationRecovery, releaseAllocationAttempt } from "./model-allocation.js";
import { systemAiSettings } from "../system-ai-config.js";
import { automaticRoutingModelAllowed, rankAutomaticModels, readRoutingDefaults, routingCandidateListed, routingEvalDue, subscriptionFirst, type RoutingCandidate } from "../routing-policy.js";
import { nativeSubscriptionModels } from "./subscription-model-catalog.js";
import { activeRoutingConfig, defaultRoutingConfig, DEFAULT_ROUTING_CONFIG_ID, routingConfigDatabase, routingConfigWarning, type StoredRoutingConfig } from "../routing-configs.js";
import { applySystemControlDefault, enableSystemControl, type ConversationModel } from "./system-control.js";
import { blockConversationGoal, cancelConversationGoal, getConversationGoal, goalPrompt, goalStatusMessage, parseBobGoalCommand, recordConversationGoalResponse, startConversationGoal, type ConversationGoal } from "../conversation-goals.js";
import { attachAutoReplies, autoReplyOf, recordAutoReply, DEFAULT_AUTO_RESPOND_INSTRUCTIONS, DEFAULT_AUTO_RESPOND_STOP_INSTRUCTIONS, autoRespondInput, autoRespondConfigSchema, autoRespondMessage, disableAutoRespond, enableAutoRespond, getAutoRespond, parseAutoRespondDecision, recordAutoResponse, resetAutoRespondCount, responderPrompt, retryAutoRespond, stopAutoRespond, type AutoRespondConfig, type AutoRespondState, type AutoRespondStopKind, type AutoRespondTurn } from "../conversation-auto-respond.js";
import { remoteRunFor } from "../agentcore/runs.js";
import { automationRunInstruction, completionDecision, automationRetryExhausted } from "../automation-completion.js";
import { AutoResponderStartupTimeoutError, runAutoResponder } from "./auto-respond-run.js";
import { ConversationOwnershipError } from "../conversation-ownership.js";
import { buildHandoffContext } from "../handoff-context.js";
import { getHarness, getHarnessRuntime, harnessForProvider, listHarnesses, listHarnessModels, listHarnessSessions } from "../harnesses.js";
import type { HarnessModel, HarnessModelSettings, HarnessPrompt, HarnessSession } from "../harnesses/runtime.js";
import { sessionDoneOverrides, setSessionTitle } from "../names.js";
import { conversationScopeId, genericSecretEnvironment, getScopeSecretAccounts } from "../secrets.js";
import { getProjectLock } from "../project-locks.js";
import { catchUpGitHead } from "../git-catch-up.js";
import { getSettings, personalSettings } from "../settings.js";
import { nameConversationAfterTurn } from "./conversation-naming.js";
import { retentionDatabase } from "./conversation-delete.js";
import { conversationForgotten } from "../conversation-forget.js";
import { promptQueuePaused, setPromptQueuePaused, assertQueuedPromptEditor, QueuedPromptEditorError, takesOverQueuedPrompt, beginQueuedPrompt, bumpRoutingPromptCount, cancelQueuedPrompt, claimQueuedPrompt, editQueuedPrompt, enqueuePrompt, initializeRoutingScope, listQueuedPrompts, mergeQueuedPrompts, prioritizeQueuedPrompt, queuedSettingsSchema, readQueueSettings, readRoutingState, recordQueueSettings, recordRoutingEval, resetQueuedPromptAttempt, setRoutingMode, swapQueuedPrompts, type QueuedPrompt, type QueuedSettings, type RoutingScope } from "../prompt-queue.js";
import { queuedAttachments } from "../queued-attachments.js";
import { describeImage } from "../attachment-digest.js";
import { listTurnFailures, recordTurnFailure, withTurnFailures } from "../turn-failures.js";
import type { HarnessId, ProjectRecord, SessionSummary } from "../types.js";
import { persistTaskAttachments, promptTextWithAttachments } from "./chat.js";
import { conversationTranscriptPayload, recentTranscriptMessages, scheduledReportMessages } from "../conversation-segments.js";
import { isScheduledPromptText } from "../scheduled-prompt.js";
import { isSilentWebhookRequest, silentScheduledReview } from "./scheduled-review.js";
import { nearestReasoning } from "./git-review-run.js";
import { socketMessageSchema } from "./schemas.js";
import { pushAidlcProgress, sendAidlcProgress } from "./aidlc-progress.js";
import { AidlcProgressError, chooseAidlcStages, startAidlcProgress } from "../aidlc/progress.js";
import { AidlcStageChoiceError } from "../aidlc/stages.js";
import { answerOffer, versionNotice } from "./aidlc-versions.js";
import { hasProjectAidlcConfig } from "../aidlc/repo-files.js";
import { hasAssessment } from "../aidlc/assessment.js";
import { claimConversationLocally, describeConversationOwner, type ForeignConversationOwner, requireLocalConversationOwner } from "./sessions-helpers.js";
import { projectAdditionalPaths } from "./session-scope.js";
import { flags } from "./state.js";
import { measureOperation } from "./performance-diagnostics.js";
import { broadcastToProject, chatErrorMessage, send } from "./realtime.js";
import { autoRespondHeldBack } from "./control-center-watch.js";
import { decisionModelJudge, NUDGE_REASON, NUDGE_REPLY, parseSmallModelAnswer, shouldNudge, smallestModel, smallModelPrompt, systemNudgeModel, type NudgeJudge } from "../auto-respond-nudge.js";
import { withGuardianBypass } from "../guardian/bypass.js";
import { StoppedForUpdateError } from "../updater.js";
import { cancelGuardianReviews, decideGuardianReview, guardianRefused, onGuardianEvent, pendingGuardianReviews } from "../guardian/reviews.js";
import { isInternalSession } from "../internal-sessions.js";
import { conversationLiveModel, requestDigestQuietly, summaryPolicyNow, summaryPolicyView } from "./conversation-digest-runner.js";
import { storedDigest } from "../conversation-digest.js";
import { attachHarnessClient, compactHarnessSession, detachHarnessClient, disposeHarnessSession, findHarnessSession, harnessSessionBusy, harnessStatus, harnessTurnBusy, historyBeforeLiveTurn, markHarnessInput, openHarnessSession, sendHarnessStatus, type SharedHarnessSession, type TurnConnectionView } from "./harness-sessions.js";

export interface HarnessChatConnection {
  bypassGuardian?: boolean;
  automationProfile?: QueuedPrompt["automationProfile"];
  /** Run-denied peers may read stored summaries but cannot start a summary agent. */
  peerReadOnly?: boolean;
  socket: WebSocket; project: ProjectRecord; cwd: string; engine: HarnessId;
  shared: SharedHarnessSession; handoffContext: string | null; accountIds: string[]; readOnly: boolean; conversationId: string;
  /** Who writes on this socket; prompts queued here carry it. */
  author?: MessageAuthor;
}

/** Why a conversation opened read-only: a transcript that can never be continued (a sub-agent's),
    or this node not letting the peer that relays the page run work here. */
export type ReadOnlyReason = "transcript" | "runnerAccess";

export interface AttachOptions {
  bypassGuardian?: boolean;
  routingScope?: RoutingScope;
  /** Signed local automation/controller socket: no browser history or display metadata. */
  controlOnly?: boolean;
  /** The page asked for the newest messages only; it asks again for all of them when the person wants them. */
  recentHistory?: boolean;
  automationProfile?: QueuedPrompt["automationProfile"];
  peerReadOnly?: boolean;
  socket: WebSocket; project: ProjectRecord; cwd: string; engine: HarnessId; sessionId: string;
  sessionPath?: string; accountIds: string[]; readOnly: boolean; readOnlyReason?: ReadOnlyReason | null; ownership: ForeignConversationOwner | null;
  listedSessions?: SessionSummary[]; autoStartPrompt: string | null;
  author?: MessageAuthor;
}

export const harnessChatConnections = new Set<HarnessChatConnection>();
/** The handoff envelope reaches a new segment once, from whichever window sends first; other windows of the same conversation hold the same envelope. */
const handoffDelivered = new WeakSet<SharedHarnessSession>();
const mutations = new Map<string, Promise<void>>();
const drains = new Map<string, Promise<void>>();

/** A command refused because a turn is running: an answer to the person, shown as a warning and never reported. */
class ConversationBusyError extends Error {}

/** A pick the conversation's connections do not offer, such as a signed-out provider: answered to the person, not a server fault. */
class ModelUnavailableError extends Error {}

/**
 * A write sent while this node prepares to restart for an update, before the page heard it is restarting: answered to the person, not a server fault.
 * fix: backend report "Chat command failed in pi:… Error: An update is being prepared" (joint-bob-contigos 2.366.24, 2026-12-09).
 */
class UpdatePreparingError extends Error {}

/**
 * A queue action on a message the page showed with an old status, such as a second tap on Delete: the page gets the current queue and a warning, not a server fault.
 * fix: backend report "Chat command failed in claude:… Error: Queued message changed" (ilia-mac-2.local 2.366.47, 2026-12-09).
 */
class QueuedPromptChangedError extends Error {}
const idleWakes = new Map<string, () => void>();
const pausedDrains = new Set<string>();
const stops = new Map<string, Promise<void>>();
/** Stop aborts it: a turn waiting for an unreachable relay before it starts (relay-proxy.ts) gives up at once. */
const drainStops = new Map<string, AbortController>();
const startingIds = new Set<string>();
// A responder decision in progress, so a person typing, Stop, or a settings change can cancel it,
// and every client, one that reconnects included, can show what it is checking.
interface AutoDecision { controller: AbortController; startedAt: string; step: string | null }
const autoDecisions = new Map<string, AutoDecision>();
const autoRetryTimers = new Map<string, NodeJS.Timeout>();
const systemControlTimers = new Map<string, NodeJS.Timeout>();

/** Absolute deadlines survive reconnects and restarts; a deadline also interrupts a busy turn. */
function armSystemControlDeadline(connection: HarnessChatConnection, state: AutoRespondState | undefined): void {
  if (connection.readOnly) return;
  const key = queueKey(connection);
  clearTimeout(systemControlTimers.get(key));
  systemControlTimers.delete(key);
  const deadline = state?.systemControl?.deadline;
  if (state?.status !== "active" || !deadline) return;
  const timer = setTimeout(() => {
    systemControlTimers.delete(key);
    void serializeMutation(connection, () => expireSystemControl(connection, deadline)).catch(promptQueueFailed(connection));
  }, Math.min(2_147_483_647, Math.max(0, Date.parse(deadline) - Date.now())));
  timer.unref();
  systemControlTimers.set(key, timer);
}

async function expireSystemControl(connection: HarnessChatConnection, deadline: string): Promise<void> {
  const current = await getAutoRespond(connection.project.id, connection.conversationId);
  if (current?.status !== "active" || current.systemControl?.deadline !== deadline) return;
  if (Date.parse(deadline) > Date.now()) { armSystemControlDeadline(connection, current); return; }
  await writable(connection);
  await stopAutoRespondFor(connection, "limit", "System control reached its time limit");
  await stopConversation(connection);
}

function clearAutoRetry(key: string): void {
  clearTimeout(autoRetryTimers.get(key));
  autoRetryTimers.delete(key);
}

function armAutoRetry(connection: HarnessChatConnection, state: AutoRespondState): void {
  const key = queueKey(connection);
  clearAutoRetry(key);
  const timer = setTimeout(() => {
    autoRetryTimers.delete(key);
    void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
  }, Math.max(0, Date.parse(state.retry!.nextAt) - Date.now()));
  timer.unref();
  autoRetryTimers.set(key, timer);
}

async function stopWithheldRun(connection: HarnessChatConnection, reason: string): Promise<void> {
  const state = await getAutoRespond(connection.project.id, connection.conversationId);
  if (state?.status === "active" && state.completionCheck) await stopAutoRespondFor(connection, "turn-failed", reason);
}

async function retryAutoResponse(connection: HarnessChatConnection, error: unknown): Promise<void> {
  const state = await retryAutoRespond(connection.project.id, connection.conversationId, chatErrorMessage(error));
  if (state?.status !== "active") return;
  // An automation run must end: a spent budget, which no retry lifts, or a failure that outlasts the retries fails it.
  const reason = chatErrorMessage(error);
  if (automationRetryExhausted(state, state.retry!.attempts, reason)) {
    return stopAutoRespondFor(connection, state.completionCheck ? "turn-failed" : "responder-failed", reason);
  }
  publishAutoRespond(connection, state);
  broadcastToProject(connection.project.id, { type: "sessionsChanged" });
  armAutoRetry(connection, state);
}
// Keyed by conversation, not session object: a reopened session must not retry a
// compaction that already ran or failed since the last prompt.
const autoCompacted = new Set<string>();

/** Whose conversation this is: its project's owner, whose own settings drive it. */
export function conversationOwner(connection: Pick<HarnessChatConnection, "project">): string | undefined {
  return resourceOwner("project", connection.project.id);
}

export function armAutoCompactAfterPrompt(session: HarnessSession): void { autoCompacted.delete(session.id); }

/** Runs only from the queue's idle gap. Suppression prevents stale usage reported by
 * a just-compacted harness from starting an endless compaction loop. */
export async function autoCompactBetweenTurns(shared: SharedHarnessSession, threshold: number | null, compact = () => shared.session.compact()): Promise<boolean> {
  const usage = shared.session.status().contextUsage;
  if (threshold === null || !usage || usage.percent < threshold || shared.turnInFlight > 0 || shared.session.isBusy() || autoCompacted.has(shared.session.id)) return false;
  shared.turnInFlight += 1;
  markHarnessInput(shared);
  // A failed attempt counts too: wake-ups poll every two seconds, and retrying a
  // failing compaction on each one floods the log and never reaches the prompt.
  autoCompacted.add(shared.session.id);
  try {
    await compactHarnessSession(shared, compact);
    return true;
  } finally {
    shared.turnInFlight -= 1;
    sendHarnessStatus(shared);
    broadcastToProject(shared.projectId, { type: "sessionsChanged" });
  }
}

export async function withPromptProfile<T>(connection: Pick<HarnessChatConnection, "project" | "author">, prompt: Pick<QueuedPrompt, "author" | "automationProfile">, work: () => Promise<T>): Promise<T> {
  if (prompt.automationProfile) {
    if (prompt.automationProfile.nodeId !== (await getClusterNode()).id) throw new Error("Automation profile belongs to another execution node");
    const actor = ownerAsActor(prompt.automationProfile.accountId ?? undefined);
    return runAsAccount(actor, () => runWithAutomationProfile({ creatorAccountId: prompt.automationProfile!.accountId, providerProfileId: prompt.automationProfile!.profileId, providerPoolId: prompt.automationProfile!.poolId }, work));
  }
  return withoutAutomationProfile(() => runAsAccount(turnActor(connection, prompt.author ?? connection.author), work));
}

/** Compaction keeps the current model, but needs the same subscription scope as a prompt. */
async function compactConversation(connection: HarnessChatConnection, instructions?: string, identity: Pick<QueuedPrompt, "author" | "automationProfile"> = connection): Promise<void> {
  return withPromptProfile(connection, identity, async () => {
    const session = connection.shared.session;
    const pool = await resolveTurnSubscriptionPool(connection, { author: identity.author, automationProfile: identity.automationProfile });
    const run = () => session.compact(instructions, () => beforeHarnessStart(connection));
    if (!pool) return run();
    if (!session.checkpointPoolAttempt || !session.restorePoolAttempt) throw new Error("This harness cannot safely retry a subscription pool attempt");
    const preferred = profileProviderForRuntime(session.settings().provider, connection.engine);
    const candidates = pool.candidates.filter(candidate => candidate.provider === preferred || (connection.engine === "pi" && candidate.provider === "pi"));
    // Only transcript maintenance runs here. Restore a failed summary before trying another account;
    // a normal continuation prompt would start agent work instead of compacting.
    await runPoolAttempts(candidates, preferred, candidate => withPoolProfile(candidate, run), async () => {
      const checkpoint = await session.checkpointPoolAttempt!();
      return () => session.restorePoolAttempt!(checkpoint);
    });
  });
}

function queueKey(connection: HarnessChatConnection): string { return `${connection.project.id}:${connection.conversationId}`; }

async function beforeHarnessStart(connection: HarnessChatConnection): Promise<void> {
  await writable(connection);
  if (promptQueuePaused(queueKey(connection))) throw new Error("You stopped the turn");
}

async function resumePromptQueue(connection: HarnessChatConnection): Promise<void> {
  const key = queueKey(connection);
  await stops.get(key);
  if (!promptQueuePaused(key)) return;
  await drains.get(key);
  setPromptQueuePaused(key, false);
}

async function ensureCurrentSession(connection: HarnessChatConnection): Promise<void> {
  if (findHarnessSession(connection.project.id, connection.engine, connection.shared.session.id) === connection.shared) return;
  const old = connection.shared;
  let sessionPath = old.session.file;
  // Pi does not flush a new transcript before its first turn. A watcher can
  // evict that idle draft; reopening its nonexistent file invents a new ID.
  if (connection.engine === "pi" && sessionPath && !old.session.messages.length) {
    try { await stat(sessionPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      sessionPath = undefined;
    }
  }
  const shared = await openHarnessSession(connection.engine, { projectId: connection.project.id, cwd: connection.cwd, sessionId: old.session.id, sessionPath, conversationId: connection.conversationId, accountIds: connection.accountIds });
  old.clients.delete(connection.socket);
  connection.shared = shared;
  if (connection.socket.readyState === WebSocket.OPEN) attachHarnessClient(shared, connection.socket);
  else sendHarnessStatus(shared);
}
/**
 * A delete disposes the open session and closes the pages' sockets, but a socket leaves
 * harnessChatConnections only when its close handshake ends. A drain woken in between must stop,
 * not reopen the transcript the delete just removed.
 * fix: "Prompt queue failed in codex:… ENOENT … lstat …/codex/sessions/<id>.jsonl" 6 s after the delete (Mac, 2026-12-12).
 */
function deletedUnderConnection(connection: HarnessChatConnection): boolean {
  if (findHarnessSession(connection.project.id, connection.engine, connection.shared.session.id) === connection.shared) return false;
  return conversationForgotten(retentionDatabase(), connection.shared.session.id);
}

function publish(connection: HarnessChatConnection, event: Record<string, unknown>): void {
  for (const candidate of harnessChatConnections) if (queueKey(candidate) === queueKey(connection)) send(candidate.socket, event);
}

// Guardian pauses and blocks reach every window open on the conversation; other windows of the
// project hear that a conversation is waiting, so the person can find it.
onGuardianEvent((event) => {
  const reviews = pendingGuardianReviews(event.projectId, event.conversationId);
  const payload = event.type === "reviews" ? { type: "guardianReviews", reviews } : { type: event.type === 'warning' ? 'guardianWarning' : 'guardianBlocked', message: event.message };
  for (const connection of harnessChatConnections) {
    if (connection.project.id === event.projectId && connection.conversationId === event.conversationId) send(connection.socket, payload);
  }
  if (event.type === "reviews") {
    const backgroundReview = isInternalSession(event.conversationId) ? reviews.find((review) => !review.team) : undefined;
    broadcastToProject(event.projectId, { type: "guardianReviewsChanged", projectId: event.projectId, conversationId: event.conversationId,
      titles: reviews.map(({ title }) => title), ...(backgroundReview ? { backgroundReviewId: backgroundReview.id } : {}) });
  }
});

function publishGoal(connection: HarnessChatConnection, goal: ConversationGoal | undefined, announce = true): void {
  publish(connection, { type: "bobGoal", goal: goal ?? null, message: goalStatusMessage(goal), announce });
}

function autoDecisionView(connection: HarnessChatConnection): { startedAt: string; step: string | null } | null {
  const decision = autoDecisions.get(queueKey(connection));
  return decision ? { startedAt: decision.startedAt, step: decision.step } : null;
}

function publishAutoRespond(connection: HarnessChatConnection, state: AutoRespondState | undefined): void {
  armSystemControlDeadline(connection, state);
  publish(connection, { type: "autoRespond", state: state ?? null, decision: autoDecisionView(connection), message: autoRespondMessage(state) });
}

async function stopAutoRespondFor(connection: HarnessChatConnection, kind: AutoRespondStopKind, reason: string): Promise<void> {
  clearAutoRetry(queueKey(connection));
  const state = await stopAutoRespond(connection.project.id, connection.conversationId, kind, reason);
  if (state?.status === "stopped") publishAutoRespond(connection, state);
  broadcastToProject(connection.project.id, { type: "sessionsChanged" });
}

function runtimeSettings(settings: QueuedSettings): HarnessModelSettings {
  return { provider: settings.provider, modelId: settings.modelId, reasoning: settings.reasoning, ...(settings.enabledTools !== undefined ? { enabledTools: settings.enabledTools } : settings.claudeTools ? { enabledTools: settings.claudeTools.enabled ?? undefined } : {}) };
}
/** The agent and model the conversation runs on now, which system control's responder runs on too (and so on its pool). */
function conversationModel(connection: HarnessChatConnection): ConversationModel {
  const { provider, modelId, reasoning } = connection.shared.session.settings();
  return { harnessId: connection.engine, provider, modelId, reasoning };
}
function currentSettings(connection: HarnessChatConnection): QueuedSettings {
  const settings = connection.shared.session.settings();
  return queuedSettingsSchema.parse({ harnessId: connection.engine, provider: settings.provider, modelId: settings.modelId, reasoning: settings.reasoning, ...(settings.enabledTools !== undefined ? { enabledTools: settings.enabledTools } : {}) });
}
function selectedHarness(settings: QueuedSettings): HarnessId { return settings.harnessId ?? harnessForProvider(settings.provider).id; }

import { queuePauseReason } from "../prompt-queue.js";
import { runOrderedPool, fixedPrompt, retryDelivery } from "./ordered-pool.js";
import { forgetGatewayContinue, pauseGatewayContinue, scheduleGatewayContinue } from "./gateway-continue.js";
import { alertEpisode, reliabilityDatabase, turnAttempts, latestPoolAttempts, limitUntil } from "../provider-profiles/pool-health.js";
import type { PreferredModel } from "../provider-profiles/preferred-models.js";
export interface RoutedPoolModel extends PreferredModel {
  harnessId: HarnessId;
  candidates: PoolProfileContext[];
  thinkingLevel: string;
  model: Pick<HarnessModel, "provider" | "id" | "thinkingLevels">;
}
export interface TurnSubscriptionPool { preferredModels?: PreferredModel[] }
export interface TurnSubscriptionPool { id: string; name: string; nodeName?: string; clusterName?: string; harnessId: HarnessId; fallbackModels: Partial<Record<string, string>>; candidates: PoolProfileContext[]; sameProviderOnly: boolean; routedModels?: RoutedPoolModel[] }
export function profileProviderForRuntime(provider: string, engine?: HarnessId): ProfileProvider | undefined {
  if (engine === "codex") return "codex";
  if (provider === "anthropic" || provider === "claude") return "claude";
  if (provider === "kiro") return "kiro";
  if (provider === "antigravity") return "antigravity";
  return provider === "openai-codex" ? provider : "pi";
}
interface SubscriptionPoolRequest {
  engine: HarnessId; provider: string; projectId: string; workspaceId: string; conversationId: string;
  /** Whose subscription choice applies; none means only a cluster pool can. */
  accountId: string | undefined;
  usage: "automation" | "interactive";
  /** An automation that names its own profile never runs on a pool. */
  fixedProfile: boolean;
  poolId?: string | null;
  preferredModels?: PreferredModel[];
}
/** A cluster's pool as the turn uses it; nothing when no member of it can run this agent. */
function clusterTurnPool(db: DatabaseSync, localNodeId: string, assignment: ClusterSubscriptionPoolAssignment, engine: HarnessId): TurnSubscriptionPool | undefined {
  if (!assignment.manifest) return undefined;
  const members = assignment.manifest.members.filter((member) => poolMemberCompatible(engine, member.provider, assignment.poolOwnerNodeId === localNodeId, Boolean(assignment.manifest!.preferredModels)));
  if (!members.length) return undefined;
  const host = getMembershipSnapshot(db, assignment.clusterId).body.members.find(member => member.nodeId === assignment.poolOwnerNodeId);
  if (!host) throw new Error(`Missing verified member descriptor for ${assignment.poolOwnerNodeId}`);
  return { id: assignment.poolId, name: assignment.manifest.name, nodeName: host.name, clusterName: getSharingCluster(db, assignment.clusterId).name, harnessId: engine, fallbackModels: assignment.manifest.fallbackModels, sameProviderOnly: engine === "claude" || engine === "kiro" || engine === "codex" || engine === "antigravity",
    candidates: members.map((member) => ({ profileId: member.profileId, provider: member.provider, label: member.label,
      poolId: assignment.poolId, clusterId: assignment.clusterId, poolOwnerNodeId: assignment.poolOwnerNodeId })), preferredModels: assignment.manifest.preferredModels };
}
/**
 * The pool of a cluster or relay this machine belongs to, for a turn nothing else covers on
 * a machine that is not signed in. The agent is already shown as ready there for this reason
 * (routes/platform.ts); without this the turn then stopped with "authentication unavailable"
 * unless its project happened to be shared through that cluster. A machine with its own
 * sign-in keeps using it.
 */
async function memberPoolWithoutSignIn(db: DatabaseSync, localNodeId: string, engine: HarnessId, accountId: string | undefined): Promise<TurnSubscriptionPool | undefined> {
  const pools = memberClusterSubscriptionPools(db, localNodeId, accountId);
  if (!pools.length || !(await (await getHarnessRuntime(engine)).signInProblems()).length) return undefined;
  for (const assignment of pools) {
    try { const pool = clusterTurnPool(db, localNodeId, assignment, engine); if (pool) return pool; }
    catch { /* A cluster whose host is not verified yet is passed over, not fatal: this is a fallback. */ }
  }
  return undefined;
}
export async function resolveSubscriptionPool(request: SubscriptionPoolRequest): Promise<TurnSubscriptionPool | undefined> {
  const resolved = await selectedSubscriptionPool(request);
  if (request.preferredModels?.length) {
    if (!resolved) {
      if (!request.accountId || request.fixedProfile || clusterOfAssistantsProject(request.projectId))
        throw new Error("An ordered model list requires an accessible pool");
      const {listAccessibleProviderProfiles}=await import("../provider-profiles/store.js");
      const profiles=listAccessibleProviderProfiles(request.accountId,request.usage);
      if (!profiles.length) throw new Error("No accessible profiles for this model list");
      return {id:"inline:"+request.accountId,name:"Inline",harnessId:request.engine,preferredModels:request.preferredModels,
        fallbackModels:{},sameProviderOnly:false,candidates:profiles.map(profile=>({profile,profileId:profile.id,provider:profile.provider,label:profile.label,poolId:"inline:"+request.accountId}))};
    }
    return { ...resolved, preferredModels:request.preferredModels, fallbackModels:{} };
  }
  return resolved;
}
async function selectedSubscriptionPool(request: SubscriptionPoolRequest): Promise<TurnSubscriptionPool | undefined> {
  const { engine, accountId, usage } = request;
  // A cluster assistant's turn runs only on its cluster's subscriptions (provider-profiles/cluster-assistant-subscriptions.ts).
  const assistantCluster = clusterOfAssistantsProject(request.projectId);
  if (assistantCluster && (engine === "kiro" || engine === "codex" || engine === "antigravity")) throw new Error(clusterSubscriptionMissing(await clusterV2Database(), assistantCluster));
  const preferred = profileProviderForRuntime(request.provider, engine);
  const local = await getClusterNode(), db = await clusterV2Database();
  const assignments = resolveClusterSubscriptionPools(db, local.id, request.projectId);
  // An automation runs only on a pool available for automations, and that pool takes the place of the cluster's.
  const automationPool = usage === "automation" && request.poolId && accountId ? getSubscriptionPool(accountId, request.poolId) : undefined;
  if (automationPool && !automationSelectablePool(automationPool)) {
    throw new Error(`Pool "${automationPool.name}" is not available for automations. Mark it for automations in Settings → Connections → Pools, or choose another pool`);
  }
  if (assignments.length && !automationPool) {
    const signatures = new Set(assignments.map(({ poolOwnerNodeId, poolId, manifest }) => JSON.stringify([poolOwnerNodeId, poolId, manifest])));
    if (signatures.size > 1) throw new Error("This project has conflicting cluster subscription pools");
    const assignment = assignments[0];
    if (!assignment.manifest) throw new Error("The cluster pool manifest is unavailable");
    const pool = clusterTurnPool(db, local.id, assignment, engine);
    // The mandatory pool overrides an automation's own pool for every agent; one it cannot run stops (docs/provider-profiles.md).
    if (request.poolId && request.poolId !== assignment.poolId) throw new Error("This project requires its cluster subscription pool; the automation selected a different pool");
    if (pool && request.fixedProfile && usage === "automation") throw new Error("This project requires a cluster subscription pool; an automation cannot use a standalone profile here");
    if (pool) return pool;
    if (request.preferredModels?.length) throw new Error("The mandatory cluster pool has no available member");
  }
  if (assistantCluster && (request.fixedProfile || !preferred || !accountId)) throw new Error(clusterSubscriptionMissing(db, assistantCluster));
  if (request.fixedProfile) return undefined;
  if (!preferred || !accountId) return memberPoolWithoutSignIn(db, local.id, engine, accountId);
  const remotePoolClusters = engine === "codex" || engine === "antigravity" || engine === "kiro"
    ? new Set(assignments.filter((assignment) => assignment.poolOwnerNodeId !== local.id).map((assignment) => assignment.clusterId))
    : undefined;
  const scope = { projectId: request.projectId, workspaceId: request.workspaceId, conversationId: request.conversationId, clusterIds: projectClusterIds(db, local.id, request.projectId).filter((id) => !remotePoolClusters?.has(id)) };
  const choice = request.poolId ? { kind: "pool" as const, pool: getSubscriptionPool(accountId, request.poolId), source: "default" as const }
    : (engine === "pi" ? resolveSubscriptionChoice(accountId, "pi", scope, usage) : undefined)
      ?? resolveSubscriptionChoice(accountId, preferred, scope, usage);
  // No relay pool: only the owner's choice for the cluster itself counts, never their general choice or the machine's sign-in.
  if (assistantCluster && (choice?.source !== "cluster" || choice.kind === "machine")) throw new Error(clusterSubscriptionMissing(db, assistantCluster));
  const pool = choice?.kind === "pool" ? choice.pool
    : !choice && usage === "automation" ? automationFallbackPool(engine === "pi" ? ["pi", preferred] : [preferred], scope) : undefined;
  // Nothing was chosen for this turn: a machine with no sign-in of its own still has its cluster's pool.
  if (!pool) return choice || assistantCluster ? undefined : memberPoolWithoutSignIn(db, local.id, engine, accountId);
  const profiles = poolCandidates(pool, preferred).filter((profile) => poolMemberCompatible(engine, profile.provider,true,Boolean(pool.preferredModels)));
  if (pool.preferredModels && profiles.length) {
    const candidates = pool.members.flatMap(({profileId}) => {
      const profile = profiles.find(profile => profile.id === profileId);
      return profile ? [{profileId, provider:profile.provider, label:profile.label, poolId:pool.id, profile}] : [];
    });
    return {id:pool.id, name:pool.name, nodeName:local.name, harnessId:engine, candidates,
      preferredModels:pool.preferredModels, fallbackModels:pool.fallbackModels, sameProviderOnly:false};
  }
  if (!profiles.length) return undefined;
  return { id: pool.id, name: pool.name, nodeName: local.name, harnessId: engine, fallbackModels: pool.fallbackModels, sameProviderOnly: engine === "claude" || engine === "kiro" || engine === "codex" || engine === "antigravity",
    candidates: profiles.map((profile) => ({ profileId: profile.id, provider: profile.provider, label: profile.label, poolId: pool.id, profile })) };
}
/**
 * Lets the turn's own agent and model title and classify the conversation when nobody has (conversation-naming.ts).
 * A side job after the turn has ended: whatever goes wrong in it is logged, and never fails or holds up the turn.
 */
function nameAfterTurn(connection: HarnessChatConnection): void {
  Promise.resolve().then(() => {
    const messages = connection.shared.session.messages;
    const request = messages.find((message) => message.role === "user" && message.source !== "runtime")?.text ?? "";
    const answer = [...messages].reverse().find((message) => message.role === "assistant" && message.source !== "runtime")?.text ?? "";
    const { provider, modelId } = connection.shared.session.settings();
    return nameConversationAfterTurn({
      projectId: connection.project.id, conversationId: connection.conversationId, cwd: connection.cwd, harnessId: connection.engine,
      provider, modelId, request, answer, labels: personalSettings().conversationLabels,
    });
  }).then((saved) => { if (saved) broadcastToProject(connection.project.id, { type: "sessionsChanged" }); })
    .catch((error) => console.warn("Conversation naming failed", chatErrorMessage(error)));
}

function resolveTurnSubscriptionPool(connection: HarnessChatConnection, queued: { settings?: QueuedSettings | null; automationProfile?: QueuedPrompt["automationProfile"]; author?: MessageAuthor },
  engine = queued.settings?.harnessId ?? connection.engine, provider = queued.settings?.provider ?? connection.shared.session.settings().provider): Promise<TurnSubscriptionPool | undefined> {
  return resolveSubscriptionPool({
    engine, provider,
    projectId: connection.project.id, workspaceId: connection.project.type!, conversationId: connection.conversationId,
    accountId: queued.automationProfile?.accountId ?? actingAccount()?.accountId ?? queued.author?.accountId ?? connection.author?.accountId,
    usage: queued.automationProfile ? "automation" : "interactive", fixedProfile: Boolean(queued.automationProfile?.profileId), poolId: queued.automationProfile?.poolId ?? queued.settings?.providerPoolId, preferredModels: queued.automationProfile?.preferredModels ?? queued.settings?.preferredModels,
  });
}
/** The pool a turn an update interrupted resumes on: the choice of the account it runs as (see recoverChat). */
export function resolveRecoverySubscriptionPool(shared: SharedHarnessSession, workspaceId: string, automation?: AutomationProfileContext): Promise<TurnSubscriptionPool | undefined> {
  return resolveSubscriptionPool({ engine: shared.engine, provider: shared.session.settings().provider, projectId: shared.projectId, workspaceId,
    conversationId: shared.conversationId, accountId: automation?.accountId ?? actingAccount()?.accountId, usage: automation ? "automation" : "interactive", fixedProfile: Boolean(automation?.profileId), poolId: automation?.poolId, preferredModels: automation?.preferredModels });
}

const POOL_CONTINUATION_PROMPT = "The subscription account this turn was running on reached its usage limit or lost its sign-in, so the turn moved to another account in the pool. Continue from where it stopped; do not repeat completed side effects.";

/**
 * A member on another provider runs another model (only Pi switches), which may not offer the turn's effort: Claude Opus 5.5
 * has no "off" and GPT-6.1 Sol has no "off" either. It runs at the nearest effort that model offers, the next higher one first.
 */
async function offeredReasoning(settings: HarnessModelSettings, initial: HarnessModelSettings): Promise<HarnessModelSettings> {
  if (settings.provider === initial.provider && settings.modelId === initial.modelId) return settings;
  const model = (await listHarnessModels("pi")).find((entry) => entry.provider === settings.provider && entry.id === settings.modelId);
  return model ? { ...settings, reasoning: nearestReasoning(model.thinkingLevels, settings.reasoning) } : settings;
}

/**
 * The models a switch to this member can pick. A Pi turn moving to a Codex member this node has no sign-in for
 * (a cluster pool's member held on another node) runs on that member's sign-in, so its models come from Pi's catalog.
 * fix: "No compatible default model for claude" on a Mac without a Claude sign-in (HomeMac, 2026-12-05).
 */
async function poolSwitchModels(engine: HarnessId, provider: ProfileProvider): Promise<HarnessModel[]> {
  const models = await listHarnessModels(engine);
  if (engine !== "pi" || provider === "pi" || models.some((model) => profileProviderForRuntime(model.provider) === provider)) return models;
  const { catalogProviderModels } = await import("../pi-service.js");
  return [...models, ...await catalogProviderModels(provider === "claude" ? "anthropic" : provider)];
}

/** Resolve the optional harness model in the destination profile's context, before any work starts. */
async function preparePoolSwitch(session: HarnessSession, pool: TurnSubscriptionPool, candidate: PoolProfileContext,
  initial: HarnessModelSettings, memberModels: Set<string> | undefined): Promise<HarnessModelSettings> {
  const engine = pool.harnessId;
  const models = (await poolSwitchModels(engine, candidate.provider)).filter((model) => !memberModels || memberModels.has(`${model.provider}/${model.id}`));
  if (!models.length) throw new PoolAttemptFailure("unavailable", false, `Pi profile ${candidate.label} has no model signed in on this node. No other account was used.`);
  const defaults = getSettings().conversationDefaults[engine];
  const settingsFor = (selected?: string) => {
    const settings = resolvePoolSwitchModel(candidate.provider, initial, selected, models, defaults);
    const model = models.find((model) => model.provider === settings.provider && model.id === settings.modelId)!;
    return { ...settings, reasoning: nearestReasoning(model.thinkingLevels, settings.reasoning) };
  };
  // A Pi member keeps the turn's model when it holds it and holds no configured fallback, instead of the conversation default.
  const holds = (key?: string) => Boolean(key) && models.some((model) => key === `${model.provider}/${model.id}` || key === model.id);
  const current = `${initial.provider}/${initial.modelId}`;
  const fallback = pool.fallbackModels[engine];
  const settings = settingsFor(memberModels && !holds(fallback) && holds(current) ? current : fallback);
  try {
    await session.configure(settings);
    await session.preflight();
    return settings;
  } catch (error) {
    // A model rejection may use the default, but auth/quota failures must still advance the pool.
    if (!(error instanceof Error) || !/model.*(?:not found|not available|unavailable|not supported|unsupported|invalid)|(?:unknown|invalid|unsupported) model/i.test(error.message)) throw error;
    const fallback = settingsFor();
    if (fallback.provider === settings.provider && fallback.modelId === settings.modelId) throw error;
    console.warn(`Pool model ${settings.provider}/${settings.modelId} rejected; using ${fallback.provider}/${fallback.modelId}`);
    await session.configure(fallback);
    await session.preflight();
    return fallback;
  }
}

/** The models a Pi profile member on this node is signed in to; other members, and one hosted elsewhere, are not limited here. */
async function localPiMemberModels(candidate: PoolProfileContext): Promise<Set<string> | undefined> {
  if (candidate.provider !== "pi" || candidate.poolOwnerNodeId && candidate.poolOwnerNodeId !== (await getClusterNode()).id) return undefined;
  const { localProviderProfile } = await import("../provider-profiles/store.js");
  const profile = candidate.profile ?? localProviderProfile(candidate.profileId);
  return profile ? (await import("../pi-service.js")).piProfileModelKeys(profile) : undefined;
}

async function preferPiProfilesWithModel(pool: TurnSubscriptionPool, { provider, modelId }: HarnessModelSettings): Promise<PoolProfileContext[]> {
  if (pool.harnessId !== "pi" || profileProviderForRuntime(provider) !== "pi") return pool.candidates;
  const matches = await Promise.all(pool.candidates.map(async (candidate) => (await localPiMemberModels(candidate))?.has(`${provider}/${modelId}`) ?? false));
  return [...pool.candidates.filter((_, i) => matches[i]), ...pool.candidates.filter((_, i) => !matches[i])];
}

/**
 * Runs one prompt on a subscription pool, member by member (see runPoolAttempts). A member taking
 * over mid-turn gets a continuation prompt instead of the original, which already ran.
 */
export async function promptOnSubscriptionPool(session: HarnessSession, pool: TurnSubscriptionPool, initial: HarnessModelSettings,
  settingsFor: (candidate: PoolProfileContext) => HarnessModelSettings, input: HarnessPrompt, announce: (candidate: PoolProfileContext) => void, options?: Pick<Parameters<typeof runOrderedPool>[4],"request"|"signal"|"change"|"report">): Promise<void> {
  if (pool.routedModels || pool.preferredModels) return runOrderedPool(session,pool,initial,input,{
    ...options, piModels:localPiMemberModels, continuation:POOL_CONTINUATION_PROMPT, announce
  });
  if (!session.checkpointPoolAttempt || !session.restorePoolAttempt) throw new Error("This harness cannot safely retry a subscription pool attempt");
  const candidates = await preferPiProfilesWithModel(pool, initial);
  let attempts = 0;
  await runPoolAttempts(candidates, profileProviderForRuntime(initial.provider, pool.harnessId), async (candidate, continuing) => {
    // A Pi profile runs only the providers it is signed in to: "Configure openai-codex in Pi profile zai" (Mac, 2026-12-09).
    const memberModels = pool.harnessId === "pi" ? await localPiMemberModels(candidate) : undefined;
    const switching = attempts++ > 0 || candidate.provider !== "pi" && candidate.provider !== profileProviderForRuntime(initial.provider, pool.harnessId)
      || memberModels !== undefined && !memberModels.has(`${initial.provider}/${initial.modelId}`);
    let started = false;
    const unsubscribe = session.subscribe((event) => {
      if (["textDelta", "thinkingDelta", "toolStart", "assistantFinal"].includes(String(event.type))) started = true;
    });
    try {
      announce(candidate);
      await withPoolProfile(candidate, async () => {
        let chosen: HarnessModelSettings;
        if (switching) chosen = await preparePoolSwitch(session, pool, candidate, initial, memberModels);
        else {
          chosen = await offeredReasoning(settingsFor(candidate), initial);
          await session.configure(chosen);
          await session.preflight();
        }
        // A Claude member limits each model on its own: one that is rate-limited before answering tries the member's next model.
        const ladder = candidate.provider === "claude"
          ? memberModelLadder(candidate.provider, chosen, await listHarnessModels(pool.harnessId), pool.fallbackModels[candidate.provider])
          : [chosen.modelId];
        // Only a member with another model to try needs a point to roll back to before its first answer.
        const checkpoint = ladder.length > 1 ? await session.checkpointPoolAttempt!() : undefined;
        await runOnModels(ladder, async (modelId) => {
          if (modelId !== chosen.modelId) {
            const model = (await listHarnessModels(pool.harnessId)).find((entry) => entry.id === modelId && (entry.provider === "anthropic" || entry.provider === "claude"))!;
            await session.configure({ ...chosen, provider: model.provider, modelId, reasoning: nearestReasoning(model.thinkingLevels, chosen.reasoning) });
            await session.preflight();
          }
          try { await session.prompt(continuing ? { text: POOL_CONTINUATION_PROMPT, beforeStart: input.beforeStart, onProcess: input.onProcess, onStarted: input.onStarted } : input); }
          catch (error) { throw classifyPoolAttemptFailure(error, started) ?? error; }
        }, () => session.restorePoolAttempt!(checkpoint!));
      });
    } catch (error) {
      const failure = classifyPoolAttemptFailure(error, started);
      if (failure) throw failure;
      throw error;
    } finally { unsubscribe(); }
  }, async () => {
    const checkpoint = await session.checkpointPoolAttempt!();
    return () => session.restorePoolAttempt!(checkpoint);
  }, pool.sameProviderOnly);
}

function announceConnection(connection: HarnessChatConnection, queueId: string, view: TurnConnectionView): void {
  connection.shared.turnConnection = view;
  publish(connection, { type: "turnConnection", queueId, ...view });
}
/** Names the sign-in a turn started without a queued prompt (an update recovery) runs on. */
export function announceSharedConnection(shared: SharedHarnessSession, view: TurnConnectionView): void {
  shared.turnConnection = view;
  for (const candidate of harnessChatConnections) if (candidate.shared === shared) send(candidate.socket, { type: "turnConnection", ...view });
}
/**
 * The sign-in a turn without a pool runs on, as the harness itself resolves it: the chosen or only
 * profile, or this machine's own sign-in when none applies. Shown under the message and on the reply.
 */
async function profileConnectionView(projectId: string, conversationId: string, engine: HarnessId, provider: string): Promise<TurnConnectionView | undefined> {
  // Only these harnesses run on Joint Bob profiles; any other keeps its own sign-in, unlabelled.
  if (engine !== "claude" && engine !== "pi" && engine !== "kiro" && engine !== "codex" && engine !== "antigravity") return undefined;
  const profile = await projectProviderProfile(projectId, conversationId, provider, engine);
  return { profile: { label: profile?.label ?? "this machine's sign-in" } };
}
/**
 * Names the agent and model the turn starts on now. The queued settings are already applied, and Bob Auto may since
 * have moved the turn to another agent whose sign-in has no pool; the queued agent's pool must not be looked up then.
 * fix: client report "Selected subscription pool requires pool-aware execution" (ilia-mac-2.local 2.367.1, 2026-12-10).
 */
async function announceTurnConnection(connection: HarnessChatConnection, queued: QueuedPrompt): Promise<void> {
  const view = await profileConnectionView(connection.project.id, connection.conversationId, connection.engine, connection.shared.session.settings().provider);
  if (view) announceConnection(connection, queued.id, view);
}
/** Names the profile an update recovery without a pool resumes on. */
export async function announceRecoveryConnection(shared: SharedHarnessSession): Promise<void> {
  const view = await profileConnectionView(shared.projectId, shared.conversationId, shared.engine, shared.session.settings().provider);
  if (view) announceSharedConnection(shared, view);
}

async function writable(connection: HarnessChatConnection): Promise<void> {
  if (flags.updatePreparing) throw new UpdatePreparingError("Joint Bob is restarting for an update; send this again once it reconnects");
  const local = await getClusterNode();
  const lock = await getProjectLock(connection.project.id);
  if (lock && lock.nodeId !== local.id) throw new Error(`Project is locked by ${lock.nodeName}`);
  if (connection.readOnly) throw new Error("This conversation is read-only");
  await requireLocalConversationOwner(connection.engine, connection.shared.session.id);
  const segments = await listConversationSegments(connection.project.id, connection.conversationId);
  const latest = segments.at(-1);
  if (latest && (latest.engine !== connection.engine || latest.sessionId !== connection.shared.session.id)) throw new Error("Conversation has continued in a newer segment");
}

export function refreshHarnessPromptQueue(connection: HarnessChatConnection): void {
  // Starting is still durable and unclaimed. Reconnecting clients need its text
  // until onStarted transfers the queued bubble into history.
  const prompts = listQueuedPrompts(queueKey(connection)).filter((prompt) => !prompt.systemEventId);
  publish(connection, { type: "queuedPrompts", ...(promptQueuePaused(queueKey(connection)) ? {pauseReason:queuePauseReason(queueKey(connection))} : {}), prompts: prompts.map((prompt) => {
    const starting = startingIds.has(prompt.id);
    // A reply the responder wrote keeps its badge, and no name, for a browser that connects while it waits.
    const auto = autoReplyOf(connection.project.id, connection.conversationId, prompt.promptText);
    return { id: prompt.id, text: prompt.displayText, displayText: prompt.displayText, timestamp: prompt.createdAt, ...authorShown(connection, prompt), ...(auto ? { auto } : {}), scheduled: isScheduledPromptText(prompt.promptText), starting, uncertain: !starting && prompt.dispatchState === "starting", revision: prompt.revision, editableText: prompt.messageText ?? prompt.displayText, settings: prompt.settings, attachments: attachmentList(prompt) };
  }) });
  publish(connection, { type: "queueUpdate", pending: prompts.length });
}

function serializeMutation(connection: HarnessChatConnection, action: () => Promise<void>): Promise<void> {
  const key = queueKey(connection);
  const previous = mutations.get(key) ?? Promise.resolve();
  const next = previous.then(action, action);
  mutations.set(key, next);
  return next.finally(() => { if (mutations.get(key) === next) mutations.delete(key); });
}

function editedPrompt(queued: QueuedPrompt, message: string): { promptText: string; displayText: string } {
  if (queued.messageText !== null) return { promptText: [message, queued.promptSuffix].filter(Boolean).join("\n\n"), displayText: [message, queued.displaySuffix].filter(Boolean).join("\n\n") };
  const indexes = ["Image attachments:\n", "File attachments:\n"].map((marker) => queued.promptText.lastIndexOf(marker)).filter((index) => index >= 0);
  const promptSuffix = indexes.length ? queued.promptText.slice(Math.min(...indexes)) : "";
  const displayIndex = queued.displayText.lastIndexOf("Attached: ");
  return { promptText: [message, promptSuffix].filter(Boolean).join("\n\n"), displayText: [message, displayIndex >= 0 ? queued.displayText.slice(displayIndex) : ""].filter(Boolean).join("\n\n") };
}

function attachmentCwd(connection: HarnessChatConnection): string {
  return conversationPrivacy(connection.conversationId) ? privateAttachmentCwd(connection.conversationId) : connection.cwd;
}

/** The queued prompt with the images and files pasted while editing it added to the ones it already had. */
async function editedPromptWithNewAttachments(connection: HarnessChatConnection, queued: QueuedPrompt, message: string, images: Array<{ name: string; mimeType: string; data: string }>, files: Array<{ name: string; mimeType: string; data: string }>) {
  const cwd = attachmentCwd(connection);
  const saved = (await persistTaskAttachments(cwd, images, files)).map((attachment) => ({ ...attachment, path: path.resolve(cwd, attachment.path) }));
  const imageMimeTypes = new Map(queued.images.map(({ path: imagePath, mimeType }) => [imagePath, mimeType]));
  // A stored attachment is named `<time>-<uuid>-<name>`; the prompt shows the name it was attached with.
  const kept = queued.attachmentPaths.map((attachmentPath) => ({ kind: imageMimeTypes.has(attachmentPath) ? "image" : "file", mimeType: imageMimeTypes.get(attachmentPath), name: path.basename(attachmentPath).replace(/^\d+-[0-9a-f-]{36}-/, ""), path: attachmentPath }));
  const all = [...kept, ...saved];
  const imageAttachments = all.filter((attachment) => attachment.kind === "image");
  const fileAttachments = all.filter((attachment) => attachment.kind === "file");
  if (imageAttachments.length > 4) throw new Error("Attach no more than 4 images.");
  if (fileAttachments.length > 6) throw new Error("Attach no more than 6 files.");
  const promptText = promptTextWithAttachments(message, imageAttachments, fileAttachments);
  const displaySuffix = `Attached: ${all.map(({ name }) => name).join(", ")}`;
  return {
    promptText, displayText: [message.trim(), displaySuffix].filter(Boolean).join("\n\n"), newPaths: saved.map(({ path: file }) => file),
    attachments: { promptSuffix: promptText.slice(message.trim().length).trim(), displaySuffix, attachmentPaths: all.map(({ path: file }) => file), images: imageAttachments.map(({ path: file, mimeType }) => ({ path: file, mimeType: mimeType! })) },
  };
}

function attachmentList(prompt: Pick<QueuedPrompt, "attachmentPaths" | "images">): Array<{ kind: "image" | "file"; name: string; path: string }> {
  const images = new Set(prompt.images.map(({ path: imagePath }) => imagePath));
  return prompt.attachmentPaths.map((attachmentPath) => ({ kind: images.has(attachmentPath) ? "image" : "file", name: path.basename(attachmentPath), path: attachmentPath }));
}

/**
 * Deletes a queued prompt's stored attachments by name from this node's attachment folders: the
 * conversation's folder and the project folder, where a prompt queued before a move into a worktree
 * keeps them. A replicated path is never unlinked as given.
 * fix: client "Queued attachment path is invalid" (ilia-mac-2.local 2.365.2, 2026-12-08).
 */
async function removeAttachments(connection: HarnessChatConnection, attachmentPaths: string[]): Promise<void> {
  const roots = [...new Set([attachmentCwd(connection), connection.project.path].map((folder) => path.resolve(folder, ".joint-bob-attachments")))];
  for (const stored of attachmentPaths) {
    if (path.basename(path.dirname(path.resolve(stored))) !== ".joint-bob-attachments") throw new Error("Queued attachment path is invalid");
    for (const root of roots) {
      try { await unlink(path.join(root, path.basename(stored))); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  }
}

async function enqueue(connection: HarnessChatConnection, message: string, images: Array<{ name: string; mimeType: string; data: string }>, files: Array<{ name: string; mimeType: string; data: string }>, requestId?: string, settings?: QueuedSettings | null, scheduledAutoRespond?: AutoRespondConfig): Promise<void> {
  if (!message.trim() && !images.length && !files.length) throw new Error("Prompt cannot be empty");
  await writable(connection);
  // Automated delivery must not undo a person's Stop.
  if (!scheduledAutoRespond && !connection.automationProfile && !isScheduledPromptText(message)) {
    await resumePromptQueue(connection);
    // The person may have just fixed what stopped a background completion: try it now, not after the wait.
    heldCompletions.delete(queueKey(connection));
  }
  if (!scheduledAutoRespond) await resetAutoRespondCount(connection.project.id, connection.conversationId);
  if (!scheduledAutoRespond && !connection.automationProfile && !isScheduledPromptText(message)) forgetGatewayContinue(queueKey(connection));
  if (!scheduledAutoRespond && connection.author && !connection.automationProfile) await releaseCompletionCheck(connection);
  if (settings && !settings.providerPoolId && !settings.preferredModels?.length) await (await getHarnessRuntime(selectedHarness(settings))).validateSettings(runtimeSettings(settings));
  const cwd = attachmentCwd(connection);
  const saved = await persistTaskAttachments(cwd, images, files);
  const absolute = saved.map((attachment) => ({ ...attachment, path: path.resolve(cwd, attachment.path) }));
  const imageAttachments = absolute.filter((attachment) => attachment.kind === "image");
  const fileAttachments = absolute.filter((attachment) => attachment.kind === "file");
  const promptText = [promptTextWithAttachments(message, imageAttachments, fileAttachments), scheduledAutoRespond ? automationRunInstruction(scheduledAutoRespond) : ""].filter(Boolean).join("\n\n");
  const suffix = absolute.length ? `Attached: ${absolute.map(({ name }) => name).join(", ")}` : "";
  const displayText = [message.trim(), suffix].filter(Boolean).join("\n\n");
  const queued = enqueuePrompt(queueKey(connection), promptText, displayText, { bypassGuardian: connection.bypassGuardian, automationProfile: connection.automationProfile, scheduledAutoRespond, requestId, author: connection.author, messageText: message, promptSuffix: promptText.slice(message.trim().length).trim(), displaySuffix: suffix, attachmentPaths: absolute.map(({ path: file }) => file), images: imageAttachments.map(({ path: file, mimeType }) => ({ path: file, mimeType })), settings: settings === undefined ? null : settings });
  markHarnessInput(connection.shared);
  // The progress bar shows once the message is accepted: its turn may wait in the queue.
  if (hasProjectAidlcConfig(connection.cwd)) {
    startAidlcProgress(connection.project.id, connection.conversationId, connection.cwd, message);
    pushAidlcProgress(connection.shared);
  }
  // Wake the drain only after the new message exists, or it can restart the same check.
  if (!scheduledAutoRespond) autoDecisions.get(queueKey(connection))?.controller.abort("person-typed");
  // A person's first message in a new conversation puts it under system control when their default in Bob's settings says so.
  if (connection.author && !connection.automationProfile && !scheduledAutoRespond && !connection.shared.session.messages.length) {
    const controlled = await applySystemControlDefault(connection.project.id, connection.conversationId, conversationModel(connection), connection.author);
    if (controlled) publishAutoRespond(connection, controlled);
  }
  publish(connection, { type: "userMessage", text: displayText, timestamp: queued.createdAt, ...authorShown(connection, queued), scheduled: isScheduledPromptText(message), queued: true, requestId: queued.requestId, queueId: queued.id, revision: queued.revision, editableText: queued.messageText, settings: queued.settings, attachments: absolute.map(({ kind, name, path: attachmentPath }) => ({ kind, name, path: attachmentPath })) });
  refreshHarnessPromptQueue(connection);
  void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
  await startQueuedPastBackgroundTasks(connection);
}

async function applyQueuedSettings(connection: HarnessChatConnection, settings: QueuedSettings, poolActive = false): Promise<void> {
  const target = selectedHarness(settings);
  const runtime = await getHarnessRuntime(target);
  if (!poolActive) await runtime.validateSettings(runtimeSettings(settings));
  const readiness = await runtime.readiness(connection.cwd);
  if (readiness.length) throw new Error(readiness.join("\n"));
  if (target !== connection.engine) await switchHarness(connection, target, true);
  if (poolActive) return;
  await connection.shared.session.configure(runtimeSettings(settings));
  if (settings.enabledTools !== undefined || settings.claudeTools) await connection.shared.session.setTools(runtimeSettings(settings).enabledTools ?? []);
}

function routingClassifierInput(connection: HarnessChatConnection, queued: QueuedPrompt, messageLimit: number): string {
  const messages = connection.shared.session.messages
    .filter((message) => (message.role === "user" || message.role === "assistant") && message.text.trim())
    .map((message) => ({ role: message.role, text: message.text.trim() }));
  messages.push({ role: "user", text: (queued.messageText || queued.promptText).trim() });
  return messages.slice(-messageLimit).map((message) => `${message.role === "user" ? "User" : "Assistant"}:\n${message.text}`).join("\n\n");
}

/**
 * Puts a routed model in place. A pool switches models only inside a member's signed-in attempt, so
 * with a pool the routed model becomes the conversation's saved settings, which the pool turn starts from.
 */
async function applyRoutedSettings(connection: HarnessChatConnection, settings: HarnessModelSettings, poolActive: boolean): Promise<void> {
  await (await getHarnessRuntime(connection.engine)).validateSettings(settings);
  if (poolActive) {
    recordQueueSettings(queueKey(connection), queuedSettingsSchema.parse({ ...currentSettings(connection), ...settings }));
    return;
  }
  await connection.shared.session.configure(settings);
  recordQueueSettings(queueKey(connection), currentSettings(connection));
}

type AutomaticModel = HarnessModel & { harness: HarnessId; billing: "subscription" | "api"; pool?: TurnSubscriptionPool };

async function automaticCatalogue(connection: HarnessChatConnection, id: HarnessId, provider: string, entirePiProfile: boolean): Promise<AutomaticModel[]> {
  const { project: { id: projectId }, conversationId } = connection;
  if (id === "pi") {
    const profile = await projectProviderProfile(projectId, conversationId, provider, id);
    return profile ? (await (await import("../pi-service.js")).piProfileRoutingModels(profile, entirePiProfile ? undefined : provider)).map(model => ({ ...model, harness: id })) : [];
  }
  if (id === "codex" || id === "claude" || id === "kiro" || id === "antigravity") {
    return (await nativeSubscriptionModels(id, projectId, conversationId)).map(model => ({ ...model, harness: id }));
  }
  return [];
}

async function automaticPoolCatalogue(connection: HarnessChatConnection, pool: TurnSubscriptionPool, provider: string, localId: string, entirePiProfile: boolean) {
  const { harnessId: id } = pool;
  const members = pool.candidates.filter(member => (!member.poolOwnerNodeId || member.poolOwnerNodeId === localId || id === "claude" && member.provider === "claude")
    && (entirePiProfile ? member.provider === "pi"
      : member.provider === profileProviderForRuntime(provider, id) || id === "pi" && member.provider === "pi"));
  const catalogues = await Promise.allSettled(members.map(member => withPoolProfile(member, () =>
    automaticCatalogue(connection, id, entirePiProfile ? member.provider : provider, entirePiProfile))));
  const offered = new Map<string, AutomaticModel>();
  for (const [index, catalogue] of catalogues.entries()) {
    if (catalogue.status === "rejected") {
      // Without this line a turn whose members all fail only says "no candidate available".
      console.warn(`Routing catalogue unavailable for ${id} pool member ${members[index].profileId}`, chatErrorMessage(catalogue.reason));
      continue;
    }
    for (const model of catalogue.value) {
      const key = JSON.stringify([model.provider, model.id, model.resolvedModelId, model.billing]);
      const entry = offered.get(key);
      if (entry) entry.pool!.candidates.push(members[index]);
      else offered.set(key, { ...model, pool: { ...pool, candidates: [members[index]] } });
    }
  }
  return [...offered.values()];
}

async function automaticModelPool(connection: HarnessChatConnection, queued: QueuedPrompt, scope: RoutingScope | null): Promise<AutomaticModel[]> {
  const local = await getClusterNode();
  const mandatory = resolveClusterSubscriptionPools(await clusterV2Database(), local.id, connection.project.id);
  const selectedPool = queued.automationProfile?.poolId;
  const groups = await Promise.all(listHarnesses().filter(adapter => adapter.runtime && adapter.models && (scope === "all" || adapter.id === connection.engine)).map(async ({ id, configuration }) => {
    const entirePiProfile = id === "pi" && Boolean(selectedPool || mandatory.length);
    const providers = entirePiProfile ? ["pi"] : id === "pi" ? ["zai"] : configuration?.fixedProvider ? [configuration.fixedProvider] : [];
    const catalogues = await Promise.all(providers.map(async (provider): Promise<AutomaticModel[]> => {
      try {
        const pool = await resolveTurnSubscriptionPool(connection, queued, id, provider);
        if (selectedPool && pool?.id !== selectedPool || mandatory.length && !mandatory.some(entry => entry.poolId === pool?.id)) return [];
        return pool ? await automaticPoolCatalogue(connection, pool, provider, local.id, entirePiProfile)
          : await automaticCatalogue(connection, id, provider, false);
      } catch (error) {
        console.warn(`Routing catalogue unavailable for ${id}/${provider}`, error instanceof Error ? error.name : "unknown error");
        return [];
      }
    }));
    return catalogues.flat();
  }));
  return groups.flat();
}

async function preserveDisabledTools(source: HarnessSession, target: HarnessSession): Promise<void> {
  const disabled = new Set(source.tools().filter(tool => !tool.active).map(tool => tool.name.toLowerCase()));
  if (!disabled.size) return;
  const tools = target.tools();
  if ([...disabled].some(name => !tools.some(tool => tool.name.toLowerCase() === name))) {
    throw new PoolAttemptFailure("unavailable", false, "The destination agent cannot preserve this conversation's tool restrictions");
  }
  await target.setTools(tools.filter(tool => tool.active && !disabled.has(tool.name.toLowerCase())).map(tool => tool.name));
}

type RankedAutomaticModel = AutomaticModel & { index: number; thinkingLevel?: string };
type PromptRouting = { pool?: TurnSubscriptionPool; pinned: boolean; automatic: boolean; directFallbacks?: RankedAutomaticModel[]; unavailable?: string };

function rankPromptModels(connection: HarnessChatConnection, models: AutomaticModel[], level: number, defaults: ReturnType<typeof readRoutingDefaults>, unclassified: boolean, keepCurrent = false): RankedAutomaticModel[] {
  const current = connection.shared.session.settings();
  const continuing = connection.shared.session.messages.length > 0 || Boolean(connection.handoffContext);
  const ranked = rankAutomaticModels(defaults, String(level), models, continuing ? { harness: connection.engine, ...current } : null);
  if (unclassified) ranked.sort((left, right) => Number(left.billing === "api") - Number(right.billing === "api"));
  // A model every member of its pool has used up (its quota stamp in model_health) goes last. Picked first, it moved the
  // conversation to its agent only for the pool to skip it as "limited" and move it again to the next model's agent.
  // fix: GLM-5.4 hit Z.ai's weekly limit (429, code 1310) and Bob Auto kept choosing it (Contigos, 2026-12-15).
  const spent = (model: AutomaticModel) => Boolean(model.pool?.candidates.length) && model.pool!.candidates
    .every(member => limitUntil(member.profileId, { provider: model.provider, modelId: model.id }) > Date.now());
  ranked.sort((left, right) => Number(spent(left)) - Number(spent(right)));
  const currentIndex = keepCurrent ? ranked.findIndex(model =>
    !spent(model) && model.harness === connection.engine && model.provider === current.provider && model.id === current.modelId) : -1;
  if (currentIndex >= 0) {
    const [model] = ranked.splice(currentIndex, 1);
    ranked.unshift({ ...model, thinkingLevel: current.reasoning });
  }
  return ranked.map((model, index) => ({ ...model, index }));
}

async function applyAutomaticModel(connection: HarnessChatConnection, ranked: RankedAutomaticModel[]) {
  const session = connection.shared.session;
  for (const [position, pick] of ranked.entries()) {
    if (promptQueuePaused(queueKey(connection))) return null;
    const current = session.settings();
    const sameModel = pick.harness === connection.engine && pick.provider === current.provider && pick.id === current.modelId;
    const effort = nearestReasoning(pick.thinkingLevels, pick.thinkingLevel ?? current.reasoning);
    const reasoning = pick.thinkingLevels.includes(effort) ? effort : pick.thinkingLevels[0];
    const settings = { provider: pick.provider, modelId: pick.id, reasoning };
    const previousEngine = connection.engine;
    try {
      if (pick.harness !== connection.engine) {
        if (!pick.pool) await (await getHarnessRuntime(pick.harness)).validateSettings(settings);
        await switchHarness(connection, pick.harness, true, async (target) => {
          await preserveDisabledTools(session, target);
          if (pick.pool) return;
          await target.configure({ ...target.settings(), ...settings });
          await target.preflight();
        });
        recordQueueSettings(queueKey(connection), queuedSettingsSchema.parse({ ...currentSettings(connection), ...settings }));
      } else if (pick.pool) {
        recordQueueSettings(queueKey(connection), queuedSettingsSchema.parse({ ...currentSettings(connection), ...settings }));
      } else {
        if (!sameModel || current.reasoning !== reasoning) {
          await (await getHarnessRuntime(connection.engine)).validateSettings(settings);
          await session.configure({ ...current, ...settings });
        }
        await session.preflight();
        recordQueueSettings(queueKey(connection), currentSettings(connection));
      }
      const { index, pool } = pick;
      if (!pool) return { settings, index, directFallbacks: ranked.slice(position + 1).filter(model => !model.pool) };
      const routedModels = ranked.slice(position).flatMap(model => model.pool?.id === pool.id ? [{
        provider: model.provider, modelId: model.id, harnessId: model.harness, candidates: model.pool.candidates,
        thinkingLevel: model.thinkingLevel ?? current.reasoning,
        model: { provider: model.provider, id: model.id, thinkingLevels: model.thinkingLevels },
      }] : []);
      return { settings, index, pool: { ...pool, routedModels } };
    } catch (error) {
      if (connection.engine !== previousEngine) throw error;
      console.warn("Routed subscription model unavailable", error instanceof Error ? error.name : "unknown error");
    }
  }
  return null;
}

/** Named mappings still make explicit per-agent picks; Bob Auto ranks one authenticated pool. */
async function routePromptByDifficulty(connection: HarnessChatConnection, queued: QueuedPrompt, routing: PromptRouting): Promise<UsageDifficulty> {
  const pool = routing.pool;
  const poolActive = Boolean(pool);
  const base: UsageDifficulty = { turnId: queued.id, projectId: connection.project.id, conversationId: connection.conversationId, sessionId: connection.shared.session.id, engine: connection.engine, occurredAt: new Date().toISOString(), status: "not-classified", level: null, confidence: null, startedAt: null, endedAt: null };
  const result = (status: string, extra: Partial<UsageDifficulty> = {}): UsageDifficulty => ({ ...base, status, ...extra });
  // Team agents default to Auto mode (executionSettings === null). When a specific model is pinned,
  // queued.settings carries it and the manual check below skips difficulty routing automatically.
  if (queued.systemEventId) return result("internal");
  if (pool?.preferredModels?.length) return result("pool-order");
  const key = queueKey(connection);
  const state = readRoutingState(key);
  const automationScope = queued.settings ? undefined : queued.automationProfile?.routingScope;
  const scope = automationScope ?? state.scope;
  let policy: StoredRoutingConfig | null = null;
  try { policy = automationScope ? defaultRoutingConfig() : routingConfigForConversation(connection, scope); }
  catch (error) { console.warn("Routing configuration resolution failed", error instanceof Error ? error.message.slice(0, 200) : "unknown error"); }
  if (!policy && automationScope) throw new Error("Bob Auto configuration is unavailable");
  if (!policy || !automationScope && policy.id === DEFAULT_ROUTING_CONFIG_ID && !systemAiSettings().routing.enabled) return result("disabled");
  const ordinal = automationScope ? 1 : bumpRoutingPromptCount(key);
  // A configuration switch or an owner edit takes effect on the next user turn even
  // when the previous configuration had already consumed its evaluation point.
  const staleConfig = state.lastEvalOrdinal !== null && (state.configId !== policy.id || state.configRevision !== policy.revision);
  const due = Boolean(automationScope) || staleConfig || routingEvalDue(policy.policy, ordinal, state.lastEvalOrdinal);
  const configured = { configId: policy.id, configRevision: policy.revision, classifierId: policy.policy.classifierId };
  if (state.mode === "manual" && !automationScope) return result("manual", configured);
  if (queued.settings) {
    // A manual per-prompt model pick wins and consumes this evaluation point.
    if (due) recordRoutingEval(key, ordinal, policy);
    return result("manual", configured);
  }
  if (!due) return inheritedDifficulty(result("not-classified", configured), latestDifficultyForConversation(connection.project.id, connection.conversationId, policy.id, policy.revision));
  if (!automationScope) recordRoutingEval(key, ordinal, policy);
  const skip = (reason: string, status: string, level?: number, confidence?: number, extra: Partial<UsageDifficulty> = {}): UsageDifficulty => {
    publish(connection, { type: "promptRouted", queueId: queued.id, skipped: reason, ...(level !== undefined ? { level } : {}), ...(confidence !== undefined ? { confidence } : {}) });
    return result(status, { ...configured, reason, ...extra, level: status === "classified" ? level ?? null : null, confidence: confidence ?? null });
  };
  const harnessPolicy = policy.policy.harnesses[connection.engine];
  const automatic = scope === "all" || policy.id === DEFAULT_ROUTING_CONFIG_ID;
  if (automatic && routing.pinned) return result("manual", configured);
  routing.automatic = automatic;
  const defaults = automatic ? readRoutingDefaults() : null;
  const configuredOptions = defaults ? defaults.categories.map(({ level, description }) => ({ level: Number(level), description })) : Object.entries(harnessPolicy?.levels ?? {})
    .filter((entry): entry is [string, NonNullable<typeof entry[1]>] => Boolean(entry[1]))
    .map(([level, mapping]) => ({ level: Number(level), description: mapping.description }))
    .sort((left, right) => left.level - right.level);
  if (!configuredOptions.length) {
    publish(connection, { type: "promptRouted", queueId: queued.id, skipped: "no configured mapping", mapped: false });
    return result("unavailable", { ...configured, reason: "no configured mapping" });
  }
  const classifierId = policy.id === DEFAULT_ROUTING_CONFIG_ID ? systemAiSettings().decision.model : policy.policy.classifierId;
  if (classifierId !== "typesafe" && classifierId !== "laya" && classifierId !== "openai-decisions") return skip("unknown classifier", "unavailable");
  const decision = await classifyForRouting(classifierId, routingClassifierInput(connection, queued, policy.policy.contextMessages ?? 10), configuredOptions);
  const decided = { ...configured, classifierId, decisionSource: decision.source };
  const chooseAutomatic = async (level: number, confidence: number | null, reason?: string, status = "unavailable") => {
    const originalEngine = connection.engine;
    const original = connection.shared.session.settings();
    const models = await automaticModelPool(connection, queued, scope);
    const routed = await applyAutomaticModel(connection, rankPromptModels(connection, models, level, defaults!, Boolean(reason), Boolean(reason && !automationScope)));
    if (!routed) {
      const agent = getHarness(connection.engine).label;
      // An empty catalogue means no account answered: the project's sign-in, or this machine's own when it has none, is signed out.
      // fix: "no candidate available" on a Claude prompt in a shared-workspace project with no sign-in chosen (Mac, 2026-12-24).
      const signedOut = !models.length && scope !== "all"
        ? `: no ${agent} account is signed in for this project. Choose a ${agent} sign-in or pool for the project or its workspace in Settings, or sign in to ${agent} on this machine`
        : "";
      if (!promptQueuePaused(key)) routing.unavailable = queued.automationProfile?.poolId
        ? "The selected pool has no available model for Bob Auto"
        : `No authorized model is available for Bob Auto ${scope === "all" ? "on this machine" : `with ${agent} on this machine`}${signedOut}`;
      return skip("no candidate available", "unavailable", undefined, confidence ?? undefined, decided);
    }
    routing.pool = routed.pool;
    routing.directFallbacks = routed.directFallbacks;
    const { settings, index } = routed;
    const identity = { engine: connection.engine, sessionId: connection.shared.session.id, provider: settings.provider, modelId: settings.modelId, thinkingLevel: settings.reasoning, candidateIndex: index };
    const retained = !automationScope && originalEngine === connection.engine && original.provider === settings.provider && original.modelId === settings.modelId;
    publish(connection, { type: "promptRouted", queueId: queued.id,
      ...(reason ? { skipped: reason, ...(retained ? {} : { fallback: "authorized catalogue" }) } : { level, confidence }),
      mapped: true, classifierId, ...identity });
    return result(reason ? status : "classified", { ...decided, level: reason ? null : level, confidence, mapped: true, reason: reason ?? "routed", ...identity });
  };
  if (!decision.classification) return automatic ? chooseAutomatic(10, null, decision.reason) : skip(decision.reason, "unavailable", undefined, undefined, { ...decided, reason: decision.reason });
  const classification = decision.classification;
  const unsure = classification.confidence < policy.policy.confidenceThreshold;
  if (unsure || classification.abstained) {
    const reason = unsure ? "low confidence" : "no suitable mapping";
    const status = unsure ? "low-confidence" : "abstained";
    if (automatic) return chooseAutomatic(10, classification.confidence, reason, status);
    const fallback = getSettings().conversationDefaults[connection.engine];
    const settings = fallback ? { provider: fallback.provider, modelId: fallback.modelId, reasoning: fallback.thinkingLevel } : null;
    if (settings) {
      try {
        await applyRoutedSettings(connection, settings, poolActive);
        publish(connection, { type: "promptRouted", queueId: queued.id, skipped: reason, fallback: "harness default", level: classification.level, confidence: classification.confidence, provider: settings.provider, modelId: settings.modelId, thinkingLevel: settings.reasoning });
        return result(status, { ...decided, confidence: classification.confidence, reason });
      } catch (error) {
        console.warn("Harness default model unavailable", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
      }
    }
    return skip(reason, status, unsure ? classification.level : undefined, classification.confidence, { ...decided, reason });
  }
  if (defaults) return chooseAutomatic(classification.level, classification.confidence);
  const mapping = harnessPolicy?.levels[String(classification.level)] ?? null;
  if (!mapping) {
    publish(connection, { type: "promptRouted", queueId: queued.id, level: classification.level, confidence: classification.confidence, mapped: false });
    return result("classified", { ...decided, level: classification.level, confidence: classification.confidence, mapped: false, reason: "level not mapped" });
  }
  // With a pool, its members, not this node's billing, decide which providers run.
  const candidates = [mapping, ...(mapping.fallbacks ?? [])];
  const ordered = pool ? poolHeldFirst(connection, pool, candidates) : subscriptionFirst(connection.engine, candidates);
  const routed = await applyFirstAvailableCandidate(connection, ordered, poolActive);
  if (!routed) return skip("no candidate available", "unavailable", undefined, classification.confidence, { ...decided, level: classification.level, reason: "no candidate available" });
  const { settings, index } = routed;
  publish(connection, { type: "promptRouted", queueId: queued.id, level: classification.level, confidence: classification.confidence, mapped: true, provider: settings.provider, modelId: settings.modelId, thinkingLevel: settings.reasoning, classifierId, candidateIndex: index });
  return result("classified", { ...decided, level: classification.level, confidence: classification.confidence, mapped: true, reason: "routed", candidateIndex: index, provider: settings.provider, modelId: settings.modelId, thinkingLevel: settings.reasoning });
}

const ROUTING_MODEL_CACHE_MS = 10 * 60_000;
const routingModelCache = new Map<string, { at: number; models: Promise<Set<string> | null> }>();

/** "provider\0model" pairs the harness lists here, cached because Kiro spawns its CLI to list.
    null when the harness cannot list: routing then relies on validateSettings alone. */
function routingModelsHere(engine: string): Promise<Set<string> | null> {
  const cached = routingModelCache.get(engine);
  if (cached && Date.now() - cached.at < ROUTING_MODEL_CACHE_MS) return cached.models;
  const models = listHarnessModels(engine as HarnessId)
    .then((list) => new Set(list.map((model) => `${model.provider}\0${model.id}`)))
    .catch(() => null);
  routingModelCache.set(engine, { at: Date.now(), models });
  return models;
}

/** The configured order, with providers no pool member holds last: the pool would replace such a model before the turn starts. */
function poolHeldFirst(connection: HarnessChatConnection, pool: TurnSubscriptionPool, candidates: RoutingCandidate[]): RoutingCandidate[] {
  const members = new Set<string | undefined>(pool.candidates.map((member) => member.provider));
  const held = (candidate: RoutingCandidate) => members.has(profileProviderForRuntime(
    candidate.provider ?? getHarness(connection.engine).configuration?.fixedProvider ?? connection.shared.session.settings().provider, connection.engine));
  return [...candidates.filter(held), ...candidates.filter((candidate) => !held(candidate))];
}

/** Applies the first candidate this machine can run, in the configured (cheapest first) order. */
async function applyFirstAvailableCandidate(connection: HarnessChatConnection, candidates: RoutingCandidate[], poolActive: boolean): Promise<{ settings: HarnessModelSettings; index: number } | null> {
  const listed = poolActive ? null : await routingModelsHere(connection.engine);
  for (const [index, candidate] of candidates.entries()) {
    const settings = {
      provider: candidate.provider ?? getHarness(connection.engine).configuration?.fixedProvider ?? connection.shared.session.settings().provider,
      modelId: candidate.modelId,
      reasoning: candidate.thinkingLevel,
    };
    if (!automaticRoutingModelAllowed(settings.provider, settings.modelId, connection.engine)) continue;
    if (!routingCandidateListed(listed, settings.provider, settings.modelId)) continue;
    try {
      await applyRoutedSettings(connection, settings, poolActive);
      return { settings, index };
    } catch (error) {
      console.warn("Routed model unavailable", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
    }
  }
  return null;
}

function poolCandidateSettings(connection: HarnessChatConnection, pool: TurnSubscriptionPool, candidate: PoolProfileContext, initial: HarnessModelSettings, difficulty: UsageDifficulty): HarnessModelSettings {
  const policy = difficulty.level === null ? null : activeRoutingConfig(routingConfigDatabase(), conversationOwner(connection));
  const level = policy?.id === DEFAULT_ROUTING_CONFIG_ID ? null : policy?.policy.harnesses.pi?.levels[String(difficulty.level)] ?? null;
  // A pool never leaves its members' providers: take the cheapest configured candidate on this member's provider.
  const configured = level ? [level, ...(level.fallbacks ?? [])].find((item) => item.provider === candidate.provider) ?? level : null;
  const mapping = configured ? { provider: configured.provider ?? getHarness(connection.engine).configuration?.fixedProvider ?? initial.provider,
    modelId: configured.modelId, reasoning: configured.thinkingLevel } : undefined;
  return resolvePoolModelSettings(connection.engine, candidate.provider, initial, mapping, pool.fallbackModels[candidate.provider]);
}

/** A failed fetch must not block the conversation; the turn runs on the HEAD this node has. */
async function catchUpProjectGit(connection: HarnessChatConnection): Promise<void> {
  try {
    await catchUpGitHead(connection.cwd, genericSecretEnvironment(connection.project.id));
  } catch (error) {
    console.warn("Git catch-up before turn failed", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
  }
}

/**
 * Who a person's turn runs as here. A person of this node (its admin or a member, writing here
 * or through a twin) runs as themselves, with their own subscription choice. A person of another
 * node (`homeNodeId` set: a teammate their own machine relays, or a visitor) has no subscription
 * choice here and cannot make one, so in a project shared with them the turn runs in its owner's
 * environment: what this node agreed to when it let other nodes run here (Settings → Node).
 */
function turnActor(connection: Pick<HarnessChatConnection, "project">, author: MessageAuthor | undefined): ActingAccount | undefined {
  if (!author) return undefined;
  return ownerAsActor(author.homeNodeId ? conversationOwner(connection) : author.accountId);
}

/**
 * Who a queued message is recorded under. Bob's own messages and the responder's are queued under the person they act for,
 * which gives the turn that person's access, but the person did not write them: they name no author, so they neither show
 * the person's name nor make the conversation one of theirs ("Mine").
 */
function promptWriter(connection: HarnessChatConnection, queued: QueuedPrompt): MessageAuthor | undefined {
  if (!queued.author || isBobsOwnPrompt(queued.promptText)) return undefined;
  return autoReplyOf(connection.project.id, connection.conversationId, queued.promptText) ? undefined : queued.author;
}

/** The author a browser is given for a queued message: the one it will be recorded under. */
function authorShown(connection: HarnessChatConnection, queued: QueuedPrompt): { author?: MessageAuthor } {
  const author = promptWriter(connection, queued);
  return author ? { author } : {};
}

async function dispatch(connection: HarnessChatConnection, queued: QueuedPrompt & { createdAt?: string }): Promise<void> {
  return withPromptProfile(connection, queued, () => withGuardianBypass(connection.project.id, connection.conversationId,
    queued.bypassGuardian === true, () => dispatchWithProfile(connection, queued)));
}

async function dispatchWithProfile(connection: HarnessChatConnection, queued: QueuedPrompt & { createdAt?: string }): Promise<void> {
  if (queued.dispatchState === "starting" || startingIds.has(queued.id)) throw new Error("Queued prompt start is uncertain; edit or cancel it before retrying");
  await ensureCurrentSession(connection);
  const shared = connection.shared;
  const previousInternalTurn = shared.internalTurn;
  shared.internalTurn = Boolean(queued.systemEventId && !queued.waitResult);
  shared.waitIdentity = { author: queued.author ?? connection.author, automationProfile: queued.automationProfile };
  shared.turnInFlight += 1;
  shared.turnAccountId = queued.automationProfile?.accountId ?? actingAccount()?.accountId ?? null;
  markHarnessInput(shared);
  const preparationStartedAt = new Date().toISOString();
  let enteredPrompt = false;
  let allocation: Awaited<ReturnType<typeof prepareConversationAllocation>> = null;
  const allocationOwner = queued.automationProfile?.accountId ?? actingAccount()?.accountId;
  const allocationMessageStart = shared.session.messages.length;
  let allocationCompleted = false;
  let allocationCost: number | null = null;
  let pool: TurnSubscriptionPool | undefined;
  let completed = false;
  let preparationDifficulty: UsageDifficulty | undefined;
  try {
    if (allocationOwner) await assertAllocationRecovery(connection, queued, allocationOwner, readRoutingState(queueKey(connection)).mode === "manual");
    let teamTurn: Awaited<ReturnType<typeof teamQueuedTurn>>;
    try {
      teamTurn = await teamQueuedTurn(connection.project.id, connection.conversationId, queued.requestId, queued.author?.accountId, queued.automationProfile?.accountId, queued.messageText);
    } catch (error) {
      if (!(error instanceof AssignmentStoppedError || error instanceof UnassignedTeamPromptError)) throw error;
      // The team work stopped while its prompt waited here (cancelled, or held after a restart with the group told to /retry),
      // or no team work issued the prompt at all (a person's own message, a wait result, a sign-in continuation).
      // The prompt is retired, never replayed, only its own waiter hears why, and the queue moves on. Failing the drain
      // instead broadcast the refusal, which ended every other team turn waiting in this conversation, and left the prompt
      // in place to refuse the next one the same way.
      // fix: "Team chief turn failed Error: Team assignment stopped without a result" (Contigos 2.366.37, 2026-12-09).
      // fix: "Team release_manager turn failed Error: Team conversation requires a live assignment" (Contigos 2.366.39, 2026-12-09).
      await writable(connection);
      claimQueuedPrompt(queued.id);
      publish(connection, { type: "promptFailed", queueId: queued.id, error: chatErrorMessage(error) });
      refreshHarnessPromptQueue(connection);
      return;
    }
    if (teamTurn && (queued.settings?.harnessId !== teamTurn.profile.executionSettings?.harnessId || queued.settings?.provider !== teamTurn.profile.executionSettings?.provider || queued.settings?.modelId !== teamTurn.profile.executionSettings?.modelId)) throw new Error('Team queue settings do not match the configured role');
    if (teamTurn && (queued.settings?.providerPoolId !== teamTurn.profile.executionSettings?.providerPoolId ||
      JSON.stringify(queued.settings?.preferredModels)!==JSON.stringify(teamTurn.profile.executionSettings?.preferredModels))) throw new Error("Team pool settings changed before dispatch");
    if (teamTurn && queued.scheduledAutoRespond) throw new Error('Team turns cannot enable automatic responses');
    pool = await resolveTurnSubscriptionPool(connection, queued);
    if (queued.settings && !pool?.preferredModels?.length) await applyQueuedSettings(connection, queued.settings, Boolean(pool));
    const routing: PromptRouting = { pool, pinned: Boolean(teamTurn || queued.automationProfile?.profileId || queued.automationProfile?.poolId && !queued.automationProfile.routingScope), automatic: false };
    const difficulty = await routePromptByDifficulty(connection, queued, routing);
    preparationDifficulty = difficulty;
    if (promptQueuePaused(queueKey(connection))) return;
    if (routing.unavailable) throw new ModelUnavailableError(routing.unavailable);
    pool = routing.pool;
    if (queued.automationProfile?.poolId && pool?.id !== queued.automationProfile.poolId) throw new Error("The selected automation pool cannot run this turn");
    if (queued.scheduledAutoRespond) {
      await writable(connection);
      const current = await getAutoRespond(connection.project.id, connection.conversationId);
      if (current?.sourcePromptId !== queued.id) {
        const accountId = queued.automationProfile?.accountId ?? null;
        if (!accountId && !queued.scheduledAutoRespond.completionCheck) throw new Error("Scheduled auto responder creator is missing");
        publishAutoRespond(connection, await enableAutoRespond(connection.project.id, connection.conversationId, queued.scheduledAutoRespond, queued.author ?? null, accountId, queued.id, queued.requestId ?? null, queued.bypassGuardian === true));
      }
    }
    if (!pool && !queued.systemEventId) await announceTurnConnection(connection, queued);
    if (allocationOwner && !pool && !teamTurn && !queued.systemEventId) {
      try {
        allocation = await prepareConversationAllocation(connection, queued, allocationOwner, routing.automatic || Boolean(queued.settings) || readRoutingState(queueKey(connection)).mode === "manual", async identity => {
          if (identity.harness !== connection.engine) throw new Error("Allocation cannot change harnesses");
          if (readRoutingState(queueKey(connection)).mode === "manual") throw new AllocationEvidenceUnavailable("Manual selection wins; allocation skipped");
          await applyRoutedSettings(connection, { provider: identity.provider, modelId: identity.modelId, reasoning: identity.reasoning }, false);
        });
        if (allocation) publish(connection, { type: "promptRouted", queueId: queued.id, skipped: allocation.notice, level: allocation.attempt.assessment.complexity, confidence: allocation.attempt.assessment.confidence });
      } catch (error) {
        if (!(error instanceof AllocationEvidenceUnavailable)) throw error;
        publish(connection, { type: "promptRouted", queueId: queued.id, skipped: error.message });
      }
    }
    await writable(connection);
    await catchUpProjectGit(connection);
    if (!pool && !routing.directFallbacks) await connection.shared.session.preflight();
    const link = queued.attachmentPaths.length ? remoteRunFor(connection.project.id, connection.shared.session.id)?.link : undefined;
    const attachments = await queuedAttachments([...new Set([attachmentCwd(connection), connection.project.path])], queued, getSettings().digestAttachments ? describeImage : undefined, link);
    await writable(connection);
    const latest = listQueuedPrompts(queueKey(connection)).find(({ id }) => id === queued.id);
    if (promptQueuePaused(queueKey(connection)) || !latest || latest.revision !== queued.revision || !beginQueuedPrompt(queued.id, queued.revision)) return;
    startingIds.add(queued.id);
    refreshHarnessPromptQueue(connection);
    enteredPrompt = true;
    promptStarted(connection.project.id, connection.conversationId, queued.requestId);
    let origin: string | undefined;
    let activeDifficulty: UsageDifficulty | undefined;
    let outcome: "completed" | "failed" = "failed";
    let claimed = false;
    let promptSent = false;
    pauseGatewayContinue(queueKey(connection));
    let checkpointProcess: HarnessPrompt["onProcess"];
    let observedProcess = false;
    let checkpointTool: (() => void) | undefined;
    let recoveryError: string | undefined;
    let recoverAssistantFrom: number | undefined;
    let stopWatchingAnswer: (() => void) | undefined;
    try {
      origin = (await getClusterNode()).id;
      const startedAt = new Date().toISOString();
      activeDifficulty = { ...difficulty, occurredAt: startedAt, startedAt, queuedAt: queued.createdAt ?? null, turnKind: isScheduledPromptText(queued.promptText) ? "scheduled" : "normal" };
      saveDifficulty(activeDifficulty, origin);
      // Once a second person writes, the agent sees who wrote each prompt.
      const writer = queued.systemEventId ? undefined : promptWriter(connection, queued);
      const authored = queued.systemEventId ? attachments.text : authoredPromptText(connection.project.id, connection.conversationId, attachments.text, writer);
      const assistantSettings = teamTurn?.profile ?? (queued.author && !queued.systemEventId
        ? await personalAssistantSettings(queued.author.accountId, connection.project.id, connection.engine, connection.shared.session.id)
        : undefined);
      const assistantAccountId = teamTurn?.profile.accountId ?? queued.author?.accountId;
      if (assistantSettings) {
        const available = connection.shared.session.tools();
        const active = available.filter(tool => tool.active).map(tool => tool.name);
        // Team members follow their live assistant policy directly, so toggling terminal/browser/MCP takes effect on the next turn.
        const baseline = teamTurn
          ? available.map(tool => tool.name)
          : await personalAssistantToolBaseline(assistantAccountId!, assistantSettings.id, connection.engine, connection.shared.session.id, active);
        // A topic's baseline may predate Joint Bob's own tools; they are always offered when the session has them.
        const builtIn = JOINT_BOB_AGENT_TOOL_NAMES.filter(name => !baseline.includes(name) && available.some(tool => tool.name === name));
        const allowed = filterPersonalAssistantTools([...baseline, ...builtIn], assistantSettings);
        if (teamTurn) {
          // A member brings everything it has; team work only adds the team tools.
          const coordinator = await (await import('../assistant-teams/store.js')).teamCoordinator(teamTurn.team);
          for (const name of TEAM_AGENT_TOOL_NAMES.filter(name => teamTurn.assignment.role === coordinator || name.startsWith('mcp__joint_bob__team_memory_'))) if (available.some(tool => tool.name === name) && !allowed.includes(name)) allowed.push(name);
        }
        if (allowed.length !== active.length || allowed.some(name => !active.includes(name))) await connection.shared.session.setTools(allowed);
        if (!assistantSettings.allowBrowser) revokeBrowserAgentTokens(connection.project.id, connection.conversationId);
      }
      const assistantContext = assistantSettings
        ? await personalAssistantContext(assistantAccountId!, connection.project.id, connection.engine, connection.shared.session.id)
        : "";
      const toolPolicy = assistantSettings ? `\n\nPersonal assistant tool policy: Browser access ${assistantSettings.allowBrowser ? "allowed" : "disabled"}; terminal access ${assistantSettings.allowTerminal ? "allowed" : "disabled"}; MCP servers ${assistantSettings.mcpServerNames === null ? "inherit the conversation's installed servers" : `allowlisted to ${assistantSettings.mcpServerNames.join(", ") || "none"}`}. Treat these as access restrictions, not preferences.` : "";
      const handoff = connection.handoffContext && !handoffDelivered.has(connection.shared) ? connection.handoffContext : "";
      if (handoff) handoffDelivered.add(connection.shared);
      const assistantPrefix = assistantContext ? `${assistantContext}${toolPolicy}\n\n` : "";
      const text = `${assistantPrefix}${handoff}${authored}`;
      const finishSilentReview = queued.requestId && (isScheduledPromptText(queued.promptText) || isSilentWebhookRequest(queued.requestId))
        ? await silentScheduledReview(connection.project, connection.engine, connection.shared.session.id, queued.requestId) : undefined;
      const promptInput = { text: queued.systemEventId ? internalTaskPrompt(queued.systemEventId, text, queued.waitResult) : text, images: attachments.images, beforeStart: async () => {
        if (allocationOwner) await assertAllocationRecovery(connection, queued, allocationOwner, readRoutingState(queueKey(connection)).mode === "manual", true);
        if (teamTurn) await teamQueuedTurn(connection.project.id, connection.conversationId, queued.requestId, queued.author?.accountId, queued.automationProfile?.accountId, queued.messageText);
        await beforeHarnessStart(connection);
        const { session, engine } = connection.shared;
        if (!checkpointProcess && !queued.systemEventId && !queued.bypassGuardian && (writer && !writer.homeNodeId || queued.automationProfile)) {
          const settings = session.settings();
          if (assistantSettings) recoverAssistantFrom = session.messages.length;
          checkpointProcess = await beginTurnRecovery({ id: queued.id, kind: "chat", engine, projectId: connection.project.id, cwd: connection.cwd, sessionId: session.id,
            sessionPath: session.file ?? (engine === "claude" ? claudeSessionFilePath(connection.cwd, session.id) : ""), queuedPrompts: [], model: null, effort: null,
            settings, accountId: connection.shared.turnAccountId, createdAt: new Date().toISOString(),
            checkpoint: { conversationId: connection.conversationId, requestId: queued.requestId, automationProfile: queued.automationProfile,
              ...(assistantSettings && assistantAccountId ? { assistant: { id: assistantSettings.id, accountId: assistantAccountId, team: Boolean(teamTurn), authorAccountId: queued.author?.accountId } } : {}) } });
          checkpointTool = await trackRecoveryTools(queued.id);
          await beforeHarnessStart(connection);
        } else if (checkpointProcess && (routing.directFallbacks || pool?.routedModels || pool?.preferredModels)) {
          const {moveTurnRecovery} = await import("../update-recovery.js");
          await moveTurnRecovery(queued.id, engine, session.id, session.file ?? "", session.settings());
          if (assistantSettings) recoverAssistantFrom = session.messages.length;
          await beforeHarnessStart(connection);
        }
        promptSent = true;
      }, onProcess: (pid: number, group?: boolean) => {
        observedProcess = true;
        checkpointProcess?.(pid, group);
      }, onStarted: () => {
        armAutoCompactAfterPrompt(connection.shared.session);
        if (claimed) return;
        claimed = claimQueuedPrompt(queued.id, currentSettings(connection));
        if (!claimed) throw new Error("Queued prompt was changed before start");
        if (writer) recordMessageAuthor(connection.project.id, connection.conversationId, authored, writer, origin!);
        connection.handoffContext = null;
        connection.shared.scheduledTurn = isScheduledPromptText(queued.promptText);
        if (!queued.systemEventId) publish(connection, { type: "promptStarted", queueId: queued.id, scheduled: connection.shared.scheduledTurn });
        refreshHarnessPromptQueue(connection);
      } };
      // The answer can come out while a message waits behind it; only background tasks hold the process then.
      const watchAnswer = (session: HarnessSession) => session.subscribe((event) => {
        if (event.type === "toolStart" && checkpointTool) { checkpointTool(); checkpointTool = undefined; }
        if (event.type === "status") void startQueuedPastBackgroundTasks(connection).catch(promptQueueFailed(connection));
      });
      stopWatchingAnswer = watchAnswer(connection.shared.session);
      const request = queued.requestId ?? queued.id;
      reliabilityDatabase().prepare("INSERT OR REPLACE INTO attempt_targets VALUES(?,?,?,?)")
        .run(request,connection.project.id,connection.conversationId,assistantSettings?.id ?? null);
      let remaining = routing.directFallbacks;
      const run = async () => {
        if (remaining) {
          const signal = drainStops.get(queueKey(connection))?.signal;
          for (;;) {
            try {
              await fixedPrompt(connection.shared.session, promptInput, request, signal, { tryNextModel: remaining.length > 0 });
              break;
            } catch (error) {
              if (claimed || !canTryAnotherModel(classifyPoolAttemptFailure(error, false))) throw error;
              signal?.throwIfAborted();
              const previous = connection.shared.session;
              const next = await applyAutomaticModel(connection, remaining);
              remaining = next?.directFallbacks ?? [];
              if (!next) throw error;
              const { session, engine } = connection.shared;
              if (session !== previous) {
                if (assistantSettings) await session.setTools(filterPersonalAssistantTools(session.tools().filter(tool => tool.active).map(tool => tool.name), assistantSettings));
                stopWatchingAnswer?.();
                stopWatchingAnswer = watchAnswer(session);
                handoffDelivered.add(connection.shared);
                promptInput.text = `${assistantPrefix}${connection.handoffContext ?? ""}${authored}`;
                await announceTurnConnection(connection, queued);
              }
              const { provider, modelId, reasoning: thinkingLevel } = next.settings;
              const identity = { engine, sessionId: session.id, provider, modelId, thinkingLevel, candidateIndex: next.index };
              activeDifficulty = { ...activeDifficulty!, ...identity };
              publish(connection, { type: "promptRouted", queueId: queued.id, skipped: "previous model failed", fallback: "authorized catalogue", mapped: true, ...identity });
            }
          }
          return;
        }
        if (!pool) await fixedPrompt(connection.shared.session,promptInput,request,drainStops.get(queueKey(connection))?.signal);
        else {
          const saved = queued.settings ?? readQueueSettings(queueKey(connection));
          // Settings saved while Pi still ran Claude name a model Pi now refuses; the turn starts from the model the session opened on instead.
          // fix: "Model unavailable in Pi: anthropic/claude-sonnet-5-5" on a Pi pool turn (Ido's Mac, 2026-12-09).
          const runnable = saved && selectedHarness(saved) === connection.engine && (connection.engine !== "pi" || piModelAllowed(saved.provider, saved.modelId));
          const initialSettings = runnable ? runtimeSettings(saved) : connection.shared.session.settings();
          await promptOnSubscriptionPool(connection.shared.session, {...pool,harnessId:connection.engine}, initialSettings,
            (candidate) => poolCandidateSettings(connection, pool!, candidate, initialSettings, difficulty), promptInput,
            (candidate) => { if (!queued.systemEventId) announceConnection(connection, queued.id, { pool: { name: pool!.name, nodeName: pool!.nodeName, clusterName: pool!.clusterName }, profile: { label: candidate.label } }); },
            {request, report: Boolean(teamTurn && !teamTurn.assignment.parentId), signal:drainStops.get(queueKey(connection))?.signal, change:async engine => {
              const previous = connection.shared.session;
              await switchHarness(connection, engine, true, pool?.routedModels ? target => preserveDisabledTools(previous, target) : undefined);
              const session = connection.shared.session;
              if (assistantSettings) await session.setTools(filterPersonalAssistantTools(session.tools().filter(t=>t.active).map(t=>t.name),assistantSettings));
              stopWatchingAnswer?.();
              stopWatchingAnswer = session.subscribe(event => {
                if (event.type === "toolStart" && checkpointTool) { checkpointTool(); checkpointTool = undefined; }
              });
              const context = connection.handoffContext && !handoffDelivered.has(connection.shared) ? connection.handoffContext : "";
              if (context) handoffDelivered.add(connection.shared);
              connection.handoffContext = null;
              return {session,context};
            }});
          recordQueueSettings(queueKey(connection), currentSettings(connection));
        }
      };
      if (queued.systemEventId || queued.bypassGuardian || teamTurn?.assignment.parentId) await run();
      else await retryDelivery(request,Boolean(queued.automationProfile && !teamTurn),Boolean(teamTurn),run,()=>flags.updatePreparing || promptQueuePaused(queueKey(connection)) || pausedDrains.has(queueKey(connection)));

      if (!claimed) throw new Error("Harness did not start the queued prompt");
      if (finishSilentReview) await finishSilentReview(connection.engine, connection.shared.session.id);
      outcome = "completed";
      completed = true;
      forgetGatewayContinue(queueKey(connection));
      if (!queued.systemEventId) nameAfterTurn(connection);
    } catch (error) {
      // Another turn (an update recovery, a compaction) started on the harness while this prompt was being
      // prepared. This one never reached it, so it stays queued and the drain starts it once that turn ends.
      // fix: "Prompt queue failed ... Claude session is busy" when an update recovery resumed first (homeserver, 2026-12-04).
      recoveryError = chatErrorMessage(error);
      if (checkpointProcess && error instanceof BudgetExceededError && !observedProcess && !claimed) {
        await discardBudgetRefusedRecovery(queued.id);
        checkpointProcess = undefined;
        promptSent = false;
      }
      const displaced = !promptSent && connection.shared.session.isBusy();
      // An automatic completion may have crossed the harness start boundary even
      // when transport failed before onStarted, so it is retired, never replayed.
      const recovering = promptSent && (await getAutoRespond(connection.project.id, connection.conversationId))?.status === "active";
      if (!claimed) {
        const exhausted = error instanceof PoolAttemptFailure && (pool || queued.automationProfile);
        if (!displaced && (queued.systemEventId || recovering || exhausted && !flags.updatePreparing && !promptQueuePaused(queueKey(connection)))) claimQueuedPrompt(queued.id);
        else resetQueuedPromptAttempt(queued.id);
      }
      if (!displaced && !pausedDrains.has(queueKey(connection)) && !promptQueuePaused(queueKey(connection))) {
        // An acknowledged or uncertain automatic turn is inspected, never replayed.
        const failure = recordTurnFailure(connection.engine, connection.shared.session.id, chatErrorMessage(error));
        if (!queued.systemEventId) publish(connection, { type: "promptFailed", queueId: queued.id, error: chatErrorMessage(error),
          turnFailure: { id: failure.id, engine: connection.engine, sessionId: connection.shared.session.id } });
        // A message Guardian withheld ends an automation run: pushing the run on would be pushing past the block.
        if (guardianRefused(error)) await stopWithheldRun(connection, chatErrorMessage(error));
        // Team, automation and auto-respond turns retry on their own.
        if (!teamTurn && !queued.automationProfile && (await getAutoRespond(connection.project.id, connection.conversationId))?.status !== "active") {
          scheduleGatewayContinue(queueKey(connection), chatErrorMessage(error), status => void serializeMutation(connection, () => continueAfterGatewayError(connection, queued, claimed, status))
            .catch(promptQueueFailed(connection)));
        }
        throw error;
      }
    } finally {
      stopWatchingAnswer?.();
      if (!queued.systemEventId) publish(connection,{type:"poolAttempts", queueId:queued.id, attempts:turnAttempts(queued.requestId ?? queued.id)});
      try {
        if (checkpointProcess && completed) {
          const messages = recoverAssistantFrom === undefined ? [] : connection.shared.session.messages.slice(recoverAssistantFrom);
          const answer = messages.filter(message => message.role === "assistant" && message.source !== "runtime").at(-1);
          await completeUpdateRecovery(queued.id, answer?.text ?? (recoverAssistantFrom !== undefined && teamTurn ? "" : undefined));
        }
        else if (checkpointProcess && (!flags.updatePreparing || promptQueuePaused(queueKey(connection)))) {
          await failUpdateRecovery(queued.id, recoveryError ?? "The turn stopped before completing");
        }
        if (activeDifficulty && origin) saveDifficulty({ ...activeDifficulty, endedAt: new Date().toISOString(), outcome }, origin);
        if (allocation && allocationOwner) {
          try {
            const answers = connection.shared.session.messages.slice(allocationMessageStart).filter(message => message.role === "assistant" && message.source !== "runtime");
            const identity = allocation.attempt.identity;
            const attributed = answers.length > 0 && answers.every(message => message.attribution && message.attribution.harnessId === identity.harness && message.attribution.provider === identity.provider && message.attribution.modelId === identity.modelId && message.attribution.reasoning === identity.reasoning);
            allocationCost = await completeAllocationAttempt(allocationOwner, connection.project, connection.cwd, connection.engine, connection.shared.session.id, queued.id, allocation.attempt, outcome === "failed", attributed);
            allocationCompleted = outcome === "completed";
          }
          catch { publish(connection, { type: "promptRouted", queueId: queued.id, skipped: "Allocation outcome could not be recorded; it will not be counted as success" }); }
        }
      } finally {
        startingIds.delete(queued.id);
        refreshHarnessPromptQueue(connection);
        promptEnded(connection.project.id, connection.conversationId, queued.requestId);
      }
    }
  } catch (error) {
    if (!enteredPrompt) {
      try {
        const endedAt = new Date().toISOString();
        saveDifficulty({ ...preparationDifficulty, turnId: queued.id, projectId: connection.project.id, conversationId: connection.conversationId,
          sessionId: connection.shared.session.id, engine: connection.engine, occurredAt: preparationStartedAt,
          status: "failed-preflight", level: null, confidence: preparationDifficulty?.confidence ?? null, queuedAt: queued.createdAt ?? null,
          startedAt: preparationStartedAt, endedAt, outcome: "failed",
          turnKind: isScheduledPromptText(queued.promptText) ? "scheduled" : "normal" }, (await getClusterNode()).id);
      } catch { /* Observability never replaces the original harness error. */ }
    }
    throw error;
  } finally {
    // switchHarness transfers the busy counter to the destination shared session.
    connection.shared.turnInFlight -= 1;
    if (!connection.shared.turnInFlight) { connection.shared.turnConnection = null; connection.shared.turnAccountId = null; }
    shared.internalTurn = previousInternalTurn;
    shared.waitIdentity = undefined;
    connection.shared.scheduledTurn = false;
    sendHarnessStatus(connection.shared);
    // Announced only once the turn has fully ended: a scheduled run removes its worktree on this
    // event and refuses while the session still counts as busy.
    if (completed && !queued.systemEventId) publish(connection, { type: "promptCompleted", queueId: queued.id });
    if (allocation && allocationOwner) {
      releaseAllocationAttempt(allocation.attempt);
      const unsafe = connection.shared.session.messages.slice(allocationMessageStart).some(message => message.isError);
      const busy = harnessSessionBusy(connection.shared);
      if (queued.requestId && allocationCost !== null && !busy && !unsafe && modelAllocationStore().recovery(allocationOwner, queued.requestId)) modelAllocationStore().finish(allocationOwner, queued.requestId, allocationCost);
      const pinned = Boolean(queued.settings) && !(queued.requestId && modelAllocationStore().recovery(allocationOwner, queued.requestId));
      if (allocationCompleted && !pinned && readRoutingState(queueKey(connection)).mode !== "manual" && !listQueuedPrompts(queueKey(connection)).length) {
        try {
          const recovery = await nextAllocationRecovery(allocationOwner, allocation.attempt, { writerActive: busy, pendingExternalOperation: unsafe });
          if (recovery) {
            if (readRoutingState(queueKey(connection)).mode === "manual" || listQueuedPrompts(queueKey(connection)).length || harnessSessionBusy(connection.shared)) modelAllocationStore().finish(allocationOwner, recovery.operationId, 0);
            else {
              enqueuePrompt(queueKey(connection), recovery.message, "Retry failed verification with a stronger model", { bypassGuardian: queued.bypassGuardian, automationProfile: queued.automationProfile, author: queued.author, requestId: recovery.operationId, messageText: recovery.message, promptSuffix: "", displaySuffix: "", attachmentPaths: [], images: [],
                settings: queuedSettingsSchema.parse({ ...currentSettings(connection), provider: recovery.identity.provider, modelId: recovery.identity.modelId, reasoning: recovery.identity.reasoning }) });
              refreshHarnessPromptQueue(connection);
            }
          }
        } catch { publish(connection, { type: "promptRouted", queueId: queued.id, skipped: "Recovery stopped: stronger evidence, available credentials, a stopped writer and remaining approved allowance are required. No uncertain attempt will be replayed." }); }
      }
    }
  }
}

function latestAssistantText(session: HarnessSession): string | undefined {
  return [...session.messages].reverse().find((message) => message.role === "assistant")?.text;
}

async function runGoalTurn(connection: HarnessChatConnection): Promise<boolean> {
  return withPromptProfile(connection, connection, () => runGoalTurnWithProfile(connection));
}

async function runGoalTurnWithProfile(connection: HarnessChatConnection): Promise<boolean> {
  const goal = await getConversationGoal(connection.project.id, connection.conversationId);
  if (goal?.status !== "active") return false;
  const local = await getClusterNode();
  await ensureCurrentSession(connection);
  connection.shared.turnInFlight += 1;
  connection.shared.turnAccountId = connection.automationProfile?.accountId ?? actingAccount()?.accountId ?? null;
  markHarnessInput(connection.shared);
  const startedAt = new Date().toISOString();
  const timing: UsageDifficulty = { turnId: randomUUID(), projectId: connection.project.id, conversationId: connection.conversationId, sessionId: connection.shared.session.id, engine: connection.engine, occurredAt: startedAt, status: "goal", level: null, confidence: null, startedAt, endedAt: null, turnKind: "goal" };
  saveDifficulty(timing, local.id);
  let outcome: "completed" | "failed" = "failed";
  try {
    await writable(connection);
    await catchUpProjectGit(connection);
    const pool = await resolveTurnSubscriptionPool(connection, connection);
    const session = connection.shared.session;
    const input = { text: goalPrompt(goal), beforeStart: () => beforeHarnessStart(connection), onStarted: () => armAutoCompactAfterPrompt(session) };
    if (!pool) {
      await session.preflight();
      await announceRecoveryConnection(connection.shared);
      await session.prompt(input);
    } else {
      const initial = session.settings();
      await promptOnSubscriptionPool(session, pool, initial,
        candidate => resolvePoolModelSettings(connection.engine, candidate.provider, initial, undefined, pool.fallbackModels[candidate.provider]), input,
        candidate => announceSharedConnection(connection.shared, { pool: { name: pool.name, nodeName: pool.nodeName, clusterName: pool.clusterName }, profile: { label: candidate.label } }));
    }
    const assistantText = latestAssistantText(connection.shared.session);
    if (assistantText === undefined) throw new Error("Goal turn ended without an assistant response");
    const updated = await recordConversationGoalResponse(connection.project.id, connection.conversationId, goal.createdAt, assistantText, local.id);
    publishGoal(connection, updated, updated?.status !== "active");
    outcome = "completed";
    return true;
  } catch (error) {
    if (error instanceof ConversationOwnershipError) throw error;
    const blocked = await blockConversationGoal(connection.project.id, connection.conversationId, goal.createdAt, `Harness turn failed: ${chatErrorMessage(error)}`, local.id);
    publishGoal(connection, blocked, blocked?.status === "blocked");
    throw error;
  } finally {
    saveDifficulty({ ...timing, endedAt: new Date().toISOString(), outcome }, local.id);
    connection.shared.turnInFlight -= 1;
    if (!connection.shared.turnInFlight) { connection.shared.turnConnection = null; connection.shared.turnAccountId = null; }
    sendHarnessStatus(connection.shared);
  }
}

function deferredAutoPrompt(prompt: QueuedPrompt, state: AutoRespondState): boolean {
  return state.status === "active" && state.sourcePromptId !== null && Boolean(prompt.scheduledAutoRespond) && prompt.id !== state.sourcePromptId;
}

/** Writes the next user message in the person's place, unless one is already waiting. */
async function queueAutoReply(connection: HarnessChatConnection, state: AutoRespondState, key: string, reply: string, reason: string, modelId: string): Promise<void> {
  const projectId = connection.project.id;
  if (listQueuedPrompts(queueKey(connection)).some(prompt => !deferredAutoPrompt(prompt, state))) return;
  const automationProfile = connection.automationProfile ?? (state.creatorAccountId ? { accountId: state.creatorAccountId, profileId: null, nodeId: (await getClusterNode()).id } : undefined);
  const queued = enqueuePrompt(queueKey(connection), reply, reply, { bypassGuardian: state.bypassGuardian, automationProfile, ...(state.enabledBy ? { author: state.enabledBy } : {}), messageText: reply, promptSuffix: "", displaySuffix: "", attachmentPaths: [], images: [], settings: null });
  markHarnessInput(connection.shared);
  await recordAutoReply(projectId, connection.conversationId, reply, modelId, reason);
  publish(connection, { type: "userMessage", text: reply, timestamp: queued.createdAt, queued: true, queueId: queued.id, revision: queued.revision, editableText: queued.messageText, settings: queued.settings, auto: { modelId, reason } });
  refreshHarnessPromptQueue(connection);
  publishAutoRespond(connection, await recordAutoResponse(projectId, connection.conversationId, state.revision, key));
}

async function turnOffAutoRespond(connection: HarnessChatConnection): Promise<void> {
  publishAutoRespond(connection, await disableAutoRespond(connection.project.id, connection.conversationId));
  broadcastToProject(connection.project.id, { type: "sessionsChanged" });
}

/** A person who writes into an automation run takes it over: its completion check steps aside. */
async function releaseCompletionCheck(connection: HarnessChatConnection): Promise<void> {
  const state = await getAutoRespond(connection.project.id, connection.conversationId);
  if (state?.status === "active" && state.completionCheck) await turnOffAutoRespond(connection);
}

/** Pushes an automation run on until its agent says the task is done. No model call. Returns true when it pushed. */
async function runCompletionCheck(connection: HarnessChatConnection, state: AutoRespondState, turns: AutoRespondTurn[], key: string): Promise<boolean> {
  const done = await sessionDoneOverrides();
  // A person who marked the conversation done closed the run: it is not pushed on.
  if (done[connection.conversationId] || done[connection.shared.session.id]) {
    await turnOffAutoRespond(connection);
    return false;
  }
  const decision = completionDecision(turns, state.responses);
  if (decision.decision === "push") {
    await queueAutoReply(connection, state, key, decision.reply, decision.reason, state.modelId);
    return true;
  }
  if (decision.decision === "give-up") await stopAutoRespondFor(connection, "limit", decision.reason);
  else await turnOffAutoRespond(connection);
  return false;
}

/** The smallest model of the responder's agent and provider here, or null when none is recognised or the agent lists none. */
async function smallestResponderModel(state: AutoRespondState): Promise<string | null> {
  // Cached: listing Kiro's models runs its command-line tool.
  const listed = await routingModelsHere(state.harnessId);
  if (!listed) return null;
  const prefix = `${state.provider}\0`;
  return smallestModel([...listed].filter((entry) => entry.startsWith(prefix)).map((entry) => entry.slice(prefix.length)));
}

/** The check holds the prompt queue, so a slow small model gives way to the responder quickly. */
const SMALL_MODEL_NUDGE_TIMEOUT_MS = 30_000;

/** The responder's agent on its smallest model, text only, as the judge when no decision model answers. */
function smallModelJudge(connection: HarnessChatConnection, state: AutoRespondState): NudgeJudge {
  return async (input) => {
    const modelId = await smallestResponderModel(state);
    if (!modelId) return null;
    const output = await runAutoResponder({
      projectId: connection.project.id, conversationId: connection.conversationId, cwd: connection.cwd, accountIds: connection.accountIds, creatorAccountId: state.creatorAccountId,
      config: { ...state, modelId, thinkingLevel: "off", useTools: false }, prompt: smallModelPrompt(input), signal: AbortSignal.timeout(SMALL_MODEL_NUDGE_TIMEOUT_MS), onStep: () => undefined,
    }).catch((error: unknown) => {
      console.warn(`Auto respond nudge check on ${modelId} failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
      return "";
    });
    const verdict = parseSmallModelAnswer(output);
    return verdict ? { nudge: verdict === "continue", by: modelId } : null;
  };
}

/**
 * A quick check before the responder: an agent that only stopped mid-work is nudged on at once. The decision model judges;
 * without one, or when it gives no answer, the responder's agent on its smallest model does. Returns who decided to nudge, or null.
 */
async function nudgeInstead(connection: HarnessChatConnection, state: AutoRespondState, turns: AutoRespondTurn[]): Promise<string | null> {
  const judges: NudgeJudge[] = [];
  try { judges.push(decisionModelJudge(await systemNudgeModel())); }
  catch (error) { console.warn(`Auto respond nudge check has no decision model: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`); }
  judges.push(smallModelJudge(connection, state));
  const verdict = await shouldNudge(turns, state.stopInstructions, judges);
  if (!verdict?.nudge) return null;
  // A person may have typed, pressed Stop or changed the settings while the judge answered.
  const latest = await getAutoRespond(connection.project.id, connection.conversationId);
  return latest?.status === "active" && latest.revision === state.revision && !harnessSessionBusy(connection.shared) ? verdict.by : null;
}

/** When the agent has stopped and auto respond is on, writes the next user message in its place. Returns true when it queued one. */
async function runAutoResponse(connection: HarnessChatConnection): Promise<boolean> {
  const projectId = connection.project.id;
  const state = await getAutoRespond(projectId, connection.conversationId);
  if (state?.status !== "active") return false;
  if (state.systemControl?.deadline && Date.parse(state.systemControl.deadline) <= Date.now()) {
    await stopAutoRespondFor(connection, "limit", "System control reached its time limit");
    return false;
  }
  if (await autoRespondHeldBack(state)) return false;
  if (state.retry && Date.parse(state.retry.nextAt) > Date.now()) { armAutoRetry(connection, state); return false; }
  const shared = connection.shared;
  if (harnessSessionBusy(shared) || listQueuedPrompts(queueKey(connection)).some(prompt => !deferredAutoPrompt(prompt, state))) return false;
  await writable(connection);
  const messages = shared.session.messages;
  const failure = listTurnFailures(connection.engine, shared.session.id).at(-1);
  const lastMessage = messages.at(-1);
  const failedAfterLastMessage = failure && (!lastMessage?.timestamp || failure.failedAt >= lastMessage.timestamp);
  const input = autoRespondInput(failedAfterLastMessage
    ? [...messages, { id: `failure-context:${failure.failedAt}`, role: "assistant", text: `The last turn failed: ${failure.error}. Inspect the current state before recovering; do not repeat actions with uncertain outcomes.` }]
    : messages);
  if (!input) return false;
  const { turns, key } = input;
  if (key === state.answeredKey) return false;
  if (state.completionCheck) return runCompletionCheck(connection, state, turns, key);
  if (state.maxResponses !== null && state.responses >= state.maxResponses) {
    await stopAutoRespondFor(connection, "limit", `Reached the limit of ${state.maxResponses} responses`);
    return false;
  }
  const nudgedBy = await nudgeInstead(connection, state, turns);
  if (nudgedBy) {
    await queueAutoReply(connection, state, key, NUDGE_REPLY, NUDGE_REASON, nudgedBy);
    return true;
  }
  const controller = new AbortController();
  const deciding: AutoDecision = { controller, startedAt: new Date().toISOString(), step: null };
  autoDecisions.set(queueKey(connection), deciding);
  shared.turnInFlight += 1;
  markHarnessInput(shared);
  sendHarnessStatus(shared);
  publishAutoRespond(connection, state);
  const onStep = (step: string) => {
    deciding.step = step;
    publishAutoRespond(connection, state);
  };
  try {
    let decision = null;
    for (let attempt = 0; attempt < 2 && !decision; attempt++) {
      const output = await runAutoResponder({ projectId, conversationId: connection.conversationId, cwd: connection.cwd, accountIds: connection.accountIds, creatorAccountId: state.creatorAccountId, config: state, prompt: responderPrompt(state, turns, state.responses + 1, Boolean(state.sourceRequestId)), signal: controller.signal, onStep });
      decision = parseAutoRespondDecision(output);
    }
    if (controller.signal.aborted) throw new Error("aborted");
    if (!decision) {
      throw new Error("The responder did not give a usable decision");
    }
    const latest = await getAutoRespond(projectId, connection.conversationId);
    if (latest?.status !== "active" || latest.revision !== state.revision) return false;
    if (state.systemControl?.deadline && Date.parse(state.systemControl.deadline) <= Date.now()) {
      await stopAutoRespondFor(connection, "limit", "System control reached its time limit");
      return false;
    }
    if (decision.decision === "stop") {
      if (!state.stopInstructions.trim()) throw new Error("The responder returned STOP without configured stop criteria");
      await stopAutoRespondFor(connection, "stop-instruction", decision.reason);
      return false;
    }
    await queueAutoReply(connection, state, key, decision.reply, decision.reason, state.modelId);
    return true;
  } catch (error) {
    if (controller.signal.aborted) return controller.signal.reason !== "user-stop";
    if (error instanceof ConversationOwnershipError) throw error;
    if (error instanceof AutoResponderStartupTimeoutError) {
      await stopAutoRespondFor(connection, "responder-failed", error.message);
      return false;
    }
    await retryAutoResponse(connection, error);
    return false;
  } finally {
    if (autoDecisions.get(queueKey(connection)) === deciding) autoDecisions.delete(queueKey(connection));
    shared.turnInFlight -= 1;
    sendHarnessStatus(shared);
    publishAutoRespond(connection, await getAutoRespond(projectId, connection.conversationId));
    broadcastToProject(projectId, { type: "sessionsChanged" });
  }
}

/**
 * A gateway error before Claude produced anything leaves the prompt queued, so it is sent again. After the turn had
 * started, "continue" is written for the person, on the model that turn ran.
 */
async function continueAfterGatewayError(connection: HarnessChatConnection, failed: QueuedPrompt, started: boolean, status: string): Promise<void> {
  const key = queueKey(connection);
  if (flags.updatePreparing || deletedUnderConnection(connection) || promptQueuePaused(key) || harnessTurnBusy(connection.shared)) return;
  const waiting = listQueuedPrompts(key);
  // Anything else waiting was written by the person and runs by itself; a removed prompt is not sent.
  if (started ? waiting.length : waiting[0]?.id !== failed.id) return;
  await writable(connection);
  if (started) {
    const text = `The model connection failed with HTTP ${status} and cut the last turn short. Continue where you left off, and check what already ran before you repeat anything that changes something.`;
    const queued = enqueuePrompt(key, text, text, { bypassGuardian: failed.bypassGuardian, author: failed.author, messageText: text, promptSuffix: "", displaySuffix: "", attachmentPaths: [], images: [], settings: failed.settings ?? currentSettings(connection) });
    markHarnessInput(connection.shared);
    publish(connection, { type: "userMessage", text, timestamp: queued.createdAt, queued: true, queueId: queued.id, revision: queued.revision, editableText: queued.messageText, settings: queued.settings });
    refreshHarnessPromptQueue(connection);
  }
  void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
}

function wakeWhenHarnessIdle(connection: HarnessChatConnection): void {
  const key = queueKey(connection);
  if (idleWakes.has(key)) return;
  const shared = connection.shared;
  let timer: NodeJS.Timeout;
  let unsubscribe: () => void;
  const cleanup = () => {
    clearInterval(timer);
    unsubscribe();
    if (idleWakes.get(key) === cleanup) idleWakes.delete(key);
  };
  const check = () => {
    if (connection.shared !== shared || findHarnessSession(shared.projectId, shared.engine, shared.session.id) !== shared) return cleanup();
    if (harnessTurnBusy(shared)) return;
    cleanup();
    // The idle event may fire before the old drain has removed itself from the map.
    setImmediate(() => void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection)));
  };
  unsubscribe = shared.session.subscribe(() => queueMicrotask(check));
  timer = setInterval(check, 2_000);
  timer.unref();
  idleWakes.set(key, cleanup);
  queueMicrotask(check);
}

/* A background completion that fails before it starts stays queued, and wake-ups come every second or
   so while anything runs on the machine. Each attempt checked the sign-in again and told every open page:
   a signed-out machine repeated both 15,000 times in four hours (2026-12-04). After a failure the queue's
   completions wait this long, by queue key, unless the person writes (queuePrompt). */
export const BACKGROUND_COMPLETION_RETRY_MS = 60_000;
const heldCompletions = new Map<string, number>();

async function drainLoop(connection: HarnessChatConnection): Promise<void> {
  let lastPrompt: QueuedPrompt | undefined;
  for (;;) {
    const responder = await getAutoRespond(connection.project.id, connection.conversationId);
    if (deletedUnderConnection(connection)) return;
    await ensureCurrentSession(connection);
    if (pausedDrains.has(queueKey(connection)) || promptQueuePaused(queueKey(connection))) return;
    if (harnessTurnBusy(connection.shared)) { wakeWhenHarnessIdle(connection); return; }
    // The turn an update interrupted resumes first, and its recovery drains the queue once it is done (update-recovery-runs.ts).
    // fix: a page reconnecting after an update started a queued message alongside it, and one failed with "Claude session is busy" (2026-12-04).
    if (await updateRecoveryPending(connection.project.id, connection.engine, connection.shared.session.id)) return;
    if (connection.shared.skillsStale) {
      connection.shared.skillsStale = false;
      await connection.shared.session.reload().catch((error) => console.warn("Skill reload before the next message failed", error instanceof Error ? error.message : error));
    }
    try {
      const compactAs = listQueuedPrompts(queueKey(connection)).find(prompt => !responder || !deferredAutoPrompt(prompt, responder)) ?? lastPrompt ?? connection;
      await autoCompactBetweenTurns(connection.shared, getSettings().autoCompactThreshold, () => compactConversation(connection, undefined, compactAs));
    } catch (error) {
      if (error instanceof ConversationOwnershipError) throw error;
      // A force start cancels the compaction and owns the queue now; its cancellation is not a failure.
      if (pausedDrains.has(queueKey(connection)) || promptQueuePaused(queueKey(connection))) return;
      logChatFailure("Automatic compaction", connection, error);
      publish(connection, { ...chatErrorFrame(error), nonFatal: true, error: `Automatic compaction failed: ${chatErrorMessage(error)}` });
    }
    if (promptQueuePaused(queueKey(connection))) return;
    const next = listQueuedPrompts(queueKey(connection)).find(prompt => !responder || !deferredAutoPrompt(prompt, responder));
    if (next?.systemEventId && next.dispatchState === "starting") {
      if (startingIds.has(next.id)) return;
      // No dispatch here owns this start, so a shutdown interrupted it. Retire it
      // rather than replay it, or every later completion waits behind it forever.
      await writable(connection);
      claimQueuedPrompt(next.id);
      continue;
    }
    if (next?.dispatchState === "starting" && !startingIds.has(next.id)) {
      // Keep an uncertain manual message for the person to resolve; reconnects must not retry it.
      // fix: an automation's or team's prompt has nobody at the keyboard to settle it, so a restart mid-start blocked its
      // conversation for good and every later team turn showed "thinking" for hours (Contigos, 2026-12-08). Its own
      // ledger already records the start as uncertain; it is retired here like an auto-respond one, never replayed.
      if (responder?.status !== "active" && !next.automationProfile) return;
      await writable(connection);
      claimQueuedPrompt(next.id);
      recordTurnFailure(connection.engine, connection.shared.session.id, "A restart interrupted the previous prompt start. Inspect current state before continuing; do not replay actions with uncertain outcomes.");
      refreshHarnessPromptQueue(connection);
      continue;
    }
    if (next) {
      if (next.systemEventId && Date.now() - (heldCompletions.get(queueKey(connection)) ?? -Infinity) < BACKGROUND_COMPLETION_RETRY_MS) return;
      try { await dispatch(connection, next); alertEpisode("queue:"+queueKey(connection),false,"Queue moving in "+connection.project.name); lastPrompt = next; heldCompletions.delete(queueKey(connection)); }
      catch (error) {
        if (!next.systemEventId) {
          if (error instanceof ConversationOwnershipError || promptQueuePaused(queueKey(connection))) throw error;
          // A rejected start remains editable. Only advance past a consumed item.
          if (flags.updatePreparing || listQueuedPrompts(queueKey(connection)).some(item=>item.id===next.id)) throw error;
          alertEpisode("queue:"+queueKey(connection),true,"Queue item failed in "+connection.project.name+" · "+next.id);
          if (responder?.status==="active") throw error;
          continue;
        }
        heldCompletions.set(queueKey(connection), Date.now());
        console.warn("Background completion dispatch failed", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
        publish(connection, chatErrorFrame(error));
        return;
      }
      continue;
    }
    if (conversationWaitActive(connection.project.id, connection.conversationId)) return;
    if (await runGoalTurn(connection)) continue;
    if (!await runAutoResponse(connection)) {
      const responder = await getAutoRespond(connection.project.id, connection.conversationId);
      if (listQueuedPrompts(queueKey(connection)).some(prompt => !responder || !deferredAutoPrompt(prompt, responder))) continue;
      return;
    }
  }
}
export function harnessPromptQueueIsDraining(key: string): boolean { return drains.has(key) || mutations.has(key); }
export function drainHarnessPromptQueue(connection: HarnessChatConnection): Promise<void> {
  const key = queueKey(connection);
  const existing = drains.get(key); if (existing) return existing;
  idleWakes.get(key)?.();
  const stop = new AbortController();
  drainStops.set(key, stop);
  const drain = relayWaitsEndOn(stop.signal, () => drainLoop(connection)).catch(async error => {
    if (error instanceof ConversationOwnershipError) throw error;
    // An update stopped the turn or fenced the next one; update recovery resumes the queue after the restart.
    // fix: "Prompt queue failed ... This operation was aborted" was reported for each turn an update stopped (Mac, 2026-11-26).
    if (promptQueuePaused(key) || flags.updatePreparing) return;
    const state = await getAutoRespond(connection.project.id, connection.conversationId);
    if (state?.status === "active") { await retryAutoResponse(connection, error); return; }
    // The inactivity watchdog stopped the turn; continueStuckTurn tells it to go on or tells the person.
    // fix: "Prompt queue failed in pi:… This operation was aborted" was reported for a turn the watchdog stopped (Mac, 2026-12-06).
    if (connection.shared.watchdogStopping) return;
    throw error;
  }).finally(() => { drains.delete(key); if (drainStops.get(key) === stop) drainStops.delete(key); });
  drains.set(key, drain); return drain;
}

async function switchHarness(connection: HarnessChatConnection, engine: HarnessId, internal = false, prepare?: (session: HarnessSession) => Promise<void>): Promise<void> {
  if (engine === connection.engine) return;
  if (!internal && (harnessSessionBusy(connection.shared) || harnessPromptQueueIsDraining(queueKey(connection)))) throw new ConversationBusyError("Conversation is busy");
  await writable(connection);
  const old = connection.shared;
  const local = await getClusterNode();
  const oldRecord = await getConversationRecord(connection.project.id, connection.engine, old.session.id)
    ?? await ensureConversationRecord(connection.project.id, connection.engine, old.session.id, local.id, undefined, { conversationId: connection.conversationId, segmentIndex: 0 });
  // The earlier segments' transcripts are found through a listing that searches the worktrees' folders, as the
  // conversation list does, and names each segment so no history limit leaves one out.
  // fix: Codex got only a failed Pi prompt, not the Claude conversation before it, after Bob Auto switched agents in a worktree (Mac, 2026-12-15).
  const segmentKeys = (await listConversationSegments(connection.project.id, connection.conversationId)).map((segment) => `${segment.engine}:${segment.sessionId}`);
  const listed = await listHarnessSessions({ ...connection.project, additionalPaths: await projectAdditionalPaths(connection.project.id) }, [], segmentKeys, undefined, { usage: false });
  const transcript = await conversationTranscriptPayload(connection.project.id, connection.engine, old.session.id, listed, old.session.messages);
  const id = randomUUID();
  const privacy = conversationPrivacy(connection.conversationId);
  if (privacy) keepConversationPrivate({ ...privacy, sessionId: id });
  const { accountIds } = await getScopeSecretAccounts("conversation", conversationScopeId(connection.engine, old.session.id));
  remoteRunFor(connection.project.id, old.session.id)?.bindSegment(connection.project.id, id);
  const shared = await openHarnessSession(engine, { projectId: connection.project.id, cwd: connection.cwd, sessionId: id, conversationId: connection.conversationId, accountIds });
  if (internal) {
    shared.turnInFlight += 1;
    markHarnessInput(shared);
  }
  try {
    if (prepare) await prepare(shared.session);
    await claimConversationLocally(engine, id, local.id);
    await writable(connection);
    const segments = await listConversationSegments(connection.project.id, connection.conversationId);
    await ensureConversationRecord(connection.project.id, engine, id, local.id, undefined, { conversationId: connection.conversationId, segmentIndex: (segments.at(-1)?.segmentIndex ?? 0) + 1 });
    // The new segment runs in the old one's folder; without a saved choice, opening it would start a new worktree.
    // fix: "Prompt queue failed … ENOENT … realpath '…/.joint-bob-attachments/…'" after a switch moved the queue into a new worktree (homeserver, 2026-12-08).
    await setConversationWorktree(connection.project.id, engine, id, oldRecord.worktree ?? null, local.id);
    // fix: "Only this worktree's conversation or creator may integrate it" after a switch from Antigravity to Codex (Mac, 2026-12-15).
    if (oldRecord.worktree) await markSwitchedSegmentWorktree(connection.project.id, oldRecord.worktree.id, engine, id);
  } catch (error) {
    if (internal) shared.turnInFlight -= 1;
    if (!shared.clients.size && !harnessSessionBusy(shared)) disposeHarnessSession(shared);
    throw error;
  }
  if (internal) {
    old.turnInFlight -= 1;
    shared.turnAccountId = old.turnAccountId;
    old.turnAccountId = null;
  }
  connection.engine = engine; connection.shared = shared;
  detachHarnessClient(old, connection.socket); attachHarnessClient(shared, connection.socket);
  // A segment that never ran a turn has no transcript to point at for the messages the handoff leaves out; the newest
  // earlier segment's transcript has them, and its own handoff points further back.
  const earlierTranscript = listed.find((session) => (session.conversationId ?? session.id) === connection.conversationId)?.segments
    ?.filter((segment) => !segment.draft && !(segment.engine === old.engine && segment.sessionId === old.session.id)).at(-1)?.path;
  const handoff = buildHandoffContext(transcript.messages, old.session.file ?? earlierTranscript);
  connection.handoffContext = handoff;
  const segments = await listConversationSegments(connection.project.id, connection.conversationId);
  send(connection.socket, { type: "engineChanged", engine, sessionId: id, conversationId: connection.conversationId, sessionFile: shared.session.file, segments });
  if (shared.session.file) send(connection.socket, { type: "sessionFile", sessionId: id, sessionFile: shared.session.file });
  sendHarnessStatus(shared, connection.socket);
  // Every other open window of this conversation still sits on the old segment, and its next
  // send fails with "Conversation has continued in a newer segment"; the person then opens a
  // fresh conversation to keep talking. Migrate them the same way, so each one follows.
  // fix: "Conversation has continued in a newer segment" after a harness switch (review automatoins, Contigos EC2, 2026-12-13).
  if (!old.turnInFlight) {
    for (const other of harnessChatConnections) {
      if (other === connection || other.project.id !== connection.project.id || other.conversationId !== connection.conversationId || other.shared !== old) continue;
      other.engine = engine; other.shared = shared;
      detachHarnessClient(old, other.socket); attachHarnessClient(shared, other.socket);
      other.handoffContext = other.handoffContext ?? handoff;
      send(other.socket, { type: "engineChanged", engine, sessionId: id, conversationId: connection.conversationId, sessionFile: shared.session.file, segments });
      if (shared.session.file) send(other.socket, { type: "sessionFile", sessionId: id, sessionFile: shared.session.file });
      sendHarnessStatus(shared, other.socket);
    }
  }
  broadcastToProject(connection.project.id, { type: "sessionsChanged" });
}

/** The routing state clients need to render the pickers: whether the classifier
    drives this conversation here, which classifier won, and whether this node's own
    configuration may be edited from the model dialog. */
function routingConfigForConversation(connection: HarnessChatConnection, scope: RoutingScope | null) {
  return activeRoutingConfig(routingConfigDatabase(), conversationOwner(connection)) ?? (scope ? defaultRoutingConfig() : null);
}

async function routingClientState(connection: HarnessChatConnection, localNodeId: string): Promise<{ active: boolean; mode: "auto" | "manual"; scope: RoutingScope | null; classifierId?: string; configId?: string; editable?: boolean; warning?: string }> {
  const { mode, scope } = readRoutingState(queueKey(connection));
  const config = routingConfigForConversation(connection, scope);
  if (!config) return { active: false, mode, scope };
  return {
    active: config.id !== DEFAULT_ROUTING_CONFIG_ID || systemAiSettings().routing.enabled,
    mode,
    scope,
    classifierId: config.policy.classifierId,
    configId: config.id,
    editable: config.ownerNodeId === localNodeId,
    ...(routingConfigWarning(config) ? { warning: routingConfigWarning(config)! } : {}),
  };
}

function publishRoutingMode(connection: HarnessChatConnection): void {
  void getClusterNode().then((local) => routingClientState(connection, local.id)).then((state) => {
    publish(connection, { type: "routingMode", ...state, warning: state.warning ?? "" });
  });
}

/** Tells every connected client that routing changed — a selection switch, an owner
    edit, or an arriving share all reach open conversations on their next render. */
export function broadcastRoutingMode(): void {
  for (const connection of harnessChatConnections) publishRoutingMode(connection);
}

/** An explicit model or reasoning pick ends classifier control of the conversation. */
function markRoutingManual(connection: HarnessChatConnection): void {
  if (readRoutingState(queueKey(connection)).mode === "manual") return;
  setRoutingMode(queueKey(connection), "manual");
  publishRoutingMode(connection);
}

export async function listConversationPiModels(request: Omit<SubscriptionPoolRequest, "engine" | "provider">) {
  const models = await listHarnessModels("pi");
  const { piProfileModelKeys, remotePoolPiModels } = await import("../pi-service.js");
  const { localProviderProfile } = await import("../provider-profiles/store.js");
  const local = await getClusterNode();
  const mandatory = resolveClusterSubscriptionPools(await clusterV2Database(), local.id, request.projectId);
  const catalogs = new Map<string, ReturnType<typeof piProfileModelKeys>>();
  const catalogFor = (profile: import("../provider-profiles/store.js").ProviderProfile) => {
    let catalog = catalogs.get(profile.id);
    if (!catalog) { catalog = piProfileModelKeys(profile); catalogs.set(profile.id, catalog); }
    return catalog;
  };
  const providers = [...new Set([...models.map((model) => model.provider), "openai-codex", "anthropic"])];
  const allowed = await Promise.all(providers.map(async (provider) => {
    const preferred = profileProviderForRuntime(provider);
    const pool = await resolveSubscriptionPool({ ...request, engine: "pi", provider });
    const offered = models.filter((model) => model.provider === provider);
    if ((provider === "openai-codex" || provider === "anthropic") && pool?.candidates.some((candidate) =>
      candidate.provider === preferred && candidate.poolOwnerNodeId && candidate.poolOwnerNodeId !== local.id)) {
      const remote = await remotePoolPiModels(provider);
      for (const model of remote) if (!offered.some((entry) => entry.id === model.id)) offered.push(model);
    }
    // Pi runs no Claude model (pi-model-policy.ts), so a provider with nothing to offer needs no sign-in lookup.
    // fix: "Selected subscription pool requires pool-aware execution" listing models with a Claude-only pool chosen (HomeMac.local, 2026-12-13).
    if (!offered.length) return [];
    if (!pool) {
      // A cluster's pool replaces every individual sign-in, so a provider it has no member for offers nothing.
      // fix: "Selected cluster subscription pool requires pool-aware execution" listing models (joint-bob-contigos, 2026-12-09).
      if (mandatory.length) return [];
      const profile = await projectProviderProfile(request.projectId, request.conversationId, provider, "pi", { allowMissingSignIn: true });
      const keys = profile && await catalogFor(profile);
      return offered.filter((model) => keys?.has(`${provider}/${model.id}`));
    }
    const keys = new Set<string>();
    for (const candidate of pool.candidates) {
      if (candidate.provider !== preferred && candidate.provider !== "pi") continue;
      // Remote subscription hosts can serve their own provider; Pi profiles never run remotely.
      if (candidate.poolOwnerNodeId && candidate.poolOwnerNodeId !== local.id) {
        if (candidate.provider !== "pi") return offered;
        continue;
      }
      const profile = candidate.profile ?? localProviderProfile(candidate.profileId);
      if (profile) for (const key of await catalogFor(profile)) keys.add(key);
    }
    return offered.filter((model) => keys.has(`${provider}/${model.id}`));
  }));
  const visible = new Map(allowed.flat().map((model) => [`${model.provider}/${model.id}`, model]));
  return [...visible.values()];
}

function chatPiModels(connection: HarnessChatConnection) {
  return withPromptProfile(connection, connection, () => listConversationPiModels({
    projectId: connection.project.id, workspaceId: connection.project.type!, conversationId: connection.conversationId,
    accountId: actingAccount()?.accountId, usage: "interactive", fixedProfile: false,
  }));
}

async function models(connection: HarnessChatConnection): Promise<void> {
  const groups = await Promise.all(listHarnesses().filter((adapter) => adapter.models).map(async (adapter) => {
    const listed = adapter.id === "pi" ? await chatPiModels(connection) : await listHarnessModels(adapter.id);
    return listed.map((model) => ({ ...model, harnessId: adapter.id }));
  }));
  send(connection.socket, { type: "models", models: groups.flat() });
}

async function stopConversation(connection: HarnessChatConnection): Promise<void> {
  const key = queueKey(connection);
  const existing = stops.get(key);
  if (existing) return existing;
  forgetGatewayContinue(key);
  setPromptQueuePaused(key, true);
  idleWakes.get(key)?.();
  autoDecisions.get(key)?.controller.abort("user-stop");
  drainStops.get(key)?.abort("user-stop");
  cancelGuardianReviews(connection.project.id, connection.conversationId);
  const stopping = stopConversationExecution(connection).finally(() => stops.delete(key));
  stops.set(key, stopping);
  return stopping;
}

async function stopConversationExecution(connection: HarnessChatConnection): Promise<void> {
  await stopAutoRespondFor(connection, "user-stopped", "You stopped the turn");
  // The person stopping it is stepping in: Bob does not push it on after, and what he queued goes.
  if (connection.author) {
    for (const prompt of listQueuedPrompts(queueKey(connection)).filter((entry) => entry.dispatchState === "pending" && takesOverQueuedPrompt(entry, connection.author!.accountId) && !entry.automationProfile)) {
      const cancelled = cancelQueuedPrompt(queueKey(connection), prompt.id, prompt.revision);
      if (cancelled) publish(connection, { type: "queuedPromptCancelled", queueId: cancelled.id });
    }
    await (await import("./control-center-review-check.js")).leaveToPerson(connection.project.id, connection.conversationId, connection.author.accountId);
  }
  const local = await getClusterNode();
  const goal = await getConversationGoal(connection.project.id, connection.conversationId);
  if (goal?.status === "active") publishGoal(connection, await cancelConversationGoal(connection.project.id, connection.conversationId, local.id));
  const cancel = async () => {
    try { await connection.shared.session.cancel("You stopped the turn"); }
    catch (error) { if (!/not running/i.test(chatErrorMessage(error))) throw error; }
  };
  const wait = conversationWaitView(connection.project.id, connection.conversationId);
  if (wait && wait.status !== "cancelled" && wait.status !== "expired") await (await import("./conversation-waits.js")).cancelConversationWait({ projectId: connection.project.id, conversationId: connection.conversationId }, wait.id);
  const { stopConversationBackgroundTasks } = await import("./background-tasks.js");
  const [, tasksStopped] = await Promise.all([cancel(), stopConversationBackgroundTasks(connection.conversationId)]);
  if (!tasksStopped) throw new Error("Could not stop all conversation tasks. The queue remains paused; check Tasks.");
  await drains.get(queueKey(connection));
  refreshHarnessPromptQueue(connection);
  sendHarnessStatus(connection.shared);
  publish(connection, { type: "stopped" });
}

/** Closes the live harness session and opens it again from its transcript, keeping the conversation and its settings. */
async function restartHarnessSession(connection: HarnessChatConnection): Promise<void> {
  const old = connection.shared;
  if (harnessSessionBusy(old)) throw new ConversationBusyError("Stop the current turn before restarting");
  const settings = old.session.settings();
  const others = [...old.clients].filter((client) => client !== connection.socket);
  disposeHarnessSession(old);
  // Other windows on this conversation reconnect and reopen it themselves.
  for (const client of others) send(client, { type: "sessionFileChanged" });
  await ensureCurrentSession(connection);
  await configureAsPerson(connection, settings);
  sendHarnessStatus(connection.shared);
  send(connection.socket, { type: "restarted" });
  void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
}

async function controls(connection: HarnessChatConnection, message: ReturnType<typeof socketMessageSchema.parse>): Promise<boolean> {
  if (message.type === "ping") { send(connection.socket, { type: "pong" }); return true; }
  // The page asks for the summary to catch up: the button, opening the panel, or the panel-only policy. Read-only viewers may ask too.
  if (message.type === "refreshDigest") {
    if (connection.peerReadOnly) throw new Error("This node does not accept runs from other nodes");
    requestDigestQuietly(connection.project, connection.conversationId, conversationLiveModel(connection.shared));
    return true;
  }
  if (message.type === "models") { await models(connection); return true; }
  if (message.type === "tools") { send(connection.socket, { type: "tools", tools: connection.shared.session.tools(), supported: true }); return true; }
  if (message.type === "compact") {
    if (harnessSessionBusy(connection.shared)) throw new ConversationBusyError("Wait for the current turn to finish before compacting");
    connection.shared.turnInFlight += 1;
    markHarnessInput(connection.shared);
    try {
      await writable(connection);
      // Compact is the person's own request, so it lifts their Stop like sending a message does.
      await resumePromptQueue(connection);
      const shared = connection.shared;
      await compactHarnessSession(shared, () => compactConversation(connection, message.message));
      autoCompacted.add(shared.session.id);
    } finally {
      connection.shared.turnInFlight -= 1;
      sendHarnessStatus(connection.shared);
      void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
    }
    return true;
  }
  await writable(connection);
  if (message.type === "cancelWait") {
    if (!message.waitId) throw new Error("Wait id is required");
    await (await import("./conversation-waits.js")).cancelConversationWait({ projectId: connection.project.id, conversationId: connection.conversationId }, message.waitId);
    return true;
  }
  if (message.type === "restart") { await restartHarnessSession(connection); return true; }
  if (message.type === "setEngine" || message.type === "setRoutingScope") {
    if (harnessSessionBusy(connection.shared) || harnessPromptQueueIsDraining(queueKey(connection))) throw new ConversationBusyError("Wait for the current turn to finish before changing routing scope");
    if (message.type === "setEngine") {
      if (!message.engine) throw new Error("Engine is required");
      await switchHarness(connection, message.engine);
      setRoutingMode(queueKey(connection), "auto", "harness");
    } else {
      if (message.scope !== "all") throw new Error("Full Auto scope is required");
      setRoutingMode(queueKey(connection), "auto", "all");
    }
    publishRoutingMode(connection);
    return true;
  }
  if (message.type === "guardianDecision") {
    if (!message.reviewId || !message.decision) throw new Error("A review and a decision are required");
    if (!decideGuardianReview(connection.project.id, connection.conversationId, message.reviewId, message.decision)) throw new Error("This review is no longer open");
    return true;
  }
  if (message.type === "abort" || message.type === "stop") {
    await stopConversation(connection);
    return true;
  }
  if (message.type === "setTools") { if (!message.toolNames) throw new Error("Tools are required"); assertSettingsChangeable(connection); await connection.shared.session.setTools(message.toolNames); recordQueueSettings(queueKey(connection), currentSettings(connection)); send(connection.socket, { type: "tools", tools: connection.shared.session.tools(), supported: true }); sendHarnessStatus(connection.shared); return true; }
  if (message.type === "setModel") {
    if (message.modelId === "bob-auto") {
      const config = routingConfigForConversation(connection, readRoutingState(queueKey(connection)).scope);
      if (!config || (config.id === DEFAULT_ROUTING_CONFIG_ID && !systemAiSettings().routing.enabled)) throw new Error("Prompt routing is not active on this node");
      setRoutingMode(queueKey(connection), "auto");
      publishRoutingMode(connection);
      sendHarnessStatus(connection.shared);
      return true;
    }
    const provider = message.provider ?? getHarness(connection.engine).configuration?.fixedProvider;
    if (!provider || !message.modelId) throw new Error("Model is required");
    const piModel = connection.engine === "pi" ? (await chatPiModels(connection)).find((model) => model.provider === provider && model.id === message.modelId) : undefined;
    if (connection.engine === "pi" && !piModel) {
      throw new ModelUnavailableError(`Model is not available with this conversation's connections: ${provider}/${message.modelId}`);
    }
    const current = connection.shared.session.settings();
    let settings = { ...current, provider, modelId: message.modelId };
    if (message.level) settings.reasoning = message.level;
    else if (piModel) settings = { ...settings, reasoning: nearestReasoning(piModel.thinkingLevels, settings.reasoning) };
    if (piModel && !piModel.thinkingLevels.includes(settings.reasoning)) throw new Error("Pi reasoning level is not supported");
    if (connection.engine !== "pi") await (await getHarnessRuntime(connection.engine)).validateSettings(settings);
    await configureAsPerson(connection, settings);
    recordQueueSettings(queueKey(connection), currentSettings(connection));
    markRoutingManual(connection);
    sendHarnessStatus(connection.shared);
    return true;
  }
  if (message.type === "setThinking" || message.type === "setEffort") { const reasoning = message.level ?? message.effort; if (!reasoning) throw new Error("Reasoning level is required"); await configureAsPerson(connection, { ...connection.shared.session.settings(), reasoning }); recordQueueSettings(queueKey(connection), currentSettings(connection)); markRoutingManual(connection); sendHarnessStatus(connection.shared); return true; }
  if (message.type === "cycleThinking") {
    const status = connection.shared.session.status();
    const index = status.availableThinkingLevels.indexOf(status.thinkingLevel);
    const reasoning = status.availableThinkingLevels[(index + 1) % status.availableThinkingLevels.length];
    await configureAsPerson(connection, { ...connection.shared.session.settings(), reasoning });
    recordQueueSettings(queueKey(connection), currentSettings(connection)); markRoutingManual(connection); sendHarnessStatus(connection.shared); return true;
  }
  if (message.type === "cycleModel") {
    const available = connection.engine === "pi" ? await chatPiModels(connection) : await listHarnessModels(connection.engine);
    if (!available.length) throw new Error("No models are available");
    const settings = connection.shared.session.settings();
    const index = available.findIndex((model) => model.provider === settings.provider && model.id === settings.modelId);
    const model = available[(index + 1) % available.length];
    await configureAsPerson(connection, { ...settings, provider: model.provider, modelId: model.id });
    recordQueueSettings(queueKey(connection), currentSettings(connection)); markRoutingManual(connection); sendHarnessStatus(connection.shared); return true;
  }
  if (message.type === "rename") { await connection.shared.session.rename(message.name ?? ""); await setSessionTitle(connection.conversationId, message.name ?? ""); broadcastToProject(connection.project.id, { type: "sessionsChanged" }); return true; }
  if (message.type === "setSafeguards") { if (message.safeguardsEnabled === undefined) throw new Error("Safeguards setting is required"); try { await connection.shared.session.setSafeguards(message.safeguardsEnabled); } finally { sendHarnessStatus(connection.shared); void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection)); } return true; }
  return false;
}

/** A running harness process keeps the settings it started with, also while it only waits on background tasks after its answer. */
function assertSettingsChangeable(connection: HarnessChatConnection): void {
  if (connection.shared.session.isBusy()) throw new ConversationBusyError("Wait for the current turn and its background tasks to finish, or stop them, before changing settings");
}

/**
 * A model or reasoning pick reads the subscriptions of the person whose turns use it, as the model list does.
 * A socket relayed from another node carries that person only as its author, so without this a pool's
 * model would be looked up in this machine's own sign-ins.
 */
async function configureAsPerson(connection: HarnessChatConnection, settings: HarnessModelSettings): Promise<void> {
  assertSettingsChangeable(connection);
  await withPromptProfile(connection, connection, () => connection.shared.session.configure(settings));
}

async function queueCommand(connection: HarnessChatConnection, message: ReturnType<typeof socketMessageSchema.parse>): Promise<void> {
  await writable(connection);
  const ids = message.queueId ? [message.queueId] : message.queueItems?.map(({ id }) => id) ?? [];
  const prompts = listQueuedPrompts(queueKey(connection));
  const me = connection.author?.accountId;
  const touched = ids.flatMap((id) => prompts.filter((entry) => entry.id === id));
  for (const prompt of touched) assertQueuedPromptEditor(prompt, me);
  // Changing what Bob or an automation queued is the person stepping in: Bob stands back once the change is made.
  const takenOver = touched.filter((prompt) => takesOverQueuedPrompt(prompt, me));
  await applyQueueCommand(connection, message);
  if (takenOver.length) await standBobDown(connection, takenOver.some((prompt) => prompt.automationProfile));
}

/** The person stepped in: Bob's review check leaves the conversation to them, and auto respond stops when it was its reply. */
async function standBobDown(connection: HarnessChatConnection, automation: boolean): Promise<void> {
  if (automation && (await getAutoRespond(connection.project.id, connection.conversationId))?.status === "active") {
    autoDecisions.get(queueKey(connection))?.controller.abort("user-stop");
    await stopAutoRespondFor(connection, "user-stopped", "You took over its message");
  }
  if (connection.author) await (await import("./control-center-review-check.js")).leaveToPerson(connection.project.id, connection.conversationId, connection.author.accountId);
}

/** Stops the running turn and lets the drain start the next queued prompt. */
async function interruptTurnForQueue(connection: HarnessChatConnection, reason: string): Promise<void> {
  // A turn an update interrupted resumes outside the drain, so its recovery learns that this stop is the person's.
  (await import("./update-recovery-runs.js")).yieldResumedTurnToPerson(connection.project.id, connection.engine, connection.shared.session.id);
  const key = queueKey(connection);
  const draining = drains.get(key);
  pausedDrains.add(key);
  refreshHarnessPromptQueue(connection);
  try {
    // Kiro and Claude throw from cancel() when no turn is running (for
    // example between a dispatch claiming the queue and the harness process
    // starting during preflight). That is benign here: the paused drain plus
    // re-drain still starts the queued prompt, so a cancel that reports no
    // running turn must not surface an error or abort the start.
    try { await connection.shared.session.cancel(reason); }
    catch (error) { if (!/not running/i.test(chatErrorMessage(error))) throw error; }
    if (draining) try { await draining; }
    catch (error) {
      if (!pausedDrains.has(key)) publish(connection, chatErrorFrame(error));
    }
    sendHarnessStatus(connection.shared);
  } finally {
    pausedDrains.delete(key);
    void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
  }
}

/**
 * A finished answer whose process only lives on for background tasks must not hold a person's next message:
 * the message starts now and the tasks end with the process. Automatic prompts keep waiting.
 */
async function startQueuedPastBackgroundTasks(connection: HarnessChatConnection): Promise<void> {
  const key = queueKey(connection);
  if (pausedDrains.has(key) || promptQueuePaused(key) || !connection.shared.session.status().backgroundRunning) return;
  if (!listQueuedPrompts(key).some((prompt) => !prompt.systemEventId && prompt.dispatchState === "pending")) return;
  await interruptTurnForQueue(connection, "Stopped its background tasks to run your next message");
}

/** A refused queue action means the page showed an old copy, so it gets the current queue instead of a request to reload. */
function queuedPromptChanged(connection: HarnessChatConnection): Error {
  refreshHarnessPromptQueue(connection);
  return new QueuedPromptChangedError("Queued message changed. Its status has been updated; try again if it is still queued.");
}

async function applyQueueCommand(connection: HarnessChatConnection, message: ReturnType<typeof socketMessageSchema.parse>): Promise<void> {
  if (message.type === "forceStartQueuedPrompt") {
    if (!message.queueId || !message.queueRevision) throw new Error("Queued prompt force start is incomplete");
    const key = queueKey(connection);
    const listed = listQueuedPrompts(key).find(({ id }) => id === message.queueId);
    const starting = startingIds.has(message.queueId) ? listed : undefined;
    let revision = message.queueRevision;
    // A restart cut this start off and no dispatch here owns it: starting it now is the person's choice to retry.
    if (!starting && listed?.dispatchState === "starting" && listed.revision === revision && resetQueuedPromptAttempt(listed.id)) revision += 1;
    // beginQueuedPrompt increments the revision before onStarted claims it.
    // Accept either the attached page's pending revision or a reconnect's starting revision.
    const current = starting
      ? message.queueRevision === starting.revision || message.queueRevision === starting.revision - 1
      : prioritizeQueuedPrompt(key, message.queueId, revision);
    if (!current) throw queuedPromptChanged(connection);
    await resumePromptQueue(connection);
    await interruptTurnForQueue(connection, "Stopped to run the queued prompt you started now");
    return;
  }
  if (message.type === "editQueuedPrompt") {
    if (!message.queueId || !message.queueRevision || message.message === undefined) throw new Error("Queued prompt edit is incomplete");
    const queued = listQueuedPrompts(queueKey(connection)).find(({ id }) => id === message.queueId);
    // A "starting" prompt no dispatch here owns was cut off by a restart; editing it is how the person settles it.
    if (!queued || startingIds.has(queued.id)) throw queuedPromptChanged(connection);
    if (!message.message.trim() && !queued.attachmentPaths.length) throw new Error("Queued prompt cannot be empty");
    if (message.queueSettings) await (await getHarnessRuntime(selectedHarness(message.queueSettings))).validateSettings(runtimeSettings(message.queueSettings));
    const added = message.images?.length || message.files?.length ? await editedPromptWithNewAttachments(connection, queued, message.message, message.images ?? [], message.files ?? []) : null;
    const edited = added ?? editedPrompt(queued, message.message);
    const adopt = takesOverQueuedPrompt(queued, connection.author?.accountId) ? connection.author : undefined;
    if (!editQueuedPrompt(queueKey(connection), queued.id, edited.promptText, edited.displayText, message.message, message.queueSettings, message.queueRevision, adopt, added?.attachments)) {
      if (added) await removeAttachments(connection, added.newPaths);
      throw queuedPromptChanged(connection);
    }
    publish(connection, { type: "queuedPromptEdited", queueId: queued.id, text: edited.displayText, editableText: message.message, settings: message.queueSettings === undefined ? queued.settings : message.queueSettings, revision: queued.revision + 1, attachments: attachmentList(added?.attachments ?? queued), ...(adopt ? { author: adopt } : {}) });
  } else if (message.type === "cancelQueuedPrompt") {
    if (!message.queueId || !message.queueRevision) throw new Error("Queued prompt cancellation is incomplete");
    // Delete tapped just before the drain started this prompt: a busy refusal for the person, not a server fault.
    if (startingIds.has(message.queueId)) throw new ConversationBusyError("Queued prompt is already starting; use Stop to end its turn");
    const queued = cancelQueuedPrompt(queueKey(connection), message.queueId, message.queueRevision);
    if (!queued) throw queuedPromptChanged(connection);
    await removeAttachments(connection, queued.attachmentPaths);
    publish(connection, { type: "queuedPromptCancelled", queueId: queued.id });
  } else if (message.type === "swapQueuedPrompts") {
    if (!message.queueItems || message.queueItems.some(({ id }) => startingIds.has(id)) || !swapQueuedPrompts(queueKey(connection), message.queueItems)) throw new Error("Queued prompts changed; refresh and try again");
  } else if (!message.queueItems || message.queueItems.some(({ id }) => startingIds.has(id)) || !mergeQueuedPrompts(queueKey(connection), message.queueItems)) throw new Error("Queued prompts changed; refresh and try again");
  refreshHarnessPromptQueue(connection);
  void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
}

async function bobGoalCommand(connection: HarnessChatConnection, text: string, hasAttachments: boolean): Promise<void> {
  const command = parseBobGoalCommand(text);
  if (!command) throw new Error("Expected /bob-goal command");
  if (hasAttachments) throw new Error("/bob-goal commands do not accept attachments");
  if (command.action === "status") {
    publishGoal(connection, await getConversationGoal(connection.project.id, connection.conversationId));
    return;
  }
  await writable(connection);
  const local = await getClusterNode();
  if (command.action === "start") {
    await resumePromptQueue(connection);
    const goal = await startConversationGoal(connection.project.id, connection.conversationId, command.objective, local.id);
    publish(connection, { type: "userMessage", text: `/bob-goal ${command.objective}` });
    publishGoal(connection, goal);
    void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
    return;
  }
  publishGoal(connection, await cancelConversationGoal(connection.project.id, connection.conversationId, local.id));
}

async function autoRespondCommand(connection: HarnessChatConnection, request: NonNullable<ReturnType<typeof socketMessageSchema.parse>["autoRespond"]>): Promise<void> {
  await writable(connection);
  const key = queueKey(connection);
  if (!request.enabled) {
    clearAutoRetry(key);
    autoDecisions.get(key)?.controller.abort("user-stop");
    publishAutoRespond(connection, await disableAutoRespond(connection.project.id, connection.conversationId));
    broadcastToProject(connection.project.id, { type: "sessionsChanged" });
    return;
  }
  if (request.systemControl) {
    if (!connection.author) throw new Error("System control needs the person whose conversation it is");
    await resumePromptQueue(connection);
    autoDecisions.get(key)?.controller.abort("settings-changed");
    publishAutoRespond(connection, await enableSystemControl(connection.project.id, connection.conversationId, conversationModel(connection), connection.author, request.systemControl.instructions, request.systemControl));
    broadcastToProject(connection.project.id, { type: "sessionsChanged" });
    void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
    return;
  }
  const config = autoRespondConfigSchema.parse(request.config);
  const runtime = await getHarnessRuntime(config.harnessId as HarnessId);
  await runtime.validateSettings({ provider: config.provider, modelId: config.modelId, reasoning: config.thinkingLevel });
  const readiness = await runtime.readiness(connection.cwd);
  if (readiness.length) throw new Error(readiness.join("\n"));
  await resumePromptQueue(connection);
  autoDecisions.get(key)?.controller.abort("settings-changed");
  publishAutoRespond(connection, await enableAutoRespond(connection.project.id, connection.conversationId, config, connection.author ?? null, connection.author?.accountId ?? null));
  broadcastToProject(connection.project.id, { type: "sessionsChanged" });
  void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection));
}

/** Which AI-DLC version the conversation's folder is on, and the person's answer when a newer one is offered. */
/** The person changed the stages in the progress bar: record it, and tell the agent as a message of theirs. */
async function aidlcStagesCommand(connection: HarnessChatConnection, ticked: string[]): Promise<void> {
  await writable(connection);
  const change = chooseAidlcStages(connection.project.id, connection.conversationId, ticked);
  if (!change) return;
  pushAidlcProgress(connection.shared);
  const list = (label: string, slugs: string[]) => slugs.length ? `${label}: ${slugs.map((slug) => `\`${slug}\``).join(", ")}.` : "";
  await enqueue(connection, ["I changed the AI-DLC stages of this work.", list("Also run", change.added), list("Leave out", change.removed), "Follow that from here on; what is finished stays. With AWS's engine, change its plan to match."].filter(Boolean).join(" "), [], []);
}

async function aidlcVersionCommand(connection: HarnessChatConnection, upgrade: boolean | undefined): Promise<void> {
  const { cwd } = connection.shared;
  if (upgrade !== undefined) await serializeMutation(connection, async () => {
    await writable(connection);
    if (harnessSessionBusy(connection.shared)) throw new Error("Wait until the agent is done, then choose again");
    await answerOffer(cwd, upgrade);
  });
  const notice = await versionNotice(cwd);
  // A conversation with no messages yet is not asked: its first one brings the folder to the newest version.
  send(connection.socket, { type: "aidlcVersion", ...notice, offer: connection.shared.session.messages.length ? notice.offer : null });
}

export async function handleHarnessChatMessage(connection: HarnessChatConnection, raw: Buffer): Promise<void> {
  const message = socketMessageSchema.parse(JSON.parse(raw.toString()));
  if (message.type === "prompt") {
    if (message.message === "/reload" && !(message.images?.length || message.files?.length)) { await writable(connection); try { await connection.shared.session.reload(); } finally { sendHarnessStatus(connection.shared); void drainHarnessPromptQueue(connection).catch(promptQueueFailed(connection)); } send(connection.socket, { type: "tools", tools: connection.shared.session.tools(), supported: true }); return; }
    if (parseBobGoalCommand(message.message ?? "")) {
      await serializeMutation(connection, () => bobGoalCommand(connection, message.message ?? "", Boolean(message.images?.length || message.files?.length)));
      return;
    }
    await serializeMutation(connection, () => enqueue(connection, message.message ?? "", message.images ?? [], message.files ?? [], message.requestId, message.queueSettings, message.scheduledAutoRespond)); return;
  }
  if (message.type === "autoRespond") {
    if (!message.autoRespond) throw new Error("Auto respond settings are required");
    await serializeMutation(connection, () => autoRespondCommand(connection, message.autoRespond!));
    return;
  }
  if (["forceStartQueuedPrompt", "editQueuedPrompt", "cancelQueuedPrompt", "swapQueuedPrompts", "mergeQueuedPrompts"].includes(message.type)) {
    await serializeMutation(connection, () => queueCommand(connection, message));
    return;
  }
  if (message.type === "aidlcStages") {
    await serializeMutation(connection, () => aidlcStagesCommand(connection, message.stages ?? []));
    return;
  }
  if (message.type === "aidlcVersion") {
    await aidlcVersionCommand(connection, message.upgrade);
    return;
  }
  if (await controls(connection, message)) return;
  throw new Error(`Unknown chat command: ${message.type}`);
}

/**
 * A correct refusal (Guardian's included), a relay out of reach, a sign-in the provider refused, or a write
 * fenced because another node owns or also claims the conversation (the page shows that node in its
 * ownership banner) or because this node is preparing an update, or a turn the update stopped: the page shows a warning and nothing is reported.
 */
/**
 * The subscription's usage limit ran out ("You have hit your ChatGPT usage limit", "You've hit your 5-hour limit") with no pool member
 * left to take over: the provider's answer to the person, not a fault. A per-model rate limit is not counted here.
 * fix: client report "You have hit your ChatGPT usage limit (pro plan)" (Ido's Mac, 2026-12-08).
 */
function expectedChatFailure(error: unknown): boolean {
  return error instanceof ConversationBusyError || error instanceof AssignmentStoppedError || error instanceof ModelUnavailableError || error instanceof QueuedPromptEditorError || error instanceof ConversationOwnershipError || error instanceof UpdatePreparingError || error instanceof QueuedPromptChangedError || error instanceof AidlcProgressError || error instanceof AidlcStageChoiceError || error instanceof StoppedForUpdateError || guardianRefused(error) || relayGaveNoAnswer(error) || profileSignInRejected(error) || usageLimitReached(error);
}

function chatErrorFrame(error: unknown): { type: "error"; error: string; warning?: true } {
  return { type: "error", error: chatErrorMessage(error), ...(expectedChatFailure(error) ? { warning: true } : {}) };
}

/** Besides expected failures, malformed commands are answers to the client, not server faults. */
function logChatFailure(context: string, connection: HarnessChatConnection, error: unknown): void {
  if (expectedChatFailure(error) || (error instanceof Error && error.name === "ZodError")) return;
  console.error(`${context} failed in ${connection.engine}:${connection.shared.session.id}`, error);
}

function promptQueueFailed(connection: HarnessChatConnection): (error: unknown) => void {
  return (error) => {
    if (pausedDrains.has(queueKey(connection))) return;
    logChatFailure("Prompt queue", connection, error);
    publish(connection, chatErrorFrame(error));
  };
}

/** The drain an opening page starts reports its failure to that page; a stop to run the next queued prompt is not one. */
// fix: "Prompt queue failed ... Stopped its background tasks to run your next message" (Mac, 2026-12-08).
function attachedDrainFailed(connection: HarnessChatConnection, socket: WebSocket): (error: unknown) => void {
  return (error) => {
    if (pausedDrains.has(queueKey(connection))) return;
    logChatFailure("Prompt queue", connection, error);
    send(socket, chatErrorFrame(error));
  };
}

export async function attachHarnessChat(options: AttachOptions): Promise<void> {
  let record = await getConversationRecord(options.project.id, options.engine, options.sessionId);
  const conversationId = record?.conversationId ?? options.sessionId;
  const runtimeWasOpen = Boolean(options.sessionId && findHarnessSession(options.project.id, options.engine, options.sessionId));
  // A team member's session switches to its assistant owner's full account itself (pi-service asTeamMember), which it
  // only does while no account is set; a turn author's account here would skip that and leave the member without its tools.
  const actor = options.author && !await teamConversation(options.project.id, conversationId) ? turnActor(options, options.author) : actingAccount();
  const shared = await measureOperation("chat.open.runtime", () => runAsAccount(actor, () => runWithAutomationProfile({ creatorAccountId: options.automationProfile?.accountId, providerProfileId: options.automationProfile?.profileId, providerPoolId: options.automationProfile?.poolId }, () => openHarnessSession(options.engine, { projectId: options.project.id, cwd: options.cwd, sessionId: options.sessionId, sessionPath: options.sessionPath, conversationId, accountIds: options.accountIds }))));
  const connection: HarnessChatConnection = { bypassGuardian: options.bypassGuardian, automationProfile: options.automationProfile, socket: options.socket, project: options.project, cwd: options.cwd, engine: options.engine, shared, handoffContext: null, accountIds: options.accountIds, readOnly: options.readOnly, peerReadOnly: options.peerReadOnly, conversationId, author: options.author };
  const local = await getClusterNode();
  if (!record && !options.readOnly) record = await ensureConversationRecord(options.project.id, options.engine, options.sessionId, local.id, undefined, { conversationId, segmentIndex: 0 });
  if (options.routingScope && !options.readOnly && !options.ownership) initializeRoutingScope(queueKey(connection), options.routingScope);
  const saved = readQueueSettings(queueKey(connection));
  if (saved && selectedHarness(saved) === options.engine && !harnessSessionBusy(shared)) {
    // Pool settings authenticate only inside a member attempt, never while opening history. Pi keeps a model
    // picked on a pool for the next attempt without signing in, so its picker shows the model the next turn uses.
    const pool = await resolveTurnSubscriptionPool(connection, { ...connection, settings: saved });
    if (!pool) await measureOperation("chat.open.configure", () => shared.session.configure(runtimeSettings(saved)))
      .catch((error) => console.warn(`Could not restore saved queue settings for ${options.engine}:${options.sessionId}`, error instanceof Error ? error.message : error));
    else if (options.engine === "pi") await measureOperation("chat.open.configure", () => shared.session.configure(runtimeSettings(saved)))
      .catch((error) => console.warn(`Could not show the saved model of pi:${options.sessionId} on its pool; the next turn still starts from it`, error instanceof Error ? error.message : error));
  }
  harnessChatConnections.add(connection);
  options.socket.on("close", () => { harnessChatConnections.delete(connection); detachHarnessClient(connection.shared, options.socket); });
  // History and queue must describe the same side of onStarted. Metadata reads
  // below yield to dispatch; retry only for input/queue/turn changes, never deltas.
  const inputState = () => {
    const messages = shared.session.messages;
    let lastUser = messages.length - 1;
    while (lastUser >= 0 && messages[lastUser].role !== "user") lastUser--;
    return JSON.stringify([
      messages[lastUser],
      listQueuedPrompts(queueKey(connection)).map(({ id, revision, dispatchState }) => [id, revision, dispatchState]),
      shared.turnInFlight,
      harnessSessionBusy(shared),
    ]);
  };
  if (options.controlOnly) {
    // A switched empty segment still needs its preceding context. Existing monitor sessions do not need a display transcript.
    if (!shared.session.messages.length) {
      const transcript = await conversationTranscriptPayload(options.project.id, options.engine, shared.session.id, options.listedSessions, shared.session.messages);
      if (transcript.segments.length > 1) connection.handoffContext = buildHandoffContext(transcript.messages);
    }
    const autoRespond = await getAutoRespond(options.project.id, conversationId);
    armSystemControlDeadline(connection, autoRespond);
    if (options.socket.readyState !== WebSocket.OPEN) return;
    attachHarnessClient(shared, options.socket);
    // The auto reply observer (auto-respond-recovery.ts) stays attached while this says active; without it, it let go and came back every few seconds.
    send(options.socket, { type: "ready", engine: options.engine, sessionId: shared.session.id, conversationId, messages: [], status: harnessStatus(shared), ownership: options.ownership, readOnly: options.readOnly, autoRespond: autoRespond ?? null });
    refreshHarnessPromptQueue(connection);
  } else for (;;) {
    const inputs = inputState();
    // Sessions replace this array on turn start/end, but append or coalesce deltas in place.
    const liveTurn = shared.liveEvents;
    const transcript = await measureOperation("chat.open.history", () => conversationTranscriptPayload(options.project.id, options.engine, shared.session.id, options.listedSessions, shared.session.messages));
    const scheduled = Boolean(record?.cronTaskId);
    const beforeLiveTurn = historyBeforeLiveTurn(transcript.messages, shared);
    const turnFailures = listTurnFailures(options.engine, shared.session.id);
    const history = withTurnFailures(await attachAutoReplies(options.project.id, conversationId, attachMessageAuthors(options.project.id, conversationId, beforeLiveTurn)), turnFailures, options.engine, shared.session.id);
    const browserMessages = scheduled ? scheduledReportMessages(history, !harnessSessionBusy(shared)) : history;
    const opening = options.recentHistory ? recentTranscriptMessages(browserMessages) : { messages: browserMessages, earlier: 0, earlierDurationMs: 0 };
    // Every step that can add or drop messages, so a client seeing a transcript shrink or change can name the step.
    const diagnostics = {
      runtime: runtimeWasOpen ? "already open" : "loaded",
      runtimeMessages: shared.session.messages.length,
      boundedMessages: transcript.messages.length,
      trimmed: transcript.messages[0]?.id === "transcript-trimmed",
      hiddenLiveTurnMessages: transcript.messages.length - beforeLiveTurn.length,
      turnFailures: turnFailures.length,
      scheduledCollapsed: history.length - browserMessages.length,
      earlierNotSent: opening.earlier,
      liveEvents: shared.liveEvents.length,
      busy: harnessSessionBusy(shared),
    };
    const goal = await getConversationGoal(options.project.id, conversationId);
    const autoRespond = await getAutoRespond(options.project.id, conversationId);
    armSystemControlDeadline(connection, autoRespond);
    const routing = await routingClientState(connection, local.id);
    const routingMode = routing ? routing.mode : "manual";
    const conversationCommands = getSettings().conversationCommands;
    const summaryPolicy = await summaryPolicyNow();
    const segmentRecords = await listConversationSegments(options.project.id, conversationId);
    const listed = options.listedSessions?.find((session) => session.conversationId === conversationId || session.id === conversationId);
    const startedCandidates = [listed?.createdAt, ...segmentRecords.map((segment) => segment.createdAt), ...browserMessages.map((message) => message.timestamp)]
      .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)))
      .sort((left, right) => Date.parse(left) - Date.parse(right));
    const conversationStartedAt = startedCandidates[0] ?? null;
    if (options.socket.readyState !== WebSocket.OPEN) return;
    if (inputs !== inputState() || liveTurn !== shared.liveEvents) continue;
    if (!shared.session.messages.length && transcript.segments.length > 1 && !connection.handoffContext) connection.handoffContext = buildHandoffContext(transcript.messages);
    // Live events emitted while loading history are already covered by the replay below.
    attachHarnessClient(shared, options.socket);
    send(options.socket, { type: "ready", aidlc: hasProjectAidlcConfig(shared.cwd), assessment: hasAssessment(shared.cwd), poolAttempts: latestPoolAttempts(options.project.id,conversationId), project: options.project, engine: options.engine, sessionId: shared.session.id, sessionFile: shared.session.file ?? null, messages: opening.messages, liveReplayCount: shared.liveEvents.length, ...(opening.earlier ? { earlierMessages: opening.earlier - (browserMessages[0]?.id === "transcript-trimmed" ? 1 : 0), earlierDurationMs: opening.earlierDurationMs } : {}), status: harnessStatus(shared), ownership: options.ownership, executionNodeId: local.id, executionNodeName: local.name, readOnly: options.readOnly, readOnlyReason: options.readOnly ? options.readOnlyReason ?? null : null, conversationId, conversationStartedAt, turnStartedAt: shared.turnStartedAt ?? null, turnConnection: shared.turnInFlight ? shared.turnConnection ?? null : null, scheduled, scheduledTurn: scheduled && shared.scheduledTurn, bobGoal: goal ?? null, autoRespond: autoRespond ?? null, autoRespondDecision: autoDecisionView(connection), autoRespondDefaults: { instructions: DEFAULT_AUTO_RESPOND_INSTRUCTIONS, stopInstructions: DEFAULT_AUTO_RESPOND_STOP_INSTRUCTIONS, maxResponses: 10 }, routing: routing ?? { active: false, mode: routingMode }, conversationCommands, diagnostics, digest: storedDigest(options.project.id, conversationId) ?? null, summaryPolicy: summaryPolicyView(summaryPolicy), guardianReviews: pendingGuardianReviews(options.project.id, conversationId), ...(transcript.segments.length > 1 ? { segments: transcript.segments } : {}) });
    for (const event of shared.liveEvents) send(options.socket, event);
    sendAidlcProgress(shared, options.socket, transcript.messages);
    refreshHarnessPromptQueue(connection);
    // A summary that fell behind while nobody had this open catches up now; one is first written after the next answer.
    if (!options.peerReadOnly && summaryPolicy.updates === "each-message" && storedDigest(options.project.id, conversationId)) requestDigestQuietly(options.project, conversationId, conversationLiveModel(shared));
    break;
  }
  options.socket.on("message", (raw) => void handleHarnessChatMessage(connection, raw as Buffer).catch(async (error) => {
    logChatFailure("Chat command", connection, error);
    send(options.socket, chatErrorFrame(error));
    if (error instanceof ConversationOwnershipError) send(options.socket, { type: "ownership", ownership: await describeConversationOwner(error.ownership, local.id) });
    sendHarnessStatus(connection.shared, options.socket);
  }));
  if (options.autoStartPrompt && !shared.session.messages.length && !listQueuedPrompts(queueKey(connection)).length) {
    await serializeMutation(connection, () => enqueue(connection, options.autoStartPrompt!, [], []));
  }
  if (!options.ownership && !options.readOnly) void drainHarnessPromptQueue(connection).catch(attachedDrainFailed(connection, options.socket));
}
