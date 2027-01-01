// What scales by itself: a group of machines, the nodes of a cluster and a service of ECS go up and down without a word, and what
// goes beyond their limits is told.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { ensureAwsCostSchema, readLive, readSamples } from "../src/aws-costs/store.js";
import { tryAlert } from "../src/server/aws-cost-try.js";
import { readHistoryNow } from "../src/server/aws-cost-watch.js";
import { EC2 } from "./aws-costs-sample.js";
import { account, DAY, HOME, HOUR, machine, MINUTE, NOW, rule, SECOND, startBoard, type TestBoard } from "./aws-costs-board.js";
import { GROUP_TAG, type FakeAccount } from "./fake-aws.js";

const RULES = () => [rule("Costs jump", { kind: "spike", usdPerHour: 0.5, percent: 20, minutes: 15 }), rule("Unusual spending", { kind: "anomaly", minUsd: 1 }), rule("Something starts", { kind: "resource", text: "", minUsdPerHour: 0 }), rule("Something suspicious", { kind: "suspicion", kinds: [], severity: "low" })];
const prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:m6i.xlarge": 2, "EUC1-BoxUsage:t3.large": 0.5, "EUC1-BoxUsage:g6.2xlarge": 3, "EUC1-BoxUsage:p5.48xlarge": 60, "EUC1-EBS:VolumeUsage.gp3": 0.073, "EUC1-PublicIPv4:InUseAddress": 0.005, "EUC1-Fargate-vCPU-Hours:perCPU": 0.4, "EUC1-Fargate-GB-Hours": 0.1 };
const web = machine("web", "m6i.large");

/** Gives a group so many machines, each with a disk and an address. Those it had stay, as in AWS. */
function scale(owner: FakeAccount, group: string, count: number, { type = "t3.large", tags = { [GROUP_TAG]: group } as Record<string, string> } = {}): void {
  const isIn = ({ tags: its }: { tags?: Record<string, string> }): boolean => JSON.stringify(its) === JSON.stringify(tags), kept = owner.instances.filter(isIn).slice(0, count), started = owner.instances.length + Math.round(Math.random() * 1e9);
  const machines = [...kept, ...Array.from({ length: count - kept.length }, (_, index) => machine(`${started + index}`, type, { name: undefined, tags }))], gone = owner.instances.filter((item) => isIn(item) && !machines.includes(item)).map(({ id }) => id);
  owner.instances = [...owner.instances.filter((item) => !isIn(item)), ...machines];
  owner.volumes = [...owner.volumes.filter(({ instance }) => !gone.includes(instance!)), ...machines.filter((item) => !kept.includes(item)).map(({ id }) => ({ region: HOME, id: `vol-${id}`, type: "gp3", size: 100, instance: id }))];
  owner.addresses = [...owner.addresses.filter(({ instance }) => !gone.includes(instance!)), ...machines.filter((item) => !kept.includes(item)).map(({ id }) => ({ region: HOME, ip: `10.${id.slice(3)}`, instance: id }))];
}
const told = ({ alerts }: TestBoard): string[] => RULES().flatMap(({ name }) => alerts(name).map(({ title }) => `${name}: ${title}`));
const listed = ({ view }: TestBoard) => view().live!.resources.map(({ name, kind, detail, hourly }) => [name, kind, detail, Number(hourly!.toFixed(3))]);

/** Somebody or something starts machines or takes them away, and Joint Bob reads that and then the lists. */
async function happens({ fake, view, ids: [id] }: TestBoard, name: "RunInstances" | "TerminateInstances", who: { role?: string; user: string }, machines: FakeAccount["instances"]): Promise<void> {
  mock.timers.tick(MINUTE);
  const at = Date.now(), instancesSet = { items: machines.map((item) => ({ instanceId: item.id })) }, [{ type: instanceType, tags = {} }] = machines;
  fake.happen({ id: `${name} ${at}`, at, name, source: "ec2", region: HOME, ...who, ...(name === "RunInstances" ? { request: { instanceType, tagSpecificationSet: { items: [{ resourceType: "instance", tags: Object.entries(tags).map(([key, value]) => ({ key, value })) }] } }, response: { instancesSet } } : { request: { instancesSet } }) });
  await readHistoryNow(id, false);
  while (view().live!.at !== at) await wait(10);
}

test("a group that goes from one machine to fifteen and back within its limits is told by nobody, and is one line on the page", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }] });
  scale(shop, "ci-runner", 1);
  const board = await startBoard(NOW, [shop], { rules: RULES() }), { read, view, db, ids: [id] } = board;
  assert.deepEqual(listed(board), [["web", "instance", "m6i.large, Linux/UNIX", 1], ["ci-runner", "machines", "1 × t3.large, between 1 and 20", 0.515]]);
  scale(shop, "ci-runner", 15);
  await read(30 * SECOND);
  assert.deepEqual(listed(board), [["ci-runner", "machines", "15 × t3.large, between 1 and 20", 7.725], ["web", "instance", "m6i.large, Linux/UNIX", 1]]);
  for (let hour = 0; hour < 5; hour += 1) await read(HOUR);
  scale(shop, "ci-runner", 2);
  await read(MINUTE);
  assert.deepEqual(told(board), []);
  assert.deepEqual(view().anomalies, []);
  assert.deepEqual(view().changes.map(({ resource, what, group, before, after }) => [resource.name, resource.kind, resource.detail, what, group?.id, before, Number(after!.toFixed(3))]), [["ci-runner", "machines", "14 started, 13 stopped", "changed", "group/ci-runner", 0, 0.515]]);
  assert.equal(readLive(db, id)!.services.find(({ service }) => service === EC2)!.scaled, 1, "two machines of it");
  assert.equal(view().accounts[0].sources.scaling?.error, null);
});

test("a machine beside a group that grows is told, with what it costs by itself", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }] });
  scale(shop, "ci-runner", 1);
  const board = await startBoard(NOW, [shop], { rules: RULES() });
  scale(shop, "ci-runner", 15);
  shop.instances.push(machine("experiment", "m6i.xlarge"));
  await board.read(MINUTE);
  assert.deepEqual(told(board), ["Costs jump: Costs jumped to $10.73 an hour", "Something starts: experiment started: +$2.00 an hour"]);
  assert.deepEqual(board.alerts("Costs jump")[0].text.split("\n"), ["+$2.00 an hour within a minute, which is $48.00 more a day. What scales by itself within its limits is not counted in that.", `What grew: ${EC2} +$2.00.`, "• experiment (m6i.xlarge, Linux/UNIX) in eu-central-1 started: +$2.00 an hour"]);
  // Another limit is tried on the same amount.
  const [{ id, ...jump }] = board.settings().rules, comes = async (usdPerHour: number) => (await tryAlert(board.db, board.saved(), id, { ...jump, condition: { ...jump.condition, usdPerHour } as typeof jump.condition })).map((alert) => alert.comes);
  assert.deepEqual([await comes(1.9), await comes(3)], [[true], [false]]);
});

test("limits that somebody raised, a far dearer machine and a new group are told, and are usual after two days", async () => {
  const raised = account({ instances: [web], prices, groups: [{ region: HOME, name: "workers", min: 1, max: 2 }] });
  scale(raised, "workers", 2);
  const board = await startBoard(NOW, [raised], { rules: RULES() }), jumps = () => board.alerts("Costs jump").map(({ title, text }) => `${title}: ${text.split(" an hour")[0]}`);
  raised.groups[0].max = 30;
  scale(raised, "workers", 30);
  await board.read(MINUTE);
  // Three machines are what the limits before allow for a while.
  assert.deepEqual(jumps(), ["Costs jumped to $16.45 an hour: +$13.91"]);
  scale(raised, "workers", 2);
  for (const _day of [1, 2]) await board.read(DAY);
  scale(raised, "workers", 30);
  await board.read(MINUTE);
  assert.equal(jumps().length, 1, "by then it is what its owner wants");

  const dearer = account({ instances: [web], prices, groups: [{ region: HOME, name: "workers", min: 1, max: 5 }] });
  scale(dearer, "workers", 1);
  const other = await startBoard(NOW, [dearer], { rules: RULES() });
  scale(dearer, "workers", 0);
  scale(dearer, "workers", 1, { type: "p5.48xlarge" });
  await other.read(MINUTE);
  const [, { id }] = dearer.instances;
  assert.deepEqual(told(other).filter((title) => title.includes("$6")), ["Costs jump: Costs jumped to $61.02 an hour", `Something starts: ${id} started: +$60.00 an hour`, `Something suspicious: A GPU machine runs: ${id}, p5.48xlarge: $60.00 an hour`]);

  const added = account({ instances: [web], prices });
  const third = await startBoard(NOW, [added], { rules: RULES() });
  added.groups.push({ region: HOME, name: "new-ones", min: 0, max: 10 });
  scale(added, "new-ones", 4);
  await third.read(MINUTE);
  assert.equal(third.alerts("Costs jump").length, 1);
  assert.equal(third.alerts("Something starts").filter(({ title }) => title.includes("+$0.50")).length, 4);
  for (const _day of [1, 2]) await third.read(DAY);
  const before = told(third).length;
  scale(added, "new-ones", 10);
  await third.read(MINUTE);
  assert.equal(told(third).length, before);
});

test("what had other limits at night, and one that had nothing running for days, are still usual", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "office", min: 2, max: 20 }, { region: HOME, name: "nightly", min: 0, max: 10 }] });
  scale(shop, "office", 10);
  scale(shop, "nightly", 5);
  const board = await startBoard(NOW, [shop], { rules: RULES() });
  shop.groups[0].max = 2;
  scale(shop, "office", 2);
  scale(shop, "nightly", 0);
  for (const _day of [1, 2, 3, 4, 5]) await board.read(DAY);
  assert.deepEqual(listed(board).map(([name]) => name), ["office", "web"]);
  shop.groups[0].max = 20;
  scale(shop, "office", 20);
  scale(shop, "nightly", 10);
  await board.read(MINUTE);
  assert.deepEqual(told(board), []);
});

test("nodes are called by their cluster, and a pool whose limits nobody can read may double", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "eks-workers-7ac1", min: 1, max: 6 }] }), workers = { [GROUP_TAG]: "eks-workers-7ac1", "eks:cluster-name": "shop", "eks:nodegroup-name": "workers", "aws:eks:cluster-name": "shop" };
  const karpenter = { "karpenter.sh/nodepool": "default", "aws:eks:cluster-name": "shop" }, auto = { "eks:kubernetes-node-pool-name": "general-purpose", "eks:eks-cluster-name": "lab" };
  scale(shop, "", 1, { tags: workers });
  scale(shop, "", 3, { tags: karpenter });
  scale(shop, "", 1, { tags: auto });
  const board = await startBoard(NOW, [shop], { rules: RULES() }), names = () => listed(board).map(([name, kind, detail]) => `${name} | ${kind} | ${detail}`).sort();
  assert.deepEqual(names(), ["lab / general-purpose | pool | 1 × t3.large", "shop / default | pool | 3 × t3.large", "shop / workers | nodes | 1 × t3.large, between 1 and 6", "web | instance | m6i.large, Linux/UNIX"]);
  scale(shop, "", 6, { tags: workers });
  scale(shop, "", 6, { tags: karpenter });
  await board.read(MINUTE);
  assert.deepEqual(told(board), []);
  scale(shop, "", 9, { tags: karpenter });
  await board.read(MINUTE);
  assert.deepEqual(told(board).filter((title) => title.startsWith("Costs")), ["Costs jump: Costs jumped to $9.24 an hour"]);
  assert.match(board.alerts("Costs jump")[0].text, /^\+\$1\.5\d an hour within/, "only what is more than twice as much");
});

test("a service of ECS scales, and runs the tasks of two versions beside each other, within its limits", async () => {
  const shop = account({ instances: [web], prices, fargate: [{ region: HOME, cluster: "main", service: "checkout", tasks: 2, cpu: 1, memory: 1, scales: { min: 2, max: 10 } }, { region: HOME, cluster: "main", service: "mailer", tasks: 1, cpu: 1, memory: 1 }] }), [checkout, mailer] = shop.fargate;
  const board = await startBoard(NOW, [shop], { rules: RULES() });
  assert.deepEqual(listed(board).map(([name, kind, detail]) => [name, kind, detail]), [["web", "instance", "m6i.large, Linux/UNIX"], ["checkout", "fargate", "2 tasks in main, 2 vCPU, 2 GB, between 2 and 10"], ["mailer", "fargate", "1 task in main, 1 vCPU, 1 GB"]]);
  for (const [tasks, others] of [[10, 1], [20, 2], [3, 1]]) {
    Object.assign(checkout, { tasks });
    Object.assign(mailer, { tasks: others });
    await board.read(MINUTE);
  }
  assert.deepEqual(told(board), []);
  assert.deepEqual(board.view().changes.map(({ resource: { name, detail } }) => [name, detail]).sort(), [["checkout", "3 changes of size"], ["mailer", "2 changes of size"]]);
  mailer.tasks = 9;
  await board.read(MINUTE);
  assert.match(board.alerts("Costs jump")[0].text, /^\+\$3\.50 an hour within .*\nWhat grew: Amazon Elastic Container Service \+\$3\.50\.\n• mailer/s);
});

test("without the right to read the limits a group may double, and the page says what is missing", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }] });
  scale(shop, "ci-runner", 3);
  assert.equal((await startBoard(NOW, [shop], { rules: RULES() })).view().accounts[0].sources.scaling!.error, null);
  const refusing = await startBoard(NOW, [shop], { rules: RULES() });
  refusing.fake.refused.add("autoscaling:DescribeAutoScalingGroups");
  scale(shop, "ci-runner", 6);
  await refusing.read(MINUTE);
  assert.match(refusing.view().accounts[0].sources.scaling!.error!, /^One region could not be read\. eu-central-1: .*not authorized to perform: autoscaling:DescribeAutoScalingGroups/);
  assert.deepEqual(told(refusing), []);
});

test("a day on which a group had more machines is no unusual day on the bill, and one that cost more besides is", async () => {
  const bill = (more: number) => (day: string) => [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: 24 + (day === "2026-11-20" ? more : 0), quantity: 24 }, { service: EC2, usage: "EUC1-BoxUsage:t3.large", region: HOME, usd: day === "2026-11-20" ? 120 : 12, quantity: day === "2026-11-20" ? 240 : 24 }];
  for (const more of [0, 60]) {
    const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }], bill: bill(0) });
    scale(shop, "ci-runner", 1);
    const board = await startBoard(NOW, [shop], { of: { bill: { enabled: true, hours: 8 } }, rules: RULES() });
    shop.bill = bill(more);
    await board.read(32 * HOUR + 40 * MINUTE);
    scale(shop, "ci-runner", 10);
    await board.read(MINUTE);
    await board.read(DAY - 2 * MINUTE);
    scale(shop, "ci-runner", 1);
    await board.read(MINUTE);
    for (const _day of [1, 2, 3]) await board.read(DAY, { bill: true });
    const daily = board.view().anomalies.filter(({ source }) => source === "daily");
    assert.deepEqual(daily.map(({ service, scaled }) => [service, scaled]), more ? [[EC2, true]] : [], `with $${more} more`);
    if (more) assert.match(board.alerts("Unusual spending")[0].title, /instead of about \$\d+\.\d\d, besides what scales by itself/);
    assert.deepEqual(board.view().suspicions.filter(({ kind }) => kind === "usage"), [], "nor is it many times the use");
  }
});

test("machines a group starts are no events to tell, nor are its GPU machines, and those of a person or of a group nobody knows are", { timeout: 60_000 }, async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "training", min: 0, max: 4 }] }), gpus = { type: "g6.2xlarge" }, scaler = { role: "AWSServiceRoleForAutoScaling", user: "AutoScaling" }, newest = () => shop.instances.slice(-1);
  scale(shop, "training", 1, gpus);
  const board = await startBoard(NOW, [shop], { of: { security: { enabled: true, instant: false, expected: [] } }, rules: [...RULES(), rule("A machine starts", { kind: "event", names: ["ec2:RunInstances", "ec2:TerminateInstances"], actor: "" })] }), { view, read } = board;
  scale(shop, "training", 0, gpus);
  for (const later of [MINUTE, DAY]) await read(later);
  const started = () => [...told(board), ...board.alerts("A machine starts").map(({ title }) => title)];
  scale(shop, "training", 4, gpus);
  await happens(board, "RunInstances", scaler, newest());
  assert.deepEqual(listed(board)[0], ["training", "machines", "4 × g6.2xlarge, between 0 and 4", 12.06], "the quick look knows what it costs by then");
  const last = newest();
  scale(shop, "training", 0, gpus);
  await happens(board, "TerminateInstances", scaler, last);
  // Of one that came and went between two readings nobody here knows whose it was.
  await happens(board, "TerminateInstances", scaler, [machine("brief", "g6.2xlarge")]);
  assert.deepEqual(started(), []);
  assert.deepEqual(view().changes.map(({ resource: { name, detail } }) => [name, detail]), [["training", "4 started, 4 stopped"], ["training", "1 stopped"]], "one line for each day");
  shop.groups.push({ region: HOME, name: "miner", min: 0, max: 50 });
  scale(shop, "miner", 1, gpus);
  await happens(board, "RunInstances", { ...scaler, role: "engineer" }, newest());
  assert.deepEqual(started().map((title) => title.replace(/i-\d+/, "ID").replace(/\d+\.\d+ started/, "IP started").replace(/vol-ID/, "DISK")).sort(), ["Costs jump: Costs jumped to $4.02 an hour", "Something starts: DISK started: +$0.0100 an hour", "Something starts: ID started: +$3.00 an hour", "Something starts: IP started: +$0.0050 an hour",
    "Something suspicious: engineer / AutoScaling started a GPU machine, g6.2xlarge: $3.00 an hour", "engineer / AutoScaling: RunInstances"]);
  // What a person starts is theirs, whatever it is tagged with.
  scale(shop, "miner", 0, gpus);
  await read(5 * MINUTE);
  const before = started();
  scale(shop, "training", 1, gpus);
  await happens(board, "RunInstances", { role: "Admin", user: "dana@example.com" }, newest());
  assert.deepEqual(started().filter((title) => !before.includes(title)), ["Something suspicious: Admin / dana@example.com started a GPU machine, g6.2xlarge: $3.00 an hour", "Admin / dana@example.com: RunInstances"]);
});

test("a group that takes the place of another one may cost what that one might, and one with another name is new", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "web-20261101", min: 1, max: 8 }] });
  scale(shop, "web-20261101", 4);
  const board = await startBoard(NOW, [shop], { rules: RULES() });
  for (const _day of [1, 2, 3]) await board.read(DAY);
  // Terraform deletes it, and then makes one for another type of machine.
  shop.groups = [];
  scale(shop, "web-20261101", 0);
  await board.read(MINUTE);
  shop.groups = [{ region: HOME, name: "web-20261121", min: 1, max: 8 }];
  scale(shop, "web-20261121", 4, { type: "m6i.large" });
  await board.read(MINUTE);
  for (let hour = 0; hour < 5; hour += 1) await board.read(HOUR);
  assert.deepEqual([told(board), board.view().anomalies], [[], []]);
  // Next time the old one goes last. For ten minutes both cost something, and that is all there is to tell.
  shop.groups.push({ region: HOME, name: "web-20261122", min: 1, max: 8 });
  scale(shop, "web-20261122", 4);
  await board.read(MINUTE);
  await board.read(9 * MINUTE);
  shop.groups.shift();
  scale(shop, "web-20261121", 0);
  await board.read(MINUTE);
  for (let hour = 0; hour < 5; hour += 1) await board.read(HOUR);
  assert.deepEqual([told(board).filter((title) => !title.startsWith("Something starts")), board.view().anomalies], [["Costs jump: Costs jumped to $7.12 an hour"], []]);
  shop.groups = [{ region: HOME, name: "miner", min: 1, max: 8 }];
  scale(shop, "web-20261122", 0);
  scale(shop, "miner", 4);
  await board.read(20 * MINUTE);
  for (let hour = 0; hour < 5; hour += 1) await board.read(HOUR);
  assert.deepEqual(board.view().anomalies.map(({ service, expected, scaled }) => [service, expected, scaled]), [[EC2, 1, undefined]]);
  assert.equal(board.alerts("Unusual spending").length, 1);
});

test("the percent of a jump is of everything that is spent, also of what scales", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }] });
  scale(shop, "ci-runner", 20);
  const board = await startBoard(NOW, [shop], { rules: RULES() });
  shop.instances.push(machine("small", "t3.large"));
  await board.read(MINUTE);
  assert.deepEqual(board.alerts("Costs jump"), [], "half a dollar is much beside one, and little beside eleven");
  shop.instances.push(machine("one", "m6i.large"), machine("two", "m6i.large"));
  await board.read(MINUTE);
  assert.deepEqual(board.alerts("Costs jump").map(({ title }) => title), ["Costs jumped to $13.80 an hour"]);
});

test("Karpenter starts machines and takes them away without a word, and a person who does the same is told", { timeout: 60_000 }, async () => {
  const shop = account({ instances: [web], prices }), tags = { "karpenter.sh/nodepool": "default", "aws:eks:cluster-name": "shop" }, karpenter = { role: "KarpenterController", user: "1763479205000000000" }, dana = { user: "dana" };
  scale(shop, "", 3, { tags });
  const board = await startBoard(NOW, [shop], { of: { security: { enabled: true, instant: false, expected: [] } }, rules: [rule("A machine comes or goes", { kind: "event", names: ["ec2:RunInstances", "ec2:TerminateInstances"], actor: "" })] });
  const titles = () => board.alerts("A machine comes or goes").map(({ title }) => title), [, ...pool] = shop.instances;
  scale(shop, "", 5, { tags });
  await happens(board, "RunInstances", karpenter, shop.instances.slice(-2));
  shop.instances = shop.instances.filter((item) => item !== pool[0]);
  await happens(board, "TerminateInstances", karpenter, [pool[0]]);
  // This one is off the list before its event comes.
  shop.instances = shop.instances.filter((item) => item !== pool[1]);
  await board.read(MINUTE);
  await happens(board, "TerminateInstances", karpenter, [pool[1]]);
  assert.deepEqual(titles(), []);
  await happens(board, "RunInstances", dana, shop.instances.slice(-1));
  await happens(board, "TerminateInstances", dana, [pool[2]]);
  assert.deepEqual(titles(), ["dana: TerminateInstances", "dana: RunInstances"]);
});

test("what the version before kept goes on: the groups that run by then are usual at once", async () => {
  const shop = account({ instances: [web], prices, groups: [{ region: HOME, name: "ci-runner", min: 1, max: 20 }] });
  scale(shop, "ci-runner", 1);
  const board = await startBoard(NOW, [shop], { rules: RULES() }), { db, ids: [id], read } = board;
  await read(MINUTE);
  db.exec("UPDATE aws_cost_accounts SET live=json_remove(live, '$.groups'); ALTER TABLE aws_cost_rates DROP COLUMN scaled");
  ensureAwsCostSchema(db);
  assert.deepEqual(readSamples(db, id, 0).map(({ hourly, scaled }) => [Number(hourly.toFixed(3)), scaled]), [[1.515, undefined], [1.515, undefined]]);
  await read(MINUTE);
  scale(shop, "ci-runner", 20);
  await read(MINUTE);
  assert.deepEqual(told(board), []);
  assert.equal(readSamples(db, id, 0).at(-1)!.scaled![EC2], 10);
});
