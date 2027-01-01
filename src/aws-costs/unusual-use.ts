// What the bill shows besides unusual costs: services and regions that are on it for the first time, whatever they cost, and
// use that is many times what it was. An account that is misused often shows it there before it is expensive.
import { dayLabel } from "../../public/app/aws-cost-charts.js";
import type { Anomaly } from "./anomalies.js";
import { EVERY_REGION, NO_REGION, type BilledRow } from "./billing.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart } from "./days.js";
import { median, sum, usd } from "./numbers.js";
import { isScaled, type ScalingGroup } from "./scaling.js";
import type { Suspicion } from "./suspicions.js";

/** Not something that is used, and what this feature itself causes. */
const NOT_NEWS = new Set(["Tax", "AWS Cost Explorer", "AmazonCloudWatch", NO_REGION, EVERY_REGION]);
/** The days before a first one that must be known, and how long it is still worth a word. */
const DAYS_BEFORE = 14, NEWS_DAYS = 14;

/** What the bill calls a service that CloudTrail knows by a short name. */
const BILL_NAMES: Record<string, string> = { ec2: "elasticcomputecloud", s3: "simplestorageservice", rds: "relationaldatabaseservice", ecs: "elasticcontainerservice", eks: "elasticcontainerserviceforkubernetes", ecr: "containerregistry", es: "opensearch", aoss: "opensearch",
  sns: "simplenotificationservice", sqs: "simplequeueservice", ses: "simpleemailservice", kms: "keymanagementservice", logs: "cloudwatch", monitoring: "cloudwatch", states: "stepfunctions" };
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
export const sameService = (source: string, billed: string): boolean => plain(billed).includes(BILL_NAMES[source] ?? plain(source));

export interface Appeared { name: string; day: string }
export interface BillInput {
  /** The first day of each service and region on the bill, and from which day the bill is known. */
  services: Appeared[]; regions: Appeared[]; since: string;
  /** What was used in the last weeks, and the days whose bill is complete. */
  rows: BilledRow[]; days: string[];
  anomalies: Anomaly[];
  /** What scales by itself. */
  groups: ScalingGroup[];
  /** What was told already: CloudTrail knows of a first use a day before the bill does. */
  known: Suspicion[];
  now: number;
}

const fromBill = (kind: "new" | "usage", subject: string, day: string, severity: Suspicion["severity"], title: string, text: string, service: string, region = ""): Suspicion =>
  ({ id: `${kind}|${subject}|${day}`, kind, subject, severity, title, text, at: dayStart(day), last: dayStart(day) + DAY_MS, day, actor: "", from: "", region, service, events: [] });

function appeared({ services, regions, since, rows, anomalies, known, now }: BillInput): Suspicion[] {
  const isNews = ({ name, day }: Appeared): boolean => !NOT_NEWS.has(name) && day >= addDays(since, DAYS_BEFORE) && day >= addDays(dayOf(now), -NEWS_DAYS);
  const told = (is: (item: Suspicion) => boolean): boolean => known.some((item) => item.kind === "new" && item.events.length > 0 && is(item)), before = (day: string): string => `In the ${daysBetween(since, day).length} days before, the bill has nothing of it.`;
  return [
    ...services.filter((item) => isNews(item) && !told((earlier) => sameService(earlier.subject, item.name)) && !anomalies.some((anomaly) => anomaly.first && anomaly.service === item.name)).map(({ name, day }) =>
      fromBill("new", name, day, "medium", `New on the bill: ${name}`, `It was first used on ${dayLabel(day)} and has cost ${usd(sum(rows.filter((row) => row.name === name).map((row) => row.unblended)))} so far. ${before(day)}`, name)),
    ...regions.filter((item) => isNews(item) && !told((earlier) => earlier.subject === item.name) && !anomalies.some((anomaly) => anomaly.first && anomaly.region === item.name)).map(({ name, day }) =>
      fromBill("new", name, day, "medium", `New on the bill: the region ${name}`, `Something there was first used on ${dayLabel(day)}. ${before(day)}`, "", name)),
  ];
}

/** Many times what it was, on a day that cost at least this much. */
const TIMES_MOST = 3, TIMES_USUAL = 5, LEAST_USD = 0.25, DAYS_JUDGED = 3;

/** Use far above the two weeks before, where the cost of its service is not already told as unusual. */
function usedMore({ rows, days, anomalies, groups }: BillInput): Suspicion[] {
  const judged = days.slice(-DAYS_JUDGED), uses = new Map<string, Map<string, BilledRow>>();
  for (const row of rows) if (!isScaled(row, groups)) uses.set(`${row.name}|${row.detail}`, (uses.get(`${row.name}|${row.detail}`) ?? new Map<string, BilledRow>()).set(row.day, row));
  return [...uses].flatMap(([subject, byDay]) => judged.flatMap((day): Suspicion[] => {
    const row = byDay.get(day), at = days.indexOf(day), before = days.slice(at - DAYS_BEFORE, at).map((earlier) => byDay.get(earlier)?.quantity ?? 0), most = Math.max(...before);
    if (!row || at < DAYS_BEFORE || most <= 0 || row.unblended < LEAST_USD || row.quantity <= most * TIMES_MOST || row.quantity <= median(before) * TIMES_USUAL) return [];
    if (anomalies.some((item) => item.service === row.name && item.from <= dayStart(day) + DAY_MS && (item.to ?? Infinity) >= dayStart(day))) return [];
    const amount = (value: number): string => `${value.toLocaleString("en-US", { maximumSignificantDigits: 3 })} ${row.unit}`;
    return [fromBill("usage", subject, day, row.unblended >= 1 && row.quantity >= most * 10 ? "medium" : "low", `${row.name}: ${Math.round(row.quantity / most)} times the use of ${row.detail}`, `${amount(row.quantity)} on ${dayLabel(day)}, and at most ${amount(most)} on a day of the two weeks before. It cost ${usd(row.unblended)}.`, row.name)];
  }));
}

export const billSuspicions = (input: BillInput): Suspicion[] => [...appeared(input), ...usedMore(input)];
