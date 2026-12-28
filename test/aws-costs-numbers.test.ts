// The arithmetic of the AWS costs: days, months, prices, forecasts, breakdowns, what counts as unusual, and where a chart
// draws it.
import assert from "node:assert/strict";
import test from "node:test";
import { monthChart, rateChart } from "../public/app/aws-cost-charts.js";
import { continueDaily, dailyAnomalies, LIVE_WEEK_MS, liveAnomalies, mergeAnomalies, newRegions, type Anomaly } from "../src/aws-costs/anomalies.js";
import type { BilledRow } from "../src/aws-costs/billing.js";
import { periodDays } from "../src/aws-costs/config.js";
import { assumedSamples, breakdown, costDays, costOfSamples, monthForecast, UNBILLED, unbilledRows, type CostDay } from "../src/aws-costs/costs.js";
import { addDays, daysBetween, dayStart, HOUR_MS, monthStart, settledThrough } from "../src/aws-costs/days.js";
import { liveRate, priceResources, resourceChanges, type LiveRate, type PricedResource, type ResourceChange } from "../src/aws-costs/live.js";
import { median, spread, sum, usd } from "../src/aws-costs/numbers.js";
import { billedUsage } from "../src/aws-costs/prices.js";
import { billedUsageTypes, splitUsageType } from "../src/aws-costs/regions.js";
import type { Resource } from "../src/aws-costs/inventory.js";
import type { Sample } from "../src/aws-costs/store.js";

const near = (actual: number, expected: number, what?: string) => assert.ok(Math.abs(actual - expected) < 1e-6, `${what ?? "value"}: ${actual} is not ${expected}`);
const row = (day: string, name: string, detail: string, cost: number, quantity = 0): BilledRow => ({ dimension: "usage", day, name, detail, unblended: cost, amortized: cost * 0.8, quantity, unit: "Hrs" });
const day = (name: string, services: Record<string, number>, state: CostDay["state"] = "billed"): CostDay => ({ day: name, usd: sum(Object.values(services)), state, services });

test("days and months are UTC and roll over at their ends", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  assert.equal(monthStart("2026-01-15", -1), "2025-12-01");
  assert.equal(monthStart("2026-11-30", 2), "2027-01-01");
  assert.deepEqual(daysBetween("2026-02-27", "2026-03-02"), ["2026-02-27", "2026-02-28", "2026-03-01"]);
  // Read at noon on the 23rd, the 22nd ended only twelve hours before, so its bill can still grow.
  assert.equal(settledThrough(Date.parse("2026-12-23T12:00:00Z")), "2026-12-21");
});

test("a period ends today, or on its own last day", () => {
  const today = "2026-12-23";
  assert.deepEqual(periodDays("yesterday", today), { from: "2026-12-22", to: "2026-12-22" });
  assert.deepEqual(periodDays("last-7-days", today), { from: "2026-12-17", to: today });
  assert.deepEqual(periodDays("this-month", today), { from: "2026-12-01", to: today });
  assert.deepEqual(periodDays("last-month", "2027-01-04"), { from: "2026-12-01", to: "2026-12-31" });
});

test("statistics are not moved by one extreme value", () => {
  assert.equal(median([3, 1, 200]), 3);
  assert.equal(median([1, 2, 3, 200]), 2.5);
  assert.equal(median([]), 0);
  assert.equal(spread([10, 10, 10, 500]), 0);
  assert.equal(usd(1234.5), "$1,234.50");
  assert.equal(usd(0.0123), "$0.0123");
  assert.equal(usd(-3), "-$3.00");
});

test("a usage type tells its region, and is written back the way the bill does", () => {
  assert.deepEqual(splitUsageType("EUC1-BoxUsage:t3.micro"), { region: "eu-central-1", usage: "BoxUsage:t3.micro" });
  assert.deepEqual(splitUsageType("EU-NatGateway-Hours"), { region: "eu-west-1", usage: "NatGateway-Hours" });
  assert.deepEqual(splitUsageType("BoxUsage:t3.micro"), { region: "us-east-1", usage: "BoxUsage:t3.micro" });
  // Two letters and a dash that are not a region's code belong to the name.
  assert.deepEqual(splitUsageType("CW-Requests"), { region: "us-east-1", usage: "CW-Requests" });
  assert.deepEqual(billedUsageTypes("eu-west-1", "NatGateway-Hours"), ["EU-NatGateway-Hours", "EUW1-NatGateway-Hours"]);
  assert.equal(billedUsageTypes("us-east-1", "NatGateway-Hours")[0], "NatGateway-Hours");
});

test("a rate that was measured holds until the next one", () => {
  const at = (hour: number): number => dayStart("2026-12-22") + hour * HOUR_MS;
  const samples: Sample[] = [{ at: at(2), hourly: 1, services: { EC2: 1 } }, { at: at(12), hourly: 3, services: { EC2: 3 } }];
  // The first reading stands for the two hours before it too: 12 hours at $1, then 12 at $3.
  near(costOfSamples(samples, at(0), at(24)).EC2, 12 * 1 + 12 * 3);
  near(costOfSamples(samples, at(10), at(14)).EC2, 2 * 1 + 2 * 3);
  assert.deepEqual(costOfSamples([], at(0), at(24)), {});
});

test("hours nobody read are taken to be the usual day, or what is known to have gone on", () => {
  const at = (hour: number): number => dayStart("2026-12-23") + hour * HOUR_MS;
  const reading = (hour: number, unlisted: Record<string, number>, machines: Array<{ hourly: number; since: number }>): LiveRate => ({ at: at(hour), hourly: 0, usage: [], regions: [], failures: [],
    services: [...Object.entries(unlisted).map(([service, hourly]) => ({ service, hourly, running: 0, metered: hourly, steady: 0 })), { service: "EC2", hourly: sum(machines.map((item) => item.hourly)), running: sum(machines.map((item) => item.hourly)), metered: 0, steady: 0 }],
    resources: machines.map(({ hourly, since }, index) => ({ id: `i-${index}`, name: "", kind: "instance", service: "EC2", region: "", detail: "", running: true, startedAt: new Date(at(since)).toISOString(), idle: null, hourly, size: "" })) });
  const usual = { EC2: 24, S3: 12, Bedrock: 24, Credits: -24 }, now = reading(20, { Bedrock: 40, Credits: -1 }, [{ hourly: 0.5, since: -90 }, { hourly: 60, since: 8 }]);
  // Before the first reading: the usual day, until something that costs more started.
  assert.deepEqual(assumedSamples(at(-24), usual, null, now), [{ at: at(-24), hourly: 1.5, services: { EC2: 1, S3: 0.5, Bedrock: 1, Credits: -1 } }, { at: at(8), hourly: 61, services: { EC2: 60.5, S3: 0.5, Bedrock: 1, Credits: -1 } }]);
  // Between two readings: what both found went on in between, and a machine that is gone did not.
  assert.deepEqual(assumedSamples(at(1), usual, reading(0, { Bedrock: 50, Credits: -1 }, [{ hourly: 99, since: -9 }]), now).map((sample) => sample.services), [{ EC2: 1, S3: 0.5, Bedrock: 40, Credits: -1 }, { EC2: 60.5, S3: 0.5, Bedrock: 40, Credits: -1 }]);
});

test("days the bill is still filling up take what was measured where it is more", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const samples: Sample[] = [{ at: dayStart("2026-12-21"), hourly: 3, services: { EC2: 2, S3: 1 } }];
  const days = costDays({ now, billedAt: now, basis: "unblended", samples, rows: [row("2026-12-20", "EC2", "a", 40), row("2026-12-21", "EC2", "a", 41), row("2026-12-22", "EC2", "a", 10), row("2026-12-22", "S3", "b", 99)] }, "2026-12-20");
  assert.deepEqual(days.map(({ day: name, state }) => [name, state]), [["2026-12-20", "billed"], ["2026-12-21", "billed"], ["2026-12-22", "estimated"], ["2026-12-23", "estimated"]]);
  near(days[1].usd, 41, "a settled day is the bill alone");
  near(days[2].services.EC2, 48, "measured, since the bill has only $10 so far");
  near(days[2].services.S3, 99, "billed, since it is more than what was measured");
  near(days[3].usd, 12 * 3, "today up to now");
});

test("the month adds what was spent to AWS's forecast and says when the budget runs out", () => {
  const now = Date.parse("2026-12-23T12:00:00Z"), days = daysBetween("2026-11-01", "2026-12-24").map((name) => day(name, { EC2: name === "2026-12-23" ? 5 : 10 }, name >= "2026-12-22" ? "estimated" : "billed"));
  const aws = daysBetween("2026-12-23", "2027-02-01").map((name) => ({ day: name, usd: 12, low: 10, high: 15 }));
  const forecast = monthForecast(days, aws, 1, 300, now);
  near(forecast.spent, 22 * 10 + 5);
  near(forecast.estimated, 15);
  near(forecast.total, 22 * 10 + 9 * 12);
  near(forecast.low, 220 + 90);
  near(forecast.high, 220 + 135);
  assert.equal(forecast.source, "aws");
  // $220 through the 22nd, then $12 a day: day 7 of the forecast passes $300.
  assert.equal(forecast.budgetReachedOn, "2026-12-29");
  near(forecast.lastMonth!.usd, 300);
  near(forecast.lastMonth!.toSameDay, 230);
  near(forecast.nextMonth!.usd, 31 * 12);
  // Half of the 23rd and eight whole days at $1 an hour.
  near(forecast.atCurrentRate, 225 + 12 + 8 * 24);
});

test("without AWS's forecast the month goes on at the current rate", () => {
  const now = Date.parse("2026-12-30T12:00:00Z"), days = [day("2026-12-29", { EC2: 24 }), day("2026-12-30", { EC2: 12 }, "estimated")], forecast = monthForecast(days, [], 1, null, now);
  assert.equal(forecast.source, "rate");
  near(forecast.total, 36 + 12 + 24);
  assert.equal(forecast.budgetReachedOn, null);
  // Today cannot end cheaper than it already is.
  near(forecast.days.find((point) => point.day === "2026-12-30")!.low, 12);
});

test("a breakdown compares with the same number of days before and always adds up", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const rows = [row("2026-12-18", "EC2", "a", 5), row("2026-12-19", "EC2", "a", 5), row("2026-12-20", "EC2", "a", 8, 24), row("2026-12-21", "EC2", "b", 2), row("2026-12-21", "S3", "c", 1), row("2026-12-19", "Gone", "d", 3)];
  const known = { from: "2026-12-01", names: {} }, result = breakdown(rows, "unblended", "usage", "2026-12-20", "2026-12-21", now, known);
  near(result.total, 11);
  near(result.previousTotal!, 13);
  assert.deepEqual(result.rows.map((item) => [item.name, item.usd, item.previous]), [["EC2", 10, 10], ["S3", 1, 0], ["Gone", 0, 3]]);
  assert.deepEqual(result.rows[0].details.map((item) => [item.name, item.usd]), [["a", 8], ["b", 2]]);
  near(sum(result.rows.map((item) => item.share)), 1);
  const short = breakdown(rows, "unblended", "usage", "2026-12-20", "2026-12-21", now, { from: "2026-12-19", names: {} });
  assert.equal(short.previousTotal, null, "the days before are not known, which is not the same as nothing");
  assert.equal(breakdown(rows, "unblended", "account", "2026-12-20", "2026-12-21", now, { from: "2026-12-01", names: { EC2: "Production" } }).rows[0].name, "Production (EC2)");
});

test("what is measured but not billed is a row of its own, so every view has the same total", () => {
  const days = [day("2026-12-21", { EC2: 10 }), day("2026-12-22", { EC2: 48, S3: 1 }, "estimated")], billed = [row("2026-12-21", "EC2", "a", 10), row("2026-12-22", "EC2", "a", 10)];
  assert.deepEqual(unbilledRows(days, billed, "unblended", "usage").map((item) => [item.name, item.detail, item.unblended]), [["EC2", UNBILLED, 38], ["S3", UNBILLED, 1]]);
  assert.deepEqual(unbilledRows(days, billed, "unblended", "region").map((item) => [item.name, item.detail, item.unblended]), [[UNBILLED, "EC2", 38], [UNBILLED, "S3", 1]]);
});

const resource = (id: string, overrides: Partial<Resource> = {}): Resource => ({ id, name: id, kind: "instance", service: "Amazon Elastic Compute Cloud - Compute", region: "eu-central-1", detail: "m6i.large", running: true, startedAt: null, idle: null,
  meters: [{ usage: "BoxUsage:m6i.large", offer: "AmazonEC2", quantity: 1, per: "hour" }], ...overrides });

test("a resource costs what the bill says, else the public price, else it is not known", async () => {
  const days = ["2026-12-20", "2026-12-21"];
  const billed = billedUsage([row(days[0], "Amazon Elastic Compute Cloud - Compute", "EUC1-BoxUsage:m6i.large", 2.4, 24), row(days[1], "Amazon Elastic Compute Cloud - Compute", "EUC1-BoxUsage:m6i.large", 2.4, 24)], "unblended", days);
  const asked: string[] = [];
  const priced = await priceResources([
    resource("i-billed"),
    resource("i-new", { meters: [{ usage: "BoxUsage:c7g.large", offer: "AmazonEC2", quantity: 1, per: "hour" }] }),
    resource("i-unknown", { meters: [{ usage: "BoxUsage:x9.large", offer: "AmazonEC2", quantity: 1, per: "hour" }] }),
    resource("vol-1", { kind: "volume", meters: [{ usage: "EBS:VolumeUsage.gp3", offer: "AmazonEC2", quantity: 730, per: "month" }] }),
  ], billed, async (_region, meter) => { asked.push(meter.usage); return { "BoxUsage:c7g.large": 0.08, "EBS:VolumeUsage.gp3": 0.1 }[meter.usage] ?? null; });
  near(priced[0].hourly!, 0.1);
  near(priced[1].hourly!, 0.08);
  assert.equal(priced[2].hourly, null);
  near(priced[3].hourly!, 0.1, "730 GB at $0.10 a month is $0.10 an hour");
  assert.ok(!asked.includes("BoxUsage:m6i.large"), "a usage type on the bill needs no public price");
});

test("a usual day leaves out one dear day, and follows what began or ended from its second day on", () => {
  const days = daysBetween("2026-12-11", "2026-12-21"), usual = (costs: number[]): number => billedUsage(costs.map((usd, index) => row(days[index], "EC2", "EUC1-BoxUsage:m6i.large", usd)), "unblended", days)[0].usualDay;
  assert.equal(usual([5, 5, 5, 5, 5, 5, 5, 5, 5, 90]), 5, "a job of one day");
  assert.equal(usual([5, 5, 5, 5, 5, 5, 5, 5, 90, 5]), 5, "and the day after it");
  for (const whole of [1, 2, 3, 4]) {
    const before = 9 - whole;
    assert.equal(usual([...Array(before).fill(0), 9, ...Array(whole).fill(20)]), 20, `something that began in the middle of a day, ${whole} whole days ago`);
    assert.equal(usual([...Array(before).fill(20), 9, ...Array(whole).fill(0)]), 0, `something that ended, ${whole} whole days ago`);
  }
  assert.equal(usual([10, 4, 4, 10, 10, 10, 10, 10, 3.9, 3.8]), 10, "a quiet weekend like the one before it");
});

test("each line of the bill counts once: as running, as metered or as a steady cost", () => {
  const usage = (service: string, name: string, usualDay: number) => ({ service, region: "eu-central-1", usage: name, usd: usualDay * 7, quantity: 1, usualDay });
  const EC2 = "Amazon Elastic Compute Cloud - Compute", billed = [usage(EC2, "BoxUsage:m6i.large", 24), usage("Amazon Bedrock", "Claude-input-tokens", 48), usage("Amazon Simple Storage Service", "TimedStorage-ByteHrs", 12)];
  const priced: PricedResource = { ...resource("i-1"), hourly: 0.5, size: "1" };
  const input = { at: 1, resources: [priced], regions: ["eu-central-1"], failures: [], billed, elsewhere: [], usage: [{ driver: "bedrock", what: "anthropic.claude-sonnet-5-6", region: "eu-central-1", hourly: 3, source: "billed" as const, shares: { "Amazon Bedrock": 1 } }] };
  const live = liveRate(input);
  near(live.hourly, 0.5 + 3 + 0.5);
  assert.deepEqual(live.services.map((rate) => [rate.service, rate.running, rate.metered, rate.steady]), [["Amazon Bedrock", 0, 3, 0], [EC2, 0.5, 0, 0], ["Amazon Simple Storage Service", 0, 0, 0.5]]);
  // When the instances could not be listed, the bill stands in for them.
  const blind = liveRate({ ...input, resources: [], failures: [{ kind: "instance", region: "eu-central-1", error: "no" }] });
  near(blind.services.find((rate) => rate.service === EC2)!.steady, 1);
});

const reading = (at: number, resources: PricedResource[], overrides: Partial<LiveRate> = {}): LiveRate => ({ at, hourly: 0, services: [], resources, usage: [], regions: ["eu-central-1"], failures: [], ...overrides });

test("what started, stopped and changed size is told apart, and what was not read says nothing", () => {
  const item = (id: string, overrides: Partial<PricedResource> = {}): PricedResource => ({ ...resource(id), hourly: 1, size: "1 m6i.large", ...overrides });
  const changes = resourceChanges(reading(1, [item("stays"), item("goes"), item("grows"), item("sleeps")]), reading(2, [item("stays", { hourly: 2 }), item("grows", { size: "1 m6i.xlarge", hourly: 3 }), item("sleeps", { running: false, size: "", hourly: 0 }), item("comes")]));
  assert.deepEqual(changes.map((change) => [change.resource.id, change.what, change.before, change.after]), [["grows", "changed", 1, 3], ["sleeps", "stopped", 1, 0], ["comes", "started", 0, 1], ["goes", "stopped", 1, 0]]);
  const failed = { failures: [{ kind: "instance", region: "eu-central-1", error: "no" }] };
  assert.deepEqual(resourceChanges(reading(1, [item("a")]), reading(2, [], failed)), [], "a list that failed does not stop anything");
  assert.deepEqual(resourceChanges(reading(1, [], failed), reading(2, [item("a")])), [], "and does not start anything afterwards");
});

const LIMITS = { minUsdPerDay: 5, minPercent: 40 };

test("an unusual billed day is found, with the usage that grew, and days in a row are one anomaly", () => {
  const names = daysBetween("2026-11-20", "2026-12-22"), cost = (name: string): number => name === "2026-12-15" || name === "2026-12-16" ? 60 : 20;
  const days = names.map((name) => day(name, { EC2: cost(name), Tax: name.endsWith("-01") ? 90 : 0 })), rows = names.flatMap((name) => [row(name, "EC2", "EUC1-BoxUsage:m6i.large", 20), ...(cost(name) > 20 ? [row(name, "EC2", "EUC1-BoxUsage:p5.48xlarge", 40)] : [])]);
  const found = dailyAnomalies({ days, rows, basis: "unblended", changes: [], limits: LIMITS });
  assert.equal(found.length, 1, "the monthly tax is not unusual");
  assert.equal(found[0].from, dayStart("2026-12-15"));
  assert.equal(found[0].to, dayStart("2026-12-17"));
  near(found[0].impact, 80);
  assert.match(found[0].causes[0], /p5\.48xlarge: \+\$40\.00 a day/);
  const going = dailyAnomalies({ days: days.map((item) => item.day === "2026-12-21" ? day(item.day, { EC2: 70 }) : item), rows, basis: "unblended", changes: [], limits: LIMITS });
  assert.equal(going.at(-1)!.to, null, "unusual on the last billed day is still going on");
});

test("small changes and normal noise are not anomalies", () => {
  const names = daysBetween("2026-11-20", "2026-12-22");
  const quiet = (cost: (index: number) => number) => dailyAnomalies({ days: names.map((name, index) => day(name, { EC2: cost(index) })), rows: [], basis: "unblended", changes: [], limits: LIMITS });
  assert.deepEqual(quiet((index) => index === 25 ? 24 : 20), [], "less than $5 more");
  assert.deepEqual(quiet((index) => index === 25 ? 130 : 100), [], "less than 40% more");
  assert.deepEqual(quiet((index) => index % 2 ? 100 : 200), [], "a cost that always swings");
});

test("a region that never cost anything is reported once", () => {
  const names = daysBetween("2026-11-20", "2026-12-22"), rows = [...names.map((name) => row(name, "eu-central-1", "EC2", 20)), row("2026-12-19", "us-west-2", "EC2", 9), row("2026-12-20", "us-west-2", "EC2", 9)];
  const found = newRegions(rows, "unblended", names, LIMITS);
  assert.deepEqual(found.map((item) => [item.region, item.actual, item.first]), [["us-west-2", 9, true]]);
});

const AT = Date.parse("2026-12-23T12:00:00Z");
/** What EC2 cost an hour at a time. */
const ec2At = (at: number, hourly: number): Sample => ({ at, hourly, services: { EC2: hourly } });
const ec2Now = (hourly: number, at = AT): LiveRate => reading(at, [], { hourly, services: [{ service: "EC2", hourly, running: hourly, metered: 0, steady: 0 }] });
/** Three days at $1 an hour, read once an hour until `hours` ago. */
const quietUntil = (hours: number): Sample[] => Array.from({ length: 72 }, (_, index) => ec2At(AT - (72 - index) * HOUR_MS, 1)).filter(({ at }) => at < AT - hours * HOUR_MS);
const jumps = (hourly: number, samples: Sample[], open: Anomaly[] = [], changes: ResourceChange[] = []) => liveAnomalies(ec2Now(hourly), samples, null, open, changes, LIMITS);

test("a jump is unusual once it has really cost the limit more, however high it is", () => {
  assert.deepEqual(jumps(5, quietUntil(0)), [], "one reading can be a glitch");
  assert.deepEqual(jumps(5, [...quietUntil(0.25), ec2At(AT - 14 * 60_000, 5)]), [], "machines that ran for some minutes: 93 cents, and not the $96 of a whole day");
  const bursts = Array.from({ length: 12 }, (_, index) => AT - (12 - index) * HOUR_MS).flatMap((at) => [ec2At(at, 5), ec2At(at + 15 * 60_000, 1)]);
  assert.deepEqual(jumps(5, [...quietUntil(12), ...bursts]), [], "as often as they like");
  const started = (name: string, at: number): ResourceChange => ({ id: name, at, what: "started", resource: { id: name, name, kind: "instance", service: "EC2", region: "eu-central-1", detail: "m5.large" }, before: 0, after: 2 });
  const [found, ...others] = jumps(5, [...quietUntil(2), ec2At(AT - 2 * HOUR_MS, 5)], [], [started("yesterday", AT - 20 * HOUR_MS), started("build", AT - 2 * HOUR_MS)]);
  assert.deepEqual([found.from, found.to, found.expected, others], [AT - 2 * HOUR_MS, null, 1, []]);
  near(found.impact, 8);
  assert.deepEqual(found.causes.map((cause) => cause.split(" ")[0]), ["build"], "what was started long before did not cause it");
});

test("a jump that goes on stays one entry until it is back, or until a week has made it usual", () => {
  const since = AT - 2 * HOUR_MS, high = [...quietUntil(2), ec2At(since, 5)], [found] = jumps(5, high);
  const stands = (hours: number, hourly: number, open: Anomaly) => {
    const at = AT + hours * HOUR_MS, samples = [...high, ...Array.from({ length: hours }, (_, index) => ec2At(AT + index * HOUR_MS, 5))].filter((sample) => sample.at >= at - LIVE_WEEK_MS), [item, ...others] = liveAnomalies(ec2Now(hourly, at), samples, null, [open], [], LIMITS);
    assert.deepEqual([item.id, item.from, others], [found.id, since, []]);
    return item;
  };
  const later = stands(48, 7, found);
  assert.deepEqual([later.to, later.actual], [null, 7]);
  near(later.impact, 4 * 50, "two days later its own hours are no reason to end it");
  assert.equal(stands(48, 1.1, later).to, AT + 48 * HOUR_MS);
  assert.equal(stands(7 * 24 - 3, 5, later).to, null);
  assert.equal(stands(7 * 24 - 2, 5, later).to, since + LIVE_WEEK_MS);
});

test("what is usual is taken from every hour once, however often it was read", () => {
  const busy = AT - 40 * HOUR_MS, readings = Array.from({ length: 119 }, (_, index) => ec2At(busy + (index + 1) * 30_000, 5));
  const samples = [...quietUntil(2), ...readings, ec2At(AT - 2 * HOUR_MS, 5)].sort((left, right) => left.at - right.at);
  assert.equal(jumps(5, samples)[0].expected, 1);
});

test("a new account is compared with its typical billed day until there is history", () => {
  const firstDay = (hourly: number) => liveAnomalies(ec2Now(hourly), [ec2At(AT - 2 * HOUR_MS, hourly)], { EC2: 24 }, [], [], LIMITS);
  assert.equal(firstDay(5)[0].expected, 1);
  assert.deepEqual(firstDay(1.9), [], "a busy hour of a usual day");
});

test("an incident longer than what is looked at stays one entry, and one that is over is not found again", () => {
  const entry = (from: string, to: string | null, impact: number): Anomaly => ({ id: `daily|EC2|${from}`, source: "daily", service: "EC2", region: "", from: dayStart(from), to: to === null ? null : dayStart(to), actual: 60, expected: 20, per: "day", impact, first: false, causes: [] });
  const long = { ...entry("2026-11-22", null, 1200), explanation: "A new cluster." }, now = dayStart("2026-12-24");
  // The 22nd of November is not looked at any more, so the bill shows the same incident from the 23rd on.
  assert.deepEqual(continueDaily([long], [entry("2026-11-23", null, 1160)], now).map(({ id, from, to, impact }) => ({ id, from, to, impact })), [{ id: long.id, from: long.from, to: null, impact: 1200 }]);
  const short = entry("2026-11-22", "2026-11-26", 160);
  assert.deepEqual(continueDaily([short], [entry("2026-11-24", "2026-11-26", 80)], now), [short]);
  const later = entry("2026-12-20", null, 40);
  assert.deepEqual(continueDaily([short], [later], now), [later], "another incident is another entry");
  assert.deepEqual(continueDaily([later], [], now), [{ ...later, to: now }], "the bill no longer finds it unusual");
});

test("the bill's later word about a live anomaly joins it instead of a second entry", () => {
  const live: Anomaly = { id: "jump|EC2|1", source: "live", service: "EC2", region: "", from: dayStart("2026-12-20") + HOUR_MS, to: null, actual: 5, expected: 1, per: "hour", impact: 96, first: false, causes: [], explanation: "A GPU was started." };
  const daily: Anomaly = { ...live, id: "daily|EC2|2026-12-20", source: "daily", from: dayStart("2026-12-20"), to: null, actual: 110, expected: 24, per: "day", impact: 86, explanation: undefined };
  const merged = mergeAnomalies([live], [daily]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, live.id);
  assert.deepEqual(merged[0].confirmed, { by: "daily", actual: 110, expected: 24, impact: 86 });
  assert.equal(mergeAnomalies(merged, [{ ...live, explanation: undefined, actual: 6 }])[0].explanation, "A GPU was started.", "the AI's words survive the next check");
});

/** The points of the lines and areas of a chart that have a class. */
const drawnPoints = (svg: unknown, name: string) => [...String(svg).matchAll(new RegExp(`class="${name}" d="([^"]+)"`, "g"))].map(([, path]) => [...path.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) })));

test("credits larger than the cost take the month below zero, inside its chart", () => {
  const days = [-40, 10, 12].map((usd, index) => ({ day: `2026-12-0${index + 1}`, usd, low: usd, high: usd, kind: "billed" }));
  const { svg, totals } = monthChart({ days, budget: null, width: 600, height: 230, label: "The month" }), [line] = drawnPoints(svg, "cost-line"), [area] = drawnPoints(svg, "cost-spent-area"), zero = Number(/class="cost-base"[^>]* y1="([\d.]+)"/.exec(String(svg))![1]);
  assert.deepEqual(totals.map(({ total }) => total), [-40, -30, -18]);
  assert.ok(line.every(({ y }) => y >= zero && y <= 206), `the plot ends at 206: ${line.map(({ y }) => y).join(", ")}`);
  assert.equal(area.at(-1)!.y, zero, "the area ends at zero and not at the foot of the chart");
});

test("readings hours apart are one line; only a pause that is longer than usual breaks it", () => {
  const drawn = (hours: number[]) => {
    const text = String(rateChart({ points: hours.map((hour) => ({ at: hour * HOUR_MS, value: 1 })), width: 600, height: 170, label: "The rate", time: String }).svg);
    return { lines: drawnPoints(text, "cost-line").length, dots: text.match(/class="cost-dot"/g)!.length };
  };
  assert.deepEqual(drawn([0, 6, 12, 18, 24]), { lines: 1, dots: 1 }, "read four times a day");
  assert.deepEqual(drawn([0, 1, 2, 12, 13]), { lines: 2, dots: 1 }, "off for ten hours");
  assert.deepEqual(drawn([0, 1, 2, 30]), { lines: 1, dots: 2 }, "a reading alone is a dot, and the last one has one of its own");
});

test("the amounts along an axis are never rounded", () => {
  const amounts = (high: number) => [...String(rateChart({ points: [0, 1].map((hour) => ({ at: hour * HOUR_MS, value: high })), width: 600, height: 170, label: "The rate", time: () => "" }).svg).matchAll(/>(\$[^<]+)</g)].map(([, amount]) => amount);
  assert.deepEqual(amounts(0.1), ["$0.000", "$0.025", "$0.050", "$0.075", "$0.100"]);
  assert.deepEqual(amounts(0.08), ["$0.00", "$0.02", "$0.04", "$0.06", "$0.08"]);
  assert.deepEqual(amounts(10), ["$0.00", "$2.50", "$5.00", "$7.50", "$10.00"]);
  assert.deepEqual(amounts(3000), ["$0", "$1,000", "$2,000", "$3,000"]);
  assert.deepEqual(amounts(10_000), ["$0", "$2.5K", "$5K", "$7.5K", "$10K"]);
});
