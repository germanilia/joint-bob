// The accounts on a project's Control panel, of AWS and of OpenAI: the choice of those to follow among everything there is to
// get in with, which also sets the costs up, and the list of those that are followed, each with an editor.
import { dollars } from "./aws-cost-charts.js";
import { accessFields, accessPart, adminKeyHint, credentialWords, instantPolicy, isHere, keyOf, readingPolicy, ROLE_LIKE, roleName, waysIn, wayWords } from "./aws-costs-access.js";
import { itemTools, named } from "./aws-costs-bob.js";
import { actions, checklist, createEditList, grid, hint, listIn, needed, part, partsOf, scheduleField, short, tick, ticked, wholeTo } from "./aws-costs-fields.js";
import { accountWords, count, el, everyWords, scheduleWords, SERVICE_NAMES, serviceOf, stateIcon, whichAccount, whyNot } from "./aws-costs-format.js";
import { killButton, killPart } from "./aws-costs-kill.js";
import { field, input, segmented, select, switchRow, textarea } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";
import { openSecretScope } from "./secrets.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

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

/** Which account it is, in a sentence. */
const IN_FULL = { aws: (id) => `AWS account ${id}`, openai: (id) => `the organization ${id} of OpenAI` };
const inFull = (account, id) => IN_FULL[serviceOf(account)](id);

/** Tries to get in with each of them. Answers which do, each with the account it gets into, and what is wrong with the others. `known` are accounts that are followed already, which would be counted twice. */
async function getIn(ctx, chosen, known) {
  const answers = await Promise.allSettled(chosen.map(({ service, credentials }) => ctx.command("test-access", { service, credentials, region: null, bill: false }))), names = new Map(known.map(({ awsId, name }) => [awsId, name])), ways = [], wrong = [];
  answers.forEach(({ reason, value }, index) => {
    const { title } = chosen[index], awsId = value?.account.id, twin = names.get(awsId);
    if (reason) wrong.push(`${title}: ${whyNot(reason)}`);
    else if (twin) wrong.push(`${title} is ${inFull(chosen[index], awsId)}, and so is ${twin}. Its costs would be counted twice.`);
    else { names.set(awsId, title); ways.push({ ...chosen[index], awsId }); }
  });
  return { ways, wrong };
}

/** For a move: what the accounts of the other machine get in with, where that works here too, and which of them nothing gets into. */
async function getInAgain(ctx, { accounts, settings }, chosen) {
  const own = settings.accounts.filter((account) => isHere(ctx, account)).map(({ name, service, credentials }) => ({ title: name, service, credentials }));
  const { ways: again } = await getIn(ctx, own, chosen.map(({ awsId, title }) => ({ awsId, name: title }))), ways = [...chosen, ...again];
  return { ways, wrong: accounts.flatMap((account) => {
    const { name, awsId } = account;
    if (!awsId) return [`${name} was never read. Give it an access that works where the costs run now, or delete it there, and move them then.`];
    return ways.some((way) => way.awsId === awsId) ? [] : [`Nothing chosen here gets into ${name}, ${inFull(account, awsId)}`];
  }) };
}

/** The accounts of a board with more ways in. One that gets into an account that is there takes the place of what it had, and the rest of its settings stay; the others are new accounts. */
function withWays({ accounts, settings }, ways, create) {
  const into = new Map(accounts.map(({ id, awsId }) => [id, ways.find((way) => way.awsId === awsId)]));
  return [...settings.accounts.map((account) => into.get(account.id) ? { ...account, credentials: into.get(account.id).credentials } : account), ...ways.filter((way) => ![...into.values()].includes(way)).map(create)];
}

const usedKeys = (ctx) => (ctx.costs()?.settings.accounts ?? []).map(({ credentials }) => keyOf(credentials));

/** The choice of AWS accounts, several at once, by everything that gets into one. In a move they keep how they are read. */
function awsChoice(ctx, isMove) {
  const own = el("div", { className: "aws-ways" }), more = el("div", { className: "atab-stack aws-ways" }), othersTitle = el("summary", { testid: "aws-other-ways" }), none = hint();
  const others = el("details", { className: "aws-policy" }, othersTitle, more), choices = el("div", { className: "atab-stack" }, own, none, others), { name, local } = ctx.machine(), restricted = hint(`Only the admin of ${name} can use its role or its profiles.`);
  const roles = Object.assign(textarea(2), { placeholder: ROLE_LIKE }), external = input("text", { maxLength: 1024 }), base = select(), often = intervals(60), instant = instantSwitch(true);
  const secrets = makeButton("Secret accounts of this project…", "aws-secrets", () => openSecretScope("project", ctx.project().id, ctx.project().name).catch((error) => toast.error(error.message)));
  let ways = [], offered = "";
  const listOf = (some, legend) => checklist(legend, "aws-way", some.map((way) => [way.key, wayWords(way)]));

  /** What is not on the board yet, first what is meant for this project. The first accounts most likely are those attached to it. What was ticked stays ticked. */
  function offer() {
    const used = usedKeys(ctx), chosen = ticked(choices), taker = base.value;
    ways = waysIn(ctx.options(), ctx.machine(), "aws");
    const free = ways.filter(({ key }) => !used.includes(key)), meant = free.filter((way) => way.ofProject), rest = free.filter((way) => !way.ofProject), now = JSON.stringify(free);
    restricted.hidden = ctx.options().machineCredentials;
    if (now === offered) return;
    offered = now;
    own.replaceChildren(listOf(meant, "AWS accounts to follow, one or more"));
    more.replaceChildren(listOf(rest, "Not attached to this project, its workspace or its cluster"));
    tick(choices, chosen.length || ctx.costs() ? chosen : meant.filter(({ attached }) => attached).map(({ key }) => key));
    own.hidden = !meant.length;
    others.hidden = !rest.length;
    if (!meant.length) others.open = true;
    othersTitle.textContent = `Others on ${name} (${rest.length})`;
    none.hidden = meant.length > 0;
    none.textContent = local ? `No ${used.length ? "other " : ""}AWS account in Secrets is attached to this project, its workspace or its cluster.` : `${name} has no ${used.length ? "other " : ""}AWS account that is meant for this project. Share one with the project's cluster in Secrets, and it can be chosen here.`;
    base.replaceChildren(...ways.map((way) => new Option(wayWords(way), way.key)));
    if (ways.some(({ key }) => key === taker)) base.value = taker;
    // Somebody who is at home on another machine has no Secrets here.
    secrets.hidden = !local || state.isRemoteLogin;
  }

  function read() {
    const keys = ticked(choices), arns = roles.value.split(/[\s,]+/).filter(Boolean), taker = ways.find(({ key }) => key === base.value);
    if (arns.length && !taker) throw new Error("There is nothing to take a role with");
    const chosen = [...ways.filter(({ key }) => keys.includes(key)), ...arns.map((roleArn) => ({ title: roleName(roleArn), credentials: { kind: "role", roleArn, externalId: external.value.trim(), base: taker.credentials } }))];
    if (!chosen.length && !isMove) throw new Error("Choose at least one AWS account");
    return chosen;
  }

  const create = ({ title, credentials }, { account } = ctx.options()) => ({ id: crypto.randomUUID(), name: title.slice(0, 120), ...account, credentials, scanSeconds: Number(often.value), security: { ...account.security, instant: instant.input.checked } });
  return {
    offer, read, create, clear() { roles.value = ""; tick(choices, []); },
    element: el("div", { className: "atab-stack" }, choices, restricted, actions(secrets), readingPolicy(ctx.options()),
      el("details", { className: "aws-policy" }, el("summary", { testid: "aws-roles" }, "Take IAM roles, in other accounts too"), el("div", { className: "atab-stack" }, field("Roles, one in each line", roles, "aws-role-arns", "Each role has to trust the user or the role that takes it."), grid(field("Taken with", base, "aws-role-base"), field("External ID", external, "aws-role-external", "Only if the roles ask for one.")))),
      !isMove && [short(field("Read them", often, "aws-choice-often", "What runs, what it costs and what changed. This is free.")), instant.row], instantPolicy(ctx.options())),
  };
}

/** An organization of OpenAI, by one of its admin keys. */
function openAiChoice(ctx, isMove) {
  const FIRST_NAME = "OpenAI", name = input("text", { maxLength: 120, value: FIRST_NAME, dir: "auto" }), often = intervals(60);
  const { fields, offer, read } = accessFields(ctx, "openai", { testid: "aws-choice", keyName: () => `${name.value.trim()} admin key`, isTaken: ({ key }) => usedKeys(ctx).includes(key) });
  return {
    offer, clear() { name.value = FIRST_NAME; },
    async read() {
      if (!name.value.trim()) throw new Error("Give the organization a name");
      return [{ title: name.value.trim(), service: "openai", credentials: await read() }];
    },
    create: ({ title, credentials }) => ({ id: crypto.randomUUID(), name: title, ...ctx.options().openAiAccount, credentials, scanSeconds: Number(often.value) }),
    element: el("div", { className: "atab-stack", testid: "aws-choice-openai" }, grid(!isMove && field("Name", name, "aws-choice-name"), fields), adminKeyHint(), !isMove && short(field("Read it", often, "aws-choice-openai-often", "What is used, what it costs and what changed. This is free."))),
  };
}

/** The choice of accounts to follow: the first ones, more of them, or in a move those of the machine `from`. `take(put)` saves them and answers whether it did; `put(costs)` are the accounts then, together with those that are followed already. */
export function accountChoice(ctx, { label, from = null, take }) {
  const isMove = from !== null, parts = { aws: awsChoice(ctx, isMove), openai: openAiChoice(ctx, isMove) }, kinds = segmented("aws-choice-service", Object.entries(SERVICE_NAMES), () => sync());
  const problems = el("ul", { className: "aws-error", attrs: { role: "alert" }, testid: "aws-choice-problems" }), state = el("small", { attrs: { role: "status" } }), repair = hint(), older = hint(`${ctx.machine().name} runs an older Joint Bob, which only follows AWS accounts. Update it to add OpenAI.`);
  /** The services whose accounts are chosen here. Those that move bring their admin keys where the next machine has them too. */
  const asked = () => isMove ? Object.keys(parts).filter((service) => from.costs().settings.accounts.some((account) => serviceOf(account) === service && (service === "aws" || !isHere(ctx, account)))) : [kinds.value()];
  const shown = () => asked().map((service) => parts[service]);
  function sync() { for (const { element } of Object.values(parts)) element.hidden = !shown().some((one) => one.element === element); }

  function offer() {
    const unread = (ctx.costs()?.accounts ?? []).filter(({ check }) => check?.error).map(({ id }) => id), isOlder = !ctx.options().openAiKeys;
    repair.hidden = !unread.length;
    repair.textContent = `${accountWords(unread)} cannot be read. What you choose here for the same account replaces what it gets in with, and nothing else about it changes.`;
    kinds.element.hidden = isMove || isOlder;
    older.hidden = isMove || !isOlder;
    for (const one of Object.values(parts)) one.offer();
    sync();
  }

  /** What was chosen, tried. An account that cannot be read any more may get another way in. */
  async function tryAll(chosen) {
    const found = await getIn(ctx, chosen, isMove ? [] : (ctx.costs()?.accounts ?? []).filter(({ check }) => !check?.error));
    return isMove && !found.wrong.length ? getInAgain(ctx, from.costs(), found.ways) : found;
  }

  /** Follows what was chosen. Answers what is wrong with it. */
  async function follow() {
    const filled = shown();
    let chosen;
    try { chosen = (await Promise.all(filled.map((one) => one.read()))).flat(); } catch (error) { return [error.message]; }
    const { ways, wrong } = await tryAll(chosen);
    if (wrong.length) return wrong;
    state.textContent = "Saving…";
    if (await take((costs = { accounts: [], settings: { accounts: [] } }) => withWays(costs, ways, (way) => parts[serviceOf(way)].create(way)))) for (const one of filled) one.clear();
    return [];
  }
  const button = makeButton(label, "aws-choice-add", async () => {
    problems.replaceChildren();
    button.disabled = true;
    state.textContent = "Getting in…";
    problems.replaceChildren(...(await follow()).map((text) => el("li", { dir: "auto" }, text)));
    button.disabled = false;
    state.textContent = "";
  }, "primary");
  offer();
  return { offer, element: el("div", { className: "atab-stack", testid: "aws-choice" }, repair, kinds.element, older, Object.values(parts).map(({ element }) => element), problems, actions(button, state)) };
}

// ---- the editor of an account ----

/** What Cost Explorer charges in a month: four requests to read the bill, one more for each tag, and one a day for AWS's own anomalies. */
const billCharge = (hours, tags) => (24 / hours * (4 + tags) + 1) * 0.01 * 30;
/** What CloudWatch charges in a month for an account with this many metrics. */
const METRICS = 40, usageCharge = (minutes) => 30 * 24 * 60 / minutes * METRICS / 1000 * 0.01;
const BY_SCHEDULE = "";

/** Of OpenAI everything is free to read, so there is nothing to choose about its usage and its bill. */
function timesPart(ctx, account) {
  const { scanSeconds, schedule: planned, live: kept, usageMinutes, bill } = account, isAws = serviceOf(account) === "aws";
  const often = intervals(scanSeconds ?? 60, [[BY_SCHEDULE, "On a schedule…"]]), schedule = scheduleField(ctx, "aws-schedule"), live = switchRow("Every minute while someone looks", "Keeps an open page current, whatever the schedule.", "aws-live-switch", true), planning = el("div", { className: "atab-stack" }, schedule.element, live.row);
  const usage = input("number", { ...wholeTo(60), value: usageMinutes }), usagePrice = el("small"), billed = switchRow("Read the bill too", "AWS's own numbers from Cost Explorer: exact, for everything, with the months before and a forecast, but hours late. Without it the costs are calculated from what runs and what is used.", "aws-bill", true), hours = input("number", { ...wholeTo(24), value: bill.hours }), billPrice = hint(), billing = el("div", { className: "atab-stack" }, short(field("Read the bill every … hours", hours, "aws-billing-hours")), billPrice);
  if (scanSeconds === null) often.value = BY_SCHEDULE;
  schedule.fill(planned);
  live.input.checked = kept;
  billed.input.checked = bill.enabled;
  const priced = (control, words) => control.checkValidity() && control.value ? words(Number(control.value)) : "";
  function sync() {
    planning.hidden = often.value !== BY_SCHEDULE;
    billing.hidden = !isAws || !billed.input.checked;
    usagePrice.textContent = priced(usage, (minutes) => `CloudWatch charges $0.01 for 1,000 metrics: about ${dollars(usageCharge(minutes))} a month like this for an account with ${METRICS} of them.`);
    billPrice.textContent = priced(hours, (every) => `About ${dollars(billCharge(every, ctx.costs().settings.breakdownTags.length))} a month: AWS charges $0.01 for each request to Cost Explorer.`);
  }
  sync();
  const usageField = field("Read how much is used every … minutes", usage, "aws-usage-minutes");
  usageField.append(usagePrice);
  usageField.hidden = billed.row.hidden = !isAws;
  return {
    element: el("fieldset", { className: "aws-fieldset", oninput: sync, onchange: sync }, el("legend", {}, "How often"), grid(isAws ? field("Read what runs and what changed", often, "aws-often", "This is free.") : field("Read what is used and what changed", often, "aws-often", "This is free, and so is the bill, which is read every ten minutes."), usageField), planning, billed.row, billing),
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

/** What is looked at of each service, what somebody expected there looks like, and who that can be. */
const LOOKS = {
  aws: ["CloudTrail is read twice a minute, for free. The use of the databases costs a few cents a month.", "terraform, 203.0.113.0/24", "Users, roles"],
  openai: ["New API keys, and models that nobody used before. While the organization keeps an audit log, also new people and rights, protection that is switched off, and failed sign-ins.", "dana@example.com, 203.0.113.0/24", "People, service accounts"],
};

function securityPart(ctx, account) {
  const { id, security } = account, service = serviceOf(account), [looks, example, who] = LOOKS[service], { doing, wrong } = instantStates(account, ctx.costs().accounts.find((item) => item.id === id).instant), stateOf = (state, words) => el("p", { className: "aws-state" }, stateIcon(state), words);
  const on = switchRow("Look for suspicious activity", looks, "aws-security-on", true), instant = instantSwitch(security.instant), expected = input("text", { placeholder: example, value: security.expected.join(", ") });
  const state = el("div", { className: "atab-stack", testid: "aws-instant-state" }, doing && stateOf(...doing), wrong && [stateOf("warning", wrong), actions(makeButton("Set up again", "aws-instant-again", () => ctx.ask("set-up-instant", { account: id })))]);
  const more = el("div", { className: "atab-stack" }, state, instantPolicy(ctx.options())), rest = el("div", { className: "atab-stack" }, instant.row, more, field("Expected people and addresses", expected, "aws-security-expected", `${who}, IP addresses and ranges that are never told about, with commas between them.`));
  on.input.checked = security.enabled;
  instant.row.hidden = service !== "aws";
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

/** The same for an organization of OpenAI, which has no regions and no tags. */
function projectsPart({ members }) {
  const only = input("text", { placeholder: "proj_abc123", value: members.join(", ") });
  return {
    element: part("What of it belongs to this project", hint("Everything in the organization, unless you narrow it."), field("Only these projects of OpenAI", only, "aws-members", "Their ids, with commas between them. Empty means all. With some chosen, only their keys count, and no admin keys.")),
    read: () => ({ members: listIn(only, 100, 200) }), region: () => null,
  };
}

function accountEditor(ctx, account) {
  const name = input("text", { maxLength: 120, value: account.name, dir: "auto" }), times = timesPart(ctx, account), scope = (serviceOf(account) === "openai" ? projectsPart : scopePart)(account), security = securityPart(ctx, account), access = accessPart(ctx, account, () => ({ region: scope.region(), bill: times.bill() })), kill = killPart(ctx, account);
  return {
    element: el("div", { className: "atab-stack" }, short(field("Name", name, "aws-account-name")), access.element, times.element, security.element, scope.element, kill.element),
    async read() {
      if (!name.value.trim()) throw new Error("Give the account a name");
      // What is typed is read first: a new key goes to Secrets as soon as it is read.
      return { name: name.value.trim(), ...times.read(), ...security.read(), ...scope.read(), credentials: await access.read(), kill: await kill.read() };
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
const billWords = (account) => serviceOf(account) === "openai" ? ", the bill every ten minutes" : account.bill.enabled ? `, the bill every ${count(account.bill.hours, "hour")}` : "";

export function createAccounts(ctx) {
  function describe(account) {
    const { id, scanSeconds, schedule } = account, view = ctx.costs().accounts.find((item) => item.id === id), { doing, wrong } = instantStates(account, view.instant);
    return {
      lines: [[whichAccount(view), credentialWords(ctx, account)].filter(Boolean).join(" · "), `Read ${inSentence(scanSeconds === null ? scheduleWords(schedule) : everyWords(scanSeconds))}${billWords(account)}.`, doing?.[1]],
      problem: view.check?.error ? `It could not be read: ${view.check.error}` : wrong,
    };
  }
  const tools = (account) => [killButton(ctx, account.id), itemTools(ctx, { title: named(`${SERVICE_NAMES[serviceOf(account)]} account`, account.name), accounts: [account.id], about: () => account })];
  const list = createEditList({ testid: "aws-followed", adds: [], empty: "", fewest: 1, describe, createEditor: (account) => accountEditor(ctx, account), tools, save: (edit) => ctx.save((settings) => withAccounts(settings, edit(settings.accounts))) });
  const choice = accountChoice(ctx, { label: "Add", async take(put) {
    const saved = await ctx.save(() => ({ accounts: put(ctx.costs()) }));
    if (saved) choose(false);
    return saved;
  } });
  const adding = el("div", { className: "aws-adding" }, choice.element), add = makeButton("Add accounts", "aws-followed-add", () => choose(adding.hidden));
  function choose(open) {
    adding.hidden = !open;
    add.textContent = open ? "Cancel" : "Add accounts";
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
