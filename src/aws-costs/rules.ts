// The alerts a person set up, checked after every reading. A condition that holds is one alert until it stops holding,
// not one for every check.
import { dayLabel } from "../../public/app/aws-cost-charts.js";
import type { Anomaly } from "./anomalies.js";
import { SEVERITIES, type AlertRule } from "./config.js";
import type { CostDay, MonthForecast } from "./costs.js";
import { addDays, dayOf, daysBetween, firstOfMonth } from "./days.js";
import { addedHourly, type LiveRate, type ResourceChange } from "./live.js";
import { sum, usd } from "./numbers.js";
import type { Suspicion } from "./suspicions.js";
import type { TrailEvent } from "./trail.js";

export interface Alert {
  id: string;
  ruleId: string;
  rule: string;
  /** What it is about; the same rule and subject are the same alert. */
  subject: string;
  title: string;
  text: string;
  at: number;
  sentAt: number;
  resolvedAt: number | null;
  /** How each channel took it. */
  deliveries: Array<{ channel: string; status: "sent" | "failed" | "uncertain"; error?: string }>;
}
export interface Finding { subject: string; title: string; text: string; /** It happened, so there is nothing to wait for the end of. */ once?: boolean }

export interface RuleInput {
  days: CostDay[];
  /** The days as they were known after the reading before this one. */
  before: CostDay[];
  forecast: MonthForecast;
  live: LiveRate;
  /** Still going on, or found just now. */
  anomalies: Anomaly[];
  changes: ResourceChange[];
  events: TrailEvent[];
  /** New, or worse than they were. */
  suspicions: Suspicion[];
  /** What the AI answered to the rules that are questions, by rule. */
  answers: Record<string, { met: boolean; reason: string }>;
  now: number;
}

const has = (text: string, part: string): boolean => text.toLowerCase().includes(part.toLowerCase());
const costOf = (day: CostDay, service: string): number => service ? sum(Object.entries(day.services).filter(([name]) => has(name, service)).map(([, cost]) => cost)) : day.usd;
const about = (service: string): string => service ? `${service} cost` : "AWS cost";
const signed = (value: number): string => `${value < 0 ? "-" : "+"}${usd(Math.abs(value))}`;

export function describeAnomaly(anomaly: Anomaly): string {
  const what = anomaly.service || anomaly.region, per = anomaly.per === "hour" ? "an hour" : "a day";
  if (anomaly.first) return `${what} is new: ${usd(anomaly.actual)} ${per}`;
  return `${what} costs ${usd(anomaly.actual)} ${per} instead of about ${usd(anomaly.expected)}`;
}

type Spend = Extract<AlertRule["condition"], { kind: "spend" }>;
type Increase = Extract<AlertRule["condition"], { kind: "increase" }>;

const monday = (day: string): string => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const FIRST_DAY: Record<Spend["period"], (day: string) => string> = { day: (day) => day, week: monday, month: firstOfMonth };

/** What each day, week or month cost, by its first day. */
function spentBy({ period, service }: Spend, days: CostDay[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const day of days) {
    const first = FIRST_DAY[period](day.day);
    totals.set(first, (totals.get(first) ?? 0) + costOf(day, service));
  }
  return totals;
}

const CURRENT: Record<Spend["period"], string> = { day: "today", week: "this week", month: "this month" };
const EARLIER: Record<Spend["period"], string> = { day: "on", week: "in the week from", month: "in the month from" };

/** The current day, week or month over its limit, and earlier ones that went over it only since the reading before: by their last hour, or by their bill. */
function spendFindings(condition: Spend, { days, before, now }: RuleInput): Finding[] {
  const { period, service, usd: limit } = condition, current = FIRST_DAY[period](dayOf(now)), known = spentBy(condition, before), over = `Over your limit of ${usd(limit)} a ${period}.`;
  return [...spentBy(condition, days)].filter(([, spent]) => spent >= limit).flatMap(([first, spent]): Finding[] => {
    const subject = `${period} ${first}`, title = (when: string): string => `${about(service)} ${when}: ${usd(spent)}`, earlier = known.get(first);
    if (first === current) return [{ subject, title: title(CURRENT[period]), text: `${over} The last day or two are measured, not billed yet.` }];
    return earlier !== undefined && earlier < limit ? [{ subject, once: true, title: title(`${EARLIER[period]} ${dayLabel(first)}`), text: `${over} That came in after the ${period} had ended.` }] : [];
  });
}

function forecastFindings(condition: Extract<AlertRule["condition"], { kind: "forecast" }>, { forecast }: RuleInput): Finding[] {
  const limit = condition.usd ?? (forecast.budget !== null && condition.percentOfBudget !== null ? forecast.budget * condition.percentOfBudget / 100 : null);
  if (limit === null || forecast.total < limit) return [];
  const against = condition.usd === null ? `${condition.percentOfBudget}% of the ${usd(forecast.budget!)} budget` : usd(limit);
  return [{ subject: `month ${forecast.month}`, title: `AWS costs this month are heading for ${usd(forecast.total)}`,
    text: `That is over ${against}. Spent so far: ${usd(forecast.spent)}.${forecast.budgetReachedOn ? ` The budget ${forecast.budget! <= forecast.spent ? "ran" : "runs"} out on ${dayLabel(forecast.budgetReachedOn)}.` : ""}` }];
}

/** A day against the average of the seven before it; undefined while they are not all known. */
function increaseOn({ service, percent, minUsd }: Increase, days: CostDay[], day: string): { cost: number; usual: number; high: boolean } | undefined {
  const earlier = days.filter((item) => item.day < day && item.day >= addDays(day, -7)), last = days.find((item) => item.day === day);
  if (!last || earlier.length < 7) return undefined;
  const cost = costOf(last, service), usual = sum(earlier.map((item) => costOf(item, service))) / earlier.length, more = cost - usual;
  return { cost, usual, high: more > 0 && more >= minUsd && more >= usual * percent / 100 };
}

/** Yesterday, and days before it whose bill has only now shown it. */
function increaseFindings(condition: Increase, { days, before, now }: RuleInput): Finding[] {
  const today = dayOf(now), yesterday = addDays(today, -1);
  return daysBetween(addDays(today, -7), today).flatMap((day): Finding[] => {
    const found = increaseOn(condition, days, day), late = day < yesterday;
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
const eventFinding = (event: TrailEvent): Finding => ({ subject: event.id, once: true, title: `${event.actor}: ${event.name}`, text: `${event.source} in ${event.region}${event.resources.length ? `: ${event.resources.slice(0, 5).join(", ")}` : ""}.` });

const EVENTS_TOLD = 5;
/** It is told once, and again when it turns out to be worse. */
const suspicionFinding = ({ id, severity, title, text, events, region, from }: Suspicion): Finding => ({ subject: `${id}|${severity}`, once: true, title,
  text: [text, ...(events.length > 1 ? events.slice(-EVENTS_TOLD).map((event) => `• ${event.text}`) : []), [region && `In ${region}`, from && `from ${from}`].filter(Boolean).join(", ")].filter(Boolean).join("\n") });

/** What a rule finds now. A rate that was over its limit counts as over it until it is well below, so an alert does not come and go around the limit. */
export function findingsOf(rule: AlertRule, input: RuleInput, going: boolean): Finding[] {
  const { condition } = rule;
  switch (condition.kind) {
    case "spend": return spendFindings(condition, input);
    case "forecast": return forecastFindings(condition, input);
    case "increase": return increaseFindings(condition, input);
    case "rate": {
      const hourly = sum(input.live.services.filter((rate) => !condition.service || has(rate.service, condition.service)).map((rate) => rate.hourly));
      return hourly < condition.usdPerHour * (going ? 0.9 : 1) ? [] : [{ subject: "rate", title: `${about(condition.service)} is ${usd(hourly)} an hour now`, text: `Over your limit of ${usd(condition.usdPerHour)} an hour. That is ${usd(hourly * 24)} a day.` }];
    }
    case "anomaly": return input.anomalies.filter((anomaly) => anomaly.impact >= condition.minUsd).map((anomaly) => ({ subject: anomaly.id, title: describeAnomaly(anomaly), text: anomaly.explanation ?? (anomaly.causes.join("\n") || "No single cause stands out.") }));
    case "suspicion": return input.suspicions.filter((item) => SEVERITIES.indexOf(item.severity) >= SEVERITIES.indexOf(condition.severity) && (!condition.kinds.length || condition.kinds.includes(item.kind))).map(suspicionFinding);
    case "resource": return input.changes.filter((change) => change.what === "started" && (addedHourly(change) ?? Infinity) >= condition.minUsdPerHour
      && has(`${change.resource.name} ${change.resource.kind} ${change.resource.service} ${change.resource.detail} ${change.resource.region}`, condition.text)).map(changeFinding);
    case "event": return input.events.filter((event) => condition.names.some((name) => has(event.name, name)) && has(event.actor, condition.actor)).map(eventFinding);
    case "question": {
      const answer = input.answers[rule.id];
      return answer?.met ? [{ subject: "question", title: condition.text, text: answer.reason }] : [];
    }
  }
}

export interface RuleOutcome { /** New alerts and those due to be said again. */ send: Alert[]; /** Alerts whose condition no longer holds. */ resolved: Alert[] }

/** Compares what each rule finds now with the alerts already raised for it. */
export function applyRules(rules: AlertRule[], input: RuleInput, raised: Alert[], makeId: () => string): RuleOutcome {
  const outcome: RuleOutcome = { send: [], resolved: [] };
  for (const rule of rules.filter((item) => item.enabled)) {
    const known = raised.filter((alert) => alert.ruleId === rule.id), findings = findingsOf(rule, input, known.some((alert) => alert.resolvedAt === null));
    for (const finding of findings) {
      const { subject, title, text } = finding, going = known.find((alert) => alert.subject === subject && (alert.resolvedAt === null || finding.once));
      if (!going) outcome.send.push({ id: makeId(), ruleId: rule.id, rule: rule.name, subject, title, text, at: input.now, sentAt: input.now, resolvedAt: finding.once ? input.now : null, deliveries: [] });
      else if (rule.repeatHours !== null && !finding.once && input.now - going.sentAt >= rule.repeatHours * 3_600_000) outcome.send.push({ ...going, title, text, sentAt: input.now });
    }
    for (const alert of known) if (alert.resolvedAt === null && !findings.some((finding) => !finding.once && finding.subject === alert.subject)) outcome.resolved.push({ ...alert, resolvedAt: input.now });
  }
  return outcome;
}
