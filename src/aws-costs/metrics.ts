// CloudWatch's numbers. It charges for every metric it is asked for, however long the time is.
import type { AwsClient } from "./aws-client.js";

export const CLOUDWATCH_METRIC_USD = 0.01 / 1000;

/** One metric's values. `Id` is the question it answers; a search answers with a series for each metric it finds. */
export interface Series { Id: string; Label?: string; /** Seconds since 1970, one for each value. */ Timestamps: number[]; Values: number[] }

/** The answers to some questions about a time, page after page. */
export async function readSeries(aws: AwsClient, region: string, MetricDataQueries: object[], from: number, to: number): Promise<Series[]> {
  const found: Series[] = [];
  let NextToken: string | undefined;
  do {
    const page: { NextToken?: string; MetricDataResults: Series[] } = await aws.json("monitoring", region, "GraniteServiceVersion20100801.GetMetricData", { StartTime: from / 1000, EndTime: to / 1000, NextToken, MetricDataQueries });
    found.push(...page.MetricDataResults);
    NextToken = page.NextToken;
  } while (NextToken);
  return found;
}
