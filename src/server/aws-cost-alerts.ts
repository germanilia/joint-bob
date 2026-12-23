// Raises a project's cost alerts: what its rules find now is compared with what was already raised, kept, and sent.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AlertRule, AwsCostSettings, Channels } from "../aws-costs/config.js";
import { DAY_MS, HOUR_MS } from "../aws-costs/days.js";
import { applyRules, type Alert, type RuleInput } from "../aws-costs/rules.js";
import { NO_LIMIT, putEntry, readEntries, type Monitor } from "../aws-costs/store.js";
import { alertMessage, deliverCostMessage } from "./aws-cost-delivery.js";

const raisedBefore = (db: DatabaseSync, projectId: string, now: number): Alert[] => readEntries<Alert>(db, projectId, "alert", { since: now - 60 * DAY_MS, limit: NO_LIMIT });

/** Every alert is kept before it is sent, so an interrupted check does not send it twice. */
export async function raiseAlerts(db: DatabaseSync, monitor: Monitor, project: string, rules: AlertRule[], input: RuleInput): Promise<void> {
  const { projectId, ownerAccountId } = monitor, { send, resolved } = applyRules(rules, input, raisedBefore(db, projectId, input.now), randomUUID);
  for (const alert of [...resolved, ...send]) putEntry(db, projectId, "alert", alert.id, alert.at, alert);
  await Promise.all(rules.map(async (rule) => {
    const alerts = send.filter((alert) => alert.ruleId === rule.id);
    if (!alerts.length) return;
    const deliveries = await deliverCostMessage(projectId, ownerAccountId, rule.channels, alertMessage(project, alerts));
    for (const alert of alerts) putEntry(db, projectId, "alert", alert.id, alert.at, { ...alert, deliveries });
  }));
}

/** Closes the open alerts of rules that were removed or switched off: nothing checks them any more. */
export function closeAlertsWithoutRule(db: DatabaseSync, projectId: string, { rules }: AwsCostSettings, now: number): void {
  for (const alert of raisedBefore(db, projectId, now)) {
    if (alert.resolvedAt === null && !rules.some((rule) => rule.id === alert.ruleId && rule.enabled)) putEntry(db, projectId, "alert", alert.id, alert.at, { ...alert, resolvedAt: now });
  }
}

const distinct = <T>(items: Array<T | null>): T[] => [...new Map(items.filter((item): item is T => item !== null).map((item) => [JSON.stringify(item), item])).values()];

/** Everywhere the rules send to, each place once. */
function everyChannel(rules: AlertRule[]): Channels[] {
  const all = rules.filter((rule) => rule.enabled).map((rule) => rule.channels), ntfy = distinct(all.map((channels) => channels.ntfy)), telegram = distinct(all.map((channels) => channels.telegram));
  return Array.from({ length: Math.max(1, ntfy.length, telegram.length) }, (_, index) => ({
    inApp: index === 0 && all.some((channels) => channels.inApp), push: index === 0 && all.some((channels) => channels.push), ntfy: ntfy[index] ?? null, telegram: telegram[index] ?? null }));
}

/** Checks that have failed for an hour are told once. Alerts that can no longer come must not look like good news. */
export async function tellFailing(monitor: Monitor, project: string, now: number): Promise<void> {
  const { projectId, ownerAccountId, settings, state } = monitor;
  if (!state.failing || state.failing.told || now - state.failing.since < HOUR_MS) return;
  state.failing.told = true;
  const message = { title: `${project}: AWS costs cannot be read`, text: `No alert about them can come until this is fixed. ${state.check!.error}`, page: "settings" };
  for (const channels of everyChannel(settings.rules)) await deliverCostMessage(projectId, ownerAccountId, channels, message);
}
