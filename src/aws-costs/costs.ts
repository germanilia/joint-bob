// Days, months and the forecast, from the bill and, for the last day or two that the bill does not know yet, from what
// was measured then.
import type { BilledRow, ForecastDay } from "./billing.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, firstOfMonth, HOUR_MS, monthOf, monthStart, settledThrough } from "./days.js";
import type { LiveRate } from "./live.js";
import { sum } from "./numbers.js";
import type { Sample } from "./store.js";

/** `billed`: as AWS billed it. `estimated`: measured here, until the bill is complete. The current day is estimated up to now. */
export interface CostDay { day: string; usd: number; state: "billed" | "estimated"; services: Record<string, number> }

/** What each service cost between two times. A measured rate holds until the next one; before the first it is taken to have been the same. */
export function costOfSamples(samples: Sample[], from: number, to: number): Record<string, number> {
  const services: Record<string, number> = {};
  samples.forEach((sample, index) => {
    const start = Math.max(from, index === 0 ? from : sample.at), end = Math.min(to, samples[index + 1]?.at ?? to);
    if (end <= start) return;
    for (const [service, hourly] of Object.entries(sample.services)) services[service] = (services[service] ?? 0) + hourly * (end - start) / HOUR_MS;
  });
  return services;
}

/**
 * What stands in for the hours nobody read: those before the first reading, or while this machine was off. A service is
 * taken to have cost its usual billed day, or, where that is more, what is known to have run by then and what the
 * readings before and after both measured.
 */
export function assumedSamples(from: number, usualDay: Record<string, number>, previous: LiveRate | null, live: LiveRate): Sample[] {
  const unlisted = (rate: LiveRate | null): Map<string, number> => new Map(rate?.services.map((item) => [item.service, item.hourly - item.running]));
  const before = unlisted(previous), after = unlisted(live), services = [...new Set([...Object.keys(usualDay), ...after.keys()])];
  const running = live.resources.flatMap(({ service, hourly, startedAt }) => hourly ? [{ service, hourly, since: startedAt ? Date.parse(startedAt) : 0 }] : []);
  const starts = new Set(running.map((resource) => resource.since).filter((at) => at > from && at < live.at));
  return [from, ...starts].sort((left, right) => left - right).map((at) => {
    const ran: Record<string, number> = {};
    for (const { service, hourly, since } of running) if (since <= at) ran[service] = (ran[service] ?? 0) + hourly;
    const costs = services.map((service) => [service, Math.max((usualDay[service] ?? 0) / 24, (ran[service] ?? 0) + Math.min(before.get(service) ?? 0, after.get(service) ?? 0))] as const);
    return { at, hourly: sum(costs.map(([, hourly]) => hourly)), services: Object.fromEntries(costs) };
  });
}

export interface CostInput { rows: BilledRow[]; basis: "unblended" | "amortized"; billedAt: number; samples: Sample[]; now: number }

/** Every day from the first up to today, by service. */
export function costDays({ rows, basis, billedAt, samples, now }: CostInput, from: string): CostDay[] {
  const billed = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const services = billed.get(row.day) ?? {};
    services[row.name] = (services[row.name] ?? 0) + row[basis];
    billed.set(row.day, services);
  }
  const settled = settledThrough(billedAt);
  return daysBetween(from, addDays(dayOf(now), 1)).map((day) => {
    const services = { ...billed.get(day) };
    if (day > settled) {
      // The bill of these days is still filling up, so what was measured counts where it is more.
      for (const [service, cost] of Object.entries(costOfSamples(samples, dayStart(day), Math.min(now, dayStart(day) + DAY_MS)))) services[service] = Math.max(services[service] ?? 0, cost);
    }
    return { day, usd: sum(Object.values(services)), state: day > settled ? "estimated" : "billed", services };
  });
}

export interface ForecastPoint { day: string; usd: number; low: number; high: number; kind: "billed" | "estimated" | "forecast" }
export interface MonthForecast {
  month: string;
  /** Up to now, and how much of it is measured here and not billed yet. */
  spent: number;
  estimated: number;
  /** The month's total by AWS's forecast, or at the current rate while AWS has too little history to make one. Of OpenAI it is taken from the last week. `mixed`: accounts together that have it from different sources. */
  total: number;
  low: number;
  high: number;
  source: "aws" | "week" | "rate" | "mixed";
  /** The month's total if the account keeps costing what it costs now. */
  atCurrentRate: number;
  budget: number | null;
  /** The day the budget runs out by the forecast; null when it does not. */
  budgetReachedOn: string | null;
  days: ForecastPoint[];
  nextMonth: { usd: number; low: number; high: number } | null;
  lastMonth: { usd: number; toSameDay: number } | null;
}

const rangeOf = (days: Array<{ usd: number; low: number; high: number }>) => ({ usd: sum(days.map((day) => day.usd)), low: sum(days.map((day) => day.low)), high: sum(days.map((day) => day.high)) });

/** The day a budget runs out; null when it does not, or when there is none. */
export function reachedOn(points: ForecastPoint[], budget: number | null): string | null {
  let reached = 0;
  return budget === null ? null : points.find((point) => (reached += point.usd) >= budget)?.day ?? null;
}

/** `ahead` is what is known about the days to come, and `by` where that is from. */
export function monthForecast(days: CostDay[], ahead: ForecastDay[], hourly: number, budget: number | null, now: number, by: "aws" | "week" = "aws"): MonthForecast {
  const today = dayOf(now), first = firstOfMonth(today), next = monthStart(today, 1);
  const soFar = days.filter((day) => day.day >= first), spent = sum(soFar.map((day) => day.usd)), todayUsd = soFar.at(-1)?.usd ?? 0;
  const hoursLeftToday = (dayStart(today) + DAY_MS - now) / HOUR_MS;
  const expected = new Map(ahead.map((day) => [day.day, day]));
  const source = daysBetween(addDays(today, 1), next).every((day) => expected.has(day)) && expected.has(today) ? by : "rate";
  const pointOf = (day: string): ForecastPoint => {
    const known = source === "rate" ? { usd: hourly * 24, low: hourly * 24, high: hourly * 24 } : expected.get(day)!;
    // Today can no longer cost less than it already has.
    const atLeast = day === today ? todayUsd : 0;
    const rest = source === "rate" && day === today ? { usd: todayUsd + hourly * hoursLeftToday, low: todayUsd, high: todayUsd + hourly * hoursLeftToday } : known;
    return { day, kind: "forecast", usd: Math.max(atLeast, rest.usd), low: Math.max(atLeast, rest.low), high: Math.max(atLeast, rest.high) };
  };
  const past = soFar.filter((day) => day.day < today).map((day): ForecastPoint => ({ day: day.day, kind: day.state, usd: day.usd, low: day.usd, high: day.usd }));
  const points = [...past, ...daysBetween(today, next).map(pointOf)], total = rangeOf(points);
  const after = ahead.filter((day) => day.day >= next), daysNext = daysBetween(next, monthStart(today, 2)).length;
  const last = days.filter((day) => monthOf(day.day) === monthOf(monthStart(today, -1)));
  return {
    month: monthOf(today), spent, estimated: sum(soFar.filter((day) => day.state === "estimated").map((day) => day.usd)), total: total.usd, low: total.low, high: total.high, source,
    atCurrentRate: spent + hourly * (hoursLeftToday + 24 * daysBetween(addDays(today, 1), next).length), budget, budgetReachedOn: reachedOn(points, budget), days: points,
    nextMonth: after.length >= daysNext ? rangeOf(after) : null,
    lastMonth: last.length ? { usd: sum(last.map((day) => day.usd)), toSameDay: sum(last.filter((day) => day.day.slice(8) <= today.slice(8)).map((day) => day.usd)) } : null,
  };
}

export const UNBILLED = "Measured, not billed yet";

/** What was measured above the bill on the days it is still filling up, as rows of a breakdown. With them every view of the same days adds up to the same total. `billed` is the bill by service. */
export function unbilledRows(days: CostDay[], billed: BilledRow[], basis: "unblended" | "amortized", dimension: string): BilledRow[] {
  const known = new Map<string, number>();
  for (const row of billed) known.set(`${row.day}|${row.name}`, (known.get(`${row.day}|${row.name}`) ?? 0) + row[basis]);
  return days.filter((day) => day.state === "estimated").flatMap(({ day, services }) => Object.entries(services).flatMap(([service, cost]) => {
    const more = cost - (known.get(`${day}|${service}`) ?? 0), [name, detail] = dimension === "usage" ? [service, UNBILLED] : [UNBILLED, service];
    return more > 0.000001 ? [{ dimension, day, name, detail, unblended: more, amortized: more, quantity: 0, unit: "" }] : [];
  }));
}

export interface BreakdownRow { name: string; usd: number; share: number; previous: number | null; days: number[]; details: Array<{ name: string; usd: number; previous: number | null; quantity: number; unit: string }> }
export interface Breakdown { dimension: string; from: string; to: string; days: string[]; total: number; previousTotal: number | null; rows: BreakdownRow[]; /** The first day whose bill is not complete; the day after the last one where no bill is read. */ incompleteFrom: string }

/** What a name cost before. What is not billed yet has nothing to be compared with: the bill of the days before is complete. */
const earlier = ({ name, previous }: { name: string; previous: number | null }): number | null => name === UNBILLED ? null : previous;

/** The bill of some days (the last one included) by one dimension, each name with its parts, next to the same number of days before. */
export function breakdown(rows: BilledRow[], basis: "unblended" | "amortized", dimension: string, from: string, to: string, billedAt: number, known: { from: string; names: Record<string, string> }): Breakdown {
  const days = daysBetween(from, addDays(to, 1)), before = addDays(from, -days.length), comparable = before >= known.from;
  const found = new Map<string, BreakdownRow & { parts: Map<string, BreakdownRow["details"][number]> }>();
  for (const row of rows) {
    const name = known.names[row.name] ? `${known.names[row.name]} (${row.name})` : row.name, cost = row[basis], current = row.day >= from;
    const entry = found.get(name) ?? { name, usd: 0, share: 0, previous: comparable ? 0 : null, days: days.map(() => 0), details: [], parts: new Map() };
    const part = entry.parts.get(row.detail) ?? { name: row.detail, usd: 0, previous: comparable ? 0 : null, quantity: 0, unit: row.unit };
    if (current) { entry.usd += cost; entry.days[days.indexOf(row.day)] += cost; part.usd += cost; part.quantity += row.quantity; }
    else if (comparable) { entry.previous! += cost; part.previous! += cost; }
    entry.parts.set(row.detail, part);
    found.set(name, entry);
  }
  const total = sum([...found.values()].map((entry) => entry.usd));
  const ranked = [...found.values()].filter((entry) => Math.abs(entry.usd) >= 0.005 || Math.abs(entry.previous ?? 0) >= 0.005).sort((left, right) => right.usd - left.usd);
  return { dimension, from, to, days, total, previousTotal: comparable ? sum([...found.values()].map((entry) => entry.previous!)) : null, incompleteFrom: billedAt ? addDays(settledThrough(billedAt), 1) : addDays(to, 1),
    rows: ranked.map(({ parts, ...entry }) => ({ ...entry, previous: earlier(entry), share: total ? entry.usd / total : 0, details: [...parts.values()].map((part) => ({ ...part, previous: earlier(part) })).filter((part) => Math.abs(part.usd) >= 0.005 || Math.abs(part.previous ?? 0) >= 0.005).sort((left, right) => right.usd - left.usd) })) };
}
