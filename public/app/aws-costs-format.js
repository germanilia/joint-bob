// Words, amounts and small pieces shared by the views of the AWS costs page.
import { dollars } from "./aws-cost-charts.js";
import { makeButton } from "./relay-ui.js";

/** An element with its properties and children. `testid` and `attrs` become attributes; an absent child is left out. */
export function el(tag, { testid, attrs = {}, ...properties } = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  if (testid) node.dataset.testid = testid;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children.flat(2).filter((child) => child || child === 0));
  return node;
}

/** Charts and legends are written as markup (aws-cost-charts.js), so that a report can carry them too. */
export const drawn = (markup) => document.adoptNode(new DOMParser().parseFromString(String(markup), "text/html").body.firstElementChild);

export const PERIODS = [["yesterday", "Yesterday"], ["last-7-days", "Last 7 days"], ["last-30-days", "Last 30 days"], ["last-90-days", "Last 90 days"], ["this-month", "This month"], ["last-month", "Last month"]];
export const periodName = (period) => PERIODS.find(([value]) => value === period)[1];

const KINDS = {
  instance: "EC2 instance", volume: "EBS volume", address: "Public IPv4 address", "nat-gateway": "NAT gateway", "vpc-endpoint": "VPC endpoint", "load-balancer": "Load balancer", database: "Database",
  cache: "ElastiCache cluster", search: "OpenSearch domain", warehouse: "Redshift cluster", kubernetes: "EKS cluster", fargate: "Fargate service", "machine-learning": "SageMaker",
};
/** "EC2 instance, g5.2xlarge, us-east-1". */
export const resourceWords = ({ kind, detail, region }) => [KINDS[kind], detail, region].filter(Boolean).join(", ");

export const SOURCE_NAMES = {
  billing: "The bill (Cost Explorer)", forecast: "AWS's forecast", detector: "AWS Cost Anomaly Detection", resources: "Running resources", prices: "Public prices", usage: "Usage (CloudWatch)", activity: "Activity (CloudTrail)",
  security: "What people and programs do (CloudTrail)", databases: "Use of the databases (CloudWatch)", guardduty: "GuardDuty",
};

/** What can look suspicious, as src/aws-costs/config.ts SUSPICION_KINDS has it. */
export const SUSPICIONS = {
  new: "New services and regions", usage: "Unusual usage", address: "Unknown IP addresses", secrets: "Secrets", database: "Databases", identity: "New users, keys and rights", signin: "Sign-ins", refused: "Refused requests",
  protection: "Protection switched off", public: "Open to the internet", guardduty: "GuardDuty findings",
};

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

export const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

// ---- times ----

export const moment = (at) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** When something began that can be years old: its time only matters in the first days. */
export const sinceWords = (at) => Date.now() - at < 7 * 86_400_000 ? moment(at) : new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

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

/** What an alert waits for, as a sentence. */
export function conditionWords(condition) {
  const of = condition.service ? ` for ${condition.service}` : "";
  switch (condition.kind) {
    case "spend": return `Spending${of} ${{ day: "today", week: "this week", month: "this month" }[condition.period]} reaches ${dollars(condition.usd)}`;
    case "forecast": return `The month is heading for ${condition.usd === null ? `${condition.percentOfBudget}% of the budget` : dollars(condition.usd)} or more`;
    case "rate": return `The cost${of} right now is ${dollars(condition.usdPerHour)} an hour or more`;
    case "increase": return `Yesterday's cost${of} was ${condition.percent}% above the week before, by at least ${dollars(condition.minUsd)}`;
    case "anomaly": return `Unusual spending of ${dollars(condition.minUsd)} or more`;
    case "suspicion": return `${{ low: "Anything suspicious", medium: "Something suspicious that is worth a look", high: "Something suspicious that is serious" }[condition.severity]}${condition.kinds.length ? `, of these kinds: ${condition.kinds.map((kind) => SUSPICIONS[kind]).join(", ")}` : ""}`;
    case "resource": return `Something new runs${condition.text ? ` that matches “${condition.text}”` : ""}${condition.minUsdPerHour ? `, for ${dollars(condition.minUsdPerHour)} an hour or more` : ""}`;
    case "event": return `${condition.names.join(", ")}${condition.actor ? ` by ${condition.actor}` : ""} is recorded in CloudTrail`;
    case "question": return `The AI answers yes to: “${condition.text}”`;
  }
}

/** The channels an alert or a report uses, in a few words. */
export const channelWords = ({ inApp, push, ntfy, telegram }) => new Intl.ListFormat("en").format([inApp && "in Joint Bob", push && "by push", ntfy && `by ntfy (${ntfy.topic})`, telegram && "in Telegram"].filter(Boolean)) || "nowhere";

/** The same words as the alerts (src/aws-costs/rules.ts describeAnomaly). */
export function anomalyWords({ service, region, per, first, actual, expected }) {
  const what = service || region, each = per === "hour" ? "an hour" : "a day";
  return first ? `${what} is new: ${dollars(actual)} ${each}` : `${what} costs ${dollars(actual)} ${each} instead of about ${dollars(expected)}`;
}

// ---- lists ----

/** What a part of the page was last filled with. */
const filled = new WeakMap();

/**
 * Fills part of the page again. Nothing is touched when it would say the same, so what is open, selected or asked once more
 * stays. Otherwise the focus stays on the control in the same place.
 */
export function refill(box, nodes) {
  const next = nodes.map((node) => node.outerHTML).join("");
  if (box.hasChildNodes() && filled.get(box) === next) return;
  const controls = () => [...box.querySelectorAll("a, button, input, summary")], at = controls().indexOf(document.activeElement);
  box.replaceChildren(...nodes);
  filled.set(box, next);
  if (at >= 0) controls()[at]?.focus({ preventScroll: true });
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
  return { element, update(list) { items = list; show(); }, first() { page = 0; } };
}
