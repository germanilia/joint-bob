// After a restart nothing waits on an automation run any more. Its responder is durable, so the run is picked up from it.
import { automationRunError } from "../automation-completion.js";
import { ensureAutomationExecutionSchema, transitionAutomationExecution } from "../automation-executions.js";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { getAutoRespond, listActiveAutoResponders, stopAutoRespond, type AutoRespondState } from "../conversation-auto-respond.js";
import { listConversationSegments } from "../conversation-records.js";
import { getProjectWorktree, listProjectWorktrees } from "../project-worktrees.js";
import { AutomationCommandInterrupted, followAutomationCommand } from "./automation-command.js";
import { requestRecoveryTarget, waitForTurnRecovery } from "../update-recovery.js";
import { wakePersistedRequestQueue } from "./conversation-prompt.js";
import { automationGate, automationQueue } from "./automation-gate.js";

export async function automationRecoveryTarget(projectId: string, requestId: string) {
  return await requestRecoveryTarget(projectId, requestId) ?? await wakePersistedRequestQueue(projectId, requestId);
}
import { observeAutoResponder } from "./auto-respond-recovery.js";
import { removeAutomationWorktree } from "./automation-worktree.js";

/** Removes the worktree the run opened for itself; a worktree the run did not create stays. */
async function removeRunWorktree(state: AutoRespondState): Promise<void> {
  const record = (await listConversationSegments(state.projectId, state.conversationId)).at(-1);
  if (!record?.worktree) return;
  const worktree = await getProjectWorktree(state.projectId, record.worktree.id);
  if (worktree?.name.endsWith(` ${state.sourceRequestId}`)) await removeAutomationWorktree(worktree);
}

/** Follows a run's responder to its end, cleans up, and returns how the run went wrong, or null. */
export async function followRecoveredRun(state: AutoRespondState): Promise<Error | null> {
  await observeAutoResponder(state);
  const ended = (await getAutoRespond(state.projectId, state.conversationId))!;
  try { await removeRunWorktree(ended); }
  catch (error) { return new Error(`Cleanup failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  return automationRunError(ended);
}

interface RecoveredRun { status: "succeeded" | "failed" | "interrupted"; error: string | null }

export async function recoverAgentRun(projectId: string, requestId: string, target: NonNullable<Awaited<ReturnType<typeof requestRecoveryTarget>>>): Promise<RecoveredRun> {
  const receipt = await waitForTurnRecovery(projectId, target.conversationId, requestId);
  const responder = await getAutoRespond(projectId, target.conversationId);
  // Older nodes failed the review lookup after the harness had already returned. Let the existing
  // responder inspect that answer. A missing responder or any other failed receipt stays interrupted.
  const lostReview = receipt?.status === "failed" && receipt.error === "Scheduled conversation activity not found"
    && responder?.sourceRequestId === requestId && responder.status === "active";
  if (receipt?.status !== "completed" && !lostReview) {
    const error = receipt?.error ?? "The restart interrupted the run and its result could not be confirmed.";
    if (responder?.sourceRequestId === requestId && responder.status === "active") await stopAutoRespond(projectId, target.conversationId, "turn-failed", error);
    return { status: "interrupted", error };
  }
  if (responder?.sourceRequestId === requestId) {
    transitionAutomationExecution(await clusterV2Database(), requestId, "running", null, target.sessionId, target.engine);
    const error = await followRecoveredRun(responder);
    return { status: error ? "failed" : "succeeded", error: error?.message ?? null };
  }
  const error = await cleanRecoveredWorktree(projectId, requestId, null);
  return { status: error ? "failed" : "succeeded", error };
}

async function cleanRecoveredWorktree(projectId: string, requestId: string, failure: string | null): Promise<string | null> {
  try {
    const worktree = (await listProjectWorktrees(projectId)).find(worktree => worktree.name.endsWith(` ${requestId}`));
    if (worktree) await removeAutomationWorktree(worktree);
    return failure;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `${failure ? `${failure}. ` : ""}Cleanup failed: ${detail}`;
  }
}

export async function recoverCommandRun(projectId: string, requestId: string): Promise<RecoveredRun> {
  let failure: string | null = null;
  try { await followAutomationCommand(projectId, requestId); }
  catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    if (error instanceof AutomationCommandInterrupted) return { status: "interrupted", error: failure };
  }
  const error = await cleanRecoveredWorktree(projectId, requestId, failure);
  return { status: error ? "failed" : "succeeded", error };
}

/** Follow persisted responders and supervised commands. Neither is dispatched again. */
export async function recoverWebhookRuns(): Promise<void> {
  const startedAt = new Date().toISOString();
  const db = await clusterV2Database();
  const { id: owner } = await getClusterNode();
  ensureAutomationExecutionSchema(db);
  const stranded = (db.prepare(`SELECT request_id, source_id, project_id, engine FROM automation_executions WHERE source_kind='webhook'
    AND owner_node_id=? AND status IN ('queued','running') AND accepted_at<?`).all(owner, startedAt) as Array<{ request_id: string; source_id: string; project_id: string; engine: string | null }>)
    // A call still waiting for a slot never started, so it is started again (resumeQueuedWebhookRuns), not settled.
    .filter(({ request_id }) => !automationQueue().has(request_id));
  const attached = new Set<string>();
  for (const { request_id, source_id, project_id, engine } of stranded) {
    const target = engine === "command" ? undefined : await automationRecoveryTarget(project_id, request_id);
    const recovery = engine === "command" ? recoverCommandRun(project_id, request_id) : target ? recoverAgentRun(project_id, request_id, target) : null;
    if (!recovery) continue;
    attached.add(request_id);
    void automationGate.adopt({ requestId: request_id, automationId: source_id }, recovery).then(({ status, error }) => transitionAutomationExecution(db, request_id, status, error, target?.sessionId, target?.engine))
      .catch(error => console.error("Webhook run recovery failed", error));
  }
  for (const state of await listActiveAutoResponders()) {
    const requestId = state.sourceRequestId;
    if (!requestId || attached.has(requestId)) continue;
    const run = stranded.find(entry => entry.request_id === requestId && entry.project_id === state.projectId);
    if (!run) continue;
    attached.add(requestId);
    const segment = (await listConversationSegments(state.projectId, state.conversationId)).at(-1);
    if (segment) transitionAutomationExecution(db, requestId, "running", null, segment.sessionId, segment.engine);
    // A responder can outlive its first turn's receipt. It still holds a slot until it stops.
    void automationGate.adopt({ requestId, automationId: run.source_id }, followRecoveredRun(state))
      .then((error) => transitionAutomationExecution(db, requestId, error ? "failed" : "succeeded", error?.message ?? null))
      .catch((error) => console.error("Webhook run recovery failed", error));
  }
  for (const { request_id } of stranded) if (!attached.has(request_id)) {
    transitionAutomationExecution(db, request_id, "interrupted", "The node restarted before the webhook run recorded an outcome. Check what ran before retrying.");
  }
}
