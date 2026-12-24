// Runs the AWS costs of the projects that follow them: checks, analyses and reports, each at the times its settings say.
// A check reads the account (../aws-costs/check.ts), looks for what is suspicious in it, compares what it found with the
// person's alerts and starts an analysis when something is unusual. What is done in the account is watched beside the checks
// (aws-cost-watch.ts). All of it runs as the person who set the costs up, with their credentials and channels.
import type { DatabaseSync } from "node:sqlite";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { readAwsCosts, type Reading } from "../aws-costs/check.js";
import type { AwsCostSettings, ReportPlan } from "../aws-costs/config.js";
import { DAY_MS } from "../aws-costs/days.js";
import { knownDays, snapshot } from "../aws-costs/snapshot.js";
import { watchUse } from "../aws-costs/watch.js";
import { forgetHistory, getMonitor, listMonitors, readLive, removeMonitor, saveRun, saveSettings, saveState, type Monitor } from "../aws-costs/store.js";
import { nextCronRun, type Schedule } from "../schedule.js";
import { closeAlertsWithoutRule, raiseAlerts, tellFailing } from "./aws-cost-alerts.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { sendScheduledReport } from "./aws-cost-reports.js";
import { analyseUnusual, costsMoved, costsMovedAt, endInstant, readHistoryNow, tellFound, watchWhatIsDue } from "./aws-cost-watch.js";
import { flags } from "./state.js";

const TICK_MS = 10_000;
/** Projects checked at the same time by their schedules. */
const CHECKS_AT_ONCE = 2;
/** A page that is open asks every minute; two pages do not double that. */
const VIEWER_CHECK_MS = 45_000;
/** Something was started or stopped in the account. In a busy one that goes on all day, so it is no more often than this. */
const MOVED_CHECK_MS = 60_000;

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
  const { days, forecast } = snapshot(db, monitor, now), anomalies = reading.anomalies.filter((item) => isNews(item, reading, now)), rules = settings.rules.filter(({ condition: { kind } }) => kind !== "question" && kind !== "suspicion");
  await raiseAlerts(db, monitor, project, rules, { days, before, forecast, live: reading.live, anomalies, suspicions: [], changes: reading.changes, events: reading.events, answers: {}, now });
  // Spending is unusual when two readings say so, and the second one does not wait for the schedule.
  if (reading.changes.length) costsMoved(projectId);
  // The costs are shown while the account is looked at, which takes longer.
  await awsCostsChanged(projectId);
  // The watch reads the event history on its own. The first check, and one that somebody asks for, wait for it.
  const [suspicions] = await Promise.all([watchUse(db, monitor, reading.regions, now), billing || !monitor.runs.watch ? readHistoryNow(projectId) : undefined]);
  await tellFound(db, monitor, project, { suspicions });
  // The first analysis has everything the first check found.
  if (settings.analysis.enabled && !getMonitor(db, projectId)?.runs.analysis) void analyseCosts(projectId, "scheduled");
  else if (reading.found.some((item) => isNews(item, reading, now)) || suspicions.some((item) => item.severity !== "low")) analyseUnusual(db, projectId, settings);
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

/** By the schedule, or because something was done since the last check that moves the bill. */
const checkIsDue = (monitor: Monitor, { at }: { at: number }, now: number): boolean => nextRun(monitor, "check", monitor.settings.schedule, at) <= now || costsMovedAt(monitor.projectId) > at && now - at >= MOVED_CHECK_MS;

function runWhatIsDue(monitor: Monitor, now: number): void {
  const { projectId, settings, state, runs } = monitor;
  watchWhatIsDue(monitor, now);
  if (!checks.has(projectId) && checks.size < CHECKS_AT_ONCE && (!state.check || checkIsDue(monitor, state.check, now))) void checkAwsCosts(projectId);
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
/** For whom and where instant events are made; null when they are not wanted. */
const instantAsked = ({ enabled, credentials, regions, security }: AwsCostSettings): string | null => enabled && security.enabled && security.instant ? JSON.stringify([credentials, regions]) : null;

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

/** Saves a project's settings in place of those that were saved at `replaces`, and reads again what they changed. Null, and nothing is saved, when they are not the current ones any more. Otherwise it answers what could not be taken out of the account of the instant events that are not wanted like this any more. */
export async function saveAwsCosts(projectId: string, ownerAccountId: string | null, settings: AwsCostSettings, replaces: number | null): Promise<string[] | null> {
  const db = await awsCostDatabase(), known = getMonitor(db, projectId), other = known !== undefined && followed(known.settings) !== followed(settings);
  if (other) await checks.get(projectId)?.done;
  // What could not be removed earlier is tried again.
  const instant = instantAsked(settings), instantEnds = known?.runs.instant !== undefined && known.updatedAt === replaces && (instant === null || instant !== instantAsked(known.settings)), left = instantEnds ? await endInstant(projectId) : [];
  const saved = getMonitor(db, projectId), before = saved?.settings, now = Date.now();
  if ((saved?.updatedAt ?? null) !== replaces) return null;
  if (other) forgetHistory(db, projectId);
  saveSettings(db, projectId, ownerAccountId, settings, now);
  countReportsFrom(db, projectId, before, settings, now);
  closeAlertsWithoutRule(db, projectId, settings, now);
  const bill = before !== undefined && billAsked(before) !== billAsked(settings);
  if (settings.enabled && (!before || other || bill || listAsked(before) !== listAsked(settings))) void checkAgain(projectId, bill);
  await awsCostsChanged(projectId);
  return left;
}

/** Stops following a project's costs and removes everything kept about them. Answers what could not be taken out of the account. */
export async function removeAwsCosts(projectId: string): Promise<string[]> {
  await checks.get(projectId)?.done;
  const left = await endInstant(projectId);
  removeMonitor(await awsCostDatabase(), projectId);
  await awsCostsChanged(projectId);
  return left;
}

/** Takes what was made in the account out of it before a project is deleted, while it is known whose credentials made it. The rest goes with the project. */
export async function leaveAwsAccount(projectId: string): Promise<void> {
  for (const what of await endInstant(projectId)) console.warn(`A project is deleted, and this is still in AWS. ${what}`);
}
