// The AWS accounts on a project's cost board: the choice among everything there is to get in with, several at once, which
// also sets the costs up, and the list of the accounts that are followed, each with an editor.
import { dollars } from "./aws-cost-charts.js";
import { itemTools, named } from "./aws-costs-bob.js";
import { checklist, createEditList, listIn, needed, partsOf, scheduleField, tick, ticked, wholeTo } from "./aws-costs-fields.js";
import { accountWords, count, el, everyWords, scheduleWords, SOURCE_NAMES, whyNot } from "./aws-costs-format.js";
import { stateIcon } from "./aws-costs-panels.js";
import { field, input, select, switchRow, textarea } from "./automation-trigger.js";
import { copyText, makeButton } from "./relay-ui.js";
import { openSecretScope } from "./secrets.js";
import { toast } from "./shell.js";

const hint = (...children) => el("p", { className: "atab-hint" }, children);
const grid = (...children) => el("div", { className: "atab-grid" }, children);
const actions = (...children) => el("div", { className: "aws-actions" }, children);
/** One part of an editor, with a heading. */
const part = (heading, ...children) => el("fieldset", { className: "aws-fieldset" }, el("legend", {}, heading), children);
/** One field that needs less than the whole width. */
const short = (one) => el("div", { className: "aws-short" }, one);

// ---- what there is to get in with ----

/** The same credentials have the same key, however they were written down. */
export const keyOf = ({ kind, accountId, name }) => [kind, accountId ?? name].join(" ");
/** What a role is taken with, and otherwise the credentials themselves. */
export const baseOf = (credentials) => credentials.base ?? credentials;

/** Everything there is to get into AWS with: what it is called, what it is, how the settings have it, whether it is meant for this project, and whether it is attached to it or its workspace. A cluster can share a key with many projects, so what is attached comes first. */
export function waysIn({ secrets, profiles, machineCredentials }, { name }) {
  const ways = [
    ...secrets.map(({ id, label, ofProject, attached }) => [label, "access key in Secrets", { kind: "account", accountId: id }, ofProject, attached]),
    ...profiles.map((profile) => [profile, "AWS CLI profile", { kind: "profile", name: profile }, false, false]),
    ...(machineCredentials ? [[`Role of ${name}`, "the IAM role it has when it is an EC2 instance", { kind: "instance-role" }, false, false]] : []),
  ];
  return ways.map(([title, what, credentials, ofProject, attached]) => ({ key: keyOf(credentials), title, what, credentials, ofProject, attached })).sort((left, right) => right.attached - left.attached || right.ofProject - left.ofProject);
}
const wayWords = ({ title, what }) => `${title} (${what})`;
/** What an account has that this person cannot choose: a key that was deleted or is somebody else's, or what is the machine's own. */
const awayWords = ({ kind }) => kind === "account" ? "an access key that is not available here" : "an access of the machine itself";

const ROLE = /^arn:aws[\w-]*:iam::(\d{12}):role\/(?:[^\s/]+\/)*([^\s/]+)$/, ROLE_LIKE = "arn:aws:iam::111122223333:role/joint-bob";
function roleName(arn) {
  const found = ROLE.exec(arn);
  if (!found) throw new Error(`“${arn}” is not an IAM role. One looks like ${ROLE_LIKE}`);
  return `${found[2]} in ${found[1]}`;
}

function credentialWords(credentials, ways) {
  const base = baseOf(credentials), way = ways.find(({ key }) => key === keyOf(base)), words = way ? wayWords(way) : awayWords(base);
  return credentials.kind === "role" ? `Role ${roleName(credentials.roleArn)}, taken with ${words}` : words;
}

function policyPart(policy, testid, title, words) {
  const text = JSON.stringify(policy, null, 2);
  return el("details", { className: "aws-policy" }, el("summary", { testid }, title), hint(words), el("pre", {}, text), makeButton("Copy the policy", `${testid}-copy`, () => copyText(text, "Policy copied")));
}
const readingPolicy = ({ policy }) => policyPart(policy, "aws-policy", "The permissions this needs in AWS", "An IAM policy for the user or the role. It only reads: costs, activity, and what runs. Parts you leave out are marked on the page and the rest still works.");
const instantPolicy = ({ instantPolicy: policy }) => policyPart(policy, "aws-instant-policy", "The permissions “within seconds” needs as well", "A second IAM policy for the user or the role. It can only make, use and delete what is named joint-bob-events-….");
const instantSwitch = (on) => {
  const instant = switchRow("Tell me within seconds", "Makes a rule and a queue in every region of the AWS account, and a CloudTrail trail if none records everything yet. About $1 to $2 a month. Switched off, all of it is deleted again. Without it something is told one to three minutes after it happened.", "aws-security-instant", true);
  instant.input.checked = on;
  return instant;
};

const INTERVALS = [10, 15, 30, 60, 120, 300, 900, 3600];
/** How often an account is read. The one it has is always among them. */
function intervals(seconds, more = []) {
  const among = [...new Set([...INTERVALS, seconds])].sort((left, right) => left - right), control = select([...among.map((value) => [value, everyWords(value)]), ...more]);
  control.value = seconds;
  return control;
}

// ---- accounts to follow ----

/** Tries to get in with each of them. Answers which do, each with the AWS account it gets into, and what is wrong with the others. `known` are accounts that are followed already, which would be counted twice. */
async function getIn(ctx, chosen, known) {
  const answers = await Promise.allSettled(chosen.map(({ credentials }) => ctx.command("test-access", { credentials, region: null, bill: false }))), names = new Map(known.map(({ awsId, name }) => [awsId, name])), ways = [], wrong = [];
  answers.forEach(({ reason, value }, index) => {
    const { title } = chosen[index], awsId = value?.account.id, twin = names.get(awsId);
    if (reason) wrong.push(`${title}: ${whyNot(reason)}`);
    else if (twin) wrong.push(`${title} is AWS account ${awsId}, and so is ${twin}. Its costs would be counted twice.`);
    else { names.set(awsId, title); ways.push({ ...chosen[index], awsId }); }
  });
  return { ways, wrong };
}

/** For a move: what the accounts of the other machine get in with, where that works here too, and which of them nothing gets into. */
async function getInAgain(ctx, { accounts, settings }, chosen) {
  const here = waysIn(ctx.options(), ctx.machine()).map(({ key }) => key), own = settings.accounts.filter(({ credentials }) => here.includes(keyOf(baseOf(credentials)))).map(({ name, credentials }) => ({ title: name, credentials }));
  const { ways: again } = await getIn(ctx, own, chosen.map(({ awsId, title }) => ({ awsId, name: title }))), ways = [...chosen, ...again];
  return { ways, wrong: accounts.flatMap(({ name, awsId }) => {
    if (!awsId) return [`${name} was never read. Give it an access that works where the costs run now, or delete it there, and move them then.`];
    return ways.some((way) => way.awsId === awsId) ? [] : [`Nothing chosen here gets into ${name}, AWS account ${awsId}`];
  }) };
}

/** The accounts of a board with more ways in. One that gets into an account that is there takes the place of what it had, and the rest of its settings stay; the others are new accounts. */
function withWays({ accounts, settings }, ways, create) {
  const into = new Map(accounts.map(({ id, awsId }) => [id, ways.find((way) => way.awsId === awsId)]));
  return [...settings.accounts.map((account) => into.get(account.id) ? { ...account, credentials: into.get(account.id).credentials } : account), ...ways.filter((way) => ![...into.values()].includes(way)).map(create)];
}

/** The choice of accounts to follow, several at once: the first ones, more of them, or in a move those of the machine `from`. `take(put)` saves them and answers whether it did; `put(costs)` are the accounts then, together with those that are followed already. */
export function accountChoice(ctx, { label, from = null, take }) {
  const own = el("div", { className: "aws-ways" }), more = el("div", { className: "atab-stack aws-ways" }), othersTitle = el("summary", { testid: "aws-other-ways" }), none = hint();
  const others = el("details", { className: "aws-policy" }, othersTitle, more), choices = el("div", { className: "atab-stack" }, own, none, others), { name, local } = ctx.machine();
  const restricted = hint(`Only the admin of ${name} can use its role or its profiles.`), problems = el("ul", { className: "aws-error", attrs: { role: "alert" }, testid: "aws-choice-problems" }), state = el("small", { attrs: { role: "status" } });
  const roles = Object.assign(textarea(2), { placeholder: ROLE_LIKE }), external = input("text", { maxLength: 1224 }), base = select(), often = intervals(60), instant = instantSwitch(true), repair = hint();
  const secrets = makeButton("Secret accounts of this project…", "aws-secrets", () => openSecretScope("project", ctx.project().id, ctx.project().name).catch((error) => toast.error(error.message)));
  let ways = [], offered = "";
  const listOf = (some, legend) => checklist(legend, "aws-way", some.map((way) => [way.key, wayWords(way)]));

  /** What is not on the board yet, first what is meant for this project. The first accounts most likely are those attached to it. What was ticked stays ticked. */
  function offer() {
    const costs = ctx.costs(), used = (costs?.settings.accounts ?? []).map(({ credentials }) => keyOf(credentials)), unread = (costs?.accounts ?? []).filter(({ check }) => check?.error).map(({ id }) => id), chosen = ticked(choices), taker = base.value;
    repair.hidden = !unread.length;
    repair.textContent = `${accountWords(unread)} cannot be read. What you choose here for the same AWS account replaces what it gets in with, and nothing else about it changes.`;
    ways = waysIn(ctx.options(), ctx.machine());
    const free = ways.filter(({ key }) => !used.includes(key)), meant = free.filter((way) => way.ofProject), rest = free.filter((way) => !way.ofProject), now = JSON.stringify(free);
    restricted.hidden = ctx.options().machineCredentials;
    if (now === offered) return;
    offered = now;
    own.replaceChildren(listOf(meant, "AWS accounts to follow, one or more"));
    more.replaceChildren(listOf(rest, "Not attached to this project, its workspace or its cluster"));
    tick(choices, chosen.length || costs ? chosen : meant.filter(({ attached }) => attached).map(({ key }) => key));
    own.hidden = !meant.length;
    others.hidden = !rest.length;
    if (!meant.length) others.open = true;
    othersTitle.textContent = `Others on ${name} (${rest.length})`;
    none.hidden = meant.length > 0;
    none.textContent = local ? `No ${used.length ? "other " : ""}AWS account in Secrets is attached to this project, its workspace or its cluster.` : `${name} has no ${used.length ? "other " : ""}AWS account that is meant for this project. Share one with the project's cluster in Secrets, and it can be chosen here.`;
    base.replaceChildren(...ways.map((way) => new Option(wayWords(way), way.key)));
    if (ways.some(({ key }) => key === taker)) base.value = taker;
    secrets.hidden = !local;
  }

  function read() {
    const keys = ticked(choices), arns = roles.value.split(/[\s,]+/).filter(Boolean), taker = ways.find(({ key }) => key === base.value);
    if (arns.length && !taker) throw new Error("There is nothing to take a role with");
    const chosen = [...ways.filter(({ key }) => keys.includes(key)), ...arns.map((roleArn) => ({ title: roleName(roleArn), credentials: { kind: "role", roleArn, externalId: external.value.trim(), base: taker.credentials } }))];
    if (!chosen.length && !from) throw new Error("Choose at least one AWS account");
    return chosen;
  }

  /** What was chosen, tried. An account that cannot be read any more may get another way in. */
  async function tryAll(chosen) {
    const found = await getIn(ctx, chosen, from ? [] : (ctx.costs()?.accounts ?? []).filter(({ check }) => !check?.error));
    return from && !found.wrong.length ? getInAgain(ctx, from.costs(), found.ways) : found;
  }

  const newAccount = ({ title, credentials }, { account } = ctx.options()) => ({ id: crypto.randomUUID(), name: title.slice(0, 120), ...account, credentials, scanSeconds: Number(often.value), security: { ...account.security, instant: instant.input.checked } });
  async function add() {
    let chosen;
    try { chosen = read(); } catch (error) { problems.replaceChildren(el("li", {}, error.message)); return; }
    problems.replaceChildren();
    button.disabled = true;
    state.textContent = "Getting into AWS…";
    const { ways: found, wrong } = await tryAll(chosen);
    problems.replaceChildren(...wrong.map((text) => el("li", { dir: "auto" }, text)));
    state.textContent = wrong.length ? "" : "Saving…";
    if (!wrong.length && await take((costs = { accounts: [], settings: { accounts: [] } }) => withWays(costs, found, (way) => newAccount(way)))) { roles.value = ""; tick(choices, []); }
    button.disabled = false;
    state.textContent = "";
  }
  const button = makeButton(label, "aws-choice-add", () => void add(), "primary");
  offer();
  return {
    offer,
    element: el("div", { className: "atab-stack", testid: "aws-choice" }, repair, choices, restricted, actions(secrets), readingPolicy(ctx.options()),
      el("details", { className: "aws-policy" }, el("summary", { testid: "aws-roles" }, "Take IAM roles, in other accounts too"), el("div", { className: "atab-stack" }, field("Roles, one in each line", roles, "aws-role-arns", "Each role has to trust the user or the role that takes it."), grid(field("Taken with", base, "aws-role-base"), field("External ID", external, "aws-role-external", "Only if the roles ask for one.")))),
      !from && [short(field("Read them", often, "aws-choice-often", "What runs, what it costs and what changed. This is free.")), instant.row], instantPolicy(ctx.options()), problems, actions(button, state)),
  };
}

// ---- the editor of an account ----

function accessResults({ account, region, sources }) {
  return [el("p", { className: "aws-state" }, stateIcon("good"), `AWS account ${account.id}, as ${account.arn}`),
    el("ul", { className: "aws-checks" }, Object.entries(sources).map(([source, error]) => el("li", {}, stateIcon(error ? "critical" : "good"), el("span", {}, SOURCE_NAMES[source], error && el("small", {}, error))))),
    hint(`Resources, usage and activity were tried in ${region}.`)];
}

/** `asked()` says what a test of the access has to try: a region chosen by hand, and whether the bill is read. */
function accessPart(ctx, { credentials }, asked) {
  const { roleArn = "", externalId = "" } = credentials, base = baseOf(credentials), offered = waysIn(ctx.options(), ctx.machine()), isOffered = offered.some(({ key }) => key === keyOf(base));
  const ways = isOffered ? offered : [{ key: keyOf(base), credentials: base }, ...offered], source = select(ways.map((way) => [way.key, way.title ? wayWords(way) : "Keep what it has now"]));
  const role = input("text", { maxLength: 600, value: roleArn, placeholder: ROLE_LIKE }), external = input("text", { maxLength: 1224, value: externalId }), results = el("div", { className: "aws-access", attrs: { role: "status" }, testid: "aws-access" });
  source.value = keyOf(base);
  function read() {
    const way = ways.find(({ key }) => key === source.value), arn = role.value.trim();
    if (arn) roleName(arn);
    return { credentials: arn ? { kind: "role", roleArn: arn, externalId: external.value.trim(), base: way.credentials } : way.credentials };
  }
  const test = makeButton("Test access", "aws-test-access", async () => {
    let chosen;
    try { chosen = read(); } catch (error) { results.replaceChildren(hint(error.message)); return; }
    test.disabled = true;
    results.replaceChildren(hint("Asking AWS…"));
    const answer = await ctx.ask("test-access", { ...chosen, ...asked() });
    test.disabled = false;
    results.replaceChildren(...(answer ? accessResults(answer) : []));
  });
  return { element: part("AWS access", grid(field("Get in with", source, "aws-credentials"), field("And take this role", role, "aws-role-arn", "Empty means none."), field("External ID", external, "aws-role-external", "Only if the role asks for one.")), actions(test), results, readingPolicy(ctx.options())), read };
}

/** What Cost Explorer charges in a month: four requests to read the bill, one more for each tag, and one a day for AWS's own anomalies. */
const billCharge = (hours, tags) => (24 / hours * (4 + tags) + 1) * 0.01 * 30;
/** What CloudWatch charges in a month for an account with this many metrics. */
const METRICS = 40, usageCharge = (minutes) => 30 * 24 * 60 / minutes * METRICS / 1000 * 0.01;
const BY_SCHEDULE = "";

function timesPart(ctx, { scanSeconds, schedule: planned, live: kept, usageMinutes, bill }) {
  const often = intervals(scanSeconds ?? 60, [[BY_SCHEDULE, "On a schedule…"]]), schedule = scheduleField(ctx, "aws-schedule"), live = switchRow("Every minute while someone looks", "Keeps an open page current, whatever the schedule.", "aws-live-switch", true), planning = el("div", { className: "atab-stack" }, schedule.element, live.row);
  const usage = input("number", { ...wholeTo(60), value: usageMinutes }), usagePrice = el("small"), billed = switchRow("Read the bill too", "AWS's own numbers from Cost Explorer: exact, for everything, with the months before and a forecast, but hours late. Without it the costs are calculated from what runs and what is used.", "aws-bill", true), hours = input("number", { ...wholeTo(24), value: bill.hours }), billPrice = hint(), billing = el("div", { className: "atab-stack" }, short(field("Read the bill every … hours", hours, "aws-billing-hours")), billPrice);
  if (scanSeconds === null) often.value = BY_SCHEDULE;
  schedule.fill(planned);
  live.input.checked = kept;
  billed.input.checked = bill.enabled;
  const priced = (control, words) => control.checkValidity() && control.value ? words(Number(control.value)) : "";
  function sync() {
    planning.hidden = often.value !== BY_SCHEDULE;
    billing.hidden = !billed.input.checked;
    usagePrice.textContent = priced(usage, (minutes) => `CloudWatch charges $0.01 for 1,000 metrics: about ${dollars(usageCharge(minutes))} a month like this for an account with ${METRICS} of them.`);
    billPrice.textContent = priced(hours, (every) => `About ${dollars(billCharge(every, ctx.costs().settings.breakdownTags.length))} a month: AWS charges $0.01 for each request to Cost Explorer.`);
  }
  sync();
  const usageField = field("Read how much is used every … minutes", usage, "aws-usage-minutes");
  usageField.append(usagePrice);
  return {
    element: el("fieldset", { className: "aws-fieldset", oninput: sync, onchange: sync }, el("legend", {}, "How often"), grid(field("Read what runs and what changed", often, "aws-often", "This is free."), usageField), planning, billed.row, billing),
    read: () => ({ scanSeconds: often.value === BY_SCHEDULE ? null : Number(often.value), schedule: schedule.read(), live: live.input.checked, usageMinutes: needed(usage), bill: { enabled: billed.input.checked, hours: needed(hours) } }),
    bill: () => billed.input.checked,
  };
}

/** How events that come at once are doing: a state for the icon with its words, and what is wrong. Nothing where they are not wanted. */
function instantStates({ enabled, security }, instant) {
  if (!enabled || !security.enabled || !security.instant) return { doing: null, wrong: "" };
  if (!instant) return { doing: ["info", "Being set up to tell you within seconds, which takes a minute or two."], wrong: "" };
  const { works, regions, coming, error, failures } = instant, [first] = failures, everywhere = count(regions, "region");
  if (error) return { doing: null, wrong: `Events that come at once could not be set up: ${error}` };
  return { doing: works ? ["good", `What happens in ${everywhere} is here mostly within ten seconds.`] : ["info", `Events come at once from ${coming} of ${everywhere} so far. The others can take some minutes.`], wrong: first ? `From ${count(failures.length, "region")} it comes later. ${first.region}: ${first.error}` : "" };
}

function securityPart(ctx, account) {
  const { id, security } = account, { doing, wrong } = instantStates(account, ctx.costs().accounts.find((item) => item.id === id).instant), stateOf = (state, words) => el("p", { className: "aws-state" }, stateIcon(state), words);
  const on = switchRow("Look for suspicious activity", "CloudTrail is read twice a minute, for free. The use of the databases costs a few cents a month.", "aws-security-on", true), instant = instantSwitch(security.instant), expected = input("text", { placeholder: "terraform, 203.0.113.0/24", value: security.expected.join(", ") });
  const state = el("div", { className: "atab-stack", testid: "aws-instant-state" }, doing && stateOf(...doing), wrong && [stateOf("warning", wrong), actions(makeButton("Set up again", "aws-instant-again", () => ctx.ask("set-up-instant", { account: id })))]);
  const more = el("div", { className: "atab-stack" }, state, instantPolicy(ctx.options())), rest = el("div", { className: "atab-stack" }, instant.row, more, field("Expected people and addresses", expected, "aws-security-expected", "Users, roles, IP addresses and ranges that are never told about, with commas between them."));
  on.input.checked = security.enabled;
  function sync() { rest.hidden = !on.input.checked; more.hidden = !instant.input.checked; }
  sync();
  return { element: el("fieldset", { className: "aws-fieldset", onchange: sync }, el("legend", {}, "Security"), on.row, rest), read: () => ({ security: { enabled: on.input.checked, instant: instant.input.checked, expected: listIn(expected, 100, 200) } }) };
}

function scopePart({ tag, members, regions }) {
  const mode = select([["active", "The regions something is used in"], ["all", "Every region that is on"], ["chosen", "Only these"]]), chosen = input("text", { placeholder: "us-east-1, eu-west-1", value: regions.chosen.join(", ") });
  const key = input("text", { maxLength: 128, placeholder: "project", value: tag?.key ?? "" }), values = input("text", { placeholder: "shop", value: tag?.values.join(", ") ?? "" }), only = input("text", { placeholder: "111122223333", value: members.join(", ") });
  const chosenField = field("Regions", chosen, "aws-regions", "Codes, with commas between them."), sync = () => { chosenField.hidden = mode.value !== "chosen"; };
  mode.value = regions.mode;
  mode.addEventListener("change", sync);
  sync();
  function readTag() {
    if (!key.value.trim()) return null;
    if (!values.value.trim()) throw new Error("Enter the value of the tag that marks this project");
    return { key: key.value.trim(), values: listIn(values, 50, 256) };
  }
  return {
    element: part("What of it belongs to this project", hint("Everything in the account, unless you narrow it."), grid(field("Tag", key, "aws-tag-key", "Only what has this tag. For the bill it must be activated as a cost allocation tag in AWS."), field("With the value", values, "aws-tag-values", "Several with commas.")),
      grid(field("Where resources are looked for", mode, "aws-region-mode"), chosenField, field("Of an organization's bill, only these accounts", only, "aws-members", "Empty means all."))),
    read: () => ({ regions: { mode: mode.value, chosen: mode.value === "chosen" ? listIn(chosen, 50, 40) : [] }, tag: readTag(), members: listIn(only, 100, 12) }),
    region: () => mode.value === "chosen" && partsOf(chosen)[0] || null,
  };
}

function accountEditor(ctx, account) {
  const name = input("text", { maxLength: 120, value: account.name, dir: "auto" }), times = timesPart(ctx, account), scope = scopePart(account), security = securityPart(ctx, account), access = accessPart(ctx, account, () => ({ region: scope.region(), bill: times.bill() }));
  return {
    element: el("div", { className: "atab-stack" }, short(field("Name", name, "aws-account-name")), access.element, times.element, security.element, scope.element),
    read() {
      if (!name.value.trim()) throw new Error("Give the account a name");
      return { name: name.value.trim(), ...times.read(), ...security.read(), ...access.read(), ...scope.read() };
    },
  };
}

// ---- the accounts that are followed ----

/** The settings with these accounts. An alert or a report is not about one any more that is gone; one that was only about that is switched off. */
function withAccounts({ rules, reports }, accounts) {
  const stays = (id) => accounts.some((account) => account.id === id), about = (item) => item.accounts.every(stays) ? item : { ...item, accounts: item.accounts.filter(stays), enabled: item.enabled && item.accounts.some(stays) };
  return { accounts, rules: rules.map(about), reports: reports.map(about) };
}

const inSentence = (words) => words[0].toLowerCase() + words.slice(1);

export function createAccounts(ctx) {
  function describe(account) {
    const { id, credentials, scanSeconds, schedule, bill } = account, { awsId, check, instant } = ctx.costs().accounts.find((item) => item.id === id), { doing, wrong } = instantStates(account, instant);
    return {
      lines: [[awsId, credentialWords(credentials, waysIn(ctx.options(), ctx.machine()))].filter(Boolean).join(" · "), `Read ${inSentence(scanSeconds === null ? scheduleWords(schedule) : everyWords(scanSeconds))}${bill.enabled ? `, the bill every ${count(bill.hours, "hour")}` : ""}.`, doing?.[1]],
      problem: check?.error ? `It could not be read: ${check.error}` : wrong,
    };
  }
  const list = createEditList({ testid: "aws-followed", adds: [], empty: "", fewest: 1, describe, createEditor: (account) => accountEditor(ctx, account), tools: (account) => itemTools(ctx, { title: named("AWS account", account.name), accounts: [account.id], about: () => account }), save: (edit) => ctx.save((settings) => withAccounts(settings, edit(settings.accounts))) });
  const choice = accountChoice(ctx, { label: "Add", async take(put) {
    const saved = await ctx.save(() => ({ accounts: put(ctx.costs()) }));
    if (saved) choose(false);
    return saved;
  } });
  const adding = el("div", { className: "aws-adding" }, choice.element), add = makeButton("Add AWS accounts", "aws-followed-add", () => choose(adding.hidden));
  function choose(open) {
    adding.hidden = !open;
    add.textContent = open ? "Cancel" : "Add AWS accounts";
  }
  choose(false);
  return {
    element: el("div", { className: "atab-stack" }, list.element, actions(add), adding), offer: choice.offer, edit: list.edit,
    update() {
      list.update(ctx.costs().settings.accounts, ctx.canChange());
      choice.offer();
    },
  };
}
