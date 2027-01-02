import { setTimeout as delay } from "node:timers/promises";
import { getClusterNode } from "../cluster.js";
import { loadClaudeMessages } from "../claude-service.js";
import { loadPiMessages } from "../pi-service.js";
import { readKiroSession } from "../harnesses/kiro/storage.js";
import { readAntigravitySession } from "../harnesses/antigravity/storage.js";
import { readCodexTranscript } from "../harnesses/codex/storage.js";
import { filterPersonalAssistantTools, finishPersonalAssistantTurn, getPersonalAssistantTurn, personalAssistantSettings, type PersonalAssistant } from "../personal-assistants.js";
import { teamQueuedTurn } from "../assistant-teams/runtime.js";
import { promptEnded, promptStarted } from "../assistant-collaboration/bridge-tools.js";
import { automationProfileContext as currentAutomationProfile } from "../provider-profiles/context.js";
import { runWithAutomationProfile } from "./automation-profile.js";
import { getConversationRecord, listConversationSegments } from "../conversation-records.js";
import { localUser, userIdForAccount } from "../auth.js";
import { getProjectLock } from "../project-locks.js";
import { getHarnessRuntime } from "../harnesses.js";
import type { HarnessPrompt } from "../harnesses/runtime.js";
import { asNode, runAsAccount } from "../account-context.js";
import { ownerAsActor, resourceOwner } from "../ownership.js";
import { resolvePoolModelSettings } from "../provider-profiles/pool-execution.js";
import { getProject } from "../store.js";
import { completeUpdateRecovery, failUpdateRecovery, listPendingUpdateRecoveries, settledAssistantRecoveries, trackRecoveryProcess, trackRecoveryTools, type UpdateRecoveryEngine, type UpdateRecoveryRecord } from "../update-recovery.js";
import { announceRecoveryConnection, announceSharedConnection, drainHarnessPromptQueue, harnessChatConnections, promptOnSubscriptionPool, resolveRecoverySubscriptionPool } from "./harness-chat.js";
import { openHarnessSession, sendHarnessStatus, type SharedHarnessSession } from "./harness-sessions.js";
import { broadcastToProject, send } from "./realtime.js";
import { claimConversationLocally, requireLocalConversationOwner } from "./sessions-helpers.js";
import { flags, updateContinuationPrompt } from "./state.js";
import { checkedPrompt, retryDelivery } from "./ordered-pool.js";
import { claimQueuedPrompt, listQueuedPrompts, promptQueuePaused, setPromptQueuePaused } from "../prompt-queue.js";
import { recordTurnFailure } from "../turn-failures.js";

const restartContinuationPrompt = "A service restart interrupted this turn. Continue the unfinished work from the transcript. Do not repeat actions whose outcome is uncertain.";
/** The agent had already answered or used tools: it checks what finished before going on, instead of the person doing it. */
const midTurnContinuationPrompt = "A service restart interrupted this turn after you had started answering or using tools. First check what already finished: the transcript, the working tree, and any processes, pushes, deploys or messages you started. Do not repeat an action whose outcome is uncertain without confirming it did not happen. Then continue the unfinished work.";

/** Every interrupted turn resumes at once after an update, and they compete for the sign-in lock. These fail before the turn starts. */
const SIGN_IN_BUSY = /Profile authority busy|auth status --json/;
const SIGN_IN_RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000];

export async function retryWhileSignInBusy(step: () => Promise<void>, delays = SIGN_IN_RETRY_MS): Promise<void> {
  for (const wait of delays) {
    try { return await step(); }
    catch (error) {
      if (!(error instanceof Error) || !SIGN_IN_BUSY.test(error.message)) throw error;
      console.warn(`Update recovery retries in ${wait / 1000} s: ${error.message}`);
      await delay(wait);
    }
  }
  await step();
}

async function recoverChat(record: UpdateRecoveryRecord): Promise<void> {
  if (record.checkpoint) await requireLocalConversationOwner(record.engine, record.sessionId);
  else await claimConversationLocally(record.engine, record.sessionId, (await getClusterNode()).id);
  const conversation = await getConversationRecord(record.projectId, record.engine, record.sessionId);
  const conversationId = record.checkpoint?.conversationId ?? conversation?.conversationId ?? record.sessionId;
  const key = `${record.projectId}:${conversationId}`;
  if (record.checkpoint && promptQueuePaused(key)) {
    if (record.checkpoint.requestId) throw new Error("You stopped the turn");
    await completeUpdateRecovery(record.id);
    return;
  }
  if (record.checkpoint && record.accountId) {
    const userId = userIdForAccount(record.accountId);
    const user = userId ? localUser(userId) : undefined;
    if (!user || user.disabled) throw new Error("The account that started the interrupted turn is no longer available.");
  }
  // Opening a saved Pi model already needs the turn's app subscription context, not just prompting it.
  // Legacy records without an account resume as the project's owner.
  const actor = ownerAsActor(record.accountId ?? resourceOwner("project", record.projectId));
  const profile = record.checkpoint?.automationProfile;
  if (profile && profile.nodeId !== (await getClusterNode()).id) throw new Error("Automation profile belongs to another execution node");
  const identity = record.checkpoint?.assistant;
  if (identity && record.checkpoint?.requestId) {
    const receipt = await getPersonalAssistantTurn(identity.accountId, identity.id, record.checkpoint.requestId);
    if (receipt?.status === "completed") { await completeUpdateRecovery(record.id); return; }
  }
  let midTurn = false;
  const resume = async () => {
    const assistant = await recoveryAssistant(record, conversationId);
    const project = identity?.team ? await asNode(() => getProject(record.projectId)) : await getProject(record.projectId);
    if (!project) throw new Error("The project is unavailable to the account that started the interrupted turn.");
    if (record.checkpoint) {
      await requireRecoveryDestination(record, conversationId);
      midTurn = await checkTurnCheckpoint(record, key);
    }
    const shared = await openHarnessSession(record.engine, { projectId: record.projectId, cwd: record.cwd, sessionId: record.sessionId, sessionPath: record.sessionPath, conversationId });
    await resumeRegisteredTurn(record, shared, project.type!, assistant, actor?.accountId ?? null, midTurn);
  };
  await runAsAccount(actor, () => profile
    ? runWithAutomationProfile({ creatorAccountId: profile.accountId, providerProfileId: profile.profileId, providerPoolId: profile.poolId, preferredModels:profile.preferredModels }, resume)
    : resume());
}

async function recoveryAssistant(record: UpdateRecoveryRecord, conversationId: string): Promise<PersonalAssistant | undefined> {
  const identity = record.checkpoint?.assistant;
  if (!identity) return undefined;
  const requestId = record.checkpoint!.requestId;
  if (!requestId) throw new Error("The interrupted assistant turn has no request identity");
  const turn = await getPersonalAssistantTurn(identity.accountId, identity.id, requestId);
  if (turn?.status !== "running") throw new Error("The interrupted assistant request is no longer running");
  if (identity.team) {
    const team = await teamQueuedTurn(record.projectId, conversationId, requestId, identity.authorAccountId, identity.accountId, turn.message);
    if (!team || team.profile.id !== identity.id) throw new Error("The team request no longer has permission to run");
    return team.profile;
  }
  const assistant = await personalAssistantSettings(identity.accountId, record.projectId, record.engine, record.sessionId);
  if (assistant?.id !== identity.id) throw new Error("The assistant's access to this conversation changed");
  return assistant;
}

async function resumeRegisteredTurn(record: UpdateRecoveryRecord, shared: SharedHarnessSession, workspaceId: string, assistant: PersonalAssistant | undefined, actorId: string | null, midTurn: boolean): Promise<void> {
  shared.turnInFlight += 1;
  shared.turnAccountId = actorId;
  shared.waitIdentity = { automationProfile: record.checkpoint?.automationProfile };
  const requestId = record.checkpoint?.requestId;
  const previous = assistant ? shared.session.messages.length : 0;
  const trackTool = record.checkpoint ? await trackRecoveryTools(record.id) : undefined;
  const unsubscribe = trackTool && shared.session.subscribe(event => { if (event.type === "toolStart") trackTool(); });
  if (requestId) promptStarted(shared.projectId, shared.conversationId, requestId);
  broadcastToProject(shared.projectId, { type: "sessionsChanged" });
  try {
    await resumeChat(record, shared, workspaceId, midTurn, assistant);
    if (assistant && requestId) {
      const answer = shared.session.messages.slice(previous).filter(message => message.role === "assistant" && message.source !== "runtime").at(-1);
      if (!answer && !record.checkpoint?.assistant?.team) throw new Error("The recovered assistant turn has no confirmed answer");
      await finishPersonalAssistantTurn(assistant.accountId, assistant.id, requestId, answer?.text ?? "");
    }
    await completeUpdateRecovery(record.id);
  } finally {
    unsubscribe?.();
    if (requestId) promptEnded(shared.projectId, shared.conversationId, requestId);
    shared.turnInFlight -= 1;
    if (!shared.turnInFlight) { shared.turnConnection = null; shared.turnAccountId = null; }
    shared.waitIdentity = undefined;
    sendHarnessStatus(shared);
    broadcastToProject(record.projectId, { type: "sessionsChanged" });
  }
}

async function requireRecoveryDestination(record: UpdateRecoveryRecord, conversationId: string): Promise<void> {
  if (promptQueuePaused(`${record.projectId}:${conversationId}`)) throw new Error("You stopped the turn");
  const lock = await getProjectLock(record.projectId);
  if (lock && lock.nodeId !== (await getClusterNode()).id) throw new Error(`Project is locked by ${lock.nodeName}`);
  const latest = (await listConversationSegments(record.projectId, conversationId)).at(-1);
  if (latest && (latest.engine !== record.engine || latest.sessionId !== record.sessionId)) throw new Error("Conversation has continued in a newer segment");
}

/** Whether the agent had already answered or used tools when the restart interrupted it. */
async function checkTurnCheckpoint(record: UpdateRecoveryRecord, key: string): Promise<boolean> {
  if (!record.processGroupId || process.platform === "win32") {
    throw new Error("Joint Bob could not verify the previous harness stopped. Check the interrupted turn before continuing.");
  }
  try {
    process.kill(-record.processGroupId, 0);
    throw new Error("The previous harness process is still running. Check its tasks before continuing.");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ESRCH" && !(code === "EPERM" && process.platform === "darwin" && record.processGroupId > 0)) throw error;
  }
  if (!record.sessionPath) throw new Error("The restart interrupted dispatch before its transcript was saved");
  // fix: every interrupted Codex turn failed with "ENOENT … realpath '<app folder>/codex:/…/codex/sessions'": its
  // transcript went to the Antigravity reader, the fallback for any agent not named here (home Mac, 2026-12-14).
  const messages = await (record.engine === "claude" ? loadClaudeMessages(record.sessionPath, { includeToolCalls: true })
    : record.engine === "pi" ? loadPiMessages(record.sessionPath, true)
    : record.engine === "kiro" ? readKiroSession(record.sessionPath.replace(/^kiro:/, "")).then(saved => saved.messages)
    : record.engine === "codex" ? readCodexTranscript(record.sessionPath.replace(/^codex:/, "")).then(saved => saved.messages)
    : record.engine === "antigravity" ? readAntigravitySession(record.sessionPath.replace(/^antigravity:/, "")).then(saved => saved.messages)
    : Promise.reject(new Error(`Joint Bob cannot read ${record.engine} transcripts to see where the interrupted turn stopped. Check the turn before continuing.`)));
  const start = messages.findIndex(message => message.role === "user" && message.source !== "runtime" && message.timestamp && message.timestamp >= record.createdAt);
  if (start < 0) throw new Error("The restart interrupted dispatch. Joint Bob could not confirm the original message reached the agent.");
  if (listQueuedPrompts(key).some(prompt => prompt.id === record.id)) claimQueuedPrompt(record.id);
  return Boolean(record.toolStarted) || messages.slice(start + 1).some(message => message.role !== "user");
}

/** The conversation's queue waits while its recovery is pending (drainLoop), so it starts once the record is completed or failed. */
function drainAfterRecovery(record: UpdateRecoveryRecord): void {
  const connection = [...harnessChatConnections].find((candidate) => candidate.project.id === record.projectId
    && candidate.engine === record.engine && candidate.shared.session.id === record.sessionId);
  if (connection) void drainHarnessPromptQueue(connection).catch((error) => console.warn("Post-recovery queue failed", error));
}

async function resumeChat(record: UpdateRecoveryRecord, shared: SharedHarnessSession, workspaceId: string, midTurn: boolean, assistant?: PersonalAssistant): Promise<void> {
  const legacySettings = !record.settings && (record.model !== null || record.effort !== null)
    ? { ...shared.session.settings(), ...(record.model !== null ? { modelId: record.model } : {}), ...(record.effort !== null ? { reasoning: record.effort } : {}) }
    : undefined;
  const settings = record.settings ?? legacySettings;
  if (settings) {
    const runtime = await getHarnessRuntime(record.engine);
    await runtime.validateSettings(settings);
    await shared.session.configure(settings);
  }
  if (assistant) {
    const names = shared.session.tools().filter(tool => tool.active).map(tool => tool.name);
    await shared.session.setTools(filterPersonalAssistantTools(names, assistant));
  }
  const pool = await resolveRecoverySubscriptionPool(shared, workspaceId, record.checkpoint?.automationProfile ? currentAutomationProfile() : undefined);
  if (!pool) {
    await retryWhileSignInBusy(() => shared.session.preflight());
    await announceRecoveryConnection(shared);
  }
  const initial = shared.session.settings();
  const onProcess = record.checkpoint ? await trackRecoveryProcess(record.id) : undefined;
  for (const prompt of [midTurn ? midTurnContinuationPrompt : record.checkpoint ? restartContinuationPrompt : updateContinuationPrompt, ...record.queuedPrompts]) {
    const input: HarnessPrompt = { text: prompt, onProcess, beforeStart: async () => {
      if (flags.updatePreparing) throw new Error("An update is being prepared");
      await requireLocalConversationOwner(shared.engine, record.sessionId);
      if (record.checkpoint) {
        await requireRecoveryDestination(record, record.checkpoint.conversationId);
        await recoveryAssistant(record, record.checkpoint.conversationId);
      }
      if (flags.updatePreparing) throw new Error("An update is being prepared");
    } };
    const request = record.checkpoint?.requestId ?? record.id;
    const resume = () => retryWhileSignInBusy(async () => {
      if (!pool && record.checkpoint) await checkedPrompt(shared.session,input,request);
      else if (!pool) await shared.session.prompt(input);
      else await promptOnSubscriptionPool(shared.session, pool, initial,
        (candidate) => resolvePoolModelSettings(shared.engine, candidate.provider, initial, undefined, pool.fallbackModels[candidate.provider]), input,
        (candidate) => announceSharedConnection(shared, { pool: { name: pool.name, nodeName: pool.nodeName, clusterName: pool.clusterName }, profile: { label: candidate.label } }), {request});
    });
    if (!record.checkpoint || record.toolStarted) await resume();
    else await retryDelivery(request,Boolean(record.checkpoint.automationProfile && !assistant),Boolean(record.checkpoint.assistant?.team),
      resume,()=>flags.updatePreparing || promptQueuePaused(record.projectId+":"+record.checkpoint!.conversationId));
  }
}

export async function reconcileAssistantRecoveryReceipts(): Promise<void> {
  for (const { checkpoint, response, error } of await settledAssistantRecoveries()) {
    const { assistant, requestId } = checkpoint;
    if (!assistant || !requestId || response === null && error === null) continue;
    await finishPersonalAssistantTurn(assistant.accountId, assistant.id, requestId, response ?? error, error !== null);
  }
}

/** Turns resuming here, by project, engine and session; `overtaken` once the person stopped one to run a queued message now. */
const resumingTurns = new Map<string, { overtaken: boolean }>();

/**
 * The person started a queued message now over a resumed turn (interruptTurnForQueue). Stopping it was their choice,
 * as for any turn stopped for the queue: it is not shown as a failure, and the queue runs their message after it.
 * fix: client report "Stopped to run the queued prompt you started now", which also left that message paused (phone, 2026-12-10).
 */
export function yieldResumedTurnToPerson(projectId: string, engine: UpdateRecoveryEngine, sessionId: string): void {
  const resuming = resumingTurns.get(`${projectId}:${engine}:${sessionId}`);
  if (resuming) resuming.overtaken = true;
}

/** Resumes the conversation turns an update interrupted. A "task" row comes from the removed project board and is only failed. */
export async function recoverPendingUpdateRuns(): Promise<void> {
  await Promise.all((await listPendingUpdateRecoveries()).map(async (record) => {
    const resumingKey = `${record.projectId}:${record.engine}:${record.sessionId}`;
    const resuming = { overtaken: false };
    resumingTurns.set(resumingKey, resuming);
    try {
      if (record.kind !== "chat") throw new Error("Board tasks were removed");
      await recoverChat(record);
    } catch (error) {
      console.warn("Update recovery failed", error);
      const message = error instanceof Error ? error.message : "Interrupted turn recovery failed";
      if (record.checkpoint) {
        const { assistant, requestId } = record.checkpoint;
        if (assistant && requestId) await finishPersonalAssistantTurn(assistant.accountId, assistant.id, requestId, `Interrupted: ${message}`, true);
        if (!resuming.overtaken) {
          const failure = recordTurnFailure(record.engine, record.sessionId, message);
          for (const connection of harnessChatConnections) if (connection.project.id === record.projectId && connection.shared.session.id === record.sessionId) {
            send(connection.socket, { type: "error", nonFatal: true, error: message, turnFailure: { id: failure.id, engine: record.engine, sessionId: record.sessionId } });
          }
          // A failed recovery retires this turn. drainAfterRecovery respects an explicit Stop.
        }
        broadcastToProject(record.projectId, { type: "sessionsChanged" });
      }
      await failUpdateRecovery(record.id, message);
    } finally {
      resumingTurns.delete(resumingKey);
    }
    drainAfterRecovery(record);
  }));
}
