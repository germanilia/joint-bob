// Makes the reports about a project's AWS costs, when a person asks and when their schedule says.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Analysis } from "../aws-costs/analysis.js";
import type { ReportContent, ReportPlan } from "../aws-costs/config.js";
import { HOUR_MS } from "../aws-costs/days.js";
import { reportText } from "../aws-costs/report-page.js";
import { buildReport, reportInfo, type Report } from "../aws-costs/report.js";
import { deleteEntry, getMonitor, keepNewest, latestAnalysis, putEntry, readEntry, saveRun, type Monitor } from "../aws-costs/store.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { deliverCostMessage } from "./aws-cost-delivery.js";

const REPORTS_KEPT = 100;
/** An analysis this old still opens a report; an older one is made again first. */
const ANALYSIS_FRESH_MS = 12 * HOUR_MS;

async function summaryFor(db: DatabaseSync, { projectId, settings }: Monitor, content: ReportContent, now: number): Promise<{ analysis: Analysis | null; analysisError: string | null }> {
  if (!content.sections.includes("summary") || !settings.analysis.enabled) return { analysis: null, analysisError: null };
  const latest = latestAnalysis(db, projectId);
  if (latest && now - latest.at < ANALYSIS_FRESH_MS) return { analysis: latest, analysisError: null };
  const made = await analyseCosts(projectId, "report");
  return { analysis: made ?? null, analysisError: made ? null : getMonitor(db, projectId)?.runs.analysis?.error ?? null };
}

/** Makes a report from what is known now and keeps it. */
export async function createReport(db: DatabaseSync, monitor: Monitor, project: string, content: ReportContent, by: Report["by"]): Promise<Report> {
  const { projectId } = monitor, summary = await summaryFor(db, monitor, content, Date.now());
  const report = buildReport(db, monitor, project, content, { id: randomUUID(), at: Date.now(), by, ...summary });
  putEntry(db, projectId, "report", report.id, report.at, reportInfo(report));
  putEntry(db, projectId, "report-data", report.id, report.at, report);
  for (const kind of ["report", "report-data"] as const) keepNewest(db, projectId, kind, REPORTS_KEPT);
  await awsCostsChanged(projectId);
  return report;
}

const making = new Map<string, string>();
/** The name of the report being made for a project because a person asked, for its page. */
export const reportInWork = (projectId: string): string | null => making.get(projectId) ?? null;

/** Makes a report a person asked for. Its summary can take the AI a few minutes, so nobody waits for the answer: the report joins the list, or the reason there is none is kept. */
export async function makeAskedReport(db: DatabaseSync, monitor: Monitor, project: string, content: ReportContent): Promise<void> {
  const { projectId } = monitor, at = Date.now();
  making.set(projectId, content.name);
  let error: string | null = null;
  try { await awsCostsChanged(projectId); await createReport(db, monitor, project, content, "person"); }
  catch (failure) { error = (failure as Error).message; }
  making.delete(projectId);
  saveRun(db, projectId, (runs) => { runs.reports.asked = { at, error }; });
  await awsCostsChanged(projectId);
}

export const readReport = (db: DatabaseSync, projectId: string, id: string): Report | undefined => readEntry<Report>(db, projectId, "report-data", id);

export async function deleteReport(db: DatabaseSync, projectId: string, id: string): Promise<void> {
  for (const kind of ["report", "report-data"] as const) deleteEntry(db, projectId, kind, id);
  await awsCostsChanged(projectId);
}

/** A report whose time has come: made, kept and sent. How that went is kept with its plan. */
export async function sendScheduledReport(projectId: string, plan: ReportPlan): Promise<void> {
  const db = await awsCostDatabase(), at = Date.now();
  // Written down first: a restart in the middle must not send it twice.
  saveRun(db, projectId, (runs) => { runs.reports[plan.id] = { at, error: null }; });
  const failed = (error: string): void => saveRun(db, projectId, (runs) => { runs.reports[plan.id] = { at, error }; });
  try {
    await asCostOwner(projectId, async (_, monitor, project) => {
      const { name, period, sections } = plan, report = await createReport(db, monitor, project, { name, period, sections }, "schedule");
      const deliveries = await deliverCostMessage(projectId, monitor.ownerAccountId, plan.channels, { title: `${project}: ${name}`, text: reportText(report), page: "reports" });
      const problems = deliveries.filter((delivery) => delivery.status !== "sent");
      if (problems.length) failed(problems.map(({ channel, status, error }) => `${channel}: ${error ?? status}`).join("; "));
    });
  } catch (error) { failed((error as Error).message); }
  await awsCostsChanged(projectId);
}
