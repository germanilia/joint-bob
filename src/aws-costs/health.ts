// What the monitors find that a person set up: whether something is wrong with a resource of a type they have watched
// (public/app/aws-costs-monitors.js), or a metric of CloudWatch that they named is over its limit. A part of it AWS's lists tell
// with every check (standing.ts); CloudWatch, which charges for every number, is asked every five minutes, which is how long one
// is good for. What is only so for a moment, as while something scales, is told nobody.
import { checkWords, filled, metricWords, MONITORS, numbersOf, type MonitorCheck, type MonitorMetric } from "../../public/app/aws-costs-monitors.js";
import { mapWithConcurrency } from "../concurrency.js";
import type { AwsClient } from "./aws-client.js";
import { countPaid, due, notRead, type Check } from "./check.js";
import { isAbout, type AlertRule } from "./config.js";
import { arnEnds, byRegion, taggedArns, type RegionFailure } from "./inventory.js";
import type { LiveRate } from "./live.js";
import { readSeries } from "./metrics.js";
import { sum, usd } from "./numbers.js";
import { isMeant } from "./rules.js";
import { standingsOf, type Standing, type Wrong } from "./standing.js";

/** Something that is wrong with a resource. `rule` is the monitor that looks for it, and `told` whether it has lasted as long as somebody wants before they hear of it. */
export interface Problem { rule: string; /** What is wrong with what. The same is the same problem. */ id: string; /** What the resource is called. */ name: string; since: number; /** The most of it that ran since then. */ most: number; told: boolean; title: string; /** What AWS says about it. */ text: string; /** What somebody asked to be told of, and where it is. */ asked: string }
/** What a monitor watches in a region: how many, and what the first of them are called. */
export interface Watched { count: number; names: string[] }
/** What is known by the monitors of an account, each by the id of its alert. `read`: when CloudWatch was last asked, for how many metrics, what for, and where it did not answer. */
export interface Health { read?: { at: number; metrics: number; asked: string; unread: RegionFailure[] }; rules: Record<string, { watched: Record<string, Watched>; problems: Problem[] }> }

/** One thing that a monitor looks for. */
interface Look { rule: AlertRule; /** The type of resource; none for a metric that somebody named. */ type?: string; id: string; /** With what the ids of its problems begin. */ key: string; check: MonitorCheck; limit: number; minutes: number; /** When it tells, in words. */ words: string }

function looksOf(rule: AlertRule): Look[] {
  const { condition } = rule;
  if (condition.kind === "health") return Object.entries(condition.checks).map(([id, chosen]) => { const { type } = condition, check = MONITORS[type].checks[id]; return { rule, type, id, key: `${type}.${id}`, check, ...numbersOf(check, chosen), words: checkWords(type, id, chosen) }; });
  if (condition.kind !== "metric") return [];
  const { namespace, metric, by, stat, above, limit, minutes } = condition;
  return [{ rule, id: "metric", key: `metric.${metric}`, limit, minutes, words: metricWords(condition), check: { says: "", title: by.length ? `${metric} of {name}: {value}` : `${metric}: {value}`, below: !above, total: stat === "Sum", metrics: [{ namespace, by, name: metric, stat }] } }];
}

// ---- the numbers of CloudWatch ----

const PERIOD_MS = 5 * 60_000;
/** CloudWatch has a number a little after its time, and some of them later than that. */
const READY_MS = 2 * 60_000, LATE_MS = 15 * 60_000;
/** Each metric it is asked for costs money, so where there are hundreds they are read less often: three seconds for each are at most $9 a month. */
const MS_PER_METRIC = 3000;
/** The most questions of one request; of searches CloudWatch takes no more. */
const QUESTIONS = 100;

/** A metric as it is asked for. `kind`: only of what the list of running resources has of it. */
type Asked = MonitorMetric & { kind?: string };
/** What a metric had for one resource, by the beginning of every five minutes. `ids` are the values of its dimensions. */
interface Track { ids: string[]; values: Map<number, number> }

const asked = ({ check: { metrics = [] }, type }: Look): Asked[] => metrics.flatMap((metric) => [metric, ...(metric.of ? [{ ...metric, name: metric.of }] : [])]).map((metric) => ({ ...metric, kind: type && metric.by.length === 1 ? MONITORS[type].kind : undefined }));
const keyOf = ({ namespace, by, name, stat, lasting = false, kind = "" }: Asked): string => [namespace, ...by, name, stat, lasting, kind].join("|");
const quoted = (name: string): string => /^[\w/]+$/.test(name) ? name : `"${name}"`;

/** Asks for a metric of every resource that had one in the last two weeks, or of those that are there. */
function questions(metric: Asked, live: LiveRate, region: string, index: number): object[] {
  const { namespace, by, name, stat, lasting, kind } = metric, Period = lasting ? 60 : PERIOD_MS / 1000;
  if (!kind) return [{ Id: `m${index}`, Label: by.map((dimension) => `\${PROP('Dim.${dimension}')}`).join("|") || name, Expression: `SEARCH('{${[namespace, ...by].map(quoted).join(",")}} MetricName="${name}"', '${stat}', ${Period})` }];
  return live.resources.filter((item) => item.kind === kind && item.region === region && item.running && !item.group).map(({ id }, at) => ({ Id: `m${index}_${at}`, Label: id, MetricStat: { Metric: { Namespace: namespace, MetricName: name, Dimensions: [{ Name: by[0], Value: id }] }, Period, Stat: stat } }));
}

/** What some metrics had in a region between two times, by their keys, and how many CloudWatch charges for. */
async function readTracks(aws: AwsClient, live: LiveRate, region: string, metrics: Asked[], from: number, to: number): Promise<{ tracks: Map<string, Track[]>; paid: number }> {
  const all = metrics.flatMap((metric, index) => questions(metric, live, region, index)), found = new Map<string, Track>(), tracks = new Map(metrics.map((metric) => [keyOf(metric), [] as Track[]]));
  for (let first = 0; first < all.length; first += QUESTIONS) for (const { Id, Label = "", Timestamps, Values } of await readSeries(aws, region, all.slice(first, first + QUESTIONS), from, to)) {
    const metric = metrics[Number(/\d+/.exec(Id)![0])], key = `${Id}|${Label}`, track = found.get(key) ?? { ids: metric.by.length ? Label.split("|") : [], values: new Map<number, number>() };
    // The rest of a long answer comes with the next page.
    if (!found.has(key)) { found.set(key, track); tracks.get(keyOf(metric))!.push(track); }
    // Of what is read by the minute, the least of every five counts.
    Timestamps.forEach((time, index) => { const at = Math.floor(time * 1000 / PERIOD_MS) * PERIOD_MS; track.values.set(at, Math.min(Values[index], track.values.get(at) ?? Infinity)); });
  }
  return { tracks, paid: found.size };
}

const periods = (last: number, count: number): number[] => Array.from({ length: count }, (_, index) => last - index * PERIOD_MS);
const periodsIn = (minutes: number): number => Math.max(1, Math.ceil(minutes * 60_000 / PERIOD_MS));

/** Over all of the time: how much there was of something, or which share of the whole that was. One that was told of already goes on until it is down to half of the limit. */
function inTotal({ check: { below, least = 0 }, limit, minutes }: Look, { values }: Track, whole: Track | undefined, to: number, going: boolean): { since: number; value: number } | null {
  const times = periods(to - PERIOD_MS, periodsIn(minutes)), all = (track: Pick<Track, "values">): number => sum(times.map((time) => track.values.get(time) ?? 0)), amount = all({ values });
  const value = !whole ? amount : amount && Math.min(100, amount / all(whole) * 100), isOver = below ? value < limit : value > limit && amount >= least;
  return isOver || going && !below && value > limit / 2 ? { since: times.filter((time) => values.get(time)).at(-1) ?? times.at(-1)!, value } : null;
}

/** In every five minutes of the time, up to the newest number. One that was told of already is over once none of them is beyond the limit. */
function allAlong({ check: { below }, limit, minutes }: Look, factor: number, { values }: Track, to: number, going: boolean): { since: number; value: number } | null {
  const newest = Math.max(...values.keys()), count = periodsIn(minutes);
  if (to - PERIOD_MS - newest > LATE_MS) return null;
  const beyond = periods(newest, count).map((time) => ({ since: time, value: (values.get(time) ?? NaN) * factor })).filter(({ value }) => below ? value < limit : value > limit);
  return beyond.length === count || going && beyond.length ? { since: beyond.at(-1)!.since, value: beyond[0].value } : null;
}

// ---- what is wrong now ----

/** What was read in a region: how the resources of each type stand, and what CloudWatch had. Null is what could not be read, or is not read again yet, and `unread` are single looks that could not be answered. */
interface Seen { region: string; standings: Map<string, Standing[] | null>; unread: Set<string>; tracks: Map<string, Track[]> | null; paid: number }
/** What is read of CloudWatch now, and where it could not be. */
interface Range { from: number; to: number; unread: RegionFailure[] }

async function readRegion({ aws, settings: { tag }, now }: Check, live: LiveRate, region: string, looks: Look[], range: Range | null, failures: RegionFailure[]): Promise<Seen> {
  const missing = (into: RegionFailure[]) => (error: Error): null => { into.push({ region, error: error.message }); return null; };
  const ends = tag ? await taggedArns(aws, region, tag).then((arns) => new Set([...arns, ...arns.flatMap(arnEnds)]), missing(failures)) : new Set<string>();
  const unread = new Set<string>(), failed = (type: string) => (error: Error, checks: string[]): void => { missing(failures)(error); for (const check of checks) unread.add(`${type}.${check}`); };
  if (!ends) return { region, standings: new Map(), unread, tracks: null, paid: 0 };
  const isOurs = (arn: string, tags: Record<string, string> = {}): boolean => !tag || ends.has(arn) || tag.key in tags && tag.values.includes(tags[tag.key]);
  const types = [...new Set(looks.flatMap(({ type }) => type ?? []))], metrics = [...new Map(looks.flatMap(asked).map((metric) => [keyOf(metric), metric])).values()], checksOf = (type: string): Set<string> => new Set(looks.filter((look) => look.type === type).map(({ id }) => id));
  const [standings, read] = await Promise.all([
    Promise.all(types.map(async (type) => [type, await standingsOf(type, { aws, region, live, now, checks: checksOf(type), isOurs, failed: failed(type) }).catch(missing(failures))] as const)),
    range && metrics.length ? readTracks(aws, live, region, metrics, range.from, range.to).catch(missing(range.unread)) : null,
  ]);
  // What is asked for by its id is on the list of running resources, which has only what is ours.
  for (const metric of read ? metrics : []) if (!metric.kind) read!.tracks.set(keyOf(metric), read!.tracks.get(keyOf(metric))!.filter(({ ids }) => !tag || ids.some((id) => isOurs(id))));
  return { region, standings: new Map(standings), unread, tracks: read?.tracks ?? null, paid: read?.paid ?? 0 };
}

/** What people call "app/shop/50dc6c495c0c9188" or "arn:aws:states:eu-central-1:123456789012:stateMachine:orders". */
const shortName = (id: string): string => /^(?:app|net|gwy|targetgroup)\/([^/]+)\//.exec(id)?.[1] ?? (id.startsWith("arn:") ? id.split(/[:/]/).at(-1)! : id);
/** Dimensions of AWS's own metrics that are the same for all resources. */
const SAME = ["ClientId", "Region"];

/** What a resource is called that a metric was found for. */
function nameOf({ type }: Look, { by, name, kind }: Asked, { ids }: Track, live: LiveRate, region: string): string {
  if (kind) return live.resources.find((item) => item.kind === kind && item.region === region && item.id === ids[0])!.name;
  return ids.filter((_, index) => !type || !SAME.includes(by[index])).map(shortName).join(" / ") || name;
}

/** Something wrong with a resource. `since`: from when on, where that is known, and then it has lasted long enough. */
interface Found extends Wrong { id: string; name: string; since?: number }

const amount = (value: number): string => value.toLocaleString("en-US", Math.abs(value) < 100 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 0 });

/** What a look finds in the numbers of CloudWatch. */
function foundInTracks(look: Look, tracks: Map<string, Track[]>, live: LiveRate, region: string, to: number, isGoing: (id: string) => boolean): Found[] {
  return look.check.metrics!.flatMap((metric) => {
    const [part, whole] = asked({ ...look, check: { ...look.check, metrics: [metric] } }), wholes = whole && new Map(tracks.get(keyOf(whole))!.map((track) => [track.ids.join("|"), track]));
    return tracks.get(keyOf(part))!.flatMap((track): Found[] => {
      const id = track.ids.join("|"), name = nameOf(look, part, track, live, region), over = look.check.total ? inTotal(look, track, wholes && (wholes.get(id) ?? { ids: [], values: new Map() }), to, isGoing(id)) : allAlong(look, metric.factor ?? 1, track, to, isGoing(id));
      return over ? [{ id, name, since: over.since, title: filled(look.check.title!, { name, value: amount(over.value) }), text: "" }] : [];
    });
  });
}

/** What a look finds in how the resources stand. */
function foundInStandings({ id: check, limit }: Look, standings: Standing[], isGoing: (id: string) => boolean): Found[] {
  return standings.flatMap(({ id, name, hourly, part, wrong }): Found[] => {
    const isDear = check === "cost" && !part && hourly !== null && hourly > limit * (isGoing(id) ? 0.9 : 1), found = isDear ? { title: `${name} costs ${usd(hourly)} an hour`, text: `That is ${usd(hourly * 24)} a day.` } : wrong[check];
    return found ? [{ ...found, id, name }] : [];
  });
}

/** Something wrong as it is told. What was told of stays as it was then. Where more runs than ever since it began, something is growing and not stuck, however long that takes: its time begins anew. */
async function problemFrom({ rule, minutes, words }: Look, { name, title, text, why, since, running = 0 }: Found, id: string, region: string, before: Problem | undefined, now: number): Promise<Problem> {
  if (before?.told) return before;
  const most = before?.most ?? running, begun = running > most ? now : before?.since ?? since ?? now, told = since !== undefined || now - begun >= minutes * 60_000, reason = told && why ? await why().catch((error: Error) => `Why, AWS did not say: ${error.message}`) : "";
  return { rule: rule.id, id, name, since: begun, most: Math.max(most, running), told, title, text: [text, reason].filter(Boolean).join("\n"), asked: `You asked to hear when ${words}. This is in ${region}.` };
}

/** How many names of what is watched the page has. */
const NAMED = 20;

/** What a monitor watches and finds, from what was read of every region. Where that is nothing new, what was known stays. */
async function judge(looks: Look[], seen: Seen[], known: Health["rules"][string] | undefined, live: LiveRate, to: number, now: number): Promise<Health["rules"][string]> {
  const problems: Problem[] = [], watched: Record<string, Watched> = {}, [{ rule: { condition }, type = "" }] = looks, means = ({ id, name, title = "" }: { id: string; name: string; title?: string }, region: string): boolean => (condition.kind === "health" || condition.kind === "metric") && isMeant(condition, [name, id, region], title);
  for (const { region, standings, unread, tracks } of seen) {
    const all = standings.get(type)?.filter(({ part }) => !part) ?? (tracks && looks.flatMap((look) => asked(look).flatMap((metric) => tracks.get(keyOf(metric))!.map((track) => ({ id: track.ids.join("|"), name: nameOf(look, metric, track, live, region) })))));
    const names = all && [...new Set(all.filter((item) => means(item, region)).map(({ name }) => name))].sort(), its = names ? { count: names.length, names: names.slice(0, NAMED) } : known?.watched[region];
    if (its?.count) watched[region] = its;
    for (const look of looks) {
      const prefix = `${look.key}|${region}|`, before = new Map((known?.problems ?? []).filter(({ id }) => id.startsWith(prefix)).map((problem) => [problem.id, problem])), isGoing = (id: string): boolean => before.get(prefix + id)?.told === true, standing = !unread.has(look.key) && standings.get(type);
      const found = look.check.metrics ? tracks && foundInTracks(look, tracks, live, region, to, isGoing) : standing && foundInStandings(look, standing, isGoing);
      problems.push(...(found ? await Promise.all(found.filter((item) => means(item, region)).map((item) => problemFrom(look, item, prefix + item.id, region, before.get(prefix + item.id), now))) : before.values()));
    }
  }
  return { watched, problems };
}

/** Reads what the monitors of an account look for. `atOnce`: whatever is wrong right now, however short that has been so. */
export async function readHealth(check: Check, live: LiveRate, atOnce = false): Promise<void> {
  const { id, settings, state, now } = check, all = settings.rules.filter((rule) => rule.enabled && isAbout(rule, id)).flatMap(looksOf), looks = atOnce ? all.map((look) => look.check.total ? look : { ...look, minutes: 0 }) : all, before = state.health;
  if (!looks.length) { delete state.health; delete state.sources.health; return; }
  // A monitor that is new, or that somebody changed, does not wait for the next five minutes.
  const about = JSON.stringify(looks.map(({ rule, key, limit, minutes }) => [rule.id, key, limit, minutes])), isDue = before?.read?.asked !== about || due(before.read, now, PERIOD_MS, MS_PER_METRIC);
  const to = Math.floor((now - READY_MS) / PERIOD_MS) * PERIOD_MS, failures: RegionFailure[] = [], range = isDue ? { from: to - LATE_MS - Math.max(...looks.map(({ minutes }) => periodsIn(minutes))) * PERIOD_MS, to, unread: [] } : null;
  const seen = await mapWithConcurrency(live.regions, 20, (region) => readRegion(check, live, region, looks, range, failures)), paid = sum(seen.map((item) => item.paid));
  countPaid(check, 0, paid);
  const read = range ? { at: now, metrics: paid, asked: about, unread: range.unread } : before!.read!, rules = await Promise.all([...new Set(looks.map(({ rule }) => rule))].map(async (rule) => [rule.id, await judge(looks.filter((look) => look.rule === rule), seen, before?.rules[rule.id], live, to, now)] as const));
  state.health = { read, rules: Object.fromEntries(rules) };
  state.sources.health = { at: now, error: notRead(byRegion([...new Map([...read.unread, ...failures].map((failure) => [failure.region, failure])).values()])) };
}
