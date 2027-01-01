// What stands beside everything on the Control panel. Bob's button opens his chat about that very thing, with what the page knows
// about it and the keys that reach it. The pencil changes the alert behind it (aws-costs-tune.js), or what the AI goes by, in the
// person's own words. Below what somebody is told about is what to do about it, with a button for each step.
import { adviceOn, kindOf } from "./aws-costs-advice.js";
import { askBobAbout } from "./bob-subject.js";
import { anomalyWords, channelWords, conditionWords, drawn, el, SERVICE_NAMES, serviceOf } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { quietings } from "./aws-costs-quiet.js";
import { makeButton } from "./relay-ui.js";
import { toast } from "./shell.js";

// ---- what tells about something, and can be changed ----

/** The server takes this much of what the person looks at. */
const ISSUE_LENGTH = 2000;
const issueOf = (...lines) => lines.filter(Boolean).join("\n").slice(0, ISSUE_LENGTH);

/** `label` is for a sentence, `hint` for the pencil; `tab` and `place` are where it is changed. */
const alertNamed = (rule, issue) => ({ label: `the alert “${rule.name}”`, hint: `Edit the alert “${rule.name}”`, tab: "alerts", place: { rule: rule.id, issue } });
const newAlert = (kind, issue) => ({ label: "a new alert", hint: "Add an alert for this", tab: "alerts", place: { kind, issue } });
/** What the AI is asked to pay attention to; `finding` is what it said, when it is about that. */
export const analysisWords = (finding = "") => ({ label: "what the AI pays attention to", hint: finding ? "Tell the AI what to make of this" : "Edit what the AI pays attention to", tab: "settings", place: { analysis: finding } });

/** The alert that tells about something in an account: the one that suppresses it or covers it, else the first of that kind, else one that is still to be made. `tells` is whether it would. */
function alertBehind({ settings: { rules } }, kind, { account, suppressedBy }, covers, issue) {
  const those = rules.filter(({ condition }) => condition.kind === kind), covering = those.find(({ id, enabled, accounts, condition }) => suppressedBy ? id === suppressedBy : enabled && (!accounts.length || accounts.includes(account)) && covers(condition)), rule = covering ?? those[0];
  return rule ? { ...alertNamed(rule, issue), tells: rule === covering } : newAlert(kind, issue);
}

const SEVERITIES = ["low", "medium", "high"];

// ---- the items: each with its name in a sentence, what is known about it, the accounts it is in, and what tells about it ----

const NAME_LENGTH = 160;
export const named = (what, name) => `the ${what} “${name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH)}…` : name}”`;

/** What the server knows a thing by when it is put away. */
const itemOf = (what, title, { account = null, id }) => ({ what, account, id, title });
/** Whether an alert told about a thing in an account. How bad that was then follows its id (src/aws-costs/rules.ts). */
const toldAbout = ({ subject }, { account, id }) => `${subject}|`.startsWith(`${account}/${id}|`);

/** What of a thing the alert `tune` can leave out, and what is put away with it: the thing itself, and the newest alert about it. */
function quietAbout({ settings: { rules }, alerts }, tune, thing, item) {
  const told = alerts.find((alert) => toldAbout(alert, thing));
  return tune.tells ? { isSuppressed: Boolean(thing.suppressedBy), quiet: quietings(rules.find(({ id }) => id === tune.place.rule), thing), told, away: [item, ...(told ? [itemOf("alert", told.title, told)] : [])] } : {};
}

export const anomalySubject = (costs, anomaly) => {
  const { account, impact, region, causes, explanation, to } = anomaly, title = anomalyWords(anomaly), dismiss = itemOf("anomaly", title, anomaly);
  const tune = alertBehind(costs, "anomaly", anomaly, ({ minUsd }) => impact >= minUsd, issueOf(title, region && `In ${region}`, ...causes, explanation));
  return { title: named("anomaly", title), dismiss, accounts: [account], about: () => anomaly, tune, ...adviceOn(to === null ? "anomaly" : "over", title), ...quietAbout(costs, tune, anomaly, dismiss) };
};

export const suspicionSubject = (costs, suspicion) => {
  const { account, kind, severity, title, text, actor, from, region, service } = suspicion, dismiss = itemOf("suspicion", title, suspicion);
  const tune = alertBehind(costs, "suspicion", suspicion, ({ severity: least, kinds }) => SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(least) && (!kinds.length || kinds.includes(kind)), issueOf(title, text, actor && `By ${actor}`, from && `From ${from}`, region && `In ${region}`, service));
  return { title: named("suspicion", title), dismiss, accounts: [account], about: () => suspicion, tune, ...adviceOn(kind, `${title}\n${text}`), ...quietAbout(costs, tune, suspicion, dismiss) };
};

/** An alert as it is set up, the way Bob reads it. */
const definition = ({ name, enabled, condition, channels, repeatHours }) => ({ name, enabled, waits_for: conditionWords(condition), condition, ...(channels ? { tells: channelWords(channels) } : {}), repeatHours });

export const alertSubject = ({ settings: { rules }, anomalies, suspicions, changes }, alert) => {
  const { title, text, account } = alert, rule = rules.find(({ id }) => id === alert.ruleId), dismiss = itemOf("alert", title, alert);
  // What it is about can be on the page too, with more about it.
  const [what, thing] = [["anomaly", anomalies], ["suspicion", suspicions], ["change", changes]].map(([kind, things]) => [kind, things.find((item) => toldAbout(alert, item))]).find(([, found]) => found) ?? [];
  return {
    title: named("alert", title), dismiss, accounts: account ? [account] : [], tune: rule && alertNamed(rule, issueOf(title, text)), about: () => ({ ...alert, ...(rule ? {} : { alert_behind_it: "deleted" }), what_it_is_about: thing }), thing,
    ...adviceOn(kindOf(alert, rule?.condition.kind), `${title}\n${text}`), ...(rule?.enabled ? { quiet: quietings(rule, thing, alert), told: alert, away: [dismiss, ...(thing ? [itemOf(what, title, thing)] : [])] } : {}),
  };
};

export const ruleSubject = (costs, rule) => ({ title: named("alert", rule.name), accounts: rule.accounts, tune: alertNamed(rule), about: () => ({ name: rule.name, watches: costs.monitors?.[rule.id], raised: costs.alerts.filter(({ ruleId }) => ruleId === rule.id).slice(0, 10) }) });
export const rulesFacts = ({ settings: { rules } }) => rules.map(definition);
/** The alert that tells about an item, when there is one. */
const behind = ({ settings: { rules } }, { place }) => { const rule = rules.find(({ id }) => id === place.rule); return rule ? { alert_behind_it: definition(rule) } : {}; };

// ---- what Bob is told ----

/** How one gets into an account. The role and the profiles of a machine are only there. */
function wayIn({ kind, accountId, name, roleArn, externalId, base }, machine, service) {
  switch (kind) {
    case "account": return `with the ${SERVICE_NAMES[service]} key of the secret account ${accountId}`;
    case "instance-role": return `with the role of the machine ${machine}`;
    case "profile": return `with the AWS profile “${name}” of the machine ${machine}`;
    case "role": return `by taking the role ${roleArn}${externalId ? ` with the external ID ${externalId}` : ""}, ${wayIn(base, machine, service)}`;
  }
}
const keysIn = ({ kind, accountId, base }) => kind === "role" ? keysIn(base) : kind === "account" ? [accountId] : [];

/** How the kill switch of an account went last, without the long list of what is gone. */
const killFacts = ({ going, last }) => ({ at_work_now: going, used_last: last && { ...last, gone: last.gone.length } });

/** Someone who may only look does not get to know how the accounts are reached. */
function accountFacts({ accounts }, account, machine) {
  const { id, credentials, regions, tag, members } = account, service = serviceOf(account), { name, awsId, title, enabled, check, sources, billed, hourly, spent, forecast, kill } = accounts.find((item) => item.id === id);
  const own = service === "openai" ? { organization_of_openai: title, organization_id: awsId, only_its_projects: members } : { aws_account: awsId, regions, tag };
  return { name, ...own, ...(credentials ? { get_in: wayIn(credentials, machine, service) } : {}), ...(kill ? { kill_switch: killFacts(kill) } : {}), enabled, last_reading: check, could_not_be_read: Object.entries(sources).flatMap(([source, { error }]) => error ? [`${source}: ${error}`] : []), bill_is_read: billed, hourly, spent_this_month: spent, forecast };
}

const SOME = 10;
/** How things are on the board besides, what matters most first. */
const boardFacts = ({ forecast: { days, ...month }, live, anomalies, suspicions, changes, alerts }) => ({
  right_now: live && { at: live.at, hourly: live.hourly, services: [...live.services].sort((left, right) => right.hourly - left.hourly).slice(0, SOME) }, this_month: month, latest_changes: changes.slice(0, SOME),
  latest_alerts: alerts.slice(0, SOME).map(({ account, title, rule, at, resolvedAt }) => ({ account, title, rule, at, resolvedAt })), anomalies: anomalies.slice(0, SOME), suspicions: suspicions.slice(0, SOME).map(({ events, ...suspicion }) => suspicion),
});

/** The server takes this many characters. */
const MOST = 60_000;
const UNITS = "Amounts are US dollars. hourly, before and after are dollars an hour, and an anomaly's actual and expected are for its `per`; its impact is what it has cost more than usual so far. Times are in the user's time zone.";
/** Milliseconds, which a model would have to count. */
const TIMES = new Set(["at", "endedAt", "last", "from", "to", "happenedAt", "resolvedAt", "sentAt"]);
/** What only the page itself goes by. */
const INTERNAL = new Set(["ruleId", "subject"]);
const timeWords = (at) => new Date(at).toLocaleString("sv-SE", { timeZoneName: "short" });

/** All of it as JSON. The first parts matter most: a later one that does not fit any more stays out. */
function written({ accounts }, parts) {
  const names = new Map(accounts.map(({ id, name }) => [id, name])), plain = (key, value) => INTERNAL.has(key) ? undefined : key === "account" ? names.get(value) : typeof value !== "number" ? value : TIMES.has(key) ? timeWords(value) : Number(value.toPrecision(6));
  let text = "";
  for (const [name, part] of Object.entries(parts)) {
    const next = `${text && ",\n"}${JSON.stringify(name)}: ${JSON.stringify(part, plain)}`;
    if (text.length + next.length < MOST - 2) text += next;
  }
  return `{${text}}`;
}

/** The button that was pressed last. The page makes room for Bob's window and gets it back when he goes: what he was asked about stays where it is. */
let pressed = null;
window.addEventListener("bob-room-changes", () => {
  if (!pressed?.isConnected) return;
  const page = pressed.closest(".aws-body"), { top } = pressed.getBoundingClientRect(), laidOut = new ResizeObserver(() => { page.scrollTop += pressed.getBoundingClientRect().top - top; });
  laidOut.observe(page.querySelector(".aws-content"));
  // The charts are drawn for their new width a moment after everything else.
  setTimeout(() => laidOut.disconnect(), 300);
});

/** Without anything that tells about an item, words can still make a new alert. With an `order` Bob begins at once. */
function askBob(ctx, { title, about, accounts, tune = newAlert("spend", title) }, button, order) {
  pressed = button;
  const costs = ctx.costs(), project = ctx.project(), concerned = costs.settings.accounts.filter(({ id }) => (accounts.length ? accounts : costs.picked).includes(id));
  askBobAbout({
    title, projectId: project.id, open: () => void openProjectCosts(project.id), secretAccountIds: [...new Set(concerned.flatMap(({ credentials }) => credentials ? keysIn(credentials) : []))],
    data: written(costs, { units: UNITS, what_they_look_at: about(), ...behind(costs, tune), accounts: concerned.map((account) => accountFacts(costs, account, ctx.machine().name)), ...boardFacts(costs) }),
    tune: ctx.canChange() ? { label: tune.label, run: (words) => openProjectCosts(project.id, tune.tab, { ...tune.place, words }) } : null, order,
  });
}

// ---- the buttons: `pencil` is false where there is an Edit button already ----

const hat = () => el("img", { src: "/icon-mark.svg", alt: "" });
const iconButton = (testid, label, icon, onclick) => el("button", { type: "button", className: "aws-icon-button", title: label, testid, onclick, attrs: { "aria-label": label } }, icon);
/** An alert that is there is changed right below the item, and anything else where it is set up. */
const change = (ctx, item, { tab, place }) => place.rule ? ctx.tune(item) : ctx.open(tab, place);
const tuneButton = (ctx, item) => { const { tune, pencil = true } = item; return tune && pencil && ctx.canChange() && iconButton("aws-tune", tune.hint, drawn('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"></path></svg>'), () => change(ctx, item, tune)); };

const DISMISSED_MS = 8000;
/** Puts an item away, on every device. The row leaves at once; the page is read again after the answer, also after a refusal. */
async function dismiss(ctx, item, button) {
  button.closest("li, .aws-notice").hidden = true;
  if (!await ctx.ask("dismiss", { item, dismissed: true })) return;
  toast(`Dismissed “${item.title}”`, DISMISSED_MS, "info", { key: `aws-dismissed-${item.what}-${item.id}`, label: "Undo", run: () => void ctx.ask("dismiss", { item, dismissed: false }) });
}
/** `dismiss` is what the server knows the item by: `what` it is, the `account` it is in or null, its `id` and its `title`. */
const dismissButton = (ctx, item) => item && ctx.canChange() && iconButton("aws-dismiss", `Dismiss “${item.title}”`, drawn('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>'), ({ currentTarget }) => void dismiss(ctx, item, currentTarget));

/** What to do about an item, and the buttons for it. With each step Bob opens a conversation that begins at once; before anything is changed in an account, it says what and waits for a yes. */
export function nextSteps(ctx, item) {
  const { advice, steps, quiet = [], isSuppressed } = item, isTold = quiet.length > 0 && ctx.canChange();
  return [
    advice && el("p", { className: "aws-advice" }, el("b", {}, "What to do: "), advice),
    el("div", { className: "aws-actions" }, steps.length > 0 && el("span", {}, "Open a conversation:"), steps.map(({ label, order }) => makeButton(label, "aws-step", ({ currentTarget }) => askBob(ctx, item, currentTarget, order))), isTold && makeButton(isSuppressed ? "Tell me again…" : "Suppress…", "aws-quiet", () => ctx.tune(item, true), "aws-link")),
  ];
}

/** Beside an item. */
export const itemTools = (ctx, item) => el("div", { className: "aws-item-tools" }, tuneButton(ctx, item), iconButton("aws-ask-bob", `Ask Bob about ${item.title}`, hat(), ({ currentTarget }) => askBob(ctx, item, currentTarget)), dismissButton(ctx, item.dismiss));

/** In the heading of a panel or over a view, where there is room for words. */
export const headTools = (ctx, item) => [tuneButton(ctx, item), el("button", { type: "button", className: "ghost compact aws-ask-bob", testid: "aws-ask-bob-panel", onclick: ({ currentTarget }) => askBob(ctx, item, currentTarget), attrs: { "aria-label": `Ask Bob about ${item.title}` } }, hat(), el("span", {}, "Ask Bob"))];
export const askablePanel = (ctx, title, subject, ...parts) => el("section", { className: "aws-panel" }, el("header", {}, el("h3", {}, title), el("div", { className: "aws-panel-tools" }, headTools(ctx, { ...subject, accounts: [] }))), parts);
