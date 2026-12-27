// What the account costs an hour right now, put together from three sources that do not overlap:
//   running  what is listed in the account × its price
//   metered  what CloudWatch counted in the last hour × what a unit cost on the bill
//   steady   everything else, at the bill's usual day ÷ 24
// Each line of the bill counts in exactly one of them, so the three add up to the whole account.
import { mapWithConcurrency } from "../concurrency.js";
import { HOURS_PER_MONTH, lineKey, type BilledUsage } from "./prices.js";
import { COLLECTORS, type InventoryFailure, type Meter, type Resource } from "./inventory.js";
import { sum } from "./numbers.js";
import type { Sample } from "./store.js";
import { followedByUsage, type MeteredUsage } from "./usage.js";

export interface PricedResource {
  id: string; name: string; kind: string; service: string; region: string; detail: string; running: boolean; startedAt: string | null; idle: string | null; attachedTo?: string; cpus?: Record<string, number>;
  /** Dollars an hour, or null while neither the bill nor the price list knows its price. */
  hourly: number | null;
  /** What it is made of in billing terms. Two readings with the same size are the same resource, whatever its price did. */
  size: string;
}
export interface ServiceRate { service: string; hourly: number; running: number; metered: number; steady: number }
export interface LiveRate {
  at: number;
  hourly: number;
  services: ServiceRate[];
  resources: PricedResource[];
  usage: MeteredUsage[];
  /** What was read: a kind of resource in a region that is not here says nothing about what runs there. */
  regions: string[];
  failures: InventoryFailure[];
}

export const resourceKey = (resource: { kind: string; region: string; id: string }): string => `${resource.kind}|${resource.region}|${resource.id}`;
/** The usage types it is billed under, without how much it has of each. */
export const usageTypes = ({ size }: PricedResource): string => size.split(" + ").map((part) => part.slice(part.indexOf(" ") + 1)).join(" + ");

/** Prices each resource from this account's own bill, and from the public price for what the bill has not seen. */
export async function priceResources(resources: Resource[], billed: BilledUsage[], publicPriceOf: (region: string, meter: Meter) => Promise<number | null>): Promise<PricedResource[]> {
  const lines = new Map(billed.filter((line) => line.quantity > 0).map((line) => [`${line.region}|${lineKey(line)}`, line]));
  return mapWithConcurrency(resources, 8, async ({ meters, tagId: _tagId, ...resource }) => {
    const parts = await Promise.all(meters.map(async (meter) => {
      const line = lines.get(`${resource.region}|${lineKey({ service: resource.service, usage: meter.usage })}`), price = line ? line.usd / line.quantity : await publicPriceOf(resource.region, meter);
      return price === null ? null : price * meter.quantity / (meter.per === "month" ? HOURS_PER_MONTH : 1);
    }));
    return { ...resource, hourly: parts.includes(null) ? null : sum(parts as number[]),
      size: meters.map((meter) => `${meter.quantity} ${meter.usage}`).join(" + ") };
  });
}

export interface LiveInput {
  at: number;
  resources: PricedResource[];
  regions: string[];
  failures: InventoryFailure[];
  usage: MeteredUsage[];
  /** The bill of the account these credentials belong to. */
  billed: BilledUsage[];
  /** The bill of the organization's other accounts; what runs there cannot be listed with these credentials. */
  elsewhere: BilledUsage[];
}

/** Whether the list of running resources already accounts for a line of the bill. */
function listed(line: BilledUsage, { regions, failures }: LiveInput): boolean {
  const collector = COLLECTORS.find((item) => item.covers.test(lineKey(line)));
  return Boolean(collector) && regions.includes(line.region) && !failures.some((failure) => failure.kind === collector!.id && failure.region === line.region);
}

export function liveRate(input: LiveInput): LiveRate {
  const services = new Map<string, ServiceRate>();
  const add = (service: string, part: "running" | "metered" | "steady", hourly: number): void => {
    if (!hourly) return;
    const rate = services.get(service) ?? { service, hourly: 0, running: 0, metered: 0, steady: 0 };
    rate[part] += hourly;
    rate.hourly += hourly;
    services.set(service, rate);
  };
  for (const resource of input.resources) add(resource.service, "running", resource.hourly ?? 0);
  for (const usage of input.usage) for (const [service, share] of Object.entries(usage.shares)) add(service, "metered", usage.hourly * share);
  for (const line of input.billed) if (!listed(line, input) && !followedByUsage(line, input.usage)) add(line.service, "steady", line.usualDay / 24);
  for (const line of input.elsewhere) add(line.service, "steady", line.usualDay / 24);
  const ranked = [...services.values()].sort((left, right) => right.hourly - left.hourly);
  return { at: input.at, hourly: sum(ranked.map((rate) => rate.hourly)), services: ranked, resources: input.resources, usage: input.usage, regions: input.regions, failures: input.failures };
}

export interface ResourceChange {
  id: string;
  at: number;
  what: "started" | "stopped" | "changed";
  resource: Pick<PricedResource, "id" | "name" | "kind" | "service" | "region" | "detail">;
  /** Dollars an hour before and after; null where nobody knows the price. */
  before: number | null;
  after: number | null;
  /** Who did it, once CloudTrail has the event. */
  actor?: string;
  event?: string;
}

/** What a change adds an hour; null while a price is missing. */
export const addedHourly = ({ before, after }: ResourceChange): number | null => before === null || after === null ? null : after - before;

/** What everything would have cost an hour at a reading without some changes. */
export function without({ at, hourly, services }: Sample, changes: ResourceChange[]): Sample {
  const less = { at, hourly, services: { ...services } };
  for (const change of changes) {
    const { service } = change.resource, more = addedHourly(change) ?? 0;
    less.hourly -= more;
    less.services[service] = (less.services[service] ?? 0) - more;
  }
  return less;
}

const readIn = (rate: LiveRate, resource: PricedResource): boolean =>
  rate.regions.includes(resource.region) && !rate.failures.some((failure) => failure.kind === resource.kind && failure.region === resource.region);

/** What started, stopped or changed size between two readings. A kind or region that was not read in both says nothing. */
export function resourceChanges(before: LiveRate, after: LiveRate): ResourceChange[] {
  const old = new Map(before.resources.map((resource) => [resourceKey(resource), resource]));
  const current = new Map(after.resources.map((resource) => [resourceKey(resource), resource]));
  const change = (what: ResourceChange["what"], { id, name, kind, service, region, detail }: PricedResource, was: number | null, is: number | null): ResourceChange =>
    ({ id: `${after.at}|${kind}|${region}|${id}`, at: after.at, what, resource: { id, name, kind, service, region, detail }, before: was, after: is });
  const changes: ResourceChange[] = [];
  for (const [key, resource] of current) {
    const previous = old.get(key);
    if (previous ? previous.size === resource.size : !readIn(before, resource) || !resource.running) continue;
    const what = !previous || !previous.running && resource.running ? "started" : previous.running && !resource.running ? "stopped" : "changed";
    changes.push(change(what, resource, previous ? previous.hourly : 0, resource.hourly));
  }
  for (const [key, resource] of old) if (!current.has(key) && resource.running && readIn(after, resource)) changes.push(change("stopped", resource, resource.hourly, 0));
  return changes;
}
