// The second half of a check: what in the account does not look right. It runs after the costs were read and told, because
// when somebody turns up for the first time it looks up what they did before, and the first time that is everybody. So it
// works from the first day: everything is compared with what CloudTrail remembers of the last 90 days.
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { mapWithConcurrency } from "../concurrency.js";
import type { AwsClient } from "./aws-client.js";
import { checkOf, countPaid, due, open, part, PROBE_MS_PER_METRIC, type Check } from "./check.js";
import { readDatabaseUse } from "./database-use.js";
import { addDays, DAY_MS, dayOf, daysBetween, dayStart, HOUR_MS, settledThrough } from "./days.js";
import { deedName } from "./deeds.js";
import { expectedIn } from "./expected.js";
import { readGuardDuty } from "./guardduty.js";
import { byAws, forgetOld, isPerson, learn, newPerson, see, whoOf, type Habits } from "./habits.js";
import { currentAnomalies } from "./snapshot.js";
import { firstBilledDays, putEntry, readBilled, readEntries, readEntry, saveState, type Monitor } from "./store.js";
import { beginsUse, goesOn, incidentsOf, isRefused, isSignIn, noteRefused, RECENT_MS, signsOf, type Sign, type Suspicion } from "./suspicions.js";
import { CHANGES, CHANGES_MADE, PAUSE_MS, readStretch, readTrail, type Lookup, type TrailPosition, type TrailRecord } from "./trail.js";
import { billSuspicions, sameService, type Appeared } from "./unusual-use.js";

/** What is usual in the account, how far everything was read, and signs that wait for others like them. */
interface Watch extends Habits { positions: Record<string, TrailPosition>; recent: Sign[]; databasesRead?: { at: number; metrics: number } }

const WATCH = "watch";
const newWatch = (): Watch => ({ people: {}, services: {}, regions: {}, positions: {}, recent: [] });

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

interface Watching extends Check { watch: Watch; regions: string[]; /** What could not be read, by region. */ failures: Map<string, string> }

/** Asks in several regions at once, and in each one thing after the other, as slowly as AWS wants it. */
async function inRegions<T, R>(regions: string[], items: T[], ask: (region: string, item: T) => Promise<R[]>): Promise<R[]> {
  return (await mapWithConcurrency(regions, 10, async (region) => {
    const found: R[] = [];
    for (const [index, item] of items.entries()) {
      if (index) await wait(PAUSE_MS);
      found.push(...await ask(region, item));
    }
    return found;
  })).flat();
}

/** Reads something in each region. One that cannot be read is remembered with its reason, and the others count. */
const eachRegion = async <T>(regions: string[], failures: Map<string, string>, read: (region: string) => Promise<T[]>): Promise<T[]> => (await mapWithConcurrency(regions, 10, async (region) => {
  try { return await read(region); } catch (error) { failures.set(region, (error as Error).message); return []; }
})).flat();

/** What happened since the last check. A region that cannot be read is read from the same place the next time. */
async function readEvents({ aws, now, state, watch, regions, failures }: Watching): Promise<TrailRecord[]> {
  const asked = (region: string): Lookup[] => regions.includes(region) ? [CHANGES_MADE, ...SECRETS] : region === HOME_REGION ? [CHANGES_MADE] : [SIGN_INS];
  const records = await eachRegion([...new Set([...regions, ...open(state, SIGN_IN_REGIONS)])], failures, async (region) => {
    const positions: Watch["positions"] = {};
    const found = await inRegions([region], asked(region), async (_, lookup) => {
      const key = `${lookup[1]}|${region}`, read = await readTrail(aws, region, lookup, watch.positions[key], now, PAGES);
      positions[key] = read.position;
      return read.records;
    });
    // Not before every request was answered: when one fails, what the others found is not judged either.
    Object.assign(watch.positions, positions);
    return found;
  });
  // Who writes a secret is found both as a change and among the secrets.
  return [...new Map(records.map((record) => [record.event.id, record])).values()];
}

/** The most people who are looked up in one check. Others are, when they turn up again. */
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

const isChange = (record: TrailRecord): boolean => !record.error && !byAws(record) && CHANGES.test(record.event.name);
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

/** What the events since the last check are signs of. */
async function watchEvents(watching: Watching, known: Suspicion[]): Promise<Suspicion[]> {
  const { settings, state, watch, regions, failures, now } = watching, records = await readEvents(watching), readable = regions.filter((region) => !failures.has(region));
  // What somebody did before is looked up where things happen now: in every region of the account it would take minutes.
  await meetPeople(watching, readable.filter((region) => region === HOME_REGION || records.some((record) => record.event.region === region)), records);
  await meetServices(watching, readable, records);
  await meetRegions(watching, records);
  const isExpected = expectedIn(settings.security.expected), signs = signsOf(records, watch, [state.account!.id, ...Object.keys(state.accountNames)], watch.recent).filter((sign) => !isExpected(sign.event));
  const refused = records.filter((record) => isRefused(record) && watch.people[whoOf(record.event.actor)]);
  for (const who of new Set(refused.map((record) => whoOf(record.event.actor)))) noteRefused(watch.people[who], refused.filter((record) => whoOf(record.event.actor) === who));
  // A sign is kept as long as one that counts it.
  const recent = signs.filter((sign) => sign.event.at > now - RECENT_MS);
  watch.recent = signs.filter((sign) => recent.some((later) => later.event.at - sign.event.at < HOUR_MS));
  forgetOld(watch, now);
  return incidentsOf(signs, known);
}

/** How much the databases are used, once an hour. */
async function watchDatabases(watching: Watching): Promise<Suspicion[]> {
  const { aws, now, watch, regions, failures } = watching;
  if (!due(watch.databasesRead, now, HOUR_MS, PROBE_MS_PER_METRIC)) return [];
  let asked = 0;
  const found = await eachRegion(regions, failures, async (region) => {
    const { found: unusual, metrics } = await readDatabaseUse(aws, region, now);
    asked += metrics;
    return unusual;
  });
  countPaid(watching, 0, asked);
  watch.databasesRead = { at: now, metrics: asked };
  return found;
}

/** The bill of the last weeks beside the days before them. */
function watchBill({ db, projectId, state, now }: Check, known: Suspicion[]): Suspicion[] {
  if (!state.billedAt || !state.billedBy.usage) return [];
  const last = settledThrough(state.billedAt), since = state.billedBy.usage, from = addDays(last, -30);
  return billSuspicions({ services: firstBilledDays(db, projectId, "usage"), regions: firstBilledDays(db, projectId, "region"), since, rows: readBilled(db, projectId, "usage", from, addDays(dayOf(now), 1)),
    days: daysBetween(from < since ? since : from, addDays(last, 1)), anomalies: currentAnomalies(db, projectId, now), known, now });
}

const regionsNotRead = (failures: Map<string, string>): string | null => {
  const [first] = failures;
  return first ? `${failures.size === 1 ? "One region" : `${failures.size} regions`} could not be read. ${first[0]}: ${first[1]}` : null;
};

/** What CloudTrail, CloudWatch and GuardDuty say. What is usual is only kept once everything was judged, so what fails is judged the next time. */
async function watchActivity(check: Check, regions: string[], known: Suspicion[]): Promise<Suspicion[]> {
  const { db, projectId, state, aws, now } = check, watching: Watching = { ...check, watch: readEntry<Watch>(db, projectId, WATCH, WATCH) ?? newWatch(), regions, failures: new Map() };
  const found = await part(check, "security", async () => {
    const incidents = await watchEvents(watching, known), databases = await watchDatabases(watching);
    putEntry(db, projectId, WATCH, WATCH, now, watching.watch);
    return [...incidents, ...databases];
  });
  if (found) state.sources.security!.error = regionsNotRead(watching.failures);
  const unguarded = new Map<string, string>(), guarded = await part(check, "guardduty", () => eachRegion(regions, unguarded, (region) => readGuardDuty(aws, region, now - 30 * DAY_MS)));
  if (guarded) state.sources.guardduty!.error = regionsNotRead(unguarded);
  return [...found ?? [], ...guarded ?? []];
}

/** Looks for what is suspicious and keeps it. Answers what is new or has changed; `regions` are those the check has just read. */
export async function watchAccount(db: DatabaseSync, monitor: Monitor, regions: string[], now: number): Promise<Suspicion[]> {
  const check = checkOf(db, monitor, now), { projectId, settings, state } = check, known = readEntries<Suspicion>(db, projectId, "suspicion", { since: now - 45 * DAY_MS });
  const found = watchBill(check, known);
  if (settings.security.enabled && regions.length) found.push(...await watchActivity(check, regions, known));
  else { delete state.sources.security; delete state.sources.guardduty; }
  const before = new Map(known.map((item) => [item.id, JSON.stringify(item)])), changed = found.map((item) => item.events.length ? item : goesOn(item, known)).filter((item) => JSON.stringify(item) !== before.get(item.id));
  for (const item of changed) putEntry(db, projectId, "suspicion", item.id, item.last, item);
  saveState(db, projectId, state);
  return changed;
}
