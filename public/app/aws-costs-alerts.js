// Alerts about a project's AWS costs: the ones a person set up, with an editor for each kind of condition, and the ones that
// were raised.
import { channelsField, createEditList, FROM_ZERO, listIn, MONEY, needed, numberIn, wholeTo, wordsBox } from "./aws-costs-fields.js";
import { channelWords, conditionWords, createPager, el, nothing, refill, SUSPICIONS } from "./aws-costs-format.js";
import { alertItem } from "./aws-costs-panels.js";
import { field, input, select, textarea } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

// ---- fields of a condition: each has its control, and how it is filled and read ----

const put = (control, value) => { control.value = value ?? ""; };
/** `read` is `numberIn` for a number that may be left out. */
const number = (limits, hint, read = needed) => ({ make: () => input("number", { ...limits, inputMode: limits.step === "any" ? "decimal" : "numeric" }), fill: put, read, hint });
const text = (hint, placeholder = "") => ({ make: () => input("text", { maxLength: 200, placeholder }), fill: put, read: (control) => control.value.trim(), hint });
const service = { ...text("Part of its name. Empty means everything."), make: () => { const control = input("text", { maxLength: 200, placeholder: "Amazon Bedrock" }); control.setAttribute("list", "awsCostServices"); return control; } };
const names = { ...text("As CloudTrail calls it, or a part of it. Commas separate several.", "RunInstances, CreateDBInstance"), fill: (control, value) => { control.value = (value ?? []).join(", "); }, read: (control) => needed(control, () => listIn(control, 40, 100)) };
const words = { make: () => Object.assign(textarea(3), { maxLength: 1000, dir: "auto" }), fill: put, hint: "The AI answers it each time it analyses the costs. Ask something with a yes or a no.", read(control) {
  const question = control.value.trim();
  if (question.length < 5) throw new Error("Write out the question");
  return question;
} };
const period = { make: () => select([["day", "A day"], ["week", "A week"], ["month", "A month"]]), fill: (control, value) => { control.value = value ?? "day"; }, read: (control) => control.value };

const severity = { make: () => select([["low", "Everything"], ["medium", "What is worth a look"], ["high", "Only what is serious"]]), fill: put, read: (control) => control.value };
const boxes = (control) => [...control.querySelectorAll("input")];
/** Several of a few. It has a heading of its own. */
const kinds = {
  whole: true, make: () => el("fieldset", { className: "aws-fieldset aws-sections" }, el("legend", {}, "Of these kinds (none chosen means all)"), Object.entries(SUSPICIONS).map(([kind, label]) => el("label", {}, el("input", { type: "checkbox", value: kind, testid: `aws-rule-suspicion-${kind}` }), label))),
  fill: (control, value) => { for (const box of boxes(control)) box.checked = value.includes(box.value); }, read: (control) => boxes(control).filter((box) => box.checked).map((box) => box.value),
};

/** What can be waited for: its name in the list, and its fields as `[key, label, field]`. */
const CONDITIONS = {
  spend: ["Spending reaches an amount", [["period", "In", period], ["usd", "Amount (USD)", number(MONEY)], ["service", "Service", service]]],
  forecast: ["The month is heading over a limit", [["percentOfBudget", "Percent of the monthly budget", number(wholeTo(1000), "Leave it empty to use an amount instead.", numberIn)], ["usd", "Or an amount (USD)", number(MONEY, "", numberIn)]]],
  rate: ["The cost right now is high", [["usdPerHour", "USD an hour", number(MONEY)], ["service", "Service", service]]],
  increase: ["A day costs more than the week before it", [["percent", "At least this percent more", number(wholeTo(10_000))], ["minUsd", "And at least this much more (USD)", number(FROM_ZERO)], ["service", "Service", service]]],
  anomaly: ["Spending is unusual", [["minUsd", "At least this much more than usual (USD)", number(FROM_ZERO, "What counts as unusual is in Settings.")]]],
  suspicion: ["Something looks suspicious", [["severity", "Tell me", severity], ["kinds", "", kinds]]],
  resource: ["Something new runs", [["text", "That matches", text("Part of its name, type, service or region. Empty means anything.", "g5")], ["minUsdPerHour", "For at least (USD an hour)", number(FROM_ZERO)]]],
  event: ["Someone changes something in AWS", [["names", "What happens", names], ["actor", "By", text("Part of the user's or the role's name. Empty means anyone.")]]],
  question: ["The AI answers yes to a question", [["text", "Question", words]]],
};
const START = { spend: { usd: 100 }, forecast: { percentOfBudget: 100 }, rate: { usdPerHour: 5 }, increase: { percent: 50, minUsd: 10 }, anomaly: { minUsd: 5 }, suspicion: { severity: "medium", kinds: [] }, resource: { minUsdPerHour: 1 }, event: {}, question: {} };

/** The condition of an alert: its kind, and the fields that kind has. */
function conditionField() {
  const kind = select(Object.entries(CONDITIONS).map(([value, [label]]) => [value, label])), box = el("div", { className: "atab-grid" });
  let controls = [];
  function fill(condition) {
    kind.value = condition.kind;
    controls = CONDITIONS[condition.kind][1].map(([key, label, type]) => ({ key, label, type, control: type.make() }));
    for (const { key, type, control } of controls) type.fill(control, condition[key]);
    box.replaceChildren(...controls.map(({ key, label, type, control }) => type.whole ? control : field(label, control, `aws-rule-${key}`, type.hint)));
  }
  kind.addEventListener("change", () => fill({ kind: kind.value, ...START[kind.value] }));
  function read() {
    const found = Object.fromEntries(controls.map(({ key, type, control }) => [key, type.read(control)]));
    if (kind.value === "forecast" && found.usd === null && found.percentOfBudget === null) throw new Error("Enter a percent of the budget or an amount");
    return { kind: kind.value, ...found };
  }
  return { element: el("div", { className: "atab-stack" }, field("Tell me when", kind, "aws-rule-kind"), box), fill, read };
}

const OUTCOMES = { sent: "sent", failed: "failed", uncertain: "may not have arrived" };
const CHANNELS = { inApp: "Joint Bob", push: "Push", ntfy: "ntfy", telegram: "Telegram" };
/** "Joint Bob: sent · Push: failed (No device is set to get this project's notifications)". */
const deliveryWords = (deliveries) => deliveries.map(({ channel, status, error }) => `${CHANNELS[channel]}: ${OUTCOMES[status]}${error ? ` (${error})` : ""}`).join(" · ");

function ruleEditor(ctx, rule) {
  const name = input("text", { maxLength: 120, value: rule.name, dir: "auto" }), condition = conditionField(), channels = channelsField(ctx, "aws-rule"), repeat = input("number", { ...wholeTo(720), value: rule.repeatHours ?? "", placeholder: "once" });
  const outcome = el("small", { attrs: { role: "status" }, testid: "aws-rule-test-outcome" });
  const test = makeButton("Send a test", "aws-rule-test", async () => {
    let chosen;
    try { chosen = channels.read(); } catch (error) { outcome.textContent = error.message; return; }
    test.disabled = true;
    const deliveries = await ctx.ask("test-alert", { channels: chosen });
    test.disabled = false;
    outcome.textContent = deliveries ? deliveryWords(deliveries) || "No channel is chosen." : "";
  });
  condition.fill(rule.condition);
  channels.fill(rule.channels);
  const described = wordsBox(ctx, "rule", "aws-rule-draft", "Tell me when Bedrock costs more than 20 dollars a day", (draft) => {
    name.value = draft.name;
    repeat.value = draft.repeatHours ?? "";
    condition.fill(draft.condition);
  });
  return {
    element: el("div", { className: "atab-stack" }, described, field("Name", name, "aws-rule-name"), condition.element,
      el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "Where to"), channels.element, el("div", { className: "aws-actions" }, test, outcome)),
      field("Say it again every … hours while it goes on", repeat, "aws-rule-repeat", "Empty means once. When it stops and starts again, that is a new alert.")),
    read() {
      if (!name.value.trim()) throw new Error("Give the alert a name");
      return { name: name.value.trim(), condition: condition.read(), channels: channels.read(), repeatHours: numberIn(repeat) };
    },
  };
}

const CHANNELS_AT_FIRST = { inApp: true, push: true, ntfy: null, telegram: null };

export function createAlerts(ctx) {
  const services = el("datalist", { id: "awsCostServices" }), raised = el("ul", { className: "aws-events", testid: "aws-alerts" }), none = nothing("No alert was raised yet.");
  const pager = createPager(10, "aws-alerts-pager", (items) => refill(raised, items.map((alert) => {
    const item = alertItem(alert);
    if (alert.deliveries.length) item.lastElementChild.append(el("small", {}, deliveryWords(alert.deliveries)));
    return item;
  })));
  const needsBudget = ({ condition }) => condition.kind === "forecast" && condition.usd === null && ctx.costs().settings.monthlyBudgetUsd === null;
  const rules = createEditList({
    testid: "aws-rules", addLabel: "Add an alert", empty: "No alert is set up.",
    make: () => ({ id: crypto.randomUUID(), name: "", enabled: true, condition: { kind: "spend", period: "day", ...START.spend }, channels: CHANNELS_AT_FIRST, repeatHours: null }),
    describe: (rule) => ({ lines: [`${conditionWords(rule.condition)}.`, rule.channels && `Tells you ${channelWords(rule.channels)}${rule.repeatHours ? `, again every ${rule.repeatHours}\u00a0h` : ""}.`], problem: needsBudget(rule) && "It waits for a monthly budget, which is in Settings." }),
    createEditor: (rule) => ruleEditor(ctx, rule), save: (edit) => ctx.save(({ rules: now }) => ({ rules: edit(now) })),
  });
  return {
    element: el("div", { className: "aws-view aws-columns" }, services, el("section", { className: "aws-panel" }, el("header", {}, el("h3", {}, "Your alerts")), rules.element), el("section", { className: "aws-panel" }, el("header", {}, el("h3", {}, "Raised")), raised, none, pager.element)),
    tools: [], show() {},
    update() {
      const { settings, services: { rows }, alerts } = ctx.costs();
      services.replaceChildren(...rows.map((row) => new Option(row.name)));
      rules.update(settings.rules, ctx.canChange());
      none.hidden = alerts.length > 0;
      pager.update(alerts);
    },
  };
}
