// The settings of a project's Control panel: the machine that hosts it, the accounts that are followed, the budget and what counts
// as unusual, how a bill is counted, and what the AI does. Alerts, reports and the panels are changed where they are shown.
import { dollars } from "./aws-cost-charts.js";
import { accountChoice, createAccounts } from "./aws-costs-accounts.js";
import { headTools } from "./aws-costs-bob.js";
import { moveHere } from "./aws-costs-move.js";
import { FROM_ZERO, grid, hint, listIn, MONEY, needed, numberIn, scheduleField, wholeTo } from "./aws-costs-fields.js";
import { count, el } from "./aws-costs-format.js";
import { card, field, input, select, switchRow, textarea } from "./automation-trigger.js";
import { makeButton, makeTwoStepButton } from "./relay-ui.js";
import { toast } from "./shell.js";

/** What a machine needs to take changes from another one. */
export const TAKES_CHANGES = "It needs this version of Joint Bob or a newer one, with “Let other people's machines create, change and run automations here” on in its Settings → Node.";

/** The field that says which machine hosts the costs, and lets the person choose another one. It is only there where there are several. */
function hostField(ctx, label, testid, words = "") {
  const machines = select(), element = field(label, machines, testid, words);
  machines.addEventListener("change", () => void ctx.choose(machines.value));
  return {
    element, machines,
    update() {
      ctx.fillMachines(machines);
      element.hidden = machines.length < 2;
    },
  };
}

/** What sets the costs up: the machine that hosts them, where there are several, and the accounts. The rest begins as most people want it, or comes along from the machine that they are on now. */
export function createStart(ctx) {
  const from = ctx.from(), { name } = ctx.machine(), host = hostField(ctx, "Host", "aws-start-machine", "The machine that reads the costs of this project. Choose one that is always on, and it goes on while yours is off. You see the costs and get the alerts here all the same.");
  const choice = from ? accountChoice(ctx, { label: `Move to ${name}`, from, take: (put) => moveHere(ctx, from, put) }) : accountChoice(ctx, { label: "Start", take: (put) => ctx.save(() => ({ accounts: put() })) });
  const [title, words] = from ? [`Move these costs to ${name}`, `${from.machine().name} reads them now. The accounts with their settings, the alerts and the planned reports move. What was read and told so far is forgotten, and so are the reports that were made.`]
    : ["Follow this project's costs", "What runs and what it costs right now, what is done in the accounts, and an alert as soon as something is unusual. Choose the accounts, of AWS or of OpenAI; more can be added and everything can be changed later."];
  function update() {
    host.update();
    choice.offer();
  }
  return { element: el("div", { className: "aws-view atab aws-settings", testid: "aws-start" }, el("section", { className: "atab-card aws-intro" }, el("h3", {}, title), hint(words), host.element, choice.element)), tools: [], offer: choice.offer, show() {}, update };
}

/** Which machine hosts the costs. Choosing another one leads to the form that moves them there (createStart). */
function hostCard(ctx) {
  const host = hostField(ctx, "Machine", "aws-host"), words = hint(), element = card("Host", "The machine that reads the accounts, keeps what was read and sends the alerts.", host.element, words);
  return {
    element,
    update() {
      host.update();
      element.hidden = host.element.hidden;
      host.machines.disabled = !ctx.canChange();
      words.textContent = ctx.canChange() ? "Every machine that has this project shows these costs, and they can be changed on each of them." : `From here you can only look, because ${ctx.machine().name} takes no changes from this machine. ${TAKES_CHANGES}`;
    },
  };
}

function limitsCard() {
  const budget = input("number", { ...MONEY, placeholder: "none" }), usd = input("number", FROM_ZERO), percent = input("number", wholeTo(10_000));
  return {
    element: card("Budget and unusual spending", "The budget is for all accounts together. Unusual is what costs this much more than in the last weeks, by both limits: a day, or a rate right now once it has really cost that much more.", grid(field("Monthly budget (USD)", budget, "aws-budget", "Empty means none."), field("Unusual from this much more a day (USD)", usd, "aws-unusual-usd"), field("And this percent more", percent, "aws-unusual-percent"))),
    fill({ monthlyBudgetUsd, anomalies }) { [budget.value, usd.value, percent.value] = [monthlyBudgetUsd ?? "", anomalies.minUsdPerDay, anomalies.minPercent]; },
    read: () => ({ monthlyBudgetUsd: numberIn(budget), anomalies: { minUsdPerDay: needed(usd), minPercent: needed(percent) } }),
  };
}

function billCard() {
  const basis = select([["unblended", "What each day cost (unblended)"], ["amortized", "Commitments spread over their days (amortized)"]]), credits = switchRow("Count credits and refunds", "Off shows what the usage costs; on shows what is left to pay.", "aws-credits", true), breakdownTags = input("text", { placeholder: "env, team" });
  return {
    element: card("How a bill is counted", "For the AWS accounts whose bill is read.", grid(field("Costs are", basis, "aws-cost-basis"), field("Also break down by these tags", breakdownTags, "aws-breakdown-tags", "Up to three.")), credits.row),
    fill(settings) { [basis.value, credits.input.checked, breakdownTags.value] = [settings.costBasis, settings.includeCredits, settings.breakdownTags.join(", ")]; },
    read: () => ({ costBasis: basis.value, includeCredits: credits.input.checked, breakdownTags: listIn(breakdownTags, 3, 128) }),
  };
}

function analysisCard(ctx) {
  const on = switchRow("Let the AI analyse the costs", "It gets the collected numbers as text and no access to the accounts. It is the model of Settings → System AI.", "aws-analysis-on", true), onAnomaly = switchRow("Also when something unusual starts", "At most once an hour.", "aws-analysis-anomaly", true);
  const schedule = scheduleField(ctx, "aws-analysis-schedule"), instructions = textarea(3), rest = el("div", { className: "atab-stack" }, schedule.element, onAnomaly.row, field("What it should pay attention to", instructions, "aws-analysis-instructions"));
  Object.assign(instructions, { maxLength: 4000, dir: "auto" });
  instructions.placeholder = "We move to Graviton this quarter. Tell me what still runs on Intel.";
  const sync = () => { rest.hidden = !on.input.checked; };
  on.input.addEventListener("change", sync);
  return {
    element: card("Analysis by the AI", "", on.row, rest),
    fill({ analysis }) { on.input.checked = analysis.enabled; onAnomaly.input.checked = analysis.onAnomaly; schedule.fill(analysis.schedule); instructions.value = analysis.instructions; sync(); },
    read: () => ({ analysis: { enabled: on.input.checked, schedule: schedule.read(), onAnomaly: onAnomaly.input.checked, instructions: instructions.value } }),
    /** The person goes on writing what the AI should pay attention to, about something it said. */
    tell({ analysis: finding, words = "" }) {
      const line = [finding && `About “${finding}”:`, words].filter(Boolean).join(" ");
      if (line) instructions.value = [instructions.value.trim(), `${line}${words ? "" : " "}`].filter(Boolean).join("\n");
      instructions.focus();
      instructions.setSelectionRange(instructions.value.length, instructions.value.length);
    },
  };
}

export function createCostSettings(ctx) {
  const host = hostCard(ctx), about = (...parts) => el("div", { className: "aws-view atab aws-settings", testid: "aws-settings" }, host.element, parts);
  // Someone who may only look sees where the costs are, and nothing to change them with.
  if (!ctx.canChange()) return { element: about(), tools: [], show() {}, update: host.update };
  const limits = limitsCard(), ai = analysisCard(ctx), cards = [limits, billCard(), ai], accounts = createAccounts(ctx), followed = card("Accounts", "As many as you want, of AWS and of OpenAI, each with an access of its own and, if you want, a kill switch.", accounts.element);
  const enabled = switchRow("Follow these costs", "Off keeps what was read and reads nothing more.", "aws-enabled"), problem = el("p", { className: "aws-error", attrs: { role: "alert" }, testid: "aws-settings-problem" }), save = makeButton("Save", "aws-settings-save", () => store(), "primary");
  const stop = makeTwoStepButton({ label: "Stop and forget everything read", armedLabel: "Forget it all?", testid: "aws-remove", onConfirm: () => ctx.remove() }), paid = hint();
  /** The settings the form was filled from, and what is in it that was not typed since. */
  let filledFrom = "", known = {};

  const read = () => ({ enabled: enabled.input.checked, ...Object.assign({}, ...cards.map((item) => item.read())) });
  /** What was changed in the form, as it is read now. */
  const changesIn = (form) => Object.fromEntries(Object.entries(form).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(known[key])));
  /** Whether something is typed but not saved. A form that cannot be read yet is being filled in. */
  const unsaved = () => { try { return Object.keys(changesIn(read())).length > 0; } catch { return true; } };
  function fill(settings) {
    enabled.input.checked = settings.enabled;
    for (const item of cards) item.fill(settings);
    filledFrom = JSON.stringify(settings);
    problem.textContent = "";
    try { known = read(); } catch { known = {}; }
  }

  async function store() {
    let next;
    try { next = read(); } catch (error) { problem.textContent = error.message; return; }
    problem.textContent = "";
    save.disabled = true;
    // Only what was changed here: the rest can have been changed elsewhere since.
    const changes = changesIn(next), saved = await ctx.save(() => changes);
    save.disabled = false;
    if (!saved) return;
    known = next;
    update();
    toast("Settings saved");
  }

  function update() {
    host.update();
    const { settings, paid: spent } = ctx.costs();
    if (JSON.stringify(settings) !== filledFrom && (!filledFrom || !unsaved())) fill(settings);
    accounts.update();
    paid.textContent = `Reading them cost ${dollars(spent.usd)} this month: ${count(spent.costExplorer, "request")} to Cost Explorer and ${count(spent.metrics, "CloudWatch metric")}.`;
  }

  /** Alerts and reports have a view of their own, and the accounts come along with everything. */
  const facts = () => { const { accounts: _accounts, rules, reports, widgets, ...rest } = ctx.costs().settings; return rest; };
  const parts = { budget: limits.element, accounts: followed };
  /** `place` is what another view or Bob points at: one of these parts, the id of an account whose editor is wanted, or what the AI should make of something. */
  function show(place) {
    if (place) requestAnimationFrame(() => {
      const isAccount = typeof place === "string" && !parts[place];
      if (isAccount) accounts.edit(place);
      else if (!parts[place]) ai.tell(place);
      (parts[place] ?? (isAccount ? followed : ai.element)).scrollIntoView({ block: "start" });
    });
  }
  return {
    element: about(el("section", { className: "atab-card" }, enabled.row, paid), followed, cards.map((item) => item.element),
      el("section", { className: "atab-card" }, el("div", { className: "aws-actions" }, stop)), el("div", { className: "aws-save" }, problem, save)),
    tools: headTools(ctx, { title: "the settings of these costs", accounts: [], about: facts }), offer: accounts.offer, show, update,
  };
}
