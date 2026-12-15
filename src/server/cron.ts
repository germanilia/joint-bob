import type { RemoteRun } from "../agentcore/runs.js";
import { agentcoreGitFor, runOnAgentcore } from "../agentcore/automation.js";
import { agentcoreGitInstruction, type AgentcoreGit } from "../agentcore/git.js";
import { randomUUID } from "node:crypto";
import { getAutoRespond } from "../conversation-auto-respond.js";
import { automationRecoveryTarget, followRecoveredRun, recoverAgentRun, recoverCommandRun } from "./automation-recovery.js";
import { AutomationIncompleteError, completionCheckConfig } from "../automation-completion.js";
import { automationProfileContext, runWithAutomationProfile } from "./automation-profile.js";
import { setTimeout as delay } from "node:timers/promises";
import { getClusterNode } from "../cluster.js";
import { getRuntimePeer } from "./runtime-peers.js";
import { signedAutomationFetch } from "./automation-peers.js";
import { queueConversationPrompt } from "./conversation-prompt.js";
import { getConversationOwnership } from "../conversation-ownership.js";
import { scheduledPromptText } from "../scheduled-prompt.js";
import { ensureConversationRecord, getConversationRecord, markCronConversation } from "../conversation-records.js";
import { cronStore, type CronTask, type CronRun } from "../cron.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { automationWorkspaceIdentity, automationWorkspaceKey, snapshotAutomationTags } from "../automation-tags.js";
import { automationRunOf, transitionAutomationExecution } from "../automation-executions.js";
import { isHarnessId } from "../types.js";
import { ensureSessionTitle } from "../names.js";
import { automationTitleInstruction, bindWebhookTitle } from "../webhook-title.js";
import { getProjectLock } from "../project-locks.js";
import { cancelQueuedPrompt, listQueuedPrompts } from "../prompt-queue.js";
import { getProject } from "../store.js";
import { scheduleEngine } from "./webhooks.js";
import { ensureWebhookSchema, getWebhook } from "../webhooks.js";
import { takeLocalSessionOwnership } from "./routes/sessions.js";
import { listProjectSessionsWithReviewState } from "./sessions-helpers.js";
import { flags } from "./state.js";
import { recordTurnFailure } from "../turn-failures.js";
import { runPersonalAssistantAutomationTurn } from "./routes/personal-assistants.js";
import { startTeamAutomationRequest } from "../assistant-teams/assignments.js";
import { automationCleanupInstruction, automationWorktreeInstruction, withAutomationWorktree } from "./automation-worktree.js";
import { attachAutomationSecrets, automationResourceContext, bindAutomationConversation } from "./automation-context.js";
import { AutomationCommandInterrupted, runAutomationCommandProcess } from "./automation-command.js";
import { automationGate, automationQueue } from "./automation-gate.js";
import { AutomationQueueFull } from "../automation-concurrency.js";

export async function cronConversationReady(projectId: string, sessionId: string, engine: string): Promise<boolean> {
  const project = await getProject(projectId);
  if (!project) throw new Error("Scheduled project not found");
  const session = (await listProjectSessionsWithReviewState(project, "", "")).find(candidate => candidate.id === sessionId);
  if (!session) throw new Error("Scheduled conversation not found");
  if (session.harnessId !== engine) throw new Error("Conversation agent changed; update the scheduled task");
  if (session.readOnly) throw new Error("Scheduled conversation is read-only");
  return !session.running;
}

async function prepareConversation(task: CronTask & { engine: string }): Promise<string> {
  const local = await getClusterNode();
  const project = await getProject(task.projectId);
  if (!project) throw new Error("Scheduled project not found");
  const lock = await getProjectLock(task.projectId);
  if (lock && lock.nodeId !== local.id) throw new Error(`Project is locked by ${lock.nodeName}`);
  if (!task.sessionId) {
    const id = randomUUID();
    await ensureConversationRecord(project.id, task.engine, id, local.id);
    return id;
  }
  for (;;) {
    const ownership = await getConversationOwnership(task.engine, task.sessionId);
    let ready = await cronConversationReady(project.id, task.sessionId, task.engine);
    if (ownership && ownership.ownerNodeId !== local.id) {
      const peer = await getRuntimePeer(ownership.ownerNodeId);
      if (!peer) throw new Error("Conversation owner is unavailable");
      const body = await signedAutomationFetch(peer, { action: "ready", projectId: project.id, sessionId: task.sessionId, engine: task.engine }, 5000) as { ready: boolean };
      ready = ready && body.ready;
    }
    if (ready) break;
    await delay(1000);
  }
  await takeLocalSessionOwnership(project, { projectId: project.id, sessionId: task.sessionId, sessionPath: `draft:${task.engine}:${task.sessionId}`, peerId: local.id });
  return task.sessionId;
}

export async function queuedCronPrompt(task: CronTask & { engine: string }, run: CronRun, sessionId: string, worktreeId?: string, onTarget?: (destination: { engine: string; sessionId: string }) => void, agentcoreGit?: AgentcoreGit, remote?: RemoteRun): Promise<void> {
  const reasoning = task.reasoning ?? task.model?.reasoning;
  let titleInstruction = "";
  if (!task.sessionId) {
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: task.schedule.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(run.dueAt);
    const titleTemplate = (task.titleTemplate || task.name).replaceAll("[date]", date);
    await ensureSessionTitle(sessionId, titleTemplate);
    titleInstruction = automationTitleInstruction(titleTemplate);
    if (titleInstruction) bindWebhookTitle(task.projectId, sessionId, titleTemplate);
  }
  const resourceContext = await automationResourceContext(task.id, undefined, remote);
  const db = await clusterV2Database();
  const trackDestination = (destination: { engine: string; sessionId: string }) => {
    cronStore().target(run.id, destination.sessionId, destination.engine);
    onTarget?.(destination);
  };
  await queueConversationPrompt({
    bypassGuardian: task.bypassGuardian,
    automationProfile: automationProfileContext(task),
    // A run that opens its own conversation and has no responder is still pushed until it is done.
    scheduledAutoRespond: task.autoRespond ?? (task.sessionId ? undefined : completionCheckConfig(task.engine)),
    projectId: task.projectId, engine: task.engine, sessionId, worktreeId, message: [scheduledPromptText(task.prompt), resourceContext, worktreeId ? automationWorktreeInstruction : "", agentcoreGit ? agentcoreGitInstruction(agentcoreGit) : "", task.cleanupAfterRun ? automationCleanupInstruction : "", titleInstruction].filter(Boolean).join("\n\n"), requestId: run.id, label: "Scheduled", until: "completed",
    // Model and reasoning ride along with the queued prompt instead of
    // configuring the live session here: unrelated scheduled tasks share a
    // conversation, and configuring one mid-turn throws "session is busy".
    // The queue applies these when this prompt's own turn starts.
    queueSettings: (status) => task.model || reasoning ? {
      harnessId: task.engine,
      provider: task.model?.provider ?? status.model.provider,
      modelId: task.model?.modelId ?? status.model.id,
      reasoning: reasoning ?? status.thinkingLevel,
    } : undefined,
    onDestinationChanged: trackDestination,
    onStarted: destination => {
      trackDestination(destination);
      cronStore().started(run.id, destination.sessionId);
      transitionAutomationExecution(db, run.id, "running", null, destination.sessionId, destination.engine);
    },
  });
}

export async function executeCronRun(task: CronTask, run: CronRun): Promise<void> {
  if (task.executionMode === "command") {
    try {
      await withAutomationWorktree(task, run.id, async worktree => {
        const local = await getClusterNode();
        const project = await getProject(task.projectId);
        if (!project) throw new Error("Scheduled project not found");
        const lock = await getProjectLock(task.projectId);
        if (lock && lock.nodeId !== local.id) throw new Error(`Project is locked by ${lock.nodeName}`);
        await runAutomationCommandProcess({
          automationId: task.id,
          automationName: task.name,
          trigger: "schedule",
          requestId: run.id,
          projectId: project.id,
          projectPath: project.path,
          cwd: worktree?.path ?? project.path,
          command: task.prompt,
          secretAccountIds: task.secretAccountIds,
          onStarted: () => {
            cronStore().started(run.id, null);
            void clusterV2Database().then(db => transitionAutomationExecution(db, run.id, "running"));
          },
        });
      });
      transitionAutomationExecution(await clusterV2Database(), run.id, "succeeded");
      cronStore().finish(run.id, "succeeded", null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (task.pauseOnFailure) {
        const { id, nextRun, lastRun, ...input } = cronStore().get(task.id)!;
        cronStore().update(id, { ...input, enabled: false });
      }
      transitionAutomationExecution(await clusterV2Database(), run.id, error instanceof AutomationCommandInterrupted ? "interrupted" : "failed", message);
      cronStore().finish(run.id, "failed", message);
    }
    return;
  }
  const engine = task.engine!;
  const agentTask = { ...task, engine };
  let destination = !task.runInWorktree && task.sessionId ? { sessionId: task.sessionId, engine } : undefined;
  try {
    await runWithAutomationProfile(agentTask, () => withAutomationWorktree(agentTask, run.id, async worktree => {
      // Isolation never moves or reuses a pinned conversation in the shared project.
      const bootstrap = task.routingScope === "all" && task.providerPoolId
        ? await scheduleEngine({ target: { kind: "project", projectId: task.projectId, engine }, model: null, routingScope: task.routingScope, creatorAccountId: task.creatorAccountId, providerPoolId: task.providerPoolId })
        : engine;
      const currentTask = { ...agentTask, engine: bootstrap, sessionId: worktree ? null : agentTask.sessionId };
      if (currentTask.assistantId) {
        if (!currentTask.creatorAccountId) throw new Error("Assistant scheduled task has no creator account");
        const resourceContext = await automationResourceContext(currentTask.id);
        // A team member's schedule asks its team, so the answer lands in the team chat; the team runs the work from there.
        const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: currentTask.schedule.timezone });
        const teamRequest = await startTeamAutomationRequest(currentTask.assistantId, currentTask.creatorAccountId, `${currentTask.name} · ${day}`,
          [scheduledPromptText(currentTask.prompt), resourceContext].filter(Boolean).join("\n\n"), run.id);
        if (teamRequest) return;
        const turn = await runPersonalAssistantAutomationTurn(currentTask.creatorAccountId, currentTask.assistantId, run.id, [scheduledPromptText(currentTask.prompt), resourceContext, worktree ? automationWorktreeInstruction : "", currentTask.cleanupAfterRun ? automationCleanupInstruction : ""].filter(Boolean).join("\n\n"), {
          bypassGuardian: currentTask.bypassGuardian,
          worktreeId: worktree?.id, label: "Scheduled", origin: "scheduled", automationProfile: automationProfileContext(currentTask), scheduledAutoRespond: currentTask.autoRespond ?? undefined,
          prepare: async target => {
            destination = target;
            cronStore().target(run.id, target.sessionId, target.engine);
            if (target.isNew) await markCronConversation(currentTask.projectId, target.engine, target.sessionId, currentTask.id, currentTask.ownerNodeId);
            await attachAutomationSecrets(currentTask, currentTask.projectId, target.engine, target.sessionId);
            await bindAutomationConversation(currentTask.id, currentTask.projectId, target.sessionId, target.isNew);
          },
          onStarted: destination => {
            cronStore().started(run.id, destination.sessionId);
            void clusterV2Database().then(db => transitionAutomationExecution(db, run.id, "running", null, destination.sessionId, destination.engine));
          },
        });
        const [turnEngine, ...sessionParts] = turn.topicId.split(":");
        const sessionId = sessionParts.join(":");
        if (!turnEngine || !sessionId) throw new Error("Assistant scheduled turn has no conversation target");
        cronStore().target(run.id, sessionId, turnEngine);
        return;
      }
      const sessionId = await prepareConversation(currentTask);
      destination = { sessionId, engine: currentTask.engine };
      await ensureConversationRecord(currentTask.projectId, currentTask.engine, sessionId, currentTask.ownerNodeId);
      await markCronConversation(currentTask.projectId, currentTask.engine, sessionId, currentTask.id, currentTask.ownerNodeId);
      cronStore().target(run.id, sessionId, currentTask.engine);
      await attachAutomationSecrets(currentTask, currentTask.projectId, currentTask.engine, sessionId);
      await bindAutomationConversation(currentTask.id, currentTask.projectId, sessionId, !currentTask.sessionId);
      const agentcoreGit = currentTask.executionTarget === "agentcore" ? await agentcoreGitFor(currentTask.projectId, worktree!) : undefined;
      const prompt = (remote?: RemoteRun) => queuedCronPrompt(currentTask, run, sessionId, worktree?.id, started => { destination = started; }, agentcoreGit, remote);
      // On AgentCore the turns run in a microVM holding a git clone of this worktree; the conversation itself stays here.
      if (!agentcoreGit) { await prompt(); return; }
      await runOnAgentcore({ projectId: currentTask.projectId, sessionId, runId: run.id, worktree: worktree!, git: agentcoreGit }, prompt);
    }));
    transitionAutomationExecution(await clusterV2Database(), run.id, "succeeded");
    cronStore().finish(run.id, "succeeded", null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (destination) recordTurnFailure(destination.engine, destination.sessionId, message);
    // A used-up budget or an unfinished task is not a broken automation: the run is recorded, the task stays enabled.
    if (error instanceof AutomationIncompleteError || error instanceof Error && /Budget reached:/.test(error.message)) { transitionAutomationExecution(await clusterV2Database(), run.id, "failed", error.message); cronStore().finish(run.id, "failed", error.message); return; }
    if (task.pauseOnFailure) {
      const { id, nextRun, lastRun, ...input } = cronStore().get(task.id)!;
      cronStore().update(id, { ...input, enabled: false });
    }
    transitionAutomationExecution(await clusterV2Database(), run.id, "failed", message);
    cronStore().finish(run.id, "failed", message);
  }
}

export async function dispatchCronTasks(now = Date.now()): Promise<void> {
  if (!flags.startupReady || flags.updatePreparing) return;
  const local = await getClusterNode();
  for (const task of cronStore().list()) {
    // claim() takes the write lock; skip tasks that are not due so a busy database is only waited on when a run is due.
    if (task.ownerNodeId !== local.id || !task.enabled || task.nextRun > now) continue;
    const project = await getProject(task.projectId);
    const tagDatabase = await clusterV2Database();
    const workspace = automationWorkspaceIdentity(tagDatabase, local.id, project?.type ?? "personal");
    const tags = snapshotAutomationTags(tagDatabase, workspace.workspaceId, task.tags, workspace.ownerNodeId);
    const run = cronStore().claim(task.id, local.id, now, tags, automationWorkspaceKey(workspace));
    if (run) void runWhenSlotFree(task, run).catch(error => console.error("Scheduled run persistence failed", error));
  }
}

/** Over a limit, a claimed run waits in line and is written down so a restart does not lose it. */
function runWhenSlotFree(task: CronTask, run: CronRun): Promise<void> {
  // A run that waited starts with the task as it is now, not as it was when the run came due.
  return automationGate.run({ requestId: run.id, automationId: task.id }, async () => {
    const current = cronStore().get(task.id);
    // Turned off or deleted while it waited, for example by pause-on-failure after an earlier run: it does not start.
    if (!current?.enabled) {
      const message = "The automation was turned off while this run waited for its turn.";
      transitionAutomationExecution(await clusterV2Database(), run.id, "cancelled", message);
      cronStore().finish(run.id, "failed", message);
      return;
    }
    await executeCronRun(current, run);
  }, {
    onWait: () => automationQueue().add(run.id, "scheduled", task.id, null),
    onStart: () => automationQueue().remove(run.id),
  }).catch(async error => {
    if (!(error instanceof AutomationQueueFull)) throw error;
    // The line was full: the run is recorded and the automation stays on.
    transitionAutomationExecution(await clusterV2Database(), run.id, "cancelled", error.message);
    cronStore().finish(run.id, "failed", error.message);
  });
}
/** Schedules a team approved used to be saved without a harness. Each gets the one it would be saved with now. */
export async function repairScheduleEngines(): Promise<void> {
  const db = await clusterV2Database();
  ensureWebhookSchema(db);
  for (const { id } of db.prepare("SELECT id FROM webhooks WHERE trigger_kind='schedule' AND execution_mode='agent' AND engine IS NULL").all() as Array<{ id: string }>) {
    db.prepare("UPDATE webhooks SET engine=? WHERE id=?").run(await scheduleEngine(getWebhook(db, id)!), id);
  }
}
export async function startCronScheduler(): Promise<void> {
  await repairScheduleEngines();
  const continuing = new Set<string>();
  for (const task of cronStore().list()) {
    for (const run of cronStore().activeRuns(task.id)) {
      const runId = run.id;
      // Still waiting for a slot when the node stopped: it never started, so it starts again instead of being settled.
      if (automationQueue().has(runId)) {
        continuing.add(runId);
        void runWhenSlotFree(task, run).catch(error => console.error("Scheduled run persistence failed", error));
        continue;
      }
      const target = task.executionMode === "command" ? undefined : await automationRecoveryTarget(task.projectId, runId);
      const recovery = task.executionMode === "command" ? recoverCommandRun(task.projectId, runId) : target ? recoverAgentRun(task.projectId, runId, target) : null;
      if (recovery) {
        continuing.add(runId);
        void automationGate.adopt({ requestId: runId, automationId: task.id }, recovery).then(async ({ status, error }) => {
          if (status !== "succeeded" && task.pauseOnFailure) {
            const current = cronStore().get(task.id);
            if (current?.enabled) {
              const { id, nextRun, lastRun, ...input } = current;
              cronStore().update(id, { ...input, enabled: false });
            }
          }
          transitionAutomationExecution(await clusterV2Database(), runId, status, error, target?.sessionId, target?.engine);
          const historyError = status === "interrupted"
            ? `Node restarted during scheduled run; outcome uncertain. ${error ? `${error} ` : ""}${task.pauseOnFailure ? "Task paused." : "Task will resume at the next scheduled time."}`
            : error;
          cronStore().finish(runId, status === "succeeded" ? "succeeded" : "failed", historyError);
        }).catch(error => console.error("Scheduled run recovery failed", error));
        continue;
      }
      if (!run.sessionId) continue;
      // A switch changes the run's session and engine together. The schedule still names its starting engine.
      const engine = automationRunOf(await clusterV2Database(), runId)?.engine ?? task.engine;
      if (!isHarnessId(engine)) continue;
      const record = await getConversationRecord(task.projectId, engine, run.sessionId);
      const conversationId = record?.conversationId ?? run.sessionId;
      const responder = await getAutoRespond(task.projectId, conversationId);
      if (responder?.sourceRequestId === runId) {
        continuing.add(runId);
        void automationGate.adopt({ requestId: runId, automationId: task.id }, followRecoveredRun(responder)).then(async (error) => {
          const status = error ? "failed" : "succeeded";
          cronStore().finish(runId, status, error?.message ?? null);
          transitionAutomationExecution(await clusterV2Database(), runId, status, error?.message ?? null, run.sessionId!);
        }).catch(error => console.error("Scheduled auto reply recovery failed", error));
        continue;
      }
      const key = `${task.projectId}:${conversationId}`;
      for (const prompt of listQueuedPrompts(key)) if (prompt.requestId === runId) cancelQueuedPrompt(key, prompt.id);
  
    }
  }
  cronStore().recover(Date.now(), continuing);
  setInterval(() => { void dispatchCronTasks().catch(error => console.error("Scheduled dispatch failed", error)); }, 1000).unref();
}
