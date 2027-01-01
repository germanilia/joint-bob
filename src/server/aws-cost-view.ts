// What a project's Control panel shows, put together from what the checks kept: of every account on the board, or of those the
// person picked.
import type { DatabaseSync } from "node:sqlite";
import { COLOURED } from "../../public/app/aws-cost-charts.js";
import { isMonitor } from "../../public/app/aws-costs-monitors.js";
import type { Analysis, Answer } from "../aws-costs/analysis.js";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { COST_EXPLORER_REQUEST_USD } from "../aws-costs/billing.js";
import { dismissedNotices, shownOf, stillShown } from "../aws-costs/dismissed.js";
import { billEvery, isAbout, periodDays, serviceOf, type AwsCostSettings, type Condition, type Period } from "../aws-costs/config.js";
import { DAY_MS, dayOf } from "../aws-costs/days.js";
import type { ResourceChange } from "../aws-costs/live.js";
import { CLOUDWATCH_METRIC_USD } from "../aws-costs/metrics.js";
import { sum } from "../aws-costs/numbers.js";
import type { ReportInfo } from "../aws-costs/report.js";
import { sift, tellsOf, type Alert, type Things } from "../aws-costs/rules.js";
import { asListed, gathered } from "../aws-costs/scaling.js";
import { accountSnapshot, breakdownOf, currentAnomalies, deedsOf, joined, knownAccounts, ofAll, pickedAccounts, rankedNames, recentSuspicions, snapshot, type AccountSnapshot } from "../aws-costs/snapshot.js";
import { monitorsOf, NO_LIMIT, readEntries, readEntry, readSamples, type AccountEntryKind, type Board, type Monitor, type Sample } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import { of, sumSamples, type Of, type SharedRate } from "../aws-costs/together.js";
import type { TrailEvent } from "../aws-costs/trail.js";
import { costAiWork } from "./aws-cost-ai.js";
import { isKilling } from "./aws-cost-kill.js";
import { reportInWork } from "./aws-cost-reports.js";
import { instantStatus } from "./aws-cost-watch.js";
import { checkRunning, nextAnalysis, nextCheck, nextReport } from "./aws-costs.js";

export interface CostStatus { enabled: boolean; /** The number of the AWS account, or the id of the organization, where there is one account and it is known. */ account: string | null; /** How many are on the board. */ accounts: number; checkedAt: number | null; error: string | null; spent: number; forecast: number; budget: number | null }

/** A project's costs in one line, for lists. */
export function costStatus(db: DatabaseSync, board: Board, now = Date.now()): CostStatus {
  const { settings } = board, all = monitorsOf(db, board), followed = pickedAccounts(all, []), { forecast } = snapshot(db, knownAccounts(followed), settings.monthlyBudgetUsd, now);
  const checks = followed.flatMap(({ settings: { name }, state: { check } }) => check ? [{ ...check, name }] : []), failed = checks.find((check) => check.error);
  return { enabled: settings.enabled, account: all.length === 1 ? all[0].state.account?.id ?? null : null, accounts: all.length, checkedAt: checks.length ? Math.max(...checks.map((check) => check.at)) : null,
    error: failed ? `${all.length > 1 ? `${failed.name}: ` : ""}${failed.error}` : null, spent: forecast.spent, forecast: forecast.total, budget: forecast.budget };
}

/** What an alert that waits for such a thing told of in an account, as it is kept. */
export function toldOf(db: DatabaseSync, { kind }: Condition, account: string, subject: string): Things {
  const id = subject.slice(account.length + 1), one = <T extends object>(waitsFor: Condition["kind"], entry: AccountEntryKind, key = id): Array<Of<T>> => { const item = kind === waitsFor && readEntry<T>(db, account, entry, key); return item ? of(account, [item]) : []; };
  return { names: {}, anomalies: one<Anomaly>("anomaly", "anomaly"), changes: one<ResourceChange>("resource", "change"), events: one<TrailEvent>("event", "event"), suspicions: one<Suspicion>("suspicion", "suspicion", id.slice(0, id.lastIndexOf("|"))) };
}

/** Tells whether an alert was raised by a rule that would not raise it any more, as it is set up now. That is what nobody wants to be told of, so it is not listed either. */
function isUnwanted(db: DatabaseSync, { rules }: AwsCostSettings): (alert: Alert) => boolean {
  return (alert) => {
    const { ruleId, account, subject } = alert, rule = rules.find(({ id }) => id === ruleId);
    return rule !== undefined && account !== undefined && (!isAbout(rule, account) || tellsOf(rule, alert, toldOf(db, rule.condition, account, subject)) === false);
  };
}

/** An alert as the left bar lists it. `going` is false for something that happened, which has no end to wait for. */
export interface WaitingAlert { id: string; title: string; at: number; going: boolean }
/** How long something that happened stays in the left bar, and the most alerts a project has there. */
const HAPPENED_MS = 7 * DAY_MS, OPEN_MS = 60 * DAY_MS, WAITING_SHOWN = 20;

/** The alerts of a project that still go on, and what happened within the last week. */
export function waitingAlerts(db: DatabaseSync, { projectId, settings }: Board, now = Date.now()): WaitingAlert[] {
  const isShown = stillShown(db, projectId), isOut = isUnwanted(db, settings);
  return readEntries<Alert>(db, projectId, "alert", { since: now - OPEN_MS }).filter((alert) => isShown("alert", alert, alert.sentAt)).filter(({ at, sentAt, resolvedAt }) => resolvedAt === null || resolvedAt === at && sentAt > now - HAPPENED_MS)
    .filter((alert) => !isOut(alert)).slice(0, WAITING_SHOWN).map(({ id, title, sentAt, resolvedAt }) => ({ id, title, at: sentAt, going: resolvedAt === null }));
}

/** Accounts can have thousands of resources; the page lists those that cost most. */
const RESOURCES_SHOWN = 200;

function liveView(live: SharedRate) {
  const { at, hourly, services, usage } = live, ranked = asListed(live).sort((left, right) => (right.hourly ?? 0) - (left.hourly ?? 0));
  return { at, hourly, services, usage, resourceCount: ranked.length, resources: ranked.slice(0, RESOURCES_SHOWN), idle: ranked.filter((resource) => resource.idle).slice(0, RESOURCES_SHOWN) };
}

/** What each monitor watches in some accounts and how much is wrong there, by its id; null for one that was not read yet. */
function watchedBy({ rules }: AwsCostSettings, monitors: Monitor[]): Record<string, { count: number; names: string[]; problems: number } | null> {
  return Object.fromEntries(rules.filter(isMonitor).map((rule) => {
    const known = monitors.flatMap(({ id, state }) => isAbout(rule, id) ? state.health?.rules[rule.id] ?? [] : []), watched = known.flatMap((item) => Object.values(item.watched));
    return [rule.id, known.length ? { count: sum(watched.map(({ count }) => count)), names: watched.flatMap(({ names }) => names), problems: known.flatMap(({ problems }) => problems.filter(({ told }) => told)).length } : null];
  }));
}

/** The line of the cost an hour needs no more than one point for every few minutes. */
const POINT_MS = 5 * 60_000;
const points = (samples: Sample[]): Array<Pick<Sample, "at" | "hourly">> => [...new Map(samples.map(({ at, hourly }) => [Math.floor(at / POINT_MS), { at, hourly }])).values()];

/** What the person who looks may do: change the settings, and use the kill switches. */
interface May { write: boolean; kills: boolean }

/** How one of the accounts is doing. */
function accountView(monitor: Monitor, { live, forecast }: AccountSnapshot, { write, kills }: May, now: number) {
  const { id, settings, state, runs: { watch, kill } } = monitor, { name, enabled, bill, security } = settings, { paid } = state, service = serviceOf(settings);
  return {
    id, name, service, awsId: state.account?.id ?? null, /** What an organization of OpenAI is called there. */ title: service === "aws" ? null : state.account?.arn ?? null, enabled, working: checkRunning(id), check: state.check ?? null, sources: { ...state.sources, ...(security.enabled && watch ? { security: watch } : {}) }, instant: write ? instantStatus(monitor) : null,
    billed: bill.enabled, billedAt: state.billedAt ?? null, calculatedFrom: state.calculatedFrom ?? null, next: { check: nextCheck(monitor, state.check?.at ?? now), billing: bill.enabled ? (state.billedAt ?? now) + billEvery(settings) : null },
    /** Its kill switch, for whoever may use it. */
    kill: settings.kill && write && kills ? { going: isKilling(id), last: kill ?? null } : null,
    paid: { ...paid, usd: paid.costExplorer * COST_EXPLORER_REQUEST_USD + paid.metrics * CLOUDWATCH_METRIC_USD }, hourly: live?.hourly ?? null, spent: forecast.spent, forecast: forecast.total,
  };
}

/** The most alerts on the page. */
export const ALERTS_SHOWN = 200;
/** For how long what looked suspicious stays on the page, and how many of its events. */
const SUSPICION_DAYS = 30, EVENTS_SHOWN = 20;

/** Of what looked suspicious the last events, and how many there were. */
const shortened = <T extends Suspicion>(items: T[]) => items.map((item) => ({ ...item, count: item.events.length, events: item.events.slice(-EVENTS_SHOWN) }));

export const withoutKills = (settings: AwsCostSettings): AwsCostSettings => ({ ...settings, accounts: settings.accounts.map(({ kill, ...account }) => account) });
/** The settings for someone who may only look: without the credentials and the kill switches, who is expected in the accounts, where alerts and reports go, and what the AI is asked. */
function forViewer({ accounts, rules, reports, analysis: { instructions, ...analysis }, ...shown }: AwsCostSettings) {
  return { ...shown, analysis, accounts: accounts.map(({ credentials, kill, security: { expected, ...security }, ...account }) => ({ ...account, security })), rules: rules.map(({ channels, ...rule }) => rule), reports: reports.map(({ channels, ...plan }) => plan) };
}
const settingsFor = (settings: AwsCostSettings, { write, kills }: May) => !write ? forViewer(settings) : kills ? settings : withoutKills(settings);

/** The names in the order that gives them their colours. Every name keeps the one it has when all accounts are shown; what is only seen among some of them takes those that are free. */
function coloured(all: string[], here: string[]): string[] {
  const first = all.slice(0, COLOURED), others = here.filter((name) => !first.includes(name));
  return [...first.map((name) => here.includes(name) ? name : others.shift() ?? name), ...others];
}

/** What the person wants to see. */
interface Picked { accounts: string[]; period: Period }

/** Everything the page shows at first, to someone who may do so much with it. */
export function costBoard(db: DatabaseSync, board: Board, { accounts, period }: Picked, may: May, now = Date.now()) {
  const { projectId, settings, runs } = board, monitors = monitorsOf(db, board), each = new Map(monitors.map((monitor) => [monitor, accountSnapshot(db, monitor, now)])), picked = pickedAccounts(monitors, accounts), shown = knownAccounts(picked);
  // What the accounts may cost together says nothing about some of them.
  const budget = monitors.every((monitor) => !monitor.settings.enabled || picked.includes(monitor)) ? settings.monthlyBudgetUsd : null, of = (some: Monitor[]) => joined(some.map((monitor) => each.get(monitor)!), budget, now), known = of(shown);
  const { from, to } = periodDays(period, dayOf(now)), by = (dimension: string) => breakdownOf(db, known, dimension, from, to, false), views = monitors.map((monitor) => accountView(monitor, each.get(monitor)!, may, now));
  const isShown = stillShown(db, projectId), isOut = isUnwanted(db, settings), inPicked = ({ account }: { account?: string }): boolean => !account || picked.some(({ id }) => id === account);
  const { listed, suppressed } = sift(settings.rules, { anomalies: ofAll(picked, (id) => currentAnomalies(db, id, now)).filter((item) => isShown("anomaly", item)), suspicions: ofAll(picked, (id) => recentSuspicions(db, id, now, SUSPICION_DAYS)).filter((item) => isShown("suspicion", item, item.last)) });
  return {
    settings: settingsFor(settings, may), /** Named by whoever saves others in their place. */ savedAt: board.updatedAt, accounts: views, picked: picked.map(({ id }) => id),
    runs, next: { analysis: nextAnalysis(board, runs.analysis?.at ?? now), reports: Object.fromEntries(settings.reports.map((plan) => [plan.id, nextReport(board, plan)])) },
    working: { check: picked.some(({ id }) => checkRunning(id)), ...costAiWork(projectId), report: reportInWork(projectId) },
    paid: { costExplorer: sum(views.map(({ paid }) => paid.costExplorer)), metrics: sum(views.map(({ paid }) => paid.metrics)), usd: sum(views.map(({ paid }) => paid.usd)) },
    monitors: watchedBy(settings, picked), period, services: by("usage"), regions: by("region"), byAccount: by("account"), ranked: coloured(rankedNames(db, of(knownAccounts(monitors)), "usage"), rankedNames(db, known, "usage")),
    forecast: known.forecast, live: known.live && liveView(known.live), samples: points(sumSamples(shown.map(({ id }) => readSamples(db, id, now - 7 * DAY_MS)))),
    anomalies: listed.anomalies, suspicions: shortened(listed.suspicions), /** What the alerts leave out, for whoever looks for it. */ suppressed: { ...suppressed, suspicions: shortened(suppressed.suspicions) },
    changes: gathered(ofAll(picked, (id) => readEntries<ResourceChange>(db, id, "change", { since: now - 7 * DAY_MS, limit: NO_LIMIT }))).filter((item) => isShown("change", item)).sort((left, right) => right.at - left.at).slice(0, 20),
    alerts: readEntries<Alert>(db, projectId, "alert", { limit: ALERTS_SHOWN }).filter(inPicked).filter((alert) => isShown("alert", alert, alert.sentAt) && !isOut(alert)).map((alert) => may.write ? alert : { ...alert, deliveries: [] }), analyses: readEntries<Analysis | Answer>(db, projectId, "analysis", { limit: 30 }).flatMap((item) => shownOf(item, isShown) ?? []), dismissedNotices: dismissedNotices(db, projectId), reports: readEntries<ReportInfo>(db, projectId, "report"),
  };
}

export type CostBoard = ReturnType<typeof costBoard>;

/** One dimension of the costs with everything below each of its names. */
export function costBreakdown(db: DatabaseSync, board: Board, { accounts, period }: Picked, dimension: string, now = Date.now()) {
  const monitors = monitorsOf(db, board), { from, to } = periodDays(period, dayOf(now)), known = snapshot(db, knownAccounts(pickedAccounts(monitors, accounts)), null, now);
  return { ...breakdownOf(db, known, dimension, from, to), ranked: coloured(rankedNames(db, snapshot(db, knownAccounts(monitors), null, now), dimension), rankedNames(db, known, dimension)) };
}

const ACTIVITY_PAGE = 50;
export type ActivityItem = { type: "change"; at: number; change: Of<ResourceChange> } | { type: "event"; at: number; event: Of<TrailEvent> };

/** What started, stopped and was changed, the newest first, one page at a time. What scales by itself is one entry a day. */
export function costActivity(db: DatabaseSync, board: Board, accounts: string[], only: "change" | "event" | null, page: number): { items: ActivityItem[]; more: boolean } {
  const limit = (page + 1) * ACTIVITY_PAGE + 1, picked = pickedAccounts(monitorsOf(db, board), accounts);
  const items: ActivityItem[] = [
    ...(only === "event" ? [] : gathered(ofAll(picked, (id) => readEntries<ResourceChange>(db, id, "change", { limit: NO_LIMIT }))).map((change) => ({ type: "change" as const, at: change.at, change }))),
    ...(only === "change" ? [] : ofAll(picked, (id) => deedsOf(db, id, limit)).map((event) => ({ type: "event" as const, at: event.at, event }))),
  ];
  const ranked = items.sort((left, right) => right.at - left.at);
  return { items: ranked.slice(page * ACTIVITY_PAGE, limit - 1), more: ranked.length >= limit };
}
