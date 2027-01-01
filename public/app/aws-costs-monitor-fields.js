// What the form of an alert has for a monitor: the type of resource, what counts as a problem with it, each as a sentence with its
// numbers in it, and a button that looks right now. And the words for what a monitor watches, which stand below it in the list.
import { field, input, select } from "./automation-trigger.js";
import { needed } from "./aws-costs-fields.js";
import { accountName, capital, count, el } from "./aws-costs-format.js";
import { filled, manyOf, MONITORS, monitorOf, numbersOf } from "./aws-costs-monitors.js";
import { makeButton } from "./relay-ui.js";

/** What the types are called where each stands by itself: "Load balancers". */
export const typeName = (type) => capital(manyOf(type));

// ---- what is watched, and what counts as a problem ----

/** The same limits as the server has (src/aws-costs/config.ts). */
const LIMITS = { limit: { min: 0, max: 1_000_000_000_000, step: "any", inputMode: "decimal" }, minutes: { min: 1, max: 1440, step: 1, inputMode: "numeric" } };

/** One thing to look for: its box, and its sentence with a field for each number in it. `chosen` are the numbers, when it is looked for. */
function lineOf(id, check, chosen) {
  const { says, note } = check, numbers = numbersOf(check, chosen ?? {}), box = el("input", { type: "checkbox", id: `awsLook-${id}`, value: id, checked: chosen !== undefined, testid: `aws-look-${id}` });
  const numberField = (name) => el("input", { type: "number", name, ...LIMITS[name], value: numbers[name], testid: `aws-look-${id}-${name}`, attrs: { "aria-label": filled(says, { ...numbers, [name]: "…" }) } });
  // Every other part is the name of a number.
  const sentence = says.split(/\{(\w+)\}/).map((part, index) => index % 2 ? numberField(part) : part && el("label", { htmlFor: box.id }, index ? part : capital(part)));
  return el("div", { className: "aws-look" }, box, el("span", {}, sentence, note && el("small", {}, note)));
}
const typeIn = (control) => control.querySelector("select"), boxIn = (line) => line.querySelector('input[type="checkbox"]');

/** It is about two parts of the condition: `type` and `checks`. */
export const watched = {
  whole: true, several: true,
  make() {
    const type = select(Object.keys(MONITORS).map((id) => [id, typeName(id)])), control = el("div", { className: "aws-watched" }, field("Watch", type, "aws-rule-type"), el("fieldset", { className: "aws-fieldset", testid: "aws-looks" }));
    type.addEventListener("change", () => watched.fill(control, monitorOf(type.value)));
    return control;
  },
  fill(control, { type, checks }) {
    typeIn(control).value = type;
    control.querySelector("fieldset").replaceChildren(el("legend", {}, "What counts as a problem"), ...Object.entries(MONITORS[type].checks).map(([id, check]) => lineOf(id, check, checks[id])));
  },
  read(control) {
    const lines = [...control.querySelectorAll(".aws-look")].filter((line) => boxIn(line).checked), numbersIn = (line) => [...line.querySelectorAll('input[type="number"]')].map((number) => [number.name, needed(number)]);
    if (!lines.length) throw new Error("Choose at least one thing that counts as a problem");
    return { type: typeIn(control).value, checks: Object.fromEntries(lines.map((line) => [boxIn(line).value, Object.fromEntries(numbersIn(line))])) };
  },
};

// ---- what a monitor watches ----

/** A list has the first names. */
const NAMED = 10;
/** "Watches 2 EKS clusters: prod and staging." */
function watchedWords({ type, metric, by }, { count: number, names }) {
  if (!number) return `${type ? `No ${MONITORS[type].one} was found` : "CloudWatch has no such metric with these dimensions"}, so there is nothing to watch yet. It begins by itself as soon as there is one.`;
  const shown = names.slice(0, NAMED), list = new Intl.ListFormat("en").format([...shown, ...(number > shown.length ? [`${number - shown.length} more`] : [])]);
  return type ? `Watches ${count(number, MONITORS[type].one)}: ${list}.` : `Watches ${metric}${by.length ? ` of ${list}` : ""}.`;
}

/** What a monitor that is on watches, and how that is. A machine with an earlier version has no monitors. */
export function sightWords({ monitors = {} }, { id, enabled, condition }) {
  const sight = monitors[id];
  if (!enabled || sight === undefined) return "";
  if (!sight) return "It has not looked yet.";
  return `${watchedWords(condition, sight)}${sight.count ? ` ${sight.problems ? `${count(sight.problems, "problem")} now.` : "Nothing is wrong now."}` : ""}`;
}

// ---- a look right now ----

/** What a look found in one account. */
function lookResult(condition, { account, error, problems, ...sight }) {
  const isKnown = sight.count > 0 || !error, isWell = sight.count > 0 && !problems.length && !error;
  return el("div", {}, accountName(account) && el("strong", { dir: "auto" }, accountName(account)), isKnown && el("p", {}, `${watchedWords(condition, sight)}${isWell ? " Nothing is wrong right now." : ""}`),
    problems.map(({ title, text }) => el("div", {}, el("p", { className: "aws-problem" }, title), text && el("small", {}, text))), error && el("p", { className: "aws-error" }, error));
}

/** Has the machine look right away with what is in the form, before it is saved. `read()` is the whole alert, and throws what is wrong in it. */
export function lookNow(ctx, read) {
  const outcome = el("div", { className: "aws-look-outcome", testid: "aws-rule-look-outcome", attrs: { role: "status" } });
  const button = makeButton("Look now", "aws-rule-look", async () => {
    let rule;
    try { rule = read(); } catch (error) { outcome.replaceChildren(error.message); return; }
    button.disabled = true;
    outcome.replaceChildren("Looking…");
    const found = await ctx.ask("look", { rule }) ?? [];
    button.disabled = false;
    outcome.replaceChildren(...found.map((look) => lookResult(rule.condition, look)), ...(found.some(({ problems }) => problems.length) ? [el("small", {}, "You are told of it once it has lasted as long as you say above.")] : []));
  });
  return el("div", { className: "aws-looking" }, button, outcome);
}
