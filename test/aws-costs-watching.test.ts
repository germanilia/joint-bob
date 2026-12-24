// How soon a running machine tells what is done in an AWS account (a stand-in, fake-aws.ts): from the event history between
// two checks, and at once with instant events, which are set up in the account, tried, looked after and removed again.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { sampleAccount, SUSPICIOUS } from "./aws-costs-sample.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { startFakeAws, type FakeAws, type FakeEvent } from "./fake-aws.js";

const HOME = "eu-central-1", US = "us-east-1", LATE = "us-west-2", SECOND = 1000;
let root: string, environment: DevEnvironment, node: SeededNode, session: SignedIn, child: ChildProcess, fake: FakeAws, projectId: string, settings: any, count = 0;

const ask = (body: object) => api<any>(node, session, "POST", "/aws-costs", { projectId, ...body });
async function done(body: object): Promise<any> {
  const answer = await ask(body);
  assert.equal(answer.status, 200, `${JSON.stringify(body).slice(0, 200)}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const overview = async () => (await done({ action: "overview", period: "last-7-days", watching: false })).costs;
/** Reads the costs until they are as they should be, and answers them with how long that took. */
async function until(ready: (costs: any) => unknown, seconds: number, what: string): Promise<{ costs: any; ms: number }> {
  const from = Date.now();
  let costs = await overview();
  while (!ready(costs)) {
    if (Date.now() - from > seconds * SECOND) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify({ instant: costs?.instant, sources: costs?.sources, suspicions: costs?.suspicions.map((item: any) => item.title) })}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    costs = await overview();
  }
  return { costs, ms: Date.now() - from };
}
async function save(changes: object): Promise<any> {
  settings = { ...settings, ...changes };
  return done({ action: "save", settings, replaces: (await overview())?.savedAt ?? null });
}
const titled = (words: string) => (costs: any) => costs.suspicions.find((item: any) => item.title.includes(words));
const alerted = (words: string) => (costs: any) => costs.alerts.find((alert: any) => alert.title.includes(words) && alert.deliveries.length);

/** Something that somebody does now: "iam:CreateUser". */
function act(user: string, what: string, more: Partial<FakeEvent> = {}): void {
  const [source, name] = what.split(":");
  count += 1;
  fake.happen({ id: `now-${count}`, at: Date.now(), name, source, region: HOME, user, role: "engineer", ...more });
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-watching-"));
  [environment, fake] = await Promise.all([seedDevEnvironment(root, 1), startFakeAws(sampleAccount())]);
  node = environment.nodes[0];
  projectId = node.projects[0].id;
  child = await startDevNode(environment, node, { AWS_ENDPOINT_URL: fake.url, AWS_EC2_METADATA_SERVICE_ENDPOINT: fake.url, JOINT_BOB_TEST_MULTI_USER_READY: "1" });
  session = await signIn(environment, node);
  const { defaults } = await done({ action: "options", timezone: "UTC" }), channels = { inApp: true, push: false, ntfy: null, telegram: null };
  // By the schedule there is one check a day, so every other one has another reason.
  settings = { ...defaults, credentials: { kind: "instance-role" }, schedule: defaults.analysis.schedule, analysis: { ...defaults.analysis, enabled: false },
    rules: [...defaults.rules, { id: randomUUID(), name: "New machines", enabled: true, condition: { kind: "event", names: ["RunInstances"], actor: "" }, channels, repeatHours: null }] };
  await save({});
  const { costs } = await until((read) => read?.check && !read.working.check, 60, "the first check");
  assert.deepEqual(costs.suspicions.map((item: any) => `${item.kind}: ${item.title}`).sort(), SUSPICIOUS, "what the first check finds");
  assert.equal(costs.instant, null);
});
after(async () => {
  if (child) await stopDevNode(child);
  await fake?.close();
  await rm(root, { recursive: true, force: true });
});

test("between two checks the event history is read again and again", async () => {
  const { check } = await overview();
  act("dana", "guardduty:DeleteDetector", { request: { detectorId: "d1" } });
  const { costs } = await until(alerted("engineer / dana switched off GuardDuty"), 45, "the alert");
  assert.equal(costs.check.at, check.at, "no check ran since");
  assert.equal(costs.sources.security.error, null);
  assert.equal(fake.made.empty(), true, "nothing is made in the account without being asked for");
});

test("instant events are set up in every region, with a trail when the account has none, and are tried in each", async () => {
  // A new trail does not begin everywhere at the same time.
  fake.made.late.add(LATE);
  await save({ security: { ...settings.security, instant: true } });
  const all = fake.account.regions.length, some = await until((read) => read.instant?.coming === all - 1, 40, "events from all regions but one");
  assert.deepEqual({ ...some.costs.instant, at: 0 }, { works: false, at: 0, regions: all, coming: all - 1, ownTrail: true, error: null, failures: [] });
  fake.made.late.clear();
  const { costs } = await until((read) => read.instant?.works, 40, "events from every region"), { instant } = costs;
  assert.deepEqual({ ...instant, at: 0 }, { works: true, at: 0, regions: all, coming: all, ownTrail: true, error: null, failures: [] });
  const [name] = [...fake.made.rules.keys()].map((key) => key.split("/")[1]), regions = [...fake.made.queues.keys()].map((key) => key.split("/")[0]);
  assert.match(name, /^joint-bob-events-[0-9a-f]{8}$/);
  assert.deepEqual(regions.sort(), [...fake.account.regions].sort());
  const queue = fake.made.queues.get(`${HOME}/${name}`)!, rule = fake.made.rules.get(`${HOME}/${name}`)!;
  assert.deepEqual(rule.targets, [`arn:aws:sqs:${HOME}:${fake.account.id}:${name}`]);
  assert.equal(rule.state, "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS");
  assert.deepEqual(JSON.parse(queue.attributes.Policy).Statement.map((item: any) => [item.Principal, item.Action, item.Condition]), [[{ Service: "events.amazonaws.com" }, "sqs:SendMessage", { ArnEquals: { "aws:SourceArn": `arn:aws:events:${HOME}:${fake.account.id}:rule/${name}` } }]], "only this rule may send to it");
  assert.deepEqual(fake.made.trails.map((trail) => [trail.name, trail.everywhere, trail.logging]), [[name, true, true]]);
  assert.deepEqual(costs.suspicions.map((item: any) => `${item.kind}: ${item.title}`).sort(), [...SUSPICIOUS, "protection: engineer / dana switched off GuardDuty"].sort(), "what Joint Bob makes is not suspicious");
});

test("what a new trail does not bring yet is told from the event history", async () => {
  const service = `${HOME} kinesis.amazonaws.com`;
  fake.made.late.add(service);
  act("dana", "kinesis:CreateStream", { request: { streamName: "clicks" } });
  const { costs } = await until(alerted("First use of kinesis"), 45, "the first use of a service");
  assert.equal(costs.instant.works, true);
  fake.made.late.delete(service);
});

test("what is done is told within seconds, in a region that was never used and by GuardDuty too", async () => {
  act("dana", "sns:CreateTopic", { region: LATE, request: { name: "alarms" } });
  const region = await until(alerted(`First use of the region ${LATE}`), 10, "the first use of a region");
  act("dana", "secretsmanager:GetSecretValue", { request: { secretId: "prod/payments" } });
  const secret = await until(alerted("engineer / dana read a secret for the first time: prod/payments"), 10, "the secret");
  act("dana", "iam:CreateUser", { region: US, request: { userName: "eve" } });
  const user = await until(alerted("engineer / dana created the user eve"), 10, "the user");
  const at = new Date().toISOString();
  fake.made.deliver(HOME, "GuardDuty Finding", { id: "f2", type: "Recon:EC2/Portscan", title: "An instance scans ports.", description: "It asks for many ports.", severity: 8, region: HOME, createdAt: at, updatedAt: at, resource: {}, service: { eventFirstSeen: at, eventLastSeen: at } });
  const finding = await until(alerted("An instance scans ports."), 10, "the finding");
  for (const [what, { ms }] of Object.entries({ region, secret, user, finding })) assert.ok(ms < 5 * SECOND, `${what}: ${ms} ms`);
  // The alert goes out first.
  await until(() => [...fake.made.queues.values()].every((queue) => !queue.messages.length), 5, "what was judged to be taken off the queue");
});

test("each new thing has an alert of its own, however soon it follows the last one", async () => {
  const open = (groupId: string): void => act("dana", "ec2:AuthorizeSecurityGroupIngress", { request: { groupId, ipPermissions: { items: [{ ipProtocol: "tcp", fromPort: 22, toPort: 22, ipRanges: { items: [{ cidrIp: "0.0.0.0/0" }] } }] } } });
  const steps: Array<[does: () => void, title: string]> = [
    [() => open("sg-1"), "engineer / dana opened SSH (22) to the whole internet in sg-1"],
    [() => open("sg-2"), "engineer / dana opened SSH (22) to the whole internet in sg-2"],
    [() => act("dana", "iam:CreateAccessKey", { region: US, request: { userName: "eve" } }), "engineer / dana created an access key for eve"],
    [() => act("dana", "iam:CreateUser", { region: US, request: { userName: "mallory" } }), "engineer / dana created 3 users, keys or passwords within an hour"],
  ];
  for (const [does, title] of steps) {
    does();
    const { ms } = await until(alerted(title), 10, title);
    assert.ok(ms < 5 * SECOND, `${title}: ${ms} ms`);
  }
});

/** Makes the last check one of two minutes ago. */
function checkedEarlier(): void {
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  db.exec("PRAGMA busy_timeout = 10000");
  db.prepare("UPDATE aws_cost_monitors SET state=json_set(state, '$.check.at', ?) WHERE project_id=?").run(Date.now() - 120 * SECOND, projectId);
  db.close();
}

test("what moves the bill is told at once and has the costs read before their time, twice", async () => {
  checkedEarlier();
  fake.account.instances.push({ region: HOME, id: "i-0new", type: "m6i.large", name: "report" });
  act("dana", "ec2:RunInstances", { response: { instancesSet: { items: [{ instanceId: "i-0new" }] } } });
  const told = await until(alerted("engineer / dana: RunInstances"), 10, "the alert about the event");
  assert.ok(told.ms < 5 * SECOND, `${told.ms} ms`);
  const { costs: { check } } = await until((costs) => !costs.working.check && costs.changes.some((change: any) => change.resource.name === "report" && change.actor === "engineer / dana"), 30, "a check that has the machine");
  checkedEarlier();
  await until((costs) => costs.check.at > check.at, 30, "the second reading, by which unusual spending is known");
});

test("whoever takes the rule away is told about, and it is made again", async () => {
  const [key] = [...fake.made.rules.keys()].filter((name) => name.startsWith(HOME)), name = key.split("/")[1];
  act("mallory", "events:DeleteRule", { request: { name } });
  fake.made.rules.delete(key);
  await until(alerted("engineer / mallory took away what brings Joint Bob the events of this account"), 10, "the alert");
  fake.refused.add("sqs:* in eu-west-1");
  await done({ action: "set-up-instant" });
  const refused = await until((costs) => costs.instant.failures.length, 15, "the region that refuses");
  assert.deepEqual(refused.costs.instant.failures.map((failure: any) => failure.region), ["eu-west-1"]);
  assert.match(refused.costs.instant.failures[0].error, /not authorized to perform: sqs:/);
  assert.ok(fake.made.rules.has(key));
  fake.refused.clear();
  await done({ action: "set-up-instant" });
  await until((costs) => costs.instant.works && !costs.instant.failures.length, 40, "every region");
});

test("switched off, all of it is taken out of the account again, and what cannot be is said", async () => {
  const [[bucket, [file]]] = fake.made.buckets;
  fake.made.kept.add(file);
  fake.refused.add(`events:DeleteRule in ${LATE}`);
  const { left } = await save({ security: { ...settings.security, instant: false } });
  assert.equal(left.length, 2, left.join("\n"));
  assert.match(left.find((what: string) => what.includes(LATE)), /^joint-bob-events-[0-9a-f]{8} in AWS account 111122223333: the rule and the queue in us-west-2: .*not authorized to perform: events:DeleteRule/);
  assert.match(left.find((what: string) => what.includes("bucket")), /: the trail and its bucket: Access Denied$/);
  assert.deepEqual([fake.made.rules.size, fake.made.trails.length, fake.made.buckets.get(bucket)], [1, 0, [file]]);
  fake.refused.clear();
  fake.made.kept.clear();
  assert.deepEqual(await save({ monthlyBudgetUsd: 900 }), { ok: true, left: [] });
  assert.equal(fake.made.empty(), true, "the next save tries it again");
  assert.equal((await overview()).instant, null);
});

test("with a trail that records everything none is made, and deleting the project removes the rest", async () => {
  fake.made.trails.push({ name: "company", region: US, everywhere: true, organization: false, logging: true, selectors: { AdvancedEventSelectors: [{ FieldSelectors: [{ Field: "eventCategory", Equals: ["Management"] }] }] } });
  await save({ security: { ...settings.security, instant: true } });
  const { costs } = await until((read) => read.instant?.works, 40, "the first event");
  assert.equal(costs.instant.ownTrail, false);
  assert.equal(fake.made.buckets.size, 0);
  const { status } = await fetch(`${node.url}/api/projects/${projectId}`, { method: "DELETE", headers: { Cookie: session.cookie, "x-csrf-token": session.csrfToken } });
  assert.equal(status, 204);
  assert.deepEqual([fake.made.rules.size, fake.made.queues.size, fake.made.trails.map((trail) => trail.name)], [0, 0, ["company"]]);
});
