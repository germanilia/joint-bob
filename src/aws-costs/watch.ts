// What in an account does not look right. What people and programs do is judged as soon as it is known (`judgeEvents`): from
// CloudTrail's event history (`readHistory`), or after seconds where EventBridge brings it (instant.ts). What the bill, the
// databases and GuardDuty say is judged with each check (`watchUse`). When somebody turns up for the first time it is looked
// up what they did before, so all of it works from the first day: it is compared with what CloudTrail remembers of 90 days.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { mapWithConcurrency } from "../concurrency.js";
import { loadAwsAddresses } from "./aws-addresses.js";
import type { AwsClient } from "./aws-client.js";
import { checkOf, countPaid, due, open, PROBE_MS_PER_METRIC, type Check } from "./check.js";
import { readDatabaseUse } from "./database-use.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, HOUR_MS, settledThrough } from "./days.js";
import { deedName } from "./deeds.js";
import { expectedIn } from "./expected.js";
import { readGuardDuty } from "./guardduty.js";
import { byAws, forgetOld, isMachine, isPerson, learn, newPerson, see, whoOf, type Habits } from "./habits.js";
import { isOwnWork } from "./instant.js";
import type { LiveRate } from "./live.js";
import { currentAnomalies } from "./snapshot.js";
import { firstBilledDays, getMonitor, putEntry, readBilled, readEntries, readEntry, readLive, saveState, type Monitor } from "./store.js";
import { beginsUse, goesOn, incidentsOf, isRefused, isSignIn, noteRefused, RECENT_MS, signsOf, type Sign, type Suspicion } from "./suspicions.js";
import { CHANGES, CHANGES_MADE, PAUSE_MS, readStretch, readTrail, type Lookup, type TrailPosition, type TrailRecord } from "./trail.js";
import { billSuspicions, sameService, type Appeared } from "./unusual-use.js";

/** What is usual in the account, how far the event history was read, where it could not be, and signs that wait for others like them. */
interface Watch extends Habits { positions: Record<string, TrailPosition>; unread: string[]; recent: Sign[] }

const WATCH = "watch";
const readWatch = (db: DatabaseSync, projectId: string): Watch => ({ people: {}, services: {}, regions: {}, positions: {}, unread: [], recent: [], ...readEntry<Watch>(db, projectId, WATCH, WATCH) });

/** Where everything about users and rights is recorded, whatever region people work in. */
const HOME_REGION = "us-east-1";
/** Where sign-ins are recorded besides the regions people work in. */
const SIGN_IN_REGIONS = [HOME_REGION, "us-east-2", "us-west-2", "eu-north-1", "ap-southeast-2"];
const SIGN_INS: Lookup = ["EventName", "ConsoleLogin"];
/** Reading a secret changes nothing, so it is not among the changes. */
const SECRETS: Lookup[] = [["EventSource", "secretsmanager.amazonaws.com"], ["EventName", "GetParameter"], ["EventName", "GetParameters"], ["EventName", "GetParametersByPath"]];
const PAGES = 6;
/** CloudTrail has 90 days; a little less never asks for more than that. */
const MEMORY_MS = 89 * DAY_MS;
/** Enough for every region of an account: each has its own limit. */
const REGIONS_AT_ONCE = 20;

interface Watching extends Check { watch: Watch }

/** Asks in several regions at once, and in each one thing after the other, as slowly as AWS wants it. */
async function inRegions<T, R>(regions: string[], items: T[], ask: (region: string, item: T) => Promise<R[]>): Promise<R[]> {
  return (await mapWithConcurrency(regions, REGIONS_AT_ONCE, async (region) => {
    const found: R[] = [];
    for (const [index, item] of items.entries()) {
      if (index) await wait(PAUSE_MS);
      found.push(...await ask(region, item));
    }
    return found;
  })).flat();
}

/** Reads something in each region. One that cannot be read is remembered with its reason, and the others count. */
const eachRegion = async <T>(regions: string[], failures: Map<string, string>, read: (region: string) => Promise<T[]>): Promise<T[]> => (await mapWithConcurrency(regions, REGIONS_AT_ONCE, async (region) => {
  try { return await read(region); } catch (error) { failures.set(region, (error as Error).message); return []; }
})).flat();

const regionsNotRead = (failures: Map<string, string>): string | null => {
  const [first] = failures;
  return first ? `${failures.size === 1 ? "One region" : `${failures.size} regions`} could not be read. ${first[0]}: ${first[1]}` : null;
};

// ---- what people and programs do ----

/** What a reading of the event history found, and how far it got. */
export interface History { records: TrailRecord[]; positions: Watch["positions"]; /** The regions that could not be read, and why. */ unread: string[]; error: string | null }

/** Reads what the event history has since the last time. A region that cannot be read is read from the same place the next time. A `thorough` reading also finds what arrived late, and secrets that are read where nothing else happens. */
export async function readHistory(db: DatabaseSync, monitor: Monitor, live: LiveRate, thorough: boolean, now: number): Promise<History> {
  const { aws, state, projectId } = checkOf(db, monitor, now), watch = readWatch(db, projectId), positions: Watch["positions"] = {}, failures = new Map<string, string>();
  const inUse = new Set([HOME_REGION, ...Object.keys(watch.regions), ...live.resources.map((resource) => resource.region)]);
  const asked = (region: string): Lookup[] => {
    if (!live.regions.includes(region)) return region === HOME_REGION ? [CHANGES_MADE] : [SIGN_INS];
    return thorough || inUse.has(region) ? [CHANGES_MADE, ...SECRETS] : [CHANGES_MADE];
  };
  const records = await eachRegion([...new Set([...live.regions, ...open(state, SIGN_IN_REGIONS)])], failures, async (region) => {
    const reached: Watch["positions"] = {};
    const found = await inRegions([region], asked(region), async (_, lookup) => {
      const key = `${lookup[1]}|${region}`, read = await readTrail(aws, region, lookup, watch.positions[key], now, { pages: PAGES, thorough });
      reached[key] = read.position;
      return read.records;
    });
    // Not before every request was answered: when one fails, what the others found is not judged either.
    Object.assign(positions, reached);
    return found;
  });
  // Who writes a secret is found both as a change and among the secrets.
  return { records: [...new Map(records.map((record) => [record.event.id, record])).values()], positions, unread: [...failures.keys()], error: regionsNotRead(failures) };
}

/** The most people who are looked up at a time. Others are, when they turn up again. */
const MOST_STRANGERS = 100;

/** Where in the past of someone busy their habits are looked up: what came just before, a week and a month earlier. */
const LOOKED_BACK = [0, 7 * DAY_MS, 30 * DAY_MS];

/** What somebody did before a time, and whether that is all of it. */
async function pastOf({ aws, now }: Watching, region: string, username: string, until: number): Promise<{ records: TrailRecord[]; whole: boolean }> {
  const records: TrailRecord[] = [], from = now - MEMORY_MS;
  for (const back of LOOKED_BACK) {
    if (back) await wait(PAUSE_MS);
    const read = await readStretch(aws, region, ["Username", username], from, until - back, 1);
    records.push(...read.records);
    if (read.reached === from) return { records, whole: back === 0 };
  }
  return { records, whole: false };
}

/** Looks up what those who turned up for the first time did before. */
async function meetPeople(watching: Watching, regions: string[], records: TrailRecord[]): Promise<void> {
  const { watch } = watching;
  const strangers = new Map<string, TrailRecord>();
  for (const record of [...records].sort((left, right) => left.event.at - right.event.at)) {
    const who = whoOf(record.event.actor);
    if (!watch.people[who] && !strangers.has(who) && !byAws(record) && !isSignIn(record, "Failure")) strangers.set(who, record);
  }
  const met = [...strangers].slice(0, MOST_STRANGERS), named = met.filter(([, { username }]) => username);
  const pasts = await inRegions(regions, named, async (region, [who, { username, event }]) => [{ who, ...await pastOf(watching, region, username, event.at - 1000) }]);
  for (const [who, record] of met) {
    const { at } = record.event, past = pasts.filter((item) => item.who === who), before = past.flatMap((item) => item.records).filter((earlier) => whoOf(earlier.event.actor) === who && earlier.event.at < at && !isSignIn(earlier, "Failure"));
    const person = newPerson(Math.min(at, ...before.map((earlier) => earlier.event.at)));
    for (const earlier of before) learn(person, earlier, deedName(earlier));
    // A program that does more than can be looked up is watched for some days first; a person's habits show in less.
    person.known = before.length > 0 && (isPerson(record) || past.every((item) => item.whole));
    if (!person.known) person.first = at;
    noteRefused(person, before);
    watch.people[who] = person;
  }
}

/** What Joint Bob did for its instant events does not make a region or a service one that is used. */
const isChange = (record: TrailRecord): boolean => !record.error && !byAws(record) && CHANGES.test(record.event.name) && !isOwnWork(record, undefined);
/** The bill knows it from well before: its days begin at midnight and can be corrected. */
const billedBefore = (billed: Appeared[], is: (name: string) => boolean, at: number): Appeared | undefined => billed.find(({ name, day }) => is(name) && dayStart(day) < at - 2 * DAY_MS);
const NAMES_ASKED = 3, SOURCE_PAGES = 3;

/** When something was changed before, in a service when one is given; null when it never was. What is asked for more than can be read is in use. */
async function usedBefore(aws: AwsClient, region: string, lookup: Lookup, from: number, until: number, pages: number, source = ""): Promise<number | null> {
  const { records, reached } = await readStretch(aws, region, lookup, from, until, pages), used = records.find((record) => (!source || record.event.source === source) && isChange(record));
  return used ? used.event.at : reached > from ? reached : null;
}

/** Finds out whether the services that turned up were used before: by the bill, by the same thing done before, or by any change in them. */
async function meetServices({ aws, db, projectId, now, watch }: Watching, regions: string[], records: TrailRecord[]): Promise<void> {
  const billed = firstBilledDays(db, projectId, "usage"), unknown = new Map<string, TrailRecord[]>();
  for (const record of records.filter(beginsUse)) if (!watch.services[record.event.source]) unknown.set(record.event.source, [...(unknown.get(record.event.source) ?? []), record]);
  for (const [source, found] of unknown) {
    const known = billedBefore(billed, (name) => sameService(source, name), Math.min(...found.map(({ event }) => event.at)));
    if (known) { see(watch.services, source, dayStart(known.day)); unknown.delete(source); }
  }
  const lookups = [...unknown].flatMap(([source, found]): Array<{ source: string; until: number; lookup: Lookup; pages: number }> => {
    const until = Math.min(...found.map(({ event }) => event.at)) - 1000;
    return [...[...new Set(found.map(({ event }) => event.name))].slice(0, NAMES_ASKED).map((name) => ({ source, until, lookup: ["EventName", name] as Lookup, pages: 1 })), { source, until, lookup: ["EventSource", `${source}.amazonaws.com`], pages: SOURCE_PAGES }];
  });
  await inRegions(regions, lookups, async (region, { source, until, lookup, pages }) => {
    if (watch.services[source]) return [];
    const used = await usedBefore(aws, region, lookup, now - MEMORY_MS, until, pages, source);
    if (used) see(watch.services, source, used);
    return [];
  });
}

/** The same for the regions something was changed in. */
async function meetRegions({ aws, db, projectId, now, watch }: Watching, records: TrailRecord[]): Promise<void> {
  const billed = firstBilledDays(db, projectId, "region"), changes = records.filter(beginsUse);
  await Promise.all([...new Set(changes.map(({ event }) => event.region))].filter((region) => !watch.regions[region]).map(async (region) => {
    const first = Math.min(...changes.filter(({ event }) => event.region === region).map(({ event }) => event.at)), known = billedBefore(billed, (name) => name === region, first);
    if (known) { see(watch.regions, region, dayStart(known.day)); return; }
    const used = await usedBefore(aws, region, CHANGES_MADE, now - MEMORY_MS, first - 1000, 2);
    if (used) see(watch.regions, region, used);
  }));
}

/** Learns what has to be known about whoever and whatever turned up before it can be judged. */
async function meet(watching: Watching, records: TrailRecord[]): Promise<void> {
  const { db, projectId, now, watch } = watching, regions = readLive(db, projectId)!.regions.filter((region) => !watch.unread.includes(region));
  if (records.some(({ event }) => isMachine(event.actor))) await loadAwsAddresses(now);
  // What somebody did before is looked up where things happen now: in every region of the account it would take minutes.
  await meetPeople(watching, regions.filter((region) => region === HOME_REGION || records.some((record) => record.event.region === region)), records);
  await meetServices(watching, regions, records);
  await meetRegions(watching, records);
}

/** What the events are signs of. What they show is usual from then on. */
function judge({ settings, state, watch, now }: Watching, records: TrailRecord[]): Sign[] {
  const isExpected = expectedIn(settings.security.expected), signs = signsOf(records, watch, [state.account!.id, ...Object.keys(state.accountNames)], watch.recent).filter((sign) => !isExpected(sign.event));
  const refused = records.filter((record) => isRefused(record) && watch.people[whoOf(record.event.actor)]);
  for (const who of new Set(refused.map((record) => whoOf(record.event.actor)))) noteRefused(watch.people[who], refused.filter((record) => whoOf(record.event.actor) === who));
  // A sign is kept as long as one that counts it.
  const recent = signs.filter((sign) => sign.event.at > now - RECENT_MS);
  watch.recent = signs.filter((sign) => recent.some((later) => later.event.at - sign.event.at < HOUR_MS));
  forgetOld(watch, now);
  return signs;
}

/** Keeps what is new or has changed, and answers it. It does not wait for anything, so what others keep at the same time is not lost. */
function keep({ db, projectId, now }: Check, found: (known: Suspicion[]) => Suspicion[]): Suspicion[] {
  const known = readEntries<Suspicion>(db, projectId, "suspicion", { since: now - 45 * DAY_MS }), before = new Map(known.map((item) => [item.id, JSON.stringify(item)]));
  const changed = found(known).filter((item) => JSON.stringify(item) !== before.get(item.id));
  for (const item of changed) putEntry(db, projectId, "suspicion", item.id, item.last, item);
  return changed;
}

/** Judges what people and programs did, from the event history or as it came, and answers what is new or has changed. In a project one call waits for the other: each goes on with what the last one left as usual. An event may come again. */
export async function judgeEvents(db: DatabaseSync, monitor: Monitor, records: TrailRecord[], now: number, history?: History): Promise<Suspicion[]> {
  const check = checkOf(db, monitor, now), { projectId, state } = check, watch = readWatch(db, projectId), watching: Watching = { ...check, watch };
  if (history) { Object.assign(watch.positions, history.positions); watch.unread = history.unread; }
  const others = records.filter((record) => !isOwnWork(record, monitor.runs.instant?.name));
  await meet(watching, others);
  const signs = judge(watching, others);
  // The credentials may belong to another account by now, whose people have other habits.
  if (getMonitor(db, projectId)?.state.account?.id !== state.account!.id) return [];
  // What is usual is only kept once everything was judged, so what fails is judged the next time.
  putEntry(db, projectId, WATCH, WATCH, now, watch);
  return keep(check, (known) => incidentsOf(signs, known));
}

/** Keeps what another service or a number showed, as the incident it goes on with. */
export const keepFound = (db: DatabaseSync, monitor: Monitor, found: Suspicion[], now: number): Suspicion[] => keep(checkOf(db, monitor, now), (known) => found.map((item) => goesOn(item, known)));

// ---- what the bill, the databases and GuardDuty say ----

/** Reads a source in each region and records how that went. */
async function fromRegions({ state, now }: Check, source: "databases" | "guardduty", regions: string[], read: (region: string) => Promise<Suspicion[]>): Promise<Suspicion[]> {
  const failures = new Map<string, string>(), found = await eachRegion(regions, failures, read);
  state.sources[source] = { at: now, error: regionsNotRead(failures) };
  return found;
}

/** How much the databases are used, once an hour. */
async function watchDatabases(check: Check, regions: string[]): Promise<Suspicion[]> {
  const { aws, now, state } = check;
  if (!due(state.databasesRead, now, HOUR_MS, PROBE_MS_PER_METRIC)) return [];
  let asked = 0;
  const found = await fromRegions(check, "databases", regions, async (region) => {
    const { found: unusual, metrics } = await readDatabaseUse(aws, region, now);
    asked += metrics;
    return unusual;
  });
  countPaid(check, 0, asked);
  state.databasesRead = { at: now, metrics: asked };
  return found;
}

/** The bill of the last weeks beside the days before them. */
function watchBill({ db, projectId, state, now }: Check): Suspicion[] {
  if (!state.billedAt || !state.billedBy.usage) return [];
  const last = settledThrough(state.billedAt), since = state.billedBy.usage, from = addDays(last, -30), known = readEntries<Suspicion>(db, projectId, "suspicion", { since: now - 45 * DAY_MS });
  return billSuspicions({ services: firstBilledDays(db, projectId, "usage"), regions: firstBilledDays(db, projectId, "region"), since, rows: readBilled(db, projectId, "usage", from, addDays(dayOf(now), 1)),
    days: daysBetween(from < since ? since : from, addDays(last, 1)), anomalies: currentAnomalies(db, projectId, now), known, now });
}

/** What is suspicious about the bill and in what a check asks AWS for; `regions` are those it has just read. Answers what is new or has changed. */
export async function watchUse(db: DatabaseSync, monitor: Monitor, regions: string[], now: number): Promise<Suspicion[]> {
  const check = checkOf(db, monitor, now), { projectId, settings, state, aws } = check, found = watchBill(check);
  if (settings.security.enabled && regions.length) found.push(...(await Promise.all([watchDatabases(check, regions), fromRegions(check, "guardduty", regions, (region) => readGuardDuty(aws, region, now - 30 * DAY_MS))])).flat());
  else { delete state.sources.databases; delete state.sources.guardduty; }
  saveState(db, projectId, state);
  return keepFound(db, monitor, found, now);
}
