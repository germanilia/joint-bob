// The choices behind “Suppress…” on the Control panel: what an alert can leave out from now on of what it told about, each in
// plain words with how it changes the alert. Anything else the person says in their own words, in the same box
// (aws-costs-tune.js).
import { dollars } from "./aws-cost-charts.js";
import { kindOf, SUSPICIONS } from "./aws-costs-advice.js";
import { checkWords, MONITORS, numbersOf } from "./aws-costs-monitors.js";

// ---- how an alert changes ----

/** It also leaves out whatever has all of these words, or is of the kind of suspicion that is called so (src/aws-costs/rules.ts). */
const without = (words) => (rule) => ({ ...rule, condition: { ...rule.condition, except: [...new Set([...(rule.condition.except ?? []), words])] } });
/** It waits for another amount, or longer. */
const upFrom = (key, amount) => (rule) => ({ ...rule, condition: { ...rule.condition, [key]: amount } });
const switchedOff = ({ name }) => ["anything: switch this alert off", (rule) => ({ ...rule, enabled: false }), `The alert “${name}” is switched off.`];

// ---- what looked suspicious ----

/** What somebody does of each kind. */
const DOES = {
  address: (who) => `unknown addresses of ${who}`, secrets: (who) => `secrets that ${who} reads`, gpu: (who) => `GPU machines that ${who} starts`, identity: (who) => `users, keys and rights that ${who} adds`, public: (who) => `what ${who} opens to the internet`,
  protection: (who) => `protection that ${who} switches off`, database: (who) => `what ${who} does with databases`, signin: (who) => `sign-ins of ${who}`, refused: (who) => `what AWS refuses ${who}`, new: (who) => `services and regions that ${who} starts to use`,
};
/** The words that every alert of a kind has. A host with an earlier version knows no others than these of a kind that has them in its titles, and none of the kinds' names. */
const WORDS = { ...SUSPICIONS, address: "unknown address", secrets: "secret", gpu: "GPU machine", refused: "refused requests" };
/** What is told without anybody who did it: where its name stands in the title and the text, how that is said, and the words that nothing else has. */
const NAMED = {
  usage: [/^(.+): \d+ times the use of /, (service) => `how much ${service} is used`, "times the use"],
  database: [/^The database (\S+) is used/, (name) => `how much ${name} is used`, "used far more"],
  gpu: [/^A GPU machine runs: ([^,]+)/, (name) => `the GPU machine ${name}`, "GPU machine"],
  guardduty: [/\(([^()]+)\)$/, (type) => `findings such as ${type}`, ""],
};

/** Whoever CloudTrail does not name (src/aws-costs/trail.ts NAMELESS). */
const NAMELESS = "unknown";
/** What works from inside AWS can have a name there instead of an address. */
const isAddress = (from) => /^[\d.]+$|:/.test(from);
/** Of a role that a machine took, the title has the role alone: its sessions have other names every time. */
const nameIn = (title, actor) => [actor, actor.split(" / ")[0]].find((name) => name && name !== NAMELESS && title.includes(name));

function ofSuspicion({ kind, title, text, actor, from }) {
  const who = nameIn(title, actor), [pattern, says, words] = NAMED[kind] ?? [], name = pattern?.exec(`${title}\n${text}`)?.[1];
  return [
    kind === "address" && from && [`the unknown address ${from}`, without(`${WORDS.address} ${from}`)],
    who && DOES[kind] && [DOES[kind](who), without(`${who} ${WORDS[kind]}`)],
    name && [says(name), without(`${name} ${words}`.trim())],
    kind === "signin" && from && !who && [`sign-ins from ${from}`, without(`${from} ${WORDS.signin}`)],
    isAddress(from) && [`anything from ${from}`, without(from)],
    who && [`anything ${who} does`, without(who)],
    [`anything under “${SUSPICIONS[kind]}”`, without(SUSPICIONS[kind])],
  ];
}

// ---- costs, resources and events ----

const ofAnomaly = ({ service, region }) => [[service || region, without(service || region)]];
const ofChange = ({ resource: { name }, actor }) => [[name, without(name)], actor && [`anything ${actor} starts`, without(actor)]];
/** What somebody did is told as "dana: CreateRole". */
const ofEvent = ({ title }) => { const [actor, name] = title.split(": "); return [[`${name} by ${actor}`, without(`${actor} ${name}`)], [`${name} by anybody`, without(name)], [`anything ${actor} does`, without(actor)]]; };

/** The amounts in what an alert says, where they stand as "$1,234.50". */
const amountsIn = (words) => [...words.matchAll(/\$([\d,.]*\d)/g)].map(([, amount]) => Number(amount.replaceAll(",", "")));
/** For each kind of alert the amount it waits for, what is less than another one, and how much it told of. An alert about what everything costs has that only in its words (src/aws-costs/rules.ts). */
const LESS = {
  anomaly: ["minUsd", (usd) => `anything under ${usd}`, (thing) => thing?.impact],
  resource: ["minUsdPerHour", (usd) => `anything under ${usd} an hour`, (thing) => thing && thing.after - thing.before],
  spend: ["usd", (usd) => `anything under ${usd}`, (thing, { title }) => amountsIn(title)[0]],
  rate: ["usdPerHour", (usd) => `anything under ${usd} an hour`, (thing, { title }) => amountsIn(title)[0]],
  spike: ["usdPerHour", (usd) => `jumps of less than ${usd} an hour`, (thing, { text }) => amountsIn(text)[0]],
  increase: ["minUsd", (usd) => `days that cost less than ${usd} more`, (thing, { text }) => { const [cost, usual] = amountsIn(text); return cost - usual; }],
};
/** The next round amount, as in $1, $2, $5, $10, $20. */
function roundAbove(usd) {
  const size = 10 ** Math.floor(Math.log10(usd));
  return [1, 2, 5, 10].map((times) => times * size).find((amount) => amount > usd);
}
/** Whatever costs no more than what the alert told of, up to a round amount. What that cost is not always known. */
function ofAmount(kind, thing, alert) {
  const [key, says, costOf] = LESS[kind] ?? [], usd = costOf?.(thing, alert);
  return usd > 0 && [says(dollars(roundAbove(usd))), upFrom(key, roundAbove(usd))];
}

// ---- what a monitor found ----

const MOST_MINUTES = 1440;
/** Only what lasts twice as long, where it has to last at all: `change(minutes)` is how the alert is then. */
const ifItLasts = (minutes, change) => { const longer = Math.min(MOST_MINUTES, minutes * 2); return [`whatever lasts less than ${longer} minutes`, change(longer)]; };
const withChecks = (change) => (rule) => ({ ...rule, condition: { ...rule.condition, checks: change(rule.condition.checks) } });

/** What it looks for stands in the subject, as in "eks.pending|eu-central-1|shop" (src/aws-costs/health.ts). */
function ofHealth({ account, subject, resource }, { type, checks }) {
  const id = subject.slice(account.length + 1).split("|")[0].slice(type.length + 1), check = MONITORS[type].checks[id], chosen = checks[id];
  return [
    [`anything about ${resource}`, without(resource)],
    Object.keys(checks).length > 1 && [`“${checkWords(type, id, chosen)}”, for all of them`, withChecks(({ [id]: gone, ...others }) => others)],
    !check.total && check.says.includes("{minutes}") && ifItLasts(numbersOf(check, chosen).minutes, (minutes) => withChecks((all) => ({ ...all, [id]: { ...chosen, minutes } }))),
  ];
}
const ofMetric = ({ resource }, { by, stat, minutes }) => [by.length > 0 && [`anything about ${resource}`, without(resource)], stat !== "Sum" && ifItLasts(minutes, (longer) => upFrom("minutes", longer))];

// ---- all of it ----

/** What an alert told about can be gone from the page by now. Of what looked suspicious its kind is still known then. */
const OF = {
  suspicion: (thing, alert) => ofSuspicion(thing ?? { kind: kindOf(alert, "suspicion"), title: "", text: "", actor: "", from: "" }),
  anomaly: (thing) => thing ? ofAnomaly(thing) : [], resource: (thing) => thing ? ofChange(thing) : [], event: (thing, alert) => ofEvent(alert),
  // An alert can be made a monitor, and what it told before that is about no resource.
  health: (thing, alert, condition) => alert.resource ? ofHealth(alert, condition) : [], metric: (thing, alert, condition) => alert.resource ? ofMetric(alert, condition) : [],
};
/**
 * What `rule` can leave out, as `[words, change(rule), done]`: `alert` is what it told, when that is known, and `thing` what it
 * told about, when that is still on the page. `done` is what is said afterwards, where that is not made from the words.
 */
export function quietings(rule, thing, alert) {
  const { kind } = rule.condition, choices = [...(OF[kind]?.(thing, alert, rule.condition) ?? []), ofAmount(kind, thing, alert), switchedOff(rule)].filter(Boolean);
  // What it leaves out already is no choice.
  return choices.filter(([, change]) => JSON.stringify(change(rule)) !== JSON.stringify(rule));
}
