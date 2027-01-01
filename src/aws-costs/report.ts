// A report about a project's costs over a period. Its numbers are kept when it is made, so it stays what it was;
// report-page.ts draws it when someone opens it.
import type { DatabaseSync } from "node:sqlite";
import type { Analysis, AnalysisAnswer } from "./analysis.js";
import type { Anomaly } from "./anomalies.js";
import { periodDays, type Period, type ReportContent } from "./config.js";
import { UNBILLED, type Breakdown, type MonthForecast } from "./costs.js";
import { DAY_MS, dayOf, dayStart } from "./days.js";
import { addedHourly, type PricedResource, type ResourceChange } from "./live.js";
import { sift, type Alert } from "./rules.js";
import { asListed, gathered } from "./scaling.js";
import { breakdownOf, ofAll, rankedNames, snapshot } from "./snapshot.js";
import { NO_LIMIT, readEntries, type Board, type Monitor } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import type { Of } from "./together.js";

/** What a list of reports shows. */
export interface ReportInfo { id: string; at: number; name: string; by: "person" | "schedule"; period: Period; from: string; to: string; total: number }

export interface Report extends ReportInfo {
  project: string;
  /** The number of the AWS account or the id of the organization of OpenAI, or what the accounts are called. */
  account: string | null;
  /** What the accounts are called by the ids they have on the board, when there are several. Reports up to 2.406 have one account. */
  names?: Record<string, string>;
  /** Nothing of it is billed: the costs were calculated from what ran and was used. */
  calculated?: boolean;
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
  anomalies: Array<Of<Anomaly>>;
  suspicions: Array<Of<Suspicion>>;
  changes: Array<Of<ResourceChange>>;
  resources: Array<Of<PricedResource>>;
  idle: Array<Of<PricedResource>>;
  alerts: Alert[];
  analysis: { at: number; answer: AnalysisAnswer } | null;
  /** Why the summary the report was to have is missing. */
  analysisError: string | null;
}

const LISTED = 50;

/** What the accounts of a report are called in one line. */
const calledTogether = (monitors: Monitor[]): string | null => monitors.length === 1 ? monitors[0].state.account?.id ?? null : monitors.map(({ settings, state }) => `${settings.name} (${state.account?.id ?? "not read yet"})`).join(", ");

/** Puts a report about some accounts of a board together from what is known now. `analysis` is the summary it opens with. */
export function buildReport(db: DatabaseSync, { projectId, settings }: Board, monitors: Monitor[], project: string, content: ReportContent, made: { id: string; at: number; by: ReportInfo["by"]; analysis: Analysis | null; analysisError: string | null }): Report {
  const { sections, period, name } = content, { from, to } = periodDays(period, dayOf(made.at)), wants = (section: typeof sections[number]) => sections.includes(section);
  const known = snapshot(db, monitors, settings.monthlyBudgetUsd, made.at), { forecast, live } = known, since = dayStart(from), until = dayStart(to) + DAY_MS;
  const by = (dimension: string) => breakdownOf(db, known, dimension, from, to, false), services = by("usage"), regions = by("region");
  // What is stopped costs nothing itself. A price that is not known is worth a look.
  const resources = (live ? asListed(live) : []).filter((resource) => resource.hourly !== 0).sort((left, right) => (right.hourly ?? 0) - (left.hourly ?? 0));
  const range = { since, before: until, limit: NO_LIMIT }, inPeriod = <T extends object>(kind: "change" | "suspicion") => ofAll(monitors, (id) => readEntries<T>(db, id, kind, range));
  const { listed: found } = sift(settings.rules, { anomalies: ofAll(monitors, (id) => readEntries<Anomaly>(db, id, "anomaly")).filter((item) => item.from < until && (item.to ?? made.at) >= since), suspicions: inPeriod<Suspicion>("suspicion") });
  return {
    id: made.id, at: made.at, name, by: made.by, period, from, to, total: services.total, project, account: calledTogether(monitors), calculated: monitors.every((monitor) => !monitor.settings.bill.enabled), sections,
    ...(monitors.length > 1 ? { names: Object.fromEntries(monitors.map((monitor) => [monitor.id, monitor.settings.name])) } : {}), previousTotal: services.previousTotal, open: regions.rows.find((row) => row.name === UNBILLED)?.usd ?? 0,
    forecast, ranked: rankedNames(db, known, "usage"), services, regions: wants("regions") ? regions : null, accounts: wants("accounts") ? by("account") : null,
    anomalies: wants("anomalies") ? found.anomalies : [], suspicions: wants("anomalies") ? found.suspicions.sort((left, right) => right.last - left.last).slice(0, LISTED) : [],
    changes: wants("changes") ? gathered(inPeriod<ResourceChange>("change")).sort((left, right) => Math.abs(addedHourly(right) ?? 0) - Math.abs(addedHourly(left) ?? 0)).slice(0, LISTED) : [],
    resources: wants("resources") ? resources.slice(0, LISTED) : [], idle: wants("idle") ? resources.filter((resource) => resource.idle).slice(0, LISTED) : [],
    alerts: wants("alerts") ? readEntries<Alert>(db, projectId, "alert", range).filter(({ account }) => !account || monitors.some(({ id }) => id === account)).slice(0, LISTED) : [],
    analysis: made.analysis && { at: made.analysis.at, answer: made.analysis.answer }, analysisError: made.analysisError,
  };
}

export const reportInfo = ({ id, at, name, by, period, from, to, total }: Report): ReportInfo => ({ id, at, name, by, period, from, to, total });
