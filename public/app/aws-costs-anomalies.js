// Everything unusual about a project's accounts: costs and use that are not what they were, and what looks suspicious in
// what people and programs did there, the latest first.
import { headTools } from "./aws-costs-bob.js";
import { accountWords, count, el, nothing, refill, serviceOf, timestamp } from "./aws-costs-format.js";
import { allFound, anomalyItem, suspicionItem } from "./aws-costs-panels.js";
import { createEvents } from "./aws-costs-tune.js";
import { segmented } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

/** What the alerts leave out of what was found. A machine with an earlier version lists that among the rest. */
const suppressedIn = ({ suppressed = { anomalies: [], suspicions: [] } }) => suppressed;

/** Kinds of suspicion that are about what is used and not about who does it. */
const ABOUT_USE = new Set(["new", "gpu", "usage"]);
const isAbout = { all: () => true, suppressed: () => true, cost: ({ anomaly, suspicion }) => Boolean(anomaly) || ABOUT_USE.has(suspicion.kind), security: ({ suspicion }) => Boolean(suspicion) && !ABOUT_USE.has(suspicion.kind) };

/** Why it is told, what the AI makes of it, and what happened. */
function inFull(ctx, suspicion) {
  const { text, explanation, events, count: all } = suspicion;
  return suspicionItem(ctx, suspicion, [text, explanation && `The AI: ${explanation}`, events.length > 0 && el("details", { className: "aws-happened" }, el("summary", {}, all > events.length ? `The last ${events.length} of ${all} events` : count(all, "event")),
    el("ul", {}, events.map((event) => el("li", {}, el("time", {}, timestamp(event.at)), " ", el("span", { dir: "auto" }, event.text)))))]);
}

/** The accounts that are shown and in which it is looked for what is suspicious, as the settings have them; and the others. */
function lookedAt({ settings, picked }) {
  const shown = settings.accounts.filter(({ id }) => picked.includes(id));
  return { watched: shown.filter(({ enabled, security }) => enabled && security.enabled), off: shown.filter(({ security }) => !security.enabled) };
}

/** How long something takes until it is in the list, in accounts that are told about in different ways. `change` is for those who may change that; only they know how it does. */
function delay({ accounts }, watched, change) {
  const works = ({ id, security: { instant } }) => instant && (!change || accounts.find((account) => account.id === id).instant?.works), later = watched.filter((account) => !works(account)), slow = later.find((account) => serviceOf(account) === "aws" && !account.security.instant);
  if (!later.length) return ["What people and programs do is here mostly within ten seconds."];
  return [`What people and programs do${later.length < watched.length ? ` in ${accountWords(later.map(({ id }) => id))}` : ""} is here one to three minutes after it happened. `, slow && change ? makeButton("Get it within seconds", "aws-security-instant-settings", () => change(slow.id), "aws-link") : ""];
}

const looked = () => el("details", { className: "aws-looked" }, el("summary", { testid: "aws-looked" }, "What is looked at, and what cannot be seen"),
  el("p", {}, "Costs and use are compared with the weeks before. What people and programs do is compared with what CloudTrail remembers of the last 90 days: where they work from, which secrets they read, which services and regions they use, how many users and keys they make, and what AWS refuses them. Protection that is switched off, things that are opened to the internet, and users, keys and rights that a person makes are always told."),
  el("p", {}, "CloudTrail's history does not have what is asked inside a database, sign-ins to one, single files read from S3, single items read from DynamoDB, or reading that AWS refused. Joint Bob sees that a database is used far more than usual. Amazon GuardDuty sees more; where it is on, what it finds is in this list."),
  el("p", {}, "Of an organization of OpenAI: API keys that are new, and models that nobody used in the 30 days before. While it keeps an audit log, also new people and rights, protection that is switched off, and failed sign-ins. What is asked of the models, and from where, OpenAI does not tell."));

export function createAnomalies(ctx) {
  const none = nothing(""), off = el("p", { className: "aws-note", testid: "aws-security-off" }), late = el("p", { className: "aws-note", testid: "aws-security-delay" });
  const toSettings = (account) => ctx.open("settings", account);
  const events = createEvents(ctx, { testid: "aws-found", size: 20, draw: (here, { anomaly, suspicion }) => anomaly ? anomalyItem(here, anomaly) : inFull(here, suspicion) });
  const only = segmented("aws-found-only", [["all", "Everything"], ["cost", "Costs and use"], ["security", "Security"], ["suppressed", "Suppressed"]], () => { events.first(); update(); });

  const found = () => allFound(only.value() === "suppressed" ? suppressedIn(ctx.costs()) : ctx.costs()).filter(isAbout[only.value()]), bob = headTools(ctx, { title: "the list of anomalies", accounts: [], about: () => found().slice(0, 20) });

  function update() {
    const costs = ctx.costs(), items = found(), { watched, off: ignored } = lookedAt(costs), several = costs.accounts.length > 1;
    refill(off, ignored.length ? [`The look for suspicious activity is switched off${several ? ` for ${accountWords(ignored.map(({ id }) => id))}` : ""}. `, ctx.canChange() ? makeButton("Switch it on in Settings", "aws-security-settings", () => toSettings(ignored[0].id), "aws-link") : ""] : []);
    off.hidden = !ignored.length;
    refill(late, watched.length ? delay(costs, watched, ctx.canChange() && toSettings) : []);
    late.hidden = !watched.length || !costs.settings.enabled;
    only.hide("suppressed", only.value() !== "suppressed" && !allFound(suppressedIn(costs)).length);
    none.textContent = only.value() === "suppressed" ? "Nothing that was found is suppressed." : costs.accounts.some(({ id, check }) => check && costs.picked.includes(id)) ? "Nothing unusual was found." : "Not read yet.";
    none.hidden = items.length > 0;
    events.update(items);
  }
  return { element: el("div", { className: "aws-view" }, el("section", { className: "aws-panel full" }, off, late, events.list, none, events.pager, looked())), tools: [only.element, bob], show() {}, update };
}
