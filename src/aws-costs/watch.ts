// What in an account does not look right. What people and programs do is judged as soon as it is known (`judgeEvents`): from
// CloudTrail's event history (`readHistory`), or after seconds where EventBridge brings it (instant.ts). What the list of
// what runs (`watchList`), the bill, the databases and GuardDuty (`watchUse`) say is judged with each check. When somebody turns up for the first time it is looked
// up what they did before, so all of it works from the first day: it is compared with what CloudTrail remembers of 90 days.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { mapWithConcurrency } from "../concurrency.js";
import { loadAwsAddresses } from "./aws-addresses.js";
import type { AwsClient } from "./aws-client.js";
import { checkOf, countPaid, due, open, othersOnBoard, PROBE_MS_PER_METRIC, publicPrices, type Check, type Reading } from "./check.js";
import { readDatabaseUse } from "./database-use.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, HOUR_MS, settledThrough } from "./days.js";
import { deedName } from "./deeds.js";
import { expectedIn } from "./expected.js";
import { gpuIn, gpuMeter, gpuRanBefore, gpuSeverity, gpuStart } from "./gpu.js";
import { readGuardDuty } from "./guardduty.js";
import { byAws, forgetOld, isFamiliar, isMachine, isPerson, learn, newPerson, see, whoOf, type Habits } from "./habits.js";
import { isOwnWork } from "./instant.js";
import { isRightsTest } from "./kill.js";
import type { LiveRate } from "./live.js";
import { usd } from "./numbers.js";
import { currentAnomalies } from "./snapshot.js";
import { firstBilledDays, getMonitor, putEntry, readBilled, readEntries, readEntry, readLive, saveState, type Monitor } from "./store.js";
import { beginsUse, goesOn, incidentsOf, isRefused, isSignIn, noteRefused, RECENT_MS, signsOf, type Machines, type Sign, type Suspicion } from "./suspicions.js";
import { CHANGES, CHANGES_MADE, PAUSE_MS, readStretch, readTrail, type Lookup, type TrailPosition, type TrailRecord } from "./trail.js";
import { billSuspicions, sameService, type Appeared } from "./unusual-use.js";

/** What is usual in the account, how far the event history was read, where it could not be, and signs that wait for others like them. */
interface Watch extends Habits { positions: Record<string, TrailPosition>; unread: string[]; recent: Sign[] }

const WATCH = "watch";
const readWatch = (db: DatabaseSync, id: string): Watch => ({ people: {}, services: {}, regions: {}, positions: {}, unread: [], recent: [], ...readEntry<Watch>(db, id, WATCH, WATCH) });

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
  const { aws, state, id } = checkOf(db, monitor, now), watch = readWatch(db, id), positions: Watch["positions"] = {}, failures = new Map<string, string>();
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

/** Until when the past is looked up of something done at a time: until what is still to be read begins, where that is earlier. What is read of it later is older, and would look new beside a past that ends after it. */
const pastUntil = ({ now, watch }: Watching, at: number): number => Math.max(now - MEMORY_MS, Math.min(at, ...Object.values(watch.positions).flatMap(({ gap }) => gap ? [gap.from] : [])) - 1000);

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
  const pasts = await inRegions(regions, named, async (region, [who, { username, event }]) => [{ who, ...await pastOf(watching, region, username, pastUntil(watching, event.at)) }]);
  for (const [who, record] of met) {
    const { at } = record.event, past = pasts.filter((item) => item.who === who), before = past.flatMap((item) => item.records).filter((earlier) => whoOf(earlier.event.actor) === who && earlier.event.at < at && !isSignIn(earlier, "Failure"));
    const person = newPerson(Math.min(at, ...before.map((earlier) => earlier.event.at)));
    for (const earlier of before) learn(person, earlier, deedName(earlier));
    // A program that does more than can be looked up is watched for some days first; a person's habits show in less. Each machine is looked up by itself, so one that was just started says nothing about the others with its role.
    person.known = before.length > 0 && (isPerson(record) || past.every((item) => item.whole) && (!isMachine(record.event.actor) || isFamiliar(person, at)));
    if (!person.known) person.first = at;
    noteRefused(person, before);
    watch.people[who] = person;
  }
}

/** What Joint Bob did for its instant events does not make a region or a service one that is used. */
const isChange = (record: TrailRecord): boolean => !record.error && !byAws(record) && CHANGES.test(record.event.name) && !isOwnWork(record, undefined);
/** From which day on each service or region was in use, by the bill and by what runs there. Costs that are calculated without a bill only begin with a month, but the list knows since when something runs. */
function inUseSince({ db, id }: Watching, dimension: "service" | "region"): Appeared[] {
  const running = readLive(db, id)!.resources.flatMap((resource) => resource.startedAt ? [{ name: resource[dimension], day: dayOf(Date.parse(resource.startedAt)) }] : []);
  return [...firstBilledDays(db, id, dimension === "service" ? "usage" : dimension), ...running];
}
/** That was well before: days begin at midnight, and the bill can be corrected. */
const longInUse = (since: Appeared[], is: (name: string) => boolean, at: number): Appeared | undefined => since.find(({ name, day }) => is(name) && dayStart(day) < at - 2 * DAY_MS);
const NAMES_ASKED = 3, SOURCE_PAGES = 3;

/** When something was changed before, in a service when one is given; null when it never was. What is asked for more than can be read is in use. */
async function usedBefore(aws: AwsClient, region: string, lookup: Lookup, from: number, until: number, pages: number, source = ""): Promise<number | null> {
  const { records, reached } = await readStretch(aws, region, lookup, from, until, pages), used = records.find((record) => (!source || record.event.source === source) && isChange(record));
  return used ? used.event.at : reached > from ? reached : null;
}

/** Finds out whether the services that turned up were used before: by the bill and what runs, by the same thing done before, or by any change in them. */
async function meetServices(watching: Watching, regions: string[], records: TrailRecord[]): Promise<void> {
  const { aws, now, watch } = watching, since = inUseSince(watching, "service"), unknown = new Map<string, TrailRecord[]>();
  for (const record of records.filter(beginsUse)) if (!watch.services[record.event.source]) unknown.set(record.event.source, [...(unknown.get(record.event.source) ?? []), record]);
  for (const [source, found] of unknown) {
    const known = longInUse(since, (name) => sameService(source, name), Math.min(...found.map(({ event }) => event.at)));
    if (known) { see(watch.services, source, dayStart(known.day)); unknown.delete(source); }
  }
  const lookups = [...unknown].flatMap(([source, found]): Array<{ source: string; until: number; lookup: Lookup; pages: number }> => {
    const until = pastUntil(watching, Math.min(...found.map(({ event }) => event.at)));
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
async function meetRegions(watching: Watching, records: TrailRecord[]): Promise<void> {
  const { aws, now, watch } = watching, since = inUseSince(watching, "region"), changes = records.filter(beginsUse);
  await Promise.all([...new Set(changes.map(({ event }) => event.region))].filter((region) => !watch.regions[region]).map(async (region) => {
    const first = Math.min(...changes.filter(({ event }) => event.region === region).map(({ event }) => event.at)), known = longInUse(since, (name) => name === region, first);
    if (known) { see(watch.regions, region, dayStart(known.day)); return; }
    const used = await usedBefore(aws, region, CHANGES_MADE, now - MEMORY_MS, pastUntil(watching, first), 2);
    if (used) see(watch.regions, region, used);
  }));
}

/** Learns what has to be known about whoever and whatever turned up before it can be judged. */
async function meet(watching: Watching, records: TrailRecord[]): Promise<void> {
  const { db, id, now, watch } = watching, regions = readLive(db, id)!.regions.filter((region) => !watch.unread.includes(region));
  if (records.some(({ event }) => isMachine(event.actor))) await loadAwsAddresses(now);
  // What somebody did before is looked up where things happen now: in every region of the account it would take minutes.
  await meetPeople(watching, regions.filter((region) => region === HOME_REGION || records.some((record) => record.event.region === region)), records);
  await meetServices(watching, regions, records);
  await meetRegions(watching, records);
}

/** What an hour of the GPU machines that somebody starts costs. */
async function priceGpus(watching: Watching, records: TrailRecord[], { resources: listed, groups = [] }: LiveRate): Promise<Machines> {
  const priceOf = publicPrices(watching), started = records.flatMap((record) => { const start = gpuStart(record, listed); return start ? [{ event: record.event, start }] : []; });
  return { listed, groups, hourly: new Map(await Promise.all(started.map(async ({ event, start }) => [event.id, await priceOf(event.region, gpuMeter(start.type))] as const))) };
}

/** What the events are signs of. What they show is usual from then on. */
function judge(watching: Watching, records: TrailRecord[], machines: Machines): Sign[] {
  const { settings, state, watch, now } = watching, own = [state.account!.id, ...Object.keys(state.accountNames), ...othersOnBoard(watching).flatMap((other) => other.state.account?.id ?? [])];
  const isExpected = expectedIn(settings.security.expected), signs = signsOf(records, watch, own, watch.recent, machines).filter((sign) => !isExpected(sign.event));
  const refused = records.filter((record) => isRefused(record) && watch.people[whoOf(record.event.actor)]);
  for (const who of new Set(refused.map((record) => whoOf(record.event.actor)))) noteRefused(watch.people[who], refused.filter((record) => whoOf(record.event.actor) === who));
  // A sign is kept as long as one that counts it.
  const recent = signs.filter((sign) => sign.event.at > now - RECENT_MS);
  watch.recent = signs.filter((sign) => recent.some((later) => later.event.at - sign.event.at < HOUR_MS));
  forgetOld(watch, now);
  return signs;
}

/** Keeps what is new or has changed, and answers it. It does not wait for anything, so what others keep at the same time is not lost. */
function keep({ db, id, now }: Check, found: (known: Suspicion[]) => Suspicion[]): Suspicion[] {
  const known = readEntries<Suspicion>(db, id, "suspicion", { since: now - 45 * DAY_MS }), before = new Map(known.map((item) => [item.id, JSON.stringify(item)]));
  const changed = found(known).filter((item) => JSON.stringify(item) !== before.get(item.id));
  for (const item of changed) putEntry(db, id, "suspicion", item.id, item.last, item);
  return changed;
}

/** Judges what people and programs did, from the event history or as it came, and answers what is new or has changed. In an account one call waits for the other: each goes on with what the last one left as usual. An event may come again. */
export async function judgeEvents(db: DatabaseSync, monitor: Monitor, records: TrailRecord[], now: number, history?: History): Promise<Suspicion[]> {
  const check = checkOf(db, monitor, now), { id, state } = check, watch = readWatch(db, id), watching: Watching = { ...check, watch };
  if (history) { Object.assign(watch.positions, history.positions); watch.unread = history.unread; }
  const others = records.filter((record) => !isOwnWork(record, monitor.runs.instant?.name) && !isRightsTest(record));
  const [machines] = await Promise.all([priceGpus(watching, others, readLive(db, id)!), meet(watching, others)]);
  const signs = judge(watching, others, machines);
  // The credentials may belong to another account by now, whose people have other habits.
  if (getMonitor(db, id)?.state.account?.id !== state.account!.id) return [];
  // What is usual is only kept once everything was judged, so what fails is judged the next time.
  putEntry(db, id, WATCH, WATCH, now, watch);
  return keep(check, (known) => incidentsOf(signs, known));
}

/** Keeps what another service or a number showed, as the incident it goes on with. */
export const keepFound = (db: DatabaseSync, monitor: Monitor, found: Suspicion[], now: number): Suspicion[] => keep(checkOf(db, monitor, now), (known) => found.map((item) => goesOn(item, known)));

// ---- what the list, the bill, the databases and GuardDuty say ----

/** What an endpoint of a model runs on no event says, and neither does the start of a notebook that was there before. Without the watch this is true of every GPU machine. */
const onlyListed = ({ settings }: Check, kind: string): boolean => kind === "machine-learning" || !settings.security.enabled;

/** A GPU machine that is new on the list while no other runs. Answers what is new or has changed. */
export function watchList(db: DatabaseSync, monitor: Monitor, { live, changes }: Reading, now: number): Suspicion[] {
  const check = checkOf(db, monitor, now), started = changes.filter(({ what, resource, group }) => what === "started" && !group && gpuIn(resource.detail) !== null && onlyListed(check, resource.kind));
  if (!started.length || gpuRanBefore(live.resources, started.map(({ resource }) => resource.id), now)) return [];
  const [{ resource: { id: subject, name, detail, region, service }, after }] = started;
  return keep(check, (known) => known.some((item) => item.kind === "gpu" && item.subject === subject && item.last > now - DAY_MS) ? [] : [{ id: `gpu|${subject}|${now}`, kind: "gpu", subject, severity: gpuSeverity(after),
    title: `A GPU machine runs: ${name}, ${gpuIn(detail)}${after === null ? "" : `: ${usd(after)} an hour`}`, text: "No other GPU machine runs in this account.", at: now, last: now, actor: "", from: "", region, service, events: [] }]);
}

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
function watchBill({ db, id, state, now }: Check): Suspicion[] {
  if (!state.billedAt || !state.billedBy.usage) return [];
  const last = settledThrough(state.billedAt), since = state.billedBy.usage, from = addDays(last, -30), known = readEntries<Suspicion>(db, id, "suspicion", { since: now - 45 * DAY_MS });
  return billSuspicions({ services: firstBilledDays(db, id, "usage"), regions: firstBilledDays(db, id, "region"), since, rows: readBilled(db, id, "usage", from, addDays(dayOf(now), 1)),
    days: daysBetween(from < since ? since : from, addDays(last, 1)), anomalies: currentAnomalies(db, id, now), groups: readLive(db, id)?.groups ?? [], known, now });
}

/** What is suspicious about the bill and in what a check asks AWS for; `regions` are those it has just read. Answers what is new or has changed. */
export async function watchUse(db: DatabaseSync, monitor: Monitor, regions: string[], now: number): Promise<Suspicion[]> {
  const check = checkOf(db, monitor, now), { id, settings, state, aws } = check, found = watchBill(check);
  if (settings.security.enabled && regions.length) found.push(...(await Promise.all([watchDatabases(check, regions), fromRegions(check, "guardduty", regions, (region) => readGuardDuty(aws, region, now - 30 * DAY_MS))])).flat());
  else { delete state.sources.databases; delete state.sources.guardduty; }
  saveState(db, id, state);
  return keepFound(db, monitor, found, now);
}
