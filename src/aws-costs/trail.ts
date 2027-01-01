// Who changed what, from CloudTrail's event history. It is free, covers the last 90 days in every account without any
// setup, and has an event after a minute or two (instant.ts is quicker). AWS allows two requests a second for each region, so each check reads a
// limited number of pages, newest first; what it did not get to is remembered and read by the next checks.
import { setTimeout as wait } from "node:timers/promises";
import type { AwsClient } from "./aws-client.js";
import { groupIn } from "./inventory.js";
import type { ResourceChange } from "./live.js";

export interface TrailEvent {
  id: string;
  at: number;
  /** RunInstances, CreateDBInstance, … */
  name: string;
  /** ec2, rds, … */
  source: string;
  region: string;
  actor: string;
  from: string;
  resources: string[];
  /** The group that a machine was started for, or taken away from (scaling.ts). */
  group?: string;
}

/** A whole event. Only its `event` is kept; the rest is looked at for what is suspicious (suspicions.ts). */
export interface TrailRecord {
  event: TrailEvent;
  /** What CloudTrail finds the other events of the same user or session by. */
  username: string;
  /** Root, IAMUser, AssumedRole, IdentityCenterUser, AWSService, … */
  identity: string;
  /** Why AWS refused it, and what it said about that. */
  error: string | null;
  refusal: string;
  request: unknown;
  response: unknown;
  extra: unknown;
}

/** The one thing CloudTrail can be asked for. */
export type Lookup = [attribute: "ReadOnly" | "EventSource" | "EventName" | "Username", value: string];
export const CHANGES_MADE: Lookup = ["ReadOnly", "false"];

/** How far a region's events were read: everything up to `readTo`, but for one stretch still to read. `settled` is when it was last read thoroughly. */
export interface TrailPosition { readTo: number; settled?: number; gap: { from: number; to: number } | null }

/** Services whose changes can move the bill. */
const SOURCES = new Set(["ec2", "rds", "elasticache", "es", "aoss", "redshift", "redshift-serverless", "eks", "ecs", "lambda", "dynamodb", "sagemaker", "bedrock", "bedrock-agentcore", "elasticloadbalancing", "autoscaling",
  "application-autoscaling", "s3", "cloudfront", "apigateway", "kinesis", "firehose", "kafka", "mq", "elasticmapreduce", "emr-serverless", "glue", "athena", "lightsail", "elasticfilesystem", "fsx", "backup", "dms", "batch",
  "apprunner", "memorydb", "transfer", "workspaces", "savingsplans", "route53", "route53domains", "cloudformation", "marketplace", "aws-marketplace", "airflow", "docdb-elastic", "globalaccelerator", "directconnect", "timestream", "qbusiness", "kendra"]);
export const CHANGES = /^(Run|Start|Stop|Terminate|Create|Delete|Modify|Update|Put|Allocate|Release|Restore|Resize|Purchase|Launch|Import|Copy|Increase|Decrease|Enable|Disable|Set|Execute|Subscribe|Request|Register|Scale)/;
/** Changes made all the time by the services themselves, which cost nothing. */
const NOISE = /^(CreateTags|DeleteTags|CreateNetworkInterface|DeleteNetworkInterface|CreateLogStream|CreateSecurityGroup|DeleteSecurityGroup|RegisterTargets|UpdateInstanceInformation|PutMetric.*|PutEvaluations|StartQuery|StopQuery|CreateGrant|RegisterContainerInstance|PutImage.*|PutBucket(?!Lifecycle|IntelligentTiering|Replication).*|StartQueryExecution|CreatePartition|UpdateTable(Statistics)?|BatchPut.*|UpdateDatabase|PutObject.*|UpdateAssumeRolePolicy|RegisterTaskDefinition|UpdateItem)$/;

const PAGES_PER_CHECK = 12;
/** AWS allows two requests a second for each region. */
export const PAUSE_MS = 500;
/** An event can take this long to arrive, so what is that new is read again. Nearly all arrive within the shorter time, which is enough for the brief readings in between. */
const LATE_MS = 20 * 60_000, MOSTLY_LATE_MS = 3 * 60_000;
const FIRST_READ_MS = 24 * 3_600_000;

interface Listed { EventId: string; EventName: string; EventTime: number; EventSource: string; Username?: string; Resources?: Array<{ ResourceName?: string }> }
interface LookupPage { NextToken?: string; Events: Array<Listed & { CloudTrailEvent: string }> }
interface EventDetail { errorCode?: string; errorMessage?: string; sourceIPAddress?: string; userIdentity?: { type?: string; arn?: string; userName?: string; invokedBy?: string; sessionContext?: { sessionIssuer?: { userName?: string } } }; requestParameters?: unknown; responseElements?: unknown; additionalEventData?: unknown }
/** An event as EventBridge brings it (instant.ts). */
export type ArrivedEvent = EventDetail & { eventID: string; eventName: string; eventTime: string; eventSource: string };

/** Whoever did what AWS has no name for. */
export const NAMELESS = "unknown";
/** The person or role behind an event: "deploy-role / ilia" for a person who took a role. */
function actorOf(identity: EventDetail["userIdentity"], username: string | undefined): string {
  if (!identity) return username ?? NAMELESS;
  if (identity.type === "Root") return "root";
  const role = identity.sessionContext?.sessionIssuer?.userName, session = identity.arn?.split("/").at(-1);
  if (role) return session && session !== role ? `${role} / ${session}` : role;
  return identity.userName ?? identity.invokedBy ?? username ?? session ?? NAMELESS;
}

/** The ids an event names: those CloudTrail lists, and any AWS id or name in what was asked and answered. */
function resourcesOf(listed: Listed["Resources"], detail: EventDetail): string[] {
  const named = (listed ?? []).map((resource) => resource.ResourceName).filter((name): name is string => Boolean(name));
  const text = JSON.stringify([detail.requestParameters, detail.responseElements]);
  const found = [...text.matchAll(/"(?:instanceId|volumeId|natGatewayId|vpcEndpointId|publicIp|allocationId|dBInstanceIdentifier|cacheClusterId|clusterIdentifier|clusterName|name|loadBalancerName|endpointName|notebookInstanceName|domainName|service|functionName|tableName)":"([^"]{1,200})"/gi)].map((match) => match[1]);
  return [...new Set([...named, ...found])].slice(0, 20);
}

/** The tags in what was asked and answered, wherever they stand in it. AWS writes "key" and "Key". */
function tagsIn(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const { key, Key = key, value: text, Value = text } = value as Record<string, unknown>;
  return Object.assign(typeof Key === "string" && typeof Value === "string" ? { [Key]: Value } : {}, ...Object.values(value).map(tagsIn)) as Record<string, string>;
}

function recordOf(event: Listed, detail: EventDetail, region: string): TrailRecord {
  const { userIdentity, errorCode, errorMessage, requestParameters, responseElements, additionalEventData } = detail, group = groupIn(tagsIn([requestParameters, responseElements]))?.id;
  return {
    event: { id: event.EventId, at: Math.round(event.EventTime * 1000), name: event.EventName, source: event.EventSource.replace(/\.amazonaws\.com$/, ""), region, actor: actorOf(userIdentity, event.Username), from: detail.sourceIPAddress ?? "", resources: resourcesOf(event.Resources, detail), ...(group ? { group } : {}) },
    username: event.Username ?? "", identity: userIdentity?.type ?? "", error: errorCode ?? null, refusal: errorMessage ?? "", request: requestParameters, response: responseElements, extra: additionalEventData,
  };
}

/** What the event history finds the other events of the same user or session by; an event itself does not say it. */
const usernameOf = (identity: EventDetail["userIdentity"]): string | undefined => identity?.userName ?? (identity?.type === "Root" ? "root" : identity?.arn?.split("/").at(-1));

/** The same record from an event that EventBridge brought. */
export const arrivedRecord = (detail: ArrivedEvent, region: string): TrailRecord =>
  recordOf({ EventId: detail.eventID, EventName: detail.eventName, EventTime: Date.parse(detail.eventTime) / 1000, EventSource: detail.eventSource, Username: usernameOf(detail.userIdentity) }, detail, region);

/** What moves the bill, out of everything an account does. A refused request changed nothing. */
export const costEvents = (records: TrailRecord[]): TrailEvent[] =>
  records.filter(({ event: { source, name }, error }) => !error && SOURCES.has(source) && CHANGES.test(name) && !NOISE.test(name)).map((record) => record.event);

/** One page of a region's events, newest first. */
export const lookupEvents = (aws: AwsClient, region: string, [AttributeKey, AttributeValue]: Lookup, from: number, to: number, NextToken: string | undefined): Promise<LookupPage> =>
  aws.json("cloudtrail", region, "com.amazonaws.cloudtrail.v20131101.CloudTrail_20131101.LookupEvents", {
    LookupAttributes: [{ AttributeKey, AttributeValue }], StartTime: Math.floor(from / 1000), EndTime: Math.ceil(to / 1000), MaxResults: 50, NextToken });

/** Reads one stretch newest first, within a number of pages. `reached` is the time of the last event it got to, or the start when it read it all. */
export async function readStretch(aws: AwsClient, region: string, lookup: Lookup, from: number, to: number, pages: number): Promise<{ records: TrailRecord[]; reached: number; pages: number }> {
  const records: TrailRecord[] = [];
  let NextToken: string | undefined, reached = to, used = 0;
  while (used < pages) {
    const page: LookupPage = await lookupEvents(aws, region, lookup, from, to, NextToken);
    used += 1;
    records.push(...page.Events.map((event) => recordOf(event, JSON.parse(event.CloudTrailEvent) as EventDetail, region)));
    if (page.Events.length) reached = page.Events[page.Events.length - 1].EventTime * 1000;
    NextToken = page.NextToken;
    if (!NextToken) return { records, reached: from, pages: used };
    if (used < pages) await wait(PAUSE_MS);
  }
  return { records, reached, pages: used };
}

/** The events of a region since the last reading, and as much of an unread older stretch as this one has room for. */
export async function readTrail(aws: AwsClient, region: string, lookup: Lookup, position: TrailPosition | undefined, now: number, { pages = PAGES_PER_CHECK, thorough = true } = {}): Promise<{ records: TrailRecord[]; position: TrailPosition }> {
  const from = !position ? now - FIRST_READ_MS : thorough ? (position.settled ?? position.readTo) - LATE_MS : position.readTo - MOSTLY_LATE_MS, settled = thorough || !position ? now : position.settled;
  const fresh = await readStretch(aws, region, lookup, from, now, pages);
  // What is left of this stretch joins what was left before; reading a little twice is harmless, an event is kept by its id.
  const left = fresh.reached > from ? { from: position?.gap?.from ?? from, to: fresh.reached } : position?.gap ?? null;
  if (!left || fresh.pages >= pages) return { records: fresh.records, position: { readTo: now, settled, gap: left } };
  const older = await readStretch(aws, region, lookup, left.from, left.to, pages - fresh.pages);
  return { records: [...fresh.records, ...older.records], position: { readTo: now, settled, gap: older.reached > left.from ? { from: left.from, to: older.reached } : null } };
}

const MATCH_WINDOW_MS = 45 * 60_000;
const VERBS: Record<ResourceChange["what"], RegExp> = {
  started: /^(Run|Start|Create|Restore|Allocate|Launch|Scale|Update|Copy|Import|Purchase|Execute)/,
  stopped: /^(Stop|Terminate|Delete|Release|Scale|Update|Execute)/,
  changed: /^(Modify|Update|Resize|Increase|Decrease|Scale|Set|Put|Start|Run|Stop|Create|Delete|Execute)/,
};

/** The event behind a change of a resource: the nearest one in time that names it and could have caused it. */
export function eventBehind(change: ResourceChange, events: TrailEvent[]): TrailEvent | undefined {
  const names = [change.resource.id, change.resource.name, change.resource.id.split("/").at(-1)!];
  return events.filter((event) => event.region === change.resource.region && Math.abs(event.at - change.at) <= MATCH_WINDOW_MS && VERBS[change.what].test(event.name)
    && event.resources.some((resource) => names.includes(resource) || resource.endsWith(`/${names[0]}`) || resource.endsWith(`:${names[0]}`)))
    .sort((left, right) => Math.abs(left.at - change.at) - Math.abs(right.at - change.at))[0];
}
