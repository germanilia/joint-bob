// The pencil beside something on the Control panel changes the alert behind it in a box right below it. What the person does not
// want to be told any more is suppressed with one press, and told again with one. Anything else they say in their own words, and
// see before it is saved which of the alerts that it raised would still have come.
import { wordsBox } from "./aws-costs-fields.js";
import { count, createPager, el, refill, ruleWords } from "./aws-costs-format.js";
import { makeButton } from "./relay-ui.js";
import { toast } from "./shell.js";

// ---- what a try says: of every alert whether it would still have come, or null when too little is known of what it told about ----

const VERDICTS = new Map([[true, "would still have come"], [false, "would not have come"], [null, "cannot be tried"]]);

/** "With this change, 1 of the 2 alerts it raised would still have come." */
function effectWords(verdicts) {
  const all = verdicts.length, [come, gone, lost] = [...VERDICTS.keys()].map((verdict) => verdicts.filter((comes) => comes === verdict).length);
  if (!all) return "None of the alerts that are shown came from it, so there is nothing to try it on.";
  const some = (number) => all === 1 ? "the alert it raised" : `${number === all ? "all" : `${number} of the`} ${all} alerts it raised`;
  const effect = come ? `${some(come)} would still have come` : gone > 1 && gone === all ? `none of the ${all} alerts it raised would have come` : gone && `${some(gone)} would not have come`;
  return [effect && `With this change, ${effect}.`, lost > 0 && `${count(lost, "alert")} cannot be tried: too little is known of what ${lost === 1 ? "it" : "they"} told about.`].filter(Boolean).join(" ");
}

// ---- what is suppressed ----

const UNDO_MS = 15_000;
/** Saves what `change(rule)` makes of an alert. */
const saveRule = (ctx, id, change) => ctx.save(({ rules }) => ({ rules: rules.map((rule) => rule.id === id ? change(rule) : rule) }));
const tellWithUndo = (id, words, undo) => toast(words, UNDO_MS, "info", { key: `aws-quiet-${id}`, label: "Undo", run: undo });

/** The list on the page that something is in, by what it is. */
const LISTS = { alert: "alerts", anomaly: "anomalies", suspicion: "suspicions", change: "changes" };
const isListed = (costs, { what, account, id }) => costs[LISTS[what]].some((item) => item.id === id && (item.account ?? null) === account);

/** Has the alert leave something out from now on. `change(rule)` is how the alert is then, and `done` what is said about it. Answers whether that worked. */
async function leaveOut(ctx, { told, away, tune: { place: { rule: id } } }, change, done) {
  const before = ctx.costs().settings.rules.find((rule) => rule.id === id), { id: same, ...changed } = change(before);
  // A host with an earlier version does not know what the kinds of suspicion are called, and would go on telling.
  if (told && before.condition.kind === "suspicion") {
    const tried = await ctx.ask("try-alert", { id, rule: changed });
    if (!tried) return false;
    if (tried.some((one) => one.id === told.id && one.comes)) { toast(`${ctx.machine().name} has an earlier version of Joint Bob, which cannot leave this out. Update it first.`, 8000, "warning"); return false; }
  }
  if (!await saveRule(ctx, id, change)) return false;
  // What is suppressed leaves the lists by itself. What an alert told before it was switched off, or waited for more, is put away.
  const left = away.filter((item) => isListed(ctx.costs(), item)), putAway = (dismissed) => Promise.all(left.map((item) => ctx.ask("dismiss", { item, dismissed })));
  await putAway(true);
  tellWithUndo(id, done, async () => { if (await saveRule(ctx, id, () => before)) await putAway(false); });
  return true;
}

/** An alert for a sentence that stands over what it suppresses, and does not have to say that too. */
export const withoutSuppressed = (rule) => ({ ...rule, condition: { ...rule.condition, except: undefined } });

/** What an alert leaves out, each with a ✕ that has it told again; nothing when it leaves nothing out. */
export function suppressedBy(ctx, { id, condition: { except = [] } }, close = () => {}) {
  async function tellAgain(entry) {
    const before = ctx.costs().settings.rules.find((rule) => rule.id === id), others = except.filter((other) => other !== entry);
    if (!await saveRule(ctx, id, (rule) => ({ ...rule, condition: { ...rule.condition, except: others.length ? others : undefined } }))) return;
    close();
    tellWithUndo(id, `“${entry}” is not suppressed any more.`, () => void saveRule(ctx, id, () => before));
  }
  const chip = (entry) => ctx.canChange() ? el("button", { type: "button", className: "aws-chip", testid: "aws-suppressed-entry", onclick: () => void tellAgain(entry), attrs: { "aria-label": `Tell me about “${entry}” again` } }, entry, " ✕") : el("span", { className: "aws-chip" }, entry);
  return except.length ? el("span", { className: "aws-chips aws-suppressed", testid: "aws-suppressed" }, el("small", {}, "Suppressed:"), except.map(chip)) : null;
}

/** What the alert can leave out with one press; nothing when there is nothing to choose from. */
function choicesOf(ctx, item, close) {
  const choices = item.quiet.map(([words, change, done = `Suppressed: ${words}.`]) => makeButton(words, "aws-quiet-choice", async () => {
    const wait = (isWaiting) => { for (const choice of choices) choice.disabled = isWaiting; };
    wait(true);
    if (await leaveOut(ctx, item, change, done)) close(); else wait(false);
  }));
  return choices.length ? el("div", { className: "aws-quiet", testid: "aws-quiet-choices" }, el("strong", {}, "Suppress messages about"), el("div", { className: "aws-actions" }, choices)) : null;
}

// ---- the box ----

/**
 * The box for the alert behind `item`: what it says now, what it can leave out, the person's words, what it says after them, and
 * what that would have made of the alerts it raised, which `verdicts()` has by their ids. `again()` draws the list around the box
 * when they changed, and `close()` takes the box away.
 */
function createBox(ctx, item, { again, close }) {
  const { quiet = [], tune: { place } } = item, rule = ctx.costs().settings.rules.find(({ id }) => id === place.rule), { id, ...now } = rule, choices = choicesOf(ctx, { ...item, quiet }, close), suppressed = suppressedBy(ctx, rule, close);
  const effect = el("p", { testid: "aws-tune-effect", attrs: { role: "status" } }), problem = el("p", { className: "aws-error", attrs: { role: "alert" } });
  let draft = now, verdicts = new Map();
  function tell(words, tried = []) {
    effect.textContent = words;
    verdicts = new Map(tried.map((one) => [one.id, one.comes]));
    again();
  }
  async function tryOut() {
    const asked = draft;
    tell("Trying it on the alerts it raised…");
    const tried = await ctx.ask("try-alert", { id, rule: asked });
    // An answer about words that were followed by others is not about these.
    if (asked !== draft) return;
    const shown = (tried ?? []).filter((one) => ctx.costs().alerts.some((alert) => alert.id === one.id));
    tell(tried ? effectWords(shown.map(({ comes }) => comes)) : "", shown);
  }
  const words = wordsBox(ctx, { what: "rule", testid: "aws-tune-draft", label: choices ? "Or say in your own words what should change" : "What should change, in your own words", action: "Try it", placeholder: "Nothing about the CI runners, and only from 20 dollars", more: () => ({ rule: draft, issue: place.issue }), take(next) {
    draft = next;
    keep.hidden = false;
    void tryOut();
    return `Changed: ${next.name === now.name ? "" : `It is called “${next.name}”. `}${ruleWords(next)}`;
  } });
  const keep = Object.assign(makeButton("Save", "aws-tune-save", async () => {
    problem.textContent = words.isUnread() ? "What you wrote is not in the alert yet. Press “Try it” first." : "";
    if (words.isUnread()) return;
    keep.disabled = true;
    const saved = await saveRule(ctx, id, () => ({ id, ...draft }));
    keep.disabled = false;
    if (!saved) return;
    toast(`The alert “${draft.name}” is changed.`, 5000);
    close();
  }, "primary compact"), { hidden: true });
  const settings = makeButton("All its settings", "aws-tune-settings", () => { close(); ctx.open("alerts", { ...place, draft }); });
  return {
    element: el("li", { className: "aws-tune", testid: "aws-tune-box" }, el("div", {}, el("strong", { dir: "auto" }, `The alert “${now.name}”`), el("small", { dir: "auto" }, ruleWords(withoutSuppressed(now)))), suppressed, choices, words.element, effect, problem, el("div", { className: "aws-actions" }, keep, settings, makeButton("Cancel", "aws-tune-cancel", close))),
    /** `atChoices`: whoever wants something suppressed, or told again, has something to press, and nothing to write. */
    focus: (atChoices) => atChoices ? (item.isSuppressed ? suppressed : choices).querySelector("button").focus() : words.focus(), verdicts: () => verdicts,
  };
}

// ---- the lists it is in ----

/** What a row is about. What was found comes as `{ anomaly }` or `{ suspicion }` (aws-costs-panels.js allFound). */
const thingOf = (item) => item.anomaly ?? item.suspicion ?? item;
const keyOf = ({ account = null, id }) => `${account}/${id}`;

/** A list of what happened, a page at a time, in which the pencil of a row opens the box below it. `draw(ctx, item)` makes a row. */
export function createEvents(ctx, { testid, size, draw }) {
  const list = el("ul", { className: "aws-events", testid }), here = { ...ctx, tune };
  /** The box that is open, with the key of what it was opened at and the id of its alert. */
  let open = null;
  const isOpenAt = (item) => keyOf(thingOf(item)) === open?.key;
  const pager = createPager(size, `${testid}-pager`, (items) => refill(list, items.flatMap((item) => isOpenAt(item) ? [rowOf(item), open.element] : [rowOf(item)])));

  /** What the last try says of a row: of an alert itself, and of what was found by the newest alert that told about it. */
  function verdictOf(item) {
    const verdicts = open.verdicts(), thing = thingOf(item), alert = thing === item ? item : ctx.costs().alerts.find(({ id, subject }) => verdicts.has(id) && `${subject}|`.startsWith(`${keyOf(thing)}|`));
    return alert && verdicts.get(alert.id);
  }
  function rowOf(item) {
    const row = draw(here, item), comes = open ? verdictOf(item) : undefined;
    if (comes === undefined) return row;
    row.classList.toggle("gone", comes === false);
    row.querySelector("small").after(el("small", { className: "aws-verdict" }, `${thingOf(item) === item ? "It" : "Its alert"} ${VERDICTS.get(comes)}`));
    return row;
  }

  function close(box) {
    if (open !== box) return;
    // The row can be on another page of the list by then.
    box.element.previousElementSibling?.querySelector('[data-testid="aws-tune"]').focus();
    open = null;
    pager.again();
  }
  function tune(item, atChoices = false) {
    const key = keyOf(item.dismiss);
    if (open?.key !== key) {
      const box = { key, rule: item.tune.place.rule, ...createBox(ctx, item, { again: () => pager.again(), close: () => close(box) }) };
      open = box;
      pager.again();
    }
    open.focus(atChoices);
    open.element.scrollIntoView({ block: "nearest" });
  }
  return {
    list, pager: pager.element, first: pager.first, to: pager.to,
    update(items) {
      const at = items.findIndex(isOpenAt), isShown = at >= 0 && list.contains(open.element);
      // It can have been put away meanwhile, and its alert deleted.
      if (at < 0 || !ctx.canChange() || !ctx.costs().settings.rules.some(({ id }) => id === open.rule)) open = null;
      // What is new comes on top, and does not push the box to the next page.
      pager.update(items, open && isShown ? at : -1);
    },
  };
}
