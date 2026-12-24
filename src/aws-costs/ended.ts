// What ran this month and had ended before the first reading. No list has it any more, but AWS counts the vCPUs in use for its
// quotas, and CloudWatch keeps that for every hour: what was counted beyond what still runs has ended. Which types of machines
// those were is in the event history. Their disks and addresses are taken to be like those of such machines that still run.
import type { AwsClient } from "./aws-client.js";
import type { Spent } from "./calculated.js";
import { DAY_MS, dayOf, HOUR_MS } from "./days.js";
import { COUNTED_CLASSES, countedAs, EC2, ECS, machineMeter, spotMeter, type Meter } from "./inventory.js";
import { usageTypes, type LiveRate, type PricedResource } from "./live.js";
import { readSeries } from "./metrics.js";
import { sum } from "./numbers.js";
import { readStretch } from "./trail.js";

export type PriceOf = (region: string, meter: Meter) => Promise<number | null>;

/** How many hours of a vCPU a class of machines or containers had in an hour or on a day. */
interface Counted { as: string; at: number; cpuHours: number }

const COUNTED = [...COUNTED_CLASSES.map((name) => ["EC2", name]), ["Fargate", "Standard"]].flatMap(([service, name]) => ["OnDemand", "Spot"].map((kind) => [service, `${name}/${kind}`]));

/** What AWS counted hour by hour, up to now. */
async function readCounted(aws: AwsClient, region: string, from: number, to: number): Promise<Counted[]> {
  const series = await readSeries(aws, region, COUNTED.map(([Service, Class], index) => ({ Id: `m${index}`, MetricStat: { Period: HOUR_MS / 1000, Stat: "Average",
    Metric: { Namespace: "AWS/Usage", MetricName: "ResourceCount", Dimensions: Object.entries({ Service, Class, Type: "Resource", Resource: "vCPU" }).map(([Name, Value]) => ({ Name, Value })) } } })), from, to);
  return series.flatMap(({ Id, Timestamps, Values }) => Values.map((cpus, index) => {
    const at = Timestamps[index] * 1000;
    return { as: COUNTED[Number(Id.slice(1))].join(" "), at, cpuHours: cpus * Math.min(1, (to - at) / HOUR_MS) };
  }));
}

/** What of it still runs, since it was started. */
const stillRuns = (here: PricedResource[], { as, at }: Counted, to: number): number =>
  sum(here.map(({ cpus, startedAt }) => (cpus?.[as] ?? 0) * Math.max(0, Math.min(to, at + HOUR_MS) - Math.max(at, startedAt ? Date.parse(startedAt) : at)) / HOUR_MS));

/** What was counted beyond that, day by day. */
function beyond(counted: Counted[], here: PricedResource[], to: number): Counted[] {
  const days = new Map<string, Counted>();
  for (const hour of counted) {
    const left = hour.cpuHours - stillRuns(here, hour, to), key = `${hour.as}|${dayOf(hour.at)}`;
    if (left > 0) days.set(key, { ...hour, cpuHours: (days.get(key)?.cpuHours ?? 0) + left });
  }
  return [...days.values()];
}

/** One type among what ended: its part of the vCPUs, how many each one of it has, and what an hour of it costs. */
interface Ended { share: number; cpus: number; costs: Array<{ service: string; what: string; hourly: number }> }

interface StartedMachine { instanceId: string; instanceType: string; instanceLifecycle?: string; platform?: string; cpuOptions: { coreCount: number; threadsPerCore: number } }
/** Enough of the last starts to know the types, and read in a few seconds. */
const PAGES = 4, HISTORY_MS = 89 * DAY_MS;

/** The machines that were started last and do not run any more. */
async function machinesGone(aws: AwsClient, region: string, here: PricedResource[], to: number): Promise<StartedMachine[]> {
  const { records } = await readStretch(aws, region, ["EventName", "RunInstances"], to - HISTORY_MS, to, PAGES), ids = new Set(here.map(({ id }) => id));
  return records.filter(({ error }) => !error).flatMap(({ response }) => (response as { instancesSet: { items: StartedMachine[] } }).instancesSet.items).filter(({ instanceId }) => !ids.has(instanceId));
}

/** What an hour of a type of machine costs, with the disks and addresses that such machines have now. */
async function costsOf(region: string, meter: Meter, here: PricedResource[], priceOf: PriceOf): Promise<Ended["costs"]> {
  const alike = here.filter(({ size }) => size === `1 ${meter.usage}`), ids = new Set(alike.map(({ id }) => id));
  return [{ service: EC2, what: meter.usage, hourly: await priceOf(region, meter) ?? 0 },
    ...here.filter(({ attachedTo }) => attachedTo && ids.has(attachedTo)).map((resource) => ({ service: resource.service, what: usageTypes(resource), hourly: (resource.hourly ?? 0) / alike.length }))];
}

/** The types a class of machines had, by how many of each were started. */
async function typesOf(as: string, gone: StartedMachine[], region: string, here: PricedResource[], priceOf: PriceOf): Promise<Ended[]> {
  const types = new Map<string, { meter: Meter; cpus: number; count: number }>();
  for (const { instanceType, instanceLifecycle, platform, cpuOptions } of gone) {
    const spot = instanceLifecycle === "spot", windows = platform === "windows", meter = spot ? spotMeter(instanceType, windows ? "Windows" : undefined) : machineMeter(instanceType, windows ? "RunInstances:0002" : undefined), key = JSON.stringify(meter);
    if (countedAs(instanceType, spot) === as) types.set(key, { meter, cpus: cpuOptions.coreCount * cpuOptions.threadsPerCore, count: (types.get(key)?.count ?? 0) + 1 });
  }
  const all = sum([...types.values()].map(({ cpus, count }) => cpus * count));
  return Promise.all([...types.values()].map(async ({ meter, cpus, count }) => ({ share: cpus * count / all, cpus, costs: await costsOf(region, meter, here, priceOf) })));
}

/** A container has two gigabytes for each vCPU at least, and most have no more. */
async function containers(as: string, region: string, priceOf: PriceOf): Promise<Ended[]> {
  const kind = as.endsWith("/Spot") ? "SpotUsage-Fargate-" : "Fargate-", hour = async (usage: string, quantity: number) => ({ service: ECS, what: kind + usage, hourly: quantity * (await priceOf(region, { usage: kind + usage, offer: "AmazonECS", quantity, per: "hour" }) ?? 0) });
  return [{ share: 1, cpus: 1, costs: await Promise.all([hour("vCPU-Hours:perCPU", 1), hour("GB-Hours", 2)]) }];
}

/** What it cost, and how many metrics CloudWatch charges for. */
export async function readEnded(aws: AwsClient, region: string, from: number, { at: to, resources }: LiveRate, priceOf: PriceOf): Promise<{ spent: Spent[]; metrics: number }> {
  const here = resources.filter((resource) => resource.region === region && resource.running), ended = beyond(await readCounted(aws, region, from, to), here, to), classes = [...new Set(ended.map(({ as }) => as))];
  const gone = classes.some((as) => as.startsWith("EC2")) ? await machinesGone(aws, region, here, to) : [];
  const types = new Map(await Promise.all(classes.map(async (as) => [as, await (as.startsWith("EC2") ? typesOf(as, gone, region, here, priceOf) : containers(as, region, priceOf))] as const)));
  return { metrics: COUNTED.length, spent: ended.flatMap(({ as, at, cpuHours }) => types.get(as)!.flatMap(({ share, cpus, costs }) => {
    const hours = cpuHours * share / cpus;
    return costs.map(({ service, what, hourly }) => ({ day: dayOf(at), service, region, what, usd: hours * hourly, hours }));
  })) };
}
