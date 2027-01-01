// Form pieces of the AWS costs page: fields that say what they take, plain words the AI turns into a form, when something
// runs, where a message goes, and a list whose rows open an editor in place.
import { createTriggerTab, field, input, select, switchRow } from "./automation-trigger.js";
import { el, nothing, refill, scheduleWords } from "./aws-costs-format.js";
import { makeButton, makeTwoStepButton } from "./relay-ui.js";
import { toast } from "./shell.js";

export const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// ---- the pieces of a form ----

export const hint = (...children) => el("p", { className: "atab-hint" }, children);
export const grid = (...children) => el("div", { className: "atab-grid" }, children);
export const actions = (...children) => el("div", { className: "aws-actions" }, children);
/** One part of an editor, with a heading. */
export const part = (heading, ...children) => el("fieldset", { className: "aws-fieldset" }, el("legend", {}, heading), children);
/** One field that needs less than the whole width. */
export const short = (one) => el("div", { className: "aws-short" }, one);

// ---- what a field takes: the same as the server (src/aws-costs/config.ts), which does not know what the page calls it ----

export const MONEY = { min: 0.01, max: 1_000_000_000, step: "any" }, FROM_ZERO = { min: 0, max: 1_000_000, step: "any" };
export const wholeTo = (max) => ({ min: 1, max, step: 1 });

/** What a field is called; one that stands in a sentence has that sentence. */
const nameOf = (control) => `“${control.getAttribute("aria-label") ?? control.closest(".atab-field").firstElementChild.textContent}”`;
const spoken = (amount) => Number(amount).toLocaleString("en-US");

/** The number in a field, or null when it is empty. */
export function numberIn(control) {
  if (!control.checkValidity()) throw new Error(`${nameOf(control)} takes a ${control.step === "any" ? "" : "whole "}number from ${spoken(control.min)} to ${spoken(control.max)}`);
  return control.value.trim() === "" ? null : Number(control.value);
}

/** What a field has, which must be something. `read` is how it is read. */
export function needed(control, read = numberIn) {
  const value = read(control);
  if (value === null || value.length === 0) throw new Error(`Fill in ${nameOf(control)}`);
  return value;
}

export const partsOf = (control) => [...new Set(control.value.split(",").map((part) => part.trim()).filter(Boolean))];
/** What a field lists with commas between: up to `most` parts of up to `length` characters. */
export function listIn(control, most, length) {
  const parts = partsOf(control);
  if (parts.length > most) throw new Error(`${nameOf(control)} takes up to ${most}`);
  if (parts.some((part) => part.length > length)) throw new Error(`${nameOf(control)} takes up to ${length} characters for each`);
  return parts;
}

/**
 * A box for plain words. The AI puts them into the form below it, which the person then checks. `more()` is what it gets to
 * know besides, and throws what is wrong in the form; `take(draft)` fills the form and answers what it says now.
 */
export function wordsBox(ctx, { what, testid, label = "In your own words", action = "Fill in", placeholder, more = () => ({}), take }) {
  const words = input("text", { maxLength: 1000, placeholder, dir: "auto" }), status = el("small", { attrs: { role: "status" } }), fill = makeButton(action, testid, () => read());
  let reading = Promise.resolve(), taken = "";
  async function read() {
    const wanted = words.value.trim();
    if (wanted.length < 3) { words.focus(); return; }
    let known;
    try { known = more(); } catch (error) { status.textContent = error.message; return; }
    fill.disabled = true;
    status.textContent = "The AI is reading it…";
    const draft = await ctx.ask("draft", { what, words: wanted, timezone: localTimezone(), ...known });
    fill.disabled = false;
    if (draft) taken = wanted;
    status.textContent = draft ? `${take(draft)} Check it before you save.` : "";
  }
  words.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    fill.click();
  });
  return {
    element: el("div", { className: "aws-words" }, field(label, words, `${testid}-words`), fill, status),
    focus: () => words.focus(),
    /** Whether something is in the box that the form below does not have yet. */
    isUnread: () => ![taken, ""].includes(words.value.trim()),
    /** Has the AI read what somebody said elsewhere, one after the other. Without anything said, the person is to write it, below `note`. */
    say(said, note) {
      words.focus();
      status.textContent = note;
      if (said) reading = reading.then(() => { words.value = said.slice(0, words.maxLength); return read(); });
    },
  };
}

/** When something runs: a sentence, and behind "Change" the app's own schedule editor, which leaves the longest intervals to the server. */
export function scheduleField(ctx, testid) {
  const editor = createTriggerTab({ markDirty() {}, state: { trigger: "schedule", item: null } }), within = (name) => editor.element.querySelector(`[data-testid="automation-interval-${name}"]`), intervals = { minutely: within("minutes"), hourly: within("hours") };
  [intervals.minutely.max, intervals.hourly.max] = [1440, 168];
  const sentence = el("b", { testid }), problem = el("small", { className: "aws-error", attrs: { role: "alert" } });
  let schedule = null;
  const show = (next) => {
    schedule = next;
    sentence.textContent = scheduleWords(next);
    editor.fill({ schedule: next, enabled: true, nextRun: Date.now() });
  };
  const box = el("div", { className: "aws-schedule", hidden: true }, wordsBox(ctx, { what: "schedule", testid: `${testid}-draft`, placeholder: "Every 10 minutes on workdays, but not at night", take(draft) { show(draft.schedule); return "Filled in."; } }).element, editor.element);
  function read() {
    if (box.hidden) return schedule;
    const next = editor.read({ trigger: "schedule" }).schedule;
    if (intervals[next.frequency]) numberIn(intervals[next.frequency]);
    return next;
  }
  const change = makeButton("Change", `${testid}-change`, () => {
    problem.textContent = "";
    if (!box.hidden) {
      try { show(read()); } catch (error) { problem.textContent = error.message; return; }
    }
    box.hidden = !box.hidden;
    change.textContent = box.hidden ? "Change" : "Done";
  });
  return { element: el("div", { className: "aws-schedule-field" }, el("div", { className: "aws-schedule-line" }, sentence, change), problem, box), fill: show, read };
}

/** Where a message goes: the channels Joint Bob already has. */
export function channelsField(ctx, testid) {
  const { ntfy: servers, telegram: groups, machineCredentials: isAdmin } = ctx.options(), { name: machine } = ctx.machine(), row = (label, hint, name) => switchRow(label, hint, `${testid}-${name}`, true);
  const inApp = row("In Joint Bob", "On the open pages of this machine and of the one that reads the costs, when a project is open in them.", "in-app"), push = row("Push notification", "To your devices that get this project's notifications.", "push");
  const ntfy = row("ntfy", servers.length ? "" : `Add a server in Settings → Notifications on ${machine} first.`, "ntfy"), telegram = row("Telegram", groups.length ? "" : isAdmin ? `Connect a group to an assistant team on ${machine} first.` : `Only the admin of ${machine} can choose its groups.`, "telegram");
  const server = select(servers.map(({ id, name }) => [id, name])), topic = input("text", { maxLength: 64, placeholder: "aws-costs" }), group = select(groups.map(({ teamId, chatId, bot }) => [`${teamId} ${chatId}`, `@${bot}, group ${chatId}`]));
  const topicFields = el("div", { className: "atab-grid" }, field("Server", server, `${testid}-ntfy-server`), field("Topic", topic, `${testid}-ntfy-topic`)), groupField = field("Group", group, `${testid}-telegram-group`);
  const sync = () => { topicFields.hidden = !ntfy.input.checked; groupField.hidden = !telegram.input.checked; };
  const element = el("div", { className: "aws-channels", onchange: sync }, inApp.row, push.row, ntfy.row, topicFields, telegram.row, groupField);
  return {
    element,
    fill(channels) {
      inApp.input.checked = channels.inApp;
      push.input.checked = channels.push;
      ntfy.input.checked = channels.ntfy !== null;
      telegram.input.checked = channels.telegram !== null;
      ntfy.input.disabled = !servers.length && !channels.ntfy;
      telegram.input.disabled = !groups.length && !channels.telegram;
      if (channels.ntfy) [server.value, topic.value] = [channels.ntfy.serviceId, channels.ntfy.topic];
      if (channels.telegram) group.value = `${channels.telegram.teamId} ${channels.telegram.chatId}`;
      sync();
    },
    read() {
      if (ntfy.input.checked && !(server.value && topic.value.trim())) throw new Error("Choose the ntfy server and the topic");
      if (telegram.input.checked && !group.value) throw new Error("Choose the Telegram group");
      const [teamId, chatId] = group.value.split(" ");
      return { inApp: inApp.input.checked, push: push.input.checked, ntfy: ntfy.input.checked ? { serviceId: server.value, topic: topic.value.trim() } : null, telegram: telegram.input.checked ? { teamId, chatId } : null };
    },
  };
}

const boxesIn = (control) => [...control.querySelectorAll('input[type="checkbox"]')];
/** Several of a few, each `[value, label]`. */
export const checklist = (legend, testid, choices) => el("fieldset", { className: "aws-fieldset aws-sections" }, el("legend", {}, legend), choices.map(([value, label]) => el("label", {}, el("input", { type: "checkbox", value, testid: `${testid}-${value}` }), label)));
export const ticked = (control) => boxesIn(control).filter((box) => box.checked).map((box) => box.value);
export const tick = (control, values) => { for (const box of boxesIn(control)) box.checked = values.includes(box.value); };

/** Which accounts of the board something is about. With one account there is nothing to choose. */
export function accountsField(ctx, testid, chosen) {
  const { accounts } = ctx.costs().settings, element = checklist("About these accounts (none chosen means all)", `${testid}-account`, accounts.map(({ id, name }) => [id, name]));
  tick(element, chosen);
  element.hidden = accounts.length < 2;
  return { element, fill: (ids) => tick(element, ids), read: () => ticked(element) };
}

/** All that is filled in, chosen and pressed in an editor. */
const contentOf = (editor) => JSON.stringify([...editor.querySelectorAll("input, select, textarea, button")].map(({ value, checked, ariaPressed }) => [value, checked, ariaPressed]));

/** The same items, one of them with changes. */
const changed = (items, id, changes) => items.map((item) => item.id === id ? { ...item, ...changes } : item);

/**
 * Things a person set up, each a row with a switch and an editor in place. `adds` are the ways to begin a new one, each
 * `[label, testid, make]`; `describe(item)` answers `{ lines, problem }`, `createEditor(item)` `{ element, read() }` whose
 * `read` throws what is missing, and may take a while, `save(edit)` whether it was saved: `edit` makes the new items from
 * those there are by then, so that no other change is undone. `fewest`: so many have to stay. `tools(item)` is what stands beside an item besides Edit.
 */
export function createEditList({ testid, adds, empty, fewest = 0, describe, createEditor, save, tools = () => null }) {
  let items = [], editing = null, editor = null, isTouched = null, form = null, mayChange = false, saving = 0;
  const list = el("ul", { className: "aws-list", testid }), none = nothing(empty), add = el("div", { className: "aws-actions" }, adds.map(([label, name, make]) => makeButton(label, name, () => open(make()))));
  const open = (item) => {
    editing = item;
    form = item && editorRow(item);
    draw();
    (list.querySelector(".aws-editor") ?? add.querySelector("button"))?.focus();
  };
  const isKnown = (among, item) => among.some(({ id }) => id === item.id);
  /** The rows stay as the person left them until everything they changed is saved. */
  async function store(edit) {
    saving += 1;
    const saved = await save(edit);
    saving -= 1;
    if (!saving) draw();
    return saved;
  }

  function editorRow(item) {
    editor = createEditor(item);
    const { element, read } = editor, atFirst = contentOf(element), problem = el("p", { className: "aws-error", attrs: { role: "alert" } });
    isTouched = () => contentOf(element) !== atFirst;
    const keep = makeButton("Save", `${testid}-save`, async () => {
      let changes = null;
      problem.textContent = "";
      keep.disabled = true;
      try { changes = await read(); } catch (error) { problem.textContent = error.message; }
      // It can have been deleted elsewhere while it was edited here.
      if (changes && await store((now) => isKnown(now, item) ? changed(now, item.id, changes) : [...now, { ...item, ...changes }])) open(null);
      keep.disabled = false;
    }, "primary compact");
    const remove = isKnown(items, item) && items.length > fewest && makeTwoStepButton({ label: "Delete", armedLabel: "Delete it?", testid: `${testid}-delete`, onConfirm: async () => { if (await store((now) => now.filter(({ id }) => id !== item.id))) open(null); } });
    return el("li", { className: "aws-editor", tabIndex: -1, testid: `${testid}-editor` }, element, problem, el("div", { className: "aws-actions" }, keep, makeButton("Cancel", `${testid}-cancel`, () => open(null)), remove));
  }

  function row(item) {
    const { lines, problem } = describe(item), { row: name, input: on } = switchRow(item.name, "", `${testid}-enabled`, true);
    name.querySelector("b").dir = "auto";
    // As an attribute, by which refill() sees that it changed.
    on.defaultChecked = item.enabled;
    on.disabled = !mayChange;
    on.setAttribute("aria-label", `${item.name}: on`);
    on.addEventListener("change", async () => {
      const enabled = on.checked;
      if (!await store((now) => changed(now, item.id, { enabled }))) on.checked = !enabled;
    });
    return el("li", { testid: `${testid}-item` }, el("div", { className: "aws-list-text" }, name, lines.filter(Boolean).map((line) => el("small", {}, line)), problem && el("small", { className: "aws-problem" }, problem)),
      el("div", { className: "aws-list-tools" }, mayChange && makeButton("Edit", `${testid}-edit`, () => open(items.find(({ id }) => id === item.id))), tools(item)));
  }

  function draw() {
    // Whoever opens another view does not wait for a save. This one is drawn when it is opened again, from what there is then.
    if (!list.isConnected) return;
    const shown = editing && !isKnown(items, editing) ? [...items, editing] : items;
    refill(list, shown.map((item) => item.id === editing?.id ? form : row(item)));
    none.hidden = shown.length > 0;
    add.hidden = !mayChange || editing !== null;
  }
  return {
    element: el("div", { className: "aws-edit-list atab" }, list, none, add),
    /** What was saved, here or elsewhere. An open editor stays as it is among the others. */
    update(next, may) {
      items = next;
      mayChange = may;
      if (!saving) draw();
    },
    /** Opens the editor of one of them, by its id, or of a new one. `hint` is for the editor. One that is open already stays, with what was typed in it; one in which nothing was changed makes room for another. */
    edit(wanted, hint) {
      const isNew = typeof wanted !== "string", item = isNew ? wanted : items.find(({ id }) => id === wanted) ?? null, isOther = editing !== null && (isNew ? isKnown(items, editing) : editing.id !== wanted);
      if (isOther && isTouched()) {
        toast("Save or cancel what you are editing here first.", 8000, "warning");
        list.querySelector(".aws-editor").focus();
        return;
      }
      if (!item) { toast("It is not there any more.", 8000, "warning"); return; }
      if (!editing || isOther) open(item);
      if (hint) editor.tell(hint);
    },
  };
}
