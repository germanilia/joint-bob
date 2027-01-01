// The alerts a person set up, checked after every reading. A condition that holds is one alert until it stops holding,
// not one for every check.
import { isIP } from "node:net";
import { dayLabel } from "../../public/app/aws-cost-charts.js";
import { SUSPICIONS } from "../../public/app/aws-costs-advice.js";
import type { Anomaly } from "./anomalies.js";
import { isAbout, SEVERITIES, type AlertRule, type Condition } from "./config.js";
import type { CostDay, MonthForecast } from "./costs.js";
import type { Problem } from "./health.js";
import { addDays, dayOf, daysBetween, firstOfMonth } from "./days.js";
import { addedHourly, sampleOf, without, withoutScaling, type ResourceChange } from "./live.js";
import { sum, usd } from "./numbers.js";
import type { Sample } from "./store.js";
import type { Suspicion } from "./suspicions.js";
import type { Of, SharedRate } from "./together.js";
import type { TrailEvent } from "./trail.js";

export interface Alert {
  id: string;
  ruleId: string;
  rule: string;
  /** What it is about; the same rule and subject are the same alert. */
  subject: string;
  /** The account of the board it is about, when it is one of them. */
  account?: string;
  /** What the resource is called that a monitor told of. */
  resource?: string;
  title: string;
  text: string;
  at: number;
  /** When it was done, where that is known. */
  happenedAt?: number;
  sentAt: number;
  resolvedAt: number | null;
  /** What everything cost an hour when it was told, for a jump that may not be over. */
  hourly?: number;
  /** How each channel took it. */
  deliveries: Array<{ channel: string; status: "sent" | "failed" | "uncertain"; error?: string }>;
}
export interface Finding extends Pick<Alert, "subject" | "account" | "resource" | "title" | "text" | "happenedAt" | "hourly"> { /** It happened, so there is nothing to wait for the end of. */ once?: boolean; /** It is as much worse than when it was told. */ again?: boolean }

export interface RuleInput {
  days: CostDay[];
  /** The days as they were known after the reading before this one; none for an account that was never read before. */
  before: CostDay[];
  /** The first day of which every account is known, so that later ones can be compared. */
  knownFrom: string;
  forecast: MonthForecast;
  live: SharedRate;
  /** The least that everything cost an hour since a time, and what was started or changed after that: without what scales by itself. */
  lowestSince(at: number): { rate: Sample; changes: Array<Of<ResourceChange>> };
  /** Still going on, or found just now. */
  anomalies: Array<Of<Anomaly>>;
  changes: Array<Of<ResourceChange>>;
  events: Array<Of<TrailEvent>>;
  /** New, or worse than they were. */
  suspicions: Array<Of<Suspicion>>;
  /** What the accounts of the board are called, when there are several. */
  names: Record<string, string>;
  /** What the monitors found wrong with the resources of the accounts. */
  problems: Array<Of<Problem>>;
  /** What the AI answered to the rules that are questions, by rule. */
  answers: Record<string, { met: boolean; reason: string }>;
  now: number;
}

type Kind<K extends Condition["kind"]> = Extract<Condition, { kind: K }>;

const has = (text: string, part: string): boolean => text.toLowerCase().includes(part.toLowerCase());
const costOf = (day: CostDay, service: string): number => service ? sum(Object.entries(day.services).filter(([name]) => has(name, service)).map(([, cost]) => cost)) : day.usd;
const about = (service: string): string => service ? `${service} cost` : "Cost";
const signed = (value: number): string => `${value < 0 ? "-" : "+"}${usd(Math.abs(value))}`;

export function describeAnomaly(anomaly: Anomaly): string {
  const what = anomaly.service || anomaly.region, per = anomaly.per === "hour" ? "an hour" : "a day", besides = anomaly.scaled ? ", besides what scales by itself" : "";
  if (anomaly.first) return `${what} is new: ${usd(anomaly.actual)} ${per}${besides}`;
  return `${what} costs ${usd(anomaly.actual)} ${per} instead of about ${usd(anomaly.expected)}${besides}`;
}

/** A part of a name is enough, but an address has to be there as a whole: 10.0.0.1 is not 10.0.0.12. */
const isNamed = (known: string, word: string): boolean => isIP(word) ? known.toLowerCase().split(/[^\w.:]+|\.(?!\w)/).includes(word.toLowerCase()) : has(known, word);
/** Whether an alert leaves something out: every word of one of its exceptions is in what is known about it. */
const leavesOut = ({ except = [] }: { except?: string[] }, ...known: string[]): boolean => except.some((entry) => entry.split(/\s+/).every((word) => isNamed(known.join(" "), word)));
/** Whether a monitor means a resource, by what is known of it: its name, what AWS calls it, its region. It can be left out by what is told of it as well. */
export const isMeant = ({ names, except }: Pick<Kind<"health">, "names" | "except">, known: string[], title: string): boolean => (!names.length || names.some((name) => isNamed(known.join(" "), name))) && !leavesOut({ except }, ...known, title);
/** Unusual spending is left out by its service or its region, or when all that caused it is. */
const isLeftOut = (condition: Kind<"anomaly">, { service, region, causes }: Anomaly): boolean => leavesOut(condition, service, region) || causes.length > 0 && causes.every((cause) => leavesOut(condition, cause));
const knownOf = ({ resource: { id, name, kind, service, region, detail }, actor = "" }: ResourceChange): string[] => [name, id, kind, service, detail, region, actor];

type Spend = Kind<"spend">;

const monday = (day: string): string => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
/** The first day of the week or month that a day belongs to, or the day itself. */
const firstDayOf = (period: Spend["period"], day: string): string => period === "week" ? monday(day) : period === "month" ? firstOfMonth(day) : day;

/** What each day, week or month cost, by its first day. */
function spentBy({ period, service }: Spend, days: CostDay[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const day of days) {
    const first = firstDayOf(period, day.day);
    totals.set(first, (totals.get(first) ?? 0) + costOf(day, service));
  }
  return totals;
}

const CURRENT: Record<Spend["period"], string> = { day: "today", week: "this week", month: "this month" };
const EARLIER: Record<Spend["period"], string> = { day: "on", week: "in the week from", month: "in the month from" };

/** The current day, week or month over its limit, and earlier ones that went over it only since the reading before: by their last hour, or by their bill. */
function spendFindings(condition: Spend, { days, before, now }: RuleInput): Finding[] {
  const { period, service, usd: limit } = condition, current = firstDayOf(period, dayOf(now)), known = spentBy(condition, before), over = `Over your limit of ${usd(limit)} a ${period}.`;
  return [...spentBy(condition, days)].filter(([, spent]) => spent >= limit).flatMap(([first, spent]): Finding[] => {
    const subject = `${period} ${first}`, title = (when: string): string => `${about(service)} ${when}: ${usd(spent)}`, earlier = known.get(first);
    if (first === current) return [{ subject, title: title(CURRENT[period]), text: `${over} What is not billed yet is measured.` }];
    return earlier !== undefined && earlier < limit ? [{ subject, once: true, title: title(`${EARLIER[period]} ${dayLabel(first)}`), text: `${over} That came in after the ${period} had ended.` }] : [];
  });
}

function forecastFindings(condition: Kind<"forecast">, { forecast }: RuleInput): Finding[] {
  const limit = condition.usd ?? (forecast.budget !== null && condition.percentOfBudget !== null ? forecast.budget * condition.percentOfBudget / 100 : null);
  if (limit === null || forecast.total < limit) return [];
  const against = condition.usd === null ? `${condition.percentOfBudget}% of the ${usd(forecast.budget!)} budget` : usd(limit);
  return [{ subject: `month ${forecast.month}`, title: `Costs this month are heading for ${usd(forecast.total)}`,
    text: `That is over ${against}. Spent so far: ${usd(forecast.spent)}.${forecast.budgetReachedOn ? ` The budget ${forecast.budget! <= forecast.spent ? "ran" : "runs"} out on ${dayLabel(forecast.budgetReachedOn)}.` : ""}` }];
}

/** The current rate over a limit. One that was over it counts as over it until it is well below, so an alert does not come and go around the limit. */
function rateFindings({ usdPerHour, service }: Kind<"rate">, { live }: RuleInput, going: boolean): Finding[] {
  const hourly = sum(live.services.filter((rate) => !service || has(rate.service, service)).map((rate) => rate.hourly));
  return hourly < usdPerHour * (going ? 0.9 : 1) ? [] : [{ subject: "rate", title: `${about(service)} is ${usd(hourly)} an hour now`, text: `Over your limit of ${usd(usdPerHour)} an hour. That is ${usd(hourly * 24)} a day.` }];
}

const CAUSES_TOLD = 3;

/** What an alert counts of a cost an hour: not the services it leaves out, and not some changes. */
function counted(condition: Kind<"spike">, sample: Sample, changes: ResourceChange[]): Sample {
  const { at, hourly, services } = without(sample, changes), [out, rest] = [true, false].map((wanted) => Object.entries(services).filter(([service]) => leavesOut(condition, service) === wanted));
  return { at, hourly: hourly - sum(out.map(([, cost]) => cost)), services: Object.fromEntries(rest) };
}

/** What everything costs an hour went up within the last minutes. What ended in them hides nothing: it counts from the least it was. What scales by itself within its limits is no jump, but the percent is of all that it costs. When it was `told` at one level, it is told again once it is as much above that. */
function spikeFindings(condition: Kind<"spike">, { live, lowestSince, names, now }: RuleInput, told: number | undefined): Finding[] {
  const { usdPerHour, percent, minutes } = condition, lowest = lowestSince(now - minutes * 60_000), isOut = (change: ResourceChange): boolean => leavesOut(condition, ...knownOf(change)), changes = lowest.changes.filter((change) => !isOut(change));
  const reading = sampleOf(live), rate = counted(condition, lowest.rate, []), current = counted(condition, withoutScaling(reading), lowest.changes.filter(isOut)), isScaled = Object.keys(reading.scaled ?? {}).length > 0;
  const more = current.hourly - rate.hourly, scaling = counted(condition, reading, []).hourly - counted(condition, withoutScaling(reading), []).hourly, isMore = (than: number): boolean => current.hourly - than >= Math.max(usdPerHour, (than + scaling) * percent / 100);
  if (!isMore(rate.hourly)) return [];
  const grown = Object.entries(current.services).map(([service, hourly]) => ({ service, more: hourly - (rate.services[service] ?? 0) })).filter((item) => item.more > 0).sort((left, right) => right.more - left.more);
  const passed = Math.round((now - rate.at) / 60_000), started = changes.map((change) => ({ change, more: addedHourly(change) ?? 0 })).filter((item) => item.more > 0).sort((left, right) => right.more - left.more).slice(0, CAUSES_TOLD);
  return [{ subject: "spike", hourly: current.hourly, again: told !== undefined && isMore(told), title: `Costs jumped to ${usd(live.hourly)} an hour`, text: [
    `${signed(more)} an hour within ${passed > 1 ? `${passed} minutes` : "a minute"}, which is ${usd(more * 24)} more a day. ${condition.except ? "What this alert leaves out is not counted in that." : isScaled ? "What scales by itself within its limits is not counted in that." : `Before, it was ${usd(rate.hourly)} an hour.`}`,
    `What grew: ${grown.slice(0, CAUSES_TOLD).map((item) => `${item.service} ${signed(item.more)}`).join(", ")}.`,
    ...started.map(({ change: { resource, what, actor, account }, more: added }) => `• ${resource.name} (${resource.detail}) in ${resource.region} ${what}: ${signed(added)} an hour${actor ? `, by ${actor}` : ""}${names[account] ? `, in ${names[account]}` : ""}`),
  ].join("\n") }];
}

/** A day against the average of the seven before it; undefined while they are not all known. */
function increaseOn({ service, percent, minUsd }: Kind<"increase">, days: CostDay[], day: string): { cost: number; usual: number; high: boolean } | undefined {
  const earlier = days.filter((item) => item.day < day && item.day >= addDays(day, -7)), last = days.find((item) => item.day === day);
  if (!last || earlier.length < 7) return undefined;
  const cost = costOf(last, service), usual = sum(earlier.map((item) => costOf(item, service))) / earlier.length, more = cost - usual;
  return { cost, usual, high: more > 0 && more >= minUsd && more >= usual * percent / 100 };
}

/** Yesterday, and days before it whose bill has only now shown it. */
function increaseFindings(condition: Kind<"increase">, { days, before, knownFrom, now }: RuleInput): Finding[] {
  const today = dayOf(now), yesterday = addDays(today, -1), known = days.filter(({ day }) => day >= knownFrom);
  return daysBetween(addDays(today, -7), today).flatMap((day): Finding[] => {
    const found = increaseOn(condition, known, day), late = day < yesterday;
    if (!found?.high || late && increaseOn(condition, before, day)?.high !== false) return [];
    const { cost, usual } = found;
    return [{ subject: `day ${day}`, once: late, title: `${about(condition.service)} went up ${usual ? `${Math.round((cost - usual) / usual * 100)}%` : usd(cost)} ${late ? `on ${dayLabel(day)}` : "yesterday"}`, text: `${usd(cost)} on ${dayLabel(day)}; the seven days before averaged ${usd(usual)}.` }];
  });
}

function changeFinding(change: ResourceChange): Finding {
  const { id, resource, actor } = change, more = addedHourly(change);
  return { subject: id, once: true, title: `${resource.name} started${more === null ? "" : `: ${signed(more)} an hour`}`,
    text: `${resource.detail} in ${resource.region} (${resource.service}). ${more === null ? "What it costs is not known yet: neither the bill nor the price list has a price for it." : `About ${usd(more * 730)} a month if it keeps running.`}${actor ? ` Started by ${actor}.` : ""}` };
}

/** Whether an alert asks for an event: by a part of "iam:CreateUser", and of whoever did it. */
export const matchesEvent = ({ names, actor, except }: Omit<Kind<"event">, "kind">, event: TrailEvent): boolean => names.some((name) => has(`${event.source}:${event.name}`, name)) && has(event.actor, actor)
  && !leavesOut({ except }, `${event.source}:${event.name}`, event.actor, event.region, event.from, ...event.resources);
const eventFinding = ({ id, at, actor, name, source, region, resources }: TrailEvent): Finding => ({ subject: id, once: true, happenedAt: at, title: `${actor}: ${name}`, text: `${source}${region && ` in ${region}`}${resources.length ? `: ${resources.slice(0, 5).join(", ")}` : ""}.` });

const EVENTS_TOLD = 5;
/** It is told once, and again when it turns out to be worse. */
const suspicionFinding = ({ id, severity, title, text, last, events, region, from }: Suspicion): Finding => ({ subject: `${id}|${severity}`, once: true, title, happenedAt: events.length ? last : undefined,
  text: [text, ...(events.length > 1 ? events.slice(-EVENTS_TOLD).map((event) => `• ${event.text}`) : []), [region && `In ${region}`, from && `${region ? "from" : "From"} ${from}`].filter(Boolean).join(", ")].filter(Boolean).join("\n") });
/** Something suspicious is left out by what is known of it. The name of a kind stands for that kind alone, and not for whatever has its words. */
const KIND_NAMES = new Set<string>(Object.values(SUSPICIONS));
const isExpected = ({ except = [] }: Kind<"suspicion">, { kind, title, text, actor, from, region, service }: Suspicion): boolean =>
  except.some((entry) => KIND_NAMES.has(entry) ? entry === SUSPICIONS[kind] : leavesOut({ except: [entry] }, SUSPICIONS[kind], title, text, actor, from, region, service));
const isWanted = (condition: Kind<"suspicion">, item: Suspicion): boolean => SEVERITIES.indexOf(item.severity) >= SEVERITIES.indexOf(condition.severity) && (!condition.kinds.length || condition.kinds.includes(item.kind)) && !isExpected(condition, item);
const isUnusual = (condition: Kind<"anomaly">, anomaly: Anomaly): boolean => anomaly.impact >= condition.minUsd && !isLeftOut(condition, anomaly);

const isStart = ({ text, minUsdPerHour, except }: Kind<"resource">, change: ResourceChange): boolean => change.what === "started" && !change.group && (addedHourly(change) ?? Infinity) >= minUsdPerHour
  && has(`${change.resource.name} ${change.resource.kind} ${change.resource.service} ${change.resource.detail} ${change.resource.region}`, text) && !leavesOut({ except }, ...knownOf(change));

/** The things in the accounts that an alert can be about, one by one. */
export type Things = Pick<RuleInput, "anomalies" | "suspicions" | "changes" | "events" | "names">;

/** What is found in an account. Things of two accounts can have the same id. */
const inAccount = (names: Record<string, string>) => ({ account }: { account: string }, finding: Finding): Finding => ({ ...finding, account, subject: `${account}/${finding.subject}`, text: [finding.text, names[account] && `Account: ${names[account]}`].filter(Boolean).join("\n") });

/** What an alert finds among them. One that waits for something else finds nothing. */
function foundAmong(condition: Condition, { anomalies, suspicions, changes, events, names }: Things): Finding[] {
  const within = inAccount(names);
  switch (condition.kind) {
    case "anomaly": return anomalies.filter((anomaly) => isUnusual(condition, anomaly)).map((anomaly) => within(anomaly, { subject: anomaly.id, title: `${describeAnomaly(anomaly)}, ${usd(anomaly.impact)}${anomaly.first ? "" : " more"} so far`, text: anomaly.explanation ?? (anomaly.causes.join("\n") || "No single cause stands out.") }));
    case "suspicion": return suspicions.filter((item) => isWanted(condition, item)).map((item) => within(item, suspicionFinding(item)));
    case "resource": return changes.filter((change) => isStart(condition, change)).map((change) => within(change, changeFinding(change)));
    case "event": return events.filter((event) => matchesEvent(condition, event)).map((event) => within(event, eventFinding(event)));
    default: return [];
  }
}

/** Whether a monitor, as it is now, looks for what it once told of. That is about "eks.pending|eu-central-1|shop" in an account, or about "metric.QueueLength|…". */
function looksFor(condition: Kind<"health"> | Kind<"metric">, { account = "", subject, title }: Pick<Alert, "account" | "subject" | "title">): boolean {
  const [look, ...what] = subject.slice(account.length + 1).split("|"), isLookedFor = condition.kind === "metric" ? look === `metric.${condition.metric}` : Object.keys(condition.checks).some((id) => look === `${condition.type}.${id}`);
  return isLookedFor && isMeant(condition, [title, ...what], title);
}
/** What a monitor found that has lasted long enough. */
const problemFindings = (id: string, condition: Kind<"health"> | Kind<"metric">, { problems, names }: RuleInput): Finding[] =>
  problems.filter((problem) => problem.rule === id && problem.told).map((problem) => inAccount(names)(problem, { subject: problem.id, resource: problem.name, happenedAt: problem.since, title: problem.title, text: [problem.text, problem.asked].filter(Boolean).join("\n") })).filter((finding) => looksFor(condition, finding));

/** Whether an alert would tell of the thing that a raised one told of; null when that is not among them any more. What looked suspicious is as bad as it was then. */
export function tellsOf({ condition }: Pick<AlertRule, "condition">, alert: Pick<Alert, "account" | "subject" | "title">, things: Things): boolean | null {
  if (condition.kind === "health" || condition.kind === "metric") return looksFor(condition, alert);
  const { subject } = alert;
  const isIt = ({ account, id }: { account: string; id: string }): boolean => `${account}/${id}` === subject;
  const suspicions = SEVERITIES.flatMap((severity) => things.suspicions.filter(({ account, id }) => isIt({ account, id: `${id}|${severity}` })).map((item) => ({ ...item, severity })));
  const it = { names: things.names, anomalies: things.anomalies.filter(isIt), changes: things.changes.filter(isIt), events: things.events.filter(isIt), suspicions };
  if (!it.anomalies.length && !it.changes.length && !it.events.length && !suspicions.length) return null;
  return foundAmong(condition, it).length > 0;
}

/** What was found in the accounts by itself, without an alert that waits for it. */
export type Found = Pick<Things, "anomalies" | "suspicions">;

/** The alert that suppresses something: it leaves it out, and no other one about its account tells of it. */
function suppressorOf<K extends Condition["kind"], T extends { account: string }>(rules: AlertRule[], kind: K, thing: T, leavesIt: (condition: Kind<K>, thing: T) => boolean, tellsIt: (condition: Kind<K>, thing: T) => boolean): string | undefined {
  const those = rules.filter((rule) => rule.enabled && rule.condition.kind === kind && isAbout(rule, thing.account));
  return those.some(({ condition }) => tellsIt(condition as Kind<K>, thing)) ? undefined : those.find(({ condition }) => leavesIt(condition as Kind<K>, thing))?.id;
}

/** Splits things into those that are listed, and those that an alert suppresses, which then have its id. */
function split<T extends object>(things: T[], suppressor: (thing: T) => string | undefined): { listed: T[]; suppressed: Array<T & { suppressedBy: string }> } {
  const each = things.map((thing) => ({ thing, by: suppressor(thing) }));
  return { listed: each.filter(({ by }) => !by).map(({ thing }) => thing), suppressed: each.flatMap(({ thing, by }) => by ? [{ ...thing, suppressedBy: by }] : []) };
}

/** What was found, without what the alerts suppress, and that by itself. */
export function sift(rules: AlertRule[], { anomalies, suspicions }: Found) {
  const costs = split(anomalies, (item) => suppressorOf(rules, "anomaly", item, isLeftOut, isUnusual)), signs = split(suspicions, (item) => suppressorOf(rules, "suspicion", item, isExpected, isWanted));
  return { listed: { anomalies: costs.listed, suspicions: signs.listed }, suppressed: { anomalies: costs.suppressed, suspicions: signs.suppressed } };
}

/** What a rule finds now; `open` is the alert that is still open for it. */
export function findingsOf({ id, condition }: Pick<AlertRule, "id" | "condition">, input: RuleInput, open?: Alert): Finding[] {
  switch (condition.kind) {
    case "spend": return spendFindings(condition, input);
    case "forecast": return forecastFindings(condition, input);
    case "increase": return increaseFindings(condition, input);
    case "rate": return rateFindings(condition, input, open !== undefined);
    case "spike": return spikeFindings(condition, input, open?.hourly);
    case "health": case "metric": return problemFindings(id, condition, input);
    case "question": return input.answers[id]?.met ? [{ subject: "question", title: condition.text, text: input.answers[id].reason }] : [];
    default: return foundAmong(condition, input);
  }
}

export interface RuleOutcome { /** New alerts and those due to be said again. */ send: Alert[]; /** Alerts whose condition no longer holds. */ resolved: Alert[] }

/** Compares what each rule finds now with the alerts already raised for it. */
export function applyRules(rules: AlertRule[], input: RuleInput, raised: Alert[], makeId: () => string): RuleOutcome {
  const outcome: RuleOutcome = { send: [], resolved: [] }, { now } = input;
  for (const rule of rules.filter((item) => item.enabled)) {
    const known = raised.filter((alert) => alert.ruleId === rule.id), findings = findingsOf(rule, input, known.find((alert) => alert.resolvedAt === null));
    for (const { once, again, ...found } of findings) {
      const going = known.find((alert) => alert.subject === found.subject && (alert.resolvedAt === null || once));
      if (!going) outcome.send.push({ id: makeId(), ruleId: rule.id, rule: rule.name, ...found, at: now, sentAt: now, resolvedAt: once ? now : null, deliveries: [] });
      else if (again || rule.repeatHours !== null && !once && now - going.sentAt >= rule.repeatHours * 3_600_000) outcome.send.push({ ...going, ...found, sentAt: now });
    }
    for (const alert of known) if (alert.resolvedAt === null && !findings.some((finding) => !finding.once && finding.subject === alert.subject)) outcome.resolved.push({ ...alert, resolvedAt: now });
  }
  return outcome;
}
