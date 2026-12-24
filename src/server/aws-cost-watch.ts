// Watches what people and programs do in the AWS accounts that projects follow, beside the checks, which take longer. CloudTrail's
// event history is read twice a minute. With instant events (../aws-costs/instant.ts) Joint Bob also waits at their queues, and
// the history is only read for what they missed. What comes is judged and told at once, and what moves the bill has the costs read.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { checkOf, keepEvents } from "../aws-costs/check.js";
import type { AwsCostSettings } from "../aws-costs/config.js";
import { DAY_MS, HOUR_MS } from "../aws-costs/days.js";
import { makeRipple, needsTrail, newInstantName, receive, removeInstant, rippleSentAt, setUpRegions, setUpTrail, takeOff, type Arrived } from "../aws-costs/instant.js";
import type { RegionFailure } from "../aws-costs/inventory.js";
import { snapshot } from "../aws-costs/snapshot.js";
import { getMonitor, readLive, saveRun, type Instant, type Monitor } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import { costEvents, type TrailEvent } from "../aws-costs/trail.js";
import { judgeEvents, keepFound, readHistory, type History } from "../aws-costs/watch.js";
import { raiseAlerts } from "./aws-cost-alerts.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";

/** The schedule looks every ten seconds, so this is every half a minute. */
const HISTORY_MS = 25_000;
/** Now and then the history is read for what came late, and this often at least where events come at once. */
const THOROUGH_MS = 5 * 60_000;
/** Something unusual that goes on starts one analysis an hour at most. */
const ANALYSIS_PAUSE_MS = HOUR_MS;

/** What goes on for a project on this machine. */
interface Watcher {
  /** One judgement after the other. */
  turn: Promise<unknown>;
  reading?: Promise<void>;
  /** When the event history was last read, and when thoroughly. */
  readAt: number;
  thoroughAt: number;
  /** When something was last done that moves the bill. */
  movedAt: number;
  /** The queues somebody waits at, and the number of those who may: with another number they go. */
  listening: Set<string>;
  shift: number;
  /** Where the queue does not answer, and why. */
  silent: Map<string, string>;
  /** The setting up that goes on. */
  tending?: Promise<void>;
  /** The try that goes on: since when, when it was last repeated, and the regions from which it has not come. */
  trying?: { since: number; at: number; missing: Set<string> };
}
const watchers = new Map<string, Watcher>();

function watcherOf(projectId: string): Watcher {
  const watcher = watchers.get(projectId) ?? { turn: Promise.resolve(), readAt: 0, thoroughAt: 0, movedAt: 0, listening: new Set(), shift: 0, silent: new Map() };
  watchers.set(projectId, watcher);
  return watcher;
}

/** When something was last done in a project's account that moves the bill. */
export const costsMovedAt = (projectId: string): number => watcherOf(projectId).movedAt;
/** Has the costs read again soon. */
export const costsMoved = (projectId: string): void => { watcherOf(projectId).movedAt = Date.now(); };

// ---- what comes is judged and told ----

/** Raises the alerts that wait for what was found just now. What is long over is only shown. */
export async function tellFound(db: DatabaseSync, monitor: Monitor, project: string, found: { events?: TrailEvent[]; suspicions?: Suspicion[] }): Promise<void> {
  const now = Date.now(), { events = [] } = found, suspicions = (found.suspicions ?? []).filter((item) => item.last > now - 3 * DAY_MS);
  const rules = monitor.settings.rules.filter(({ condition: { kind } }) => kind === "event" && events.length || kind === "suspicion" && suspicions.length);
  if (!rules.length) return;
  const { days, forecast, live } = snapshot(db, monitor, now);
  await raiseAlerts(db, monitor, project, rules, { days, before: [], forecast, live: live!, anomalies: [], suspicions, changes: [], events, answers: {}, now });
}

/** Has the AI look at something unusual. The first analysis follows the first check. */
export function analyseUnusual(db: DatabaseSync, projectId: string, { analysis }: AwsCostSettings): void {
  const last = getMonitor(db, projectId)?.runs.analysis?.at;
  if (analysis.enabled && analysis.onAnomaly && last !== undefined && Date.now() - last >= ANALYSIS_PAUSE_MS) void analyseCosts(projectId, "anomaly");
}

/** Keeps, judges and tells what was done in the account. */
async function take(projectId: string, { records, findings }: Pick<Arrived, "records" | "findings">, history?: History): Promise<void> {
  await asCostOwner(projectId, async (db, monitor, project) => {
    const watcher = watcherOf(projectId), now = Date.now(), events = keepEvents(db, monitor, costEvents(records), readLive(db, projectId)!.resources);
    if (events.length) costsMoved(projectId);
    const judged = watcher.turn.then(async () => {
      const current = getMonitor(db, projectId);
      return current ? [...keepFound(db, current, findings, now), ...await judgeEvents(db, current, records, now, history)] : [];
    });
    watcher.turn = judged.catch(() => {});
    const [suspicions] = await Promise.all([judged, tellFound(db, monitor, project, { events })]);
    await tellFound(db, monitor, project, { suspicions });
    if (events.length || suspicions.length) await awsCostsChanged(projectId);
    if (suspicions.some((item) => item.severity !== "low")) analyseUnusual(db, projectId, monitor.settings);
  });
}

// ---- from the event history ----

/** What the credentials belong to is known, and there is something of it to look at. */
const canWatch = ({ settings, state }: Monitor): boolean => settings.enabled && settings.security.enabled && state.account !== undefined && !state.failing;

async function readRound(projectId: string, watcher: Watcher, thorough: boolean): Promise<void> {
  const at = Date.now();
  watcher.readAt = at;
  if (thorough) watcher.thoroughAt = at;
  let error: string | null;
  try {
    const history = await asCostOwner(projectId, async (db, monitor) => {
      const live = readLive(db, projectId);
      return canWatch(monitor) && live?.regions.length ? readHistory(db, monitor, live, thorough, at) : undefined;
    });
    if (!history) return;
    await take(projectId, { records: history.records, findings: [] }, history);
    ({ error } = history);
  } catch (failure) {
    console.error(`What was done in the AWS account of ${projectId} could not be judged`, failure);
    error = (failure as Error).message;
  }
  saveRun(await awsCostDatabase(), projectId, (runs) => { runs.watch = { at, error }; });
}

/** Reads what is new in the event history, or joins the reading under way. */
export function readHistoryNow(projectId: string, thorough = true): Promise<void> {
  const watcher = watcherOf(projectId);
  watcher.reading ??= readRound(projectId, watcher, thorough).finally(() => { delete watcher.reading; });
  return watcher.reading;
}

// ---- at once ----

/** How long a try has to come. A new trail begins region by region, over some minutes; until something comes from all of them it is tried again with every look of the schedule. */
const TRY_MS = 60_000, SETTLING_TRY_MS = 9_000, SETTLING_MS = 10 * 60_000;

const saveInstant = (db: DatabaseSync, projectId: string, change: Partial<Instant>): void => saveRun(db, projectId, (runs) => { if (runs.instant) Object.assign(runs.instant, change); });

/** A try came from a region. With the last of them it is known that everything comes at once. */
async function tryCame(db: DatabaseSync, projectId: string, region: string, sentAt: number, { trying, silent }: Watcher): Promise<void> {
  const ms = Date.now() - sentAt;
  if (ms > TRY_MS || !trying?.missing.delete(region)) return;
  silent.delete(region);
  if (!trying.missing.size) { delete watcherOf(projectId).trying; saveInstant(db, projectId, { tried: { at: sentAt, ms } }); }
  await awsCostsChanged(projectId);
}

/** Waits at the queue of a region for as long as somebody is wanted there. */
async function listen(projectId: string, region: string, watcher: Watcher, shift: number): Promise<void> {
  let failed = 0;
  while (watcher.shift === shift) {
    try {
      const wanted = await asCostOwner(projectId, async (db, monitor) => {
        const { instant } = monitor.runs, { aws } = checkOf(db, monitor, Date.now());
        if (!instant) return false;
        const arrived = await receive(aws, region, instant), sentAt = Math.max(0, ...arrived.records.map((record) => rippleSentAt(record, instant) ?? 0));
        if (sentAt) await tryCame(db, projectId, region, sentAt, watcher);
        if (arrived.handles.length) { await take(projectId, arrived); await takeOff(aws, region, instant, arrived.handles); }
        return true;
      });
      if (!wanted) return;
      if (failed) watcher.silent.delete(region);
      failed = 0;
    } catch (error) {
      // A machine that slept or was offline goes on by itself; what came meanwhile is still in the queue, or in the history.
      failed += 1;
      if (watcher.shift === shift) watcher.silent.set(region, (error as Error).message);
      await wait(Math.min(1000 * 2 ** failed, 60_000), undefined, { ref: false });
    }
  }
}

function listenEverywhere(projectId: string, watcher: Watcher, regions: string[]): void {
  for (const region of regions) if (!watcher.listening.has(region)) { watcher.listening.add(region); void listen(projectId, region, watcher, watcher.shift); }
}

function stopListening(watcher: Watcher): void {
  watcher.shift += 1;
  watcher.listening.clear();
  watcher.silent.clear();
  delete watcher.trying;
}

const HOME_REGION = "us-east-1";

/** Makes what is needed in the account, or puts it in order again. */
async function setUp(projectId: string): Promise<void> {
  await asCostOwner(projectId, async (db, monitor) => {
    const { aws, state } = checkOf(db, monitor, Date.now()), accountId = state.account!.id, known = monitor.runs.instant?.accountId === accountId ? monitor.runs.instant : { name: newInstantName(), accountId, regions: [], failures: [], ownTrail: false };
    const regions = [...new Set([HOME_REGION, ...known.regions, ...readLive(db, projectId)!.regions])], instant: Instant = { ...known, regions, failures: [], at: Date.now(), error: null };
    // Kept before anything has this name, so that all of it is found again whatever happens now.
    saveRun(db, projectId, (runs) => { runs.instant = instant; });
    try {
      saveInstant(db, projectId, await setUpRegions(aws, instant, regions));
      if (!instant.ownTrail && !await needsTrail(aws)) return;
      saveInstant(db, projectId, { ownTrail: true });
      await setUpTrail(aws, instant);
    } catch (error) { saveInstant(db, projectId, { error: (error as Error).message }); }
  });
}

/** Sets instant events up, or puts them in order now, and begins to wait for them. */
export function setUpInstant(projectId: string): Promise<void> {
  const watcher = watcherOf(projectId);
  watcher.tending ??= setUp(projectId).catch((error) => console.error(`The instant events of ${projectId} could not be set up`, error)).finally(async () => {
    delete watcher.tending;
    await watchNow(projectId);
    await awsCostsChanged(projectId);
  });
  return watcher.tending;
}

/** Takes what was made for instant events out of the account, as the person whose settings made it. Answers what is left there, and why. */
export async function endInstant(projectId: string): Promise<string[]> {
  const watcher = watcherOf(projectId);
  await watcher.tending;
  stopListening(watcher);
  try {
    return await asCostOwner(projectId, async (db, monitor) => {
      const { instant } = monitor.runs;
      if (!instant) return [];
      const left = await removeInstant(checkOf(db, monitor, Date.now()).aws, instant);
      saveRun(db, projectId, (runs) => { if (left.length) runs.instant = { ...instant, error: `Not removed yet: ${left[0]}` }; else delete runs.instant; });
      return left.map((what) => `${instant.name} in AWS account ${instant.accountId}: ${what}`);
    }) ?? [];
  } catch (error) { return [(error as Error).message]; }
}

const comes = ({ tried }: Instant): boolean => tried !== undefined && tried.ms !== null;

/** Changes something that means nothing in every region, once an hour, and sees from where it comes. */
async function tryInstant({ projectId }: Monitor, instant: Instant, watcher: Watcher, now: number): Promise<void> {
  const { trying } = watcher, before = comes(instant);
  if (trying ? now - trying.at < (before || now - trying.since >= SETTLING_MS ? TRY_MS : SETTLING_TRY_MS) : before && now - instant.tried!.at < HOUR_MS) return;
  const { missing } = watcher.trying = { since: now, missing: new Set(instant.regions), ...trying, at: now };
  if (trying && before) { saveInstant(await awsCostDatabase(), projectId, { tried: { at: trying.at, ms: null } }); await awsCostsChanged(projectId); }
  await asCostOwner(projectId, async (db, monitor) => {
    const { aws } = checkOf(db, monitor, now);
    await Promise.all([...missing].map((region) => makeRipple(aws, region, instant).catch((error: Error) => { watcher.silent.set(region, error.message); })));
  });
}

/** Sets instant events up, looks after them once a day, or every hour while something is wrong, and waits for what they bring. */
function tend(monitor: Monitor, watcher: Watcher, now: number): void {
  const { projectId, runs: { instant } } = monitor;
  if (watcher.tending) return;
  if (!instant || now - instant.at >= (comes(instant) && !instant.error && !instant.failures.length ? DAY_MS : HOUR_MS)) { void setUpInstant(projectId); return; }
  listenEverywhere(projectId, watcher, instant.regions);
  void tryInstant(monitor, instant, watcher, now).catch((error) => console.error(`The instant events of ${projectId} could not be tried`, error));
}

/** Whether everything everywhere comes at once, so that the event history is only read for what was missed. A new trail has some services of a region minutes later than the one that is tried. */
const allComes = (instant: Instant | undefined, watcher: Watcher, now: number): boolean => instant !== undefined && comes(instant) && now - instant.at >= SETTLING_MS && !instant.error && !instant.failures.length && !watcher.silent.size;

/** Runs what is due for a project at this moment. */
export function watchWhatIsDue(monitor: Monitor, now: number): void {
  const { projectId, settings, runs } = monitor, watcher = watcherOf(projectId);
  if (!canWatch(monitor)) return;
  if (now - watcher.thoroughAt >= THOROUGH_MS) void readHistoryNow(projectId);
  else if (now - watcher.readAt >= HISTORY_MS && !allComes(runs.instant, watcher, now)) void readHistoryNow(projectId, false);
  // Whoever is usual in the account is looked up first.
  if (settings.security.instant && runs.watch) tend(monitor, watcher, now);
}

/** The same without waiting for the schedule, after something changed. */
export async function watchNow(projectId: string): Promise<void> {
  const monitor = getMonitor(await awsCostDatabase(), projectId);
  if (monitor) watchWhatIsDue(monitor, Date.now());
}

export interface InstantStatus { works: boolean; at: number; regions: number; /** From how many of them events come so far. */ coming: number; ownTrail: boolean; error: string | null; failures: RegionFailure[] }

/** How instant events are doing, for the page; null while there are none. */
export function instantStatus({ projectId, settings, runs: { instant } }: Monitor): InstantStatus | null {
  if (!instant || !settings.security.instant) return null;
  const { regions, failures, ownTrail, error, at } = instant, { silent, trying } = watcherOf(projectId), works = comes(instant), missing = works ? [] : [...trying?.missing ?? regions];
  const late = trying && Date.now() - trying.since >= SETTLING_MS ? missing.filter((region) => !silent.has(region)) : [];
  return { works, at, regions: regions.length, coming: regions.length - missing.length, ownTrail, error,
    failures: [...failures, ...[...silent].map(([region, reason]) => ({ region, error: reason })), ...late.map((region) => ({ region, error: "nothing that was done there has come yet" }))] };
}
