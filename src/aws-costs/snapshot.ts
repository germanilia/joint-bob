// What is known about the AWS costs of a board, put together from what the checks of its accounts kept: of all of them, or of
// those that somebody picked. The page, the alerts, the analysis and the reports all read it here, so they all show the same
// numbers.
import type { DatabaseSync } from "node:sqlite";
import type { Anomaly } from "./anomalies.js";
import type { FactsInput } from "./analysis.js";
import { dismissedFindings } from "./dismissed.js";
import type { BilledRow } from "./billing.js";
import { periodDays } from "./config.js";
import { breakdown, costDays, monthForecast, unbilledRows, type Breakdown, type CostDay, type MonthForecast } from "./costs.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, monthStart, settledThrough } from "./days.js";
import type { LiveRate, ResourceChange } from "./live.js";
import { sift } from "./rules.js";
import { gathered, isScaling } from "./scaling.js";
import { NO_LIMIT, readBilled, readBilledTotals, readEntries, readLive, readSamples, severalAccounts, type Board, type Monitor } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import { of, sumDays, sumForecasts, sumRates, type Of, type SharedRate } from "./together.js";
import type { TrailEvent } from "./trail.js";

type Known = Pick<Monitor, "id" | "settings" | "state">;

/** Those of some things that fit, or all of them when none does. */
const narrowed = <T>(items: T[], fits: (item: T) => boolean): T[] => {
  const some = items.filter(fits);
  return some.length ? some : items;
};
/** The accounts of a board that somebody picked. When none is, those that are followed; and all of them while the board is paused. */
export const pickedAccounts = (all: Monitor[], picked: string[]): Monitor[] => narrowed(all, ({ id, settings }) => picked.length ? picked.includes(id) : settings.enabled);
/** Those of them something is known about. One that was never read has nothing to add, and would leave nothing to compare with. */
export const knownAccounts = (picked: Monitor[]): Monitor[] => narrowed(picked, ({ state }) => state.account !== undefined);

/** Every day of an account up to today, from the first of the month before last (as far back as the forecast and the anomalies look) or from the first day anything is known about. */
export function knownDays(db: DatabaseSync, { id, settings, state }: Known, now: number): CostDay[] {
  const from = monthStart(dayOf(now), -2), today = dayOf(now), basis = settings.costBasis, later = (day: string): string => day > from ? day : from;
  if (!settings.bill.enabled) {
    const start = later(state.calculatedFrom ?? today);
    return costDays({ rows: readBilledTotals(db, id, "usage", start, addDays(today, 1)), basis, billedAt: 0, samples: [], now }, start);
  }
  // Credentials that may not read the bill still give what was measured since the first check.
  if (!state.billedAt) {
    const samples = readSamples(db, id, dayStart(from));
    return costDays({ rows: [], basis, billedAt: 0, samples, now }, dayOf(samples[0]?.at ?? now));
  }
  const start = later(state.billedBy.usage);
  // OpenAI's bill has today's use too, and what an hour cost there says nothing about the hours around it.
  return costDays({ rows: readBilledTotals(db, id, "usage", start, addDays(today, 1)), basis, billedAt: state.billedAt, now,
    samples: settings.service ? [] : readSamples(db, id, dayStart(addDays(settledThrough(state.billedAt), 1)) - DAY_MS, { assumed: true }) }, start);
}

export interface AccountSnapshot { monitor: Known; days: CostDay[]; live: LiveRate | null; forecast: MonthForecast }
/** Some accounts, each by itself and all together. */
export interface Snapshot { now: number; accounts: AccountSnapshot[]; days: CostDay[]; live: SharedRate | null; forecast: MonthForecast }

export function accountSnapshot(db: DatabaseSync, monitor: Known, now: number): AccountSnapshot {
  const days = knownDays(db, monitor, now), live = readLive(db, monitor.id);
  return { monitor, days, live, forecast: monthForecast(days, monitor.state.forecast, live?.hourly ?? 0, null, now, monitor.settings.service ? "week" : "aws") };
}
/** `budget` is what the accounts may cost together in a month. */
export const joined = (accounts: AccountSnapshot[], budget: number | null, now: number): Snapshot => ({
  now, accounts, days: sumDays(accounts.map(({ days }) => days)), live: sumRates(accounts.flatMap(({ monitor: { id }, live }) => live ? [{ account: id, live }] : [])), forecast: sumForecasts(accounts.map(({ forecast }) => forecast), budget),
});
export const snapshot = (db: DatabaseSync, monitors: Known[], budget: number | null, now: number): Snapshot => joined(monitors.map((monitor) => accountSnapshot(db, monitor, now)), budget, now);

/** The rows of one account by a dimension, those of days that are not billed yet included. */
function rowsBy(db: DatabaseSync, { monitor: { id, settings, state }, days }: AccountSnapshot, dimension: string, from: string, to: string, details: boolean): BilledRow[] {
  const read = details ? readBilled : readBilledTotals, after = addDays(to, 1), basis = settings.costBasis, shown = days.filter((day) => day.day >= from && day.day <= to), byService = readBilledTotals(db, id, "usage", from, after);
  // Of an organization the bill has every account. Any other account is one name, with everything in it.
  if (dimension === "account" && !severalAccounts(state)) return [...byService, ...unbilledRows(shown, byService, basis, "usage")].map((row) => ({ ...row, dimension, name: state.account!.id, detail: row.name }));
  // Only a bill has tags.
  const billed = dimension.startsWith("tag:") && !settings.bill.enabled ? [] : byService;
  return [...read(db, id, dimension, from, after), ...unbilledRows(shown, billed, basis, dimension)];
}

/** What the AWS accounts are called: as on the board, or as their organization calls them. */
export const accountNames = (monitors: Known[]): Record<string, string> =>
  Object.assign({}, ...monitors.map(({ state }) => state.accountNames), ...monitors.map(({ state, settings }) => state.account ? { [state.account.id]: settings.name } : {})) as Record<string, string>;

/** What some days cost by one dimension, next to the same number of days before. Without `details` only the first level. */
export function breakdownOf(db: DatabaseSync, { accounts }: Snapshot, dimension: string, from: string, to: string, details = true): Breakdown {
  const before = addDays(from, -daysBetween(from, addDays(to, 1)).length), first = ({ monitor: { settings, state } }: AccountSnapshot): string => (settings.bill.enabled ? state.billedBy[dimension] ?? state.billedBy.usage : state.calculatedFrom) ?? addDays(to, 1);
  const latest = (days: string[]): string => days.sort().at(-1)!, [{ monitor: { settings: { costBasis } } }] = accounts, billedAt = accounts.flatMap(({ monitor: { settings, state } }) => settings.bill.enabled ? [state.billedAt ?? 0] : []);
  return breakdown(accounts.flatMap((account) => rowsBy(db, account, dimension, before, to, details)), costBasis, dimension, from, to, billedAt.length ? Math.min(...billedAt) : 0, { from: latest(accounts.map(first)), names: dimension === "account" ? accountNames(accounts.map(({ monitor }) => monitor)) : {} });
}

/** A dimension's names by what they cost in the last 90 days. A name's place here gives it its colour, so it has the same one in every panel, period and report. */
export function rankedNames(db: DatabaseSync, known: Snapshot, dimension: string): string[] {
  const { from, to } = periodDays("last-90-days", dayOf(known.now));
  return breakdownOf(db, known, dimension, from, to, false).rows.map((row) => row.name);
}

/** Anomalies that are still worth attention: those going on, and those of the last two weeks. */
export const currentAnomalies = (db: DatabaseSync, id: string, now: number): Anomaly[] =>
  readEntries<Anomaly>(db, id, "anomaly", { since: now - 60 * DAY_MS }).filter((item) => item.to === null || item.to >= now - 14 * DAY_MS);

/** What looked suspicious in the last days, the latest first. */
export const recentSuspicions = (db: DatabaseSync, id: string, now: number, days: number): Suspicion[] => readEntries<Suspicion>(db, id, "suspicion", { since: now - days * DAY_MS, limit: 200 });

/** What is kept about each of some accounts, all of it together. */
export const ofAll = <T extends object>(monitors: Array<Pick<Monitor, "id">>, read: (id: string) => T[]): Array<Of<T>> => monitors.flatMap(({ id }) => of(id, read(id)));

/** The newest things that people and programs did, without what scales by itself. */
export function deedsOf(db: DatabaseSync, id: string, wanted: number, since = 0): TrailEvent[] {
  const groups = readLive(db, id)?.groups ?? [];
  for (let limit = wanted; ; limit *= 4) {
    const events = readEntries<TrailEvent>(db, id, "event", { since, limit }), deeds = events.filter((event) => !isScaling(event, groups));
    if (deeds.length >= wanted || events.length < limit) return deeds;
  }
}

/** Everything the AI is told. */
export function factsFor(db: DatabaseSync, { projectId, settings }: Board, monitors: Monitor[], project: string, now: number): FactsInput {
  const known = snapshot(db, monitors, settings.monthlyBudgetUsd, now), today = dayOf(now), from = addDays(today, -7), to = addDays(today, -1), since = now - 7 * DAY_MS;
  const found = sift(settings.rules, { anomalies: ofAll(monitors, (id) => currentAnomalies(db, id, now)), suspicions: ofAll(monitors, (id) => recentSuspicions(db, id, now, 14)).sort((left, right) => right.last - left.last) });
  return { now, project, settings, monitors, days: known.days, live: known.live, forecast: known.forecast,
    usageBreakdown: breakdownOf(db, known, "usage", from, to), regionBreakdown: breakdownOf(db, known, "region", from, to),
    accountBreakdown: monitors.length > 1 || severalAccounts(monitors[0].state) ? breakdownOf(db, known, "account", from, to) : null,
    ...found.listed, suppressed: found.suppressed, changes: gathered(ofAll(monitors, (id) => readEntries<ResourceChange>(db, id, "change", { since, limit: NO_LIMIT }))), events: ofAll(monitors, (id) => deedsOf(db, id, 1000, since)).sort((left, right) => right.at - left.at),
    dismissed: dismissedFindings(db, projectId, now) };
}
