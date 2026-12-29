// What is usual in an AWS account: from which networks everyone works, which secrets they read, which rare things they do,
// and which services and regions are in use. Everything is judged by when it was seen for the first time, so an event that
// is read twice is judged the same twice.
import { isIP } from "node:net";
import { isAwsAddress } from "./aws-addresses.js";
import { DAY_MS } from "./days.js";
import { NAMELESS, type TrailEvent, type TrailRecord } from "./trail.js";

/** When something was seen, for the first and for the last time. */
export type Seen = Record<string, [first: number, last: number]>;

export interface Person {
  /** When they were seen for the first time; of someone who is not `known`, by these checks. */
  first: number;
  last: number;
  /** What CloudTrail had about them from before they turned up here says what is usual for them. */
  known: boolean;
  networks: Seen;
  secrets: Seen;
  /** Rare things they did (suspicions.ts), as "iam:CreateUser". */
  deeds: Seen;
}
export interface Habits { people: Record<string, Person>; services: Seen; regions: Seen }

export function see(seen: Seen, what: string, at: number): void {
  const known = seen[what];
  seen[what] = known ? [Math.min(known[0], at), Math.max(known[1], at)] : [at, at];
}
export const seenBefore = (seen: Seen, what: string, at: number): boolean => seen[what] !== undefined && seen[what][0] < at;

/** Session names made by a machine: an instance, a build, a task. A new one comes with every run, so only the role tells who it is. */
const MACHINE_MADE = /^i-[0-9a-f]{8,}$|\d{6,}|[0-9a-f]{12,}|[0-9a-f]{8}-[0-9a-f]{4}/i;
const sessionOf = (actor: string): string => actor.split(" / ")[1] ?? "";
export const isMachine = (actor: string): boolean => MACHINE_MADE.test(sessionOf(actor));

/** Whose habits an event belongs to: a user, a person in a role ("engineer / dana"), or a role that machines use. */
export function whoOf(actor: string): string {
  return isMachine(actor) ? actor.split(" / ")[0] : actor;
}
export const onInstance = (actor: string): boolean => sessionOf(actor).startsWith("i-");

/** Whether someone is a person for certain. A role with any other session can be a program, too. */
export const isPerson = ({ identity, event }: TrailRecord): boolean => identity !== "AssumedRole" || sessionOf(event.actor).includes("@");

/** Whether a person does it directly, and not through a service such as CloudFormation, which can do much at once. */
export const byHand = (record: TrailRecord): boolean => isPerson(record) && isIP(record.event.from) > 0;

/** What AWS does by itself is not judged. For some of it, such as the first network it makes in each region, it names no kind of user at all. */
export const byAws = ({ identity, event }: TrailRecord): boolean => identity === "AWSService" || identity === "" || event.actor.startsWith("AWSServiceRoleFor");

/** What AWS lets anybody ask without credentials, such as the sign-in of an app's users with Amazon Cognito. It does not tell who works in the account. */
export const byNobody = ({ identity, event }: TrailRecord): boolean => identity === "Unknown" && event.actor === NAMELESS;

const PRIVATE = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd]|fe80:|::1$)/i;

/** The network of a public address. Providers give people another address now and then, mostly from the same network. Null for AWS's own names and for addresses inside a network. */
export function networkOf(address: string): string | null {
  const version = isIP(address);
  if (!version || PRIVATE.test(address)) return null;
  return version === 4 ? `${address.split(".").slice(0, 2).join(".")}.x.x` : `${address.split(":").slice(0, 2).join(":")}:…`;
}

/** The network that whoever did something works from. A machine in AWS has none: it gets another of AWS's addresses each time it starts. */
export const workedFrom = ({ actor, from }: TrailEvent): string | null => isMachine(actor) && isAwsAddress(from) ? null : networkOf(from);

/** `prod/orders` out of the address of a secret or a parameter. */
const secretName = (id: string): string => id.replace(/^arn:aws[\w-]*:secretsmanager:.*:secret:(.+)-\w{6}$/, "$1").replace(/^arn:aws[\w-]*:ssm:.*:parameter\/?/, "/");

const listed = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string");

export const asksSecret = ({ source, name }: TrailEvent): boolean => source === "secretsmanager" && name === "GetSecretValue" || source === "ssm" && name.startsWith("GetParameter");

/** The secrets an event asked for in clear text. */
export function secretsRead({ event, request }: TrailRecord): string[] {
  const asked = (request ?? {}) as { secretId?: unknown; name?: unknown; names?: unknown; path?: string; withDecryption?: boolean };
  if (!asksSecret(event) || event.source === "ssm" && !asked.withDecryption) return [];
  if (event.source === "secretsmanager") return listed(asked.secretId).map(secretName);
  return [...listed(asked.name), ...listed(asked.names), ...(asked.path ? [`${asked.path}/*`] : [])].map(secretName);
}

/** Whoever writes a secret knows it. */
function secretsWritten({ event: { source, name }, request }: TrailRecord): string[] {
  const { secretId, name: called } = (request ?? {}) as { secretId?: unknown; name?: unknown };
  if (source === "secretsmanager" && /^(CreateSecret|PutSecretValue|UpdateSecret)$/.test(name)) return [...listed(secretId), ...listed(called)].map(secretName);
  return source === "ssm" && name === "PutParameter" ? listed(called).map(secretName) : [];
}

export const newPerson = (at: number): Person => ({ first: at, last: at, known: false, networks: {}, secrets: {}, deeds: {} });

/** Adds an event to what is known about whoever did it. `deed` is what the event counts as, when it is something rare. */
export function learn(person: Person, record: TrailRecord, deed: string | null): void {
  const { event, error } = record, { at } = event, network = workedFrom(event);
  person.first = Math.min(person.first, at);
  person.last = Math.max(person.last, at);
  if (network) see(person.networks, network, at);
  if (error) return;
  if (deed) see(person.deeds, deed, at);
  for (const secret of [...secretsRead(record), ...secretsWritten(record)]) see(person.secrets, secret, at);
}

/** How long someone who is not known is watched before something about them can be unusual. */
const GET_TO_KNOW_MS = 3 * DAY_MS;
export const isFamiliar = (person: Person, at: number): boolean => person.known || at - person.first >= GET_TO_KNOW_MS;

const FORGET_MS = 90 * DAY_MS;

/** Forgets what was not seen for as long as CloudTrail itself remembers. */
export function forgetOld({ people, services, regions }: Habits, now: number): void {
  const tidy = (seen: Seen): void => { for (const [what, [, last]] of Object.entries(seen)) if (last < now - FORGET_MS) delete seen[what]; };
  for (const [who, person] of Object.entries(people)) {
    if (person.last < now - FORGET_MS) delete people[who];
    else [person.networks, person.secrets, person.deeds].forEach(tidy);
  }
  [services, regions].forEach(tidy);
}
