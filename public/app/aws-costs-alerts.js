// Alerts about a project's AWS costs: the ones a person set up, with an editor for each kind of condition, and the ones that
// were raised.
import { SUSPICIONS } from "./aws-costs-advice.js";
import { askablePanel, itemTools, rulesFacts, ruleSubject } from "./aws-costs-bob.js";
import { EVENTS, isKnownEvent } from "./aws-costs-events.js";
import { accountsField, channelsField, checklist, createEditList, FROM_ZERO, listIn, MONEY, needed, numberIn, tick, ticked, wholeTo, wordsBox } from "./aws-costs-fields.js";
import { el, nothing, ruleLines, ruleWords } from "./aws-costs-format.js";
import { lookNow, sightWords, typeName, watched } from "./aws-costs-monitor-fields.js";
import { isMonitor, monitorOf } from "./aws-costs-monitors.js";
import { alertItem, alertsFacts } from "./aws-costs-panels.js";
import { createEvents, suppressedBy, withoutSuppressed } from "./aws-costs-tune.js";
import { field, input, select, switchRow, textarea } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

// ---- fields of a condition: each has its control, and how it is filled and read ----

const put = (control, value) => { control.value = value ?? ""; };
/** `read` is `numberIn` for a number that may be left out. */
const number = (limits, hint, read = needed) => ({ make: () => input("number", { ...limits, inputMode: limits.step === "any" ? "decimal" : "numeric" }), fill: put, read, hint });
const text = (hint, placeholder = "") => ({ make: () => input("text", { maxLength: 200, placeholder }), fill: put, read: (control) => control.value.trim(), hint });
const service = { ...text("Part of its name. Empty means everything."), make: () => { const control = input("text", { maxLength: 200, placeholder: "Amazon Bedrock" }); control.setAttribute("list", "awsCostServices"); return control; } };
/** The most events one alert can wait for. */
const MOST_EVENTS = 40;
const others = (control) => control.querySelector('[data-testid="aws-rule-names"]');
/** What is done in the accounts: chosen from what people commonly want to hear about, or as CloudTrail and OpenAI's audit log call it. A group is open when something in it is chosen. */
const events = {
  whole: true,
  make: () => el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "What happens"), EVENTS.map(([group, list], index) => el("details", { className: "aws-event-group" }, el("summary", { testid: `aws-events-${index}` }, group), checklist(group, "aws-event", list))),
    field("Anything else", input("text", { placeholder: "states:CreateStateMachine, DeleteTable" }), "aws-rule-names", "As CloudTrail or OpenAI's audit log calls it: the service and what is done, or a part of it. Commas separate several.")),
  fill(control, value = []) {
    tick(control, value);
    for (const group of control.querySelectorAll("details")) group.open = ticked(group).length > 0;
    others(control).value = value.filter((name) => !isKnownEvent(name)).join(", ");
  },
  read(control) {
    const chosen = [...ticked(control), ...listIn(others(control), MOST_EVENTS, 100)];
    if (!chosen.length) throw new Error("Choose what has to happen");
    if (chosen.length > MOST_EVENTS) throw new Error(`One alert waits for up to ${MOST_EVENTS} of them. Add another alert for the rest.`);
    return chosen;
  },
};
const words = { make: () => Object.assign(textarea(3), { maxLength: 1000, dir: "auto" }), fill: put, hint: "The AI answers it each time it analyses the costs. Ask something with a yes or a no.", read(control) {
  const question = control.value.trim();
  if (question.length < 5) throw new Error("Write out the question");
  return question;
} };
const period = { make: () => select([["day", "A day"], ["week", "A week"], ["month", "A month"]]), fill: (control, value) => { control.value = value ?? "day"; }, read: (control) => control.value };

/** Which of them a monitor watches. */
const names = { ...text("Parts of their names, or of what AWS calls them. Commas separate several. Empty means all of them.", "prod"), fill: (control, value = []) => { control.value = value.join(", "); }, read: (control) => listIn(control, 50, 200) };
const NAMES = ["names", "Only these", names];
/** A name of CloudWatch's, which has to be there. */
const metricName = (hint, placeholder) => ({ ...text(hint, placeholder), read: (control) => needed(control, ({ value }) => value.trim()) });
const dimensions = { ...text("All that the metric is published with. Commas separate several. Each of their values is watched by itself. Empty when it has none.", "QueueName"), fill: names.fill, read: (control) => listIn(control, 10, 255) };
const statistic = { make: () => select([["Average", "The average"], ["Maximum", "The highest value"], ["Minimum", "The lowest value"], ["Sum", "The sum"]]), fill: put, read: (control) => control.value, hint: "Of every five minutes, one after the other. The sum is of all the minutes together." };
const direction = { make: () => select([["above", "Is above the limit"], ["below", "Is below the limit"]]), fill: (control, isAbove) => { control.value = isAbove ? "above" : "below"; }, read: (control) => control.value === "above" };

/** What an alert leaves out. A machine with an earlier version does not know it, so it is only there when something is. */
const except = { ...text("Parts of the names of people, resources, services or regions, or an address. Commas separate several.", "github-runner"), fill: (control, value = []) => { control.value = value.join(", "); }, read(control) {
  const parts = listIn(control, 50, 200);
  if (parts.some((part) => part.length < 2)) throw new Error("“Suppress” takes at least two letters of each");
  return parts.length ? parts : undefined;
} };
const NOT_FOR = ["except", "Suppress", except];

const severity = { make: () => select([["low", "Everything"], ["medium", "What is worth a look"], ["high", "Only what is serious"]]), fill: put, read: (control) => control.value };
/** It has a heading of its own. */
const kinds = { whole: true, make: () => checklist("Of these kinds (none chosen means all)", "aws-rule-suspicion", Object.entries(SUSPICIONS)), fill: tick, read: ticked };

/** What can be waited for: its name in the list, and its fields as `[key, label, field]`. */
const CONDITIONS = {
  spend: ["Spending reaches an amount", [["period", "In", period], ["usd", "Amount (USD)", number(MONEY)], ["service", "Service", service]]],
  forecast: ["The month is heading over a limit", [["percentOfBudget", "Percent of the monthly budget", number(wholeTo(1000), "Leave it empty to use an amount instead.", numberIn)], ["usd", "Or an amount (USD)", number(MONEY, "", numberIn)]]],
  rate: ["The cost right now is high", [["usdPerHour", "USD an hour", number(MONEY)], ["service", "Service", service]]],
  spike: ["The cost right now jumps", [["usdPerHour", "By at least (USD an hour)", number(MONEY)], ["percent", "And by at least this percent", number(wholeTo(10_000))], ["minutes", "Within this many minutes", number({ min: 5, max: 1440, step: 1 })], NOT_FOR]],
  increase: ["A day costs more than the week before it", [["percent", "At least this percent more", number(wholeTo(10_000))], ["minUsd", "And at least this much more (USD)", number(FROM_ZERO)], ["service", "Service", service]]],
  anomaly: ["Spending is unusual", [["minUsd", "Once it has cost this much more than usual (USD)", number(FROM_ZERO, "What it really cost, however high it is right now. What counts as unusual is in Settings.")], NOT_FOR]],
  suspicion: ["Something looks suspicious", [["severity", "Tell me", severity], NOT_FOR, ["kinds", "", kinds]]],
  resource: ["Something new runs", [["text", "That matches", text("Part of its name, type, service or region. Empty means anything.", "g5")], ["minUsdPerHour", "For at least (USD an hour)", number(FROM_ZERO)], NOT_FOR]],
  event: ["Someone does something", [["names", "", events], ["actor", "By", text("Part of the user's or the role's name. Empty means anyone.")], NOT_FOR]],
  health: ["A resource has a problem", [["", "", watched], NAMES, NOT_FOR]],
  metric: ["A metric of CloudWatch passes a limit", [["namespace", "Namespace", metricName("AWS's own begin with AWS/.", "AWS/SQS")], ["metric", "Metric", metricName("", "NumberOfMessagesSent")], ["by", "Dimensions", dimensions], ["stat", "What counts", statistic], ["above", "When it", direction],
    ["limit", "The limit", number({ min: -1_000_000_000_000, max: 1_000_000_000_000_000, step: "any" })], ["minutes", "For so many minutes", number({ min: 5, max: 1440, step: 1 })], NAMES, NOT_FOR]],
  question: ["The AI answers yes to a question", [["text", "Question", words]]],
};
const START = { spend: { usd: 100 }, forecast: { percentOfBudget: 100 }, rate: { usdPerHour: 5 }, spike: { usdPerHour: 1, percent: 20, minutes: 15 }, increase: { percent: 50, minUsd: 10 }, anomaly: { minUsd: 5 }, suspicion: { severity: "medium", kinds: [] }, resource: { minUsdPerHour: 1 }, event: {}, health: monitorOf("eks"), metric: { stat: "Average", above: true, minutes: 15 }, question: {} };

/** The condition of an alert: its kind, and the fields that kind has. `look` is what a monitor has besides. */
function conditionField(look) {
  const kind = select(Object.entries(CONDITIONS).map(([value, [label]]) => [value, label])), box = el("div", { className: "atab-grid" });
  let controls = [];
  function fill(condition) {
    kind.value = condition.kind;
    controls = CONDITIONS[condition.kind][1].map(([key, label, type]) => ({ key, label, type, control: type.make() }));
    for (const { key, type, control } of controls) type.fill(control, type.several ? condition : condition[key]);
    look.hidden = !isMonitor({ condition });
    box.replaceChildren(...controls.map(({ key, label, type, control }) => type.whole ? control : field(label, control, `aws-rule-${key}`, type.hint)));
  }
  kind.addEventListener("change", () => fill({ kind: kind.value, ...START[kind.value] }));
  function read() {
    const found = Object.assign({}, ...controls.map(({ key, type, control }) => type.several ? type.read(control) : { [key]: type.read(control) }));
    if (kind.value === "forecast" && found.usd === null && found.percentOfBudget === null) throw new Error("Enter a percent of the budget or an amount");
    return { kind: kind.value, ...found };
  }
  /** A monitor needs no name: it is called like what it watches. */
  const called = () => kind.value === "health" ? typeName(box.querySelector("select").value) : "";
  return { element: el("div", { className: "atab-stack" }, field("Tell me when", kind, "aws-rule-kind"), box, look), fill, read, called };
}

const OUTCOMES = { sent: "sent", failed: "failed", uncertain: "may not have arrived" };
const CHANNELS = { inApp: "Joint Bob", push: "Push", ntfy: "ntfy", telegram: "Telegram" };
/** "Joint Bob: sent · Push: failed (No device is set to get this project's notifications)". */
const deliveryWords = (deliveries) => deliveries.map(({ channel, status, error }) => `${CHANNELS[channel]}: ${OUTCOMES[status]}${error ? ` (${error})` : ""}`).join(" · ");

function ruleEditor(ctx, rule) {
  const name = input("text", { maxLength: 120, value: rule.name, dir: "auto" }), condition = conditionField(lookNow(ctx, () => read())), channels = channelsField(ctx, "aws-rule"), about = accountsField(ctx, "aws-rule", rule.accounts), repeat = input("number", { ...wholeTo(720), value: rule.repeatHours ?? "", placeholder: "once" });
  const outcome = el("small", { attrs: { role: "status" }, testid: "aws-rule-test-outcome" });
  const test = makeButton("Send a test", "aws-rule-test", async () => {
    let chosen;
    try { chosen = channels.read(); } catch (error) { outcome.textContent = error.message; return; }
    test.disabled = true;
    const deliveries = await ctx.ask("test-alert", { channels: chosen });
    test.disabled = false;
    outcome.textContent = deliveries ? deliveryWords(deliveries) || "No channel is chosen." : "";
  });
  const isSaved = ctx.costs().settings.rules.some(({ id }) => id === rule.id), on = switchRow("This alert is on", "", "aws-rule-on", true);
  const callIt = () => { name.placeholder = condition.called(); };
  condition.element.addEventListener("change", callIt);
  /** What the words of a new alert say, and all that can be changed about one that is there. */
  function fillNew(draft) {
    name.value = draft.name;
    repeat.value = draft.repeatHours ?? "";
    condition.fill(draft.condition);
    callIt();
  }
  function fill(draft) {
    fillNew(draft);
    on.input.checked = draft.enabled;
    about.fill(draft.accounts);
    channels.fill(draft.channels);
  }
  function read() {
    const called = name.value.trim() || condition.called();
    if (!called) throw new Error("Give the alert a name");
    return { name: called, enabled: on.input.checked, accounts: about.read(), condition: condition.read(), channels: channels.read(), repeatHours: numberIn(repeat) };
  }
  fill(rule);
  /** Whether words change an alert, or describe a new one; and what the person looks at while they say them. */
  let isAlert = isSaved, issue = "";
  const [label, action, placeholder] = isSaved ? ["What should change, in your own words", "Change it", "Not for the CI runners, and only from 2 dollars an hour"] : ["In your own words", "Fill in", "Tell me when Bedrock costs more than 20 dollars a day"];
  const described = wordsBox(ctx, { what: "rule", testid: "aws-rule-draft", label, action, placeholder, more: () => ({ ...(isAlert ? { rule: read() } : {}), ...(issue ? { issue } : {}) }), take(draft) {
    (isAlert ? fill : fillNew)(draft);
    isAlert = true;
    return `Now: ${ruleWords(draft)}`;
  } });
  return {
    element: el("div", { className: "atab-stack" }, described.element, isSaved && on.row, field("Name", name, "aws-rule-name"), condition.element, about.element,
      el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "Where to"), channels.element, el("div", { className: "aws-actions" }, test, outcome)),
      field("Say it again every … hours while it goes on", repeat, "aws-rule-repeat", "Empty means once. When it stops and starts again, that is a new alert.")),
    read() {
      if (described.isUnread()) throw new Error(`What you wrote is not in the alert yet. Press “${action}” first.`);
      return read();
    },
    /** What the person looks at, the alert as they changed it there, and what they want changed when they said it to Bob. */
    tell(hint) {
      if (hint.draft) fill(hint.draft);
      issue = hint.issue ?? "";
      described.say(hint.words, issue && `“This” is: ${issue.split("\n")[0]}`);
    },
  };
}

const CHANNELS_AT_FIRST = { inApp: true, push: true, ntfy: null, telegram: null };
const newRule = (name, condition) => ({ id: crypto.randomUUID(), name, enabled: true, accounts: [], condition, channels: CHANNELS_AT_FIRST, repeatHours: null });

/** How many of the raised alerts show at a time. */
const RAISED_SHOWN = 10;

export function createAlerts(ctx) {
  const services = el("datalist", { id: "awsCostServices" }), none = nothing("No alert was raised yet.");
  /** The alert the left bar led to, marked for as long as the page shows it. */
  let pointed = null;
  const raised = createEvents(ctx, { testid: "aws-alerts", size: RAISED_SHOWN, draw(here, alert) {
    const item = alertItem(here, alert, alert.deliveries.length ? [el("small", {}, deliveryWords(alert.deliveries))] : []);
    item.classList.toggle("pointed", alert.id === pointed);
    return item;
  } });
  function showRaised(id) {
    const index = ctx.costs().alerts.findIndex((alert) => alert.id === id);
    if (index < 0) return;
    pointed = id;
    raised.to(index);
    raised.list.querySelector(".pointed").scrollIntoView({ block: "center" });
  }
  const needsBudget = ({ condition }) => condition.kind === "forecast" && condition.usd === null && ctx.costs().settings.monthlyBudgetUsd === null;
  const rules = createEditList({
    testid: "aws-rules", empty: "No alert is set up.",
    adds: [["Add an alert", "aws-rules-add", () => newRule("", { kind: "spend", period: "day", ...START.spend })], ["Add a monitor", "aws-rules-add-monitor", () => newRule("", START.health)], ["Choose events to watch", "aws-rules-add-events", () => newRule("What is done", { kind: "event", actor: "" })]],
    describe: (rule) => ({ lines: [...ruleLines(withoutSuppressed(rule)), sightWords(ctx.costs(), rule), suppressedBy(ctx, rule)], problem: needsBudget(rule) && "It waits for a monthly budget, which is in Settings." }),
    createEditor: (rule) => ruleEditor(ctx, rule), tools: (rule) => itemTools(ctx, { ...ruleSubject(ctx.costs(), rule), pencil: false }), save: (edit) => ctx.save(({ rules: now }) => ({ rules: edit(now) })),
  });
  return {
    element: el("div", { className: "aws-view aws-columns" }, services, askablePanel(ctx, "Your alerts", { title: "the alerts that are set up", about: () => rulesFacts(ctx.costs()) }, rules.element), askablePanel(ctx, "Raised", { title: "the alerts that were raised", about: () => alertsFacts(ctx.costs()) }, raised.list, none, raised.pager)),
    tools: [],
    /** `place` is what another view or Bob points at: an alert by its id as `rule`, or the `kind` of a new one; what the person looks at (`issue`), the alert as they changed it there (`draft`), and what they want in their `words`. The left bar points at one that was `raised`. */
    show(place) {
      if (place?.raised) { requestAnimationFrame(() => showRaised(place.raised)); return; }
      if (place) requestAnimationFrame(() => rules.edit(place.rule ?? newRule("", { kind: place.kind, ...START[place.kind] }), place));
    },
    update() {
      const { settings, services: { rows }, alerts } = ctx.costs();
      services.replaceChildren(...rows.map((row) => new Option(row.name)));
      rules.update(settings.rules, ctx.canChange());
      none.hidden = alerts.length > 0;
      raised.update(alerts);
    },
  };
}
