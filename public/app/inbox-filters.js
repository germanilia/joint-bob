// The Inbox's filters and multi-select, for the phone's Home and the "Show all" page (workspace.js draws the rows).
//   Projects : a multi-select of the projects that have conversations; nothing chosen means every project.
//   Sources  : the machines the conversations run on (this machine, a twin, another person's machine); nothing chosen means all.
//   Status   : Needs you, Running, To review, Earlier; nothing chosen means all.
//   Show     : how many Earlier conversations: by default the latest 10 of each project; the person can widen it (25 per project,
//              the last day, week or month, everything). Needs you, Running and To review are never cut: they are live and every
//              one of them stays in sight.
//   Mine     : only the conversations the person wrote in (mine-filter.js), shared with a project's list.
//   Filter   : on the phone the four choices above fold behind one "Filter" button, which counts the ones that narrow the list,
//              so Home starts with its conversations and not with two rows of boxes.
//   Select   : turns the rows into a checklist (workspace.js `cardRow`); the bar then marks the chosen ones as read or deletes them.
//              Mark read applies to the ones To review. Delete skips pinned and starred conversations (nothing may remove them
//              by accident), running ones and other people's, and says so. Move… sends the chosen ones to another machine
//              together (control-moves.js).
// One state, any number of toolbars: a change in one is shown in the others.

import { api } from "./api.js";
import { chooseConversationFeedback } from "./conversation-feedback.js";
import { deleteConversations, isKept } from "./control-marks.js";
import { startMoving } from "./control-moves.js";
import { createMineToggle, mineOnly, onMineChange, passesMine, setMineOnly } from "./mine-filter.js";
import { createMultiSelect } from "./multi-select.js";
import { confirmAction, toast } from "./shell.js";
import { state } from "./state.js";

const RANGE_KEY = "joint-bob-inbox-range";
const DAY = 86_400_000;
const RANGES = [
  { id: "latest-10", label: "Earlier: latest 10 per project", latest: 10 },
  { id: "latest-25", label: "Earlier: latest 25 per project", latest: 25 },
  { id: "day", label: "Earlier: last 24 hours", within: DAY },
  { id: "week", label: "Earlier: last 7 days", within: 7 * DAY },
  { id: "month", label: "Earlier: last 30 days", within: 30 * DAY },
  { id: "all", label: "Earlier: everything" },
];

const keyOf = (card) => `${card.projectId}:${card.conversationId}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function storedRange() {
  try { return RANGES.find((range) => range.id === localStorage.getItem(RANGE_KEY)) ?? RANGES[0]; } catch { return RANGES[0]; }
}

const STATUSES = [
  { value: "needs-you", label: "Needs you" },
  { value: "running", label: "Running" },
  { value: "review", label: "To review" },
  { value: "scheduled", label: "Scheduled" },
  { value: "earlier", label: "Earlier" },
  { value: "done", label: "Done" },
];

/** The machine a conversation runs on: "local" for this one, else its node id. */
const sourceOf = (card) => (card.executionNodeId && card.executionNodeId !== state.localNodeId ? card.executionNodeId : "local");
/** A machine's name, as the clusters it is a member of name it. */
export function sourceName(card) {
  const source = sourceOf(card);
  if (source === "local") return "This machine";
  return state.clusters.flatMap((cluster) => cluster.members).find((member) => member.nodeId === source)?.name || source.slice(0, 8);
}

// The chosen projects are kept in this browser: the desktop column lists only them until the person widens it again.
const PROJECTS_KEY = "joint-bob-inbox-projects";
function storedProjects() {
  try { return new Set(JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "[]")); } catch { return new Set(); }
}
function chooseProjects(values) {
  projects = values;
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify([...projects])); } catch { /* private mode: the choice lasts the page */ }
  emitView();
}
// How the desktop column groups its list: by state (Needs you, Running…), by project, or by folder (a mailbox's folders and subfolders).
const MODE_KEY = "joint-bob-inbox-mode";
const MODES = ["state", "project", "folder"];
function storedMode() {
  try { return MODES.find((mode) => mode === localStorage.getItem(MODE_KEY)) ?? "state"; } catch { return "state"; }
}
let mode = storedMode();
export const inboxMode = () => mode;
export function setInboxMode(next) {
  if (!MODES.includes(next) || next === mode) return;
  mode = next;
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* private mode: the choice lasts the page */ }
  emitView();
}
let projects = storedProjects();
let sources = new Set();
// Labels ("unclassified" or `label:Name`) and worktrees ("project" for none, else the worktree's id) of the conversations; nothing chosen means all.
let labels = new Set();
let worktrees = new Set();
let statuses = new Set();
let range = storedRange();
let selecting = false;
const selected = new Set();
const viewListeners = new Set();
const selectionListeners = new Set();

/** Filters or select mode changed: the rows are drawn again. */
export function onInboxView(listener) { viewListeners.add(listener); }
const emitView = () => { for (const listener of viewListeners) listener(); selectionChanged(); };
onMineChange(emitView);
const selectionChanged = () => { for (const listener of selectionListeners) listener(); };

/** What the drawn rows depend on, to tell whether they must be drawn again. */
export const inboxSignature = () => JSON.stringify([hideAutomations, mineOnly(), mode, [...projects], [...sources], [...statuses], [...labels], [...worktrees], range.id, selecting, [...selected]]);
/** The same without the chosen rows: a list keeps its place while rows are chosen, and starts at the top for other filters. */
export const inboxFilterKey = () => JSON.stringify([hideAutomations, mineOnly(), [...projects], [...sources], [...statuses], [...labels], [...worktrees], range.id, selecting]);
export const isSelecting = () => selecting;
export const isSelected = (card) => selected.has(keyOf(card));

export function toggleSelected(card) {
  const key = keyOf(card);
  if (!selected.delete(key)) selected.add(key);
  selectionChanged();
}

/** Clears every choice of the toolbars: all projects, machines, statuses, labels and worktrees, the default Earlier range, automations and everyone's conversations shown. */
export function resetInboxFilters() {
  projects = new Set();
  try { localStorage.setItem(PROJECTS_KEY, "[]"); } catch { /* private mode: the choice lasts the page */ }
  sources = new Set();
  statuses = new Set();
  labels = new Set();
  worktrees = new Set();
  range = RANGES[0];
  try { localStorage.setItem(RANGE_KEY, range.id); } catch { /* private mode: the choice lasts the page */ }
  hideAutomations = false;
  try { localStorage.setItem(AUTOMATIONS_KEY, "0"); } catch { /* private mode: the choice lasts the page */ }
  setMineOnly(false);
  emitView();
}

/** Applies status, project and source choices. Show all skips the phone's Earlier range. */
export function filterInbox(groupId, cards, allEarlier = false) {
  const mixedStatus = groupId === "pinned" || groupId === "starred";
  if (!mixedStatus && statuses.size && !statuses.has(groupId)) return [];
  const inProjects = cards.filter((card) => shownCard(card) && (!mixedStatus || !statuses.size || statuses.has(card.column))
    && (!projects.size || projects.has(card.projectId)) && (!sources.size || sources.has(sourceOf(card)))
    && (!labels.size || labels.has(card.classification ? `label:${card.classification}` : "unclassified")) && (!worktrees.size || worktrees.has(card.worktree?.id ?? "project")));
  if (groupId !== "earlier" || allEarlier) return inProjects;
  if (range.within) {
    const since = Date.now() - range.within;
    return inProjects.filter((card) => Date.parse(card.updatedAt) >= since);
  }
  if (!range.latest) return inProjects;
  const kept = new Set();
  const taken = new Map();
  for (const card of [...inProjects].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))) {
    const count = taken.get(card.projectId) ?? 0;
    if (count >= range.latest) continue;
    taken.set(card.projectId, count + 1);
    kept.add(card);
  }
  return inProjects.filter((card) => kept.has(card));
}

/* ---------- the actions on the chosen ones ---------- */

// Reviewed and done are marks, kept by this machine and sent to the others: they also take a conversation another machine runs.
// Deleting and moving one stay with its own machine.

async function markRead(cards, afterChange) {
  const targets = cards.filter((card) => card.column === "review" && !card.readOnly && card.path && card.updatedAt);
  if (!targets.length) { toast("No selected conversation can be marked reviewed."); return; }
  const projectIds = [...new Set(targets.map((card) => card.projectId))];
  const results = await Promise.allSettled(projectIds.map((projectId) => api(`/api/projects/${encodeURIComponent(projectId)}/sessions/reviewed-all`, {
    method: "PUT",
    body: JSON.stringify({ sessions: targets.filter((card) => card.projectId === projectId).map((card) => ({ sessionPath: card.path, updatedAt: card.updatedAt })) }),
  })));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) toast.error(failure.reason.message);
  else toast(`Marked ${plural(targets.length, "conversation")} reviewed${targets.length < cards.length ? `; ${cards.length - targets.length} did not need it` : ""}`);
  afterChange();
}

async function markChosenDone(cards, afterChange, finish) {
  const targets = cards.filter((card) => !card.done && card.column !== "done" && card.column !== "running" && !card.turnRunning && !card.readOnly);
  if (!targets.length) { toast("Running, read-only and already done conversations are left unchanged."); return; }
  const skipped = cards.length - targets.length;
  const feedback = await chooseConversationFeedback({ title: `Apply this feedback to ${plural(targets.length, "selected conversation")}.${skipped ? ` ${skipped} will be left unchanged.` : ""}` });
  if (!feedback) return;
  finish();
  const results = await Promise.allSettled(targets.map((card) => api(`/api/projects/${encodeURIComponent(card.projectId)}/sessions/done`, {
    method: "PUT", body: JSON.stringify({ sessionId: card.conversationId, engine: card.harnessId, done: true, feedback }),
  })));
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length) toast.error(`Could not mark ${failures.length} of ${targets.length} done: ${failures[0].reason.message}`);
  else toast(`Marked ${plural(targets.length, "conversation")} done`);
  await afterChange();
}

async function deleteChosen(cards, actions, afterConfirm) {
  const targets = cards.filter((card) => !isKept(card) && card.column !== "running" && !card.turnRunning && !card.readOnly && !card.othersMachine);
  const skipped = cards.length - targets.length;
  if (!targets.length) { toast("Pinned, starred, running and read-only conversations are not deleted here."); return; }
  const confirmed = await confirmAction({
    title: `Delete ${plural(targets.length, "conversation")}?`,
    message: `This cannot be undone.${skipped ? ` ${plural(skipped, "protected, running or read-only conversation")} will be left alone.` : ""}`,
    confirmLabel: "Delete", destructive: true,
  });
  if (!confirmed) return;
  afterConfirm();
  await deleteConversations(targets, actions);
}

/* ---------- the toolbar ---------- */

function button(className, testid, text, run) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.dataset.testid = testid;
  node.textContent = text;
  node.addEventListener("click", run);
  return node;
}

/** Keeps a project multi-select's options (the projects that have conversations) and its chosen values current. */
function projectOptions(select, allCards) {
  let drawn = "";
  return () => {
    const names = new Map(allCards().map((card) => [card.projectId, card.projectName]));
    const options = [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
    // A chosen project that no longer has conversations would hide everything with nothing to untick.
    if (options.length && [...projects].some((id) => !names.has(id))) chooseProjects(new Set([...projects].filter((id) => names.has(id))));
    const drawing = JSON.stringify(options);
    if (drawing !== drawn) { drawn = drawing; select.setOptions(options); }
    select.setValues(projects);
  };
}

/** The desktop column's project filter: the same choice as the toolbars', on its own above the list. */
export function createProjectFilter({ id, allCards }) {
  const select = createMultiSelect({ id: `${id}Projects`, testid: `${id}-projects`, label: "Projects", prompt: "All projects", placeholder: "Search projects" });
  select.onChange(chooseProjects);
  select.root.classList.add("inbox-column-filter");
  const update = projectOptions(select, allCards);
  selectionListeners.add(update);
  return { root: select.root, update };
}
/** Only the chosen projects' conversations (all of them when none is chosen). */
// Conversations the schedules start can be left out of every list of the Inbox (kept in this browser).
const AUTOMATIONS_KEY = "joint-bob-inbox-hide-automations";
let hideAutomations = (() => { try { return localStorage.getItem(AUTOMATIONS_KEY) === "1"; } catch { return false; } })();
export const automationsHidden = () => hideAutomations;
export function setAutomationsHidden(hidden) {
  if (hidden === hideAutomations) return;
  hideAutomations = hidden;
  try { localStorage.setItem(AUTOMATIONS_KEY, hidden ? "1" : "0"); } catch { /* private mode: the choice lasts the page */ }
  emitView();
}
/** The choice as a button: the column's row and the toolbars show the same one. */
export function createAutomationToggle(testid) {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "inbox-automation-toggle";
  toggle.dataset.testid = testid;
  const sync = () => {
    toggle.setAttribute("aria-pressed", String(hideAutomations));
    toggle.textContent = hideAutomations ? "Automations hidden" : "Hide automations";
    toggle.title = hideAutomations ? "Show the conversations that schedules and webhooks start" : "Leave out the conversations that schedules and webhooks start";
  };
  toggle.addEventListener("click", () => setAutomationsHidden(!hideAutomations));
  viewListeners.add(sync);
  sync();
  return toggle;
}
export const shownCard = (card) => !(hideAutomations && card.scheduled) && passesMine(card);
export const inChosenProjects = (cards) => cards.filter((card) => shownCard(card) && (!projects.size || projects.has(card.projectId)));

/**
 * `allCards()` is every conversation the Inbox knows (for the project list and for finding what is chosen), `visibleCards()` the
 * ones listed now (for "All shown"), `afterChange()` reads the board again after Mark read or Delete, and `redraw()` draws the
 * board without the conversations being deleted.
 */
export function createInboxToolbar({ id, allCards, visibleCards, afterChange, redraw, folded = false }) {
  const root = document.createElement("div");
  root.className = "inbox-tools";
  root.dataset.testid = `${id}-tools`;

  const projectSelect = createMultiSelect({ id: `${id}Projects`, testid: `${id}-projects`, label: "Projects", prompt: "All projects", placeholder: "Search projects" });
  projectSelect.onChange(chooseProjects);
  const sourceSelect = createMultiSelect({ id: `${id}Sources`, testid: `${id}-sources`, label: "Sources", prompt: "All sources", placeholder: "Search machines" });
  sourceSelect.onChange((values) => { sources = values; emitView(); });
  const statusSelect = createMultiSelect({ id: `${id}Statuses`, testid: `${id}-statuses`, label: "Status", prompt: "All statuses", placeholder: "Search statuses" });
  statusSelect.setOptions(STATUSES);
  statusSelect.onChange((values) => { statuses = values; emitView(); });

  const labelSelect = createMultiSelect({ id: `${id}Labels`, testid: `${id}-labels`, label: "Labels", prompt: "All labels", placeholder: "Search labels" });
  labelSelect.onChange((values) => { labels = values; emitView(); });
  const worktreeSelect = createMultiSelect({ id: `${id}Worktrees`, testid: `${id}-worktrees`, label: "Worktrees", prompt: "All worktrees", placeholder: "Search worktrees" });
  worktreeSelect.onChange((values) => { worktrees = values; emitView(); });

  const rangeSelect = document.createElement("select");
  rangeSelect.className = "inbox-range";
  rangeSelect.hidden = !folded;
  rangeSelect.dataset.testid = `${id}-range`;
  rangeSelect.setAttribute("aria-label", "Show");
  for (const option of RANGES) rangeSelect.append(new Option(option.label, option.id));
  rangeSelect.addEventListener("change", () => {
    range = RANGES.find((option) => option.id === rangeSelect.value);
    try { localStorage.setItem(RANGE_KEY, range.id); } catch { /* private mode: the choice lasts the page */ }
    emitView();
  });

  const { selectButton, bar } = createInboxSelection({ id, allCards, visibleCards, afterChange, redraw });

  const filters = document.createElement("div");
  filters.className = "inbox-tools-filters";
  filters.dataset.testid = `${id}-filters`;
  const scrim = document.createElement("div");
  scrim.className = "inbox-filter-scrim";
  scrim.hidden = true;
  const closeSheet = () => {
    if (filters.hidden) return;
    filters.hidden = true;
    scrim.hidden = true;
    update();
  };
  if (folded) {
    const grab = document.createElement("span");
    grab.className = "inbox-sheet-grab";
    grab.setAttribute("aria-hidden", "true");
    const sheetHead = document.createElement("div");
    sheetHead.className = "inbox-sheet-head";
    const sheetTitle = document.createElement("strong");
    sheetTitle.textContent = "Filter inbox";
    const resetButton = button("inbox-sheet-reset", `${id}-reset`, "Reset", resetInboxFilters);
    sheetHead.append(sheetTitle, resetButton);
    const doneButton = button("primary inbox-sheet-done", `${id}-done`, "Done", closeSheet);
    filters.append(grab, sheetHead, createMineToggle(`${id}-mine`), projectSelect.root, sourceSelect.root, statusSelect.root, labelSelect.root, worktreeSelect.root, createAutomationToggle(`${id}-automations`), rangeSelect, doneButton);
    scrim.addEventListener("click", closeSheet);
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && !filters.hidden && !document.querySelector(".searchable-select-popover:not([hidden])")) {
        event.preventDefault();
        closeSheet();
      }
    });
  } else {
    filters.append(createMineToggle(`${id}-mine`), projectSelect.root, sourceSelect.root, statusSelect.root, labelSelect.root, worktreeSelect.root, createAutomationToggle(`${id}-automations`), rangeSelect);
  }
  // Folded (the phone's Home): one quiet row with Filter and Select; Filter opens the choices in a bottom sheet.
  const filterButton = button("inbox-filter-toggle", `${id}-filter`, "Filter", () => {
    filters.hidden = !filters.hidden;
    scrim.hidden = filters.hidden;
    update();
  });
  const head = document.createElement("div");
  head.className = "inbox-tools-head";
  if (folded) {
    filters.hidden = true;
    scrim.hidden = true;
    head.append(filterButton, selectButton);
  } else filters.append(selectButton);

  if (folded) root.classList.add("folded");
  root.append(...(folded ? [head, scrim] : []), filters, bar);

  const drawProjects = projectOptions(projectSelect, allCards);
  let sourcesDrawn = "";
  let choicesDrawn = "";
  function update() {
    drawProjects();
    const machines = new Map(allCards().map((card) => [sourceOf(card), sourceName(card)]));
    const sourceOptions = [...machines].map(([value, label]) => ({ value, label })).sort((a, b) => (a.value === "local" ? -1 : b.value === "local" ? 1 : a.label.localeCompare(b.label)));
    const sourceDrawing = JSON.stringify(sourceOptions);
    if (sourceDrawing !== sourcesDrawn) { sourcesDrawn = sourceDrawing; sourceSelect.setOptions(sourceOptions); }
    sourceSelect.setValues(sources);
    const labelOptions = [{ value: "unclassified", label: "Unclassified" }, ...[...new Set([...allCards().map((card) => card.classification).filter(Boolean), ...[...labels].filter((value) => value.startsWith("label:")).map((value) => value.slice(6))])]
      .sort((a, b) => a.localeCompare(b)).map((name) => ({ value: `label:${name}`, label: name }))];
    const worktreeOptions = [{ value: "project", label: "Project folder" }, ...[...new Map(allCards().filter((card) => card.worktree).map((card) => [card.worktree.id, { value: card.worktree.id, label: card.worktree.name }])).values()]
      .sort((a, b) => a.label.localeCompare(b.label))];
    const choicesDrawing = JSON.stringify([labelOptions, worktreeOptions]);
    if (choicesDrawing !== choicesDrawn) { choicesDrawn = choicesDrawing; labelSelect.setOptions(labelOptions); worktreeSelect.setOptions(worktreeOptions); }
    labelSelect.setValues(labels);
    worktreeSelect.setValues(worktrees);
    statusSelect.setValues(statuses);
    rangeSelect.value = range.id;
    const narrowing = [projects.size, sources.size, statuses.size, labels.size, worktrees.size, range !== RANGES[0], hideAutomations, mineOnly()].filter(Boolean).length;
    filterButton.textContent = narrowing ? `Filter · ${narrowing}` : "Filter";
    filterButton.classList.toggle("narrowing", narrowing > 0);
    filterButton.setAttribute("aria-expanded", String(!filters.hidden));
  }
  selectionListeners.add(update);
  update();
  return { root, update };
}

export function createInboxSelection({ id, allCards, visibleCards, afterChange, redraw }) {
  const selectButton = button("inbox-select-toggle", `${id}-select`, "Select", () => {
    selecting = !selecting;
    selected.clear();
    emitView();
  });
  const finish = () => { selected.clear(); selecting = false; emitView(); };
  const count = document.createElement("span");
  count.className = "inbox-bar-count";
  count.dataset.testid = `${id}-selected-count`;
  const chosen = () => allCards().filter((card) => selected.has(keyOf(card)));
  const allShown = button("inbox-bar-button", `${id}-select-all`, "All shown", () => {
    for (const card of visibleCards()) selected.add(keyOf(card));
    emitView();
  });
  const markReadButton = button("inbox-bar-button", `${id}-mark-read`, "Mark reviewed", () => {
    const cards = chosen();
    finish();
    void markRead(cards, afterChange);
  });
  const doneButton = button("inbox-bar-button", `${id}-mark-done`, "Mark done", () => {
    void markChosenDone(chosen(), afterChange, finish).catch((error) => toast.error(error.message));
  });
  const deleteButton = button("inbox-bar-button danger", `${id}-delete`, "Delete", () => {
    const cards = chosen();
    void deleteChosen(cards, { redraw, refresh: afterChange }, finish);
  });
  const bar = document.createElement("div");
  bar.className = "inbox-tools-bar";
  bar.dataset.testid = `${id}-bar`;
  const moveButton = button("inbox-bar-button", `${id}-move`, "Move…", () => {
    const cards = chosen().filter((card) => !card.othersMachine);
    if (!cards.length) { toast("Only your own conversations can be moved to another machine."); return; }
    startMoving(cards, bar, () => { selected.clear(); selecting = false; emitView(); afterChange(); }).catch((error) => toast.error(error.message));
  });
  moveButton.title = "Move the chosen conversations to another machine together";
  bar.append(count, ...(visibleCards ? [allShown] : []), markReadButton, doneButton, ...(visibleCards ? [moveButton] : []), deleteButton);

  function update() {
    selectButton.textContent = selecting ? "Cancel" : "Select";
    selectButton.setAttribute("aria-pressed", String(selecting));
    bar.hidden = !selecting;
    count.textContent = `${selected.size} selected`;
    doneButton.disabled = !selected.size;
    markReadButton.disabled = !selected.size;
    moveButton.disabled = !selected.size;
    deleteButton.disabled = !selected.size;
  }
  selectionListeners.add(update);
  update();
  return { selectButton, bar };
}
