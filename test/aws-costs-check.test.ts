// Whole checks of an AWS account (a local stand-in, test/fake-aws.ts), with the role of the instance as credentials.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test, { after, beforeEach } from "node:test";
import { analysisFacts } from "../src/aws-costs/analysis.js";
import { keepEvents, readAwsCosts, type Reading } from "../src/aws-costs/check.js";
import { defaultAccount, defaultSettings, type AlertRule, type AwsCostSettings, type Followed } from "../src/aws-costs/config.js";
import { UNBILLED } from "../src/aws-costs/costs.js";
import { forgetInstanceRole } from "../src/aws-costs/credentials.js";
import { addDays, HOUR_MS } from "../src/aws-costs/days.js";
import { CLOUDWATCH_METRIC_USD } from "../src/aws-costs/metrics.js";
import { breakdownOf, factsFor, snapshot, type Snapshot } from "../src/aws-costs/snapshot.js";
import { ensureAwsCostSchema, forgetHistory, getBoard, getMonitor, putEntry, readBilled, readEntries, readSamples, saveBoard, type Monitor } from "../src/aws-costs/store.js";
import { openNodeDatabase } from "../src/node-database.js";
import { addHistory, sampleAccount } from "./aws-costs-sample.js";
import { emptyAccount, startFakeAws, type BillLine, type FakeAccount, type FakeEvent } from "./fake-aws.js";

const NOBODY = { ownerAccountId: null, nodeIds: [] };
const PROJECT = "shop", ACCOUNT = "6d1f0a3e-5b7c-4d2a-9e8f-0c1b2a3d4e5f", MINUTE = 60_000, NOW = Date.parse("2026-12-23T12:00:00Z");
const EC2 = "Amazon Elastic Compute Cloud - Compute", BEDROCK = "Claude Sonnet (Amazon Bedrock Edition)", S3 = "Amazon Simple Storage Service";
const near = (actual: number, expected: number, what: string): void => assert.ok(Math.abs(actual - expected) < 1e-3, `${what}: ${actual} is not ${expected}`);

const fake = await startFakeAws(emptyAccount());
process.env.AWS_ENDPOINT_URL = fake.url;
process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT = fake.url;
const folder = mkdtempSync(path.join(os.tmpdir(), "joint-bob-aws-costs-"));
const databases: DatabaseSync[] = [];
after(async () => { databases.forEach((opened) => opened.close()); rmSync(folder, { recursive: true }); await fake.close(); });

let db: DatabaseSync;

/** Two instances, Bedrock tokens and storage: $4.80 + $12.00 + $2.40 a day. The 22nd is billed in part, the 23rd not at all. */
function shop(): FakeAccount {
  const lines = (part: number, day: string): BillLine[] => [
    { service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: "eu-central-1", usd: 4.8 * part, quantity: 48 * part },
    { service: BEDROCK, usage: "USE1-MP:USE1_InputTokenCount-Units", region: "us-east-1", usd: 12 * part, quantity: 24 * part, unit: "Units" },
    { service: S3, usage: "EUC1-TimedStorage-ByteHrs", region: "eu-central-1", usd: 2.4 * part, quantity: 100 * part, unit: "GB-Mo" },
    ...(day === "2026-12-10" ? [{ service: "Tax", usage: "NoUsageType", region: "NoRegion", usd: -5, quantity: 0, credit: true }] : []),
  ];
  return { ...emptyAccount(), role: { name: "app-role", accessKeyId: "ASIAROLE", token: "role-token" }, keys: { ASIAROLE: { token: "role-token" } }, regions: ["us-east-1", "eu-central-1", "us-west-2"],
    instances: ["i-0aaa", "i-0bbb"].map((id, index) => ({ region: "eu-central-1", id, type: "m6i.large", name: `web-${index + 1}` })),
    bill: (day) => day < "2026-12-22" ? lines(1, day) : day === "2026-12-22" ? lines(0.25, day) : [],
    metrics: (metric, region) => metric === "AWS/Bedrock|InputTokenCount" && region === "us-east-1" ? 1_000_000 : 0,
    prices: { "EUC1-BoxUsage:p5.48xlarge": 60 } };
}

/** A board with this one account. Without the watch (aws-costs-watch.test.ts) a check reads itself what was done. */
function setUp(account: Partial<Followed> = {}, board: Partial<AwsCostSettings> = {}): void {
  const followed: Followed = { ...defaultAccount("UTC"), id: ACCOUNT, name: "Shop", credentials: { kind: "instance-role" }, bill: { enabled: true, hours: 8 }, security: { enabled: false, instant: false, expected: [] }, ...account };
  saveBoard(db, PROJECT, NOBODY, { ...defaultSettings("UTC"), accounts: [followed], ...board }, NOW);
}
const monitor = (): Monitor => getMonitor(db, ACCOUNT)!;
const known = (at = NOW): Snapshot => snapshot(db, [monitor()], getBoard(db, PROJECT)!.settings.monthlyBudgetUsd, at);
const facts = (): object => analysisFacts(factsFor(db, getBoard(db, PROJECT)!, [monitor()], "Shop", NOW));
const check = (at: number, billing = false): Promise<Reading> => readAwsCosts(db, monitor(), billing, at);
const asked = (action: string, service?: string) => fake.requests.filter((request) => request.action === action && (!service || request.service === service));

beforeEach(() => {
  db = openNodeDatabase(path.join(mkdtempSync(path.join(folder, "node-")), "node.db"));
  databases.push(db);
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE projects (id TEXT PRIMARY KEY)");
  db.prepare("INSERT INTO projects VALUES (?)").run(PROJECT);
  ensureAwsCostSchema(db);
  forgetInstanceRole();
  fake.account = shop();
  fake.requests.length = 0;
  fake.refused.clear();
  fake.closed.clear();
});

test("a first check reads the bill, what runs and what is used, with the role of the instance", async () => {
  setUp();
  const { live, changes, found } = await check(NOW), { state } = monitor();
  assert.deepEqual(state.account, { id: "111122223333", arn: "arn:aws:iam::111122223333:user/costs" });
  assert.deepEqual(Object.entries(state.sources).filter(([, status]) => status!.error).map(([source, status]) => [source, status!.error]), [["forecast", "Insufficient amount of historical data to generate forecast."]]);
  // Instances at what the bill paid for them, tokens at the pace of the last hour, storage at its usual day.
  assert.deepEqual(live.services.map((rate) => [rate.service, rate.running > 0, rate.metered > 0, rate.steady > 0]), [[BEDROCK, false, true, false], [EC2, true, false, false], [S3, false, false, true]]);
  near(live.hourly, 0.2 + 0.5 + 0.1, "the live rate");
  assert.deepEqual(changes, []);
  assert.deepEqual(found, []);
  assert.equal(asked("GetCostAndUsage").length, 3, "account, usage and region");
  assert.deepEqual(state.paid, { month: "2026-12", costExplorer: 5, metrics: state.paid.metrics });
  assert.ok(asked("DescribeInstances").some((request) => request.region === "us-west-2"), "the first check looks at every region that is switched on");

  const { days, forecast } = known();
  near(days.find((day) => day.day === "2026-12-21")!.usd, 19.2, "a billed day");
  assert.equal(days.at(-1)!.state, "estimated");
  near(days.at(-1)!.usd, 0.8 * 12, "today, measured up to noon");
  assert.equal(forecast.source, "rate");
  const services = breakdownOf(db, known(), "usage", "2026-12-17", "2026-12-23"), regions = breakdownOf(db, known(), "region", "2026-12-17", "2026-12-23");
  near(services.total, regions.total, "both views of the same days");
  assert.ok(regions.rows.some((row) => row.name === UNBILLED));
  near(services.previousTotal!, 7 * 19.2, "the week before");
});

test("a machine that started just before the first check, or was gone when this one was off, counts for the hours it ran", async () => {
  const day = (name: string, at: number): number => known(at).days.find((item) => item.day === name)!.usd, big = { region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "training", launched: new Date(NOW - HOUR_MS).toISOString() };
  setUp();
  fake.account.instances.push(big);
  await check(NOW);
  near(day("2026-12-22", NOW), 19.2, "yesterday, when it did not run");
  near(day("2026-12-23", NOW), 0.8 * 12 + 60, "today, with an hour of it");
  // This machine is off from then on. The last reading stands for one hour more.
  fake.account.instances.pop();
  const back = NOW + 20 * HOUR_MS;
  await check(back);
  near(day("2026-12-23", back), 0.8 * 24 + 2 * 60, "the day this machine went off");
  near(day("2026-12-24", back), 0.8 * 8, "the day it came back");
  assert.deepEqual(readSamples(db, ACCOUNT, 0).map((sample) => sample.at), [NOW, back], "the chart has what was measured");
});

test("a cheap service is measured at what it costs on the bill, and not at a typical price", async () => {
  const service = "Amazon Bedrock", own = shop();
  // Ten million tokens a day for an embedding model, at two cents a million: too little to read its use with every check.
  fake.account.bill = (day) => [...own.bill(day).filter((line) => line.service !== BEDROCK), ...(day < "2026-12-22" ? [{ service, usage: "USE1-TitanEmbedV2-Text-input-tokens", region: "us-east-1", usd: 0.2, quantity: 10_000 }] : [])];
  let tokensAnHour = 10_000_000 / 24;
  fake.account.metrics = (metric, region) => metric === "AWS/Bedrock|InputTokenCount" && region === "us-east-1" ? tokensAnHour : 0;
  setUp();
  const rate = async (at: number) => (await check(at)).live.services.find((item) => item.service === service)!;
  const quiet = await rate(NOW);
  near(quiet.steady, 0.2 / 24, "its usual day");
  assert.equal(quiet.metered, 0);
  // A hundred times as much use is seen within the hour, at the same two cents a million.
  tokensAnHour *= 100;
  near((await rate(NOW + HOUR_MS)).metered, 20 / 24, "the jump");
  tokensAnHour /= 100;
  near((await rate(NOW + 2 * HOUR_MS)).steady, 0.2 / 24, "back at its usual day");
});

test("use that is free, or paid for by the hour, is not measured at a public price", async () => {
  const own = shop(), region = "eu-central-1";
  // Lambda within its free tier, and a table with capacity it pays for whether it is used or not.
  fake.account.bill = (day) => [...own.bill(day), ...(day < "2026-12-22" ? [{ service: "AWS Lambda", usage: "EUC1-Lambda-GB-Second", region, usd: 0, quantity: 10_000 }, { service: "Amazon DynamoDB", usage: "EUC1-WriteCapacityUnit-Hrs", region, usd: 4.8, quantity: 7_000 }] : [])];
  fake.account.metrics = (metric, where) => where !== region ? own.metrics(metric, where, 0) : ({ "AWS/Lambda|Duration": 36_000_000, "AWS/DynamoDB|ConsumedWriteCapacityUnits": 1_000_000 } as Record<string, number>)[metric] ?? 0;
  setUp();
  const { live } = await check(NOW), dynamo = live.services.find((rate) => rate.service === "Amazon DynamoDB")!;
  near(dynamo.hourly, 0.2, "the capacity, at its usual day");
  assert.equal(live.services.some((rate) => rate.service === "AWS Lambda"), false);
  near(live.hourly, 0.8 + 0.2, "the live rate");
});

test("what is listed and what the bill says never leave a cost out or count it twice", async () => {
  const region = "eu-central-1", EKS = "Amazon Elastic Container Service for Kubernetes", ECS = "Amazon Elastic Container Service", RDS = "Amazon Relational Database Service", SEARCH = "Amazon OpenSearch Service";
  const line = (service: string, usage: string, usd: number, quantity: number): BillLine => ({ service, usage: `EUC1-${usage}`, region, usd, quantity });
  const lines = [
    line(EC2, "BoxUsage:m6i.large", 4.8, 48),
    // Others bill by the same usage types, and what they bill is not in the lists.
    line("Amazon GameLift", "BoxUsage:m6i.large", 5, 24), line("Amazon Elastic MapReduce", "BoxUsage:m6i.large", 0.6, 24), line(EKS, "Fargate-vCPU-Hours:perCPU", 4.8, 96), line(EKS, "Fargate-GB-Hours", 0.96, 192),
    line("Amazon Virtual Private Cloud", "PublicIPv4:ContiguousBlock", 1.2, 24),
    line(RDS, "InstanceUsageIOOptimized:db.r6g.large", 9.768, 24), line(RDS, "Multi-AZClusterUsage:db.m5d.large", 16.776, 24),
    line(SEARCH, "ESInstance:m6g.large", 7.2, 48), line(SEARCH, "ESInstance:ultrawarm1.medium", 13.44, 48),
    line(ECS, "Fargate-vCPU-Hours:perCPU", 1.2, 24), line(ECS, "Fargate-GB-Hours", 0.24, 48), line(ECS, "SpotUsage-Fargate-vCPU-Hours:perCPU", 0.72, 48), line(ECS, "SpotUsage-Fargate-GB-Hours", 0.144, 96),
  ];
  Object.assign(fake.account, { bill: (day: string) => day < "2026-12-22" ? lines : [], metrics: () => 0,
    databases: [{ region, name: "orders-1", type: "db.r6g.large", engine: "aurora-postgresql", storage: 1, cluster: "orders", storageType: "aurora-iopt1" }, ...[1, 2, 3].map((number) => ({ region, name: `shop-${number}`, type: "db.m5d.large", engine: "postgres", storage: 100, cluster: "shop", storageType: "io1" }))],
    searchDomains: [{ region, name: "logs", type: "m6g.large.search", count: 2, warm: { type: "ultrawarm1.medium.search", count: 2 } }],
    fargate: [{ region, cluster: "main", service: "worker", tasks: 3, spot: 2, cpu: 1, memory: 2 }] });
  setUp();
  const { live } = await check(NOW), billed: Record<string, number> = {};
  for (const { service, usd } of lines) billed[service] = (billed[service] ?? 0) + usd;
  assert.deepEqual(live.services.map((rate) => [rate.service, Number((rate.hourly * 24).toFixed(3))]).sort(), Object.entries(billed).map(([service, usd]) => [service, Number(usd.toFixed(3))]).sort());
  assert.match(live.resources.find((resource) => resource.name === "worker")!.detail, /^3 tasks in main, 3 vCPU, 6 GB, 2 on spot$/);
});

test("an endpoint that is being scaled changes size, and does not stop", async () => {
  fake.account.endpoints = [{ region: "eu-central-1", name: "ranker", type: "ml.g5.xlarge", count: 1 }];
  fake.account.prices["EUC1-Host:ml.g5.xlarge"] = 1.5;
  setUp();
  await check(NOW);
  Object.assign(fake.account.endpoints[0], { status: "Updating", count: 3 });
  assert.deepEqual((await check(NOW + MINUTE)).changes.map((change) => [change.what, change.before, change.after]), [["changed", 1.5, 4.5]]);
});

test("a machine whose price nobody knows is new all the same", async () => {
  setUp();
  await check(NOW);
  fake.account.instances.push({ region: "eu-central-1", id: "i-0new", type: "x99.48xlarge", name: "unheard-of" });
  assert.deepEqual((await check(NOW + MINUTE)).changes.map((change) => [change.what, change.resource.name, change.after]), [["started", "unheard-of", null]]);
});

test("unusual spending is over once its limits are raised", async () => {
  const own = shop();
  fake.account.bill = (day) => [...own.bill(day), ...(day === "2026-12-20" || day === "2026-12-21" ? [{ service: "AWS Glue", usage: "EUC1-ETL-DPU-Hour", region: "eu-central-1", usd: 30, quantity: 60 }] : [])];
  setUp();
  const { anomalies } = await check(NOW);
  assert.deepEqual(anomalies.map((item) => [item.service, item.to]), [["AWS Glue", null]]);
  setUp({}, { anomalies: { minUsdPerDay: 100, minPercent: 40 } });
  assert.deepEqual((await check(NOW + HOUR_MS, true)).anomalies.map((item) => [item.id, item.to]), [[anomalies[0].id, NOW + HOUR_MS]]);
});

test("an account with hundreds of tables is measured less often, so that CloudWatch stays cheap", async () => {
  const own = shop(), service = "Amazon DynamoDB";
  fake.account.bill = (day) => [...own.bill(day), ...(day < "2026-12-22" ? [{ service, usage: "EUC1-WriteRequestUnits", region: "eu-central-1", usd: 12, quantity: 24_000_000 }] : [])];
  fake.account.metrics = (metric, region) => metric === "AWS/DynamoDB|ConsumedWriteCapacityUnits" && region === "eu-central-1" ? 1_000_000 : own.metrics(metric, region, 0);
  fake.account.series = 300;
  setUp();
  await check(NOW);
  const first = monitor().state.paid.metrics, hours = 6;
  let last: Reading | undefined;
  for (let at = NOW + 5 * MINUTE; at <= NOW + hours * HOUR_MS; at += 5 * MINUTE) last = await check(at);
  const month = (monitor().state.paid.metrics - first) / hours * 24 * 30 * CLOUDWATCH_METRIC_USD;
  assert.ok(month > 1 && month < 11, `$${month.toFixed(2)} a month`);
  near(last!.live.services.find((item) => item.service === service)!.metered, 0.5, "what the tables cost an hour");
});

test("credits are left out unless the person wants them in", async () => {
  setUp();
  await check(NOW);
  assert.deepEqual(readBilled(db, ACCOUNT, "usage", "2026-12-10", "2026-12-11").filter((row) => row.name === "Tax"), []);
  // Saving that setting starts over, since it changes every day of the bill (src/server/aws-costs.ts).
  setUp({}, { includeCredits: true });
  forgetHistory(db, ACCOUNT);
  await check(NOW + MINUTE);
  assert.equal(readBilled(db, ACCOUNT, "usage", "2026-12-10", "2026-12-11").find((row) => row.name === "Tax")!.unblended, -5);
});

test("an instance that starts is in the next check, with its price and who started it, and becomes an anomaly", async () => {
  setUp();
  await check(NOW);
  fake.requests.length = 0;
  fake.account.instances.push({ region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "training", launched: "2026-12-23T12:00:20Z" });
  fake.account.events.push({ id: "event-1", at: NOW + 20_000, name: "RunInstances", source: "ec2", region: "eu-central-1", user: "dana", role: "engineer", response: { instancesSet: { items: [{ instanceId: "i-0big" }] } } },
    { id: "event-2", at: NOW + 21_000, name: "RunInstances", source: "ec2", region: "eu-central-1", user: "mallory", error: "Client.UnauthorizedOperation" }, { id: "event-3", at: NOW + 22_000, name: "CreateTags", source: "ec2", region: "eu-central-1", user: "dana" });
  const second = await check(NOW + MINUTE);
  assert.deepEqual(second.changes.map((change) => [change.what, change.resource.name, change.after, change.actor]), [["started", "training", 60, "engineer / dana"]]);
  assert.deepEqual(second.events.map((event) => event.id), ["event-1"], "refused requests and noise are left out");
  near(second.live.hourly, 60.8, "the live rate a minute later");
  assert.equal(asked("GetCostAndUsage").length, 0, "the bill costs money to read, so it is not read every minute");
  assert.equal(asked("GetMetricData").length, 0, "usage is counted in steps of five minutes");
  assert.deepEqual(second.found, []);

  // At $60 an hour it takes five minutes until it has cost $5 more than usual.
  assert.deepEqual((await check(NOW + 5 * MINUTE)).found, []);
  const third = await check(NOW + 7 * MINUTE);
  assert.deepEqual(third.found.map((item) => [item.source, item.service, item.to]), [["live", EC2, null]]);
  assert.match(third.found[0].causes[0], /training \(p5\.48xlarge.*\) started: \+\$60\.00 an hour, by engineer \/ dana/);
  assert.deepEqual(third.changes, [], "it is not new any more");

  fake.account.instances.pop();
  const fourth = await check(NOW + 8 * MINUTE);
  assert.deepEqual(fourth.changes.map((change) => [change.what, change.before]), [["stopped", 60]]);
  const over = fourth.anomalies.find((item) => item.source === "live")!;
  assert.deepEqual([over.from, over.to], [NOW + MINUTE, NOW + 8 * MINUTE]);
  near(over.impact, 7, "what it really cost, for seven minutes");
});

test("an event that CloudTrail delivers late still names who did it", async () => {
  setUp();
  await check(NOW);
  fake.account.instances.push({ region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "training" });
  const second = await check(NOW + MINUTE);
  assert.equal(second.changes[0].actor, undefined);
  fake.account.events.push({ id: "late", at: NOW + 20_000, name: "RunInstances", source: "ec2", region: "eu-central-1", user: "dana", resources: ["i-0big"] });
  await check(NOW + 6 * MINUTE);
  assert.deepEqual(readEntries<{ actor?: string }>(db, ACCOUNT, "change").map((change) => change.actor), ["dana"]);
});

test("an alert for an event brings it whatever service it is in, also one that costs nothing", async () => {
  const did = (what: string, user: string, more: Partial<FakeEvent> = {}): FakeEvent => ({ id: `${what} by ${user}`, at: NOW - HOUR_MS, source: what.split(":")[0], name: what.split(":")[1], region: "us-east-1", user, ...more });
  const [board] = defaultSettings("UTC").rules, asks = (names: string[], actor = "", enabled = true): AlertRule => ({ ...board, id: randomUUID(), enabled, condition: { kind: "event", names, actor } });
  fake.account.events = [did("ec2:StopInstances", "omer"), did("iam:CreateUser", "dana"), did("iam:CreateUser", "mallory", { error: "AccessDenied" }), did("budgets:ModifyBudget", "dana"), did("budgets:ModifyBudget", "omer"), did("health:EnableHealthServiceAccess", "dana"), did("servicequotas:RequestIncrease", "dana")];
  setUp({}, { rules: [asks(["iam:CreateUser", "servicequotas:"]), asks(["budgets:"], "omer"), asks(["health:"], "", false)] });
  assert.deepEqual((await check(NOW)).events.map(({ id }) => id).sort(), ["budgets:ModifyBudget by omer", "ec2:StopInstances by omer", "iam:CreateUser by dana", "servicequotas:RequestIncrease by dana"]);
});

test("where the watch reads what was done, a check does not ask CloudTrail for it, and still names who did it", async () => {
  setUp({ security: { enabled: true, instant: false, expected: [] } });
  await check(NOW);
  fake.account.instances.push({ region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "training" });
  keepEvents(db, monitor(), [{ id: "watched", at: NOW + 20_000, name: "RunInstances", source: "ec2", region: "eu-central-1", actor: "engineer / dana", from: "", resources: ["i-0big"] }], []);
  const { changes, events } = await check(NOW + MINUTE);
  assert.deepEqual(changes.map((change) => [change.resource.name, change.actor]), [["training", "engineer / dana"]]);
  assert.deepEqual([events.length, asked("LookupEvents").length, monitor().state.sources.activity], [0, 0, undefined]);
  // Nothing ran in that region so far, and every region is only looked at once an hour.
  fake.account.instances.push({ region: "us-west-2", id: "i-0far", type: "p5.48xlarge", name: "miner" });
  assert.deepEqual((await check(NOW + 2 * MINUTE)).changes, []);
  keepEvents(db, monitor(), [{ id: "far", at: NOW + 130_000, name: "RunInstances", source: "ec2", region: "us-west-2", actor: "mallory", from: "", resources: ["i-0far"] }], []);
  assert.deepEqual((await check(NOW + 3 * MINUTE)).changes.map((change) => [change.resource.name, change.actor]), [["miner", "mallory"]]);
});

test("what the credentials may not read is said, and everything else is still read", async () => {
  setUp();
  fake.refused.add("cloudtrail:LookupEvents").add("rds:DescribeDBInstances").add("ce:*").add("ec2:DescribeRegions");
  const { live } = await check(NOW), { state } = monitor();
  assert.match(state.sources.activity!.error!, /not authorized to perform: cloudtrail:LookupEvents/);
  assert.match(state.sources.billing!.error!, /not authorized to perform: ce:GetCostAndUsage/);
  assert.match(state.sources.resources!.error!, /The account's regions could not be listed: .* One list could not be read \(Database\), so something that runs there can be missing\. us-east-1: /);
  assert.equal(state.check!.error, null);
  assert.equal(live.resources.length, 0, "without the bill and the regions only us-east-1 is known");
  const { accounts: [{ notRead }] } = facts() as { accounts: Array<{ notRead: string[] }> };
  assert.deepEqual(notRead.map((item) => item.split(":")[0]).sort(), ["activity", "billing", "resources"], "the AI knows it, too");
  // A refused bill is not asked for again a minute later, but is an hour later.
  fake.requests.length = 0;
  await check(NOW + MINUTE);
  assert.equal(asked("GetCostAndUsage").length, 0);
  fake.refused.clear();
  await check(NOW + HOUR_MS);
  assert.equal(monitor().state.sources.billing!.error, null);
  assert.equal(monitor().state.sources.resources!.error, null);
});

test("without the bill, what cannot be read of the month so far is told about, and the rest of it counts", async () => {
  setUp({ bill: { enabled: false, hours: 8 } });
  Object.assign(fake.account.prices, { "EUC1-BoxUsage:m6i.large": 1 });
  // Something ended there, and nobody may see what it was.
  fake.account.cpusInUse = (region, quota) => region === "us-east-1" && quota === "EC2 Standard/OnDemand" ? 4 : 0;
  fake.refused.add("monitoring:GetMetricData in eu-central-1").add("cloudtrail:LookupEvents in us-east-1");
  await check(NOW);
  const { state } = monitor(), hours = 22 * 24 + 12;
  assert.equal(state.check!.error, null);
  assert.match(state.sources.usage!.error!, /^2 regions could not be read\. eu-central-1: .* monitoring:GetMetricData/);
  near(known().forecast.spent, 2 * hours + 3 * (hours - 1), "both machines, and the tokens in the other region at a typical price");
});

test("an address that is not found is looked up again, and what ran there is not taken to have stopped", async (context) => {
  /** How many more times the address of a service is not found, by what it is asked for. */
  const lost: Record<string, number> = { GetInstances: Infinity, DescribeInstances: 1 }, { fetch } = globalThis;
  context.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    const action = (init.headers as Record<string, string>)["x-amz-target"]?.split(".").at(-1) ?? new URLSearchParams(String(init.body)).get("Action") ?? "";
    if (lost[action]-- > 0) return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }));
    return fetch(url, init);
  });
  setUp({ bill: { enabled: false, hours: 8 } });
  Object.assign(fake.account.prices, { "EUC1-BoxUsage:m6i.large": 1 });
  fake.account.metrics = () => 0;
  const read = async (at: number) => { const { live, changes } = await check(at); return [live.hourly, changes.length, monitor().state.sources.resources!.error]; };
  assert.deepEqual(await read(NOW), [2, 0, null], "Lightsail is not offered anywhere, and the machines were found at the second try");
  lost.DescribeInstances = Infinity;
  assert.deepEqual(await read(NOW + MINUTE), [2, 0, `One list could not be read (EC2 instance), so something that runs there can be missing. eu-central-1: ${new URL(fake.url).host} did not answer (ENOTFOUND)`]);
  lost.DescribeInstances = 0;
  assert.deepEqual(await read(NOW + 2 * MINUTE), [2, 0, null]);
});

test("a bill that cannot be read is asked for less and less often: what was read before it failed costs money each time", async () => {
  setUp({ bill: { enabled: true, hours: 8 } });
  await check(NOW);
  fake.refused.add("ce:GetCostAndUsage");
  const at: number[] = [];
  for (let hour = 8; hour <= 40; hour += 1) {
    fake.requests.length = 0;
    await check(NOW + hour * HOUR_MS);
    if (asked("GetCostAndUsage").length) at.push(hour);
  }
  assert.deepEqual(at, [8, 9, 11, 15, 23, 31, 39]);
});

test("a region that refuses what others allow is told about until it is read, and the others count", async () => {
  setUp();
  fake.refused.add("rds:DescribeDBInstances in us-west-2").add("cloudtrail:LookupEvents in us-west-2").add("monitoring:GetMetricData in us-west-2");
  fake.account.events = [{ id: "ours", at: NOW - HOUR_MS, name: "StopInstances", source: "ec2", region: "eu-central-1", user: "dana" }];
  const errors = () => (["resources", "usage", "activity"] as const).map((source) => monitor().state.sources[source]!.error);
  const { live, events } = await check(NOW);
  near(live.services.find((rate) => rate.service === BEDROCK)!.metered, 0.5, "use in another region");
  assert.deepEqual(events.map((event) => event.id), ["ours"]);
  const told = errors();
  assert.match(told[0]!, /^One list could not be read \(Database\), so something that runs there can be missing\. us-west-2: .* rds:DescribeDBInstances/);
  assert.match(told[1]!, /^One region could not be read\. us-west-2: .* monitoring:GetMetricData/);
  assert.match(told[2]!, /^One region could not be read\. us-west-2: .* cloudtrail:LookupEvents/);
  // Nothing runs in that region, so the next checks do not ask it. It is still not known what is there.
  fake.refused.add("eks:* in us-east-1").add("ec2:DescribeVolumes in us-east-1");
  await check(NOW + 6 * MINUTE);
  assert.deepEqual(errors().slice(1), told.slice(1));
  assert.match(errors()[0]!, /^4 lists could not be read \(EKS cluster, EKS extended support, EBS volume, Database\), so something that runs there can be missing\. us-east-1: /, "always in the same order");
  fake.refused.clear();
  await check(NOW + HOUR_MS);
  assert.deepEqual(errors(), [null, null, null]);
});

test("regions that the company's organization keeps closed are left alone, and what is billed there still counts", async () => {
  const asksIn = (region: string) => fake.requests.filter((request) => request.region === region && !["sts", "ce", "pricing"].includes(request.service) && request.action !== "DescribeRegions").length;
  const errors = () => Object.entries(monitor().state.sources).filter(([source, status]) => source !== "forecast" && status!.error).map(([source, status]) => [source, status!.error]);
  fake.closed.add("us-west-2");
  setUp();
  await check(NOW);
  assert.deepEqual(errors(), [], "nothing is billed there, so there is nothing to say");
  fake.requests.length = 0;
  for (const at of [NOW + MINUTE, NOW + HOUR_MS]) await check(at);
  assert.equal(asksIn("us-west-2"), 0, "refused requests are not repeated every hour: security teams watch them");

  // us-east-1, where Bedrock is billed, is closed too. Who asks for a check has every region tried again.
  fake.closed.add("us-east-1");
  fake.account.events = [{ id: "ours", at: NOW + HOUR_MS + MINUTE, name: "StopInstances", source: "ec2", region: "eu-central-1", user: "dana" }];
  const { live, events } = await check(NOW + 2 * HOUR_MS, true);
  assert.ok(asksIn("us-west-2") > 0);
  assert.deepEqual(live.resources.map((resource) => resource.name), ["web-1", "web-2"]);
  assert.deepEqual(events.map((event) => event.id), ["ours"]);
  near(live.services.find((rate) => rate.service === BEDROCK)!.steady, 0.5, "what is billed in a closed region, at its usual day");
  const told = [["resources", "Your organization keeps us-east-1 closed with a service control policy, so what runs there cannot be listed. What is billed there counts at its usual day."]];
  assert.deepEqual(errors(), told);
  fake.requests.length = 0;
  await check(NOW + 2 * HOUR_MS + MINUTE);
  assert.equal(asksIn("us-east-1"), 0);
  assert.deepEqual(errors(), told, "it is still said");
  fake.closed.clear();
  await check(NOW + 26 * HOUR_MS);
  assert.deepEqual([errors(), asksIn("us-east-1") > 0, asksIn("us-west-2") > 0], [[], true, true], "after a day they are tried again");
});

test("credentials AWS does not accept fail the whole check and keep what was known", async () => {
  setUp();
  await check(NOW);
  fake.account.keys = {};
  await assert.rejects(check(NOW + MINUTE), /security token included in the request is invalid/);
  const { state } = monitor();
  assert.match(state.check!.error!, /security token/);
  assert.deepEqual(state.failing, { since: NOW + MINUTE, told: false });
  assert.ok(readBilled(db, ACCOUNT, "usage", "2026-12-01", "2026-12-23").length > 0);
  await assert.rejects(check(NOW + 2 * MINUTE));
  assert.equal(monitor().state.failing!.since, NOW + MINUTE, "failing since the first time");
  fake.account.keys = shop().keys;
  await check(NOW + 3 * MINUTE);
  assert.equal(monitor().state.failing, undefined);
});

test("a machine without a role says so", async () => {
  setUp();
  fake.account.role = null;
  await assert.rejects(check(NOW), /has no role attached/);
});

test("credentials of another account start a new history", async () => {
  setUp();
  await check(NOW);
  fake.account.id = "999988887777";
  fake.account.bill = () => [];
  await check(NOW + MINUTE);
  assert.deepEqual([monitor().state.account!.id, monitor().state.followedAt], ["999988887777", NOW + MINUTE]);
  assert.deepEqual(readBilled(db, ACCOUNT, "usage", "2026-09-01", "2026-12-24"), []);
});

test("a tag narrows the bill, the resources and the activity to the project", async () => {
  fake.account.bill = (day) => day < "2026-12-22" ? [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: "eu-central-1", usd: 2.4, quantity: 24, tags: { app: "shop" } }, { service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: "eu-central-1", usd: 7.2, quantity: 72, tags: { app: "other" } }] : [];
  fake.account.tagged = ["arn:aws:ec2:eu-central-1:111122223333:instance/i-0aaa"];
  fake.account.events = [{ id: "ours", at: NOW - HOUR_MS, name: "StopInstances", source: "ec2", region: "eu-central-1", user: "dana", resources: ["i-0aaa"] }, { id: "theirs", at: NOW - HOUR_MS, name: "StopInstances", source: "ec2", region: "eu-central-1", user: "dana", resources: ["i-0bbb"] }];
  setUp({ tag: { key: "app", values: ["shop"] } }, { breakdownTags: ["app"] });
  const { live, events } = await check(NOW);
  assert.deepEqual(live.resources.map((resource) => resource.id), ["i-0aaa"]);
  assert.deepEqual(events.map((event) => event.id), ["ours"]);
  assert.deepEqual([...new Set(readBilled(db, ACCOUNT, "usage", "2026-12-20", "2026-12-21").map((row) => row.unblended))], [2.4]);
  assert.deepEqual(readBilled(db, ACCOUNT, "tag:app", "2026-12-20", "2026-12-21").map((row) => [row.name, row.unblended]), [["shop", 2.4]]);
  assert.equal(asked("GetAnomalies").length, 0, "AWS looks for anomalies in whole accounts only");
});

test("in an organization the other accounts count at their usual day, and are named", async () => {
  const own = shop(), other = (type: string, usd: number): BillLine => ({ service: EC2, usage: `EUC1-BoxUsage:${type}`, region: "eu-central-1", usd, quantity: 24, account: "444455556666" });
  fake.account.accountNames = { "111122223333": "Production", "444455556666": "Sandbox" };
  // A machine of the same type as this account's own began there two days before the last complete day.
  fake.account.bill = (day) => day < "2026-12-22" ? [...own.bill(day), other("c7g.large", 48), ...(day >= "2026-12-20" ? [other("m6i.large", 24)] : [])] : [];
  setUp();
  const { live } = await check(NOW);
  near(live.services.find((rate) => rate.service === EC2)!.steady, 3, "the other account's instances, which these credentials cannot list");
  near(live.services.find((rate) => rate.service === EC2)!.running, 0.2, "this account's instances");
  assert.deepEqual(breakdownOf(db, known(), "account", "2026-12-15", "2026-12-21").rows.map((row) => row.name), ["Sandbox (444455556666)", "Shop (111122223333)"], "this one as it is called on the board");
  const { lastSevenDays } = facts() as { lastSevenDays: { accounts: { name: string; details: { name: string }[] }[] } };
  assert.deepEqual(lastSevenDays.accounts.map((row) => [row.name, row.details[0].name]), [["Sandbox (444455556666)", EC2], ["Shop (111122223333)", BEDROCK], ["Measured, not billed yet", EC2]], "the AI can tell whose cost it is");
  // Only the other account is followed: nothing of it can be listed, so all of it comes from the bill.
  setUp({ members: ["444455556666"] });
  assert.deepEqual((await check(NOW + MINUTE, true)).live.resources, []);
});

test("a day that is measured comes out at what its bill will say, service by service", async () => {
  fake.account = sampleAccount(NOW);
  setUp();
  await check(NOW);
  addHistory(db, ACCOUNT, NOW);
  const measured = known().days.find((day) => day.day === "2026-12-22")!.services, bill: Record<string, number> = {};
  // So far the bill has four tenths of that day.
  for (const { service, usd } of fake.account.bill("2026-12-22")) bill[service] = (bill[service] ?? 0) + usd / 0.4;
  assert.deepEqual(Object.keys(measured).sort(), Object.keys(bill).sort());
  for (const [service, usd] of Object.entries(bill)) assert.ok(Math.abs(measured[service] / usd - 1) < 0.05, `${service}: measured ${measured[service]}, billed ${usd}`);
});

test("AWS's own forecast and anomalies are used, and the bill is not read again before its time", async () => {
  fake.account.forecast = () => 20;
  fake.account.anomalies = [{ AnomalyId: "aws-1", AnomalyStartDate: "2026-12-18T00:00:00Z", AnomalyEndDate: "2026-12-19T00:00:00Z", DimensionValue: "AWS Glue", RootCauses: [{ Service: "AWS Glue", Region: "eu-central-1", UsageType: "EUC1-ETL-DPU-Hour" }], Impact: { TotalImpact: 44, TotalActualSpend: 50, TotalExpectedSpend: 6 } }];
  setUp({}, { monthlyBudgetUsd: 500 });
  const { found } = await check(NOW);
  assert.deepEqual(found.map((item) => [item.source, item.service, item.impact, item.causes]), [["aws", "AWS Glue", 44, ["EUC1-ETL-DPU-Hour, eu-central-1"]]]);
  const { forecast } = known();
  assert.equal(forecast.source, "aws");
  near(forecast.total, 21 * 19.2 + forecast.days.find((day) => day.day === "2026-12-22")!.usd + 9 * 20, "the month");
  fake.requests.length = 0;
  await check(NOW + 7 * HOUR_MS);
  assert.equal(asked("GetCostAndUsage").length, 0);
  await check(NOW + 8 * HOUR_MS);
  assert.equal(asked("GetCostAndUsage").length, 2, "usage and region; the accounts are read once a day");
  assert.equal(asked("GetCostAndUsage")[0].body.TimePeriod.Start, addDays("2026-12-23", -4), "only the days that can still change");
  // One forecast that AWS did not give does not turn the month into a guess from the current rate.
  fake.refused.add("ce:GetCostForecast");
  await check(NOW + 16 * HOUR_MS);
  assert.match(monitor().state.sources.forecast!.error!, /not authorized to perform: ce:GetCostForecast/);
  assert.equal(known(NOW + 16 * HOUR_MS).forecast.source, "aws");
});

test("a project that is deleted takes everything kept about its costs with it", async () => {
  setUp();
  await check(NOW);
  fake.account.instances.pop();
  await check(NOW + MINUTE);
  putEntry(db, PROJECT, "alert", "told", NOW, {});
  const rows = (): number[] => ["aws_cost_boards", "aws_cost_accounts", "aws_cost_days", "aws_cost_rates", "aws_cost_account_entries", "aws_cost_board_entries"].map((table) => (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);
  assert.ok(rows().every((count) => count > 0), "there was something in each table");
  db.prepare("DELETE FROM projects").run();
  assert.deepEqual(rows(), [0, 0, 0, 0, 0, 0]);
});
