// What looks suspicious in an AWS account (a local stand-in, test/fake-aws.ts): what is told, and what is usual and is not.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test, { after, beforeEach } from "node:test";
import { readAwsCosts } from "../src/aws-costs/check.js";
import { defaultAccount, defaultSettings, type Followed } from "../src/aws-costs/config.js";
import { forgetInstanceRole } from "../src/aws-costs/credentials.js";
import { DAY_MS, HOUR_MS } from "../src/aws-costs/days.js";
import { deedOf } from "../src/aws-costs/deeds.js";
import { ensureAwsCostSchema, getMonitor, readEntries, readLive, saveBoard, type Monitor } from "../src/aws-costs/store.js";
import type { Suspicion } from "../src/aws-costs/suspicions.js";
import { arrivedRecord, type ArrivedEvent } from "../src/aws-costs/trail.js";
import { judgeEvents, readHistory, watchList, watchUse, type History } from "../src/aws-costs/watch.js";
import { openNodeDatabase } from "../src/node-database.js";
import { emptyAccount, recorded, startFakeAws, type BillLine, type FakeAccount, type FakeEvent } from "./fake-aws.js";

const NOBODY = { ownerAccountId: null, nodeIds: [] };
const PROJECT = "shop", ACCOUNT = "6d1f0a3e-5b7c-4d2a-9e8f-0c1b2a3d4e5f", MINUTE = 60_000, NOW = Date.parse("2026-12-23T12:00:00Z"), HOME = "eu-central-1", US = "us-east-1", OWN = "111122223333", THEIRS = "999988887777";
const OFFICE = "203.0.113.7", STRANGE = "185.220.101.4", MACHINE = "i-0abc1234567890def";
const EC2 = "Amazon Elastic Compute Cloud - Compute", S3 = "Amazon Simple Storage Service", POLLY = "Amazon Polly";

const fake = await startFakeAws(emptyAccount());
process.env.AWS_ENDPOINT_URL = fake.url;
process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT = fake.url;
const folder = mkdtempSync(path.join(os.tmpdir(), "joint-bob-aws-watch-"));
const databases: DatabaseSync[] = [];
after(async () => { databases.forEach((opened) => opened.close()); rmSync(folder, { recursive: true }); await fake.close(); });

let db: DatabaseSync, count = 0;

/** What somebody did, some time ago: `who` is a user, or a role and its session ("engineer / dana"), and `what` is "ec2:RunInstances". */
function event(who: string, what: string, ago: number, more: Partial<FakeEvent> = {}): FakeEvent {
  const [source, name] = what.split(":"), [role, user] = who.includes(" / ") ? who.split(" / ") : [undefined, who];
  count += 1;
  return { id: `event-${count}`, at: NOW - ago, name, source, region: HOME, user, role, from: OFFICE, ...more };
}
/** The same on several days of the last weeks. */
const usual = (who: string, what = "ec2:StopInstances", more: Partial<FakeEvent> = {}): FakeEvent[] => [50, 30, 10, 3].map((days) => event(who, what, days * DAY_MS, more));
const times = <T>(howMany: number, make: (index: number) => T): T[] => Array.from({ length: howMany }, (_, index) => make(index));
const secret = (name: string): Partial<FakeEvent> => ({ request: { secretId: name } });
const signIn = (who: string, ago: number, outcome: "Success" | "Failure", more: Partial<FakeEvent> = {}): FakeEvent =>
  event(who, "signin:ConsoleLogin", ago, { region: US, response: { ConsoleLogin: outcome }, extra: { MFAUsed: "Yes" }, ...more });

/** Two instances at $4.80 a day; the bill of the 22nd is still to come. */
const company = (events: FakeEvent[] = [], more: (day: string) => BillLine[] = () => []): FakeAccount => ({
  ...emptyAccount(), role: { name: "joint-bob", accessKeyId: "ASIAROLE", token: "session" }, keys: { ASIAROLE: { token: "session" } }, regions: [US, HOME, "us-west-2"], events,
  bill: (day) => day < "2026-12-22" ? [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: 4.8, quantity: 48 }, ...more(day)] : [],
});
const setUp = (security: Partial<Followed["security"]> = {}): void => saveBoard(db, PROJECT, NOBODY, { ...defaultSettings("UTC"),
  accounts: [{ ...defaultAccount("UTC"), id: ACCOUNT, name: "Shop", credentials: { kind: "instance-role" }, bill: { enabled: true, hours: 8 }, security: { enabled: true, instant: false, expected: [], ...security } }] }, NOW);
const monitor = (): Monitor => getMonitor(db, ACCOUNT)!;
let history: History;
/** What has happened since the last time. */
async function look(at: number, thorough = true): Promise<Suspicion[]> {
  history = await readHistory(db, monitor(), readLive(db, ACCOUNT)!, thorough, at);
  return judgeEvents(db, monitor(), history.records, at, history);
}
/** A check, and a look at what has happened. */
async function watch(at = NOW, billing = false): Promise<Suspicion[]> {
  const { regions } = await readAwsCosts(db, monitor(), billing, at);
  return [...await watchUse(db, monitor(), regions, at), ...await look(at)];
}
/** Somebody does something, and EventBridge brings it by itself. */
const arrive = (happened: FakeEvent): Promise<Suspicion[]> => judgeEvents(db, monitor(), [arrivedRecord(recorded(fake.account, happened) as ArrivedEvent, happened.region)], happened.at);
const told = (found: Suspicion[]): string[] => found.map(({ kind, severity, title }) => `${kind} ${severity}: ${title}`).sort();
const kept = (): Suspicion[] => readEntries<Suspicion>(db, ACCOUNT, "suspicion");

beforeEach(() => {
  db = openNodeDatabase(path.join(mkdtempSync(path.join(folder, "node-")), "node.db"));
  databases.push(db);
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE projects (id TEXT PRIMARY KEY)");
  db.prepare("INSERT INTO projects VALUES (?)").run(PROJECT);
  ensureAwsCostSchema(db);
  forgetInstanceRole();
  fake.account = company();
  fake.requests.length = 0;
  fake.refused.clear();
  setUp();
});

const role = (principal: object): object => ({ roleName: "partner", assumeRolePolicyDocument: JSON.stringify({ Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal: principal }] }) });
const firewall = (from: number, to: number, range: string, protocol = "tcp"): object => ({ groupId: "sg-1", ipPermissions: { items: [{ ipProtocol: protocol, fromPort: from, toPort: to, ipRanges: { items: [{ cidrIp: range }] } }] } });
const policy = (more: object = {}): object => ({ bucketName: "data", bucketPolicy: { Statement: [{ Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: "arn:aws:s3:::data/*", ...more }] } });
const guard = (on: boolean): object => ({ bucketName: "data", PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: on, RestrictPublicBuckets: on } });
const DEEDS: Array<[what: string, request: object, told: string | null]> = [
  ["cloudtrail:StopLogging", { name: "main" }, "protection high: stopped the CloudTrail trail main"],
  ["guardduty:UpdateDetector", { detectorId: "d1", enable: false }, "protection high: switched off GuardDuty"],
  ["guardduty:UpdateDetector", { detectorId: "d1", enable: true }, null],
  ["iam:AttachUserPolicy", { userName: "eve", policyArn: "arn:aws:iam::aws:policy/AdministratorAccess" }, "identity high: gave administrator rights to eve"],
  ["iam:AttachUserPolicy", { userName: "eve", policyArn: "arn:aws:iam::aws:policy/ReadOnlyAccess" }, null],
  ["iam:PutRolePolicy", { roleName: "app", policyDocument: JSON.stringify({ Statement: { Effect: "Allow", Action: "*", Resource: "*" } }) }, "identity high: gave administrator rights to app"],
  ["iam:PutRolePolicy", { roleName: "app", policyDocument: JSON.stringify({ Statement: { Effect: "Allow", Action: "s3:*", Resource: "*" } }) }, null],
  ["iam:CreateRole", role({ AWS: `arn:aws:iam::${THEIRS}:root` }), `identity medium: let AWS account ${THEIRS} take the role partner`],
  ["iam:CreateRole", role({ AWS: "*" }), "identity high: let everyone take the role partner"],
  ["iam:CreateRole", role({ AWS: `arn:aws:iam::${OWN}:root` }), "identity medium: created the role partner"],
  ["iam:CreateRole", role({ Service: "ec2.amazonaws.com" }), "identity medium: created the role partner"],
  ["iam:UpdateAssumeRolePolicy", role({ AWS: `arn:aws:iam::${THEIRS}:root` }), `identity medium: let AWS account ${THEIRS} take the role partner`],
  ["iam:UpdateAssumeRolePolicy", role({ Service: "ec2.amazonaws.com" }), null],
  ["iam:CreateServiceSpecificCredential", { userName: "demo", serviceName: "bedrock.amazonaws.com", credentialAgeDays: 30 }, "identity high: created a Bedrock API key for demo"],
  ["iam:CreateServiceSpecificCredential", { userName: "demo", serviceName: "codecommit.amazonaws.com" }, "identity medium: created credentials for codecommit for demo"],
  ["ec2:AuthorizeSecurityGroupIngress", firewall(22, 22, "0.0.0.0/0"), "public high: opened SSH (22) to the whole internet in sg-1"],
  ["ec2:AuthorizeSecurityGroupIngress", firewall(-1, -1, "0.0.0.0/0", "-1"), "public high: opened nearly every port to the whole internet in sg-1"],
  ["ec2:AuthorizeSecurityGroupIngress", firewall(443, 443, "0.0.0.0/0"), null],
  ["ec2:AuthorizeSecurityGroupIngress", firewall(22, 22, "10.0.0.0/8"), null],
  ["ec2:ModifySnapshotAttribute", { snapshotId: "snap-1", createVolumePermission: { add: { items: [{ group: "all" }] } } }, "public high: gave everyone the disk snapshot snap-1"],
  ["ec2:ModifyImageAttribute", { imageId: "ami-1", launchPermission: { add: { items: [{ userId: THEIRS }] } } }, `public high: gave AWS account ${THEIRS} the machine image ami-1`],
  ["ec2:ModifyImageAttribute", { imageId: "ami-1", launchPermission: { remove: { items: [{ userId: THEIRS }] } } }, null],
  ["rds:ModifyDBSnapshotAttribute", { dBSnapshotIdentifier: "orders-1", attributeName: "restore", valuesToAdd: [THEIRS] }, `database high: gave AWS account ${THEIRS} the database snapshot orders-1`],
  ["rds:ModifyDBSnapshotAttribute", { dBSnapshotIdentifier: "orders-1", attributeName: "restore", valuesToAdd: [OWN] }, null],
  ["rds:ModifyDBInstance", { dBInstanceIdentifier: "orders", publiclyAccessible: true }, "public medium: made the database orders reachable from the internet"],
  ["rds:ModifyDBInstance", { dBInstanceIdentifier: "orders", masterUserPassword: "****" }, "database medium: changed the master password of the database orders"],
  ["rds:ModifyDBInstance", { dBInstanceIdentifier: "orders", dBInstanceClass: "db.r6g.xlarge" }, null],
  ["rds:DeleteDBInstance", { dBInstanceIdentifier: "orders", skipFinalSnapshot: true }, "database medium: deleted the database orders without a last snapshot"],
  ["s3:PutBucketPolicy", policy(), "public medium: let everyone into the bucket data"],
  ["s3:PutBucketPolicy", policy({ Condition: { StringEquals: { "aws:SourceVpc": "vpc-1" } } }), null],
  ["s3:PutBucketPublicAccessBlock", guard(false), "public medium: removed what keeps the bucket data from being public"],
  ["s3:PutBucketPublicAccessBlock", guard(true), null],
  ["lambda:CreateFunctionUrlConfig", { functionName: "resize", authType: "NONE" }, "public medium: let everyone call the function resize"],
  ["lambda:CreateFunctionUrlConfig", { functionName: "resize", authType: "AWS_IAM" }, null],
  ["ec2:RunInstances", {}, null],
];

test("rare things are told by what was asked for, and the harmless ones like them are not", () => {
  for (const [what, request, words] of DEEDS) {
    const [source, name] = what.split(":"), deed = deedOf({ event: { id: "", at: NOW, name, source, region: HOME, actor: "", from: "", resources: [] }, username: "", identity: "", error: null, request, response: null, extra: null }, [OWN]);
    assert.equal(deed && `${deed[0]} ${deed[1]}: ${deed[2]}`, words, `${what} ${JSON.stringify(request)}`);
  }
});

/** Each is about someone else, so that none of them makes another one worse. */
const SCENES: Array<{ what: string; events: FakeEvent[]; told: string[] }> = [
  { what: "work as always", events: [...usual("engineer / dana"), event("engineer / dana", "ec2:StopInstances", 20 * MINUTE)], told: [] },
  { what: "someone new at the office", events: [event("engineer / new@example.com", "ec2:StopInstances", 20 * MINUTE)], told: [] },
  { what: "AWS itself", events: [event("autoscaling.amazonaws.com", "ec2:RunInstances", 20 * MINUTE, { identity: "AWSService", from: "autoscaling.amazonaws.com", region: "us-west-2" })], told: [] },
  { what: "a person in another network", events: [...usual("engineer / omer"), event("engineer / omer", "ec2:StopInstances", 20 * MINUTE, { from: STRANGE })], told: [`address medium: engineer / omer acts from an unknown address, ${STRANGE}`] },
  { what: "someone new where nobody works", events: [event("engineer / kim@example.com", "ec2:StopInstances", 20 * MINUTE, { from: "91.1.2.3" })], told: ["address medium: engineer / kim@example.com acts from an unknown address, 91.1.2.3"] },
  { what: "the users of an app, who sign in to it without being anybody in AWS", events: [event("", "cognito-idp:InitiateAuth", 20 * MINUTE, { user: undefined, identity: "Unknown", from: "91.2.3.4" })], told: [] },
  { what: "somebody of whom AWS says nothing but the address", events: [event("", "ssm:OpenDataChannel", 20 * MINUTE, { user: undefined, identity: "AWSAccount", from: "91.5.6.7" })], told: [] },
  { what: "someone at the company's sign-in page, of whom AWS knows only the name", events: [event("noga@example.com", "signin:UserAuthentication", 20 * MINUTE, { identity: "Unknown", from: "91.3.4.5" })], told: ["address medium: noga@example.com acts from an unknown address, 91.3.4.5"] },
  { what: "the credentials of a machine used elsewhere", events: [...usual(`web / ${MACHINE}`, "dynamodb:UpdateTable", { from: "3.120.4.5" }), event(`web / ${MACHINE}`, "dynamodb:UpdateTable", 20 * MINUTE, { from: "45.9.148.3" })], told: ["address high: web acts from an unknown address, 45.9.148.3"] },
  { what: "a machine that got another address of AWS", events: [...usual(`runner / ${MACHINE}`, "dynamodb:UpdateTable", { from: "3.120.4.5" }), event(`runner / ${MACHINE}`, "dynamodb:UpdateTable", 20 * MINUTE, { from: "18.184.9.9" })], told: [] },
  { what: "a service that did not begin with this", events: [...usual("engineer / tom", "polly:PutLexicon"), event("engineer / tom", "polly:PutLexicon", 20 * MINUTE)], told: [] },
  { what: "a new service", events: [...usual("engineer / rina"), event("engineer / rina", "bedrock:CreateProvisionedModelThroughput", 20 * MINUTE)], told: ["new medium: First use of bedrock: CreateProvisionedModelThroughput by engineer / rina"] },
  { what: "a new region, where AWS itself has made its first network", events: [...usual("engineer / ron"), event("ec2.amazonaws.com", "ec2:CreateDefaultVpcResourceCreation", 40 * DAY_MS, { identity: "", from: "ec2.amazonaws.com", region: "us-west-2" }), event("engineer / ron", "ec2:RunInstances", 20 * MINUTE, { region: "us-west-2" })], told: ["new medium: First use of the region us-west-2: ec2 RunInstances by engineer / ron"] },
  { what: "a program and its own secret", events: [...usual("orders-api / 5f3e9a77c1d2b4e60", "secretsmanager:GetSecretValue", secret("prod/orders")), event("orders-api / 5f3e9a77c1d2b4e60", "secretsmanager:GetSecretValue", 20 * MINUTE, secret("prod/orders")), event("orders-api / 5f3e9a77c1d2b4e60", "secretsmanager:GetSecretValue", 19 * MINUTE, secret("prod/orders-2"))], told: [] },
  { what: "a person and the secret of a program", events: [...usual("noam"), event("noam", "secretsmanager:GetSecretValue", 10 * MINUTE, secret(`arn:aws:secretsmanager:${HOME}:${OWN}:secret:prod/orders-AbCdEf`))], told: ["secrets medium: noam read a secret for the first time: prod/orders"] },
  { what: "many secrets", events: [...usual("lior"), ...times(5, (index) => event("lior", "secretsmanager:GetSecretValue", (20 - index) * MINUTE, secret(`prod/key-${index}`)))], told: ["secrets high: lior read 5 secrets for the first time"] },
  { what: "a role and many secrets that nobody else reads", events: [...usual("engineer / adi"), ...times(5, (index) => event("engineer / adi", "secretsmanager:GetSecretValue", (20 - index) * MINUTE, secret(`staging/key-${index}`)))], told: ["secrets high: engineer / adi read 5 secrets for the first time"] },
  { what: "someone busy, at home as last week", events: [...times(60, (index) => event("dor", "ec2:StopInstances", DAY_MS + index * HOUR_MS)), ...times(3, (index) => event("dor", "ec2:StopInstances", (8 + index) * DAY_MS, { from: "84.20.1.2" })), event("dor", "ec2:StopInstances", 20 * MINUTE, { from: "84.20.9.9" })], told: [] },
  { what: "an administrator and one more user", events: [...usual("admin", "iam:CreateUser", { region: US }), event("admin", "iam:CreateUser", 20 * MINUTE, { region: US, request: { userName: "new" } })], told: ["identity medium: admin created the user new"] },
  { what: "a program that makes users all the time", events: [...usual("onboarding / 5f3e9a77c1d2b4e60", "iam:CreateUser", { region: US }), event("onboarding / 5f3e9a77c1d2b4e60", "iam:CreateUser", 20 * MINUTE, { region: US, request: { userName: "customer-7" } })], told: [] },
  { what: "a program that suddenly makes many", events: [...usual("signup / 5f3e9a77c1d2b4e60", "iam:CreateAccessKey", { region: US }), ...times(3, (index) => event("signup / 5f3e9a77c1d2b4e60", "iam:CreateAccessKey", (20 - index) * MINUTE, { region: US, request: { userName: `customer-${index}` } }))], told: ["identity high: signup created 3 users, keys or passwords within an hour"] },
  { what: "many users", events: [...usual("ana"), ...times(3, (index) => event("ana", "iam:CreateUser", (20 - index) * MINUTE, { region: US, request: { userName: `backup-${index}` } }))], told: ["identity high: ana created 3 users, keys or passwords within an hour", ...times(3, (index) => index).map((index) => `identity medium: ana created the user backup-${index}`)] },
  { what: "a developer whose tests clean up after themselves", events: [...usual("yael", "dynamodb:DeleteTable", { request: { tableName: "test-1" } }), ...times(4, (index) => event("yael", "dynamodb:DeleteTable", (20 - index) * MINUTE, { request: { tableName: `test-${index}` } }))], told: [] },
  { what: "a database given away, as before", events: [...usual("omri", "rds:ModifyDBSnapshotAttribute", { request: { dBSnapshotIdentifier: "orders-0", valuesToAdd: [THEIRS] } }), event("omri", "rds:ModifyDBSnapshotAttribute", 20 * MINUTE, { request: { dBSnapshotIdentifier: "orders-1", valuesToAdd: [THEIRS] } })], told: [`database high: omri gave AWS account ${THEIRS} the database snapshot orders-1`] },
  { what: "logging switched off", events: [...usual("engineer / tal", "cloudtrail:StopLogging", { request: { name: "main" } }), event("engineer / tal", "cloudtrail:StopLogging", 20 * MINUTE, { request: { name: "main" } })], told: ["protection high: engineer / tal stopped the CloudTrail trail main"] },
  { what: "the root user", events: [signIn("root", 20 * MINUTE, "Success", { identity: "Root" })], told: ["signin high: The root user was used"] },
  { what: "a guessed password", events: [...usual("gil"), ...times(5, (index) => signIn("gil", (30 - index) * MINUTE, "Failure", { from: "91.200.1.1" })), signIn("gil", 20 * MINUTE, "Success", { from: "91.200.1.1" })],
    told: ["address medium: gil acts from an unknown address, 91.200.1.1", "signin high: gil signed in after 5 failed tries", "signin medium: 5 failed sign-ins from 91.200.1.1"] },
  { what: "a password alone", events: [...usual("shai"), signIn("shai", 20 * MINUTE, "Success", { extra: { MFAUsed: "No" } })], told: ["signin low: shai signs in without a second factor"] },
  { what: "someone who tries what they may do", events: [...usual("engineer / uri"), ...times(10, (index) => event("engineer / uri", "ec2:RunInstances", (30 - index) * MINUTE, { error: "Client.UnauthorizedOperation" }))], told: ["refused medium: AWS refused 10 requests of engineer / uri within an hour"] },
];

test("what does not fit whoever did it is told from the first check on, and what they always do is not", async () => {
  fake.account = company(SCENES.flatMap(({ events }) => events));
  const found = await watch();
  assert.deepEqual(told(found), SCENES.flatMap((scene) => scene.told).sort());
  assert.equal(history.error, null);
  assert.deepEqual(kept().length, found.length);
  const spied = found.find((item) => item.actor === "noam")!;
  assert.deepEqual([spied.text, spied.from, spied.region, spied.service, spied.events.map((item) => item.text)], ["Until now prod/orders was read by orders-api.", OFFICE, HOME, "secretsmanager", ["GetSecretValue prod/orders"]]);
  assert.deepEqual(told(await watch(NOW + 10 * MINUTE)), [], "the last minutes are read again, and nothing is told again");
});

test("what has run for long is no first use, also where no bill tells of it", async () => {
  const machine = (id: string, region: string, launched: number) => ({ region, id, type: "m6i.large", launched: new Date(launched).toISOString() }), rina = "engineer / rina";
  fake.account = { ...company([event(rina, "ec2:RunInstances", 20 * MINUTE), event(rina, "ec2:RunInstances", 19 * MINUTE, { region: "us-west-2" })]), bill: () => [], instances: [machine("i-1", HOME, NOW - 60 * DAY_MS), machine("i-2", "us-west-2", NOW - 19 * MINUTE)] };
  assert.deepEqual(told(await watch()), ["new medium: First use of the region us-west-2: ec2 RunInstances by engineer / rina"]);
});

test("what belongs together is one incident, and is told again when it gets worse", async () => {
  const reads = times(7, (index) => event("noam", "secretsmanager:GetSecretValue", -index * 4 * MINUTE, secret(`prod/key-${index}`)));
  fake.account = company([...usual("noam"), reads[0]]);
  const [first] = await watch();
  assert.equal(first.title, "noam read a secret for the first time: prod/key-0");
  fake.account.events.push(...reads.slice(1));
  const [many, ...others] = await watch(NOW + 30 * MINUTE);
  assert.deepEqual(others, [], "each of them is told with the others and not by itself");
  assert.deepEqual([many.severity, many.title, many.text, many.events.length], ["high", "noam read 7 secrets for the first time", "Somebody may be collecting what this user or role can read.", 7]);
  for (const later of [126, 127]) assert.deepEqual(told(await watch(NOW + later * MINUTE)), [], "the number stays when the first of them are long ago");
  assert.deepEqual(kept().map((item) => item.id).sort(), [first.id, many.id].sort());
});

test("each new thing somebody does is told whatever was told before, and many within an hour together", async () => {
  const open = (group: string, minutes: number): FakeEvent => event("engineer / tal", "ec2:AuthorizeSecurityGroupIngress", -minutes * MINUTE, { request: { ...firewall(22, 22, "0.0.0.0/0"), groupId: group } });
  const one = (group: string): string[] => [`public high: engineer / tal opened SSH (22) to the whole internet in ${group}`], many = (howMany: number): string[] => [`public high: engineer / tal opened ${howMany} things to outsiders within an hour`];
  fake.account = company(usual("engineer / tal"));
  for (const [group, minutes, expected] of [["sg-1", 0, one("sg-1")], ["sg-2", 10, one("sg-2")], ["sg-3", 20, many(3)], ["sg-4", 30, many(4)], ["sg-5", 100, one("sg-5")], ["sg-5", 200, one("sg-5")]] as Array<[string, number, string[]]>) {
    fake.account.events.push(open(group, minutes));
    assert.deepEqual(told(await watch(NOW + (minutes + 1) * MINUTE)), expected, `${group} after ${minutes} minutes`);
  }
  const all = kept().map(({ title, events }) => `${title.slice(22)}: ${events.length}`).sort();
  assert.deepEqual(all, ["SSH (22) to the whole internet in sg-1: 1", "SSH (22) to the whole internet in sg-2: 1", "SSH (22) to the whole internet in sg-5: 2", "4 things to outsiders within an hour: 4"].sort(), "the same thing again belongs to the same incident");
});

test("a program that does more than can be looked up is known after three days", async () => {
  const work = (ago: number, from = "3.120.4.5") => event(`web / ${MACHINE}`, "dynamodb:UpdateTable", ago, { from });
  fake.account = company([...times(60, (index) => work(DAY_MS + index * MINUTE)), ...times(60, (index) => work(8 * DAY_MS + index * MINUTE)), ...times(60, (index) => work(31 * DAY_MS + index * MINUTE)), work(20 * MINUTE, "45.9.148.3")]);
  assert.deepEqual(told(await watch()), []);
  fake.account.events.push(work(-4 * DAY_MS), work(-4 * DAY_MS - MINUTE, "91.1.2.3"));
  assert.deepEqual(told(await watch(NOW + 4 * DAY_MS + 5 * MINUTE)), ["address high: web acts from an unknown address, 91.1.2.3"]);
});

test("what is read later though it was done earlier is compared with the time before all of it", async () => {
  const scale = "autoscaling:SetDesiredCapacity";
  // Every three minutes for a day is more than one look reads.
  fake.account = company([...usual("scaler / scaler", scale), ...times(480, (index) => event("scaler / scaler", scale, index * 3 * MINUTE)), ...usual("dana"), event("dana", "polly:PutLexicon", 20 * HOUR_MS)]);
  assert.deepEqual(told(await watch()), []);
  assert.deepEqual(told(await watch(NOW + MINUTE)), ["new medium: First use of polly: PutLexicon by dana"], "the older part of the day");
});

test("what one machine did before says nothing about the others with its role", async () => {
  const token = secret("ci/token"), runner = (index: number, what: string, ago: number, more = {}) => event(`runner / i-0${String(index).repeat(16)}`, what, ago, { from: "3.120.4.5", ...more });
  // Each of them runs for some minutes, and reads what the ones before it read too.
  const runs = times(6, (index) => [runner(index, "ec2:DescribeTags", (index * 50 + 9) * MINUTE), runner(index, "secretsmanager:GetSecretValue", (index * 50 + 5) * MINUTE, token)]).flat();
  fake.account = company([...usual("scaler / scaler", "secretsmanager:GetSecretValue", token), event("scaler / scaler", "secretsmanager:GetSecretValue", 8 * HOUR_MS, token), ...runs]);
  assert.deepEqual(told(await watch()), []);
});

test("what could not be read is judged when it can be", async () => {
  fake.account = company([...usual("engineer / omer"), event("engineer / omer", "ec2:StopInstances", 20 * MINUTE)]);
  assert.deepEqual(await watch(), []);
  fake.account.events.push(event("engineer / omer", "ec2:StopInstances", -5 * MINUTE, { from: STRANGE }));
  // One of the requests about a region is enough to read all of it again.
  fake.refused.add("cloudtrail:LookupEvents of secretsmanager.amazonaws.com");
  assert.deepEqual(await watch(NOW + HOUR_MS), []);
  assert.match(history.error!, /^\d+ regions could not be read\. .*not authorized to perform: cloudtrail:LookupEvents/);
  fake.refused.clear();
  assert.deepEqual(told(await watch(NOW + 2 * HOUR_MS)), [`address medium: engineer / omer acts from an unknown address, ${STRANGE}`]);
  assert.equal(history.error, null);
});

test("nothing is told about people and addresses the person expects", async () => {
  const events = [...usual("engineer / omer"), event("engineer / omer", "ec2:StopInstances", 20 * MINUTE, { from: STRANGE }), ...usual("gil"), event("gil", "ec2:StopInstances", 20 * MINUTE, { from: "91.200.1.1" }), ...usual("noam"), event("noam", "ec2:StopInstances", 20 * MINUTE, { from: "45.9.148.3" })];
  setUp({ expected: ["Omer", "91.200.0.0/16"] });
  fake.account = company(events);
  assert.deepEqual(told(await watch()), ["address medium: noam acts from an unknown address, 45.9.148.3"]);
});

test("a database that is used far more than in the weeks before is told once", async () => {
  const peak = NOW - HOUR_MS, database = (name: string, usually: number, now: number) => ({ region: HOME, name, metric: "AWS/RDS|DatabaseConnections", at: (hour: number) => hour === peak ? now : usually });
  fake.account.databaseUse = [database("orders", 12, 90), database("reports", 40, 55), database("tiny", 1, 9)];
  const [found, ...others] = await watch();
  assert.deepEqual(others, []);
  assert.deepEqual([found.kind, found.severity, found.title, found.at], ["database", "medium", "The database orders is used far more than ever: 90 connections at once", peak]);
  assert.match(found.text, /The most in the two weeks before was 12 connections at once/);
  const asked = () => fake.requests.filter((request) => request.action === "GetMetricData" && request.body.MetricDataQueries[0].Label?.includes("DBInstanceIdentifier")).length, before = asked();
  assert.deepEqual(await watch(NOW + 10 * MINUTE), []);
  assert.equal(asked(), before, "it costs money, so it is asked for once an hour");
  assert.deepEqual(await watch(NOW + HOUR_MS), []);
  assert.ok(asked() > before);
});

test("the bill tells of a service nobody used before, whatever it costs, and of use that is many times what it was", async () => {
  fake.account = company([], (day) => [{ service: S3, usage: "EUC1-Requests-Tier1", region: HOME, usd: day === "2026-12-21" ? 0.4 : 0.01, quantity: day === "2026-12-21" ? 80_000 : 2_000, unit: "Requests" },
    ...(day >= "2026-12-20" ? [{ service: POLLY, usage: "USE1-SynthesizeSpeech-Chars", region: US, usd: 0.02, quantity: 5_000 }, { service: "AmazonCloudWatch", usage: "EUC1-CW:GMD-Metrics", region: HOME, usd: 0.01, quantity: 900 }] : [])]);
  const found = await watch();
  assert.deepEqual(told(found), ["new medium: New on the bill: Amazon Polly", "new medium: New on the bill: the region us-east-1", "usage low: Amazon Simple Storage Service: 40 times the use of EUC1-Requests-Tier1"]);
  assert.match(found.find((item) => item.subject === POLLY)!.text, /^It was first used on .*20.* and has cost \$0\.0400 so far\. In the \d+ days before, the bill has nothing of it\.$/);
  assert.deepEqual(await watch(NOW + HOUR_MS), []);
});

test("a first use that CloudTrail told is not told again when it is billed", async () => {
  fake.account = company([...usual("engineer / rina"), event("engineer / rina", "polly:PutLexicon", 20 * MINUTE)]);
  assert.deepEqual(told(await watch()), ["new medium: First use of polly: PutLexicon by engineer / rina"]);
  const before = fake.account.bill;
  fake.account.bill = (day) => day < "2026-12-22" ? before(day) : day === "2026-12-23" ? [{ service: POLLY, usage: "EUC1-SynthesizeSpeech-Chars", region: HOME, usd: 0.02, quantity: 5_000 }] : [];
  assert.deepEqual(told(await watch(NOW + DAY_MS, true)), []);
});

test("what GuardDuty found is told, and again when it changes, also when a region refuses it", async () => {
  const finding = (severity: number, updated: number) => ({ id: "f1", type: "CryptoCurrency:EC2/BitcoinTool.B!DNS", title: "An instance asks for a mining pool.", description: "The instance i-1 asks for a name of a mining pool.", severity, region: HOME, createdAt: new Date(NOW - HOUR_MS).toISOString(), updatedAt: new Date(updated).toISOString(),
    resource: { accessKeyDetails: { userName: "eve" } }, service: { eventFirstSeen: new Date(NOW - HOUR_MS).toISOString(), eventLastSeen: new Date(updated).toISOString(), action: { awsApiCallAction: { remoteIpDetails: { ipAddressV4: STRANGE } } } } });
  fake.account.guardDuty = { [HOME]: [finding(5, NOW)] };
  fake.refused.add("guardduty:* in us-west-2");
  const [found, ...others] = await watch();
  assert.match(monitor().state.sources.guardduty!.error!, /^One region could not be read\. us-west-2: .*not authorized to perform: guardduty/);
  assert.equal(monitor().state.sources.databases!.error, null);
  assert.deepEqual(others, []);
  assert.deepEqual([found.kind, found.severity, found.title, found.actor, found.from, found.text], ["guardduty", "medium", "An instance asks for a mining pool.", "eve", STRANGE, "The instance i-1 asks for a name of a mining pool. (CryptoCurrency:EC2/BitcoinTool.B!DNS)"]);
  assert.deepEqual(await watch(NOW + 10 * MINUTE), []);
  fake.account.guardDuty = { [HOME]: [finding(8, NOW + 15 * MINUTE)] };
  assert.deepEqual(told(await watch(NOW + 20 * MINUTE)), ["guardduty high: An instance asks for a mining pool."]);
});

test("a role, a Bedrock API key and a role for outsiders that a person makes are told each time, also when they make the same again a minute later", async () => {
  const make = (what: string, minutes: number, request: object, who = "demo"): FakeEvent => event(who, what, -minutes * MINUTE, { region: US, request }), key = { userName: "BedrockAPIKey-x1", serviceName: "bedrock.amazonaws.com" };
  fake.account = company([...usual("demo"), ...usual("terraform / 5f3e9a77c1d2b4e60", "iam:CreateRole", { region: US, request: role({ Service: "ec2.amazonaws.com" }) })]);
  await watch();
  const [first] = await arrive(make("iam:CreateServiceSpecificCredential", 1, key));
  assert.deepEqual([first.severity, first.title, first.text, first.actor, first.last], ["high", "demo created a Bedrock API key for BedrockAPIKey-x1", "Whoever has it can use the models of this account, at its cost. demo was not seen doing this before.", "demo", NOW + MINUTE]);
  const [again] = await arrive(make("iam:CreateServiceSpecificCredential", 2, key));
  assert.equal(again.title, first.title);
  assert.notEqual(again.id, first.id, "another incident, so that it is told again");
  assert.deepEqual(told(await arrive(make("iam:CreateRole", 3, role({ Service: "lambda.amazonaws.com" })))), ["identity medium: demo created the role partner"]);
  assert.deepEqual(told(await arrive(make("iam:CreateRole", 4, role({ AWS: `arn:aws:iam::${THEIRS}:root` })))), [`identity medium: demo let AWS account ${THEIRS} take the role partner`]);
  assert.deepEqual(told(await arrive(make("iam:CreateRole", 5, role({ AWS: "*" })))), ["identity high: demo let everyone take the role partner", "identity medium: demo created 3 roles within an hour"]);
  assert.deepEqual(told(await arrive(make("iam:CreateRole", 6, role({ Service: "ec2.amazonaws.com" }), "terraform / 5f3e9a77c1d2b4e60"))), [], "a program that makes roles all the time");
});

const GPU = "g5.2xlarge", FIRST = "i-0aaa1111bbbb2222c";
/** Somebody starts machines, or AWS refuses it. */
const start = (who: string, minutes: number, ids: string[], more: Partial<FakeEvent> = {}): FakeEvent =>
  event(who, "ec2:RunInstances", -minutes * MINUTE, { request: { instanceType: GPU, minCount: 1, maxCount: ids.length || 1 }, response: { instancesSet: { items: ids.map((instanceId) => ({ instanceId })) } }, ...more });

test("the first GPU machine is told with its price when somebody starts it, or tries to, and not one beside it", async () => {
  fake.account = company([...usual("dana"), ...usual("omer")]);
  fake.account.prices = { [`EUC1-BoxUsage:${GPU}`]: 1.516, "EUC1-BoxUsage:p5.48xlarge": 60 };
  await watch();
  assert.deepEqual(await arrive(start("dana", 1, [], { error: "Client.DryRunOperation", response: undefined })), [], "only asked whether they may");
  const [tried] = await arrive(start("dana", 2, [], { error: "Client.VcpuLimitExceeded", response: undefined }));
  assert.deepEqual([tried.kind, tried.severity, tried.title, tried.text], ["gpu", "medium", `dana tried to start a GPU machine, ${GPU}`, "AWS refused it: Client.VcpuLimitExceeded. No GPU machine runs in this account."]);
  const [started, ...others] = await arrive(start("dana", 3, [FIRST]));
  assert.deepEqual([started.severity, started.title, started.text, others.length], ["medium", `dana started a GPU machine, ${GPU}: $1.52 an hour`, "No other GPU machine runs in this account. That is $1,106.68 a month if it keeps running.", 0]);
  assert.deepEqual(await arrive(start("omer", 4, ["i-0bbb1111bbbb2222c"])), [], "one that was started a minute before runs, though no list has it yet");
  fake.account.instances = [{ region: HOME, id: FIRST, type: GPU, name: "training", launched: new Date(NOW + 3 * MINUTE).toISOString() }];
  await readAwsCosts(db, monitor(), false, NOW + 5 * MINUTE);
  assert.deepEqual(await arrive(start("omer", 30, ["i-0ccc1111bbbb2222c"])), [], "the list has the first one");
  fake.account.instances = [];
  await readAwsCosts(db, monitor(), false, NOW + 31 * MINUTE);
  assert.deepEqual(told(await arrive(start("omer", 32, ["i-0ddd1111bbbb2222c", "i-0eee1111bbbb2222c"], { request: { instanceType: "p5.48xlarge" } }))), ["gpu high: omer started 2 GPU machines, p5.48xlarge: $120.00 an hour"], "none ran any more");
});

test("a GPU machine that no event names is told from the list, and every first one where nobody watches the events", async () => {
  const listed = async (minutes: number): Promise<string[]> => told(watchList(db, monitor(), await readAwsCosts(db, monitor(), false, NOW + minutes * MINUTE), NOW + minutes * MINUTE));
  fake.account.prices = { [`EUC1-BoxUsage:${GPU}`]: 1.516, "EUC1-Host:ml.g5.xlarge": 1.5 };
  assert.deepEqual(await listed(0), []);
  const machine = { region: HOME, id: FIRST, type: GPU, name: "training" }, endpoint = { region: HOME, name: "ranker", type: "ml.g5.xlarge", count: 1 };
  fake.account.instances = [machine];
  assert.deepEqual(await listed(1), [], "its event tells who started it");
  Object.assign(fake.account, { instances: [], endpoints: [endpoint] });
  assert.deepEqual(await listed(2), ["gpu medium: A GPU machine runs: ranker, ml.g5.xlarge: $1.50 an hour"]);
  fake.account.endpoints.push({ ...endpoint, name: "ranker-2" });
  assert.deepEqual(await listed(3), [], "the first one still runs");
  setUp({ enabled: false });
  fake.account.endpoints = [];
  assert.deepEqual(await listed(4), []);
  fake.account.instances = [machine];
  assert.deepEqual(await listed(5), [`gpu medium: A GPU machine runs: training, ${GPU}: $1.52 an hour`]);
});

test("with the look at the account switched off a check only judges the bill", async () => {
  setUp({ enabled: false });
  fake.account = company(SCENES.flatMap(({ events }) => events), (day) => day >= "2026-12-20" ? [{ service: POLLY, usage: "EUC1-SynthesizeSpeech-Chars", region: HOME, usd: 0.02, quantity: 5_000 }] : []);
  const { regions } = await readAwsCosts(db, monitor(), false, NOW);
  assert.deepEqual(told(await watchUse(db, monitor(), regions, NOW)), ["new medium: New on the bill: Amazon Polly"]);
  assert.deepEqual([monitor().state.sources.databases, monitor().state.sources.guardduty], [undefined, undefined]);
  assert.equal(fake.requests.some((request) => request.service === "guardduty" || request.action === "LookupEvents" && request.body.LookupAttributes[0].AttributeKey !== "ReadOnly"), false);
});
