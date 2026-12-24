// Runs the AWS costs of the projects that follow them: checks, analyses and reports, each at the times its settings say.
// A check reads the account (../aws-costs/check.ts) and looks for what is suspicious in it (../aws-costs/watch.ts), compares
// what it found with the person's alerts and starts an analysis when something is unusual. It runs as the person who set the costs up, with their credentials and channels.
import type { DatabaseSync } from "node:sqlite";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { readAwsCosts, type Reading } from "../aws-costs/check.js";
import type { AwsCostSettings, ReportPlan } from "../aws-costs/config.js";
import { DAY_MS, HOUR_MS } from "../aws-costs/days.js";
import { knownDays, snapshot } from "../aws-costs/snapshot.js";
import { watchAccount } from "../aws-costs/watch.js";
import { forgetHistory, getMonitor, listMonitors, readLive, removeMonitor, saveRun, saveSettings, saveState, type Monitor } from "../aws-costs/store.js";
import { nextCronRun, type Schedule } from "../schedule.js";
import { closeAlertsWithoutRule, raiseAlerts, tellFailing } from "./aws-cost-alerts.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { sendScheduledReport } from "./aws-cost-reports.js";
import { flags } from "./state.js";

const TICK_MS = 10_000;
/** Projects checked at the same time by their schedules. */
const CHECKS_AT_ONCE = 2;
/** A page that is open asks every minute; two pages do not double that. */
const VIEWER_CHECK_MS = 45_000;
/** Unusual spending that keeps turning up starts one analysis an hour at most. */
const ANALYSIS_PAUSE_MS = HOUR_MS;

/** Unusual spending worth telling: what goes on, and what a check found just after it ended. A first check finds a month of old ones, which are only shown. */
const isNews = (item: Anomaly, { found }: Reading, now: number): boolean => item.to === null || found.includes(item) && item.to > now - 3 * DAY_MS;

async function runCheck(db: DatabaseSync, monitor: Monitor, project: string, billing: boolean): Promise<void> {
  const { projectId, settings } = monitor, now = Date.now(), last = readLive(db, projectId), before = last ? knownDays(db, monitor, last.at) : [];
  let reading: Reading;
  try { reading = await readAwsCosts(db, monitor, billing, now); }
  catch (error) {
    if (monitor.state.failing?.since === now) console.warn(`The AWS costs of ${projectId} cannot be read`, error);
    await tellFailing(monitor, project, now);
    saveState(db, projectId, monitor.state);
    return;
  }
  const { days, forecast } = snapshot(db, monitor, now), anomalies = reading.anomalies.filter((item) => isNews(item, reading, now)), rulesOn = (suspicion: boolean) => settings.rules.filter(({ condition: { kind } }) => kind !== "question" && (kind === "suspicion") === suspicion);
  const input = { days, before, forecast, live: reading.live, anomalies, suspicions: [], changes: reading.changes, events: reading.events, answers: {}, now };
  await raiseAlerts(db, monitor, project, rulesOn(false), input);
  // The costs are shown while the account is looked at, which takes longer.
  await awsCostsChanged(projectId);
  const suspicions = (await watchAccount(db, monitor, reading.regions, now)).filter((item) => item.last > now - 3 * DAY_MS);
  await raiseAlerts(db, monitor, project, rulesOn(true), { ...input, suspicions });
  const analysed = getMonitor(db, projectId)?.runs.analysis?.at, unusual = settings.analysis.onAnomaly && (reading.found.some((item) => isNews(item, reading, now)) || suspicions.some((item) => item.severity !== "low"));
  if (settings.analysis.enabled && (analysed === undefined || unusual && now - analysed >= ANALYSIS_PAUSE_MS)) void analyseCosts(projectId, analysed === undefined ? "scheduled" : "anomaly");
}

/** Keeps why a check did not get to its end, for the page. */
async function checkFailed(projectId: string, error: Error): Promise<void> {
  console.error(`The AWS cost check of ${projectId} failed`, error);
  const db = await awsCostDatabase(), monitor = getMonitor(db, projectId);
  if (monitor) saveState(db, projectId, { ...monitor.state, check: { at: Date.now(), ms: 0, error: error.message } });
}

const checks = new Map<string, { billing: boolean; done: Promise<void> }>();
export const checkRunning = (projectId: string): boolean => checks.has(projectId);

/** Reads a project's costs now, or joins the check under way. `billing` reads the bill as well, which AWS charges for. */
export function checkAwsCosts(projectId: string, billing = false): Promise<void> {
  const going = checks.get(projectId);
  if (going) return billing && !going.billing ? going.done.then(() => checkAwsCosts(projectId, true)) : going.done;
  const done = (async () => {
    try { await asCostOwner(projectId, (db, monitor, project) => runCheck(db, monitor, project, billing)); }
    catch (error) { await checkFailed(projectId, error as Error); }
    finally {
      checks.delete(projectId);
      await awsCostsChanged(projectId);
    }
  })();
  checks.set(projectId, { billing, done });
  return done;
}

/** Someone looks at the project's costs, so they are kept current by the minute, whatever the schedule. */
export async function checkForViewer(projectId: string): Promise<void> {
  const monitor = getMonitor(await awsCostDatabase(), projectId);
  if (!monitor?.settings.enabled || !monitor.settings.live || Date.now() - (monitor.state.check?.at ?? 0) < VIEWER_CHECK_MS) return;
  void checkAwsCosts(projectId);
}

const nextRuns = new Map<string, { after: number; updatedAt: number; at: number }>();

/** When something runs next. Working it out walks the calendar minute by minute, so the answer is kept until the settings or the last run change. */
export function nextRun({ projectId, updatedAt }: Monitor, what: string, schedule: Schedule, after: number): number {
  const key = `${projectId}|${what}`, known = nextRuns.get(key);
  if (known?.after === after && known.updatedAt === updatedAt) return known.at;
  const at = nextCronRun(schedule, after);
  nextRuns.set(key, { after, updatedAt, at });
  return at;
}

function runWhatIsDue(monitor: Monitor, now: number): void {
  const { projectId, settings, state, runs } = monitor;
  if (!checks.has(projectId) && checks.size < CHECKS_AT_ONCE && (!state.check || nextRun(monitor, "check", settings.schedule, state.check.at) <= now)) void checkAwsCosts(projectId);
  // The first analysis follows the first check.
  if (settings.analysis.enabled && runs.analysis && nextRun(monitor, "analysis", settings.analysis.schedule, runs.analysis.at) <= now) void analyseCosts(projectId, "scheduled");
  for (const plan of settings.reports) if (plan.enabled && nextRun(monitor, plan.id, plan.schedule, runs.reports[plan.id].at) <= now) void sendScheduledReport(projectId, plan);
}

async function tick(): Promise<void> {
  if (!flags.startupReady || flags.updatePreparing) return;
  for (const monitor of listMonitors(await awsCostDatabase())) if (monitor.settings.enabled) runWhatIsDue(monitor, Date.now());
}

export function startAwsCosts(): void {
  setInterval(() => { void tick().catch((error) => console.error("The AWS costs schedule failed", error)); }, TICK_MS).unref();
}

/** Settings under which what was read so far is about other costs. */
const followed = ({ tag, accounts, includeCredits }: AwsCostSettings): string => JSON.stringify([tag, accounts, includeCredits]);
const billAsked = ({ credentials, costBasis, breakdownTags }: AwsCostSettings): string => JSON.stringify([credentials, costBasis, breakdownTags]);
const listAsked = ({ enabled, regions }: AwsCostSettings): string => JSON.stringify([enabled, regions]);

const planned = ({ enabled }: AwsCostSettings, plan: ReportPlan): string => JSON.stringify([enabled && plan.enabled, plan.schedule]);

/** From when each report counts to its next time. One that is new, that got other times or that was switched on again waits for the next one: what it was not there for is not missed. */
function countReportsFrom(db: DatabaseSync, projectId: string, before: AwsCostSettings | undefined, settings: AwsCostSettings, now: number): void {
  saveRun(db, projectId, (runs) => {
    runs.reports = Object.fromEntries(settings.reports.map((plan) => {
      const known = runs.reports[plan.id], earlier = before?.reports.find((item) => item.id === plan.id);
      return [plan.id, known && earlier && planned(before!, earlier) === planned(settings, plan) ? known : { at: now, error: known?.error ?? null }];
    }));
  });
}

/** Reads again what other settings changed. What a check under way asks for is still what the settings before said. */
async function checkAgain(projectId: string, billing: boolean): Promise<void> {
  await checks.get(projectId)?.done;
  await checkAwsCosts(projectId, billing);
}

/** Saves a project's settings in place of those that were saved at `replaces`, and reads again what they changed. False, and nothing is saved, when they are not the current ones any more. */
export async function saveAwsCosts(projectId: string, ownerAccountId: string | null, settings: AwsCostSettings, replaces: number | null): Promise<boolean> {
  const db = await awsCostDatabase(), known = getMonitor(db, projectId)?.settings, other = known !== undefined && followed(known) !== followed(settings);
  if (other) await checks.get(projectId)?.done;
  const saved = getMonitor(db, projectId), before = saved?.settings, now = Date.now();
  if ((saved?.updatedAt ?? null) !== replaces) return false;
  if (other) forgetHistory(db, projectId);
  saveSettings(db, projectId, ownerAccountId, settings, now);
  countReportsFrom(db, projectId, before, settings, now);
  closeAlertsWithoutRule(db, projectId, settings, now);
  const bill = before !== undefined && billAsked(before) !== billAsked(settings);
  if (settings.enabled && (!before || other || bill || listAsked(before) !== listAsked(settings))) void checkAgain(projectId, bill);
  await awsCostsChanged(projectId);
  return true;
}

/** Stops following a project's costs and removes everything kept about them. */
export async function removeAwsCosts(projectId: string): Promise<void> {
  await checks.get(projectId)?.done;
  removeMonitor(await awsCostDatabase(), projectId);
  await awsCostsChanged(projectId);
}
