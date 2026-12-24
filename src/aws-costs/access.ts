// What this feature may read in AWS: the policy to give its user or role, and a test that tries each part of it once.
import { awsClient, type AwsClient } from "./aws-client.js";
import { readAwsAnomalies, readAwsForecast, readBilledCosts, type BilledRow } from "./billing.js";
import { credentialsFrom, type CredentialSource } from "./credentials.js";
import { readDatabaseUse } from "./database-use.js";
import { addDays, dayOf, HOUR_MS } from "./days.js";
import { readGuardDuty } from "./guardduty.js";
import { COLLECTORS, enabledRegions, readInventory } from "./inventory.js";
import { publicPrice } from "./prices.js";
import { regionSchema } from "./regions.js";
import { SOURCES, type Source } from "./store.js";
import { CHANGES_MADE, lookupEvents } from "./trail.js";
import { DRIVERS, readUnits } from "./usage.js";
import { xmlText } from "./xml.js";

const READS = ["ce:GetCostAndUsage", "ce:GetCostForecast", "ce:GetAnomalies", "cloudtrail:LookupEvents", "cloudwatch:GetMetricData", "ec2:DescribeRegions", "guardduty:GetFindings", "guardduty:ListDetectors", "guardduty:ListFindings", "pricing:GetProducts", "tag:GetResources"];

/** Everything the feature asks AWS for. It only reads, and none of it is what the account stores. */
export const ACCESS_POLICY = {
  Version: "2012-10-17",
  Statement: [{ Sid: "JointBobAwsCosts", Effect: "Allow", Action: [...READS, ...COLLECTORS.flatMap((collector) => collector.permissions)].sort(), Resource: "*" }],
};

/** The account and the user or role behind the credentials. */
export async function callerIdentity(aws: AwsClient): Promise<{ id: string; arn: string }> {
  const answer = await aws.query("sts", "us-east-1", "GetCallerIdentity", "2011-06-15");
  return { id: xmlText(answer, "GetCallerIdentityResult", "Account"), arn: xmlText(answer, "GetCallerIdentityResult", "Arn") };
}

/** Where most was billed, or us-east-1 when the bill does not tell. */
function busiestRegion(rows: BilledRow[]): string {
  const totals: Record<string, number> = {};
  for (const { name, unblended } of rows) if (regionSchema.safeParse(name).success) totals[name] = (totals[name] ?? 0) + unblended;
  return Object.keys(totals).sort((left, right) => totals[right] - totals[left])[0] ?? "us-east-1";
}

export interface AccessResult { account: { id: string; arn: string }; /** Where resources, usage and activity were tried. */ region: string; /** Why a source cannot be read, or null when it can. */ sources: Record<Source, string | null> }

/** Asks every source for a little. Throws when the credentials are not accepted at all. Without a region it asks where the project's costs are: companies often keep the other regions closed. */
export async function testAccess(credentials: CredentialSource, chosen: string | null): Promise<AccessResult> {
  const aws = awsClient(() => credentialsFrom(credentials)), now = Date.now(), today = dayOf(now), scope = { costBasis: "unblended" as const, includeCredits: true, tag: null, accounts: [] };
  const account = await callerIdentity(aws), bill = readBilledCosts(aws, scope, "region", addDays(today, -3), today);
  const region = chosen ?? await bill.then(({ rows }) => busiestRegion(rows), () => busiestRegion([]));
  const tries: Record<Source, () => Promise<unknown>> = {
    billing: () => bill,
    forecast: () => readAwsForecast(aws, scope, today, addDays(today, 2)),
    detector: () => readAwsAnomalies(aws, addDays(today, -1), today),
    resources: async () => {
      await enabledRegions(aws);
      const { failures, closed } = await readInventory(aws, [region], null);
      if (closed.length) throw new Error(`Your organization keeps ${region} closed with a service control policy`);
      if (failures.length) throw new Error(failures.map((failure) => `${failure.kind}: ${failure.error}`).join("; "));
    },
    prices: () => publicPrice(aws, region, { usage: "NatGateway-Hours", offer: "AmazonEC2", quantity: 1, per: "hour" }),
    usage: () => readUnits(aws, region, [DRIVERS.find((driver) => driver.id === "lambda")!], now - HOUR_MS, now, 300),
    activity: () => lookupEvents(aws, region, CHANGES_MADE, now - HOUR_MS, now, undefined),
    databases: () => readDatabaseUse(aws, region, now),
    security: () => lookupEvents(aws, region, ["EventSource", "secretsmanager.amazonaws.com"], now - HOUR_MS, now, undefined),
    guardduty: () => readGuardDuty(aws, region, now - HOUR_MS),
  };
  const results = await Promise.all(SOURCES.map(async (source) => [source, await tries[source]().then(() => null, (error: Error) => error.message)] as const));
  return { account, region, sources: Object.fromEntries(results) as AccessResult["sources"] };
}
