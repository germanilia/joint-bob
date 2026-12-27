// What in an organization of OpenAI does not look right: keys that are new, people and rights that were added, protection that
// was taken away, many failed sign-ins, and models that nobody used before. The keys are listed with every check, so a new
// one is told soon even where the organization keeps no audit log. With one it is also known who made it, and from where.
import type { DatabaseSync } from "node:sqlite";
import { checkOf, keepEvents, part, type Check } from "./check.js";
import type { Severity, SuspicionKind } from "./config.js";
import { adminKeyFrom } from "./credentials.js";
import { DAY_MS, HOUR_MS } from "./days.js";
import { expectedIn } from "./expected.js";
import type { LiveRate } from "./live.js";
import { isSameKey, readKeys, type OpenAiKey } from "./openai-keys.js";
import { saveState, type Monitor } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import type { TrailEvent } from "./trail.js";
import { keepFound } from "./watch.js";

// ---- the audit log ----

/** What is told when it happens, how bad it is, and the words that follow the name of whoever did it. */
const DEEDS: Record<string, [kind: "identity" | "protection", severity: Severity, words: string]> = {
  "user.added": ["identity", "medium", "added somebody to the organization"], "invite.sent": ["identity", "medium", "invited somebody to the organization"], "service_account.created": ["identity", "medium", "created a service account"],
  "role.created": ["identity", "medium", "created a role"], "role.updated": ["identity", "medium", "changed what a role may do"], "role.assignment.created": ["identity", "medium", "gave somebody a role"],
  "workload_identity_provider.created": ["identity", "high", "let another identity provider in"],
  "ip_allowlist.deleted": ["protection", "high", "deleted an IP allowlist"], "ip_allowlist.config.deactivated": ["protection", "high", "switched off an IP allowlist"], "certificates.deactivated": ["protection", "high", "switched off certificates"],
  "scim.disabled": ["protection", "high", "switched off SCIM, which takes people out who have left"],
};
const WHY = { identity: "Somebody can use the organization, or do more in it, from now on.", protection: "This is always worth checking: attackers do it early." };
const KEY_CREATED = "api_key.created", SIGN_IN_FAILED = "login.failed";
/** What is only listed. */
const LISTED = [KEY_CREATED, "api_key.updated", "api_key.deleted", "service_account.updated", "service_account.deleted", "user.updated", "user.deleted", "invite.accepted", "invite.deleted", "role.deleted", "role.assignment.deleted", "project.created", "project.updated", "project.archived",
  "rate_limit.updated", "rate_limit.deleted", "organization.updated", "ip_allowlist.created", "ip_allowlist.updated", "ip_allowlist.config.activated", "certificate.created", "certificate.deleted", "certificates.activated", "scim.enabled"];

/** What an entry is about is under the name of its type. */
interface Entry {
  id: string; type: string; effective_at: number; [about: string]: unknown;
  actor?: { session?: { user?: { email?: string } | null; ip_address?: string } | null; api_key?: { user?: { email?: string } | null; service_account?: { id?: string } | null } | null } | null;
}

function eventOf(entry: Entry): TrailEvent {
  const { id, type, effective_at: at, actor } = entry, key = actor?.api_key, about = entry[type] as { id?: string; name?: string; data?: { email?: string; name?: string; title?: string } } | undefined;
  return {
    id, at: at * 1000, name: type, source: "openai", region: "", actor: actor?.session?.user?.email ?? key?.user?.email ?? key?.service_account?.id ?? "Somebody", from: actor?.session?.ip_address ?? "",
    resources: [about?.data?.email ?? about?.data?.title ?? about?.data?.name ?? about?.name, about?.id].filter((what): what is string => Boolean(what)),
  };
}

/** What was done since the last look, and in the hour before now at least: an entry can come late, and failed sign-ins only mean something together. */
async function readAudit({ openAi, settings: { members }, state, now }: Check): Promise<TrailEvent[]> {
  const since = Math.min(state.auditReadAt ?? now - DAY_MS, now - HOUR_MS);
  const entries = await openAi.list<Entry>("/audit_logs", { "effective_at[gt]": Math.floor(since / 1000), "event_types[]": [...Object.keys(DEEDS), ...LISTED, SIGN_IN_FAILED], ...(members.length ? { "project_ids[]": members } : {}) });
  state.auditReadAt = now;
  return entries.map(eventOf);
}

// ---- what is told ----

type Done = Pick<TrailEvent, "id" | "at" | "name" | "actor" | "from" | "resources">;
const tell = (kind: SuspicionKind, subject: string, severity: Severity, title: string, text: string, { id, at, name, actor, from, resources }: Done): Suspicion =>
  ({ id: `${kind}|${subject}`, kind, subject, severity, title, text, at, last: at, actor, from, region: "", service: "OpenAI", events: [{ id, at, text: [name, ...resources].join(" ") }] });

const deedSigns = (events: TrailEvent[]): Suspicion[] => events.filter(({ name }) => DEEDS[name]).map((event) => {
  const [kind, severity, words] = DEEDS[event.name];
  return tell(kind, event.id, severity, `${event.actor} ${words}${event.resources.length ? `: ${event.resources[0]}` : ""}`, WHY[kind], event);
});

const FAILED_SIGN_INS = 5;
function signInSigns(events: TrailEvent[], now: number): Suspicion[] {
  const failed = events.filter(({ name, at }) => name === SIGN_IN_FAILED && at > now - HOUR_MS);
  return [...new Set(failed.map(({ from }) => from))].map((from) => failed.filter((event) => event.from === from)).filter((tries) => tries.length >= FAILED_SIGN_INS)
    .map((tries) => tell("signin", tries[0].from, "medium", `${tries.length} failed sign-ins to OpenAI${tries[0].from && ` from ${tries[0].from}`} within an hour`, "Somebody may be trying passwords.", tries[0]));
}

/** How long a key may not be on the list yet that was made before a look at it. */
const LATE_MS = 10 * 60_000;

/** The keys that were made since the last look, but for the one that is used here. */
function keySigns({ settings, state, now }: Check, keys: OpenAiKey[], events: TrailEvent[], isExpected: (event: TrailEvent) => boolean): Suspicion[] {
  const since = state.keysReadAt ?? now, own = adminKeyFrom(settings.credentials), fresh = keys.filter((key) => key.createdAt > since - LATE_MS && (key.project || !isSameKey(key.redacted, own)));
  state.keysReadAt = now;
  return fresh.flatMap((key) => {
    const { id, name, redacted, owner, createdAt: at, project } = key, made = events.find((event) => event.name === KEY_CREATED && event.resources.includes(id));
    const event: TrailEvent = made ?? { id, at, name: KEY_CREATED, source: "openai", region: "", actor: owner, from: "", resources: [name] };
    const text = [`It is ${redacted}${owner && `, of ${owner}`}.`, project ? "Whoever has it can use the models at the organization's cost." : "Whoever has it can read everything about the organization and make more keys.", made && `${made.actor} made it.`].filter(Boolean).join(" ");
    return isExpected(event) ? [] : [tell("identity", id, project ? "medium" : "high", project ? `New API key in ${project.name}: ${name}` : `New admin key of the organization: ${name}`, text, event)];
  });
}

/** Models that are in use now and were not in the time before, as far back as it was looked (openai.ts). */
function modelSigns({ state: { models }, now }: Check, { usage }: LiveRate): Suspicion[] {
  const fresh = [...new Set(usage.flatMap(({ shares }) => Object.keys(shares)))].filter((service) => !models!.includes(service));
  if (fresh.length) models!.push(...fresh);
  return fresh.map((service) => ({ id: `new|${service}|${now}`, kind: "new", subject: service, severity: "medium", title: `First use of ${service}`, text: "Nobody in the organization used this model in the 30 days before.", at: now, last: now, actor: "", from: "", region: "", service, events: [] }));
}

/** Looks at an organization once more. Answers what was done since the last time, and what is suspicious and new or has changed. */
export async function watchOpenAi(db: DatabaseSync, monitor: Monitor, live: LiveRate, now: number): Promise<{ events: TrailEvent[]; suspicions: Suspicion[] }> {
  const check = checkOf(db, monitor, now), { id, settings: { security, members }, state, openAi } = check, found = modelSigns(check, live), events: TrailEvent[] = [];
  if (security.enabled) {
    const [done = [], keys] = await Promise.all([part(check, "activity", () => readAudit(check)), part(check, "security", () => readKeys(openAi, members))]);
    const isExpected = expectedIn(security.expected), unexpected = done.filter((event) => !isExpected(event));
    events.push(...keepEvents(db, monitor, done.filter(({ name }) => name !== SIGN_IN_FAILED), []));
    found.push(...deedSigns(unexpected), ...signInSigns(unexpected, now), ...(keys ? keySigns(check, keys, done, isExpected) : []));
  } else { delete state.sources.activity; delete state.sources.security; }
  saveState(db, id, state);
  return { events, suspicions: keepFound(db, monitor, found, now) };
}
