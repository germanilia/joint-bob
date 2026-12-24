// A report about a project's AWS costs over a period. Its numbers are kept when it is made, so it stays what it was;
// report-page.ts draws it when someone opens it.
import type { DatabaseSync } from "node:sqlite";
import type { Analysis, AnalysisAnswer } from "./analysis.js";
import type { Anomaly } from "./anomalies.js";
import { periodDays, type Period, type ReportContent } from "./config.js";
import { UNBILLED, type Breakdown, type MonthForecast } from "./costs.js";
import { DAY_MS, dayOf, dayStart } from "./days.js";
import { addedHourly, type PricedResource, type ResourceChange } from "./live.js";
import type { Alert } from "./rules.js";
import { breakdownOf, rankedNames, snapshot } from "./snapshot.js";
import { readEntries, type Monitor } from "./store.js";
import type { Suspicion } from "./suspicions.js";

/** What a list of reports shows. */
export interface ReportInfo { id: string; at: number; name: string; by: "person" | "schedule"; period: Period; from: string; to: string; total: number }

export interface Report extends ReportInfo {
  project: string;
  account: string | null;
  sections: ReportContent["sections"];
  previousTotal: number | null;
  /** How much of the total was measured and not billed yet. */
  open: number;
  forecast: MonthForecast;
  /** The services with a colour of their own. */
  ranked: string[];
  services: Breakdown;
  regions: Breakdown | null;
  accounts: Breakdown | null;
  anomalies: Anomaly[];
  suspicions: Suspicion[];
  changes: ResourceChange[];
  resources: PricedResource[];
  idle: PricedResource[];
  alerts: Alert[];
  analysis: { at: number; answer: AnalysisAnswer } | null;
  /** Why the summary the report was to have is missing. */
  analysisError: string | null;
}

const LISTED = 50;

/** Puts a report together from what is known now. `analysis` is the summary it opens with. */
export function buildReport(db: DatabaseSync, monitor: Monitor, project: string, content: ReportContent, made: { id: string; at: number; by: ReportInfo["by"]; analysis: Analysis | null; analysisError: string | null }): Report {
  const { projectId } = monitor, { sections, period, name } = content, { from, to } = periodDays(period, dayOf(made.at)), wants = (section: typeof sections[number]) => sections.includes(section);
  const { days, forecast, live } = snapshot(db, monitor, made.at), since = dayStart(from), until = dayStart(to) + DAY_MS;
  const by = (dimension: string) => breakdownOf(db, monitor, days, dimension, from, to, false), services = by("usage"), regions = by("region");
  // What is stopped costs nothing itself. A price that is not known is worth a look.
  const resources = (live?.resources ?? []).filter((resource) => resource.hourly !== 0).sort((left, right) => (right.hourly ?? 0) - (left.hourly ?? 0));
  const inPeriod = <T>(kind: "change" | "alert" | "suspicion") => readEntries<T>(db, projectId, kind, { since, before: until, limit: 5000 });
  return {
    id: made.id, at: made.at, name, by: made.by, period, from, to, total: services.total, project, account: monitor.state.account?.id ?? null, sections, previousTotal: services.previousTotal, open: regions.rows.find((row) => row.name === UNBILLED)?.usd ?? 0,
    forecast, ranked: rankedNames(db, monitor, days, "usage", made.at), services, regions: wants("regions") ? regions : null, accounts: wants("accounts") ? by("account") : null,
    anomalies: wants("anomalies") ? readEntries<Anomaly>(db, projectId, "anomaly").filter((item) => item.from < until && (item.to ?? made.at) >= since) : [],
    suspicions: wants("anomalies") ? inPeriod<Suspicion>("suspicion").slice(0, LISTED) : [],
    changes: wants("changes") ? inPeriod<ResourceChange>("change").sort((left, right) => Math.abs(addedHourly(right) ?? 0) - Math.abs(addedHourly(left) ?? 0)).slice(0, LISTED) : [],
    resources: wants("resources") ? resources.slice(0, LISTED) : [], idle: wants("idle") ? resources.filter((resource) => resource.idle).slice(0, LISTED) : [],
    alerts: wants("alerts") ? inPeriod<Alert>("alert").slice(0, LISTED) : [],
    analysis: made.analysis && { at: made.analysis.at, answer: made.analysis.answer }, analysisError: made.analysisError,
  };
}

export const reportInfo = ({ id, at, name, by, period, from, to, total }: Report): ReportInfo => ({ id, at, name, by, period, from, to, total });
