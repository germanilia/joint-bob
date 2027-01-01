// Words, amounts and small pieces shared by the views of the AWS costs page.
import { NO_RESPONSE } from "./api.js";
import { dollars } from "./aws-cost-charts.js";
import { SUSPICIONS } from "./aws-costs-advice.js";
import { eventWords } from "./aws-costs-events.js";
import { checkWords, manyOf, metricWords } from "./aws-costs-monitors.js";
import { makeButton } from "./relay-ui.js";

/** An element with its properties and children. `testid` and `attrs` become attributes; an absent child is left out. */
export function el(tag, { testid, attrs = {}, ...properties } = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  if (testid) node.dataset.testid = testid;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children.flat(2).filter((child) => child || child === 0));
  return node;
}

const GLYPHS = { good: "✓", info: "i", warning: "!", serious: "!", critical: "!" };
/** The sign of a state. The words beside it say the same, so the colour is never the only thing that does. */
export const stateIcon = (state) => el("i", { className: "aws-state-icon", attrs: { "data-state": state, "aria-hidden": "true" } }, GLYPHS[state]);

/** Charts and legends are written as markup (aws-cost-charts.js), so that a report can carry them too. */
export const drawn = (markup) => document.adoptNode(new DOMParser().parseFromString(String(markup), "text/html").body.firstElementChild);

export const PERIODS = [["yesterday", "Yesterday"], ["last-7-days", "Last 7 days"], ["last-30-days", "Last 30 days"], ["last-90-days", "Last 90 days"], ["this-month", "This month"], ["last-month", "Last month"]];
export const periodName = (period) => PERIODS.find(([value]) => value === period)[1];

const KINDS = {
  instance: "EC2 instance", volume: "EBS volume", address: "Public IPv4 address", "nat-gateway": "NAT gateway", "vpc-endpoint": "VPC endpoint", "load-balancer": "Load balancer", database: "Database",
  cache: "ElastiCache cluster", search: "OpenSearch domain", warehouse: "Redshift cluster", kubernetes: "EKS cluster", "kubernetes-support": "EKS extended support", fargate: "Fargate service", "machine-learning": "SageMaker",
  // What adds and removes its machines by itself is listed as one.
  machines: "Auto Scaling group", nodes: "EKS node group", pool: "Kubernetes node pool",
};
/** What the accounts of the board that is shown are called. */
let called = new Map();
export const nameAccounts = (accounts) => { called = new Map(accounts.map(({ id, name }) => [id, name])); };
/** The name of the account something is in, where there are several to tell apart. */
export const accountName = (account) => called.size > 1 && called.get(account) || "";
export const accountWords = (ids) => new Intl.ListFormat("en").format(ids.map((id) => called.get(id)));

/** "EC2 instance, g5.2xlarge, us-east-1". */
export const resourceWords = ({ kind, detail, region, account }) => [KINDS[kind], detail, region, accountName(account)].filter(Boolean).join(", ");

/** What the accounts on a board can be of, and what each of them is called. In the settings an AWS account does not say so, and a machine with an earlier version never does. */
export const SERVICE_NAMES = { aws: "AWS", openai: "OpenAI" };
export const serviceOf = ({ service }) => service ?? "aws";
/** Which account of its service it is, once it was read: the number at AWS, and what the organization is called at OpenAI. */
export const whichAccount = (account) => serviceOf(account) === "openai" ? ["OpenAI", account.title].filter(Boolean).join(", ") : account.awsId;

const SOURCE_NAMES = {
  billing: "The bill (Cost Explorer)", forecast: "AWS's forecast", detector: "AWS Cost Anomaly Detection", resources: "Running resources", scaling: "What may scale by itself (Auto Scaling)", prices: "Public prices", usage: "Usage (CloudWatch)", activity: "Activity (CloudTrail)",
  security: "What people and programs do (CloudTrail)", databases: "Use of the databases (CloudWatch)", guardduty: "GuardDuty", health: "What the monitors look for (AWS's lists and CloudWatch)",
};
const OPENAI_SOURCES = { billing: "The bill", usage: "What the models are used for right now", prices: "Prices on the bill", activity: "The audit log", security: "The API keys" };
/** What a part of what is read is called. */
export const sourceName = (account, source) => (serviceOf(account) === "openai" ? OPENAI_SOURCES : SOURCE_NAMES)[source];

/** Why a machine did not do something, in its own words. */
export const whyNot = (error) => error.status ? error.cause.message : NO_RESPONSE;

export const HOURS_PER_MONTH = 730;
export const anHour = (usd) => `${dollars(usd)}/h`;

/** How an amount compares with the one before: "+12%", "new", or nothing when it cannot be compared, as with money that came back. */
export function changeWords(usd, previous) {
  if (previous === null || previous <= -0.005) return "";
  if (previous < 0.005) return usd < 0.005 ? "" : "new";
  const percent = Math.round((usd - previous) / previous * 100);
  return percent === 0 ? "same" : `${percent > 0 ? "+" : "−"}${Math.abs(percent)}%`;
}

/** Amounts that are not exact to the cent, such as a forecast. */
export const roughly = (usd) => usd < 100 ? dollars(usd) : dollars(Math.round(usd)).replace(/\.00$/, "");

export const capital = (words) => words && words[0].toUpperCase() + words.slice(1);
export const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

// ---- times ----

export const moment = (at) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** When something happened, from its beginning to its end: in the reader's own time, and in UTC as AWS's own records have it. The day in UTC is only left out while it is the same one. */
export function timestamp(from, to = from) {
  const day = { month: "short", day: "numeric" }, time = { hour: "2-digit", minute: "2-digit", second: "2-digit" }, words = (options) => new Intl.DateTimeFormat(undefined, options).formatRange(from, to);
  const days = new Set([from, to].flatMap((at) => [new Date(at).getDate(), new Date(at).getUTCDate()]));
  return `${words({ ...day, ...time })} (${words({ ...(days.size > 1 && day), ...time, timeZone: "UTC" })} UTC)`;
}

/** When something began that can be years old: its time only matters in the first days. */
export const sinceWords = (at) => Date.now() - at < 7 * 86_400_000 ? moment(at) : new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Some seconds or minutes: "4 s", "3 min". */
export const lasting = (ms) => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;
/** The same as `ago`, to the second while it is that new. */
const justAgo = (at) => Date.now() - at < 60_000 ? `${lasting(Date.now() - at)} ago` : ago(at);
const soon = (at) => at - Date.now() < 60_000 ? at - Date.now() < 1000 ? "now" : `in ${lasting(at - Date.now())}` : ahead(at);

const COUNTING = { ago: justAgo, soon };
/** A time in words that go on counting while they are on the page: how long `ago`, or how `soon`. */
export const counting = (how, at) => el("time", { attrs: { "data-counts": how, "data-at": at } }, COUNTING[how](at));
export function countOn(box) {
  for (const node of box.querySelectorAll("time[data-counts]")) node.textContent = COUNTING[node.dataset.counts](Number(node.dataset.at));
}

export function ago(at) {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 24 * 60 ? `${Math.round(minutes / 60)} h ago` : moment(at);
}

/** Later than any real time: the schedule has no run left. */
const NO_MORE_RUNS = 8_640_000_000_000_000;
export function ahead(at) {
  if (at >= NO_MORE_RUNS) return "never";
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes < 1) return "in a moment";
  if (minutes < 60) return `in ${minutes} min`;
  return minutes < 24 * 60 ? `in ${Math.round(minutes / 60)} h` : `on ${moment(at)}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (value) => String(value).padStart(2, "0");
const every = (number, unit) => `Every ${number === 1 ? unit : `${number} ${unit}s`}`;
/** "Every 10 seconds", "Every minute", "Every 2 hours". */
export const everyWords = (seconds) => seconds % 60 ? every(seconds, "second") : seconds % 3600 ? every(seconds / 60, "minute") : every(seconds / 3600, "hour");

/** A schedule in words: "Every 5 minutes, on Mon, Tue, Wed, not from 22:00 to 08:00". */
export function scheduleWords(schedule) {
  const { frequency, startDate, quietStart, quietEnd, timezone } = schedule, days = schedule.days && schedule.days.length < 7 ? schedule.days.map((day) => WEEKDAYS[day].slice(0, 3)).join(", ") : "";
  const at = `at ${[`${pad(schedule.hour)}:${pad(schedule.minute)}`, ...(schedule.additionalTimes ?? [])].join(", ")}`;
  const often = {
    once: () => `Once, on ${startDate} ${at}`, daily: () => `${days || "Every day"} ${at}`, weekly: () => `Every ${WEEKDAYS[schedule.weekday]} ${at}`, monthly: () => `On day ${Number(startDate.slice(8))} of every month ${at}`,
    minutely: () => every(schedule.intervalMinutes, "minute"), hourly: () => every(schedule.intervalHours ?? 1, "hour"),
  }[frequency]();
  const repeats = frequency === "minutely" || frequency === "hourly", elsewhere = timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone && (!repeats || quietStart);
  return [often, repeats && days && `on ${days}`, quietStart && `not from ${quietStart} to ${quietEnd}`, elsewhere && `${timezone} time`].filter(Boolean).join(", ");
}

// ---- what the server names by a code ----

/** An alert can wait for many events; a sentence has the first ones. */
const EVENTS_NAMED = 6;
const eventsNamed = (names) => [...names.slice(0, EVENTS_NAMED).map(eventWords), ...(names.length > EVENTS_NAMED ? [`${names.length - EVENTS_NAMED} more`] : [])].join("; ");

const listed = (words) => new Intl.ListFormat("en").format(words);

/** What an alert waits for, as a sentence. */
export function conditionWords(condition) {
  const of = condition.service ? ` for ${condition.service}` : "", not = condition.except ? `, but not for ${listed(condition.except)}` : "", named = condition.names?.length ? ` named ${listed(condition.names)}` : "";
  switch (condition.kind) {
    case "spend": return `Spending${of} ${{ day: "today", week: "this week", month: "this month" }[condition.period]} reaches ${dollars(condition.usd)}`;
    case "forecast": return `The month is heading for ${condition.usd === null ? `${condition.percentOfBudget}% of the budget` : dollars(condition.usd)} or more`;
    case "rate": return `The cost${of} right now is ${dollars(condition.usdPerHour)} an hour or more`;
    case "spike": return `The cost right now jumps by ${dollars(condition.usdPerHour)} an hour or more, and by ${condition.percent}% or more, within ${count(condition.minutes, "minute")}${not}`;
    case "increase": return `Yesterday's cost${of} was ${condition.percent}% above the week before, by at least ${dollars(condition.minUsd)}`;
    case "anomaly": return `Unusual spending, once it has cost ${dollars(condition.minUsd)} more than usual${not}`;
    case "suspicion": return `${{ low: "Anything suspicious", medium: "Something suspicious that is worth a look", high: "Something suspicious that is serious" }[condition.severity]}${condition.kinds.length ? `, of these kinds: ${condition.kinds.map((kind) => SUSPICIONS[kind]).join(", ")}` : ""}${not}`;
    case "resource": return `Something new runs${condition.text ? ` that matches “${condition.text}”` : ""}${condition.minUsdPerHour ? `, for ${dollars(condition.minUsdPerHour)} an hour or more` : ""}${not}`;
    case "event": return `One of these is done${condition.actor ? ` by ${condition.actor}` : ""}${not}: ${eventsNamed(condition.names)}`;
    case "health": return `Something is wrong with ${manyOf(condition.type)}${named}${not}: ${Object.entries(condition.checks).map(([id, chosen]) => checkWords(condition.type, id, chosen)).join("; ")}`;
    case "metric": return `${capital(metricWords(condition))}${named && `, for those${named}`}${not}`;
    case "question": return `The AI answers yes to: “${condition.text}”`;
  }
}

/** The channels an alert or a report uses, in a few words. */
export const channelWords = ({ inApp, push, ntfy, telegram }) => new Intl.ListFormat("en").format([inApp && "in Joint Bob", push && "by push", ntfy && `by ntfy (${ntfy.topic})`, telegram && "in Telegram"].filter(Boolean)) || "nowhere";

/** What an alert waits for, and where and whom it tells: a sentence each. */
export const ruleLines = ({ condition, accounts = [], channels, repeatHours }) => [`${conditionWords(condition)}.`, accounts.length > 0 && `Only in ${accountWords(accounts)}.`, channels && `Tells you ${channelWords(channels)}${repeatHours ? `, again every ${repeatHours}\u00a0h` : ""}.`].filter(Boolean);
/** The same as one text, for where no switch shows whether the alert is on. */
export const ruleWords = (rule) => [...ruleLines(rule), ...(rule.enabled === false ? ["It is switched off."] : [])].join(" ");

/** The same words as the alerts (src/aws-costs/rules.ts describeAnomaly). */
export function anomalyWords({ service, region, per, first, actual, expected, scaled }) {
  const what = service || region, each = per === "hour" ? "an hour" : "a day", besides = scaled ? ", besides what scales by itself" : "";
  return `${first ? `${what} is new: ${dollars(actual)} ${each}` : `${what} costs ${dollars(actual)} ${each} instead of about ${dollars(expected)}`}${besides}`;
}

// ---- lists ----

/** What a part of the page was last filled with. */
const filled = new WeakMap();

/** Puts nodes into a box in place of what is there. One that stays is not moved, so whoever types in it can go on. */
function place(box, nodes) {
  const at = nodes.findIndex((node) => node.parentNode === box), stays = nodes[at];
  if (!stays) { box.replaceChildren(...nodes); return; }
  for (const child of [...box.childNodes]) if (child !== stays) child.remove();
  stays.before(...nodes.slice(0, at));
  stays.after(...nodes.slice(at + 1));
}

/**
 * Fills part of the page again. Nothing is touched when it would say the same, so what is open, selected or asked once more
 * stays. Otherwise the focus stays where it is, or goes to the control in the same place.
 */
export function refill(box, nodes) {
  const next = nodes.map((node) => typeof node === "string" ? node : node.outerHTML).join("");
  if (box.hasChildNodes() && filled.get(box) === next) return;
  const controls = () => [...box.querySelectorAll("a, button, input, summary")], at = controls().indexOf(document.activeElement);
  place(box, nodes);
  filled.set(box, next);
  if (at >= 0 && !box.contains(document.activeElement)) controls()[at]?.focus({ preventScroll: true });
}

/** A line for an empty list. */
export const nothing = (text) => el("p", { className: "aws-none" }, text);

/** Shows a long list a page at a time. `draw(items)` puts the rows of one page into place. */
export function createPager(size, testid, draw) {
  let items = [], page = 0;
  const turn = (step) => { page += step; show(); };
  const back = makeButton("‹", `${testid}-previous`, () => turn(-1)), next = makeButton("›", `${testid}-next`, () => turn(1)), place = el("span");
  back.setAttribute("aria-label", "Previous page");
  next.setAttribute("aria-label", "Next page");
  const element = el("div", { className: "aws-pager", testid }, back, place, next);
  function show() {
    const pages = Math.max(1, Math.ceil(items.length / size));
    page = Math.min(page, pages - 1);
    element.hidden = pages === 1;
    back.disabled = page === 0;
    next.disabled = page === pages - 1;
    place.textContent = `${page * size + 1}–${Math.min(items.length, (page + 1) * size)} of ${items.length}`;
    draw(items.slice(page * size, (page + 1) * size));
  }
  const turnTo = (index) => { page = Math.floor(index / size); };
  return {
    element, again: show,
    /** `keep` is the item of the list that stays in sight, when there is one. */
    update(list, keep = -1) {
      items = list;
      if (keep >= 0) turnTo(keep);
      show();
    },
    first() { page = 0; }, to(index) { turnTo(index); show(); },
  };
}
