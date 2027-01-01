// Costs that are not what they usually are. Three finders feed one list: billed days against the two weeks before them,
// the live rate against the last week, and AWS's own Cost Anomaly Detection.
import { EVERY_REGION, NO_REGION, type AwsAnomaly, type BilledRow } from "./billing.js";
import type { AwsCostSettings } from "./config.js";
import type { CostDay } from "./costs.js";
import { addDays, DAY_MS, dayStart, HOUR_MS, monthStart } from "./days.js";
import { addedHourly, sampleOf, withoutScaling, type LiveRate, type ResourceChange } from "./live.js";
import { median, spread, sum, usd } from "./numbers.js";
import type { Sample } from "./store.js";

export interface Anomaly {
  id: string;
  source: "daily" | "live" | "aws";
  service: string;
  region: string;
  from: number;
  /** Null while it goes on. */
  to: number | null;
  /** Dollars a day, or an hour for the live rate. */
  actual: number;
  expected: number;
  per: "day" | "hour";
  /** What it has cost above the expected so far. */
  impact: number;
  /** The service (or region) had never cost anything in the days it was compared with. */
  first: boolean;
  /** A part of the service comes and goes by itself, and is not in these amounts (scaling.ts). */
  scaled?: true;
  causes: string[];
  explanation?: string;
  /** What the bill, or AWS, said later about something the live rate found first. */
  confirmed?: { by: "daily" | "aws"; actual: number; expected: number; impact: number };
}

type Limits = AwsCostSettings["anomalies"];
const BASELINE_DAYS = 14;
/** Charged once a month as a whole, so it always looks like a jump. */
const NOT_COMPARED = new Set(["Tax"]);

/** What a value may reach before it is unusual: well outside its usual spread, and by enough money and enough percent to matter. */
const limitFor = (expected: number, usual: number, minUsd: number, minPercent: number): number => expected + Math.max(minUsd, expected * minPercent / 100, 3 * usual);

/** The usage types that grew most between the days before and an unusual day. */
function grownUsage(rows: BilledRow[], basis: "unblended" | "amortized", service: string, day: string): string[] {
  const before = new Map<string, number>(), after = new Map<string, number>();
  for (const row of rows) {
    if (row.name !== service) continue;
    if (row.day === day) after.set(row.detail, (after.get(row.detail) ?? 0) + row[basis]);
    else if (row.day < day && row.day >= addDays(day, -7)) before.set(row.detail, (before.get(row.detail) ?? 0) + row[basis] / 7);
  }
  return [...after].map(([usage, cost]) => ({ usage, grown: cost - (before.get(usage) ?? 0) })).filter((item) => item.grown > 0.01).sort((left, right) => right.grown - left.grown).slice(0, 3)
    .map((item) => `${item.usage}: +${usd(item.grown)} a day`);
}

const changesOf = (changes: ResourceChange[], service: string, from: number, to: number): string[] =>
  changes.filter((change) => !change.group && change.resource.service === service && change.at >= from && change.at < to).map((change) => ({ ...change, more: addedHourly(change) }))
    .filter((change) => change.more === null || change.more > 0).sort((left, right) => (right.more ?? 0) - (left.more ?? 0)).slice(0, 3)
    .map(({ resource, what, more, actor }) => `${resource.name} (${resource.detail}) ${what}: ${more === null ? "its price is not known" : `+${usd(more)} an hour`}${actor ? `, by ${actor}` : ""}`);

/** `days` and `rows` are without what scales by itself, and `scaling` are the services in which something does. */
export interface DailyInput { days: CostDay[]; rows: BilledRow[]; basis: "unblended" | "amortized"; changes: ResourceChange[]; limits: Limits; scaling?: string[] }

/** Services whose billed days in the last month were unusual. Days in a row are one anomaly. */
export function dailyAnomalies({ days, rows, basis, changes, limits, scaling = [] }: DailyInput): Anomaly[] {
  const billed = days.filter((day) => day.state === "billed");
  const services = [...new Set(billed.flatMap((day) => Object.keys(day.services)))].filter((service) => !NOT_COMPARED.has(service));
  const found: Anomaly[] = [];
  for (const service of services) {
    const costs = billed.map((day) => day.services[service] ?? 0), scaled = scaling.includes(service);
    let current: Anomaly | undefined;
    billed.forEach(({ day }, index) => {
      if (index < BASELINE_DAYS || index < billed.length - 30) return;
      const before = costs.slice(index - BASELINE_DAYS, index), last = billed.findIndex((item) => item.day === monthStart(day, -1));
      // Monthly charges come on the first, so a first is compared with the one before it.
      const expected = Math.max(median(before), day.endsWith("-01") && last >= 0 ? costs[last] : 0), actual = costs[index];
      if (actual <= limitFor(expected, spread(before), limits.minUsdPerDay, limits.minPercent)) { current = undefined; return; }
      const end = dayStart(day) + DAY_MS;
      if (current) { current.to = end; current.impact += actual - expected; current.actual = Math.max(current.actual, actual); return; }
      current = { id: `daily|${service}|${day}`, source: "daily", service, region: "", from: dayStart(day), to: end, actual, expected, per: "day", impact: actual - expected, first: !scaled && before.every((cost) => cost < 0.01), ...(scaled ? { scaled } : {}),
        causes: [...grownUsage(rows, basis, service, day), ...changesOf(changes, service, dayStart(day) - DAY_MS, end)] };
      found.push(current);
    });
    // Unusual on the last billed day: as far as the bill tells, it goes on.
    if (current) current.to = null;
  }
  return found;
}

/** Regions that began to cost money: an account that is misused often shows it there first. */
export function newRegions(rows: BilledRow[], basis: "unblended" | "amortized", days: string[], limits: Limits): Anomaly[] {
  const names = [...new Set(rows.map((row) => row.name))].filter((name) => name !== EVERY_REGION && name !== NO_REGION), byDay = new Map<string, number>();
  for (const row of rows) byDay.set(`${row.name}|${row.day}`, (byDay.get(`${row.name}|${row.day}`) ?? 0) + row[basis]);
  return names.flatMap((region) => {
    const costs = days.map((day) => byDay.get(`${region}|${day}`) ?? 0);
    const index = costs.findIndex((cost, at) => at >= BASELINE_DAYS && at >= days.length - 30 && cost > Math.max(limits.minUsdPerDay, 0.5) && costs.slice(at - BASELINE_DAYS, at).every((earlier) => earlier < 0.01));
    if (index < 0) return [];
    const services = rows.filter((row) => row.name === region && row.day === days[index]).sort((left, right) => right[basis] - left[basis]).slice(0, 3);
    return [{ id: `region|${region}|${days[index]}`, source: "daily" as const, service: "", region, from: dayStart(days[index]), to: dayStart(days[index]) + DAY_MS, actual: costs[index], expected: 0, per: "day" as const, impact: costs[index], first: true,
      causes: services.map((row) => `${row.detail}: ${usd(row[basis])} a day`) }];
  });
}

/** How far back a live rate is compared, and the least history it takes. What goes on for longer is usual by then. */
export const LIVE_WEEK_MS = 7 * DAY_MS;
const LIVE_HISTORY_MS = 2 * DAY_MS;

/** The last reading of every hour. An account is read many times while things change in it and seldom while nothing does, and what its busy minutes cost is not what is usual. */
const onceAnHour = (readings: Sample[]): Sample[] => readings.filter(({ at }, index) => Math.floor(at / HOUR_MS) !== Math.floor((readings[index + 1]?.at ?? Infinity) / HOUR_MS));

/** What a service has cost above the expected since a time. A reading counts until the next one. */
export const costAbove = (readings: Sample[], service: string, expected: number, from: number, now: number): number =>
  sum(readings.map(({ at, services }, index) => at < from ? 0 : ((services[service] ?? 0) - expected) * ((readings[index + 1]?.at ?? now) - at) / HOUR_MS));

/** How the anomalies that go on stand now. One is over when the service costs about what it did before it, or when a week has made it usual. */
function goingOn(live: Sample, before: Sample[], open: Anomaly[], limits: Limits): Anomaly[] {
  return open.map((item) => {
    const hourly = live.services[item.service] ?? 0;
    const isOver = hourly <= limitFor(item.expected, 0, limits.minUsdPerDay / 24, limits.minPercent) || live.at - item.from >= LIVE_WEEK_MS;
    return { ...item, to: isOver ? live.at : null, actual: Math.max(item.actual, hourly), impact: costAbove(before, item.service, item.expected, item.from, live.at) };
  });
}

/**
 * Services that cost much more an hour now than in the last week, or than their typical billed day while there is no
 * week of readings yet; without a bill nothing is unusual until then. A billed day does not say how it goes up and down, so
 * twice its average hour is still usual. Machines come and go within minutes, so it is unusual once it has really cost the
 * limit more without a break, and not when it would if it went on for a day. That takes a day at most, so the last day is
 * no part of what it is compared with. What scales by itself within its limits is in none of the amounts.
 * `byPeaks` is for what comes and goes with people's days, as the use of models does: only more than in the busiest hour of
 * that week is unusual then.
 */
export function liveAnomalies(live: LiveRate, samples: Sample[], usualDay: Record<string, number> | null, open: Anomaly[], changes: ResourceChange[], limits: Limits, byPeaks = false): Anomaly[] {
  const before = samples.filter((sample) => sample.at < live.at).map(withoutScaling), earlier = before.filter((sample) => sample.at < live.at - DAY_MS), hours = byPeaks ? earlier : onceAnHour(earlier), now = sampleOf(live), steady = withoutScaling(now);
  const known = earlier.length > 0 && live.at - earlier[0].at >= LIVE_HISTORY_MS, found = goingOn(steady, before, open, limits);
  if (!known && !usualDay) return found;
  for (const [service, hourly] of Object.entries(steady.services)) {
    if (open.some((item) => item.service === service)) continue;
    const history = hours.map((sample) => sample.services[service] ?? 0);
    const expected = byPeaks ? Math.max(...history) : known ? median(history) : (usualDay![service] ?? 0) / 24;
    const limit = limitFor(expected, byPeaks ? 0 : known ? spread(history) : expected / 3, limits.minUsdPerDay / 24, limits.minPercent);
    if (hourly <= limit) continue;
    const lastUsual = before.filter((sample) => (sample.services[service] ?? 0) <= limit).at(-1)?.at ?? 0, from = before.find(({ at }) => at > lastUsual)?.at ?? live.at;
    const impact = costAbove(before, service, expected, from, live.at), scaled = Boolean(now.scaled?.[service]);
    // One high reading has cost nothing yet: it can be a glitch.
    if (!impact || impact < limits.minUsdPerDay) continue;
    found.push({ id: `jump|${service}|${live.at}`, source: "live", service, region: "", from, to: null, actual: hourly, expected, per: "hour", impact, first: !scaled && expected < 0.0005, ...(scaled ? { scaled } : {}), causes: changesOf(changes, service, from, live.at + 1) });
  }
  return found;
}

const overlap = (left: Anomaly, right: Anomaly): boolean => left.from <= (right.to ?? Infinity) && right.from <= (left.to ?? Infinity);

/**
 * The incidents a bill shows, as the ones it showed before. Of a long one only the last month is looked at, so it seems to
 * begin later; it keeps its entry. One that is not found again although it was going on is over: its limits were raised.
 */
export function continueDaily(known: Anomaly[], daily: Anomaly[], now: number): Anomaly[] {
  const before = known.filter((item) => item.source === "daily"), found = new Set(daily.map((item) => item.id));
  const going = daily.map((item) => {
    const earlier = before.find((other) => !found.has(other.id) && other.service === item.service && other.region === item.region && other.from < item.from && overlap(other, item));
    return earlier ? { ...earlier, to: item.to, actual: Math.max(earlier.actual, item.actual), impact: Math.max(earlier.impact, item.impact) } : item;
  });
  return [...going, ...before.filter((item) => item.to === null && !going.some(({ id }) => id === item.id)).map((item) => ({ ...item, to: now }))];
}

/** Joins what was found now with what was known. One incident stays one entry: the bill's or AWS's later word about it is added to what was found first. */
export function mergeAnomalies(known: Anomaly[], found: Anomaly[]): Anomaly[] {
  const merged = new Map(known.map((item) => [item.id, item]));
  for (const item of found) {
    const same = merged.get(item.id);
    const other = same ? undefined : [...merged.values()].find((earlier) => earlier.source !== item.source && earlier.service !== "" && earlier.service === item.service && overlap(earlier, item));
    if (other && item.source !== "live") merged.set(other.id, { ...other, confirmed: { by: item.source, actual: item.actual, expected: item.expected, impact: item.impact } });
    else merged.set(item.id, { ...item, explanation: same?.explanation, confirmed: same?.confirmed });
  }
  return [...merged.values()];
}

export const fromAws = (item: AwsAnomaly, today: string): Anomaly => ({
  id: `aws|${item.id}`, source: "aws", service: item.service, region: item.region, from: dayStart(item.from), to: item.to >= addDays(today, -1) ? null : dayStart(item.to) + DAY_MS,
  actual: item.actual, expected: item.expected, per: "day", impact: item.impact, first: false, causes: item.causes,
});
