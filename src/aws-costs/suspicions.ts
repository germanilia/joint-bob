// What does not look right in an AWS account. An event can be a sign by itself, because it does not fit whoever did it or
// because it is always worth a word, or only together with others like it within an hour. Signs about the same thing are
// one incident, which is told when it begins and when it gets worse. Each different thing that somebody does is an incident
// of its own, so it is told at once whatever was told before; when there are many within an hour they are told together.
// What a person does by hand is told each time, even when they do the same again.
import { SEVERITIES, type Severity, type SuspicionKind } from "./config.js";
import { DAY_MS, HOUR_MS } from "./days.js";
import { deedName, deedOf, NEW_IDENTITY, NEW_ROLE, textOf } from "./deeds.js";
import { gpuRanBefore, gpuSeverity, gpuStart } from "./gpu.js";
import { asksSecret, byAws, byHand, byNobody, isFamiliar, isPerson, learn, onInstance, secretsRead, see, seenBefore, whoOf, workedFrom, type Habits, type Person } from "./habits.js";
import type { PricedResource } from "./live.js";
import { usd } from "./numbers.js";
import { HOURS_PER_MONTH } from "./prices.js";
import type { ScalingGroup } from "./scaling.js";
import { CHANGES, NAMELESS, type TrailEvent, type TrailRecord } from "./trail.js";

export interface Suspicion {
  id: string;
  kind: SuspicionKind;
  /** Whom or what it is about. */
  subject: string;
  severity: Severity;
  title: string;
  /** Why it is told. */
  text: string;
  at: number;
  last: number;
  /** The day the bill has it on, which says nothing about the time. */
  day?: string;
  actor: string;
  from: string;
  region: string;
  service: string;
  /** What happened, the first first. Empty for what a number showed. */
  events: Array<{ id: string; at: number; text: string }>;
  explanation?: string;
}

/** From how many like it within an hour on a sign means something, how bad it is then, what it is called (`{n}` is how many there are), and why it is told when that is more than what one of them says. */
interface Level {
  from: number;
  severity: Severity;
  title: string;
  text?: string;
  /** What the incident is about, when that is more than whoever did it. */
  subject?: string;
  /** How long nothing like it happened when the next one begins another incident; a day when it is not given. */
  quiet?: number;
}
export interface Sign { kind: SuspicionKind; subject: string; levels: Level[]; text: string; /** What happened. */ detail: string; event: TrailEvent; /** It is told by itself, too, when there are many. */ each?: boolean }

const alone = (severity: Severity, title: string, subject?: string): Level[] => [{ from: 1, severity, title, subject }];
const others = (names: string[]): string => names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");

// ---- what one event is a sign of ----

interface Scene { record: TrailRecord; who: string; person: Person; habits: Habits; own: string[]; recent: Sign[] }

/** Someone who works from many networks, a build service for example, is not told by them. */
const MANY_NETWORKS = 5;

/** Somebody acts from where they never were. What they do there in the first hour belongs to it. Of what has no name, such as the second half of a session that somebody starts on a machine, nobody can say where it usually comes from. */
function addressSigns({ record, who, person, habits }: Scene): Sign[] {
  const { event } = record, network = workedFrom(event), earlier = event.at - HOUR_MS, stolen = onInstance(event.actor);
  if (!network || who === NAMELESS || seenBefore(person.networks, network, earlier)) return [];
  const usual = Object.keys(person.networks).filter((name) => seenBefore(person.networks, name, earlier)), everyone = Object.entries(habits.people).filter(([name]) => name !== who).flatMap(([, other]) => Object.keys(other.networks));
  // Of someone new it only means something when nobody else is known there either. The credentials of an instance belong in AWS.
  const strange = isFamiliar(person, event.at) ? (stolen || usual.length > 0) && usual.length <= MANY_NETWORKS : isPerson(record) && everyone.length > 0 && !everyone.includes(network);
  if (!strange) return [];
  const text = usual.length ? `${event.from} is in a network ${who} was never seen in. Until now: ${others(usual)}.` : stolen ? `These are the credentials of an instance, and ${event.from} is not an address of AWS.` : `${who} is new here, and nobody else works from the network of ${event.from}.`;
  return [{ kind: "address", subject: `${who}|${network}`, levels: alone(stolen ? "high" : "medium", `${who} acts from an unknown address, ${event.from}`), text, detail: `${event.source}: ${event.name}${record.error ? ` (refused: ${record.error})` : ""}`, event }];
}

const MANY_SECRETS = 5;

/** Somebody reads a secret for the first time. A program that reads its own new secret is nothing special, unless it reads many. */
function secretSigns({ record, who, person, habits }: Scene): Sign[] {
  const { event } = record, certain = isPerson(record);
  if (!certain && !isFamiliar(person, event.at)) return [];
  return secretsRead(record).filter((secret) => !seenBefore(person.secrets, secret, event.at)).flatMap((secret): Sign[] => {
    const readers = Object.entries(habits.people).filter(([name, other]) => name !== who && seenBefore(other.secrets, secret, event.at)).map(([name]) => name), several = { title: `${who} read {n} secrets for the first time`, text: "Somebody may be collecting what this user or role can read.", quiet: HOUR_MS };
    const few: Level[] = certain || readers.length ? [...alone("medium", `${who} read a secret for the first time: ${secret}`, `${who}|${secret}`), { from: 2, severity: "medium", ...several }] : [];
    return [{ kind: "secrets", subject: who, detail: `${event.name} ${secret}`, event, levels: [...few, { from: MANY_SECRETS, severity: "high", ...several }],
      text: readers.length ? `Until now ${secret} was read by ${others(readers)}.` : `Nobody else was seen reading ${secret}.` }];
  });
}

/** What is known about the machines of the account: those that are listed, the groups that add and remove them, and what one of those that an event starts costs an hour, by the event. */
export interface Machines { listed: PricedResource[]; groups: ScalingGroup[]; hourly: Map<string, number | null> }
/** How long a machine that was started may not be on the list yet. */
const LISTED_MS = 2 * 60_000;

/** Somebody starts a GPU machine, or tried to, while none runs. AWS does it too, for a group of machines that grows; that is only worth a word while the group is new, or when it goes beyond its limits. */
function gpuSigns(record: TrailRecord, who: string, recent: Sign[], { listed, groups, hourly }: Machines): Sign[] {
  const { event, error } = record, start = gpuStart(record, listed);
  if (!start || gpuRanBefore(listed, start.ids, event.at) || recent.some((other) => other.kind === "gpu" && !other.detail.includes("refused") && other.event.at < event.at && other.event.at > event.at - LISTED_MS)) return [];
  const { type, count, ids } = start, one = hourly.get(event.id) ?? null, all = one === null ? null : one * count, what = count === 1 ? `a GPU machine, ${type}` : `${count} GPU machines, ${type}`;
  if (!isPerson(record) && groups.some((group) => group.id === event.group && group.region === event.region && group.hourly + (all ?? 0) <= group.usual)) return [];
  const title = error ? `${who} tried to start ${what}` : `${who} started ${what}${all === null ? "" : `: ${usd(all)} an hour`}`;
  return [{ kind: "gpu", subject: who, each: byHand(record), levels: alone(error ? "medium" : gpuSeverity(all), title, byHand(record) ? ids[0] ?? event.id : who), detail: `${event.source}: ${event.name} ${type}${error ? ` (refused: ${error})` : ""}`, event,
    text: error ? `AWS refused it: ${error}. No GPU machine runs in this account.` : `No other GPU machine runs in this account.${all === null ? "" : ` That is ${usd(all * HOURS_PER_MONTH)} a month if it keeps running.`}` }];
}

/** Protection and openness are told whoever changes them. */
const ALWAYS = new Set<SuspicionKind>(["protection", "public"]);
/** Whether it is nothing to tell once it is a habit: what programs do with users and rights, and what anybody does with a database without giving it away. */
const canBeUsual = (record: TrailRecord, kind: SuspicionKind, severity: Severity): boolean => !ALWAYS.has(kind) && (!isPerson(record) || kind === "database" && severity !== "high");
const MANY_DEEDS = 3, WAY_IN = "Many at once can mean that somebody keeps a way in for later.";
const NEW_ONES = ["created {n} users, keys or passwords", WAY_IN], NEW_ROLES = ["created {n} roles", "Whoever may take one of them has its rights."];
/** What many of a kind are called, and why they are told. */
const MANY: Partial<Record<SuspicionKind, string[]>> = {
  identity: ["changed rights or sign-ins {n} times", WAY_IN],
  public: ["opened {n} things to outsiders", "Each stays open until somebody closes it."],
  protection: ["took protection away {n} times", "Attackers do it early, to act unseen."],
  database: ["copied, changed or deleted {n} databases or tables", "Many at once can mean that somebody takes or destroys data."],
};

function deedSigns({ record, who, person, own }: Scene): Sign[] {
  const deed = deedOf(record, own), { event } = record, name = deedName(record)!;
  if (!deed) return [];
  const [kind, severity, words, means] = deed, isNew = NEW_IDENTITY.has(name), each = byHand(record), before = seenBefore(person.deeds, name, event.at - DAY_MS), usual = before && canBeUsual(record, kind, severity);
  if (usual && !isNew) return [];
  const [many, why] = isNew ? NEW_ONES : name === NEW_ROLE ? NEW_ROLES : MANY[kind]!;
  const levels: Level[] = [...(usual ? [] : alone(severity, `${who} ${words}`, [who, words, ...(each ? [event.id] : [])].join("|"))), { from: MANY_DEEDS, severity: name === NEW_ROLE ? "medium" : "high", title: `${who} ${many} within an hour`, text: why, quiet: HOUR_MS }];
  const text = ALWAYS.has(kind) ? "This is always worth checking: attackers do it early." : before ? "This is always worth a look when a person does it." : `${who} was not seen doing this before.`;
  return [{ kind, subject: who, each: each && !usual, levels, detail: `${event.actor} ${words}`, event, text: [means, text].filter(Boolean).join(" ") }];
}

/** What is part of every account is no new service. */
const ALWAYS_THERE = new Set(["iam", "sts", "signin", "sso", "sso-directory", "sso-oauth", "identitystore", "organizations", "account", "cloudtrail", "kms", "servicequotas", "support", "health", "tagging", "resource-groups", "notifications", "billing", "ce", "budgets", "freetier"]);
/** Whether an event can begin the use of a service or a region. What is stopped or deleted was there before. */
export const beginsUse = (record: TrailRecord): boolean => !record.error && !byAws(record) && CHANGES.test(record.event.name) && !/^(Stop|Terminate|Delete|Disable|Release|Decrease)/.test(record.event.name) && !ALWAYS_THERE.has(record.event.source);

/** A service or a region that nobody changed anything in before. */
function newSigns({ record, who, habits }: Scene): Sign[] {
  const { event } = record, { source, region, name } = event;
  if (!beginsUse(record)) return [];
  const sign = (subject: string, title: string, text: string): Sign => ({ kind: "new", subject, levels: alone("medium", title), text, detail: `${source}: ${name} by ${who}`, event });
  return [
    ...(seenBefore(habits.services, source, event.at) ? [] : [sign(source, `First use of ${source}: ${name} by ${who}`, "In the 90 days before, CloudTrail has no change in this service.")]),
    ...(seenBefore(habits.regions, region, event.at) ? [] : [sign(region, `First use of the region ${region}: ${source} ${name} by ${who}`, "In the 90 days before, CloudTrail has no change in this region.")]),
  ];
}

const FAILED_SIGN_INS = 5, ROOT_REST_MS = 30 * DAY_MS, NO_FACTOR = "signin:without-mfa";
export const isSignIn = ({ event, response }: TrailRecord, outcome: "Success" | "Failure"): boolean => event.name === "ConsoleLogin" && textOf(response, "ConsoleLogin") === outcome;

/** Somebody could not sign in. It says nothing about the user whose name was tried. */
function failedSignIn({ event }: TrailRecord): Sign[] {
  const { from, actor } = event, sign = (subject: string, title: string): Sign => ({ kind: "signin", subject, levels: [{ from: FAILED_SIGN_INS, severity: "medium", title }], text: "Somebody may be trying passwords.", detail: `failed sign-in as ${actor}`, event });
  // AWS does not say which name was tried when there is no such user.
  return [sign(from, `{n} failed sign-ins from ${from}`), ...(actor.startsWith("HIDDEN") ? [] : [sign(actor, `{n} failed sign-ins as ${actor}`)])];
}

function signInSigns({ record, who, person, recent }: Scene): Sign[] {
  const { event, extra, identity } = record, { at, from, actor } = event, signedIn = isSignIn(record, "Success");
  const sign = (severity: Severity, title: string, text: string): Sign => ({ kind: "signin", subject: who, levels: alone(severity, title), text, detail: `${event.name} by ${actor}`, event });
  const failed = recent.filter((other) => other.kind === "signin" && other.detail.startsWith("failed") && (other.event.from === from || other.event.actor === actor) && other.event.at <= at && other.event.at > at - HOUR_MS), tries = new Set(failed.map((other) => other.event.id)).size;
  return [
    ...(signedIn && tries >= FAILED_SIGN_INS ? [sign("high", `${who} signed in after ${tries} failed tries`, "A password may have been guessed.")] : []),
    ...(signedIn && identity === "IAMUser" && textOf(extra, "MFAUsed") === "No" && !seenBefore(person.deeds, NO_FACTOR, at) ? [sign("low", `${who} signs in without a second factor`, "The password alone is enough to get into the account with this user.")] : []),
    ...(who === "root" && (person.first >= at || at - person.last >= ROOT_REST_MS) ? [sign("high", "The root user was used", "It may do anything in the account and is meant for emergencies.")] : []),
  ];
}

const REFUSED = /AccessDenied|Unauthorized|NotAuthorized|Forbidden/i, REFUSED_OFTEN = "refused", MANY_REFUSED = 10, MANY_REFUSED_SECRETS = 3;
export const isRefused = ({ error }: TrailRecord): boolean => error !== null && REFUSED.test(error);

function refusedSigns({ record, who, person }: Scene): Sign[] {
  const { event } = record, detail = `${event.source}: ${event.name} (${record.error})`;
  if (!isRefused(record)) return [];
  if (asksSecret(event)) return [{ kind: "secrets", subject: who, levels: [{ from: MANY_REFUSED_SECRETS, severity: "medium", title: `AWS refused {n} secrets to ${who}` }], text: "Somebody may be looking for what they can read.", detail: [event.name, ...secretsRead(record), "(refused)"].join(" "), event }];
  if (seenBefore(person.deeds, REFUSED_OFTEN, event.at - DAY_MS)) return [];
  return [{ kind: "refused", subject: who, levels: [{ from: MANY_REFUSED, severity: "medium", title: `AWS refused {n} requests of ${who} within an hour` }], text: "Somebody may be trying out what they may do.", detail, event }];
}

/** What events are signs of, together with the recent ones. Each event is judged by what was known before it, and then known itself. */
export function signsOf(records: TrailRecord[], habits: Habits, own: string[], recent: Sign[], machines: Machines): Sign[] {
  const all = [...recent];
  for (const record of [...records].sort((left, right) => left.event.at - right.event.at)) {
    const { event } = record, who = whoOf(event.actor), person = habits.people[who];
    all.push(...gpuSigns(record, who, all, machines));
    if (isSignIn(record, "Failure")) all.push(...failedSignIn(record));
    if (byAws(record) || byNobody(record) || isSignIn(record, "Failure") || !person) continue;
    const scene: Scene = { record, who, person, habits, own, recent: all };
    all.push(...addressSigns(scene), ...signInSigns(scene), ...(record.error ? refusedSigns(scene) : [...secretSigns(scene), ...deedSigns(scene), ...newSigns(scene)]));
    learn(person, record, deedName(record));
    if (event.name === "ConsoleLogin" && textOf(record.extra, "MFAUsed") === "No") see(person.deeds, NO_FACTOR, event.at);
    if (!record.error && CHANGES.test(event.name)) { see(habits.services, event.source, event.at); see(habits.regions, event.region, event.at); }
  }
  // The last minutes are read again with every check.
  return [...new Map(all.map((sign) => [JSON.stringify([sign.kind, sign.subject, sign.detail, sign.event.id]), sign])).values()];
}
/** Whether two signs count together. */
const sameSign = (left: Sign, right: Sign): boolean => left.kind === right.kind && left.subject === right.subject && left.levels.at(-1)!.title === right.levels.at(-1)!.title;

/** Someone whose requests AWS refuses all the time: a program with a missing right. */
export function noteRefused(person: Person, records: TrailRecord[]): void {
  const refused = records.filter(isRefused);
  if (refused.length >= MANY_REFUSED) see(person.deeds, REFUSED_OFTEN, Math.min(...refused.map((record) => record.event.at)));
}

// ---- signs together ----

const EVENTS_KEPT = 100;
/** How many things of a kind that somebody does within an hour are told one by one, besides together. */
const EACH_TOLD = 10;
const worse = (left: Severity, right: Severity): boolean => SEVERITIES.indexOf(left) > SEVERITIES.indexOf(right);

function join(incident: Suspicion, signs: Sign[], { severity, title, text }: Level): Suspicion {
  const events = [...incident.events, ...signs.map(({ event, detail }) => ({ id: event.id, at: event.at, text: detail }))].sort((left, right) => left.at - right.at), last = signs.at(-1)!;
  const distinct = events.filter((event, index) => events.findIndex((other) => other.id === event.id && other.text === event.text) === index).slice(-EVENTS_KEPT);
  // The worst sign gives it its name, and of two as bad the later one.
  const named = worse(incident.severity, severity) ? {} : { severity, title, text: text ?? last.text, actor: last.event.actor, from: last.event.from, region: last.event.region, service: last.event.source };
  return { ...incident, ...named, events: distinct, at: Math.min(incident.at, distinct[0].at), last: Math.max(incident.last, distinct.at(-1)!.at) };
}

function begin({ kind, subject: who, text, event }: Sign, { severity, title, subject = who }: Level): Suspicion {
  return { id: `${kind}|${subject}|${event.at}`, kind, subject, severity, title, text, at: event.at, last: event.at, actor: event.actor, from: event.from, region: event.region, service: event.source, events: [] };
}

/** The incidents that signs make, or go on with. Answers those that are new or have changed. */
export function incidentsOf(signs: Sign[], known: Suspicion[]): Suspicion[] {
  const incidents = new Map(known.map((item) => [item.id, item])), before = new Map(known.map((item) => [item.id, JSON.stringify(item)]));
  const judged = [...signs].sort((left, right) => left.event.at - right.event.at).flatMap((sign) => {
    const { at } = sign.event, alike = signs.filter((other) => sameSign(other, sign) && other.event.at <= at && other.event.at > at - HOUR_MS), levels = sign.levels.filter((item) => item.from <= alike.length);
    return levels.filter((level, index) => index === levels.length - 1 || sign.each && level.from === 1 && alike.length <= EACH_TOLD).map((level) => ({ sign, alike, level }));
  });
  // What is one of many that are told now, or was told already, does not begin an incident by itself.
  const together = new Set(judged.filter(({ level }) => level.from > 1).flatMap(({ alike }) => alike));
  const isTold = ({ kind, detail, event }: Sign): boolean => known.some((item) => item.kind === kind && item.events.some(({ id, text }) => id === event.id && text === detail));
  for (const { sign, alike, level } of judged) {
    if (level.from === 1 && !sign.each && (together.has(sign) || isTold(sign))) continue;
    const { at } = sign.event, { subject = sign.subject, quiet = DAY_MS } = level;
    const going = [...incidents.values()].find((item) => item.kind === sign.kind && item.subject === subject && item.last > at - quiet && item.at < at + quiet), incident = going ?? begin(level.from === 1 ? sign : alike[0], level);
    incidents.set(incident.id, join(incident, level.from === 1 ? [sign] : alike, { ...level, title: level.title.replace("{n}", String(alike.length)) }));
  }
  return [...incidents.values()].filter((item) => JSON.stringify(item) !== before.get(item.id));
}

/** How long signs are kept that only mean something together with others: those of an hour, and what arrives late. */
export const RECENT_MS = 2 * HOUR_MS;

/** What a number or another service showed, as the incident it goes on with when it was told within a day before. */
export function goesOn(found: Suspicion, known: Suspicion[]): Suspicion {
  const { kind, subject, severity, title, text, last, at } = found, going = known.find((item) => item.kind === kind && item.subject === subject && item.last >= at - DAY_MS);
  return going ? { ...going, severity, title, text, last: Math.max(going.last, last) } : found;
}
