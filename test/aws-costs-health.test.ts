// The monitors that a person adds: what is wrong with a cluster, a service, a queue or any other resource is told once it has
// lasted, and ends by itself. What comes and goes while something scales is told nobody.
import assert from "node:assert/strict";
import test from "node:test";
import { MONITORS, monitorOf, numbersIn } from "../public/app/aws-costs-monitors.js";
import { conditionSchema, type Condition } from "../src/aws-costs/config.js";
import { tryAlert, tryMonitor } from "../src/server/aws-cost-try.js";
import { account, HOME, machine, MINUTE, NOW, rule, startBoard, type TestBoard } from "./aws-costs-board.js";
import { GROUP_TAG, type FakeAccount } from "./fake-aws.js";

const NODES = { "eks:cluster-name": "prod", "eks:nodegroup-name": "workers" };
const prices = { "EUC1-BoxUsage:m6i.large": 0.1, "EUC1-AmazonEKS-Hours:perCluster": 0.1, "EUC1-AmazonEKS-Hours:extendedSupport": 0.5, "EUC1-InstanceUsage:db.t4g.medium": 0.1, "EUC1-RDS:GP3-Storage": 0.1, "EUC1-NatGateway-Hours": 0.05, "EUC1-LoadBalancerUsage": 0.02, "EUC1-Fargate-vCPU-Hours:perCPU": 0.04, "EUC1-Fargate-GB-Hours": 0.004 };
type Metric = FakeAccount["databaseUse"][number];
/** What a metric of a resource has over time. */
const metric = (what: string, name: string, at: Metric["at"], region = HOME): Metric => ({ region, name, metric: what, at });
/** The same value from one time to another, and nothing wrong before and after. */
const during = (value: number, from: number, to = Infinity, else_ = 0) => (time: number): number => time >= from && time < to ? value : else_;

/** A monitor of a type: with some of its checks as they are at first, or with what it has at first. */
function health(type: string, checks?: string[], more: object = {}): Condition {
  const { checks: first, ...monitor } = monitorOf(type);
  return { ...monitor, checks: checks ? Object.fromEntries(checks.map((id) => [id, numbersIn(MONITORS[type].checks[id])])) : first, ...more };
}
const PROBLEMS = "Problems";
const told = (board: TestBoard): Array<[string, boolean]> => board.alerts(PROBLEMS).map(({ title, resolvedAt }) => [title, resolvedAt === null]);
async function readEvery(board: TestBoard, minutes: number, step = 5): Promise<void> { for (let passed = 0; passed < minutes; passed += step) await board.read(step * MINUTE); }

/** A cluster with so many machines in its only group of nodes. */
function cluster(machines: number, more: Partial<FakeAccount["kubernetes"][number]> = {}): FakeAccount {
  const shop = account({ prices, kubernetes: [{ region: HOME, name: "prod", version: "1.33", nodes: [{ name: "workers" }], ...more }], groups: [{ region: HOME, name: "eks-workers-1", min: 1, max: 10, tags: NODES }],
    kubernetesVersions: [{ version: "1.33", status: "STANDARD_SUPPORT", standardUntil: "2027-08-01", extendedUntil: "2028-08-01" }, { version: "1.31", status: "STANDARD_SUPPORT", standardUntil: "2026-12-05", extendedUntil: "2027-12-05" }, { version: "1.29", status: "EXTENDED_SUPPORT", standardUntil: "2025-03-23", extendedUntil: "2026-12-23" }] });
  nodes(shop, machines);
  return shop;
}
const nodes = (shop: FakeAccount, count: number): void => { shop.instances = Array.from({ length: count }, (_, index) => machine(`node${index}`, "m6i.large", { tags: { [GROUP_TAG]: "eks-workers-1", ...NODES } })); };

test("a cluster that grows and shrinks is told by nobody, and one that gets no machines is, with AWS's reason", async () => {
  const shop = cluster(2), [group] = shop.groups;
  // Pods wait for ten minutes while the first machines start, and later for as long as none comes.
  shop.databaseUse = [metric("AWS/EKS|scheduler_pending_pods_UNSCHEDULABLE", "prod", (time) => during(15, NOW, NOW + 10 * MINUTE)(time) + during(40, NOW + 60 * MINUTE, NOW + 100 * MINUTE)(time))];
  const board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("eks"))] });
  assert.deepEqual(board.view().monitors[board.settings().rules[0].id], { count: 1, names: ["prod"], problems: 0 });
  group.desired = 8;
  await readEvery(board, 10);
  nodes(shop, 8);
  await readEvery(board, 20);
  Object.assign(group, { desired: 1 });
  nodes(shop, 1);
  await readEvery(board, 30);
  assert.deepEqual(told(board), []);
  // Sixty minutes later it wants more, and AWS has none.
  Object.assign(group, { desired: 6, refusal: "You have requested more vCPU capacity than your current vCPU limit of 32 allows. Launching EC2 instance failed." });
  await readEvery(board, 10);
  assert.deepEqual(told(board), []);
  await readEvery(board, 15);
  assert.deepEqual(told(board).sort(), [["Pods in prod find no machine to run on", true], ["prod / workers wants 6 machines and has 1", true]]);
  const [short] = board.alerts(PROBLEMS).filter(({ title }) => title.includes("wants"));
  assert.deepEqual(short.text.split("\n"), ["AWS says: You have requested more vCPU capacity than your current vCPU limit of 32 allows. Launching EC2 instance failed.", "You asked to hear when a node group has fewer machines than it wants for 15 minutes. This is in eu-central-1."]);
  assert.equal(short.happenedAt, NOW + 65 * MINUTE, "since the first check that saw it");
  assert.equal(board.view().monitors[board.settings().rules[0].id]!.problems, 2);
  nodes(shop, 6);
  await readEvery(board, 45);
  assert.deepEqual(told(board).map(([, going]) => going), [false, false]);
  assert.equal(board.view().accounts[0].sources.health!.error, null);
});

test("what grows for an hour, and pods that wait a moment for each new machine, are well, and what stops growing is told", async () => {
  const shop = cluster(2), [group] = shop.groups, minuteOf = (time: number): number => Math.floor(time / MINUTE) % 5;
  // In every five minutes some pods wait for two of them, until none finds a machine any more.
  shop.databaseUse = [metric("AWS/EKS|scheduler_pending_pods_UNSCHEDULABLE", "prod", (time) => time >= NOW + 60 * MINUTE || minuteOf(time) < 2 ? 4 : 0)];
  const board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("eks"))] });
  group.desired = 40;
  for (let count = 4; count <= 26; count += 2) { nodes(shop, count); await board.read(5 * MINUTE); }
  assert.deepEqual(told(board), []);
  // One is taken back and comes again, which is no more than there was.
  for (const count of [25, 26, 25, 25]) { nodes(shop, count); await board.read(5 * MINUTE); }
  assert.deepEqual(told(board).sort(), [["Pods in prod find no machine to run on", true], ["prod / workers wants 40 machines and has 25", true]]);
});

test("what AWS reports about a cluster or its nodes is told after five minutes, and an old version costs what it costs", async () => {
  const shop = cluster(1, { version: "1.29" }), [prod] = shop.kubernetes;
  shop.kubernetes.push({ region: HOME, name: "staging", version: "1.31" }, { region: HOME, name: "own-upgrade", version: "1.29", support: "STANDARD" });
  const board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("eks", ["problem", "support"]))] }), titles = () => told(board).map(([title]) => title).sort();
  assert.deepEqual(titles(), ["Standard support of Kubernetes 1.31 ends on Dec 5, 2026, and the cluster staging runs it", "The cluster own-upgrade runs Kubernetes 1.29, which is out of standard support", "The cluster prod runs Kubernetes 1.29, which is out of standard support"]);
  assert.match(board.alerts(PROBLEMS).find(({ title }) => title.startsWith("The cluster prod"))!.text, /^AWS charges \$0\.50 an hour extra for that\. On Dec 23, 2026 AWS upgrades it by itself\.\nYou asked to hear when AWS charges extra/);
  assert.deepEqual(board.view().live!.resources.filter(({ kind }) => kind === "kubernetes-support").map(({ name, hourly }) => [name, hourly]), [["prod", 0.5]]);
  prod.issues = ["The security group sg-1 of this cluster was deleted."];
  prod.nodes![0].issues = ["Subnet subnet-1 has no free addresses."];
  await board.read(MINUTE);
  await board.read(3 * MINUTE);
  assert.equal(titles().length, 3);
  await readEvery(board, 10);
  assert.deepEqual(board.alerts(PROBLEMS).filter(({ title }) => title.startsWith("AWS reports")).map(({ title, text }) => [title, text.split("\n")[0]]).sort(), [["AWS reports a problem with the cluster prod", "The security group sg-1 of this cluster was deleted."], ["AWS reports a problem with the nodes prod / workers", "Subnet subnet-1 has no free addresses."]]);
});

test("without a cluster nothing is asked, and with a right missing the rest is still read", async () => {
  const shop = account({ prices, instances: [machine("other", "m6i.large")] }), monitor = rule(PROBLEMS, health("eks", ["pending", "problem", "support", "short"])), board = await startBoard(NOW, [shop], { rules: [monitor] }), { id, ...content } = monitor;
  assert.deepEqual(board.view().monitors[id], { count: 0, names: [], problems: 0 });
  assert.deepEqual(await tryMonitor(board.db, board.saved(), content), [{ account: board.ids[0], count: 0, names: [], problems: [], error: null }]);
  assert.equal(JSON.stringify(board.fake.requests).includes("scheduler_pending"), false);
  const { groups, kubernetes, kubernetesVersions } = cluster(1, { version: "1.29", issues: ["It is broken."] });
  Object.assign(shop, { groups, kubernetes, kubernetesVersions });
  board.fake.refused.add("eks:/cluster-versions?includeAll=true");
  await readEvery(board, 10);
  const { monitors, live, accounts: [{ sources }] } = board.view();
  assert.deepEqual([monitors[id], live!.resources.filter(({ kind }) => kind.startsWith("kubernetes")).map(({ name }) => name)], [{ count: 1, names: ["prod"], problems: 1 }, ["prod"]]);
  assert.match(sources.health!.error!, /^One region could not be read\. eu-central-1: User: .* is not authorized to perform: eks:\/cluster-versions/);
  assert.match(sources.resources!.error!, /EKS extended support/);
  board.fake.refused.clear();
  await board.read(5 * MINUTE);
  assert.deepEqual(board.view().monitors[id], { count: 1, names: ["prod"], problems: 2 });
  // What was told goes on while the same list cannot be read again.
  board.fake.refused.add("eks:/cluster-versions?includeAll=true");
  await board.read(5 * MINUTE);
  assert.deepEqual([board.view().monitors[id]!.problems, told(board).map(([, going]) => going)], [2, [true, true]]);
});

test("a service of ECS that gets no tasks, whose tasks keep stopping or whose deployment fails is told, and one that scales is not", async () => {
  const service = (name: string, more: object = {}) => ({ region: HOME, cluster: "main", service: name, tasks: 2, cpu: 1, memory: 2, ...more });
  const shop = account({ prices, fargate: [service("web", { scales: { min: 1, max: 10 } }), service("api"), service("jobs"), service("mail")] }), [web, api, jobs, mail] = shop.fargate;
  const board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("services"))] });
  assert.deepEqual(board.view().monitors[board.settings().rules[0].id]!.names, ["main / api", "main / jobs", "main / mail", "main / web"]);
  // Five minutes for new tasks is nothing.
  web.wants = 9;
  await readEvery(board, 5);
  Object.assign(web, { tasks: 9, events: ["(service web) has reached a steady state."] });
  await readEvery(board, 20);
  assert.deepEqual(told(board), []);
  Object.assign(api, { tasks: 1, wants: 3, events: ["(service api) was unable to place a task. Reason: Capacity is unavailable at this time.", "(service api) has reached a steady state."] });
  jobs.events = ["(service jobs) is unable to consistently start tasks successfully.", "(service jobs) has started 1 tasks: (task 7)."];
  mail.failure = "ECS deployment circuit breaker: tasks failed to start.";
  await board.read(MINUTE);
  assert.deepEqual(board.alerts(PROBLEMS).map(({ title, text }) => [title, text.split("\n")[0]]).sort(), [["A deployment of the service main / mail failed", "AWS says: ECS deployment circuit breaker: tasks failed to start."], ["Tasks of the service main / jobs keep stopping", "AWS says: (service jobs) is unable to consistently start tasks successfully."]]);
  await readEvery(board, 10);
  assert.deepEqual(board.alerts(PROBLEMS)[0].text.split("\n")[0], "AWS says: (service api) was unable to place a task. Reason: Capacity is unavailable at this time.");
  assert.equal(board.alerts(PROBLEMS)[0].title, "main / api wants 3 tasks and has 1");
  jobs.events.unshift("(service jobs) has reached a steady state.");
  delete mail.failure;
  api.tasks = 3;
  await board.read(MINUTE);
  assert.ok(told(board).every(([, going]) => !going));
});

test("each number of CloudWatch is told once it has been over its limit for the whole time, in people's words", async () => {
  const start = NOW + 30 * MINUTE, target = "app/shop/50dc6c495c0c9188|targetgroup/web/73e2d6bc24d8a067", workflow = "arn:aws:states:eu-central-1:111122223333:stateMachine:orders";
  const shop = account({ prices, instances: [machine("web", "m6i.large"), machine("runner", "m6i.large", { tags: { [GROUP_TAG]: "ci" } })], groups: [{ region: HOME, name: "ci", min: 0, max: 5 }], databases: [{ region: HOME, name: "orders", type: "db.t4g.medium", engine: "postgres", storage: 100 }], natGateways: [{ region: HOME, id: "nat-1", name: "way out" }], databaseUse: [
    metric("AWS/EC2|StatusCheckFailed", "i-0web", during(1, start)), metric("AWS/EC2|StatusCheckFailed", "i-0runner", during(1, start)),
    metric("AWS/RDS|FreeStorageSpace", "orders", during(2.5 * 2 ** 30, start, Infinity, 40 * 2 ** 30)), metric("AWS/RDS|CPUUtilization", "orders", during(97.25, start, Infinity, 20)),
    metric("AWS/Lambda|Errors", "checkout", during(1, start)), metric("AWS/Lambda|Invocations", "checkout", during(4, start, Infinity, 5)), metric("AWS/Lambda|Errors", "seldom", during(1, start, start + 5 * MINUTE)), metric("AWS/Lambda|Invocations", "seldom", during(1, start, start + 5 * MINUTE)),
    metric("AWS/ApplicationELB|UnHealthyHostCount", target, during(2, start)), metric("AWS/ApplicationELB|HealthyHostCount", target, during(0, start, Infinity, 2)),
    metric("AWS/SQS|ApproximateAgeOfOldestMessage", "mails", during(75 * 60, start)), metric("AWS/NATGateway|ErrorPortAllocation", "nat-1", during(9, start)), metric("AWS/States|ExecutionsFailed", workflow, during(1, start, start + 5 * MINUTE)),
    metric("AWS/ES|FreeStorageSpace", "111122223333|logs", during(1024, start, Infinity, 90 * 1024)),
  ] });
  const types = ["machines", "databases", "functions", "balancers", "queues", "gateways", "workflows", "search"], board = await startBoard(NOW, [shop], { rules: types.map((type) => rule(PROBLEMS, health(type))) });
  await readEvery(board, 30);
  assert.deepEqual(told(board), []);
  await readEvery(board, 45);
  assert.deepEqual(told(board).map(([title]) => title).sort(), ["CPU of the database orders: 97.3%", "Failed calls of checkout: 11.1%", "Failed runs of orders within an hour: 1", "Free space of the database orders: 2.5 GB", "Free space of the domain logs: 1 GB", "No target of shop / web is healthy", "Targets of shop / web that fail their health check: 2", "The NAT gateway way out has no port left", "The machine web fails AWS's checks", "The oldest message in mails waits 75 minutes"].sort());
});

test("what was told goes on around its limit and ends when it is clearly over, and a number that comes late ends nothing", async () => {
  const start = NOW - 70 * MINUTE;
  const shop = account({ prices, databases: [{ region: HOME, name: "orders", type: "db.t4g.medium", engine: "postgres", storage: 100 }], databaseUse: [
    // Above the limit for 40 minutes, then around it, then quiet.
    metric("AWS/RDS|CPUUtilization", "orders", (time) => time < NOW + 10 * MINUTE ? 95 : time < NOW + 60 * MINUTE ? 88 + Math.floor(time / (5 * MINUTE)) % 2 * 6 : 20),
    // Every fifth call fails, and from a time on none.
    metric("AWS/Lambda|Errors", "checkout", during(20, start, NOW)), metric("AWS/Lambda|Invocations", "checkout", () => 100),
    // The newest numbers are missing.
    metric("AWS/NATGateway|ErrorPortAllocation", "nat-1", (time) => time > NOW + 10 * MINUTE && time < NOW + 25 * MINUTE ? undefined : during(5, start, NOW + 40 * MINUTE)(time)),
  ], natGateways: [{ region: HOME, id: "nat-1" }] });
  const board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("databases")), rule(PROBLEMS, health("functions")), rule(PROBLEMS, health("gateways"))] }), going = (): string[] => told(board).filter(([, isOpen]) => isOpen).map(([title]) => title).sort();
  const CPU = "CPU of the database orders: 95%", CALLS = "Failed calls of checkout: 20%", PORTS = "The NAT gateway nat-1 has no port left";
  assert.deepEqual(going(), [CPU, CALLS, PORTS], "it was so before anybody looked, so nobody waits");
  await readEvery(board, 25);
  assert.deepEqual(going(), [CPU, CALLS, PORTS]);
  await readEvery(board, 30);
  assert.deepEqual(going(), [CPU, PORTS], "no more than a twentieth of the last hour's calls failed");
  await readEvery(board, 10);
  assert.deepEqual(going(), [CPU]);
  await readEvery(board, 35);
  assert.deepEqual(going(), []);
  assert.equal(told(board).length, 3, "each of them once");
});

test("a metric that somebody names is watched for each value of its dimensions, over a limit or below it", async () => {
  const start = NOW + 10 * MINUTE, own = (more: object): Condition => conditionSchema.parse({ kind: "metric", namespace: "Shop/Checkout", by: [], stat: "Maximum", above: true, limit: 100, minutes: 15, ...more });
  const shop = account({ prices, instances: [machine("web", "m6i.large")], databaseUse: [
    metric("Shop/Checkout|Orders paid", "Orders paid", during(0, start, Infinity, 3)),
    metric("Shop/Checkout|QueueLength", "mails|eu", during(1234.5, start)), metric("Shop/Checkout|QueueLength", "mails-test|eu", during(900, start)), metric("Shop/Checkout|QueueLength", "photos|us", during(900, start)), metric("Shop/Checkout|QueueLength", "photos|eu", during(70, start)),
  ] });
  const length = rule(PROBLEMS, own({ metric: "QueueLength", by: ["Queue", "Zone"], except: ["mails-test"] })), board = await startBoard(NOW, [shop], { rules: [length, rule(PROBLEMS, own({ metric: "Orders paid", stat: "Sum", above: false, limit: 1, minutes: 30 }))] });
  assert.deepEqual(board.settings().rules.map(({ id }) => board.view().monitors[id]), [{ count: 3, names: ["mails / eu", "photos / eu", "photos / us"], problems: 0 }, { count: 1, names: ["Orders paid"], problems: 0 }]);
  const [{ body }] = board.fake.requests.filter(({ action, region }) => action === "GetMetricData" && region === HOME).filter(({ body: { MetricDataQueries } }) => MetricDataQueries.some(({ Expression = "" }) => Expression.includes("QueueLength")));
  assert.deepEqual(body.MetricDataQueries.map(({ Expression, Label }: { Expression: string; Label: string }) => [Expression, Label]), [
    [`SEARCH('{Shop/Checkout,Queue,Zone} MetricName="QueueLength"', 'Maximum', 300)`, "${PROP('Dim.Queue')}|${PROP('Dim.Zone')}"], [`SEARCH('{Shop/Checkout} MetricName="Orders paid"', 'Sum', 300)`, "Orders paid"]]);
  await readEvery(board, 50);
  assert.deepEqual(told(board).map(([title]) => title).sort(), ["Orders paid: 0", "QueueLength of mails / eu: 1,235", "QueueLength of photos / us: 900"]);
  assert.match(board.alerts(PROBLEMS).find(({ title }) => title.startsWith("Orders"))!.text, /^You asked to hear when the sum of Orders paid \(Shop\/Checkout\) is below 1 within 30 minutes\. This is in eu-central-1\.$/);
});

test("somebody can leave out a resource, one thing about all of them, or change when it is told, and sees that at once", async () => {
  const shop = account({ prices, instances: [machine("web", "m6i.large")], databaseUse: ["mails", "photos", "orders"].flatMap((name) => [metric("AWS/SQS|ApproximateAgeOfOldestMessage", name, () => 7200), metric("AWS/SQS|ApproximateNumberOfMessagesVisible", name, () => 5000)]) });
  const queues = rule(PROBLEMS, health("queues", ["age", "waiting"])), board = await startBoard(NOW, [shop], { rules: [queues] }), going = (): string[] => told(board).filter(([, isOpen]) => isOpen).map(([title]) => title).sort();
  const titles = new Map(board.alerts(PROBLEMS).map(({ id, title }) => [id, title]));
  assert.equal(titles.size, 6);
  const wants = async (condition: Condition): Promise<{ tried: Array<[string, boolean | null]>; going: string[] }> => {
    const tried = await tryAlert(board.db, board.saved(), queues.id, { ...queues, condition });
    await board.save({ rules: [{ ...queues, condition }] });
    return { tried: tried.map(({ id, comes }): [string, boolean | null] => [titles.get(id)!, comes]).sort(), going: going() };
  };
  const AGE = (name: string) => `The oldest message in ${name} waits 120 minutes`, WAITING = (name: string) => `Messages waiting in ${name}: 5,000`;
  assert.deepEqual(await wants(health("queues", ["age", "waiting"], { except: ["photos"] })), { tried: [[WAITING("mails"), true], [WAITING("orders"), true], [WAITING("photos"), false], [AGE("mails"), true], [AGE("orders"), true], [AGE("photos"), false]], going: [WAITING("mails"), WAITING("orders"), AGE("mails"), AGE("orders")] });
  assert.deepEqual((await wants(health("queues", ["age"], { except: ["photos"] }))).going, [AGE("mails"), AGE("orders")]);
  assert.deepEqual((await wants(health("queues", ["age"], { names: ["mail"] }))).going, [AGE("mails")]);
  // What was measured then is not kept, so nobody knows whether it would have come with another limit.
  const { type, names } = queues.condition as Extract<Condition, { kind: "health" }>, other = await wants({ kind: "health", type, names, checks: { age: { limit: 180 } } });
  assert.deepEqual([other.tried.filter(([title]) => title === AGE("mails")).map(([, comes]) => comes), other.going], [[null], []]);
});

test("a region that does not answer keeps what was told, and CloudWatch is asked every five minutes for no more than it takes", async () => {
  const shop = account({ prices, instances: [machine("web", "m6i.large")], databaseUse: [metric("AWS/SQS|ApproximateAgeOfOldestMessage", "mails", (time) => time < NOW ? 7200 : 0)] }), board = await startBoard(NOW, [shop], { rules: [rule(PROBLEMS, health("queues"))] });
  const asked = (): number => board.fake.requests.filter(({ action, region, body }) => action === "GetMetricData" && region === HOME && body.MetricDataQueries.some(({ Expression = "" }) => Expression.includes("AWS/SQS"))).length, paid = () => board.view().accounts[0].paid.metrics;
  assert.deepEqual([asked(), told(board)], [1, [["The oldest message in mails waits 120 minutes", true]]]);
  board.fake.refused.add(`monitoring:GetMetricData in ${HOME}`);
  await readEvery(board, 20);
  assert.deepEqual(told(board).map(([, isOpen]) => isOpen), [true]);
  assert.match(board.view().accounts[0].sources.health!.error!, /^One region could not be read\. eu-central-1: .*monitoring:GetMetricData/);
  board.fake.refused.clear();
  const before = asked(), cost = paid();
  await readEvery(board, 10, 1);
  assert.deepEqual([asked() - before, paid() - cost], [2, 2], "ten checks, two readings of one metric");
  assert.deepEqual([told(board).map(([, isOpen]) => isOpen), board.view().accounts[0].sources.health!.error], [[false], null]);
});

test("of an account of which only what has a tag is the project's, nothing else is watched", async () => {
  const shop = account({ prices, instances: [machine("web", "m6i.large")], tagged: ["arn:aws:sqs:eu-central-1:111122223333:mails", "arn:aws:ec2:eu-central-1:111122223333:instance/i-0web"], groups: [{ region: HOME, name: "ours", min: 1, max: 4, desired: 3, tags: { project: "shop" } }, { region: HOME, name: "theirs", min: 1, max: 4, desired: 3 }],
    databaseUse: ["mails", "their-mails"].map((name) => metric("AWS/SQS|ApproximateAgeOfOldestMessage", name, () => 7200)) });
  const board = await startBoard(NOW, [shop], { of: { tag: { key: "project", values: ["shop"] } }, rules: [rule(PROBLEMS, health("queues")), rule(PROBLEMS, health("groups"))] });
  await readEvery(board, 15);
  assert.deepEqual(told(board).map(([title]) => title).sort(), ["The oldest message in mails waits 120 minutes", "ours wants 3 machines and has 0"]);
  assert.deepEqual(board.settings().rules.map(({ id }) => board.view().monitors[id]!.names), [["mails"], ["ours"]]);
});

test("a monitor of nothing, and names that could end CloudWatch's search, are refused", () => {
  const refused = (condition: object): string => conditionSchema.safeParse(condition).error?.issues[0].message ?? "";
  for (const condition of [{ type: "spaceships", checks: { problem: {} } }, { type: "constructor", checks: { problem: {} } }, { type: "eks", checks: {} }, { type: "eks", checks: { warp: {} } }]) assert.equal(refused({ kind: "health", ...condition }), "Choose what to watch, and at least one thing to look for");
  const named = { kind: "metric", namespace: "Shop", metric: "Orders", by: [], stat: "Sum", above: true, limit: 1, minutes: 5 };
  assert.equal(refused(named), "");
  for (const part of [{ namespace: "Shop} OR {AWS/EC2" }, { metric: "Orders\"', 'Sum', 60) + SEARCH('" }, { by: ["Queue'"] }]) assert.match(refused({ ...named, ...part }), /^CloudWatch's names have/);
  for (const type of Object.keys(MONITORS)) assert.equal(refused(monitorOf(type)), "", type);
});
