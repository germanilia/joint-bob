// Services billed by use (tokens, requests, bytes) have nothing running to list, so CloudWatch says how much they were
// used in the last hour. What a unit costs is what this account paid: the bill of the last days divided by the same
// metric over the same days. Where that is not known, tokens have the price of their model (bedrock.ts), and everything else
// has a typical public price.
import type { AwsClient } from "./aws-client.js";
import { readTokens, TOKENS, tokenPrice, type TokenPrices, type TokenUse } from "./bedrock.js";
import type { Spent } from "./calculated.js";
import { DAY_MS, dayOf, dayStart, HOUR_MS } from "./days.js";
import { readSeries } from "./metrics.js";
import { sum } from "./numbers.js";
import { lineKey, type BilledUsage } from "./prices.js";

interface Metric { namespace: string; name: string; /** The dimensions to add up over; an account-wide metric has none. */ by?: string; weight: number; stat?: "Average" }

export interface Driver {
  id: string;
  label: string;
  /** The service on the bill, for a unit cost the bill did not give. */
  service: string;
  /** What the bill calls this use, tested against "service|usage type". */
  covers: RegExp;
  /** What the bill calls the same use where its capacity is paid for by the hour, used or not. */
  prepaid?: RegExp;
  metrics: Metric[];
  /** A typical public price of one unit. */
  typicalUsd: number;
  /** Its metrics and its bill are not per region. */
  global?: boolean;
  /** Read with every reading, not only where it is known to cost something: it can cost a lot from one minute to the next. */
  always?: boolean;
}

export const DRIVERS: Driver[] = [
  { id: "bedrock", label: "Bedrock tokens", service: "Amazon Bedrock", covers: /^(?!.*AgentCore).*Bedrock.*\|(?!.*(provisioned|reserved)).*token/i, prepaid: /Bedrock.*\|.*(provisioned|reserved)/i, typicalUsd: 3e-6, always: true,
    // In input-token equivalents.
    metrics: Object.entries(TOKENS).map(([name, weight]) => ({ namespace: "AWS/Bedrock", name, weight })) },
  { id: "agentcore", label: "AgentCore run time", service: "Amazon Bedrock AgentCore", covers: /AgentCore\|\w+:Consumption-based:(vCPU|Memory)/, typicalUsd: 0.1276, metrics: [
    { namespace: "AWS/Bedrock-AgentCore", name: "CPUUsed-vCPUHours", by: "Service", weight: 1 }, { namespace: "AWS/Bedrock-AgentCore", name: "MemoryUsed-GBHours", by: "Service", weight: 0.1324 }] },
  { id: "lambda", label: "Lambda run time", service: "AWS Lambda", covers: /^AWS Lambda\|(Lambda-(Provisioned-)?GB-Second|Request)(-ARM)?$/, typicalUsd: 8.3e-9, metrics: [
    { namespace: "AWS/Lambda", name: "Duration", weight: 1 }] },
  { id: "nat-bytes", label: "NAT gateway traffic", service: "EC2 - Other", covers: /\|NatGateway-Bytes$/, typicalUsd: 4.5e-11, metrics: [
    { namespace: "AWS/NATGateway", name: "BytesInFromSource", by: "NatGatewayId", weight: 1 }, { namespace: "AWS/NATGateway", name: "BytesInFromDestination", by: "NatGatewayId", weight: 1 }] },
  { id: "lcu", label: "Load balancer capacity", service: "Amazon Elastic Load Balancing", covers: /\|LCUUsage$/, typicalUsd: 0.008, metrics: [
    { namespace: "AWS/ApplicationELB", name: "ConsumedLCUs", by: "LoadBalancer", weight: 1 }, { namespace: "AWS/NetworkELB", name: "ConsumedLCUs", by: "LoadBalancer", weight: 1 }] },
  { id: "dynamodb", label: "DynamoDB requests", service: "Amazon DynamoDB", covers: /^Amazon DynamoDB\|(IA-)?(Read|(Repl)?Write)RequestUnits$/, prepaid: /^Amazon DynamoDB\|(IA-)?(Read|(Repl)?Write)CapacityUnit-Hrs/, typicalUsd: 1.25e-7, metrics: [
    { namespace: "AWS/DynamoDB", name: "ConsumedReadCapacityUnits", by: "TableName", weight: 1 }, { namespace: "AWS/DynamoDB", name: "ConsumedWriteCapacityUnits", by: "TableName", weight: 5 }] },
  { id: "logs", label: "Log ingestion", service: "AmazonCloudWatch", covers: /^AmazonCloudWatch\|(DataProcessing|VendedLog)\w*-Bytes/, typicalUsd: 5e-10, metrics: [
    { namespace: "AWS/Logs", name: "IncomingBytes", weight: 1 }] },
  { id: "api-gateway", label: "API requests", service: "Amazon API Gateway", covers: /^Amazon API Gateway\|ApiGateway(Http)?Request$/, typicalUsd: 3.5e-6, metrics: [
    { namespace: "AWS/ApiGateway", name: "Count", by: "ApiName", weight: 1 }, { namespace: "AWS/ApiGateway", name: "Count", by: "ApiId", weight: 1 }] },
  { id: "aurora", label: "Aurora serverless capacity", service: "Amazon Relational Database Service", covers: /\|Aurora:ServerlessV2(IOOptimized)?Usage$/, typicalUsd: 0.12, metrics: [
    { namespace: "AWS/RDS", name: "ServerlessDatabaseCapacity", by: "DBInstanceIdentifier", weight: 1, stat: "Average" }] },
  { id: "cloudfront", label: "CloudFront traffic", service: "Amazon CloudFront", covers: /^Amazon CloudFront\|/, typicalUsd: 8.5e-11, global: true, metrics: [
    { namespace: "AWS/CloudFront", name: "BytesDownloaded", by: "DistributionId,Region", weight: 1 }] },
];

/** What a unit of a driver costs in a region, and which of the bill's services the money goes to. */
export interface UnitCost {
  driver: string; region: string; usd: number; source: "billed" | "typical"; shares: Record<string, number>;
  /** What it costs an hour on the bill. */
  billedHourly: number;
  /** Whether it costs enough, on the bill or when it was last looked at, for its use to be read all the time. */
  followed: boolean;
}
/** `what` is used: the driver, or the model whose tokens they are. `source` says where its price is from. */
export interface MeteredUsage { driver: string; what: string; region: string; hourly: number; source: UnitCost["source"] | "listed"; shares: Record<string, number> }

/** Use that costs less than this an hour is not worth its own CloudWatch requests; its usual billed day counts. */
export const WORTH_FOLLOWING_USD = 0.02;
/** CloudWatch counts most things by the minute. */
const MINUTE_S = 60, HOUR_S = 3600;

function query(metric: Metric, Id: string, Period: number): object {
  const { namespace: Namespace, name: MetricName, by, stat = "Sum" } = metric;
  if (by) return { Id, Expression: `SEARCH('{${Namespace},${by}} MetricName="${MetricName}"', '${stat}', ${Period})` };
  return { Id, MetricStat: { Metric: { Namespace, MetricName }, Period, Stat: stat } };
}

/** How many units a driver used in one period, and when that began. */
interface Used { driver: Driver; at: number; units: number }

/** How much each driver was used in a region between two times, period by period, and how many metrics CloudWatch charges for. */
export async function readUsed(aws: AwsClient, region: string, drivers: Driver[], from: number, to: number, periodSeconds: number): Promise<{ used: Used[]; metrics: number }> {
  const metrics = drivers.flatMap((driver) => driver.metrics.map((metric) => ({ driver, metric })));
  if (!metrics.length) return { used: [], metrics: 0 };
  const series = await readSeries(aws, region, metrics.map(({ metric }, index) => query(metric, `m${index}`, periodSeconds)), from, to), asked = (Id: string) => metrics[Number(Id.slice(1))];
  return {
    metrics: metrics.filter(({ metric }) => !metric.by).length + series.filter(({ Id }) => asked(Id).metric.by).length,
    used: series.flatMap(({ Id, Timestamps, Values }) => {
      const { driver, metric } = asked(Id);
      // An average (capacity in use) counts for the hours it lasted; a sum is a count already.
      return Values.map((value, index) => ({ driver, at: Timestamps[index] * 1000, units: value * metric.weight * (metric.stat === "Average" ? periodSeconds / 3600 : 1) }));
    }),
  };
}
const unitsOf = (used: Used[], driver: string): number => sum(used.filter((item) => item.driver.id === driver).map(({ units }) => units));

const linesOf = (driver: Driver, region: string, billed: BilledUsage[], names = driver.covers): BilledUsage[] =>
  billed.filter((line) => (driver.global || line.region === region) && names.test(lineKey(line)));

/** Whether the bill knows this use. Use within a free tier is on it, at nothing. */
const onBill = (driver: Driver, region: string, billed: BilledUsage[]): boolean =>
  linesOf(driver, region, billed).some((line) => line.quantity > 0) || Boolean(driver.prepaid && linesOf(driver, region, billed, driver.prepaid).length);

/** The drivers whose metrics are in this region. */
export const driversIn = (region: string): Driver[] => DRIVERS.filter((driver) => !driver.global || region === "us-east-1");

/** What a unit cost over whole billed days, for each driver that is on the bill there. That is nothing where the use is free, or where only its capacity is paid for. */
export async function calibrateUnits(aws: AwsClient, region: string, billed: BilledUsage[], days: string[]): Promise<{ costs: UnitCost[]; metrics: number }> {
  const drivers = driversIn(region).filter((driver) => onBill(driver, region, billed));
  if (!drivers.length) return { costs: [], metrics: 0 };
  const { used, metrics } = await readUsed(aws, region, drivers, dayStart(days[0]), dayStart(days[days.length - 1]) + DAY_MS, DAY_MS / 1000);
  const costs = drivers.filter((driver) => unitsOf(used, driver.id) > 0).map((driver): UnitCost => {
    const lines = linesOf(driver, region, billed), total = sum(lines.map((line) => line.usd)), billedHourly = total / days.length / 24;
    const shares: Record<string, number> = total ? {} : { [driver.service]: 1 };
    if (total) for (const line of lines) shares[line.service] = (shares[line.service] ?? 0) + line.usd / total;
    return { driver: driver.id, region, usd: total / unitsOf(used, driver.id), source: "billed", shares, billedHourly, followed: billedHourly >= WORTH_FOLLOWING_USD };
  });
  return { costs, metrics };
}

/** A unit cost for a driver the bill has not seen yet. */
export const typicalCost = (driver: Driver, region: string): UnitCost => ({ driver: driver.id, region, usd: driver.typicalUsd, source: "typical", shares: { [driver.service]: 1 }, billedHourly: 0, followed: false });

/** Finds the token prices of a region, once somebody asks for one. */
export type TokenPriceOf = (region: string) => Promise<TokenPrices>;

const BEDROCK = DRIVERS.find((driver) => driver.id === "bedrock")!;

/** What tokens cost by the price of their model. One that is not on the list has a typical price. */
const listedUsd = (prices: TokenPrices, { model, kind, tokens }: TokenUse): number => tokens * (tokenPrice(prices, model, kind) ?? BEDROCK.typicalUsd * TOKENS[kind]);

/** What each model's tokens cost in the last hour: at what this account paid for them, or by the list. */
async function readModels(aws: AwsClient, region: string, cost: UnitCost, to: number, priceOf: TokenPriceOf): Promise<{ usage: MeteredUsage[]; metrics: number }> {
  const { uses, metrics } = await readTokens(aws, region, to - HOUR_MS, to, MINUTE_S), listed = cost.source === "typical", prices = listed && uses.length ? await priceOf(region) : {};
  const base = { driver: BEDROCK.id, region, source: listed ? "listed" as const : cost.source, shares: cost.shares };
  const usage = [...new Set(uses.map(({ model }) => model))].map((model) => ({ ...base, what: model, hourly: sum(uses.filter((use) => use.model === model).map((use) => listed ? listedUsd(prices, use) : use.tokens * TOKENS[use.kind] * cost.usd)) }));
  return { metrics, usage: usage.length ? usage : [{ ...base, what: BEDROCK.label, hourly: 0 }] };
}

/** What the drivers cost in a region at the pace of the last full hour. */
export async function readMeteredUsage(aws: AwsClient, region: string, costs: UnitCost[], now: number, priceOf: TokenPriceOf): Promise<{ usage: MeteredUsage[]; metrics: number }> {
  const to = Math.floor(now / (MINUTE_S * 1000)) * MINUTE_S * 1000, tokens = costs.find((cost) => cost.driver === BEDROCK.id), others = costs.filter((cost) => cost !== tokens), driverOf = (cost: UnitCost): Driver => DRIVERS.find((driver) => driver.id === cost.driver)!;
  const [{ used, metrics }, models] = await Promise.all([readUsed(aws, region, others.map(driverOf), to - HOUR_MS, to, MINUTE_S), tokens ? readModels(aws, region, tokens, to, priceOf) : { usage: [], metrics: 0 }]);
  return { metrics: metrics + models.metrics, usage: [...models.usage, ...others.map((cost) => ({ driver: cost.driver, what: driverOf(cost).label, region, hourly: unitsOf(used, cost.driver) * cost.usd, source: cost.source, shares: cost.shares }))] };
}

/** What was used in a region between two times, hour by hour, at public prices. */
export async function readUsedHours(aws: AwsClient, region: string, from: number, to: number, priceOf: TokenPriceOf): Promise<{ spent: Spent[]; metrics: number }> {
  if (to <= from) return { spent: [], metrics: 0 };
  const [{ used, metrics }, tokens] = await Promise.all([readUsed(aws, region, driversIn(region).filter((driver) => driver !== BEDROCK), from, to, HOUR_S), readTokens(aws, region, from, to, HOUR_S)]), prices = tokens.uses.length ? await priceOf(region) : {};
  return { metrics: metrics + tokens.metrics, spent: [
    ...used.map(({ driver, at, units }) => ({ day: dayOf(at), service: driver.service, region, what: driver.label, usd: units * driver.typicalUsd, hours: 0 })),
    ...tokens.uses.map((use) => ({ day: dayOf(use.at), service: BEDROCK.service, region, what: use.model, usd: listedUsd(prices, use), hours: 0 })),
  ].filter(({ usd }) => usd > 0) };
}

/** Whether a line of the bill is one that this usage already accounts for. */
export function followedByUsage(line: BilledUsage, usage: MeteredUsage[]): boolean {
  return DRIVERS.some((driver) => driver.covers.test(lineKey(line)) && usage.some((item) => item.driver === driver.id && (driver.global || item.region === line.region)));
}
