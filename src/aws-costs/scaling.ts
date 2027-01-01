// What comes and goes by itself. An Auto Scaling group, the nodes of a Kubernetes cluster and a service of ECS add and remove
// machines and tasks all day, and that is no news: somebody said how many there may be. So it is known which part of the costs is
// theirs and within their limits (`scaled`), and what looks for jumps and for unusual costs leaves that part out. What goes beyond
// it is told as ever: a group that is new, limits that somebody raised and machines that cost far more are only usual after a day.
import { mapWithConcurrency } from "../concurrency.js";
import type { AwsClient } from "./aws-client.js";
import type { BilledRow } from "./billing.js";
import type { CostDay } from "./costs.js";
import { addDays, dayOf } from "./days.js";
import { groupIn, paged, type GroupKind, type GroupName, type RegionFailure } from "./inventory.js";
import { addedHourly, groupKey, resourceKey, usageTypes, type LiveRate, type PricedResource, type ResourceChange } from "./live.js";
import { sum } from "./numbers.js";
import { splitUsageType } from "./regions.js";
import type { Of, SharedRate } from "./together.js";
import type { TrailEvent } from "./trail.js";
import { xmlList, xmlText } from "./xml.js";

/** A group as it is now. */
export interface ScalingGroup extends GroupName {
  region: string;
  service: string;
  /** How many machines or tasks run, and between how many there may be; null where only its cluster knows that, or where nobody said. */
  count: number;
  min: number | null;
  max: number | null;
  /** What all of it costs an hour, with the disks and addresses of its machines. */
  hourly: number;
  /** The most it might cost an hour, by the day on which that was so, and how much is usual by now. */
  room: Record<string, number>;
  usual: number;
  /** The usage types it is billed under. */
  usage: string[];
  /** AWS does not have it any more. */
  gone?: boolean;
}

// ---- the limits ----

export interface Limits { min: number; max: number }

/** An Auto Scaling group as AWS lists it. */
export interface MachineGroup extends Limits { /** What AWS calls it, and what it is called here. */ name: string; group: GroupName; tags: Record<string, string>; /** How many machines it wants, and how many are in service. */ desired: number; running: number }

export async function machineGroups(aws: AwsClient, region: string): Promise<MachineGroup[]> {
  return paged<MachineGroup>(async (token) => {
    const answer = await aws.query("autoscaling", region, "DescribeAutoScalingGroups", "2011-01-01", { MaxRecords: "100", ...(token ? { NextToken: token } : {}) }), number = (node: Parameters<typeof xmlText>[0], name: string): number => Number(xmlText(node, name));
    return { next: xmlText(answer, "DescribeAutoScalingGroupsResult", "NextToken") || undefined, items: xmlList(answer, "DescribeAutoScalingGroupsResult", "AutoScalingGroups").map((node) => {
      const name = xmlText(node, "AutoScalingGroupName"), tags = Object.fromEntries(xmlList(node, "Tags").map((tag) => [xmlText(tag, "Key"), xmlText(tag, "Value")]));
      return { name, group: groupIn({ ...tags, "aws:autoscaling:groupName": name })!, tags, min: number(node, "MinSize"), max: number(node, "MaxSize"), desired: number(node, "DesiredCapacity"), running: xmlList(node, "Instances").filter((machine) => xmlText(machine, "LifecycleState") === "InService").length };
    }) };
  });
}

/** The services of ECS whose tasks are added and removed by themselves, each with its limits. */
export const serviceLimits = (aws: AwsClient, region: string): Promise<Array<Limits & { id: string }>> => paged(async (NextToken) => {
  const page = await aws.json<{ ScalableTargets: Array<{ ResourceId: string; MinCapacity: number; MaxCapacity: number }>; NextToken?: string }>("application-autoscaling", region, "AnyScaleFrontendService.DescribeScalableTargets", { ServiceNamespace: "ecs", NextToken });
  return { items: page.ScalableTargets.map(({ ResourceId, MinCapacity, MaxCapacity }) => ({ id: ResourceId, min: MinCapacity, max: MaxCapacity })), next: page.NextToken };
});

const machineLimits = async (aws: AwsClient, region: string): Promise<Array<Limits & { id: string }>> => (await machineGroups(aws, region)).map(({ group: { id }, min, max }) => ({ id, min, max }));

/** The limits of some groups. Those of a pool of nodes stand inside its cluster, where these credentials do not get. */
export async function readLimits(aws: AwsClient, groups: Array<Pick<ScalingGroup, "region" | "kind">>): Promise<{ limits: Map<string, Limits>; failures: RegionFailure[] }> {
  const failures: RegionFailure[] = [], lists = [{ read: machineLimits, kinds: ["machines", "nodes"] }, { read: serviceLimits, kinds: ["service"] }];
  const jobs = lists.flatMap(({ read, kinds }) => [...new Set(groups.filter(({ kind }) => kinds.includes(kind)).map(({ region }) => region))].map((region) => ({ region, read })));
  const found = await mapWithConcurrency(jobs, 20, async ({ region, read }) => {
    try { return (await read(aws, region)).map(({ id, min, max }) => [groupKey({ region, id }), { min, max }] as const); }
    catch (error) { failures.push({ region, error: (error as Error).message }); return []; }
  });
  return { limits: new Map(found.flat()), failures };
}

// ---- how the groups stand ----

/** The resources, each with its group. The disks and addresses of a machine belong to the machine's; some are there a little longer than it. */
function withGroups(resources: PricedResource[], before: PricedResource[]): PricedResource[] {
  const listed = new Map(resources.map((resource) => [resourceKey(resource), resource])), known = new Map(before.map((resource) => [resourceKey(resource), resource]));
  return resources.map((resource) => {
    if (resource.group || !resource.attachedTo) return resource;
    const { group } = listed.get(resourceKey({ kind: "instance", region: resource.region, id: resource.attachedTo })) ?? known.get(resourceKey(resource)) ?? resource;
    return group ? { ...resource, group } : resource;
  });
}

const isCounted = ({ kind, running }: PricedResource): boolean => running && (kind === "instance" || kind === "fargate");

/** How many there can be for a while: AWS starts new machines before it takes the old ones away, one or a tenth more than the limit, and ECS runs the tasks of two versions beside each other. */
const mostOf = (kind: GroupKind, max: number): number => kind === "service" ? max * 2 : max + Math.max(1, max / 10);
/** What has no limits that can be known may grow to this many times what it is. */
const GROWTH = 2;

/** What a group may cost an hour: its dearest machine, with what is attached to it, as often as there can be one. */
function roomFor(members: PricedResource[], kind: GroupKind, count: number, max: number | null): number {
  const machines = new Map<string, number>();
  for (const { id, attachedTo = id, hourly } of members) machines.set(attachedTo, (machines.get(attachedTo) ?? 0) + (hourly ?? 0));
  const costs = [...machines.values()];
  return max === null ? sum(costs) * GROWTH : Math.max(...costs) / (kind === "service" ? count : 1) * mostOf(kind, max);
}

/** From how many days ago on what a group might cost is usual, and for how many days it stays so: many have other limits at night, at the weekend or when a month ends, and the bill of the last month and the two weeks before it is looked at with what is usual now. */
const USUAL_AFTER = 2, REMEMBERED = 45;

/** What a group may cost an hour by now: the most it might on a day that is long enough ago. */
const usualOf = (room: ScalingGroup["room"], now: number): number => Math.max(0, ...Object.entries(room).filter(([day]) => day <= addDays(dayOf(now), -USUAL_AFTER)).map(([, usd]) => usd));

/** From how many letters on two names begin alike. */
const ALIKE = 3;
function sameLetters(left: string, right: string): number {
  let count = 0;
  while (count < left.length && left[count] === right[count]) count += 1;
  return count;
}
/** A group that is gone leaves what it might cost to the new one that takes its place. Terraform, CloudFormation, CodeDeploy and EKS make another group for many a change, and only the end of its name is new. */
function withHeirs(groups: ScalingGroup[], now: number): ScalingGroup[] {
  const left = new Set(groups.filter(({ gone }) => gone));
  const others = groups.filter(({ gone }) => !gone).map((group) => {
    const alike = group.usual ? [] : [...left].filter(({ kind, region }) => kind === group.kind && region === group.region).map((from) => ({ from, letters: sameLetters(from.name, group.name) })).filter(({ letters }) => letters >= ALIKE).sort((one, other) => other.letters - one.letters);
    if (!alike.length) return group;
    const [{ from }] = alike, room = { ...from.room, ...group.room };
    left.delete(from);
    return { ...group, room, usual: usualOf(room, now), usage: [...new Set([...from.usage, ...group.usage])] };
  });
  return [...others, ...left];
}

/** The groups among the resources, beside how they were. Only a whole check knows the `limits`; a look at some of the lists tells no more than what they cost by then. What runs at the first reading is usual. */
export function scalingGroups(found: PricedResource[], previous: LiveRate | null, now: number, limits?: Map<string, Limits>): { resources: PricedResource[]; groups?: ScalingGroup[] } {
  const resources = withGroups(found, previous?.resources ?? []), today = dayOf(now), usualDay = addDays(today, -USUAL_AFTER), day = previous?.groups ? today : usualDay;
  if (!limits && !previous?.groups) return { resources };
  const known = new Map((previous?.groups ?? []).map((group) => [groupKey(group), group])), members = new Map<string, PricedResource[]>();
  for (const resource of resources) if (resource.group) {
    const key = groupKey({ region: resource.region, id: resource.group.id });
    members.set(key, [...(members.get(key) ?? []), resource]);
  }
  return { resources, groups: withHeirs([...new Set([...known.keys(), ...members.keys()])].flatMap((key): ScalingGroup[] => {
    const before = known.get(key), its = members.get(key) ?? [], machines = its.filter(isCounted), count = sum(machines.map((machine) => machine.count ?? 1)), hourly = sum(its.map((resource) => resource.hourly ?? 0));
    const { region, service } = machines[0] ?? before ?? its[0], { id, name, kind } = its[0]?.group ?? before!, { min, max } = limits?.get(key) ?? before ?? { min: null, max: null };
    const room = Object.fromEntries(Object.entries(before?.room ?? {}).filter(([earlier]) => earlier >= addDays(today, -REMEMBERED)));
    // One that has nothing running, but is still there, may cost what it might before.
    const mayCost = !limits ? 0 : count && hourly ? roomFor(its, kind, count, max) : limits.has(key) ? Object.entries(room).sort().at(-1)?.[1] ?? 0 : 0;
    if (mayCost) room[day] = Math.max(room[day] ?? 0, mayCost);
    if (!its.length && !Object.keys(room).length) return [];
    // A pool of nodes and a service without limits are on no list, so nobody knows whether they are still there.
    const gone = its.length ? false : limits ? (kind === "machines" || kind === "nodes") && !limits.has(key) : before!.gone === true;
    return [{ id, name, kind, region, service, count, min, max, hourly, room, usual: usualOf(room, now), ...(gone ? { gone } : {}),
      usage: [...new Set([...(before?.usage ?? []), ...its.flatMap((resource) => usageTypes(resource).split(" + ").filter(Boolean))])] }];
  }), now) };
}

/** Whether a line of the bill is of what adds and removes its machines or tasks by itself, and has for a while. */
export function isScaled({ detail }: BilledRow, groups: ScalingGroup[]): boolean {
  const billed = splitUsageType(detail);
  return groups.some(({ region, usual, usage }) => usual > 0 && region === billed.region && usage.includes(billed.usage));
}

/** The days without what some lines of the bill cost. */
export function daysWithout(days: CostDay[], lines: BilledRow[], basis: "unblended" | "amortized"): CostDay[] {
  const costs = new Map<string, number>();
  for (const line of lines) costs.set(`${line.day}|${line.name}`, (costs.get(`${line.day}|${line.name}`) ?? 0) + line[basis]);
  return days.map((day) => ({ ...day, services: Object.fromEntries(Object.entries(day.services).map(([service, cost]) => [service, cost - (costs.get(`${day.day}|${service}`) ?? 0)])) }));
}

/** What the services that scale do themselves. They never go beyond the limits that somebody gave them. */
const SCALERS = /^AWSServiceRoleFor(AutoScaling|ApplicationAutoScaling_)/;
/** A role in which no person signed in. What a person does with a machine is not the group's doing, whatever the machine is tagged with. */
const BY_PROGRAM = / \/ [^@]+$/;
/** Whether something was done by a group that has been there for a while, or for one. */
export function isScaling({ actor, region, group }: TrailEvent, groups: ScalingGroup[]): boolean {
  return group ? BY_PROGRAM.test(actor) && groups.some((item) => groupKey(item) === groupKey({ region, id: group }) && item.usual > 0) : SCALERS.test(actor);
}

// ---- how people read it ----

const TYPES_NAMED = 3;
/** "3 × t3.large, 1 × m6i.large". */
function typesOf(machines: PricedResource[]): string {
  const types = new Map<string, number>();
  for (const { detail } of machines) types.set(detail.split(", ")[0], (types.get(detail.split(", ")[0]) ?? 0) + 1);
  const named = [...types].sort((left, right) => right[1] - left[1]).map(([type, count]) => `${count} × ${type}`);
  return [...named.slice(0, TYPES_NAMED), ...(named.length > TYPES_NAMED ? [`${named.length - TYPES_NAMED} other types`] : [])].join(", ");
}
const limitWords = ({ min, max }: ScalingGroup): string => max === null ? "" : min === max ? `always ${max}` : `between ${min} and ${max}`;

/** What runs, as people think of it: a group of machines is one entry, with all that belongs to its machines. */
export function asListed({ resources, groups }: Pick<SharedRate, "resources" | "groups">): Array<Of<PricedResource>> {
  const keyOf = (account: string, region: string, id: string): string => `${account}|${groupKey({ region, id })}`, known = new Map(groups.map((group) => [keyOf(group.account, group.region, group.id), group])), members = new Map<Of<ScalingGroup>, Array<Of<PricedResource>>>();
  const single = resources.flatMap((resource) => {
    const group = resource.group && known.get(keyOf(resource.account, resource.region, resource.group.id));
    if (!group) return [resource];
    if (group.kind === "service") return [{ ...resource, detail: [resource.detail, limitWords(group)].filter(Boolean).join(", ") }];
    members.set(group, [...(members.get(group) ?? []), resource]);
    return [];
  });
  return [...single, ...[...members].map(([group, its]) => {
    const { account, id, name, kind, service, region, hourly } = group, machines = its.filter(isCounted), started = machines.flatMap(({ startedAt }) => startedAt ? [startedAt] : []).sort();
    return { account, id, name, kind, service, region, detail: [typesOf(machines), limitWords(group)].filter(Boolean).join(", "), running: machines.length > 0, startedAt: started[0] ?? null, idle: null, hourly: its.some((item) => item.hourly !== null) ? hourly : null, size: "" };
  })];
}

/** Changes as people read them: what a group did by itself on one day is one entry. */
export function gathered(changes: Array<Of<ResourceChange>>): Array<Of<ResourceChange>> {
  const days = new Map<string, Array<Of<ResourceChange>>>(), others = changes.filter(({ group }) => !group);
  for (const change of changes) if (change.group) {
    const key = `${change.account}|${change.resource.region}|${change.group.id}|${dayOf(change.at)}`, its = days.get(key);
    if (its) its.push(change); else days.set(key, [change]);
  }
  return [...others, ...[...days].map(([key, its]): Of<ResourceChange> => {
    const [{ account, group, resource: { region } }] = its, machines = its.filter(({ resource: { kind } }) => kind === "instance" || kind === "fargate"), many = (what: ResourceChange["what"], word: string): string => { const count = machines.filter((change) => change.what === what).length; return count ? `${count} ${word}` : ""; };
    return { account, id: `scaled|${key}`, at: Math.max(...its.map(({ at }) => at)), what: "changed", group, before: 0, after: sum(its.map((change) => addedHourly(change) ?? 0)),
      resource: { id: group!.id, name: group!.name, kind: group!.kind === "service" ? "fargate" : group!.kind, service: (machines[0] ?? its[0]).resource.service, region, detail: [many("started", "started"), many("stopped", "stopped"), many("changed", machines.length === 1 ? "change of size" : "changes of size")].filter(Boolean).join(", ") } };
  })];
}
