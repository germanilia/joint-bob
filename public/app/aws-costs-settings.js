// How a project's AWS costs are read: with which credentials, when, of what, against which budget, what counts as unusual, and
// what the AI does. The same form sets the costs up. Alerts, reports and the panels are changed where they are shown.
import { dollars } from "./aws-cost-charts.js";
import { FROM_ZERO, listIn, MONEY, needed, numberIn, partsOf, scheduleField, wholeTo } from "./aws-costs-fields.js";
import { count, el, SOURCE_NAMES } from "./aws-costs-format.js";
import { stateIcon } from "./aws-costs-panels.js";
import { card, field, input, segmented, select, switchRow, textarea } from "./automation-trigger.js";
import { copyText, makeButton, makeTwoStepButton } from "./relay-ui.js";
import { openSecretScope } from "./secrets.js";
import { toast } from "./shell.js";

const grid = (...children) => el("div", { className: "atab-grid" }, children);
/** One field that needs less than the whole width. */
const short = (part) => el("div", { className: "aws-short" }, part);
const hint = (...children) => el("p", { className: "atab-hint" }, children);

// ---- credentials ----

function accessResults({ account, region, sources }) {
  return [el("p", { className: "aws-state" }, stateIcon("good"), `AWS account ${account.id}, as ${account.arn}`),
    el("ul", { className: "aws-checks" }, Object.entries(sources).map(([source, error]) => el("li", {}, stateIcon(error ? "critical" : "good"), el("span", {}, SOURCE_NAMES[source], error && el("small", {}, error))))),
    hint(`Resources, usage and activity were tried in ${region}.`)];
}

function policyPart(policy, testid, title, words) {
  const text = JSON.stringify(policy, null, 2);
  return el("details", { className: "aws-policy" }, el("summary", { testid }, title), hint(words), el("pre", {}, text), makeButton("Copy the policy", `${testid}-copy`, () => copyText(text, "Policy copied")));
}
const readingPolicy = ({ policy }) => policyPart(policy, "aws-policy", "The permissions it needs", "An IAM policy for the user or the role. It only reads: costs, activity, and what runs. Parts you leave out are marked on the page and the rest still works.");
const instantPolicy = ({ instantPolicy: policy }) => policyPart(policy, "aws-instant-policy", "The permissions this needs as well", "A second IAM policy for the user or the role. It can only make, use and delete what is named joint-bob-events-….");

/** `region` answers the region an access test asks about, or null to leave it to the test. */
function accessCard(ctx, region) {
  const account = select(), profile = input("text", { maxLength: 64, placeholder: "default" }), results = el("div", { className: "aws-access", attrs: { role: "status" }, testid: "aws-access" });
  const kind = segmented("aws-credentials", [["account", "Access key from Secrets"], ["instance-role", "Role of the machine"], ["profile", "AWS CLI profile"]], () => sync());
  const secrets = makeButton("Secret accounts of this project…", "aws-secrets", () => openSecretScope("project", ctx.project().id, ctx.project().name).catch((error) => toast.error(error.message)));
  const accountPart = el("div", { className: "atab-stack" }), rolePart = hint(), profilePart = short(field("Profile", profile, "aws-profile", "A profile of the AWS CLI on the machine that reads the costs. It may assume a role in another account.")), restricted = hint("Only this machine's admin can use its role or its profiles.");
  const read = () => {
    if (kind.value() === "account" && !account.value) throw new Error("Choose an AWS account from Secrets");
    if (kind.value() === "profile" && !profile.value.trim()) throw new Error("Enter the name of the profile");
    return { credentials: { account: () => ({ kind: "account", accountId: account.value }), "instance-role": () => ({ kind: "instance-role" }), profile: () => ({ kind: "profile", name: profile.value.trim() }) }[kind.value()]() };
  };
  const test = makeButton("Test access", "aws-test-access", async () => {
    let credentials;
    try { ({ credentials } = read()); } catch (error) { results.replaceChildren(hint(error.message)); return; }
    test.disabled = true;
    results.replaceChildren(hint("Asking AWS…"));
    const answer = await ctx.ask("test-access", { credentials, region: region() });
    test.disabled = false;
    results.replaceChildren(...(answer ? accessResults(answer) : []));
  });
  function sync() {
    accountPart.hidden = kind.value() !== "account";
    rolePart.hidden = kind.value() !== "instance-role";
    profilePart.hidden = kind.value() !== "profile";
  }
  function offer() {
    const { accounts, machineCredentials } = ctx.options(), { name, local } = ctx.machine(), chosen = account.value;
    account.replaceChildren(...accounts.map(({ id, label }) => new Option(label, id)));
    if (accounts.some(({ id }) => id === chosen)) account.value = chosen;
    accountPart.replaceChildren(accounts.length ? short(field("AWS account", account, "aws-account", "It is decrypted only for the requests, and never shown.")) : hint(`No AWS account in Secrets${local ? "" : ` of ${name}`} is available to this project.`), ...(local ? [secrets] : []));
    rolePart.textContent = `Uses the IAM role of the EC2 instance ${name} runs on. Nothing is stored. If ${name} is not in AWS, the test says so.`;
    for (const value of ["instance-role", "profile"]) kind.hide(value, !machineCredentials);
    restricted.hidden = machineCredentials;
  }
  return {
    element: card("AWS access", "Joint Bob only reads. An access key, the role of the instance it runs on, or a profile of the AWS CLI.", kind.element, restricted, accountPart, rolePart, profilePart, readingPolicy(ctx.options()), el("div", { className: "aws-actions" }, test, el("small", {}, "Asks AWS about twenty times; Cost Explorer charges about $0.03 for it.")), results),
    offer, read,
    fill({ credentials }) {
      offer();
      kind.set(credentials.kind);
      if (credentials.kind === "account") account.value = credentials.accountId;
      if (credentials.kind === "profile") profile.value = credentials.name;
      sync();
    },
  };
}

// ---- when ----

/** What Cost Explorer charges in a month: four requests to read the bill, one more for each tag, and one a day for AWS's own anomalies. */
const charge = (billingHours, tags) => (24 / billingHours * (4 + tags) + 1) * 0.01 * 30;

function timesCard(ctx, tags) {
  const schedule = scheduleField(ctx, "aws-schedule"), live = switchRow("Every minute while someone looks", "Keeps an open page current, whatever the schedule.", "aws-live-switch", true), hours = input("number", wholeTo(24)), price = hint();
  const estimate = () => { price.textContent = hours.checkValidity() && hours.value ? `Reading the bill costs about ${dollars(charge(Number(hours.value), tags()))} a month: AWS charges $0.01 for each Cost Explorer request. CloudWatch usually adds $1 to $3.` : ""; };
  hours.addEventListener("input", estimate);
  return {
    element: card("How often", "What runs and what is used is read on your schedule, and about a minute after something was started or stopped. The bill itself changes a few times a day at most, so it has its own pace.", schedule.element, live.row, short(field("Read the bill every … hours", hours, "aws-billing-hours")), price),
    fill(settings) { schedule.fill(settings.schedule); live.input.checked = settings.live; hours.value = settings.billingHours; estimate(); },
    read: () => ({ schedule: schedule.read(), live: live.input.checked, billingHours: needed(hours) }), estimate,
  };
}

// ---- of what ----

function scopeCard() {
  const mode = select([["active", "The regions the bill shows"], ["all", "Every region that is on"], ["chosen", "Only these"]]), chosen = input("text", { placeholder: "us-east-1, eu-west-1" }), key = input("text", { maxLength: 128, placeholder: "project" }), values = input("text", { placeholder: "shop" });
  const accounts = input("text", { placeholder: "111122223333" }), basis = select([["unblended", "What each day cost (unblended)"], ["amortized", "Commitments spread over their days (amortized)"]]), credits = switchRow("Count credits and refunds", "Off shows what the usage costs; on shows what is left to pay.", "aws-credits", true), breakdownTags = input("text", { placeholder: "env, team" });
  const chosenField = field("Regions", chosen, "aws-regions", "Codes, with commas between them."), sync = () => { chosenField.hidden = mode.value !== "chosen"; };
  mode.addEventListener("change", sync);
  function readTag() {
    if (!key.value.trim()) return null;
    if (!values.value.trim()) throw new Error("Enter the value of the tag that marks this project");
    return { key: key.value.trim(), values: listIn(values, 50, 256) };
  }
  return {
    element: card("What belongs to this project", "Everything in the account, unless you narrow it.", grid(field("Tag", key, "aws-tag-key", "Only costs with this tag. It must be activated as a cost allocation tag in AWS."), field("With the value", values, "aws-tag-values", "Several with commas.")),
      grid(field("Only these accounts", accounts, "aws-accounts", "Of an organization. Empty means all."), field("Where resources are looked for", mode, "aws-region-mode"), chosenField), grid(field("Costs are", basis, "aws-cost-basis"), field("Also break down by these tags", breakdownTags, "aws-breakdown-tags", "Up to three.")), credits.row),
    fill(settings) {
      [mode.value, chosen.value, key.value, values.value] = [settings.regions.mode, settings.regions.chosen.join(", "), settings.tag?.key ?? "", settings.tag?.values.join(", ") ?? ""];
      [accounts.value, basis.value, credits.input.checked, breakdownTags.value] = [settings.accounts.join(", "), settings.costBasis, settings.includeCredits, settings.breakdownTags.join(", ")];
      sync();
    },
    read: () => ({ regions: { mode: mode.value, chosen: mode.value === "chosen" ? listIn(chosen, 50, 40) : [] }, tag: readTag(), accounts: listIn(accounts, 100, 12), costBasis: basis.value, includeCredits: credits.input.checked, breakdownTags: listIn(breakdownTags, 3, 128) }),
    region: () => mode.value === "chosen" && partsOf(chosen)[0] || null, tags: () => partsOf(breakdownTags).length, breakdownTags,
  };
}

// ---- limits and the AI ----

function limitsCard() {
  const budget = input("number", { ...MONEY, placeholder: "none" }), usd = input("number", FROM_ZERO), percent = input("number", wholeTo(10_000));
  return {
    element: card("Budget and unusual spending", "Unusual is a day, or a rate right now, that is this much above what the last weeks were, by both limits.", grid(field("Monthly budget (USD)", budget, "aws-budget", "Empty means none."), field("Unusual from this much more a day (USD)", usd, "aws-unusual-usd"), field("And this percent more", percent, "aws-unusual-percent"))),
    fill({ monthlyBudgetUsd, anomalies }) { [budget.value, usd.value, percent.value] = [monthlyBudgetUsd ?? "", anomalies.minUsdPerDay, anomalies.minPercent]; },
    read: () => ({ monthlyBudgetUsd: numberIn(budget), anomalies: { minUsdPerDay: needed(usd), minPercent: needed(percent) } }),
  };
}

/** How instant events are doing: a state for the icon and its words. */
function instantStates(instant) {
  if (!instant) return [["info", "Being set up. This takes a minute or two."]];
  const { works, regions, coming, error, failures } = instant, [first] = failures;
  return [
    error ? ["critical", `It could not be set up: ${error}`] : works ? ["good", `What happens in ${count(regions, "region")} arrives, mostly within ten seconds.`] : ["info", `Events come from ${coming} of ${count(regions, "region")} so far. The others can take some minutes.`],
    ...(first ? [["warning", `From ${count(failures.length, "region")} it comes later. ${first.region}: ${first.error}`]] : []),
  ];
}

function securityCard(ctx) {
  const on = switchRow("Look for suspicious activity", "CloudTrail is read twice a minute, for free. It has an event one to three minutes after it happened. The use of the databases costs a few cents a month.", "aws-security-on", true), expected = input("text", { placeholder: "terraform, 203.0.113.0/24" });
  const instant = switchRow("Tell me within seconds", "Makes a rule and a queue in every region of the AWS account, and a CloudTrail trail if none records everything yet. About $1 to $2 a month. Switched off, all of it is deleted again.", "aws-security-instant");
  const states = el("div", { attrs: { role: "status" }, testid: "aws-instant-state" }), again = el("div", { className: "aws-actions" }, makeButton("Set up again", "aws-instant-again", () => ctx.ask("set-up-instant"))), more = el("div", { className: "atab-stack" }, states, again, instantPolicy(ctx.options()));
  const rest = el("div", { className: "atab-stack" }, instant.row, more, field("Expected people and addresses", expected, "aws-security-expected", "Users, roles, IP addresses and ranges that are never told about, with commas between them."));
  function sync() {
    const costs = ctx.costs(), saved = Boolean(costs?.settings.enabled && costs.settings.security.enabled && costs.settings.security.instant);
    rest.hidden = !on.input.checked;
    more.hidden = !instant.input.checked;
    states.hidden = !saved;
    if (saved) states.replaceChildren(...instantStates(costs.instant).map(([state, words]) => el("p", { className: "aws-state" }, stateIcon(state), words)));
    again.hidden = !saved || !costs.instant?.error && !costs.instant?.failures.length;
  }
  for (const { input: box } of [on, instant]) box.addEventListener("change", sync);
  return {
    element: card("Security", "Unknown IP addresses, secrets and databases that are used in an unusual way, new users, keys and rights, protection switched off, things opened to the internet, and what GuardDuty finds.", on.row, rest),
    fill({ security }) { on.input.checked = security.enabled; instant.input.checked = security.instant; expected.value = security.expected.join(", "); sync(); },
    read: () => ({ security: { enabled: on.input.checked, instant: instant.input.checked, expected: listIn(expected, 100, 200) } }), sync,
  };
}

function analysisCard(ctx) {
  const on = switchRow("Let the AI analyse the costs", "It gets the collected numbers as text and no access to AWS. It is the model of Settings → System AI.", "aws-analysis-on", true), onAnomaly = switchRow("Also when something unusual starts", "At most once an hour.", "aws-analysis-anomaly", true);
  const schedule = scheduleField(ctx, "aws-analysis-schedule"), instructions = textarea(3), rest = el("div", { className: "atab-stack" }, schedule.element, onAnomaly.row, field("What it should pay attention to", instructions, "aws-analysis-instructions"));
  Object.assign(instructions, { maxLength: 4000, dir: "auto" });
  instructions.placeholder = "We move to Graviton this quarter. Tell me what still runs on Intel.";
  const sync = () => { rest.hidden = !on.input.checked; };
  on.input.addEventListener("change", sync);
  return {
    element: card("Analysis by the AI", "", on.row, rest),
    fill({ analysis }) { on.input.checked = analysis.enabled; onAnomaly.input.checked = analysis.onAnomaly; schedule.fill(analysis.schedule); instructions.value = analysis.instructions; sync(); },
    read: () => ({ analysis: { enabled: on.input.checked, schedule: schedule.read(), onAnomaly: onAnomaly.input.checked, instructions: instructions.value } }),
  };
}

/** What could not be deleted in AWS after instant events were switched off or got other credentials. A machine with an earlier version does not have them. */
export function tellLeft(left = []) {
  if (left.length) toast.error(`This is still in AWS. ${left[0]}${left.length > 1 ? ` (and ${left.length - 1} more)` : ""}`);
}

/** What a project starts with: the default settings and the first credentials there are. */
function firstSettings({ defaults, accounts, machineCredentials }) {
  return { ...defaults, credentials: accounts.length || !machineCredentials ? { kind: "account", accountId: accounts[0]?.id ?? "" } : { kind: "instance-role" } };
}

export function createCostSettings(ctx) {
  const scope = scopeCard(), access = accessCard(ctx, scope.region), times = timesCard(ctx, scope.tags), limits = limitsCard(), security = securityCard(ctx), analysis = analysisCard(ctx), cards = [access, times, scope, limits, security, analysis];
  scope.breakdownTags.addEventListener("input", times.estimate);
  const enabled = switchRow("Follow these costs", "Off keeps what was read and reads nothing more.", "aws-enabled"), problem = el("p", { className: "aws-error", attrs: { role: "alert" }, testid: "aws-settings-problem" }), save = makeButton("Save", "aws-settings-save", () => store(), "primary");
  const stop = makeTwoStepButton({ label: "Stop and forget everything read", armedLabel: "Forget it all?", testid: "aws-remove", onConfirm: () => ctx.remove() });
  const intro = el("section", { className: "atab-card aws-intro" }, el("h3", {}, "Follow this project's AWS costs"), hint("The bill, AWS's forecast, what runs right now, how much it is used and who changed what, read by code on your schedule and explained by the AI. Choose how to get into AWS, test it, and start.")), paid = hint();
  const state = el("section", { className: "atab-card" }, enabled.row, paid), end = el("section", { className: "atab-card" }, el("div", { className: "aws-actions" }, stop));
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
    const changes = ctx.costs() ? changesIn(next) : next, saved = await ctx.save(() => changes);
    save.disabled = false;
    if (!saved) return;
    known = next;
    update();
    toast("Settings saved");
    tellLeft(saved.left);
  }

  function update() {
    const costs = ctx.costs(), settings = costs?.settings ?? firstSettings(ctx.options());
    if (JSON.stringify(settings) !== filledFrom && (!filledFrom || !unsaved())) fill(settings);
    intro.hidden = costs !== null;
    state.hidden = end.hidden = costs === null;
    save.textContent = costs ? "Save" : "Start";
    security.sync();
    if (costs) paid.textContent = `Reading them cost ${dollars(costs.paid.usd)} this month: ${costs.paid.costExplorer} requests to Cost Explorer and ${costs.paid.metrics} CloudWatch metrics.`;
  }

  const places = { budget: limits.element, security: security.element };
  return {
    element: el("div", { className: "aws-view atab aws-settings", testid: "aws-settings" }, intro, state, cards.map((item) => item.element), end, el("div", { className: "aws-save" }, problem, save)), tools: [], offer: access.offer,
    show(place) { if (place) requestAnimationFrame(() => places[place].scrollIntoView({ block: "start" })); }, update,
  };
}
