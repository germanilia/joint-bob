// Several accounts as one: what they cost a day, what they cost now and where the month is heading, added up.
import { reachedOn, type CostDay, type MonthForecast } from "./costs.js";
import type { LiveRate, PricedResource, ServiceRate } from "./live.js";
import { sum } from "./numbers.js";
import type { ScalingGroup } from "./scaling.js";
import type { Sample } from "./store.js";
import type { MeteredUsage } from "./usage.js";

/** Something of one account among those of others. `account` is the id it has on the board. */
export type Of<T> = T & { account: string };
export const of = <T extends object>(account: string, items: T[]): Array<Of<T>> => items.map((item) => ({ ...item, account }));

function added(...all: Array<Record<string, number>>): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const [name, value] of all.flatMap((item) => Object.entries(item))) totals[name] = (totals[name] ?? 0) + value;
  return totals;
}

/** What the accounts cost each day. A day is estimated as soon as one of them is. */
export function sumDays(accounts: CostDay[][]): CostDay[] {
  const days = new Map<string, CostDay>();
  for (const day of accounts.flat()) {
    const known = days.get(day.day);
    days.set(day.day, known ? { day: day.day, usd: known.usd + day.usd, state: day.state === "estimated" ? "estimated" : known.state, services: added(known.services, day.services) } : day);
  }
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
}

export interface SharedRate {
  /** When the account that was read the longest ago was read. */
  at: number;
  hourly: number;
  services: ServiceRate[];
  resources: Array<Of<PricedResource>>;
  usage: Array<Of<MeteredUsage>>;
  groups: Array<Of<ScalingGroup>>;
}

/** What the accounts cost now; null while none of them was read. */
export function sumRates(accounts: Array<{ account: string; live: LiveRate }>): SharedRate | null {
  if (!accounts.length) return null;
  const services = new Map<string, ServiceRate>();
  for (const rate of accounts.flatMap(({ live }) => live.services)) {
    const known = services.get(rate.service) ?? { service: rate.service, hourly: 0, running: 0, metered: 0, steady: 0 }, scaled = (known.scaled ?? 0) + (rate.scaled ?? 0);
    services.set(rate.service, { service: rate.service, hourly: known.hourly + rate.hourly, running: known.running + rate.running, metered: known.metered + rate.metered, steady: known.steady + rate.steady, ...(scaled ? { scaled } : {}) });
  }
  return { at: Math.min(...accounts.map(({ live }) => live.at)), hourly: sum(accounts.map(({ live }) => live.hourly)), services: [...services.values()].sort((left, right) => right.hourly - left.hourly),
    resources: accounts.flatMap(({ account, live }) => of(account, live.resources)), usage: accounts.flatMap(({ account, live }) => of(account, live.usage)), groups: accounts.flatMap(({ account, live }) => of(account, live.groups ?? [])) };
}

/** What the accounts cost an hour whenever one of them was read. The rate of each holds until it is read again. With `complete` it begins when something is known of each of them. */
export function sumSamples(accounts: Sample[][], { complete = false } = {}): Sample[] {
  if (accounts.length === 1) return accounts[0];
  const latest = new Map<number, Sample>();
  return accounts.flatMap((samples, index) => samples.map((sample) => ({ index, sample }))).sort((left, right) => left.sample.at - right.sample.at).flatMap(({ index, sample }) => {
    latest.set(index, sample);
    if (complete && latest.size < accounts.length) return [];
    const now = [...latest.values()];
    return [{ at: sample.at, hourly: sum(now.map(({ hourly }) => hourly)), services: added(...now.map(({ services }) => services)), scaled: added(...now.map(({ scaled = {} }) => scaled)) }];
  });
}

const all = <T>(items: Array<T | null>): items is T[] => items.every((item) => item !== null);

/** Where the accounts are heading together, against the budget they share. What only some of them know is left out. */
export function sumForecasts(accounts: MonthForecast[], budget: number | null): MonthForecast {
  const total = (what: "spent" | "estimated" | "total" | "low" | "high" | "atCurrentRate"): number => sum(accounts.map((item) => item[what])), points = new Map<string, MonthForecast["days"][number]>();
  for (const point of accounts.flatMap((item) => item.days)) {
    const known = points.get(point.day);
    points.set(point.day, known ? { day: point.day, usd: known.usd + point.usd, low: known.low + point.low, high: known.high + point.high, kind: known.kind === "billed" ? point.kind : known.kind } : point);
  }
  const days = [...points.values()].sort((left, right) => left.day.localeCompare(right.day)), next = accounts.map((item) => item.nextMonth), last = accounts.map((item) => item.lastMonth);
  return { month: accounts[0].month, spent: total("spent"), estimated: total("estimated"), total: total("total"), low: total("low"), high: total("high"), atCurrentRate: total("atCurrentRate"), source: accounts.every((item) => item.source === accounts[0].source) ? accounts[0].source : "mixed",
    budget, budgetReachedOn: reachedOn(days, budget), days,
    nextMonth: all(next) ? { usd: sum(next.map(({ usd }) => usd)), low: sum(next.map(({ low }) => low)), high: sum(next.map(({ high }) => high)) } : null,
    lastMonth: all(last) ? { usd: sum(last.map(({ usd }) => usd)), toSameDay: sum(last.map(({ toSameDay }) => toSameDay)) } : null };
}
