// Events at once. CloudTrail's event history has an event after a minute or two, sometimes later. Amazon EventBridge has the
// same event after a few seconds, in every region whose events a trail records. So each region gets a rule that picks what the
// watch judges and puts it into a queue, and Joint Bob waits at the queues (../server/aws-cost-watch.ts). An account without a
// trail that records everything everywhere gets one, with the bucket it has to have, whose files are deleted after a day.
// This is the only part of the feature that makes anything in the account. All of it has one name, by which it is found again.
import { randomBytes } from "node:crypto";
import { mapWithConcurrency } from "../concurrency.js";
import { AwsError, type AwsClient } from "./aws-client.js";
import { findingOf, type Finding } from "./guardduty.js";
import type { RegionFailure } from "./inventory.js";
import type { Instant } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import { arrivedRecord, type ArrivedEvent, type TrailRecord } from "./trail.js";
import { encodeXml, parseXml, xmlAt, xmlText } from "./xml.js";

export const INSTANT_PREFIX = "joint-bob-events-";
export const newInstantName = (): string => `${INSTANT_PREFIX}${randomBytes(4).toString("hex")}`;

/** What the rights of the rest of the feature do not have. Only what carries the name of these events can be made, used and removed. */
export const INSTANT_POLICY = {
  Version: "2012-10-17",
  Statement: [
    { Sid: "JointBobInstantEvents", Effect: "Allow",
      Action: ["cloudtrail:AddTags", "cloudtrail:CreateTrail", "cloudtrail:DeleteTrail", "cloudtrail:StartLogging", "events:DeleteRule", "events:PutRule", "events:PutTargets", "events:RemoveTargets",
        "s3:CreateBucket", "s3:DeleteBucket", "s3:DeleteObject", "s3:ListBucket", "s3:PutBucketPolicy", "s3:PutLifecycleConfiguration", "sqs:CreateQueue", "sqs:DeleteMessage", "sqs:DeleteQueue", "sqs:ReceiveMessage", "sqs:TagQueue"],
      Resource: [`arn:aws:cloudtrail:*:*:trail/${INSTANT_PREFIX}*`, `arn:aws:events:*:*:rule/${INSTANT_PREFIX}*`, `arn:aws:s3:::${INSTANT_PREFIX}*`, `arn:aws:sqs:*:*:${INSTANT_PREFIX}*`] },
    { Sid: "JointBobFindsTrails", Effect: "Allow", Action: ["cloudtrail:DescribeTrails", "cloudtrail:GetEventSelectors", "cloudtrail:GetTrailStatus"], Resource: "*" },
  ],
};

/** Where trails for every region are made, and where the events about users and rights are. */
const HOME = "us-east-1";
/** Regions set up or cleared at the same time. */
const AT_ONCE = 10;
const TAGS = { "created-by": "joint-bob" };

type Named = Pick<Instant, "name" | "accountId">;
const queueOf = (region: string, { name, accountId }: Named): string => `https://sqs.${region}.amazonaws.com/${accountId}/${name}`;
const sqs = <T>(aws: AwsClient, region: string, action: string, body: object): Promise<T> => aws.json("sqs", region, `AmazonSQS.${action}`, body);
const events = <T>(aws: AwsClient, region: string, action: string, body: object): Promise<T> => aws.json("events", region, `AWSEvents.${action}`, body);
const cloudTrail = <T>(aws: AwsClient, region: string, action: string, body: object): Promise<T> => aws.json("cloudtrail", region, `com.amazonaws.cloudtrail.v20131101.CloudTrail_20131101.${action}`, body);

// ---- set up ----

/** Changes, reads of secrets and sign-ins, without what AWS does by itself and what agents do by the thousand; and what GuardDuty finds. */
const PATTERN = JSON.stringify({ $or: [
  { "detail-type": ["AWS API Call via CloudTrail", "AWS Console Sign In via CloudTrail"], detail: { userIdentity: { type: [{ "anything-but": "AWSService" }] },
    $or: [{ readOnly: [false], eventName: [{ "anything-but": ["CreateLogStream", "UpdateInstanceInformation"] }] }, { eventName: ["ConsoleLogin", "GetSecretValue", "GetParameter", "GetParameters", "GetParametersByPath"] }] } },
  { source: ["aws.guardduty"], "detail-type": ["GuardDuty Finding"] },
] });

/** What waits longer than an hour is found in the event history instead. */
const KEPT_SECONDS = "3600";
/** How long an event that was taken from the queue has to be judged, before it is there again. */
const JUDGED_SECONDS = "120";

async function setUpRegion(aws: AwsClient, region: string, { name, accountId }: Named): Promise<void> {
  const queue = `arn:aws:sqs:${region}:${accountId}:${name}`, rule = `arn:aws:events:${region}:${accountId}:rule/${name}`;
  const policy = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "events.amazonaws.com" }, Action: "sqs:SendMessage", Resource: queue, Condition: { ArnEquals: { "aws:SourceArn": rule } } }] };
  await sqs(aws, region, "CreateQueue", { QueueName: name, Attributes: { MessageRetentionPeriod: KEPT_SECONDS, VisibilityTimeout: JUDGED_SECONDS, Policy: JSON.stringify(policy) }, tags: TAGS });
  // Reading a secret changes nothing, and EventBridge leaves such events out unless it is asked for them.
  await events(aws, region, "PutRule", { Name: name, EventPattern: PATTERN, State: "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS", Description: "Brings Joint Bob the events it watches this account by" });
  const { FailedEntries } = await events<{ FailedEntries: Array<{ ErrorMessage: string }> }>(aws, region, "PutTargets", { Rule: name, Targets: [{ Id: "joint-bob", Arn: queue }] });
  if (FailedEntries.length) throw new Error(FailedEntries[0].ErrorMessage);
}

/** Makes the rule and the queue of each region, or puts them in order again. */
export async function setUpRegions(aws: AwsClient, instant: Named, regions: string[]): Promise<Pick<Instant, "regions" | "failures">> {
  const failures: RegionFailure[] = [];
  await mapWithConcurrency(regions, AT_ONCE, async (region) => {
    try { await setUpRegion(aws, region, instant); } catch (error) { failures.push({ region, error: (error as Error).message }); }
  });
  return { regions: regions.filter((region) => !failures.some((failure) => failure.region === region)), failures };
}

interface Trail { Name: string; TrailARN: string; HomeRegion: string; IsMultiRegionTrail: boolean; IsOrganizationTrail?: boolean }
interface Selectors { EventSelectors?: Array<{ ReadWriteType: string; IncludeManagementEvents: boolean }>; AdvancedEventSelectors?: Array<{ FieldSelectors: Array<{ Field: string; Equals?: string[] }> }> }

const recordsEverything = ({ EventSelectors = [], AdvancedEventSelectors = [] }: Selectors): boolean => EventSelectors.some((item) => item.IncludeManagementEvents && item.ReadWriteType === "All")
  || AdvancedEventSelectors.some(({ FieldSelectors }) => FieldSelectors.some(({ Field, Equals }) => Field === "eventCategory" && Equals?.includes("Management")) && !FieldSelectors.some(({ Field }) => Field === "readOnly"));

async function isEnough(aws: AwsClient, { TrailARN, HomeRegion, IsMultiRegionTrail, IsOrganizationTrail }: Trail): Promise<boolean> {
  if (!IsMultiRegionTrail) return false;
  try {
    const [{ IsLogging }, selectors] = await Promise.all([cloudTrail<{ IsLogging: boolean }>(aws, HomeRegion, "GetTrailStatus", { Name: TrailARN }), cloudTrail<Selectors>(aws, HomeRegion, "GetEventSelectors", { TrailName: TrailARN })]);
    return IsLogging && recordsEverything(selectors);
  } catch (error) {
    // A company's trail belongs to another of its accounts, which need not let this one look into it.
    if (IsOrganizationTrail && error instanceof AwsError) return true;
    throw error;
  }
}

/** Whether the account needs a trail of Joint Bob's: it has none that records what everyone does in every region. */
export async function needsTrail(aws: AwsClient): Promise<boolean> {
  const { trailList } = await cloudTrail<{ trailList: Trail[] }>(aws, HOME, "DescribeTrails", {});
  return !(await Promise.all(trailList.map((trail) => isEnough(aws, trail)))).includes(true);
}

const bucketOf = ({ name, accountId }: Named): string => `${name}-${accountId}`;
const EXPIRY = "<LifecycleConfiguration><Rule><ID>joint-bob</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><Expiration><Days>1</Days></Expiration></Rule></LifecycleConfiguration>";

/** Makes the trail and its bucket, or switches the trail on again when it is there. */
export async function setUpTrail(aws: AwsClient, instant: Named): Promise<void> {
  const { name, accountId } = instant, bucket = bucketOf(instant), only = { "aws:SourceArn": `arn:aws:cloudtrail:${HOME}:${accountId}:trail/${name}` }, Principal = { Service: "cloudtrail.amazonaws.com" };
  const { trailList } = await cloudTrail<{ trailList: Trail[] }>(aws, HOME, "DescribeTrails", { trailNameList: [name] });
  if (!trailList.length) {
    await aws.s3(HOME, "PUT", `/${bucket}`);
    await aws.s3(HOME, "PUT", `/${bucket}?policy`, JSON.stringify({ Version: "2012-10-17", Statement: [
      { Effect: "Allow", Principal, Action: "s3:GetBucketAcl", Resource: `arn:aws:s3:::${bucket}`, Condition: { StringEquals: only } },
      { Effect: "Allow", Principal, Action: "s3:PutObject", Resource: `arn:aws:s3:::${bucket}/AWSLogs/${accountId}/*`, Condition: { StringEquals: { ...only, "s3:x-amz-acl": "bucket-owner-full-control" } } }] }));
    await aws.s3(HOME, "PUT", `/${bucket}?lifecycle`, EXPIRY);
    await cloudTrail(aws, HOME, "CreateTrail", { Name: name, S3BucketName: bucket, IsMultiRegionTrail: true, IncludeGlobalServiceEvents: true, TagsList: Object.entries(TAGS).map(([Key, Value]) => ({ Key, Value })) });
  }
  await cloudTrail(aws, HOME, "StartLogging", { Name: name });
}

// ---- remove ----

const GONE = /NotFound|NonExistent|DoesNotExist|NoSuch/;
/** Removes something. What is gone already is fine. */
async function remove(work: Promise<unknown>): Promise<void> {
  try { await work; } catch (error) { if (!(error instanceof AwsError) || !GONE.test(error.code)) throw error; }
}

async function clearRegion(aws: AwsClient, region: string, instant: Named): Promise<void> {
  await remove(events(aws, region, "RemoveTargets", { Rule: instant.name, Ids: ["joint-bob"] }));
  await remove(events(aws, region, "DeleteRule", { Name: instant.name }));
  await remove(sqs(aws, region, "DeleteQueue", { QueueUrl: queueOf(region, instant) }));
}

/** Deletes the files of the trail and then their bucket. */
async function deleteBucket(aws: AwsClient, bucket: string): Promise<void> {
  for (;;) {
    const files = parseXml(await aws.s3(HOME, "GET", `/${bucket}?list-type=2`)).children.filter(({ name }) => name === "Contents").map((file) => `<Object><Key>${encodeXml(xmlText(file, "Key"))}</Key></Object>`);
    if (!files.length) break;
    // Files that S3 keeps are named in an answer that is otherwise fine.
    const kept = xmlAt(parseXml(await aws.s3(HOME, "POST", `/${bucket}?delete`, `<Delete><Quiet>true</Quiet>${files.join("")}</Delete>`)), "Error");
    if (kept) throw new Error(xmlText(kept, "Message"));
  }
  await aws.s3(HOME, "DELETE", `/${bucket}`);
}

/** Takes everything out of the account again. Answers what is left there, and why. */
export async function removeInstant(aws: AwsClient, instant: Instant): Promise<string[]> {
  const left: string[] = [], attempt = async (what: string, work: () => Promise<void>): Promise<void> => { try { await work(); } catch (error) { left.push(`${what}: ${(error as Error).message}`); } };
  await Promise.all([
    mapWithConcurrency([...instant.regions, ...instant.failures.map(({ region }) => region)], AT_ONCE, (region) => attempt(`the rule and the queue in ${region}`, () => clearRegion(aws, region, instant))),
    ...(instant.ownTrail ? [attempt("the trail and its bucket", async () => {
      await remove(cloudTrail(aws, HOME, "DeleteTrail", { Name: instant.name }));
      await remove(deleteBucket(aws, bucketOf(instant)));
    })] : []),
  ]);
  return left;
}

// ---- what comes ----

export interface Arrived { /** What people and programs did. */ records: TrailRecord[]; findings: Suspicion[]; /** By which it is taken off the queue. */ handles: string[] }
interface Message { "detail-type": string; detail: unknown }

/** Waits up to twenty seconds for what comes next in a region. */
export async function receive(aws: AwsClient, region: string, instant: Named): Promise<Arrived> {
  const { Messages = [] } = await sqs<{ Messages?: Array<{ Body: string; ReceiptHandle: string }> }>(aws, region, "ReceiveMessage", { QueueUrl: queueOf(region, instant), MaxNumberOfMessages: 10, WaitTimeSeconds: 20 });
  const bodies = Messages.map(({ Body }) => JSON.parse(Body) as Message), isFinding = (body: Message): boolean => body["detail-type"] === "GuardDuty Finding";
  return { records: bodies.filter((body) => !isFinding(body)).map(({ detail }) => arrivedRecord(detail as ArrivedEvent, region)), findings: bodies.filter(isFinding).map(({ detail }) => findingOf(detail as Finding)), handles: Messages.map(({ ReceiptHandle }) => ReceiptHandle) };
}

export const takeOff = (aws: AwsClient, region: string, instant: Named, handles: string[]): Promise<unknown> =>
  sqs(aws, region, "DeleteMessageBatch", { QueueUrl: queueOf(region, instant), Entries: handles.map((ReceiptHandle, index) => ({ Id: String(index), ReceiptHandle })) });

/** A change in a region that means nothing, to see that it comes. */
export const makeRipple = (aws: AwsClient, region: string, instant: Named): Promise<unknown> => sqs(aws, region, "TagQueue", { QueueUrl: queueOf(region, instant), Tags: { tried: new Date().toISOString() } });
/** When such a change was made, or null for any other event. */
export function rippleSentAt({ event, request }: TrailRecord, { name }: Named): number | null {
  const asked = JSON.stringify(request);
  return event.name === "TagQueue" && asked.includes(name) ? Date.parse(/"tried":"([^"]+)"/.exec(asked)![1]) : null;
}

const MADE = /^(sqs:(CreateQueue|TagQueue)|events:(PutRule|PutTargets)|cloudtrail:(CreateTrail|StartLogging|AddTags)|s3:(CreateBucket|PutBucketPolicy|PutBucketLifecycle|PutBucketLifecycleConfiguration))$/;
const UNMADE = /^(sqs:DeleteQueue|events:(RemoveTargets|DeleteRule)|cloudtrail:DeleteTrail|s3:DeleteBucket)$/;

/** Whether an event is the setting up or the removal of these events, here or by another machine. What is `inUse` here Joint Bob does not remove, so whoever does is told about. */
export function isOwnWork({ event: { source, name }, request }: TrailRecord, inUse: string | undefined): boolean {
  const deed = `${source}:${name}`, asked = JSON.stringify(request);
  return asked.includes(INSTANT_PREFIX) && (MADE.test(deed) || UNMADE.test(deed) && !(inUse && asked.includes(inUse)));
}
