// Watches what people and programs do in the AWS accounts that projects follow, beside the checks, which take longer. CloudTrail's
// event history is read twice a minute. With instant events (../aws-costs/instant.ts) Joint Bob also waits at their queues, and
// the history is only read for what they missed. What comes is judged and told at once. What moves the bill has the lists it can
// have changed read at once too, and everything else a minute later.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { checkOf, keepEvents, wantedEvents } from "../aws-costs/check.js";
import { isAbout } from "../aws-costs/config.js";
import { DAY_MS, HOUR_MS } from "../aws-costs/days.js";
import { makeRipple, needsTrail, newInstantName, receive, removeInstant, rippleSentAt, setUpRegions, setUpTrail, takeOff, type Arrived } from "../aws-costs/instant.js";
import type { RegionFailure } from "../aws-costs/inventory.js";
import type { ResourceChange } from "../aws-costs/live.js";
import { isScaling } from "../aws-costs/scaling.js";
import { getBoard, getMonitor, readEntries, readLive, saveRun, type Instant, type Monitor } from "../aws-costs/store.js";
import type { Suspicion } from "../aws-costs/suspicions.js";
import type { TrailEvent } from "../aws-costs/trail.js";
import { judgeEvents, keepFound, readHistory, type History } from "../aws-costs/watch.js";
import { raiseAlerts } from "./aws-cost-alerts.js";
import { analyseCosts } from "./aws-cost-ai.js";
import { asCostOwner, awsCostDatabase, awsCostsChanged } from "./aws-cost-database.js";
import { lookAt } from "./aws-costs.js";

const HISTORY_MS = 25_000;
/** Now and then the history is read for what came late, and this often at least where events come at once. */
const THOROUGH_MS = 5 * 60_000;
/** Something unusual that goes on starts one analysis an hour at most. */
const ANALYSIS_PAUSE_MS = HOUR_MS;
/** AWS lists what was made a moment later. What was done longer than this before a reading is in it. */
const LISTED_MS = 10_000;

/** What goes on for an account on this machine. */
interface Watcher {
  /** One judgement after the other. */
  turn: Promise<unknown>;
  reading?: Promise<void>;
  /** When the event history was last read, and when thoroughly. */
  readAt: number;
  thoroughAt: number;
  /** Since when something was done that moves the bill and that no whole check has read. */
  movedAt?: number;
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

function watcherOf(id: string): Watcher {
  const watcher = watchers.get(id) ?? { turn: Promise.resolve(), readAt: 0, thoroughAt: 0, listening: new Set(), shift: 0, silent: new Map() };
  watchers.set(id, watcher);
  return watcher;
}

/** Since when something was done in an account that moves the bill and that no whole check has read. */
export const costsMovedAt = (id: string): number | undefined => watcherOf(id).movedAt;
/** Has the whole account read again soon. */
const costsMoved = (id: string): void => { watcherOf(id).movedAt ??= Date.now(); };
/** A whole check begins, which finds what was done until now. */
export const costsRead = (id: string): void => { delete watcherOf(id).movedAt; };

// ---- what comes is judged and told ----

/** Raises the alerts that wait for what was found just now. What was done before the account was followed, or is long over, is only shown, and so is what scales by itself. */
export async function tellFound(db: DatabaseSync, { id, projectId, settings, state }: Monitor, project: string, found: { events?: TrailEvent[]; suspicions?: Suspicion[] }): Promise<void> {
  const { followedAt = 0 } = state, groups = readLive(db, id)?.groups ?? [], events = (found.events ?? []).filter((event) => event.at >= followedAt && !isScaling(event, groups)), suspicions = (found.suspicions ?? []).filter((item) => item.last >= Math.max(followedAt, Date.now() - 3 * DAY_MS));
  const rules = settings.rules.filter((rule) => isAbout(rule, id) && (rule.condition.kind === "event" && events.length || rule.condition.kind === "suspicion" && suspicions.length)), board = getBoard(db, projectId);
  if (rules.length && board) await raiseAlerts(db, board, project, rules, { account: id, events, suspicions });
}

/** Has the AI look at something unusual. The first analysis follows the first checks. */
export function analyseUnusual(db: DatabaseSync, projectId: string): void {
  const board = getBoard(db, projectId), last = board?.runs.analysis?.at;
  if (board?.settings.analysis.enabled && board.settings.analysis.onAnomaly && last !== undefined && Date.now() - last >= ANALYSIS_PAUSE_MS) void analyseCosts(projectId, "anomaly");
}

/** Keeps, judges and tells what was done in the account. */
async function take(id: string, { records, findings }: Pick<Arrived, "records" | "findings">, history?: History): Promise<void> {
  await asCostOwner(id, async (db, monitor, project) => {
    const watcher = watcherOf(id), now = Date.now(), live = readLive(db, id)!, changed = readEntries<ResourceChange>(db, id, "change", { since: now - HOUR_MS }).map(({ resource, group }) => ({ ...resource, group })), events = keepEvents(db, monitor, wantedEvents(monitor, records), [...live.resources, ...changed]), unseen = events.filter(({ at }) => at > live.at - LISTED_MS);
    if (unseen.length) { costsMoved(id); void lookAt(id, unseen); }
    const judged = watcher.turn.then(async () => {
      const current = getMonitor(db, id);
      return current ? [...keepFound(db, current, findings, now), ...await judgeEvents(db, current, records, now, history)] : [];
    });
    watcher.turn = judged.catch(() => {});
    const [suspicions] = await Promise.all([judged, tellFound(db, monitor, project, { events })]);
    await tellFound(db, monitor, project, { suspicions });
    if (events.length || suspicions.length) await awsCostsChanged(monitor.projectId);
    if (suspicions.some((item) => item.severity !== "low")) analyseUnusual(db, monitor.projectId);
  });
}

// ---- from the event history ----

/** What the credentials belong to is known, and there is something of it to look at. OpenAI is only looked at with each check. */
const canWatch = ({ settings, state }: Monitor): boolean => !settings.service && settings.enabled && settings.security.enabled && state.account !== undefined && !state.failing;

async function readRound(id: string, watcher: Watcher, thorough: boolean): Promise<void> {
  const at = Date.now();
  watcher.readAt = at;
  if (thorough) watcher.thoroughAt = at;
  let error: string | null;
  try {
    const history = await asCostOwner(id, async (db, monitor) => {
      const live = readLive(db, id);
      return canWatch(monitor) && live?.regions.length ? readHistory(db, monitor, live, thorough, at) : undefined;
    });
    // An account whose settings were changed meanwhile is read anew, and until then there is nothing to judge by. The next round finds the same again.
    if (!history || !readLive(await awsCostDatabase(), id)) return;
    await take(id, { records: history.records, findings: [] }, history);
    ({ error } = history);
  } catch (failure) {
    console.error(`What was done in the AWS account ${id} could not be judged`, failure);
    error = (failure as Error).message;
  }
  saveRun(await awsCostDatabase(), id, (runs) => { runs.watch = { at, error }; });
}

/** Reads what is new in the event history, or joins the reading under way. */
export function readHistoryNow(id: string, thorough = true): Promise<void> {
  const watcher = watcherOf(id);
  watcher.reading ??= readRound(id, watcher, thorough).finally(() => { delete watcher.reading; });
  return watcher.reading;
}

// ---- at once ----

/** How long a try has to come. A new trail begins region by region, over some minutes; until something comes from all of them it is tried again with every look of the schedule. */
const TRY_MS = 60_000, SETTLING_TRY_MS = 9_000, SETTLING_MS = 10 * 60_000;

const saveInstant = (db: DatabaseSync, id: string, change: Partial<Instant>): void => saveRun(db, id, (runs) => { if (runs.instant) Object.assign(runs.instant, change); });

/** A try came from a region. With the last of them it is known that everything comes at once. */
async function tryCame(db: DatabaseSync, { id, projectId }: Monitor, region: string, sentAt: number, { trying, silent }: Watcher): Promise<void> {
  const ms = Date.now() - sentAt;
  if (ms > TRY_MS || !trying?.missing.delete(region)) return;
  silent.delete(region);
  if (!trying.missing.size) { delete watcherOf(id).trying; saveInstant(db, id, { tried: { at: sentAt, ms } }); }
  await awsCostsChanged(projectId);
}

/** After a change of its settings an account may be read anew. What comes until then has nothing to be judged by, and waits this long at a time. */
const ANEW_MS = 1_000;

/** Waits at the queue of a region for as long as somebody is wanted there. */
async function listen(id: string, region: string, watcher: Watcher, shift: number): Promise<void> {
  let failed = 0;
  while (watcher.shift === shift) {
    try {
      const wanted = await asCostOwner(id, async (db, monitor) => {
        const { instant } = monitor.runs, { aws } = checkOf(db, monitor, Date.now());
        if (!instant) return false;
        const arrived = await receive(aws, region, instant), sentAt = Math.max(0, ...arrived.records.map((record) => rippleSentAt(record, instant) ?? 0));
        if (sentAt) await tryCame(db, monitor, region, sentAt, watcher);
        if (arrived.handles.length) {
          while (watcher.shift === shift && !readLive(db, id)) await wait(ANEW_MS, undefined, { ref: false });
          await take(id, arrived);
          await takeOff(aws, region, instant, arrived.handles);
        }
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

function listenEverywhere(id: string, watcher: Watcher, regions: string[]): void {
  for (const region of regions) if (!watcher.listening.has(region)) { watcher.listening.add(region); void listen(id, region, watcher, watcher.shift); }
}

function stopListening(watcher: Watcher): void {
  watcher.shift += 1;
  watcher.listening.clear();
  watcher.silent.clear();
  delete watcher.trying;
}

const HOME_REGION = "us-east-1";

/** Makes what is needed in the account, or puts it in order again. */
async function setUp(id: string): Promise<void> {
  await asCostOwner(id, async (db, monitor) => {
    const { aws, state } = checkOf(db, monitor, Date.now()), accountId = state.account!.id, known = monitor.runs.instant?.accountId === accountId ? monitor.runs.instant : { name: newInstantName(), accountId, regions: [], failures: [], ownTrail: false };
    const regions = [...new Set([HOME_REGION, ...known.regions, ...known.failures.map(({ region }) => region), ...readLive(db, id)!.regions])], instant: Instant = { ...known, regions, failures: [], at: Date.now(), error: null };
    // Kept before anything has this name, so that all of it is found again whatever happens now.
    saveRun(db, id, (runs) => { runs.instant = instant; });
    let made: Partial<Instant> = {};
    try {
      made = await setUpRegions(aws, instant, regions);
      if (!instant.ownTrail && !await needsTrail(aws)) return;
      saveInstant(db, id, { ownTrail: true });
      await setUpTrail(aws, instant);
    } catch (error) { made.error = (error as Error).message; }
    // What was refused is only told at the end. Whoever had it set up again before that would only join this.
    finally { saveInstant(db, id, made); }
  });
}

/** Sets instant events up, or puts them in order now, and begins to wait for them. */
export function setUpInstant({ id, projectId }: Monitor): Promise<void> {
  const watcher = watcherOf(id);
  watcher.tending ??= setUp(id).catch((error) => console.error(`The instant events of the AWS account ${id} could not be set up`, error)).finally(async () => {
    delete watcher.tending;
    await watchNow(id);
    await awsCostsChanged(projectId);
  });
  return watcher.tending;
}

/** Takes what was made for instant events out of the account, as the person whose settings made it. Answers what is left there, and why. */
export async function endInstant(id: string): Promise<string[]> {
  const watcher = watcherOf(id);
  await watcher.tending;
  stopListening(watcher);
  const instant = getMonitor(await awsCostDatabase(), id)?.runs.instant;
  if (!instant) return [];
  let left: string[];
  try {
    left = await asCostOwner(id, async (db, monitor) => {
      const kept = await removeInstant(checkOf(db, monitor, Date.now()).aws, instant);
      saveRun(db, id, (runs) => { if (kept.length) runs.instant = { ...instant, error: `Not removed yet: ${kept[0]}` }; else delete runs.instant; });
      return kept;
    }) ?? [];
  } catch (error) { left = [(error as Error).message]; }
  return left.map((what) => `${instant.name} in AWS account ${instant.accountId}: ${what}`);
}

const comes = ({ tried }: Instant): boolean => tried !== undefined && tried.ms !== null;

/** Changes something that means nothing in every region, once an hour, and sees from where it comes. */
async function tryInstant({ id, projectId }: Monitor, instant: Instant, watcher: Watcher, now: number): Promise<void> {
  const { trying } = watcher, before = comes(instant);
  if (trying ? now - trying.at < (before || now - trying.since >= SETTLING_MS ? TRY_MS : SETTLING_TRY_MS) : before && now - instant.tried!.at < HOUR_MS) return;
  const { missing } = watcher.trying = { since: now, missing: new Set(instant.regions), ...trying, at: now };
  if (trying && before) { saveInstant(await awsCostDatabase(), id, { tried: { at: trying.at, ms: null } }); await awsCostsChanged(projectId); }
  await asCostOwner(id, async (db, monitor) => {
    const { aws } = checkOf(db, monitor, now);
    await Promise.all([...missing].map((region) => makeRipple(aws, region, instant).catch((error: Error) => { watcher.silent.set(region, error.message); })));
  });
}

/** Sets instant events up, looks after them once a day, or every hour while something is wrong, and waits for what they bring. */
function tend(monitor: Monitor, watcher: Watcher, now: number): void {
  const { id, runs: { instant } } = monitor;
  if (watcher.tending) return;
  if (!instant || now - instant.at >= (comes(instant) && !instant.error && !instant.failures.length ? DAY_MS : HOUR_MS)) { void setUpInstant(monitor); return; }
  listenEverywhere(id, watcher, instant.regions);
  void tryInstant(monitor, instant, watcher, now).catch((error) => console.error(`The instant events of the AWS account ${id} could not be tried`, error));
}

/** Whether everything everywhere comes at once, so that the event history is only read for what was missed. A new trail has some services of a region minutes later than the one that is tried. */
const allComes = (instant: Instant | undefined, watcher: Watcher, now: number): boolean => instant !== undefined && comes(instant) && now - instant.at >= SETTLING_MS && !instant.error && !instant.failures.length && !watcher.silent.size;

/** Runs what is due for an account at this moment. */
export function watchWhatIsDue(monitor: Monitor, now: number): void {
  const { id, settings, runs } = monitor, watcher = watcherOf(id);
  if (!canWatch(monitor)) return;
  if (now - watcher.thoroughAt >= THOROUGH_MS) void readHistoryNow(id);
  else if (now - watcher.readAt >= HISTORY_MS && !allComes(runs.instant, watcher, now)) void readHistoryNow(id, false);
  // Whoever is usual in the account is looked up first.
  if (settings.security.instant && runs.watch) tend(monitor, watcher, now);
}

/** The same without waiting for the schedule, after something changed. */
export async function watchNow(id: string): Promise<void> {
  const monitor = getMonitor(await awsCostDatabase(), id);
  if (monitor) watchWhatIsDue(monitor, Date.now());
}

export interface InstantStatus { works: boolean; at: number; regions: number; /** From how many of them events come so far. */ coming: number; ownTrail: boolean; error: string | null; failures: RegionFailure[] }

/** How instant events are doing, for the page; null while there are none. */
export function instantStatus({ id, settings, runs: { instant } }: Monitor): InstantStatus | null {
  if (!instant || !settings.security.instant) return null;
  const { regions, failures, ownTrail, error, at } = instant, { silent, trying } = watcherOf(id), works = comes(instant), missing = works ? [] : [...trying?.missing ?? regions];
  const late = trying && Date.now() - trying.since >= SETTLING_MS ? missing.filter((region) => !silent.has(region)) : [];
  return { works, at, regions: regions.length, coming: regions.length - missing.length, ownTrail, error,
    failures: [...failures, ...[...silent].filter(([region]) => regions.includes(region)).map(([region, reason]) => ({ region, error: reason })), ...late.map((region) => ({ region, error: "nothing that was done there has come yet" }))] };
}
