// How much each database is used in an hour, against the two weeks before. Far more connections, far more data sent or far
// more reads than ever can mean that somebody copies it. What is asked inside a database, AWS does not know.
import type { AwsClient } from "./aws-client.js";
import { DAY_MS, HOUR_MS } from "./days.js";
import { median } from "./numbers.js";
import type { Suspicion } from "./suspicions.js";

interface Measure { namespace: string; by: string; metric: string; stat: "Maximum" | "Average" | "Sum"; /** Less than this is never worth a word. */ least: number; words(value: number): string }

const whole = (value: number): string => Math.round(value).toLocaleString("en-US");
/** The throughput metric counts bytes a second. */
const sent = (perSecond: number): string => `${(perSecond * 3600 / 1e9).toLocaleString("en-US", { maximumSignificantDigits: 3 })} GB sent in an hour`;

const MEASURES: Measure[] = [
  { namespace: "AWS/RDS", by: "DBInstanceIdentifier", metric: "DatabaseConnections", stat: "Maximum", least: 20, words: (value) => `${whole(value)} connections at once` },
  { namespace: "AWS/RDS", by: "DBInstanceIdentifier", metric: "NetworkTransmitThroughput", stat: "Average", least: 0.5e9 / 3600, words: sent },
  { namespace: "AWS/DynamoDB", by: "TableName", metric: "ConsumedReadCapacityUnits", stat: "Sum", least: 100_000, words: (value) => `${whole(value)} read units in an hour` },
];

interface Series { measure: Measure; name: string; points: Array<{ at: number; value: number }> }
interface MetricPage { NextToken?: string; MetricDataResults: Array<{ Id: string; Label: string; Timestamps: number[]; Values: number[] }> }

const HISTORY_MS = 14 * DAY_MS;

async function readSeries(aws: AwsClient, region: string, to: number): Promise<Series[]> {
  const series = new Map<string, Series>();
  let NextToken: string | undefined;
  do {
    const page: MetricPage = await aws.json("monitoring", region, "GraniteServiceVersion20100801.GetMetricData", { StartTime: (to - HISTORY_MS) / 1000, EndTime: to / 1000, NextToken,
      MetricDataQueries: MEASURES.map(({ namespace, by, metric, stat }, index) => ({ Id: `m${index}`, Label: `\${PROP('Dim.${by}')}`, Expression: `SEARCH('{${namespace},${by}} MetricName="${metric}"', '${stat}', 3600)` })) });
    for (const { Id, Label, Timestamps, Values } of page.MetricDataResults) {
      const known = series.get(`${Id}|${Label}`) ?? { measure: MEASURES[Number(Id.slice(1))], name: Label, points: [] };
      known.points.push(...Timestamps.map((time, index) => ({ at: time * 1000, value: Values[index] })));
      series.set(`${Id}|${Label}`, known);
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return [...series.values()];
}

/** Three days of hours are the least to say what is usual. */
const LEAST_HOURS = 72;

/** The last two hours of a database when they are far above everything until the day before. */
function unusual({ measure, name, points }: Series, region: string, to: number): Suspicion[] {
  const history = points.filter(({ at }) => at < to - DAY_MS).map(({ value }) => value), most = Math.max(...history), limit = Math.max(measure.least, most * 1.5, median(history) * 3);
  const [peak] = points.filter(({ at, value }) => at >= to - 2 * HOUR_MS && value > limit).sort((left, right) => right.value - left.value);
  if (!peak || history.length < LEAST_HOURS) return [];
  const subject = `${region}/${name} ${measure.metric}`;
  return [{ id: `database|${subject}|${peak.at}`, kind: "database", subject, severity: "medium", title: `The database ${name} is used far more than ever: ${measure.words(peak.value)}`, text: `The most in the two weeks before was ${measure.words(most)}. Somebody may be copying it, or a program lost its way.`,
    at: peak.at, last: peak.at + HOUR_MS, actor: "", from: "", region, service: measure.namespace === "AWS/RDS" ? "rds" : "dynamodb", events: [] }];
}

/** What is unusual about a region's databases, and how many metrics CloudWatch charges for. */
export async function readDatabaseUse(aws: AwsClient, region: string, now: number): Promise<{ found: Suspicion[]; metrics: number }> {
  const to = Math.floor(now / HOUR_MS) * HOUR_MS, series = await readSeries(aws, region, to);
  return { found: series.flatMap((item) => unusual(item, region, to)), metrics: series.length };
}
