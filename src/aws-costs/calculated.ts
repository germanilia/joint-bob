// What an account has cost, calculated here from what ran and what was used, for accounts whose bill is not read. With each
// reading the time since the one before is added, at what everything cost then. The first reading fills the month so far as
// well as it can be told: since when everything runs that runs now, which machines and containers have ended (ended.ts), and
// what CloudWatch counted. The days are kept like those of a bill, so everything shows them the same way.
import type { AwsClient } from "./aws-client.js";
import type { BilledRow } from "./billing.js";
import { DAY_MS, dayOf, dayStart, HOUR_MS } from "./days.js";
import { readEnded, type PriceOf } from "./ended.js";
import type { RegionFailure } from "./inventory.js";
import { resourceKey, usageTypes, type LiveRate, type PricedResource } from "./live.js";
import { sum } from "./numbers.js";
import { readUsedHours, type TokenPriceOf } from "./usage.js";

/** What something cost on a day. */
export interface Spent { day: string; service: string; region: string; what: string; usd: number; hours: number }

/** What something with a price an hour cost in some time, day by day. */
function during(what: Pick<Spent, "service" | "region" | "what">, hourly: number, from: number, to: number): Spent[] {
  const spent: Spent[] = [];
  for (let start = from; start < to;) {
    const day = dayOf(start), end = Math.min(to, dayStart(day) + DAY_MS), hours = (end - start) / HOUR_MS;
    spent.push({ ...what, day, usd: hourly * hours, hours });
    start = end;
  }
  return spent;
}
const ran = (resources: PricedResource[], from: (resource: PricedResource) => number, to: number): Spent[] =>
  resources.flatMap((resource) => resource.hourly ? during({ service: resource.service, region: resource.region, what: usageTypes(resource) }, resource.hourly, from(resource), to) : []);

/** What the time between two readings cost: everything at what it cost at the first one, and what is new since it was started. */
export function spentBetween(before: LiveRate, after: LiveRate): Spent[] {
  const known = new Set(before.resources.filter((resource) => resource.running).map(resourceKey)), started = after.resources.filter((resource) => resource.startedAt && !known.has(resourceKey(resource)));
  return [
    ...ran(before.resources, () => before.at, after.at), ...ran(started, (resource) => Math.max(before.at, Date.parse(resource.startedAt!)), after.at),
    ...before.usage.flatMap((item) => Object.entries(item.shares).flatMap(([service, share]) => item.hourly ? during({ service, region: item.region, what: item.what }, item.hourly * share, before.at, after.at) : [])),
  ];
}

/** What is known about the time since the month began. What was used in the last hour is what everything costs now, so the next readings add it. What cannot be read is told about, and the rest counts. */
export async function spentSince(aws: AwsClient, start: number, live: LiveRate, priceOf: PriceOf, tokenPriceOf: TokenPriceOf): Promise<{ spent: Spent[]; metrics: number; failures: RegionFailure[] }> {
  const failures = new Map<string, string>();
  const read = await Promise.all(live.regions.flatMap((region) => [readUsedHours(aws, region, start, live.at - HOUR_MS, tokenPriceOf), readEnded(aws, region, start, live, priceOf)].map((part) => part.catch((error: Error) => {
    failures.set(region, error.message);
    return { spent: [], metrics: 0 };
  }))));
  return { metrics: sum(read.map(({ metrics }) => metrics)), failures: [...failures].map(([region, error]) => ({ region, error })), spent: [
    ...ran(live.resources, ({ startedAt }) => Math.max(start, startedAt ? Date.parse(startedAt) : start), live.at), ...read.flatMap(({ spent }) => spent),
  ] };
}

/** The same as rows of a bill, by service and by region. */
export function rowsOf(spent: Spent[]): BilledRow[] {
  const rows = new Map<string, BilledRow>();
  const add = (dimension: string, day: string, name: string, detail: string, usd: number, quantity: number): void => {
    const key = [dimension, day, name, detail].join("|"), row = rows.get(key) ?? { dimension, day, name, detail, unblended: 0, amortized: 0, quantity: 0, unit: quantity ? "Hrs" : "" };
    rows.set(key, { ...row, unblended: row.unblended + usd, amortized: row.amortized + usd, quantity: row.quantity + quantity });
  };
  for (const { day, service, region, what, usd, hours } of spent) {
    add("usage", day, service, what, usd, hours);
    add("region", day, region, service, usd, 0);
  }
  return [...rows.values()];
}
