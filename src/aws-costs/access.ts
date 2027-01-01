// What this feature may read in AWS: the policy to give its user or role, and a test that tries each part of it once.
import { awsClient, type AwsClient } from "./aws-client.js";
import { readAwsAnomalies, readAwsForecast, readBilledCosts, type BilledRow } from "./billing.js";
import { credentialsFrom, type CredentialSource } from "./credentials.js";
import { readDatabaseUse } from "./database-use.js";
import { addDays, dayOf, HOUR_MS } from "./days.js";
import { readGuardDuty } from "./guardduty.js";
import { COLLECTORS, enabledRegions, everythingIn, readInventory } from "./inventory.js";
import { publicPrice } from "./prices.js";
import { regionSchema } from "./regions.js";
import { machineGroups, serviceLimits } from "./scaling.js";
import { ecsServices } from "./standing.js";
import { SOURCES, type Source } from "./store.js";
import { CHANGES_MADE, lookupEvents } from "./trail.js";
import { DRIVERS, readUsed } from "./usage.js";
import { xmlText } from "./xml.js";

const READS = ["application-autoscaling:DescribeScalableTargets", "autoscaling:DescribeAutoScalingGroups", "autoscaling:DescribeScalingActivities", "ce:GetCostAndUsage", "ce:GetCostForecast", "ce:GetAnomalies", "cloudtrail:LookupEvents", "cloudwatch:GetMetricData", "ec2:DescribeRegions", "ecs:DescribeServices", "ecs:ListServices", "eks:DescribeNodegroup", "eks:ListNodegroups", "guardduty:GetFindings", "guardduty:ListDetectors", "guardduty:ListFindings", "pricing:GetProducts", "tag:GetResources"];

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

/** The number of the AWS account that credentials get into. */
export const accountBehind = async (credentials: CredentialSource): Promise<string> => (await callerIdentity(awsClient(() => credentialsFrom(credentials)))).id;

/** Where most was billed, or us-east-1 when the bill does not tell. */
function busiestRegion(rows: BilledRow[]): string {
  const totals: Record<string, number> = {};
  for (const { name, unblended } of rows) if (regionSchema.safeParse(name).success) totals[name] = (totals[name] ?? 0) + unblended;
  return Object.keys(totals).sort((left, right) => totals[right] - totals[left])[0] ?? "us-east-1";
}

/** What only the bill needs. Each request to it costs money, so it is only tried where it is read. */
const FROM_BILL: Source[] = ["billing", "forecast", "detector"];

export interface AccessResult { account: { id: string; arn: string }; /** Where resources, usage and activity were tried. */ region: string; /** Why a source cannot be read, or null when it can. */ sources: Partial<Record<Source, string | null>> }

/** Asks every source for a little, and the bill only where it is to be read. Throws when the credentials are not accepted at all. Without a region it asks where the bill says the costs are: companies often keep the other regions closed. */
export async function testAccess(credentials: CredentialSource, chosen: string | null, withBill: boolean): Promise<AccessResult> {
  const aws = awsClient(() => credentialsFrom(credentials)), now = Date.now(), today = dayOf(now), scope = { costBasis: "unblended" as const, includeCredits: true, tag: null, accounts: [], without: [] };
  const account = await callerIdentity(aws), bill = withBill ? readBilledCosts(aws, scope, "region", addDays(today, -3), today) : undefined;
  const region = chosen ?? await bill?.then(({ rows }) => busiestRegion(rows), () => busiestRegion([])) ?? busiestRegion([]);
  const tries: Record<Source, () => Promise<unknown>> = {
    billing: () => bill!,
    forecast: () => readAwsForecast(aws, scope, today, addDays(today, 2)),
    detector: () => readAwsAnomalies(aws, addDays(today, -1), today),
    resources: async () => {
      await enabledRegions(aws);
      const { failures, closed } = await readInventory(aws, everythingIn([region]), null);
      if (closed.length) throw new Error(`Your organization keeps ${region} closed with a service control policy`);
      if (failures.length) throw new Error(failures.map((failure) => `${failure.kind}: ${failure.error}`).join("; "));
    },
    scaling: () => Promise.all([machineGroups(aws, region), serviceLimits(aws, region)]),
    prices: () => publicPrice(aws, region, { usage: "NatGateway-Hours", offer: "AmazonEC2", quantity: 1, per: "hour" }),
    usage: () => readUsed(aws, region, [DRIVERS.find((driver) => driver.id === "lambda")!], now - HOUR_MS, now, 300),
    activity: () => lookupEvents(aws, region, CHANGES_MADE, now - HOUR_MS, now, undefined),
    // What else the monitors ask for (standing.ts) is only asked where there is something to ask about.
    health: () => Promise.all([ecsServices(aws, region), aws.query("autoscaling", region, "DescribeScalingActivities", "2011-01-01", { MaxRecords: "1" })]),
    databases: () => readDatabaseUse(aws, region, now),
    security: () => lookupEvents(aws, region, ["EventSource", "secretsmanager.amazonaws.com"], now - HOUR_MS, now, undefined),
    guardduty: () => readGuardDuty(aws, region, now - HOUR_MS),
  };
  const results = await Promise.all(SOURCES.filter((source) => withBill || !FROM_BILL.includes(source)).map(async (source) => [source, await tries[source]().then(() => null, (error: Error) => error.message)] as const));
  return { account, region, sources: Object.fromEntries(results) as AccessResult["sources"] };
}
