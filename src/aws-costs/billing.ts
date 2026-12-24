// What AWS has billed, read from Cost Explorer: daily costs grouped several ways, AWS's own forecast and the anomalies
// its Cost Anomaly Detection found. Every request here costs $0.01, so the check asks a few times a day, not every minute.
import type { AwsClient } from "./aws-client.js";

/** One day's cost of one name (a service, region, account or tag value) and one detail under it. */
export interface BilledRow { dimension: string; day: string; name: string; detail: string; unblended: number; amortized: number; quantity: number; unit: string }

export interface BillingScope {
  costBasis: "unblended" | "amortized";
  includeCredits: boolean;
  /** Only what carries this tag, when set. */
  tag: { key: string; values: string[] } | null;
  /** Only these member accounts of an organization; all when empty. */
  accounts: string[];
  /** Without these, which are counted by themselves. */
  without: string[];
}

/** Cost Explorer answers in us-east-1 for every region. */
const REGION = "us-east-1";
export const COST_EXPLORER_REQUEST_USD = 0.01;

interface Money { Amount: string; Unit: string }
interface CostPage {
  NextPageToken?: string;
  ResultsByTime: Array<{ TimePeriod: { Start: string }; Groups: Array<{ Keys: string[]; Metrics: { UnblendedCost: Money; AmortizedCost: Money; UsageQuantity: Money } }> }>;
  DimensionValueAttributes?: Array<{ Value: string; Attributes: Record<string, string> }>;
}

function filterFor(scope: BillingScope): { Filter?: object } {
  const parts: object[] = [
    ...(scope.includeCredits ? [] : [{ Not: { Dimensions: { Key: "RECORD_TYPE", Values: ["Credit", "Refund"] } } }]),
    ...(scope.tag ? [{ Tags: { Key: scope.tag.key, Values: scope.tag.values } }] : []),
    ...(scope.accounts.length ? [{ Dimensions: { Key: "LINKED_ACCOUNT", Values: scope.accounts } }] : []),
    ...(scope.without.length ? [{ Not: { Dimensions: { Key: "LINKED_ACCOUNT", Values: scope.without } } }] : []),
  ];
  if (!parts.length) return {};
  return { Filter: parts.length > 1 ? { And: parts } : parts[0] };
}

/** How each dimension of the breakdown is asked for. The second group is what a person sees when they open one. */
function groupsOf(dimension: string): object[] {
  if (dimension.startsWith("tag:")) return [{ Type: "TAG", Key: dimension.slice(4) }, { Type: "DIMENSION", Key: "SERVICE" }];
  if (dimension === "region") return [{ Type: "DIMENSION", Key: "REGION" }, { Type: "DIMENSION", Key: "SERVICE" }];
  if (dimension === "account") return [{ Type: "DIMENSION", Key: "LINKED_ACCOUNT" }, { Type: "DIMENSION", Key: "SERVICE" }];
  return [{ Type: "DIMENSION", Key: "SERVICE" }, { Type: "DIMENSION", Key: "USAGE_TYPE" }];
}

/** What Cost Explorer calls the region of a cost that has none, or that belongs to all of them. */
export const NO_REGION = "No region", EVERY_REGION = "Global";
const PLACES: Record<string, string> = { NoRegion: NO_REGION, global: EVERY_REGION };

/** Daily costs from the first day up to, not including, the second, with the names AWS gives to member accounts. */
export async function readBilledCosts(aws: AwsClient, scope: BillingScope, dimension: string, from: string, to: string): Promise<{ rows: BilledRow[]; accountNames: Record<string, string>; requests: number }> {
  const rows: BilledRow[] = [];
  const accountNames: Record<string, string> = {};
  let token: string | undefined;
  let requests = 0;
  do {
    const page: CostPage = await aws.json("ce", REGION, "AWSInsightsIndexService.GetCostAndUsage", {
      TimePeriod: { Start: from, End: to }, Granularity: "DAILY", Metrics: ["UnblendedCost", "AmortizedCost", "UsageQuantity"],
      GroupBy: groupsOf(dimension), ...filterFor(scope), ...(token ? { NextPageToken: token } : {}),
    });
    requests += 1;
    for (const { Value, Attributes } of page.DimensionValueAttributes ?? []) if (Attributes.description) accountNames[Value] = Attributes.description;
    for (const { TimePeriod, Groups } of page.ResultsByTime) {
      for (const { Keys: [name, detail], Metrics } of Groups) {
        // A tag's group key is "key$value"; the value is empty for what does not carry the tag.
        rows.push({ dimension, day: TimePeriod.Start, name: dimension.startsWith("tag:") ? name.slice(name.indexOf("$") + 1) || "(no tag)" : dimension === "region" ? PLACES[name] ?? name : name, detail,
          unblended: Number(Metrics.UnblendedCost.Amount), amortized: Number(Metrics.AmortizedCost.Amount), quantity: Number(Metrics.UsageQuantity.Amount), unit: Metrics.UsageQuantity.Unit });
      }
    }
    token = page.NextPageToken;
  } while (token);
  return { rows, accountNames, requests };
}

export interface ForecastDay { day: string; usd: number; low: number; high: number }

/** AWS's own forecast for each day from today up to, not including, `to`, with the range it is 80% sure of. */
export async function readAwsForecast(aws: AwsClient, scope: BillingScope, today: string, to: string): Promise<ForecastDay[]> {
  const answer = await aws.json<{ ForecastResultsByTime: Array<{ TimePeriod: { Start: string }; MeanValue: string; PredictionIntervalLowerBound: string; PredictionIntervalUpperBound: string }> }>(
    "ce", REGION, "AWSInsightsIndexService.GetCostForecast", {
      TimePeriod: { Start: today, End: to }, Granularity: "DAILY", Metric: scope.costBasis === "amortized" ? "AMORTIZED_COST" : "UNBLENDED_COST",
      PredictionIntervalLevel: 80, ...filterFor(scope),
    });
  return answer.ForecastResultsByTime.map((item) => ({ day: item.TimePeriod.Start, usd: Number(item.MeanValue), low: Number(item.PredictionIntervalLowerBound), high: Number(item.PredictionIntervalUpperBound) }));
}

export interface AwsAnomaly { id: string; from: string; to: string; service: string; region: string; actual: number; expected: number; impact: number; causes: string[] }

/** What Cost Anomaly Detection found since a day. Empty for an account that has no monitor there. */
export async function readAwsAnomalies(aws: AwsClient, from: string, to: string): Promise<AwsAnomaly[]> {
  const answer = await aws.json<{ Anomalies: Array<{
    AnomalyId: string; AnomalyStartDate?: string; AnomalyEndDate?: string; DimensionValue?: string;
    RootCauses?: Array<{ Service?: string; Region?: string; LinkedAccountName?: string; LinkedAccount?: string; UsageType?: string }>;
    Impact: { TotalImpact?: number; TotalActualSpend?: number; TotalExpectedSpend?: number };
  }> }>("ce", REGION, "AWSInsightsIndexService.GetAnomalies", { DateInterval: { StartDate: from, EndDate: to }, MaxResults: 100 });
  return answer.Anomalies.map((item) => ({
    id: item.AnomalyId, from: item.AnomalyStartDate?.slice(0, 10) ?? from, to: item.AnomalyEndDate?.slice(0, 10) ?? to,
    service: item.RootCauses?.[0]?.Service ?? item.DimensionValue ?? "", region: item.RootCauses?.[0]?.Region ?? "",
    actual: item.Impact.TotalActualSpend ?? 0, expected: item.Impact.TotalExpectedSpend ?? 0, impact: item.Impact.TotalImpact ?? 0,
    causes: (item.RootCauses ?? []).map((cause) => [cause.UsageType, cause.Region, cause.LinkedAccountName ?? cause.LinkedAccount].filter(Boolean).join(", ")),
  }));
}
