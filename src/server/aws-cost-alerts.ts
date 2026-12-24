// Raises a project's cost alerts: what its rules find now is compared with what was already raised, kept, and sent. A rule is
// about some AWS accounts of the board or about all of them, which it takes together.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { isAbout, type AlertRule, type AwsCostSettings, type Channels } from "../aws-costs/config.js";
import type { CostDay } from "../aws-costs/costs.js";
import { addDays, DAY_MS, dayOf, HOUR_MS } from "../aws-costs/days.js";
import { addedHourly, type ResourceChange } from "../aws-costs/live.js";
import { applyRules, type Alert, type RuleInput } from "../aws-costs/rules.js";
import { currentAnomalies, ofAll, snapshot, type AccountSnapshot } from "../aws-costs/snapshot.js";
import { monitorsOf, NO_LIMIT, putEntry, rateAt, readEntries, readLive, readSamples, type Board, type Monitor, type Sample } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import { of, sumDays, sumSamples } from "../aws-costs/together.js";
import type { TrailEvent } from "../aws-costs/trail.js";
import { alertMessage, deliverCostMessage } from "./aws-cost-delivery.js";

/** What is new about an account, or what the AI answered. */
export interface News {
  account?: string;
  /** The account's days as they were known before it was read; none when it never was. */
  before?: CostDay[];
  anomalies?: Anomaly[]; changes?: ResourceChange[]; events?: TrailEvent[]; suspicions?: Suspicion[];
  answers?: RuleInput["answers"];
}

/** What an account would have cost an hour at a reading without some changes. */
function without({ at, hourly, services }: Sample, changes: ResourceChange[]): Sample {
  const less = { at, hourly, services: { ...services } };
  for (const change of changes) {
    const { service } = change.resource, more = addedHourly(change) ?? 0;
    less.hourly -= more;
    less.services[service] = (less.services[service] ?? 0) - more;
  }
  return less;
}

const changedSince = (db: DatabaseSync, id: string, since: number): ResourceChange[] => readEntries<ResourceChange>(db, id, "change", { since });

/** What an account cost an hour at a time, and at every reading since. A bill brings other prices with it, and those are no jump, so what was read before it gets its prices: it cost what the reading with the bill did, but for what was started or changed in between. */
function ratesSince(db: DatabaseSync, { id, state: { billedAt = 0 } }: Monitor, at: number): Sample[] {
  const first = rateAt(db, id, at), readings = [first, ...readSamples(db, id, first.at + 1)];
  if (billedAt <= first.at) return readings;
  const billed = rateAt(db, id, billedAt), changes = changedSince(db, id, first.at + 1).filter((change) => change.at <= billedAt);
  return readings.map((reading) => reading.at < billedAt ? { ...without(billed, changes.filter((change) => change.at > reading.at)), at: reading.at } : reading);
}

/** The least that some accounts cost an hour together since a time, and what was started or changed in them after that. */
function lowestSince(db: DatabaseSync, monitors: Monitor[], at: number): ReturnType<RuleInput["lowestSince"]> {
  const rate = sumSamples(monitors.map((monitor) => ratesSince(db, monitor, at)), { complete: true }).reduce((lowest, sample) => sample.hourly <= lowest.hourly ? sample : lowest);
  return { rate, changes: ofAll(monitors, (id) => changedSince(db, id, rate.at + 1)) };
}

/** From when on an account's days can be compared: all that its bill has, or the whole days since it is read. */
const comparableFrom = (db: DatabaseSync, { monitor: { id, settings }, days }: AccountSnapshot): string => settings.bill.enabled ? days[0].day : addDays(dayOf(rateAt(db, id, 0).at), 1);

/** Everything the rules about some accounts are checked with. */
function inputFor(db: DatabaseSync, { settings }: Board, monitors: Monitor[], { account = "", before = [], anomalies = [], changes = [], events = [], suspicions = [], answers = {} }: News, now: number): RuleInput {
  const { accounts, days, live, forecast } = snapshot(db, monitors, settings.monthlyBudgetUsd, now), others = monitors.filter(({ id }) => id !== account);
  return {
    now, days, forecast, live: live!, answers, changes: of(account, changes), events: of(account, events), suspicions: of(account, suspicions),
    before: before.length ? sumDays(accounts.map((item) => item.monitor.id === account ? before : item.days)) : [],
    knownFrom: accounts.map((item) => comparableFrom(db, item)).sort().at(-1)!, lowestSince: (at) => lowestSince(db, monitors, at),
    // What goes on in the accounts that were not read now still does.
    anomalies: [...of(account, anomalies), ...ofAll(others, (id) => currentAnomalies(db, id, now).filter((item) => item.to === null))],
    names: settings.accounts.length > 1 ? Object.fromEntries(settings.accounts.map(({ id, name }) => [id, name])) : {},
  };
}

const raisedBefore = (db: DatabaseSync, projectId: string, now: number): Alert[] => readEntries<Alert>(db, projectId, "alert", { since: now - 60 * DAY_MS, limit: NO_LIMIT });
const scopeOf = ({ accounts }: AlertRule): string => [...accounts].sort().join();

/** Every alert is kept before it is sent, so an interrupted check does not send it twice. */
export async function raiseAlerts(db: DatabaseSync, board: Board, project: string, rules: AlertRule[], news: News): Promise<void> {
  const { projectId, ownerAccountId } = board, now = Date.now(), read = monitorsOf(db, board).filter(({ id, settings }) => settings.enabled && readLive(db, id)), raised = raisedBefore(db, projectId, now);
  const outcomes = [...new Set(rules.map(scopeOf))].flatMap((scope) => {
    const alike = rules.filter((rule) => scopeOf(rule) === scope), monitors = read.filter(({ id }) => isAbout(alike[0], id));
    return monitors.length ? [applyRules(alike, inputFor(db, board, monitors, news, now), raised, randomUUID)] : [];
  }), send = outcomes.flatMap((outcome) => outcome.send);
  for (const alert of [...outcomes.flatMap((outcome) => outcome.resolved), ...send]) putEntry(db, projectId, "alert", alert.id, alert.at, alert);
  await Promise.all(rules.map(async (rule) => {
    const alerts = send.filter((alert) => alert.ruleId === rule.id);
    if (!alerts.length) return;
    const deliveries = await deliverCostMessage(projectId, ownerAccountId, rule.channels, alertMessage(project, alerts));
    for (const alert of alerts) putEntry(db, projectId, "alert", alert.id, alert.at, { ...alert, deliveries });
  }));
}

/** Closes the open alerts that nothing checks any more: their rule was removed or switched off, or their account is not on the board. */
export function closeUnchecked(db: DatabaseSync, projectId: string, { rules, accounts }: AwsCostSettings, now: number): void {
  const isChecked = ({ ruleId, account }: Alert): boolean => rules.some((rule) => rule.id === ruleId && rule.enabled) && (!account || accounts.some(({ id }) => id === account));
  for (const alert of raisedBefore(db, projectId, now)) if (alert.resolvedAt === null && !isChecked(alert)) putEntry(db, projectId, "alert", alert.id, alert.at, { ...alert, resolvedAt: now });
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
  const { id, projectId, ownerAccountId, settings, state } = monitor;
  if (!state.failing || state.failing.told || now - state.failing.since < HOUR_MS) return;
  state.failing.told = true;
  const message = { title: `${project}: the AWS account ${settings.name} cannot be read`, text: `No alert about it can come until this is fixed. ${state.check!.error}`, page: "settings" };
  for (const channels of everyChannel(settings.rules.filter((rule) => isAbout(rule, id)))) await deliverCostMessage(projectId, ownerAccountId, channels, message);
}
