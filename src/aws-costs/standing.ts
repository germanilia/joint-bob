// How the resources stand that somebody has watched, as AWS's own lists tell it: what is wrong with each of them now. Whether
// that has lasted long enough to be told is judged in health.ts, which also asks CloudWatch for what only has numbers.
import { MONITORS } from "../../public/app/aws-costs-monitors.js";
import { mapWithConcurrency } from "../concurrency.js";
import type { AwsClient } from "./aws-client.js";
import { DAY_MS } from "./days.js";
import { askEcs, ecsArns, eksNames, eksTrouble, eksVersions, type EksState, type EksVersion } from "./inventory.js";
import type { LiveRate, PricedResource } from "./live.js";
import { sum, usd } from "./numbers.js";
import { machineGroups, serviceLimits, type Limits, type MachineGroup } from "./scaling.js";
import { xmlList, xmlText } from "./xml.js";

/** Something wrong. `why` asks AWS for the reason, which is only worth it once somebody is told. `running` is how much of it runs, where there should be more. */
export interface Wrong { title: string; text: string; why?(): Promise<string>; running?: number }
/** A resource, and what is wrong with it now, by the check that looks for that (public/app/aws-costs-monitors.js). */
export interface Standing {
  region: string; id: string; name: string;
  /** What it costs an hour, where that is known. */
  hourly: number | null;
  wrong: Record<string, Wrong | undefined>;
  /** It is only a part of another one, as the nodes of a cluster are. */
  part?: boolean;
}
/** Where to look, and for which checks. `isOurs`: whether something counts, by its ARN or its tags, where only what has a tag is the project's. `failed` hears which checks cannot be answered now, and why. */
export interface Sight { aws: AwsClient; region: string; live: LiveRate; now: number; checks: Set<string>; isOurs(arn: string, tags?: Record<string, string>): boolean; failed(error: Error, checks: string[]): void }

/** What only some checks need. Where it cannot be read, as with a right that is missing, the others go on. */
async function onlyFor<T>({ checks, failed }: Sight, its: string[], read: () => Promise<T[]>): Promise<T[]> {
  return its.some((check) => checks.has(check)) ? read().catch((error: Error) => { failed(error, its); return []; }) : [];
}

const many = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

// ---- Auto Scaling groups ----

/** Why AWS could not start a machine for a group the last time it tried; nothing where it did not say. */
async function whyNotStarted({ aws, region }: Sight, name: string): Promise<string> {
  const answer = await aws.query("autoscaling", region, "DescribeScalingActivities", "2011-01-01", { AutoScalingGroupName: name, MaxRecords: "10" });
  const failed = xmlList(answer, "DescribeScalingActivitiesResult", "Activities").find((activity) => xmlText(activity, "StatusCode") === "Failed");
  return failed ? `AWS says: ${xmlText(failed, "StatusMessage")}` : "";
}

const groupIn = ({ live, region }: Sight, id: string) => live.groups?.find((group) => group.id === id && group.region === region);

function groupStanding(sight: Sight, { name, group, min, max, desired, running }: MachineGroup): Standing {
  return { region: sight.region, id: group.id, name: group.name, hourly: groupIn(sight, group.id)?.hourly ?? null, wrong: {
    short: running < desired ? { title: `${group.name} wants ${many(desired, "machine")} and has ${running}`, text: "", why: () => whyNotStarted(sight, name), running } : undefined,
    full: max > min && desired >= max ? { title: `${group.name} is at its maximum of ${many(max, "machine")}`, text: "What needs more than that has to wait. Raise the maximum, or find out what takes so much." } : undefined,
  } };
}

const groups = async (sight: Sight): Promise<Standing[]> => (await machineGroups(sight.aws, sight.region)).filter(({ group, tags }) => group.kind === "machines" && sight.isOurs("", tags)).map((group) => groupStanding(sight, group));

// ---- EKS ----

/** AWS charges extra for a version that is older than its standard support, and tells the day on which that begins. */
const SOON_MS = 30 * DAY_MS;
/** That day can be in another year. */
const dateOf = (seconds: number): string => new Date(seconds * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
function supportOf({ name, detail, region, id }: PricedResource, versions: EksVersion[], { live, now }: Sight): Wrong | undefined {
  const version = versions.find(({ clusterVersion }) => detail === `Kubernetes ${clusterVersion}`);
  if (!version) return undefined;
  const { versionStatus, endOfStandardSupportDate: ends, endOfExtendedSupportDate: last } = version, extra = live.resources.find((item) => item.kind === "kubernetes-support" && item.region === region && item.id === id)?.hourly;
  if (versionStatus !== "STANDARD_SUPPORT") return { title: `The cluster ${name} runs ${detail}, which is out of standard support`, text: [extra && `AWS charges ${usd(extra)} an hour extra for that.`, last && `On ${dateOf(last)} AWS upgrades it by itself.`].filter(Boolean).join(" ") };
  return ends && ends * 1000 - now < SOON_MS ? { title: `Standard support of ${detail} ends on ${dateOf(ends)}, and the cluster ${name} runs it`, text: "From then on AWS charges extra for every hour, or upgrades the cluster by itself when it is set to standard support." } : undefined;
}

/** The groups of nodes that EKS manages, with what it says is wrong with them. */
async function nodeGroups({ aws, region }: Sight, cluster: string): Promise<Standing[]> {
  const path = `/clusters/${encodeURIComponent(cluster)}/node-groups`;
  return mapWithConcurrency(await eksNames(aws, region, path, "nodegroups"), 5, async (group) => {
    const { nodegroup } = await aws.rest<{ nodegroup: EksState }>("eks", region, "GET", `${path}/${encodeURIComponent(group)}`), text = eksTrouble(nodegroup), name = `${cluster} / ${group}`;
    return { region, id: `nodes/${cluster}/${group}`, name, hourly: null, part: true, wrong: { problem: text ? { title: `AWS reports a problem with the nodes ${name}`, text } : undefined } };
  });
}

/** Each cluster, and its groups of nodes. */
async function eks(sight: Sight): Promise<Standing[]> {
  const { aws, region, live } = sight, clusters = live.resources.filter((item) => item.kind === "kubernetes" && item.region === region), isOf = (name: string): boolean => clusters.some((cluster) => name.startsWith(`${cluster.name} / `));
  if (!clusters.length) return [];
  const [versions, machines, nodes] = await Promise.all([
    onlyFor(sight, ["support"], () => eksVersions(aws, region)),
    onlyFor(sight, ["short", "full"], () => machineGroups(aws, region)),
    onlyFor(sight, ["problem"], () => Promise.all(clusters.map(({ name }) => nodeGroups(sight, name)))),
  ]);
  return [
    ...clusters.map((cluster): Standing => {
      const { id, name, trouble } = cluster, its = [...live.resources.filter((item) => item.kind.startsWith("kubernetes") && item.region === region && item.id === id), ...(live.groups ?? []).filter((group) => group.region === region && group.name.startsWith(`${name} / `))];
      return { region, id, name, hourly: sum(its.map(({ hourly }) => hourly ?? 0)), wrong: { problem: trouble ? { title: `AWS reports a problem with the cluster ${name}`, text: trouble } : undefined, support: supportOf(cluster, versions, sight) } };
    }),
    ...nodes.flat(), ...machines.filter(({ group }) => group.kind === "nodes" && isOf(group.name)).map((group) => ({ ...groupStanding(sight, group), part: true })),
  ];
}

// ---- ECS ----

interface EcsService { serviceArn: string; serviceName: string; clusterArn: string; status: string; desiredCount: number; runningCount: number; events?: Array<{ message: string }>; deployments?: Array<{ rolloutState?: string; rolloutStateReason?: string }> }
/** The most services ECS describes at once. */
const DESCRIBED = 10;

export async function ecsServices(aws: AwsClient, region: string): Promise<EcsService[]> {
  const found = await mapWithConcurrency(await ecsArns(aws, region, "ListClusters", "clusterArns"), 5, async (cluster) => {
    const arns = await ecsArns(aws, region, "ListServices", "serviceArns", { cluster, maxResults: 100 }), services: EcsService[] = [];
    for (let at = 0; at < arns.length; at += DESCRIBED) services.push(...(await askEcs<{ services: EcsService[] }>(aws, region, "DescribeServices", { cluster, services: arns.slice(at, at + DESCRIBED) })).services);
    return services;
  });
  return found.flat().filter(({ status }) => status === "ACTIVE");
}

/** ECS writes down what it could not do, and when a service is well again; the newest comes first. */
const NOT_DONE = /unable to|unhealthy|failed/, WELL = /has reached a steady state/, STOPPING = /unable to consistently start tasks/;

function serviceStanding({ region, live }: Sight, { serviceName, clusterArn, desiredCount, runningCount, events = [], deployments = [] }: EcsService, limits: Array<Limits & { id: string }>): Standing {
  const cluster = clusterArn.split("/").at(-1)!, id = `service/${cluster}/${serviceName}`, name = `${cluster} / ${serviceName}`, limit = limits.find((item) => item.id === id);
  const failed = deployments.find(({ rolloutState }) => rolloutState === "FAILED"), said = events.map(({ message }) => message).find((message) => WELL.test(message) || NOT_DONE.test(message)) ?? "", reason = WELL.test(said) ? "" : said && `AWS says: ${said}`;
  return { region, id, name, hourly: live.resources.find((item) => item.kind === "fargate" && item.region === region && item.id === id)?.hourly ?? null, wrong: {
    problem: failed ? { title: `A deployment of the service ${name} failed`, text: `AWS says: ${failed.rolloutStateReason ?? "nothing about why"}` } : STOPPING.test(said) ? { title: `Tasks of the service ${name} keep stopping`, text: reason } : undefined,
    short: runningCount < desiredCount ? { title: `${name} wants ${many(desiredCount, "task")} and has ${runningCount}`, text: reason, running: runningCount } : undefined,
    full: limit && limit.max > limit.min && desiredCount >= limit.max ? { title: `${name} is at its maximum of ${many(limit.max, "task")}`, text: "What needs more than that has to wait. Raise the maximum, or find out what takes so much." } : undefined,
  } };
}

async function services(sight: Sight): Promise<Standing[]> {
  const { aws, region, isOurs } = sight, [found, limits] = await Promise.all([ecsServices(aws, region), onlyFor(sight, ["full"], () => serviceLimits(aws, region))]);
  return found.filter(({ serviceArn }) => isOurs(serviceArn)).map((service) => serviceStanding(sight, service, limits));
}

// ---- all of them ----

/** What is on the list of running resources. A machine of a group is not watched by itself: its group replaces it. */
const listed = (type: string, { region, live }: Sight): Standing[] => live.resources.filter((item) => item.kind === MONITORS[type].kind && item.region === region && (item.running || item.trouble) && !item.group).map(({ id, name, hourly, trouble }) =>
  ({ region, id, name, hourly, wrong: { state: trouble ? { title: `AWS reports a problem with ${name}`, text: trouble } : undefined } }));

const OWN: Record<string, (sight: Sight) => Promise<Standing[]>> = { eks, groups, services };
/** How the resources of a type stand in a region. Null for a type that only CloudWatch knows. */
export const standingsOf = async (type: string, sight: Sight): Promise<Standing[] | null> => OWN[type] ? OWN[type](sight) : MONITORS[type].kind ? listed(type, sight) : null;
