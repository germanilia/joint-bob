// What a project's AWS costs page shows, put together from what the checks kept.
import type { DatabaseSync } from "node:sqlite";
import type { Analysis, Answer } from "../aws-costs/analysis.js";
import { COST_EXPLORER_REQUEST_USD } from "../aws-costs/billing.js";
import { periodDays, type AwsCostSettings, type Period } from "../aws-costs/config.js";
import { DAY_MS, dayOf, HOUR_MS } from "../aws-costs/days.js";
import type { LiveRate, ResourceChange } from "../aws-costs/live.js";
import type { ReportInfo } from "../aws-costs/report.js";
import type { Alert } from "../aws-costs/rules.js";
import { breakdownOf, currentAnomalies, rankedNames, recentSuspicions, snapshot } from "../aws-costs/snapshot.js";
import { readEntries, readSamples, type Monitor } from "../aws-costs/store.js";
import type { TrailEvent } from "../aws-costs/trail.js";
import { CLOUDWATCH_METRIC_USD } from "../aws-costs/usage.js";
import { costAiWork } from "./aws-cost-ai.js";
import { reportInWork } from "./aws-cost-reports.js";
import { instantStatus } from "./aws-cost-watch.js";
import { checkRunning, nextRun } from "./aws-costs.js";

export interface CostStatus { enabled: boolean; account: string | null; checkedAt: number | null; error: string | null; spent: number; forecast: number; budget: number | null }

/** A project's costs in one line, for lists. */
export function costStatus(db: DatabaseSync, monitor: Monitor, now = Date.now()): CostStatus {
  const { settings, state: { account, check } } = monitor, { forecast } = snapshot(db, monitor, now);
  return { enabled: settings.enabled, account: account?.id ?? null, checkedAt: check?.at ?? null, error: check?.error ?? null, spent: forecast.spent, forecast: forecast.total, budget: forecast.budget };
}

/** Accounts can have thousands of resources; the page lists those that cost most. */
const RESOURCES_SHOWN = 200;

function liveView({ at, hourly, services, resources, usage }: LiveRate) {
  const ranked = [...resources].sort((left, right) => (right.hourly ?? 0) - (left.hourly ?? 0));
  return { at, hourly, services, usage, resourceCount: resources.length, resources: ranked.slice(0, RESOURCES_SHOWN), idle: ranked.filter((resource) => resource.idle).slice(0, RESOURCES_SHOWN) };
}

/** When everything that runs by itself runs next. */
function nextRuns(monitor: Monitor, now: number) {
  const { settings, state, runs } = monitor;
  return {
    check: nextRun(monitor, "check", settings.schedule, state.check?.at ?? now), billing: (state.billedAt ?? now) + settings.billingHours * HOUR_MS,
    analysis: nextRun(monitor, "analysis", settings.analysis.schedule, runs.analysis?.at ?? now),
    reports: Object.fromEntries(settings.reports.map((plan) => [plan.id, nextRun(monitor, plan.id, plan.schedule, runs.reports[plan.id].at)])),
  };
}

/** For how long what looked suspicious stays on the page, and how many of its events. */
const SUSPICION_DAYS = 30, EVENTS_SHOWN = 20;

/** The settings for someone who may only look: without the credentials, who is expected in the account, where alerts and reports go, and what the AI is asked. */
function forViewer({ credentials, security: { enabled, instant }, rules, reports, analysis: { instructions, ...analysis }, ...shown }: AwsCostSettings) {
  return { ...shown, security: { enabled, instant }, analysis, rules: rules.map(({ channels, ...rule }) => rule), reports: reports.map(({ channels, ...plan }) => plan) };
}

/** `canChange`: whether the person who asks may change the settings. */
export function costOverview(db: DatabaseSync, monitor: Monitor, period: Period, canChange: boolean, now = Date.now()) {
  const { projectId, settings, state, runs: { watch, instant, ...runs } } = monitor, { from, to } = periodDays(period, dayOf(now)), { days, live, forecast } = snapshot(db, monitor, now);
  const by = (dimension: string) => breakdownOf(db, monitor, days, dimension, from, to, false), { paid } = state;
  return {
    settings: canChange ? settings : forViewer(settings), /** Named by whoever saves others in their place. */ savedAt: monitor.updatedAt, account: state.account ?? null, accountNames: state.accountNames, sources: { ...state.sources, ...(settings.security.enabled && watch ? { security: watch } : {}) }, instant: canChange ? instantStatus(monitor) : null, check: state.check ?? null, billedAt: state.billedAt ?? null, runs, next: nextRuns(monitor, now),
    working: { check: checkRunning(projectId), ...costAiWork(projectId), report: reportInWork(projectId) },
    paid: { ...paid, usd: paid.costExplorer * COST_EXPLORER_REQUEST_USD + paid.metrics * CLOUDWATCH_METRIC_USD },
    period, services: by("usage"), regions: by("region"), accounts: by("account"), ranked: rankedNames(db, monitor, days, "usage", now),
    forecast, live: live && liveView(live), samples: readSamples(db, projectId, now - 7 * DAY_MS).map(({ at, hourly }) => ({ at, hourly })),
    anomalies: currentAnomalies(db, projectId, now), suspicions: recentSuspicions(db, projectId, now, SUSPICION_DAYS).map((item) => ({ ...item, count: item.events.length, events: item.events.slice(-EVENTS_SHOWN) })), changes: readEntries<ResourceChange>(db, projectId, "change", { since: now - 7 * DAY_MS, limit: 20 }),
    alerts: readEntries<Alert>(db, projectId, "alert", { limit: 200 }).map((alert) => canChange ? alert : { ...alert, deliveries: [] }), analyses: readEntries<Analysis | Answer>(db, projectId, "analysis", { limit: 30 }), reports: readEntries<ReportInfo>(db, projectId, "report"),
  };
}

export type CostOverview = ReturnType<typeof costOverview>;

/** One dimension of the bill with everything below each of its names. */
export function costBreakdown(db: DatabaseSync, monitor: Monitor, dimension: string, period: Period, now = Date.now()) {
  const { from, to } = periodDays(period, dayOf(now)), { days } = snapshot(db, monitor, now);
  return { ...breakdownOf(db, monitor, days, dimension, from, to), ranked: rankedNames(db, monitor, days, dimension, now) };
}

const ACTIVITY_PAGE = 50;
export type ActivityItem = { type: "change"; at: number; change: ResourceChange } | { type: "event"; at: number; event: TrailEvent };

/** What started, stopped and was changed, the newest first, one page at a time. */
export function costActivity(db: DatabaseSync, { projectId }: Monitor, only: "change" | "event" | null, page: number): { items: ActivityItem[]; more: boolean } {
  const limit = (page + 1) * ACTIVITY_PAGE + 1;
  const items: ActivityItem[] = [
    ...(only === "event" ? [] : readEntries<ResourceChange>(db, projectId, "change", { limit }).map((change) => ({ type: "change" as const, at: change.at, change }))),
    ...(only === "change" ? [] : readEntries<TrailEvent>(db, projectId, "event", { limit }).map((event) => ({ type: "event" as const, at: event.at, event }))),
  ];
  const ranked = items.sort((left, right) => right.at - left.at);
  return { items: ranked.slice(page * ACTIVITY_PAGE, limit - 1), more: ranked.length >= limit };
}
