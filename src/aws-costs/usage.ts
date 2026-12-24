// Services billed by use (tokens, requests, bytes) have nothing running to list, so CloudWatch says how much they were
// used in the last hour. What a unit costs is what this account paid: the bill of the last days divided by the same
// metric over the same days. Until a service is on the bill, a typical public price stands in.
import type { AwsClient } from "./aws-client.js";
import { DAY_MS, dayStart, HOUR_MS } from "./days.js";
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
}

export const DRIVERS: Driver[] = [
  { id: "bedrock", label: "Bedrock tokens", service: "Amazon Bedrock", covers: /^(?!.*AgentCore).*Bedrock.*\|(?!.*(provisioned|reserved)).*token/i, prepaid: /Bedrock.*\|.*(provisioned|reserved)/i, typicalUsd: 3e-6, metrics: [
    // In input-token equivalents: how the prices of the four kinds of token relate for most models.
    { namespace: "AWS/Bedrock", name: "InputTokenCount", weight: 1 }, { namespace: "AWS/Bedrock", name: "OutputTokenCount", weight: 5 },
    { namespace: "AWS/Bedrock", name: "CacheReadInputTokenCount", weight: 0.1 }, { namespace: "AWS/Bedrock", name: "CacheWriteInputTokenCount", weight: 1.25 }] },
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
export interface MeteredUsage { driver: string; region: string; hourly: number; source: UnitCost["source"]; shares: Record<string, number> }

/** Use that costs less than this an hour is not worth its own CloudWatch requests; its usual billed day counts. */
export const WORTH_FOLLOWING_USD = 0.02;
export const CLOUDWATCH_METRIC_USD = 0.01 / 1000;
const LIVE_PERIOD_S = 300;

function query(metric: Metric, Id: string, Period: number): object {
  const { namespace: Namespace, name: MetricName, by, stat = "Sum" } = metric;
  if (by) return { Id, Expression: `SEARCH('{${Namespace},${by}} MetricName="${MetricName}"', '${stat}', ${Period})` };
  return { Id, MetricStat: { Metric: { Namespace, MetricName }, Period, Stat: stat } };
}

interface MetricPage { NextToken?: string; MetricDataResults: Array<{ Id: string; Values: number[] }> }

/** How many units each driver used in a region between two times, and how many metrics CloudWatch charges for. */
export async function readUnits(aws: AwsClient, region: string, drivers: Driver[], from: number, to: number, periodSeconds: number): Promise<{ units: Map<string, number>; metrics: number }> {
  const metrics = drivers.flatMap((driver) => driver.metrics.map((metric) => ({ driver, metric })));
  const units = new Map(drivers.map((driver) => [driver.id, 0]));
  let charged = metrics.filter(({ metric }) => !metric.by).length;
  let NextToken: string | undefined;
  do {
    const answer: MetricPage = await aws.json("monitoring", region, "GraniteServiceVersion20100801.GetMetricData", {
      StartTime: from / 1000, EndTime: to / 1000, NextToken, MetricDataQueries: metrics.map(({ metric }, index) => query(metric, `m${index}`, periodSeconds)) });
    for (const { Id, Values } of answer.MetricDataResults) {
      const { driver, metric } = metrics[Number(Id.slice(1))];
      // An average (capacity in use) counts for the hours it lasted; a sum is a count already.
      const hours = metric.stat === "Average" ? periodSeconds / 3600 : 1;
      units.set(driver.id, units.get(driver.id)! + sum(Values) * metric.weight * hours);
      if (metric.by) charged += 1;
    }
    NextToken = answer.NextToken;
  } while (NextToken);
  return { units, metrics: charged };
}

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
  const { units, metrics } = await readUnits(aws, region, drivers, dayStart(days[0]), dayStart(days[days.length - 1]) + DAY_MS, DAY_MS / 1000);
  const costs = drivers.filter((driver) => units.get(driver.id)! > 0).map((driver): UnitCost => {
    const lines = linesOf(driver, region, billed), total = sum(lines.map((line) => line.usd)), billedHourly = total / days.length / 24;
    const shares: Record<string, number> = total ? {} : { [driver.service]: 1 };
    if (total) for (const line of lines) shares[line.service] = (shares[line.service] ?? 0) + line.usd / total;
    return { driver: driver.id, region, usd: total / units.get(driver.id)!, source: "billed", shares, billedHourly, followed: billedHourly >= WORTH_FOLLOWING_USD };
  });
  return { costs, metrics };
}

/** A unit cost for a driver the bill has not seen yet. */
export const typicalCost = (driver: Driver, region: string): UnitCost => ({ driver: driver.id, region, usd: driver.typicalUsd, source: "typical", shares: { [driver.service]: 1 }, billedHourly: 0, followed: false });

/** What the drivers cost in a region at the pace of the last full hour. */
export async function readMeteredUsage(aws: AwsClient, region: string, costs: UnitCost[], now: number): Promise<{ usage: MeteredUsage[]; metrics: number }> {
  const drivers = DRIVERS.filter((driver) => costs.some((cost) => cost.driver === driver.id));
  const to = Math.floor(now / (LIVE_PERIOD_S * 1000)) * LIVE_PERIOD_S * 1000;
  const { units, metrics } = await readUnits(aws, region, drivers, to - HOUR_MS, to, LIVE_PERIOD_S);
  return { metrics, usage: costs.map((cost) => ({ driver: cost.driver, region, hourly: units.get(cost.driver)! * cost.usd, source: cost.source, shares: cost.shares })) };
}

/** Whether a line of the bill is one that this usage already accounts for. */
export function followedByUsage(line: BilledUsage, usage: MeteredUsage[]): boolean {
  return DRIVERS.some((driver) => driver.covers.test(lineKey(line)) && usage.some((item) => item.driver === driver.id && (driver.global || item.region === line.region)));
}
