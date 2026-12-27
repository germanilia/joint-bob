// A small company's AWS account as it is at this moment, for the tests of the API and of the page, and to look at both.
// Its bills go back four months with a weekly rhythm and slow growth. In the last days a Glue job ran away for a day, the
// sandbox account began to use a region nobody used before, and today someone started a GPU machine. An hour ago somebody
// used Noam's session from another network to read secrets, make a user and open a port.
import type { DatabaseSync } from "node:sqlite";
import { DAY_MS, dayOf, dayStart, HOUR_MS } from "../src/aws-costs/days.js";
import { putEntry, readLive, saveSample } from "../src/aws-costs/store.js";
import { emptyAccount, type BillLine, type FakeAccount, type FakeEvent } from "./fake-aws.js";
import { emptyOrganization, type FakeCost, type FakeKey, type FakeOrganization } from "./fake-openai.js";

export const EC2 = "Amazon Elastic Compute Cloud - Compute", BEDROCK = "Claude Sonnet 5.6 (Amazon Bedrock Edition)", GLUE = "AWS Glue";
const EC2_OTHER = "EC2 - Other", RDS = "Amazon Relational Database Service", VPC = "Amazon Virtual Private Cloud", ELB = "Amazon Elastic Load Balancing", EKS = "Amazon Elastic Container Service for Kubernetes",
  ECS = "Amazon Elastic Container Service", S3 = "Amazon Simple Storage Service";
const HOME = "eu-central-1", US = "us-east-1", SANDBOX = "444455556666";
/** Of a day's use, from Sunday to Saturday. */
const WEEK = [0.5, 1, 1.07, 1.02, 1.05, 0.95, 0.56];
const GPU_USD_PER_HOUR = 1.516, GPU_STARTED_MS = 2.6 * HOUR_MS;

/** What a whole day costs. `ago` is how many days before today it is. */
function wholeDay(day: string, ago: number): BillLine[] {
  const busy = WEEK[new Date(dayStart(day)).getUTCDay()], grown = 1.06 - ago * 0.003;
  const line = (service: string, usage: string, quantity: number, price: number, team = "", more: Partial<BillLine> = {}): BillLine => ({ service, usage, region: HOME, quantity, usd: quantity * price, ...(team ? { tags: { team } } : {}), ...more });
  return [
    line(EC2, "EUC1-BoxUsage:m6i.large", 72, 0.115, "web"),
    line(EC2, "EUC1-BoxUsage:c7g.2xlarge", 24, 0.3322, "data"),
    line(EC2, "EUC1-BoxUsage:t3.medium", 24, 0.048, "platform"),
    line(EC2_OTHER, "EUC1-EBS:VolumeUsage.gp3", 1150 / 30, 0.0952, "platform", { unit: "GB-Mo" }),
    line(EC2_OTHER, "EUC1-NatGateway-Hours", 48, 0.052, "platform"),
    line(EC2_OTHER, "EUC1-NatGateway-Bytes", 95 * busy, 0.052, "platform", { unit: "GB" }),
    line(EC2_OTHER, "EUC1-DataTransfer-Regional-Bytes", 130 * busy, 0.01, "", { unit: "GB" }),
    line(RDS, "EUC1-Multi-AZUsage:db.r6g.large", 24, 0.54, "web"),
    line(RDS, "EUC1-InstanceUsage:db.t4g.medium", 24, 0.078, "data"),
    line(RDS, "EUC1-RDS:Multi-AZ-GP3-Storage", 400 / 30, 0.274, "web", { unit: "GB-Mo" }),
    line(RDS, "EUC1-RDS:GP3-Storage", 100 / 30, 0.137, "data", { unit: "GB-Mo" }),
    line(VPC, "EUC1-PublicIPv4:InUseAddress", 96, 0.005, "platform"),
    line(VPC, "EUC1-PublicIPv4:IdleAddress", 24, 0.005, "platform"),
    line(ELB, "EUC1-LoadBalancerUsage", 24, 0.027, "web"),
    line(ELB, "EUC1-LCUUsage", 74 * busy, 0.008, "web", { unit: "LCU-Hrs" }),
    line(EKS, "EUC1-AmazonEKS-Hours:perCluster", 24, 0.1, "platform"),
    line(ECS, "EUC1-Fargate-vCPU-Hours:perCPU", 72, 0.04656, "web"),
    line(ECS, "EUC1-Fargate-GB-Hours", 144, 0.00511, "web"),
    line(BEDROCK, "USE1-MP:USE1_InputTokenCount-Units", 4.1 * busy * grown, 3, "data", { region: US, unit: "Units" }),
    line(BEDROCK, "USE1-MP:USE1_OutputTokenCount-Units", 0.42 * busy * grown, 15, "data", { region: US, unit: "Units" }),
    line(S3, "EUC1-TimedStorage-ByteHrs", 118 * grown, 0.0245, "data", { unit: "GB-Mo" }),
    line("Amazon CloudFront", "EU-DataTransfer-Out-Bytes", 26 * busy, 0.085, "web", { region: "global", unit: "GB" }),
    line("AWS Lambda", "EUC1-Lambda-GB-Second", 52_000 * busy, 0.0000166667, "web", { unit: "Second" }),
    line("Amazon DynamoDB", "EUC1-WriteRequestUnits", 1_400_000 * busy, 7.63e-7, "web", { unit: "WriteRequestUnits" }),
    line("AmazonCloudWatch", "EUC1-DataProcessing-Bytes", 2.6 * busy, 0.63, "platform", { unit: "GB" }),
    line(GLUE, "EUC1-ETL-DPU-Hour", ago === 6 ? 118 : 2, 0.44, "data", { unit: "DPU-Hour" }),
    line(EC2, "EUC1-BoxUsage:t3.large", 24, 0.096, "", { account: SANDBOX }),
    ...(ago <= 4 ? [line(EC2, "APS2-BoxUsage:c6i.4xlarge", 24, 0.888, "", { region: "ap-southeast-2", account: SANDBOX })] : []),
    ...(day.endsWith("-01") ? [line("Tax", "NoUsageType", 0, 0, "", { region: "NoRegion", usd: 41.3 })] : []),
  ];
}

/** The bill as far as AWS has it: nothing of today yet, and part of yesterday. */
function billOf(day: string, today: string): BillLine[] {
  const ago = (dayStart(today) - dayStart(day)) / DAY_MS;
  if (ago <= 0 || ago > 125) return [];
  return ago > 1 ? wholeDay(day, ago) : wholeDay(day, ago).map((line) => ({ ...line, usd: line.usd * 0.4, quantity: line.quantity * 0.4 }));
}

/** How busy it is at a moment, next to an average weekday: quiet at night, and at the weekend. */
export function pace(at: number): number {
  const hour = at % DAY_MS / HOUR_MS;
  return (0.45 + 1.1 * Math.max(0, Math.sin((hour - 5) / 15 * Math.PI))) * WEEK[new Date(at).getUTCDay()];
}

/** What CloudWatch counts in an hour of an average weekday, and where. */
const METRICS: Record<string, [region: string, units: number]> = {
  "AWS/Bedrock|InputTokenCount": [US, 170_000], "AWS/Bedrock|OutputTokenCount": [US, 17_000], "AWS/Lambda|Duration": [HOME, 4_300_000], "AWS/NATGateway|BytesInFromSource": [HOME, 2.6e9], "AWS/NATGateway|BytesInFromDestination": [HOME, 1.4e9],
  "AWS/ApplicationELB|ConsumedLCUs": [HOME, 3.48], "AWS/DynamoDB|ConsumedWriteCapacityUnits": [HOME, 58_000], "AWS/Logs|IncomingBytes": [HOME, 1.1e8], "AWS/CloudFront|BytesDownloaded": [US, 1.1e9],
};

const GPU_MACHINE = { instanceId: "i-0f3e9a77c1d2b4e60", instanceType: "g5.2xlarge" };
const EVENTS: Array<[ago: number, name: string, source: string, user: string, role: string, resource: string, more?: Partial<FakeEvent>]> = [
  [GPU_STARTED_MS, "RunInstances", "ec2", "dana", "engineer", GPU_MACHINE.instanceId, { request: { instanceType: GPU_MACHINE.instanceType }, response: { instancesSet: { items: [GPU_MACHINE] } } }],
  [5 * HOUR_MS, "ModifyDBInstance", "rds", "ci-deploy", "terraform", "orders"], [7 * HOUR_MS, "UpdateService", "ecs", "ci-deploy", "terraform", "checkout"],
  [9 * HOUR_MS, "CreateFunction20150331", "lambda", "ci-deploy", "terraform", "resize-images"], [19 * HOUR_MS, "AllocateAddress", "ec2", "dana", "engineer", "eipalloc-0a11"], [21 * HOUR_MS, "StopInstances", "ec2", "noam", "engineer", "i-0b7d5e2f9a1c3d480"],
];
const events = (now: number): FakeEvent[] => EVENTS.map(([ago, name, source, user, role, resource, more], index) => ({ id: `event-${index + 1}`, at: now - ago, name, source, region: HOME, user, role, resources: [resource], ...more }));

/** What everyone has done for weeks, and what somebody did an hour ago with Noam's session. */
function habitsAndTheft(now: number): FakeEvent[] {
  const made = (id: string, ago: number, who: string, what: string, more: Partial<FakeEvent> = {}): FakeEvent => {
    const [role, user] = who.split(" / "), [source, name] = what.split(":");
    return { id, at: now - ago, name, source, region: HOME, user, role, ...more };
  };
  const minute = HOUR_MS / 60, noam = "engineer / noam", from = "185.220.101.4", secret = (name: string) => ({ request: { secretId: name } }), forUser = { from, region: US, request: { userName: "support-2" } };
  const everyPort = { groupId: "sg-0bastion", ipPermissions: { items: [{ ipProtocol: "tcp", fromPort: 22, toPort: 22, ipRanges: { items: [{ cidrIp: "0.0.0.0/0" }] } }] } };
  return [
    ...[4, 12, 25, 40].flatMap((days) => [made(`dana-${days}`, days * DAY_MS, "engineer / dana", "ec2:ModifyInstanceAttribute"), made(`noam-${days}`, days * DAY_MS, noam, "ec2:ModifyInstanceAttribute"), made(`ci-${days}`, days * DAY_MS, "terraform / ci-deploy", "ecs:UpdateService")]),
    ...[2, 26, 120, 480].map((hours) => made(`orders-${hours}`, hours * HOUR_MS, "orders-api / 5f3e9a77c1d2b4e60", "secretsmanager:GetSecretValue", secret("prod/orders"))),
    ...["prod/orders", "prod/payments", "prod/mail", "staging/admin", "github/token"].map((name, index) => made(`theft-${index}`, (80 - index) * minute, noam, "secretsmanager:GetSecretValue", { from, ...secret(name) })),
    ...["CreateUser", "CreateAccessKey", "CreateLoginProfile"].map((name, index) => made(`theft-${name}`, (70 - index) * minute, noam, `iam:${name}`, forUser)),
    made("theft-ssh", 60 * minute, noam, "ec2:AuthorizeSecurityGroupIngress", { from, request: everyPort }), made("rekognition", 3 * HOUR_MS, "engineer / dana", "rekognition:CreateCollection"),
  ];
}
/** What looks suspicious in this account, the way a check says it. */
export const SUSPICIOUS = [
  "address: engineer / noam acts from an unknown address, 185.220.101.4", "database: The database orders is used far more than ever: 160 connections at once",
  "gpu: engineer / dana started a GPU machine, g5.2xlarge: $1.52 an hour", "guardduty: The API GetSecretValue was called from a Tor exit node.",
  "identity: engineer / noam created 3 users, keys or passwords within an hour", "new: First use of rekognition: CreateCollection by engineer / dana", "public: engineer / noam opened SSH (22) to the whole internet in sg-0bastion", "secrets: engineer / noam read 5 secrets for the first time",
];
const guardDutyFinding = (at: string) => ({ id: "3ac5b1f0e2d4", type: "UnauthorizedAccess:IAMUser/TorIPCaller", title: "The API GetSecretValue was called from a Tor exit node.", description: "The API GetSecretValue was called from the IP address 185.220.101.4, which is a Tor exit node.", severity: 5, region: HOME, createdAt: at, updatedAt: at, resource: { accessKeyDetails: { userName: "noam" } },
  service: { eventFirstSeen: at, eventLastSeen: at, action: { awsApiCallAction: { remoteIpDetails: { ipAddressV4: "185.220.101.4" } } } } });

export function sampleAccount(now = Date.now()): FakeAccount {
  const today = dayOf(now), instance = (id: string, name: string, type: string, more = {}) => ({ region: HOME, id, name, type, ...more });
  return {
    ...emptyAccount(), arn: "arn:aws:iam::111122223333:user/joint-bob-costs", keys: { AKIASAMPLE: {}, ASIAROLE: { token: "role-token" } }, role: { name: "joint-bob", accessKeyId: "ASIAROLE", token: "role-token" },
    regions: [US, "us-west-2", "eu-west-1", HOME, "ap-southeast-2"], accountNames: { "111122223333": "Production", [SANDBOX]: "Sandbox" },
    instances: [
      ...["a", "b", "c"].map((zone) => instance(`i-0c4b1a9d8e7f6050${zone}`, `web-${zone}`, "m6i.large")), instance("i-0d9e8f7a6b5c4d3e2", "nightly-batch", "c7g.2xlarge"), instance("i-0e1f2a3b4c5d6e7f8", "bastion", "t3.medium"),
      instance("i-0f3e9a77c1d2b4e60", "training-gpu", "g5.2xlarge", { launched: new Date(now - GPU_STARTED_MS).toISOString() }), instance("i-0b7d5e2f9a1c3d480", "old-build", "c5.xlarge", { state: "stopped" }),
    ],
    volumes: [
      ...["a", "b", "c"].map((zone) => ({ region: HOME, id: `vol-0web${zone}`, type: "gp3", size: 100, name: `web-${zone}`, instance: `i-0c4b1a9d8e7f6050${zone}` })), { region: HOME, id: "vol-0batch", type: "gp3", size: 200, name: "nightly-batch", instance: "i-0d9e8f7a6b5c4d3e2" },
      { region: HOME, id: "vol-0build", type: "gp3", size: 150, name: "old-build", instance: "i-0b7d5e2f9a1c3d480" }, { region: HOME, id: "vol-0migration", type: "gp3", size: 500, name: "migration-2025" },
    ],
    addresses: [...["a", "b", "c"].map((zone, index) => ({ region: HOME, ip: `203.0.113.${index + 10}`, instance: `i-0c4b1a9d8e7f6050${zone}` })), { region: HOME, ip: "203.0.113.20", instance: "i-0e1f2a3b4c5d6e7f8" }, { region: HOME, ip: "203.0.113.44", allocation: "eipalloc-0a11" }],
    natGateways: [{ region: HOME, id: "nat-0aaa", name: "private-a" }, { region: HOME, id: "nat-0bbb", name: "private-b" }],
    databases: [{ region: HOME, name: "orders", type: "db.r6g.large", engine: "postgres", storage: 400, twoZones: true }, { region: HOME, name: "analytics", type: "db.t4g.medium", engine: "postgres", storage: 100 }],
    loadBalancers: [{ region: HOME, name: "public", type: "application" }], kubernetes: [{ region: HOME, name: "platform", version: "1.34" }],
    fargate: [{ region: HOME, cluster: "shop", service: "checkout", tasks: 3, cpu: 1, memory: 2 }],
    bill: (day) => billOf(day, today), forecast: (day) => wholeDay(day, (dayStart(today) - dayStart(day)) / DAY_MS).reduce((total, line) => total + line.usd, 0),
    anomalies: [{ AnomalyId: "aws-glue-1", AnomalyStartDate: new Date(now - 6 * DAY_MS).toISOString(), AnomalyEndDate: new Date(now - 6 * DAY_MS).toISOString(), DimensionValue: GLUE, RootCauses: [{ Service: GLUE, Region: HOME, UsageType: "EUC1-ETL-DPU-Hour" }], Impact: { TotalImpact: 51.04, TotalActualSpend: 51.92, TotalExpectedSpend: 0.88 } }],
    databaseUse: [{ region: HOME, name: "orders", metric: "AWS/RDS|DatabaseConnections", at: (hour) => hour > now - 2 * HOUR_MS ? 160 : Math.round(38 * pace(hour)) }], guardDuty: { [HOME]: [guardDutyFinding(new Date(now - 78 * 60_000).toISOString())] },
    events: [...events(now), ...habitsAndTheft(now)], metrics: (metric, region, at) => METRICS[metric]?.[0] === region ? METRICS[metric][1] * pace(at) : 0,
    prices: { "EUC1-BoxUsage:g5.2xlarge": GPU_USD_PER_HOUR }, tagged: ["a", "b", "c"].map((zone) => `arn:aws:ec2:${HOME}:111122223333:instance/i-0c4b1a9d8e7f6050${zone}`),
  };
}

/** The key somebody has who took the role in the second account. */
const TAKEN = { accessKeyId: "ASIABUILD", token: "build-token" };

/** A second account, for boards with several: the company builds its software there, on two machines with one disk. */
export function buildAccount(now = Date.now()): FakeAccount {
  const today = dayOf(now), lines = (part: number): BillLine[] => [
    { service: EC2, usage: "EUC1-BoxUsage:c7g.xlarge", region: HOME, usd: 48 * 0.1661 * part, quantity: 48 * part },
    { service: EC2_OTHER, usage: "EUC1-EBS:VolumeUsage.gp3", region: HOME, usd: 300 / 30 * 0.0952 * part, quantity: 300 / 30 * part, unit: "GB-Mo" },
  ];
  return {
    ...emptyAccount(), id: "777788889999", arn: "arn:aws:iam::777788889999:user/joint-bob-costs", keys: { AKIABUILD: {}, [TAKEN.accessKeyId]: { token: TAKEN.token } }, roles: [{ arn: "arn:aws:iam::777788889999:role/joint-bob", externalId: "costs-of-build", ...TAKEN }],
    regions: [US, HOME], accountNames: { "777788889999": "Build" }, instances: ["a", "b"].map((zone) => ({ region: HOME, id: `i-0b1a2c3d4e5f6070${zone}`, name: `build-${zone}`, type: "c7g.xlarge" })), volumes: [{ region: HOME, id: "vol-0cache", type: "gp3", size: 300, name: "build-cache", instance: "i-0b1a2c3d4e5f6070a" }],
    bill: (day) => { const ago = (dayStart(today) - dayStart(day)) / DAY_MS; return ago <= 0 || ago > 125 ? [] : lines(ago > 1 ? 1 : 0.4); }, prices: { "EUC1-BoxUsage:c7g.xlarge": 0.1661, "EUC1-EBS:VolumeUsage.gp3": 0.0952 },
  };
}

/** What each kind of token of the models costs, and how many of it an average weekday has. */
const MODELS: Record<string, Array<[token: string, usdPerMillion: number, millions: number]>> = {
  "gpt-6.3-astra-2026-09-01": [["input", 2, 14], ["input_cached", 0.2, 6], ["output", 10, 1.6]], "gpt-6.3-mini-2026-08-12": [["input", 0.25, 40], ["output", 1, 5]], "text-embedding-4-small": [["input", 0.02, 30]],
};
/** The admin key that Joint Bob has of the organization below. */
export const OPENAI_KEY = "sk-admin-joint-bob-0123456789";

/** An organization of OpenAI, for boards that have more than AWS: three models and web searches, in two projects, with keys of people and of programs. */
export function sampleOrganization(now = Date.now()): FakeOrganization {
  const key = (id: string, name: string, owner: string, more: Partial<FakeKey> = {}): FakeKey => ({ id: `key_${id}`, name, owner, value: `sk-proj-${id}-${id}4711`, createdAt: now - 90 * DAY_MS, ...more });
  const bill = (day: string): FakeCost[] => {
    const at = dayStart(day), part = Math.min(1, Math.max(0, (now - at) / DAY_MS)) * WEEK[new Date(at).getUTCDay()];
    if (!part || now - at > 125 * DAY_MS) return [];
    return [...Object.entries(MODELS).flatMap(([model, kinds]) => kinds.map(([token, price, millions]): FakeCost => ({ project: model.includes("mini") ? "proj_search" : "proj_checkout", usd: millions * price * part, item: `${model}, ${token}_tokens`, model, token, quantity: millions * 1000 * part, unit: "1000_tokens" }))),
      { project: "proj_search", usd: 9 * part, item: "web search", quantity: 900 * part, unit: "num_requests" }];
  };
  const use = (at: number): Record<string, Record<string, number>> => Object.fromEntries(Object.entries(MODELS).map(([model, kinds]) => {
    const { input, input_cached: cached = 0, output } = Object.fromEntries(kinds.map(([token, , millions]) => [token, millions * 1e6 / 1440 * pace(at)])) as Record<string, number>;
    return [model, { input_tokens: input + cached, input_cached_tokens: cached, ...(output ? { output_tokens: output } : {}) }];
  }));
  return { ...emptyOrganization(), bill, use, adminKeys: [key("own", "Joint Bob", "Alex", { value: OPENAI_KEY }), key("dana", "Dana's scripts", "Dana", { value: "sk-admin-dana-9876543210" })], projects: [
    { id: "proj_checkout", name: "Checkout assistant", keys: [key("checkout", "Production", "checkout-api"), key("noam", "Noam's laptop", "noam@example.test")] }, { id: "proj_search", name: "Search", keys: [key("search", "Search in production", "search-api")] },
  ] };
}

/** A week of readings of one account of a board before the first real one, at the level that one found, and what changed in that week. */
export function addHistory(db: DatabaseSync, id: string, now: number): void {
  db.prepare("DELETE FROM aws_cost_rates WHERE account_id=? AND assumed=1").run(id);
  const live = readLive(db, id)!, hourly = Array.from({ length: 5 * 24 }, (_, index) => now - 7 * DAY_MS + index * HOUR_MS), recent = Array.from({ length: 2 * 24 * 6 - 1 }, (_, index) => now - 2 * DAY_MS + index * 10 * 60_000);
  for (const at of [...hourly, ...recent]) {
    const services = Object.fromEntries(live.services.map((rate) => [rate.service, rate.steady + rate.running + rate.metered * pace(at) / pace(now) - (rate.service === EC2 && at < now - GPU_STARTED_MS ? GPU_USD_PER_HOUR : 0)]));
    saveSample(db, id, { at, hourly: Object.values(services).reduce((total, cost) => total + cost, 0), services });
  }
  const changes = [
    { ago: GPU_STARTED_MS, what: "started", name: "training-gpu", kind: "instance", service: EC2, detail: "g5.2xlarge, Linux/UNIX", before: 0, after: GPU_USD_PER_HOUR, actor: "engineer / dana" },
    { ago: 21 * HOUR_MS, what: "stopped", name: "old-build", kind: "instance", service: EC2, detail: "c5.xlarge, Linux/UNIX, stopped", before: 0.194, after: 0, actor: "engineer / noam" },
    { ago: 3 * DAY_MS, what: "changed", name: "checkout", kind: "fargate", service: ECS, detail: "3 tasks in shop, 3 vCPU, 6 GB", before: 0.1138, after: 0.1703, actor: "terraform / ci-deploy" },
  ];
  for (const { ago, what, before, after, actor, ...resource } of changes) putEntry(db, id, "change", `sample|${resource.name}`, now - ago, { id: `sample|${resource.name}`, at: now - ago, what, before, after, actor, resource: { ...resource, id: resource.name, region: HOME } });
}
