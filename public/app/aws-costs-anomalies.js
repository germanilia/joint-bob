// Everything unusual about a project's AWS account: costs and use that are not what they were, and what looks suspicious in
// what people and programs did there, the latest first.
import { count, createPager, el, moment, nothing, refill } from "./aws-costs-format.js";
import { allFound, anomalyItem, suspicionItem } from "./aws-costs-panels.js";
import { segmented } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

/** Kinds of suspicion that are about what is used and not about who does it. */
const ABOUT_USE = new Set(["new", "usage"]);
const isAbout = { all: () => true, cost: ({ anomaly, suspicion }) => Boolean(anomaly) || ABOUT_USE.has(suspicion.kind), security: ({ suspicion }) => Boolean(suspicion) && !ABOUT_USE.has(suspicion.kind) };

/** Why it is told, what the AI makes of it, and what happened. */
function inFull(suspicion) {
  const { text, explanation, events, count: all } = suspicion;
  return suspicionItem(suspicion, [text, explanation && `The AI: ${explanation}`, events.length > 0 && el("details", { className: "aws-happened" }, el("summary", {}, all > events.length ? `The last ${events.length} of ${all} events` : count(all, "event")),
    el("ul", {}, events.map((event) => el("li", {}, el("time", {}, moment(event.at)), " ", el("span", { dir: "auto" }, event.text)))))]);
}

/** How long something takes until it is in the list. */
const delay = ({ settings: { security }, instant }, change) => instant?.works ? ["What people and programs do is here mostly within ten seconds."]
  : ["What people and programs do is here one to three minutes after it happened. ", !security.instant && change ? makeButton("Get it within seconds", "aws-security-instant-settings", change, "aws-link") : ""];

const looked = () => el("details", { className: "aws-looked" }, el("summary", { testid: "aws-looked" }, "What is looked at, and what cannot be seen"),
  el("p", {}, "Costs and use are compared with the weeks before. What people and programs do is compared with what CloudTrail remembers of the last 90 days: where they work from, which secrets they read, which services and regions they use, how many users and keys they make, and what AWS refuses them. Protection that is switched off, things that are opened to the internet, and users, keys and rights that a person makes are always told."),
  el("p", {}, "CloudTrail's history does not have what is asked inside a database, sign-ins to one, single files read from S3, single items read from DynamoDB, or reading that AWS refused. Joint Bob sees that a database is used far more than usual. Amazon GuardDuty sees more; where it is on, what it finds is in this list."));

export function createAnomalies(ctx) {
  const list = el("ul", { className: "aws-events", testid: "aws-found" }), none = nothing(""), off = el("p", { className: "aws-note", testid: "aws-security-off" }), late = el("p", { className: "aws-note", testid: "aws-security-delay" });
  const toSettings = () => ctx.open("settings", "security");
  const pager = createPager(20, "aws-found-pager", (items) => refill(list, items.map(({ anomaly, suspicion }) => anomaly ? anomalyItem(anomaly) : inFull(suspicion))));
  const only = segmented("aws-found-only", [["all", "Everything"], ["cost", "Costs and use"], ["security", "Security"]], () => { pager.first(); update(); });

  function update() {
    const costs = ctx.costs(), items = allFound(costs).filter(isAbout[only.value()]);
    refill(off, costs.settings.security.enabled ? [] : ["The look for suspicious activity is switched off. ", ctx.canChange() ? makeButton("Switch it on in Settings", "aws-security-settings", toSettings, "aws-link") : ""]);
    off.hidden = costs.settings.security.enabled;
    refill(late, delay(costs, ctx.canChange() && toSettings));
    late.hidden = !costs.settings.security.enabled || !costs.settings.enabled;
    none.textContent = costs.check ? "Nothing unusual was found." : "Not read yet.";
    none.hidden = items.length > 0;
    pager.update(items);
  }
  return { element: el("div", { className: "aws-view" }, el("section", { className: "aws-panel full" }, off, late, list, none, pager.element, looked())), tools: [only.element], show() {}, update };
}
