import { AutomationGate, QueueStore, runsAtOnce, runsWaiting } from "../automation-concurrency.js";
import { readPersistedBackgroundTask } from "../background-tasks.js";
import { resolveDataDirectory } from "../data-directory.js";
import { commandTaskIdentity } from "./automation-command.js";
import { maxConcurrentAutomations } from "../settings.js";
import { settingsDatabase } from "../settings-store.js";

/** One gate per node: the limits are on the machine the runs use up. */
export const automationGate = new AutomationGate({
  global: maxConcurrentAutomations,
  perAutomation: id => runsAtOnce(storedLimit(id, "max_concurrent")),
  waiting: id => runsWaiting(storedLimit(id, "max_queued")),
});

/** What an automation saved for a limit; 0 when it saved none, or is gone. */
function storedLimit(id: string, column: "max_concurrent" | "max_queued"): number {
  const row = settingsDatabase().prepare(`SELECT ${column} AS stored FROM webhooks WHERE id = ?`).get(id) as { stored: number } | undefined;
  return row?.stored ?? 0;
}

/** A slot already starting an agent has left the restart queue but may have no session yet.
 * Only a command that has reached its supervisor can safely ride through an update. */
export function automationBlocksUpdate(): boolean {
  return automationGate.runningRequests().some(requestId => {
    const task = readPersistedBackgroundTask(resolveDataDirectory(), requestId);
    if (!task || task.status === "unknown") return true;
    const row = settingsDatabase().prepare("SELECT project_id FROM automation_executions WHERE request_id = ?").get(requestId) as { project_id: string };
    return task.identity !== commandTaskIdentity(row.project_id, requestId);
  });
}

let queue: QueueStore | undefined;
/** The runs waiting for a slot, kept across restarts. */
export function automationQueue(): QueueStore {
  queue ??= new QueueStore(settingsDatabase());
  return queue;
}
