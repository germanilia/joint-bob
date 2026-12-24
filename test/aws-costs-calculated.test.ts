// Costs that are calculated here, without AWS's bill: what ran since when, what CloudWatch counted, and what models' tokens cost.
import assert from "node:assert/strict";
import test from "node:test";
import { account, DAY, HOME, HOUR, machine, MINUTE, NOW, SECOND, startBoard, US } from "./aws-costs-board.js";
import { EC2 } from "./aws-costs-sample.js";
import type { FakeAws, FakeEvent } from "./fake-aws.js";

const prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:p5.48xlarge": 60 }, web = machine("web", "m6i.large"), GPU_SINCE = "2026-11-17T12:00:00Z";
/** Functions that run for as long as costs a dollar an hour. */
const LAMBDA = "AWS Lambda", oneDollarAnHour = (metric: string, region: string): number => metric === "AWS/Lambda|Duration" && region === HOME ? 1 / 8.3e-9 : 0;
const TODAY_HOURS = (NOW - Date.parse("2026-11-18T00:00:00Z")) / HOUR;
const near = (actual: number, expected: number, what: string, within = 0.01): void => assert.ok(Math.abs(actual - expected) < within, `${what}: ${actual} instead of ${expected}`);
const askedForBill = ({ requests }: FakeAws): string[] => requests.filter(({ service }) => service === "ce").map(({ action }) => action);

test("without the bill the month so far is known from when everything was started and what was used, and each reading adds the time since the last one", async () => {
  const { fake, read, view, services: parts } = await startBoard(NOW, [account({ instances: [web, machine("trial", "p5.48xlarge", { launched: GPU_SINCE })], prices, metrics: oneDollarAnHour })]);
  /** What a service cost on a day of this month. */
  const on = (service: string, day: number): number => view([], "this-month").services.rows.find((row) => row.name === service)!.days[day - 1];
  const { services, forecast, accounts: [{ billed, billedAt, calculatedFrom, next, check }] } = view([], "this-month");
  assert.deepEqual([check!.error, billed, billedAt, calculatedFrom, next.billing, services.rows.map(({ name }) => name)], [null, false, null, "2026-11-01", null, [EC2, LAMBDA]]);
  near(on(EC2, 1), 24, "a machine that ran before the month began");
  near(on(EC2, 17), 24 + 12 * 60, "one that was started at noon");
  near(on(EC2, 18), TODAY_HOURS * 61, "today so far");
  near(on(LAMBDA, 1), 24, "what was used on the first day");
  const [{ details: [trial, always] }] = parts("this-month");
  assert.deepEqual([trial, always].map(({ name, unit }) => [name, unit]), [["BoxUsage:p5.48xlarge", "Hrs"], ["BoxUsage:m6i.large", "Hrs"]]);
  near(trial.quantity, 12 + TODAY_HOURS, "the hours it ran");
  near(forecast.spent, services.total, "spent this month");
  assert.ok(forecast.total > forecast.spent + 11 * 24 * 61, `the rest of the month at what it costs now: ${forecast.total}`);

  await read(HOUR);
  near(on(EC2, 18), (TODAY_HOURS + 1) * 61, "an hour later");
  await read(Date.parse("2026-11-18T23:59:00Z") - NOW - HOUR);
  await read(2 * MINUTE);
  near(on(EC2, 18), 24 * 61, "the whole of yesterday, a minute after it ended");
  near(on(EC2, 19), 61 / 60, "the first minute of a new day");
  near(on(LAMBDA, 18), 24, "what was used yesterday", 0.5);
  fake.account.instances.pop();
  await read(SECOND);
  await read(HOUR);
  near(on(EC2, 19), 61 / 60 + 61 / 3600 + 1, "what was stopped costs nothing more");
  assert.deepEqual(askedForBill(fake), [], "nothing of it was asked of the bill");
});

test("machines and containers that had ended before the first reading are known from the vCPUs that AWS counted, and their types from what was started", async () => {
  const OTHER = "EC2 - Other", VPC = "Amazon Virtual Private Cloud", ECS = "Amazon Elastic Container Service", RUNNER_SINCE = "2026-11-18T12:00:00Z";
  const started = (name: string, type: string, cpus: number, more: object = {}, error?: string): FakeEvent => ({ id: `start-${name}`, at: Date.parse("2026-11-10T00:00:00Z"), name: "RunInstances", source: "ec2", region: HOME, user: "ci", error,
    response: error ? undefined : { instancesSet: { items: [{ instanceId: `i-0${name}`, instanceType: type, cpuOptions: { coreCount: cpus / 2, threadsPerCore: 2 }, ...more }] } } });
  const counted = (cpus: number, hour: number, from: string, hours: number): number => hour >= Date.parse(from) && hour < Date.parse(from) + hours * HOUR ? cpus : 0;
  const { fake, view, services: parts } = await startBoard(NOW, [account({
    // One runs all the time. A builder runs since noon, with a disk and an address, and others like it have ended.
    instances: [web, machine("runner", "t3.large", { launched: RUNNER_SINCE })], volumes: [{ region: HOME, id: "vol-0runner", type: "gp3", size: 100, instance: "i-0runner" }], addresses: [{ region: HOME, ip: "203.0.113.7", instance: "i-0runner" }],
    fargate: [{ region: HOME, cluster: "shop", service: "api", tasks: 1, cpu: 1, memory: 2 }],
    cpusInUse: (region, quota, hour) => region !== HOME ? 0 : ({
      "EC2 Standard/OnDemand": 2 + counted(2, hour, RUNNER_SINCE, 24) + counted(8, hour, "2026-11-10T00:00:00Z", 24), "EC2 G/OnDemand": counted(4, hour, "2026-11-12T10:00:00Z", 2), "EC2 Standard/Spot": counted(2, hour, "2026-11-14T00:00:00Z", 10),
      "Fargate Standard/OnDemand": 1 + counted(3, hour, "2026-11-05T20:00:00Z", 8),
    } as Record<string, number>)[quota] ?? 0,
    events: [started("runner", "t3.large", 2), started("one", "t3.large", 2), started("two", "t3.large", 2), started("big", "m6i.xlarge", 4), started("gpu", "g5.xlarge", 4), started("cheap", "c7g.large", 2, { instanceLifecycle: "spot" }), started("none", "m6i.24xlarge", 96, {}, "Client.InsufficientInstanceCapacity")],
    prices: { ...prices, "EUC1-BoxUsage:t3.large": 0.1, "EUC1-BoxUsage:m6i.xlarge": 2, "EUC1-BoxUsage:g5.xlarge": 5, "EUC1-EBS:VolumeUsage.gp3": 0.73, "EUC1-PublicIPv4:InUseAddress": 0.01, "EUC1-Fargate-vCPU-Hours:perCPU": 0.5, "EUC1-Fargate-GB-Hours": 0.05 },
  })]);
  const on = (service: string, day: number): number => view([], "this-month").services.rows.find((row) => row.name === service)!.days[day - 1];
  // Of 192 hours of a vCPU half were machines of the one type and half of the other, as they were started: 48 hours of a t3.large and 24 of an m6i.xlarge.
  near(on(EC2, 9), 24, "a day on which nothing else ran");
  near(on(EC2, 10), 24 + 48 * 0.1 + 24 * 2, "the machines that ended");
  near(on(OTHER, 10), 24 * 0.1 + 48 * 0.1, "a disk like the one that such a machine has now, for each of them");
  near(on(VPC, 10), 48 * 0.01, "and an address");
  near(on(EC2, 12), 24 + 2 * 5, "a GPU machine that ran for two hours");
  near(on(EC2, 14), 24 + 10 * 0.035, "one on the spot market");
  near(on(ECS, 5), 24 * 0.6 + 12 * 0.6, "containers, up to midnight");
  near(on(ECS, 6), 24 * 0.6 + 12 * 0.6, "and after it");
  near(on(EC2, 18), TODAY_HOURS + (TODAY_HOURS - 12) * 0.1, "what still runs counts once");
  const { details } = parts("this-month").find(({ name }) => name === EC2)!;
  near(details.find(({ name }) => name === "BoxUsage:t3.large")!.quantity, 48 + TODAY_HOURS - 12, "all hours of a type");
  assert.deepEqual([view().accounts[0].sources.usage!.error, askedForBill(fake)], [null, []]);
});

test("a Lightsail machine costs its bundle until it is deleted, and what runs in AgentCore costs what it uses", async () => {
  const LIGHTSAIL = "Amazon Lightsail", AGENTS = "Amazon Bedrock AgentCore", used: Record<string, number> = { "AWS/Bedrock-AgentCore|CPUUsed-vCPUHours": 2, "AWS/Bedrock-AgentCore|MemoryUsed-GBHours": 10 }, anHour = 2 * 0.1276 + 10 * 0.0169;
  const { fake, read, view } = await startBoard(NOW, [account({ metrics: (metric, region) => region === US ? used[metric] ?? 0 : 0, prices: { "EUC1-BundleUsage:32GB": 0.22, "EUC1-MemoryOptimizedBundleUsage:16GB_win_IPv6": 0.4 },
    lightsail: [{ region: HOME, name: "relay", bundle: "2xlarge_3_0", memory: 32, created: "2026-11-17T12:00:00Z" }, { region: HOME, name: "old", bundle: "m_large_win_ipv6_1_0", memory: 16, state: "stopped" }] })]);
  const on = (service: string, day: number): number => view([], "this-month").services.rows.find((row) => row.name === service)!.days[day - 1];
  const { services, idle } = view().live!;
  assert.deepEqual([services.map(({ service }) => service), idle.map(({ name, idle: why }) => [name, why])], [[LIGHTSAIL, AGENTS], [["old", "Stopped, and still paid for"]]]);
  near(services[0].hourly, 0.62, "both machines");
  near(services[1].hourly, anHour, "the last hour of the agents");
  near(on(LIGHTSAIL, 16), 24 * 0.4, "before one of them was made");
  near(on(LIGHTSAIL, 17), 24 * 0.4 + 12 * 0.22, "since noon");
  near(on(AGENTS, 16), 24 * anHour, "a day of the agents");
  fake.account.lightsail.pop();
  await read(MINUTE);
  near(view().live!.services.find(({ service }) => service === LIGHTSAIL)!.hourly, 0.22, "after one was deleted");
});

test("the bill takes the place of what was calculated once it is read, and goes when it is not wanted any more", async () => {
  const billed = (day: string) => day < "2026-11-18" ? [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: 30, quantity: 24 }] : [];
  const { fake, ids: [id], view, change } = await startBoard(NOW, [account({ instances: [web], prices, bill: billed })]), first = () => { const { services, accounts: [{ billedAt, calculatedFrom }] } = view([], "last-month"); return [Math.round(services.total), billedAt !== null, calculatedFrom]; };
  assert.deepEqual([first(), askedForBill(fake)], [[0, false, "2026-11-01"], []], "nothing is known of the month before");
  await change(id, { bill: { enabled: true, hours: 8 } });
  assert.deepEqual(first(), [31 * 30, true, null]);
  near(view([], "this-month").services.rows.find((row) => row.name === EC2)!.days[0], 30, "a day as it was billed, and not beside what was calculated");
  await change(id, { bill: { enabled: false, hours: 8 } });
  assert.deepEqual(first(), [0, false, "2026-11-01"]);
  near(view([], "this-month").services.rows[0].days[0], 24, "a day at what it is calculated to cost");
});

test("of an account that is followed by a tag only what carries it is counted, since nothing says whose the use is", async () => {
  const { read, view } = await startBoard(NOW, [account({ instances: [web, machine("trial", "p5.48xlarge")], prices, metrics: oneDollarAnHour, cpusInUse: () => 64, tagged: [`arn:aws:ec2:${HOME}:111122223333:instance/i-0web`] })], { of: { tag: { key: "app", values: ["shop"] } } });
  const names = () => view([], "this-month").services.rows.map((row) => row.name);
  assert.deepEqual([names(), view().live!.hourly], [[EC2], 1]);
  await read(HOUR);
  assert.deepEqual(names(), [EC2]);
  near(view([], "this-month").services.total, 17 * 24 + TODAY_HOURS + 1, "the machine with the tag");
});

test("the tokens of each model have its price on the list, worldwide requests theirs, and a model that is not listed a typical one", async () => {
  const HAIKU = "anthropic.claude-haiku-4-5-20251001-v1:0", NOVA = "us.amazon.nova-2-lite-v1:0", counts: Record<string, number> = { InputTokenCount: 1_000_000, OutputTokenCount: 100_000, CacheReadInputTokenCount: 2_000_000, CacheWriteInputTokenCount: 40_000 };
  const listed = (list: "AmazonBedrock" | "AmazonBedrockFoundationModels", model: string, unit: string, usage: string, usd: number[]) => ["Input tokens", "Output tokens", "Prompt cache read input tokens", "Prompt cache write input tokens"].map((type, index) => ({ list, region: US, model, type, unit, usage: `USE1-${usage}-${type}`, usd: usd[index] }));
  const tokenPrices = [
    ...listed("AmazonBedrockFoundationModels", "Claude Haiku 4.5", "1M tokens", "MP:USE1_Tokens", [1.1, 5.5, 0.11, 1.375]), ...listed("AmazonBedrockFoundationModels", "Claude Haiku 4.5", "1M tokens", "MP:USE1_Tokens_Global", [1, 5, 0.1, 1.25]), ...listed("AmazonBedrock", "Nova 2.0 Lite", "1K tokens", "Nova2.0Lite", [0.0003, 0.0025, 0.000075, 0.000375]),
    // What is kept for an hour has a price of its own, and a model whose name is a part of another one's is not that one.
    { list: "AmazonBedrockFoundationModels" as const, region: US, model: "Claude Haiku 4.5", type: "Prompt cache write input tokens", unit: "1M tokens", usage: "USE1-MP:USE1_CacheWrite1hInputTokenCount", usd: 0.5 }, ...listed("AmazonBedrock", "Nova", "1K tokens", "Nova", [9, 9, 9, 9]),
  ];
  const metrics = (metric: string, region: string): number => region === US ? counts[metric.split("AWS/Bedrock|")[1]] ?? 0 : 0;
  const { fake, read, view, services: parts } = await startBoard(NOW, [account({ metrics, tokenPrices, models: { [`us.${HAIKU}`]: 0.5, [`global.${HAIKU}`]: 0.25, [NOVA]: 0.2, "acme.brand-new-v1:0": 0.05 } })]);
  const { usage, services } = view().live!, lists = () => fake.requests.filter(({ service, body }) => service === "pricing" && body.ServiceCode.startsWith("AmazonBedrock")).map(({ body }) => `${body.ServiceCode} in ${body.Filters[0].Value}`);
  assert.deepEqual(usage.filter(({ hourly }) => hourly > 0).map(({ what, region, source, hourly }) => [what, region, source, hourly.toFixed(4)]), [[`us.${HAIKU}`, US, "listed", "0.9625"], [`global.${HAIKU}`, US, "listed", "0.4375"], [NOVA, US, "listed", "0.1430"], ["acme.brand-new-v1:0", US, "listed", "0.2625"]]);
  assert.deepEqual(services.map(({ service, hourly }) => [service, hourly.toFixed(4)]), [["Amazon Bedrock", "1.8055"]]);
  const [{ days, details }] = parts("this-month");
  near(days[0], 24 * 1.8055, "a day of the month so far");
  assert.deepEqual(details.map(({ name }) => name), [`us.${HAIKU}`, `global.${HAIKU}`, "acme.brand-new-v1:0", NOVA]);
  const asked = lists();
  assert.deepEqual([...new Set(asked)].sort(), [`AmazonBedrock in ${US}`, `AmazonBedrockFoundationModels in ${US}`], "only where tokens are used");
  await read(DAY);
  assert.deepEqual(lists(), asked, "the prices are kept");
});
