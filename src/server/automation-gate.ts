import { AutomationGate, QueueStore, runsAtOnce, runsWaiting } from "../automation-concurrency.js";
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

let queue: QueueStore | undefined;
/** The runs waiting for a slot, kept across restarts. */
export function automationQueue(): QueueStore {
  queue ??= new QueueStore(settingsDatabase());
  return queue;
}
