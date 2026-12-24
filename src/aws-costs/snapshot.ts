// What is known about a project's AWS costs, put together from what the checks kept. The page, the alerts, the analysis
// and the reports all read it here, so they all show the same numbers.
import type { DatabaseSync } from "node:sqlite";
import type { Anomaly } from "./anomalies.js";
import type { FactsInput } from "./analysis.js";
import { periodDays } from "./config.js";
import { breakdown, costDays, monthForecast, unbilledRows, type Breakdown, type CostDay, type MonthForecast } from "./costs.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, monthStart, settledThrough } from "./days.js";
import type { LiveRate, ResourceChange } from "./live.js";
import { readBilled, readBilledTotals, readEntries, readLive, readSamples, severalAccounts, type Monitor } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import type { TrailEvent } from "./trail.js";

type Known = Pick<Monitor, "projectId" | "settings" | "state">;

/** Every day up to today, from the first of the month before last (as far back as the forecast and the anomalies look) or from the first day the bill is known. */
export function knownDays(db: DatabaseSync, { projectId, settings, state }: Known, now: number): CostDay[] {
  const from = monthStart(dayOf(now), -2);
  // Credentials that may not read the bill still give what was measured since the first check.
  if (!state.billedAt) {
    const samples = readSamples(db, projectId, dayStart(from));
    return costDays({ rows: [], basis: settings.costBasis, billedAt: 0, samples, now }, dayOf(samples[0]?.at ?? now));
  }
  const start = from < state.billedBy.usage ? state.billedBy.usage : from;
  return costDays({ rows: readBilledTotals(db, projectId, "usage", start, addDays(dayOf(now), 1)), basis: settings.costBasis, billedAt: state.billedAt, now,
    samples: readSamples(db, projectId, dayStart(addDays(settledThrough(state.billedAt), 1)) - DAY_MS, { assumed: true }) }, start);
}

export interface Snapshot { now: number; days: CostDay[]; live: LiveRate | null; forecast: MonthForecast }

export function snapshot(db: DatabaseSync, monitor: Known, now: number): Snapshot {
  const days = knownDays(db, monitor, now), live = readLive(db, monitor.projectId);
  return { now, days, live, forecast: monthForecast(days, monitor.state.forecast, live?.hourly ?? 0, monitor.settings.monthlyBudgetUsd, now) };
}

/** What some days cost by one dimension, next to the same number of days before. Without `details` only the first level. */
export function breakdownOf(db: DatabaseSync, monitor: Known, days: CostDay[], dimension: string, from: string, to: string, details = true): Breakdown {
  const { projectId, settings: { costBasis }, state } = monitor, before = addDays(from, -daysBetween(from, addDays(to, 1)).length), after = addDays(to, 1);
  const rows = (details ? readBilled : readBilledTotals)(db, projectId, dimension, before, after), byService = dimension === "usage" ? rows : readBilledTotals(db, projectId, "usage", before, after);
  const shown = days.filter((day) => day.day >= before && day.day <= to);
  return breakdown([...rows, ...unbilledRows(shown, byService, costBasis, dimension)], costBasis, dimension, from, to, state.billedAt ?? 0,
    { from: state.billedBy[dimension] ?? after, names: dimension === "account" ? state.accountNames : {} });
}

/** A dimension's names by what they cost in the last 90 days. A name's place here gives it its colour, so it has the same one in every panel, period and report. */
export function rankedNames(db: DatabaseSync, monitor: Known, days: CostDay[], dimension: string, now: number): string[] {
  const { from, to } = periodDays("last-90-days", dayOf(now));
  return breakdownOf(db, monitor, days, dimension, from, to, false).rows.map((row) => row.name);
}

/** Anomalies that are still worth attention: those going on, and those of the last two weeks. */
export const currentAnomalies = (db: DatabaseSync, projectId: string, now: number): Anomaly[] =>
  readEntries<Anomaly>(db, projectId, "anomaly", { since: now - 60 * DAY_MS }).filter((item) => item.to === null || item.to >= now - 14 * DAY_MS);

/** What looked suspicious in the last days, the latest first. */
export const recentSuspicions = (db: DatabaseSync, projectId: string, now: number, days: number): Suspicion[] => readEntries<Suspicion>(db, projectId, "suspicion", { since: now - days * DAY_MS, limit: 200 });

/** Everything the AI is told. */
export function factsFor(db: DatabaseSync, monitor: Known, project: string, now: number): FactsInput {
  const { projectId, settings, state } = monitor, { days, live, forecast } = snapshot(db, monitor, now), today = dayOf(now), from = addDays(today, -7), to = addDays(today, -1), since = now - 7 * DAY_MS;
  return { now, project, settings, state, days, live, forecast,
    usageBreakdown: breakdownOf(db, monitor, days, "usage", from, to), regionBreakdown: breakdownOf(db, monitor, days, "region", from, to),
    accountBreakdown: severalAccounts(state) ? breakdownOf(db, monitor, days, "account", from, to) : null, anomalies: currentAnomalies(db, projectId, now),
    suspicions: recentSuspicions(db, projectId, now, 14), changes: readEntries<ResourceChange>(db, projectId, "change", { since }), events: readEntries<TrailEvent>(db, projectId, "event", { since }) };
}
