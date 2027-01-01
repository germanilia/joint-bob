// Runs the AWS costs of the projects that follow them: checks, analyses and reports, each at the times its settings say.
// A check reads an account (../aws-costs/check.ts), looks for what is suspicious in it, compares what it found with the
// person's alerts and starts an analysis when something is unusual. What is done in the account is watched beside the checks
// (aws-cost-watch.ts), and what that can have changed is looked at right away. All of it runs as the person who set the costs
// up, with their credentials and channels.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { isMonitor } from "../../public/app/aws-costs-monitors.js";
import { accountBehind } from "../aws-costs/access.js";
import type { Anomaly } from "../aws-costs/anomalies.js";
import { readAwsCosts, readChanged, type Place, type Reading } from "../aws-costs/check.js";
import { accountSettings, isAbout, type AccountSettings, type AwsCostSettings, type ReportPlan } from "../aws-costs/config.js";
import type { CostDay } from "../aws-costs/costs.js";
import { DAY_MS } from "../aws-costs/days.js";
import { watchOpenAi } from "../aws-costs/openai-watch.js";
import { knownDays } from "../aws-costs/snapshot.js";
import { watchList, watchUse } from "../aws-costs/watch.js";
import { forgetCosts, forgetHistory, getBoard, getMonitor, listBoards, monitorsOf, readLive, removeBoard, saveBoard, saveBoardRun, saveState, type Board, type Monitor, type Owner } from "../aws-costs/store.js";
import { nextCronRun, type Schedule } from "../schedule.js";
import { closeUnchecked, raiseAlerts, tellFailing } from "./aws-cost-alerts.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { sendScheduledReport } from "./aws-cost-reports.js";
import { analyseUnusual, costsMovedAt, costsRead, endInstant, readHistoryNow, setUpInstant, tellFound, watchWhatIsDue } from "./aws-cost-watch.js";
import { flags } from "./state.js";

const TICK_MS = 5_000;
/** Accounts checked at the same time by themselves. */
const CHECKS_AT_ONCE = 4;
/** With a schedule, a page that is open has an account checked every minute; two pages do not double that. */
const VIEWER_CHECK_MS = 45_000;
/** Everything is read again this long after something was done in the account: some of it takes AWS that long. */
const MOVED_CHECK_MS = 60_000;
/** Whoever builds something makes one thing after the other, so looks at what they changed begin at least this far apart. */
const LOOK_PAUSE_MS = 5_000;

// ---- one reading ----

/** Unusual spending worth telling: what goes on, and what a check found just after it ended. A first check finds a month of old ones, which are only shown. */
const isNews = (item: Anomaly, { found }: Reading, now: number): boolean => item.to === null || found.includes(item) && item.to > now - 3 * DAY_MS;

/** The days of an account as they were known after its last reading. */
function daysBefore(db: DatabaseSync, monitor: Monitor): CostDay[] {
  const last = readLive(db, monitor.id);
  return last ? knownDays(db, monitor, last.at) : [];
}

/** Tells what a reading found, and answers whether something of it is unusual. */
async function tellReading(db: DatabaseSync, monitor: Monitor, project: string, reading: Reading, before: CostDay[], now: number): Promise<boolean> {
  const { id, projectId, settings } = monitor, { changes, events } = reading, anomalies = reading.anomalies.filter((item) => isNews(item, reading, now)), listed = watchList(db, monitor, reading, now);
  const rules = settings.rules.filter((rule) => isAbout(rule, id) && !["question", "suspicion", "event"].includes(rule.condition.kind));
  await Promise.all([raiseAlerts(db, getBoard(db, projectId)!, project, rules, { account: id, before, anomalies, changes }), tellFound(db, monitor, project, { events, suspicions: listed })]);
  await awsCostsChanged(projectId);
  return listed.length > 0 || reading.found.some((item) => isNews(item, reading, now));
}

/** The first analysis has everything that the first checks of all the accounts found. */
function awaitsFirstAnalysis(db: DatabaseSync, projectId: string): boolean {
  const board = getBoard(db, projectId);
  return board !== undefined && board.settings.analysis.enabled && !board.runs.analysis && monitorsOf(db, board).every(({ settings, state }) => !settings.enabled || state.check !== undefined);
}

async function runCheck(db: DatabaseSync, monitor: Monitor, project: string, billing: boolean): Promise<void> {
  const { id, projectId } = monitor, now = Date.now(), before = daysBefore(db, monitor);
  costsRead(id);
  let reading: Reading;
  try { reading = await readAwsCosts(db, monitor, billing, now); }
  catch (error) {
    if (monitor.state.failing?.since === now) console.warn(`The account ${id} of ${projectId} cannot be read`, error);
    await tellFailing(monitor, project, now);
    saveState(db, id, monitor.state);
    return;
  }
  // The costs are shown while the account is looked at, which takes longer.
  const unusual = await tellReading(db, monitor, project, reading, before, now);
  // What was done at OpenAI is read with the check, and told before the bill is looked at, which knows the same new models.
  const seen = monitor.settings.service ? await watchOpenAi(db, monitor, reading.live, now) : { events: [], suspicions: [] };
  await tellFound(db, monitor, project, seen);
  // Of AWS the watch reads the event history on its own. The first check, and one that somebody asks for, wait for it.
  const [suspicions] = await Promise.all([watchUse(db, monitor, reading.regions, now), billing || !monitor.runs.watch ? readHistoryNow(id) : undefined]);
  await tellFound(db, monitor, project, { suspicions });
  if (awaitsFirstAnalysis(db, projectId)) void analyseCosts(projectId, "scheduled");
  else if (unusual || [...seen.suspicions, ...suspicions].some((item) => item.severity !== "low")) analyseUnusual(db, projectId);
}

/** Looks at what can be different after something was done. */
async function runLook(db: DatabaseSync, monitor: Monitor, project: string, places: Place[]): Promise<void> {
  const now = Date.now(), before = daysBefore(db, monitor), reading = await readChanged(db, monitor, places, now);
  if (reading && await tellReading(db, monitor, project, reading, before, now)) analyseUnusual(db, monitor.projectId);
}

/** Keeps why a check did not get to its end, for the page. */
async function checkFailed(id: string, error: Error): Promise<void> {
  console.error(`The check of the account ${id} failed`, error);
  const db = await awsCostDatabase(), monitor = getMonitor(db, id);
  if (monitor) saveState(db, id, { ...monitor.state, check: { at: Date.now(), ms: 0, error: error.message } });
}

// ---- one reading of an account after the other ----

/** A whole check, with the bill when it is wanted, or a look at some places. */
interface Job { whole: boolean; billing: boolean; places: Place[]; done: Promise<void> }
const running = new Map<string, Job>(), waiting = new Map<string, Job>();
const lookedAt = new Map<string, number>();

async function runJob(id: string, { whole, billing, places }: Job): Promise<void> {
  try { await asCostOwner(id, (db, monitor, project) => whole ? runCheck(db, monitor, project, billing) : runLook(db, monitor, project, places)); }
  catch (error) {
    // The next check finds what a look did not.
    if (whole) await checkFailed(id, error as Error); else console.warn(`What was changed in the AWS account ${id} could not be looked at`, error);
  }
}

/** Lets the open pages know that an account is not being read any more. */
async function checkEnded(id: string): Promise<void> {
  const monitor = getMonitor(await awsCostDatabase(), id);
  if (monitor) await awsCostsChanged(monitor.projectId);
}

/** Has something read once what goes on is done. What is asked for until then is read together. */
function read(id: string, wanted: Omit<Job, "done">): Promise<void> {
  const going = running.get(id), known = waiting.get(id);
  if (known) {
    Object.assign(known, { whole: known.whole || wanted.whole, billing: known.billing || wanted.billing, places: [...known.places, ...wanted.places] });
    return known.done;
  }
  const job: Job = { ...wanted, done: Promise.resolve() };
  job.done = (async () => {
    await going?.done;
    if (!job.whole) await wait(Math.max(0, (lookedAt.get(id) ?? 0) + LOOK_PAUSE_MS - Date.now()));
    waiting.delete(id);
    running.set(id, job);
    if (!job.whole) lookedAt.set(id, Date.now());
    await runJob(id, job);
    running.delete(id);
    if (job.whole) void checkEnded(id);
  })();
  waiting.set(id, job);
  return job.done;
}

export const checkRunning = (id: string): boolean => Boolean(running.get(id)?.whole || waiting.get(id)?.whole);

/** Reads an account now, or joins the check under way. `billing`: every region and every service, and the bill where it is read, which AWS charges for. */
export function checkAwsCosts(id: string, billing = false): Promise<void> {
  const going = running.get(id);
  return going?.whole && (going.billing || !billing) ? going.done : read(id, { whole: true, billing, places: [] });
}

/** Reads only what can be different after something was done at some places. */
export const lookAt = (id: string, places: Place[]): Promise<void> => read(id, { whole: false, billing: false, places });

/** Waits until nothing of an account is read. */
const settled = async (id: string): Promise<void> => (waiting.get(id) ?? running.get(id))?.done;

/** Someone looks at the board, so what is read by a schedule is kept current by the minute. */
export async function checkForViewer(projectId: string): Promise<void> {
  const db = await awsCostDatabase(), board = getBoard(db, projectId);
  for (const { id, settings, state } of board ? monitorsOf(db, board) : []) if (settings.enabled && settings.scanSeconds === null && settings.live && Date.now() - (state.check?.at ?? 0) >= VIEWER_CHECK_MS) void checkAwsCosts(id);
}

// ---- when ----

const nextRuns = new Map<string, { after: number; updatedAt: number; at: number }>();

/** When something runs next by its schedule. Working it out walks the calendar minute by minute, so the answer is kept until the settings or the last run change. */
export function nextRun(what: string, { updatedAt }: Pick<Board, "updatedAt">, schedule: Schedule, after: number): number {
  const known = nextRuns.get(what);
  if (known?.after === after && known.updatedAt === updatedAt) return known.at;
  const at = nextCronRun(schedule, after);
  nextRuns.set(what, { after, updatedAt, at });
  return at;
}
export const nextAnalysis = (board: Board, after: number): number => nextRun(`${board.projectId}|analysis`, board, board.settings.analysis.schedule, after);
export const nextReport = (board: Board, plan: ReportPlan): number => nextRun(plan.id, board, plan.schedule, board.runs.reports[plan.id].at);
/** When an account is checked next. */
export const nextCheck = (monitor: Monitor, after: number): number => monitor.settings.scanSeconds === null ? nextRun(monitor.id, monitor, monitor.settings.schedule, after) : after + monitor.settings.scanSeconds * 1000;

/** By its interval or schedule, or because something was done since the last check that moves the bill. */
const checkIsDue = (monitor: Monitor, now: number): boolean => !checkRunning(monitor.id) && (!monitor.state.check || nextCheck(monitor, monitor.state.check.at) <= now || now - (costsMovedAt(monitor.id) ?? now) >= MOVED_CHECK_MS);

/** Boards that are being saved or removed. Nothing begins for them until that is done. */
const changing = new Set<string>();

function writeWhatIsDue(board: Board, now: number): void {
  const { projectId, settings, runs } = board;
  // The first analysis follows the first checks.
  if (settings.analysis.enabled && runs.analysis && nextAnalysis(board, runs.analysis.at) <= now) void analyseCosts(projectId, "scheduled");
  for (const plan of settings.reports) if (plan.enabled && nextReport(board, plan) <= now) void sendScheduledReport(projectId, plan);
}

async function tick(): Promise<void> {
  if (!flags.startupReady || flags.updatePreparing) return;
  const db = await awsCostDatabase(), now = Date.now(), boards = listBoards(db).filter(({ projectId, settings }) => settings.enabled && !changing.has(projectId)), monitors = boards.flatMap((board) => monitorsOf(db, board)).filter(({ settings }) => settings.enabled);
  for (const monitor of monitors) watchWhatIsDue(monitor, now);
  // Whoever was read the longest ago comes first.
  const due = monitors.filter((monitor) => checkIsDue(monitor, now)).sort((left, right) => (left.state.check?.at ?? 0) - (right.state.check?.at ?? 0)), busy = [...running.values()].filter((job) => job.whole).length;
  for (const { id } of due.slice(0, Math.max(0, CHECKS_AT_ONCE - busy))) void checkAwsCosts(id);
  for (const board of boards) writeWhatIsDue(board, now);
}

export function startAwsCosts(): void {
  setInterval(() => { void tick().catch((error) => console.error("The AWS costs schedule failed", error)); }, TICK_MS).unref();
}

// ---- settings ----

/** Settings under which what was read so far is about other costs. */
const costsMeant = ({ tag, members, includeCredits }: AccountSettings): string => JSON.stringify([tag, members, includeCredits]);
const billAsked = ({ credentials, costBasis, breakdownTags }: AccountSettings): string => JSON.stringify([credentials, costBasis, breakdownTags]);
const listAsked = ({ enabled, regions }: AccountSettings): string => JSON.stringify([enabled, regions]);
/** What the monitors look for, which the person wants to see as soon as they saved it. An organization of OpenAI has none of what they watch. */
const healthAsked = ({ service, rules }: AccountSettings): string => service ? "" : JSON.stringify(rules.filter((rule) => rule.enabled && isMonitor(rule)).map(({ accounts, condition }) => [accounts, condition]));
/** Where instant events are made; null when they are not wanted. */
const instantAsked = ({ enabled, regions, security }: AccountSettings): string | null => enabled && security.enabled && security.instant ? JSON.stringify(regions) : null;

const planned = ({ enabled }: AwsCostSettings, plan: ReportPlan): string => JSON.stringify([enabled && plan.enabled, plan.schedule]);

/** From when each report counts to its next time. One that is new, that got other times or that was switched on again waits for the next one: what it was not there for is not missed. */
function countReportsFrom(db: DatabaseSync, projectId: string, before: AwsCostSettings | undefined, settings: AwsCostSettings, now: number): void {
  saveBoardRun(db, projectId, (runs) => {
    runs.reports = Object.fromEntries(settings.reports.map((plan) => {
      const known = runs.reports[plan.id], earlier = before?.reports.find((item) => item.id === plan.id);
      return [plan.id, known && earlier && planned(before!, earlier) === planned(settings, plan) ? known : { at: now, error: known?.error ?? null }];
    }));
  });
}

/** Reads again what other settings changed. What a check under way asks for is still what the settings before said. */
async function checkAgain(id: string, billing: boolean): Promise<void> {
  await running.get(id)?.done;
  await checkAwsCosts(id, billing);
}

/** Does something with a board that nothing may begin for meanwhile. */
async function whileChanging<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  changing.add(projectId);
  try { return await work(); } finally { changing.delete(projectId); }
}

/** Takes what was made for instant events out of some accounts. Answers what could not be. What could not be removed earlier is tried again. */
const endInstants = async (monitors: Monitor[]): Promise<string[]> => (await Promise.all(monitors.filter(({ runs }) => runs.instant).map(({ id }) => endInstant(id)))).flat();

const sameCredentials = (one: AccountSettings, other: AccountSettings): boolean => isDeepStrictEqual(one.credentials, other.credentials);

/** Whether new settings still get into the AWS account in which instant events were made: with the same credentials, or with others for the same account. */
async function getsIn({ settings, runs: { instant } }: Monitor, next: AccountSettings | undefined): Promise<boolean> {
  if (!instant || !next) return false;
  return sameCredentials(settings, next) || await accountBehind(next.credentials).catch(() => null) === instant.accountId;
}

/** Saves a board in place of the one that was saved at `replaces`, and reads again what that changed. Null, and nothing is saved, when that is not the current one any more. Otherwise it answers what could not be taken out of the accounts of the instant events that are not wanted like this any more. */
export async function saveAwsCosts(projectId: string, owner: Owner, settings: AwsCostSettings, replaces: number | null): Promise<string[] | null> {
  const db = await awsCostDatabase(), isCurrent = (board: Board | undefined): boolean => (board?.updatedAt ?? null) === replaces;
  const board = getBoard(db, projectId), known = board ? monitorsOf(db, board) : [], wanted = new Map(settings.accounts.map((account) => [account.id, accountSettings(settings, account)]));
  if (!isCurrent(board)) return null;
  const differs = ({ id, settings: before }: Monitor, asked: (of: AccountSettings) => unknown): boolean => { const next = wanted.get(id); return !next || asked(before) !== asked(next); };
  const otherCosts = known.filter((monitor) => differs(monitor, costsMeant)), otherCounting = known.filter((monitor) => differs(monitor, ({ bill }) => bill.enabled));
  const left = await whileChanging(projectId, async () => {
    const reached = await Promise.all(known.map((monitor) => getsIn(monitor, wanted.get(monitor.id)))), ended = await endInstants(known.filter((_, index) => !reached[index]));
    await Promise.all([...otherCosts, ...otherCounting].map(({ id }) => settled(id)));
    // Nothing waits from here on until all of it is saved.
    if (!isCurrent(getBoard(db, projectId))) return null;
    for (const { id } of otherCosts) forgetHistory(db, id);
    for (const { id } of otherCounting) forgetCosts(db, id);
    const now = Date.now();
    saveBoard(db, projectId, owner, settings, now);
    countReportsFrom(db, projectId, board?.settings, settings, now);
    closeUnchecked(db, projectId, settings, now);
    // The credentials that made these can be gone, so they are taken out with those of now.
    return [...ended, ...await endInstants(known.filter((monitor, index) => reached[index] && (instantAsked(wanted.get(monitor.id)!) === null || differs(monitor, instantAsked))))];
  });
  if (!left) return null;
  for (const [id, next] of wanted) {
    const monitor = known.find((item) => item.id === id), bill = monitor !== undefined && differs(monitor, billAsked), saved = getMonitor(db, id);
    if (next.enabled && (!monitor || bill || otherCosts.includes(monitor) || otherCounting.includes(monitor) || differs(monitor, listAsked) || differs(monitor, healthAsked))) void checkAgain(id, bill);
    if (monitor && saved?.runs.instant && !sameCredentials(monitor.settings, next)) void setUpInstant(saved);
  }
  await awsCostsChanged(projectId);
  return left;
}

/** Stops following a project's costs and removes everything kept about them. Answers what could not be taken out of the accounts. */
export async function removeAwsCosts(projectId: string): Promise<string[]> {
  const db = await awsCostDatabase(), monitors = monitorsOf(db, getBoard(db, projectId)!);
  const left = await whileChanging(projectId, async () => {
    const ended = await endInstants(monitors);
    await Promise.all(monitors.map(({ id }) => settled(id)));
    return ended;
  });
  removeBoard(db, projectId);
  await awsCostsChanged(projectId);
  return left;
}

/** Takes what was made in the AWS accounts out of them before a project is deleted, while it is known whose credentials made it. The rest goes with the project. */
export async function leaveAwsAccounts(projectId: string): Promise<void> {
  const db = await awsCostDatabase(), board = getBoard(db, projectId);
  for (const what of board ? await endInstants(monitorsOf(db, board)) : []) console.warn(`A project is deleted, and this is still in AWS. ${what}`);
}
