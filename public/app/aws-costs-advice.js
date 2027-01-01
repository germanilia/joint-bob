// What to do about something that the Control panel tells of. It goes by the kind of thing and by what its title says, so it is
// there at once, before any AI has looked: on the page beside the buttons that do it, and in the message that goes to the
// channels (src/server/aws-cost-delivery.ts).

/** What can look suspicious, as src/aws-costs/config.ts SUSPICION_KINDS has it. */
export const SUSPICIONS = {
  new: "New services and regions", gpu: "GPU machines", usage: "Unusual usage", address: "Unknown IP addresses", secrets: "Secrets", database: "Databases", identity: "New users, keys and rights", signin: "Sign-ins", refused: "Refused requests",
  protection: "Protection switched off", public: "Open to the internet", guardduty: "GuardDuty findings",
};

/** What changes something in an account waits for a yes. */
const THEN_WAIT = "Do it once I agree.";
/** The words on a button, and what Bob is told besides them. */
const STEPS = {
  "Find out who it was": "Whose network is the address in, what was done from there before and after, and does that fit what this user does otherwise? Tell me whether it looks like one of us.",
  "Find out why": "Who or what did this, what did they do before and after, and is it used already? Tell me whether it looks planned.",
  "Find out who needs it": "Who started this, what for, and is it used right now?",
  "Find out who uses it": "Who started to use this, what was made there, and what does it cost?",
  "Find the cause": "Which resources are behind this, since when, who started them, and does anybody use them?",
  "Find out what is wrong": "What is behind this, since when, what stands still because of it, and what has to be done first? Change nothing yet.",
  "Plan the upgrade": "Which version should it go to, what of ours has to be changed or tried out before that, and in which order? Change nothing yet.",
  "Find what to save": "What costs most here, and what of it can be stopped, made smaller or bought cheaper? Say for each how much that saves in a month. Change nothing yet.",
  "See who got in": "Did anybody from outside use this since it was opened, and what could they get at?",
  "See what they did": "List everything this user did then, and say whether any of it has to be undone.",
  "Check the second factors": "Which users of this account can sign in without a second factor, and how does each of them get one? Change nothing yet.",
  "Show me how": "Tell me step by step how this user gets a second factor, and how to make it a must for everybody. Change nothing yet.",
  "Check it": "Is this real, what is affected, and what has to be done first?",
  "Look into it": "What is behind this, and what should I do about it?",
  "Lock them out": `First find the key or the session that was used there, and tell me what of ours uses it too. ${THEN_WAIT}`,
  "Change the secret": `First find out what uses it, and tell me how to change it without anything standing still. ${THEN_WAIT}`,
  "Undo it": `First tell me exactly what you would take back or delete, and what uses it by now. ${THEN_WAIT}`,
  "Put it back": `First tell me exactly what you would switch on again or restore. ${THEN_WAIT}`,
  "Close it": `First tell me exactly what you would close, and who gets in that way and should. ${THEN_WAIT}`,
  "Stop it": `First tell me exactly what you would stop, and what is lost or stands still then. ${THEN_WAIT}`,
  "Delete what was made": `First list what was made there and what uses it. ${THEN_WAIT}`,
  "Fix it": `First tell me exactly what you would change, and what stands still meanwhile. ${THEN_WAIT}`,
  "Give it more room": `First tell me exactly what you would make larger or allow more of, and what that costs in a month. ${THEN_WAIT}`,
  "Do this": `First tell me exactly what you would change for this suggestion, and what else that touches. ${THEN_WAIT}`,
};
/** A step by the words on its button. */
export const stepNamed = (label) => ({ label, order: `${label}.\n${STEPS[label]}` });

const ANY = /(?:)/, NOT_YOURS = "somebody else has this key";
/** For each kind the cases, the first that fits: what the title or the text says, what to do, and the steps, the likeliest first. */
const CASES = {
  address: [
    [/credentials of an instance/, "A machine's credentials belong on that machine. Unless one of you copied them, have them locked out now.", "Lock them out", "Find out who it was"],
    [ANY, `Was this you or a colleague on another network? Then nothing is wrong. If not, ${NOT_YOURS}: have it locked out.`, "Find out who it was", "Lock them out"],
  ],
  secrets: [
    [/^AWS refused/, `AWS gave nothing away. Mostly a program lacks a right. If you know of none, ${NOT_YOURS} and looks for what it can read.`, "Find out why", "Lock them out"],
    [ANY, "Do they need this for their work? Then nothing is wrong. If not, have the secret changed, because they know it now.", "Find out why", "Change the secret"],
  ],
  gpu: [
    [/tried to start/, `Nothing runs, and it costs nothing. If none of you tried this, ${NOT_YOURS}.`, "Find out who it was", "Lock them out"],
    [ANY, "It costs money every hour. If none of you needs it, have it stopped.", "Stop it", "Find out who needs it"],
  ],
  identity: [[ANY, "Was this meant? Then nothing is wrong. If not, have it undone: this is how somebody keeps a way in for later.", "Find out why", "Undo it"]],
  protection: [[ANY, "Unless this was planned, have it put back now: attackers do this first.", "Put it back", "Find out why"]],
  public: [[ANY, "Have it closed, unless everybody on the internet is meant to get in.", "Close it", "See who got in"]],
  database: [
    [/used far more/, "A program lost its way, or somebody copies your data. Find out which, and have it stopped.", "Find the cause", "Stop it"],
    [ANY, "Was this planned? Then nothing is wrong. If not, have it looked at now, because your data is in there.", "Find out why", "Undo it"],
  ],
  signin: [
    [/failed sign-ins/, "Unless one of you forgot a password, somebody is guessing. A second factor for every user keeps them out.", "Find out who it was", "Check the second factors"],
    [/failed tries/, "Ask them whether this was them. If not, somebody knows their password: have them locked out.", "Find out who it was", "Lock them out"],
    [/second factor/, "Have them add a second factor, because the password alone lets anybody in who knows it.", "Show me how"],
    [ANY, "If none of you did this, change the root password now. For everyday work, use a user with fewer rights.", "See what they did"],
  ],
  refused: [[ANY, `Mostly a program lacks a right. If you know of none, ${NOT_YOURS} and tries out what it can do.`, "Find out why", "Lock them out"]],
  new: [[ANY, "Did one of you start to use this? Then nothing is wrong. If not, have it looked at: attackers like places that nobody watches.", "Find out who uses it", "Delete what was made"]],
  usage: [[ANY, "Find out what uses so much more. If nobody needs it, have it stopped.", "Find the cause", "Stop it"]],
  guardduty: [[ANY, "GuardDuty knows what attacks look like, so have this checked today.", "Check it", "Stop it"]],
  anomaly: [[ANY, "Does somebody need this? If not, have it stopped: it goes on costing that much until then.", "Find the cause", "Stop it"]],
  spike: [[ANY, "Was this planned? Then nothing is wrong. If not, have it stopped: it goes on costing that much until then.", "Find the cause", "Stop it"]],
  resource: [[ANY, "Does somebody need this? If not, have it stopped before it adds up.", "Find out who needs it", "Stop it"]],
  event: [[ANY, "Was this meant? Then nothing is wrong. If not, have it undone.", "Find out why", "Undo it"]],
  forecast: [
    [/budget ran out/, "Nothing is left of the budget. Stop or shrink what nobody needs, or raise it in Settings.", "Find what to save"],
    [ANY, "There is still time: stop or shrink what nobody needs, or raise the budget in Settings.", "Find what to save"],
  ],
  health: [
    [/find no machine|wants \d/, "What waits for a machine does not run. Mostly a limit is in the way, or AWS has none of that type left.", "Find out what is wrong", "Fix it"],
    [/standard support/, "Upgrade it while you can still choose the day. Until then AWS charges extra for the old version, or upgrades it by itself.", "Plan the upgrade"],
    [/ costs \$/, "See what can be stopped or made smaller.", "Find what to save"],
    [/at its maximum|Free space of|no port left|turned away|^(CPU|Memory|Messages waiting) /, "It is at its limit. Find out what takes so much first: often that is a mistake, and more room only costs more.", "Find the cause", "Give it more room"],
    [ANY, "Something does not work as it should, and people may notice. Find out what is behind it before anything is changed.", "Find out what is wrong", "Fix it"],
  ],
  metric: [[ANY, "Find out what is behind it, and whether it needs somebody now.", "Find out what is wrong", "Fix it"]],
  over: [[ANY, "This is over, so there is nothing to do now.", "Find the cause"]],
};
const COSTS = [[ANY, "See what can be stopped or made smaller.", "Find what to save"]], OTHER = [[ANY, "Find out whether this matters.", "Look into it"]];
Object.assign(CASES, { spend: COSTS, rate: COSTS, increase: COSTS });

/** What an alert that waits for this told of has an end, and then nothing is left to do. A jump has none: what it jumped to stays. */
const ENDS = new Set(["anomaly", "spend", "rate", "forecast", "question", "health", "metric"]);

/** What kind of thing an alert told of, by what it waits for. What looked suspicious has a kind of its own, with which its subject begins (src/aws-costs/rules.ts). */
export function kindOf({ account = "", subject, resolvedAt }, waitsFor) {
  if (waitsFor === "suspicion") return subject.slice(account.length + 1).split("|")[0];
  return resolvedAt !== null && ENDS.has(waitsFor) ? "over" : waitsFor;
}

/** What to do about something of a kind, of which the page says these words; and each step, with what Bob is told to do. */
export function adviceOn(kind, words) {
  const [, advice, ...steps] = (CASES[kind] ?? OTHER).find(([says]) => says.test(words));
  return { advice, steps: steps.map(stepNamed) };
}
