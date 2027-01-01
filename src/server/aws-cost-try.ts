// Tries an alert before it is saved. Of one that was changed: which of the alerts that it raised would still have come? Each of
// them is checked again by the rules themselves (rules.ts), with what is kept of what it told about. Of a monitor: what does it
// watch, and what is wrong there right now?
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { AlertContent } from "../aws-costs/analysis.js";
import { checkOf } from "../aws-costs/check.js";
import { isAbout, type AlertRule, type Condition } from "../aws-costs/config.js";
import { addDays, DAY_MS, dayStart } from "../aws-costs/days.js";
import { readHealth, type Problem, type Watched } from "../aws-costs/health.js";
import { sum } from "../aws-costs/numbers.js";
import { findingsOf, tellsOf, type Alert, type RuleInput } from "../aws-costs/rules.js";
import { monitorsOf, rateAt, readEntries, readLive, readSamples, type Board, type Monitor, type Sample } from "../aws-costs/store.js";
import { sumSamples, type SharedRate } from "../aws-costs/together.js";
import { courseOf, inputFor, lowestIn, ratesSince, type Course } from "./aws-cost-alerts.js";
import { ALERTS_SHOWN, toldOf, type CostBoard } from "./aws-cost-view.js";

/** Whether one of the raised alerts would still have come; null when too little is known of what it told about. */
export interface Tried { id: string; comes: boolean | null }

/** One that is off, or waits for something else from now on, tells of nothing that it told of before. */
async function tryOn(raised: Alert[], rules: Array<Pick<AlertRule, "id" | "condition">>, id: string, changed: AlertContent, comes: (alert: Alert) => boolean | null): Promise<Tried[]> {
  const isSame = changed.enabled && rules.find((rule) => rule.id === id)?.condition.kind === changed.condition.kind, tried: Tried[] = [];
  for (const alert of raised.filter(({ ruleId }) => ruleId === id)) {
    tried.push({ id: alert.id, comes: isSame && (!alert.account || isAbout(changed, alert.account)) ? comes(alert) : false });
    // One can take a moment, and the machine has other things to do as well.
    await setImmediate();
  }
  return tried;
}

const asLive = ({ at, hourly, services, scaled = {} }: Sample): SharedRate => ({ at, hourly, resources: [], usage: [], groups: [], services: Object.entries(services).map(([service, cost]) => ({ service, hourly: cost, running: cost, metered: 0, steady: 0, scaled: scaled[service] })) });

/** How things stood at every reading while an alert about the cost an hour went on. */
function whileItWentOn(db: DatabaseSync, monitors: Monitor[], { at, resolvedAt }: Alert, now: number): Array<Partial<RuleInput>> {
  const until = resolvedAt ?? now, readings = sumSamples(monitors.map((monitor) => monitor.settings.service ? [rateAt(db, monitor.id, at), ...readSamples(db, monitor.id, at + 1, { until })] : ratesSince(db, monitor, at, until)), { complete: true });
  /** The first reading asks for what was the longest ago, so that is read once for all of them. */
  let course: Course | undefined;
  return readings.map((reading) => ({ now: reading.at, live: asLive(reading), lowestSince: (since) => lowestIn(course ??= courseOf(db, monitors, since, until), since, reading.at) }));
}

/** The limits that an alert of a monitor came from. What it measured then is not kept, so with others nobody knows whether it would have come. */
function limitsOf(condition: Condition | undefined, { account = "", subject }: Alert): unknown {
  if (condition?.kind === "health") return condition.checks[subject.slice(account.length + 1).split("|")[0].slice(condition.type.length + 1)];
  return condition?.kind === "metric" ? { ...condition, names: [], except: [] } : null;
}

/** After this only one reading of every hour is kept (store.ts). */
const EXACT_MS = 2 * DAY_MS;

/** Tries a changed alert on those it raised, where the costs are read. */
export async function tryAlert(db: DatabaseSync, board: Board, id: string, changed: AlertContent, now = Date.now()): Promise<Tried[]> {
  const rule = { id, condition: changed.condition }, monitors = monitorsOf(db, board).filter((monitor) => readLive(db, monitor.id) && isAbout(changed, monitor.id)), input = monitors.length ? inputFor(db, board, monitors, {}, now) : null;
  /** A jump that never cost enough to be unusual was not kept (store.ts recountJumps). */
  function inAccount(alert: Alert): boolean | null {
    const { account = "", subject } = alert, before = board.settings.rules.find((known) => known.id === id)?.condition;
    if (subject.startsWith(`${account}/live|`)) return false;
    return tellsOf(changed, alert, toldOf(db, changed.condition, account, subject)) && (isDeepStrictEqual(limitsOf(before, alert), limitsOf(changed.condition, alert)) || null);
  }
  /** About what the accounts cost. That it comes is certain; that it does not, only where all it was about is known. */
  function ofCosts(alert: Alert): boolean | null {
    if (!input) return false;
    const { subject, at } = alert, tells = (then: Partial<RuleInput>): boolean => findingsOf(rule, { ...input, ...then }).some((found) => found.subject === subject), [, day] = /^\w+ (\d{4}-\d\d-\d\d)$/.exec(subject) ?? [];
    if (day) {
      const [then, first] = rule.condition.kind === "increase" ? [addDays(day, 1), addDays(day, -7)] : [day, day];
      return tells({ now: dayStart(then) }) || (input.days[0].day <= first ? false : null);
    }
    if (subject === "rate" || subject === "spike") return whileItWentOn(db, monitors, alert, now).some(tells) || (at > now - EXACT_MS ? false : null);
    // Neither the forecast of that time nor what the AI answered is kept.
    return tells({}) || null;
  }
  return tryOn(readEntries<Alert>(db, board.projectId, "alert", { limit: ALERTS_SHOWN }), board.settings.rules, id, changed, (alert) => alert.account ? inAccount(alert) : ofCosts(alert));
}

/** What a monitor would watch in an account, what is wrong there right now, and what could not be read. */
export interface Look extends Watched { account: string; problems: Array<Pick<Problem, "title" | "text">>; error: string | null }

/** Looks with a monitor that is not saved yet. Nothing of it is kept. */
export async function tryMonitor(db: DatabaseSync, board: Board, rule: AlertContent, now = Date.now()): Promise<Look[]> {
  const monitors = monitorsOf(db, board).filter(({ id, settings }) => settings.enabled && !settings.service && isAbout(rule, id));
  return Promise.all(monitors.map(async (monitor): Promise<Look> => {
    const { id: account, settings, state } = monitor, live = readLive(db, account), id = "look";
    if (!live) return { account, count: 0, names: [], problems: [], error: "Nothing was read from this account yet. Wait for its first check." };
    const check = checkOf(db, { ...monitor, settings: { ...settings, rules: [{ ...rule, id, enabled: true }] }, state: { ...state, health: undefined } }, now);
    await readHealth(check, live, true);
    const { watched, problems } = check.state.health!.rules[id], all = Object.values(watched);
    return { account, count: sum(all.map(({ count }) => count)), names: all.flatMap(({ names }) => names), problems: problems.map(({ title, text }) => ({ title, text })), error: check.state.sources.health!.error };
  }));
}

/** The same for a machine with an earlier version, which cannot do it: from what its page still shows of what the alerts told about. */
export const tryOnBoard = ({ settings, alerts, anomalies, suspicions, changes }: CostBoard, id: string, changed: AlertContent): Promise<Tried[]> =>
  tryOn(alerts, settings.rules, id, changed, (alert) => alert.account ? tellsOf(changed, alert, { names: {}, anomalies, suspicions, changes, events: [] }) : null);
