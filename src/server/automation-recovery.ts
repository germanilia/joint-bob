// After a restart nothing waits on an automation run any more. Its responder is durable, so the run is picked up from it.
import { automationRunError } from "../automation-completion.js";
import { ensureAutomationExecutionSchema, isOpenWebhookRun, transitionAutomationExecution } from "../automation-executions.js";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { getAutoRespond, listActiveAutoResponders, type AutoRespondState } from "../conversation-auto-respond.js";
import { listConversationSegments } from "../conversation-records.js";
import { getProjectWorktree } from "../project-worktrees.js";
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

/** Follow persisted responders. Commands have no safe replay after the process that launched them is lost. */
export async function recoverWebhookRuns(): Promise<void> {
  const startedAt = new Date().toISOString();
  const db = await clusterV2Database();
  const { id: owner } = await getClusterNode();
  ensureAutomationExecutionSchema(db);
  const stranded = db.prepare(`SELECT request_id FROM automation_executions WHERE source_kind='webhook' AND engine='command'
    AND owner_node_id=? AND status IN ('queued','running') AND accepted_at<?`).all(owner, startedAt) as Array<{ request_id: string }>;
  for (const { request_id } of stranded) transitionAutomationExecution(db, request_id, "interrupted", "Node restarted during the webhook command; outcome uncertain. Check what ran before retrying.");
  for (const state of await listActiveAutoResponders()) {
    const requestId = state.sourceRequestId;
    if (!requestId || !isOpenWebhookRun(db, requestId)) continue;
    void followRecoveredRun(state)
      .then((error) => transitionAutomationExecution(db, requestId, error ? "failed" : "succeeded", error?.message ?? null))
      .catch((error) => console.error("Webhook run recovery failed", error));
  }
}
