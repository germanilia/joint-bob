// Control center: the Automations tab. Every scheduled task, webhook and Bob report in one table that follows the
// board's project filter, as one scrolling list. Toggling and deleting go through /api/control-center/automations.
// Scheduled tasks and webhooks are automations with their own full editor (automation-editor.js); Bob reports keep a compact form here.
import { api } from "./api.js";
import { openAidlcWizard } from "./aidlc.js";
import { closeAutomationEditor, mountAutomationEditor, openAutomationEditor, prefetchAutomationOptions } from "./automation-editor.js";
import { onPageWake, pageActive } from "./paced.js";
import { automationAlerts, createAutomationFilters, createAutomationFlowView, openConversation, renderCharacterAvatar } from "./automation-flow.js";
import { isControlCenterOpen, saveControlCenter, refreshControlCenter } from "./control-center.js";
import { popMenu } from "./control-marks.js";
import { createControlViewElement, registerControlView, showControlView } from "./control-views.js";
import { setMobileView } from "./layout.js";
import { createFittedList, makeButton, makeNode } from "./relay-ui.js";
import { menuIcon } from "./icons.js";
import { chooseOption, confirmAction, toast } from "./shell.js";
import { state } from "./state.js";

const BASE = "/api/control-center/automations";
const KIND_LABEL = { schedule: "schedule", webhook: "webhook", bob: "Bob" };
const REPORT_TIMES = { morning: "08:00", evening: "19:00" };
const REPORT_NAMES = { morning: "Morning report", evening: "Evening report" };
const LAST_STATES = {
  ok: ["ok", "ok"], failed: ["Failed", "bad"], running: ["Running now", "ok"], never: ["Not run yet", ""], paused: ["Paused", ""], skipped: ["Skipped", "warn"], refused: ["Refused", "bad"],
};

let data = { rows: [], projects: [], errors: [], notices: [], conflicts: [], timezone: "UTC" };
let loading = null;
let filterKey = "";
let liveFilterStale = false;
const VIEW_STORAGE_KEY = "jb.automations.view";
// Until the person chooses, a computer shows the flows and a phone the list.
let viewMode = localStorage.getItem(VIEW_STORAGE_KEY) ?? (matchMedia("(max-width: 700px)").matches ? "table" : "flow");

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const testid = (node, id) => { node.dataset.testid = id; return node; };

function ago(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** A row follows the project filter when it belongs to a chosen project; a Bob report that covers every project always shows. */
function matchesFilter(row, filter) {
  if (!filter.length) return true;
  if (row.kind === "bob" && !row.projectIds.length) return true;
  return row.projectIds.some((id) => filter.includes(id));
}

/** Whose automations the list shows. */
const SCOPES = [
  ["all", "Everything", () => true, "Every automation and report"],
  ["project", "Project", (row) => row.scope === "project" && !row.aidlc, "Made for one project by you or an agent"],
  ["aidlc", "AI-DLC", (row) => row.aidlc, "Created by a project's AI-DLC setup, which keeps their instructions"],
  ["general", "General", (row) => row.scope === "general", "Not tied to a project: your assistants' automations and reports on every project"],
];
let scopeFilter = "all";

const inScope = (row) => SCOPES.find(([id]) => id === scopeFilter)[2](row);
const visibleRows = () => data.rows.filter((row) => matchesFilter(row, state.controlCenter.filter) && inScope(row));

// ── Layout ────────────────────────────────────────────────────────────────────────────────────────────

function iconButton(icon, label, id, onClick) {
  const button = makeNode("button", "ghost automation-more");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.dataset.testid = id;
  button.append(menuIcon(icon));
  button.addEventListener("click", (event) => { event.stopPropagation(); onClick(); });
  return button;
}

const root = createControlViewElement("automations");
root.classList.add("automations");
const head = makeNode("div", "automations-head");
const heading = makeNode("div");
const lead = testid(makeNode("p", "automations-hint"), "automations-lead");
heading.append(makeNode("h2", "", "Automations"), lead);
const headButtons = makeNode("div", "automations-head-buttons");
const newAutomation = makeButton("New automation", "automations-new-automation", () => openAutomationEditor({ projectId: state.controlCenter.filter[0] ?? null }), "primary compact");
const alertsKey = () => "jb.automationAlerts." + state.accountId;
const alertsEnabled = () => localStorage.getItem(alertsKey()) !== "off";
const pageMenu = iconButton("more", "More", "automations-menu", () => popMenu(pageMenu, [
  { label: "New Bob report…", testid: "automations-new-bob", run: () => openForm(null) },
  { label: "Refresh", testid: "automations-refresh", run: () => load().catch((error) => toast.error(error.message)) },
  // In-app alerts for failed or interrupted runs and possible gaps in the selected projects, on this browser.
  { label: "Alert me here about failed steps", checked: alertsEnabled(), testid: "automations-step-alerts", run: () => localStorage.setItem(alertsKey(), alertsEnabled() ? "off" : String(Date.now())) },
]));
headButtons.append(pageMenu, newAutomation);
head.append(heading, headButtons);

const bar = makeNode("div", "control-bar");
const viewSwitch = makeNode("div", "automations-view-switch");
viewSwitch.setAttribute("role", "tablist");
viewSwitch.setAttribute("aria-label", "Automations view");
const tableViewBtn = makeNode("button", "", "List");
tableViewBtn.type = "button";
tableViewBtn.dataset.testid = "automations-view-table";
const flowViewBtn = makeNode("button", "", "Flow");
flowViewBtn.type = "button";
flowViewBtn.dataset.testid = "automations-view-flow";
tableViewBtn.addEventListener("click", () => setViewMode("table"));
flowViewBtn.addEventListener("click", () => setViewMode("flow"));
viewSwitch.append(tableViewBtn, flowViewBtn);
const scopes = makeButton("", "automations-scopes", openScopes, "automations-choice");
scopes.setAttribute("aria-label", "What the automations belong to");
const projectChoice = makeButton("", "automations-projects", openProjects, "automations-choice");
projectChoice.setAttribute("aria-label", "Projects");
const statusFilters = createAutomationFilters(() => paint());
bar.append(statusFilters.element, scopes, projectChoice, viewSwitch);

// What could not be read: one line naming the machines or projects, the full messages under Details.
const problems = testid(makeNode("details", "automations-problems"), "automations-problems");
problems.hidden = true;
const problemsLine = testid(makeNode("summary", "automations-problems-line"), "automations-problems-line");
const problemsList = makeNode("ul", "automations-problems-list");
problems.append(problemsLine, problemsList);

/** "Ido's MacBook: Not answering; …" → one line: who could not be read. */
function renderProblems(errors) {
  problems.hidden = !errors.length;
  if (!errors.length) return;
  const sources = [...new Set(errors.map((error) => error.split(": ")[0]))];
  const who = sources.length > 2 ? `${sources.slice(0, 2).join(", ")} and ${sources.length - 2} more` : sources.join(" and ");
  problemsLine.replaceChildren(makeNode("b", "", `${who} could not be read.`), " Some rows show what was last reported. ", makeNode("span", "automations-problems-more", "Details"));
  problemsList.replaceChildren(...errors.map((error) => makeNode("li", "", error)));
}

// Changes made here to a twin's automations while it was away: still waiting, refused, or in conflict with a
// change made there. For a conflict the person keeps one of the two.
const notices = testid(makeNode("ul", "automations-notices"), "automations-notices");
notices.hidden = true;
function renderNotices(lines, conflicts) {
  notices.hidden = !lines.length && !conflicts.length;
  notices.replaceChildren(...lines.map((line) => makeNode("li", "", line)), ...conflicts.map(conflictItem));
}

function conflictItem(conflict) {
  const item = testid(makeNode("li", "automations-conflict"), "automations-conflict");
  const what = conflict.action === "delete" ? "You deleted" : "You changed";
  const choose = (keep) => async () => {
    try { await api(`${BASE}/twin-changes/${conflict.editId}`, { method: "POST", body: JSON.stringify({ keep }) }); await load(); } catch (error) { toast.error(error.message); }
  };
  item.append(`${what} "${conflict.name}" here while ${conflict.machine} was away, and it was changed there too. `,
    makeButton(conflict.action === "delete" ? "Delete it" : "Keep my change", "automations-conflict-mine", choose("mine")),
    makeButton(`Keep the one on ${conflict.machine}`, "automations-conflict-theirs", choose("theirs")));
  return item;
}

const table = makeNode("div", "automations-table");
table.setAttribute("role", "table");
const list = testid(makeNode("div", "automations-list"), "automations-list");
list.setAttribute("role", "rowgroup");
const pager = testid(makeNode("div", "automations-pager"), "automations-pager");
table.append(list, pager);

const form = testid(makeNode("form", "automations-form"), "automation-form");
form.hidden = true;
const flowView = createAutomationFlowView({
  onEdit: (row) => editRow(row),
  onRun: (row) => runNow(row),
  onRefresh: () => load(),
});
root.append(head, bar, problems, notices, table, flowView.element, statusFilters.legend, form);

function syncViewMode() {
  tableViewBtn.classList.toggle("active", viewMode === "table");
  flowViewBtn.classList.toggle("active", viewMode === "flow");
  tableViewBtn.setAttribute("aria-selected", String(viewMode === "table"));
  flowViewBtn.setAttribute("aria-selected", String(viewMode === "flow"));
  bar.hidden = !form.hidden;
  statusFilters.legend.hidden = !form.hidden;
  if (!form.hidden) return;
  table.hidden = viewMode !== "table";
  flowView.element.hidden = viewMode !== "flow";
}

function setViewMode(next) {
  viewMode = next;
  localStorage.setItem(VIEW_STORAGE_KEY, next);
  paint("same");
}

async function runNow(row) {
  try {
    const query = row.nodeId && row.nodeId !== state.localNodeId ? `?nodeId=${encodeURIComponent(row.nodeId)}` : "";
    await api(`/api/automations/${encodeURIComponent(row.id)}/run${query}`, { method: "POST", body: "{}" });
    toast(`Started ${row.name}`);
    await load();
  } catch (error) { toast.error(error.message); }
}

// ── The table ─────────────────────────────────────────────────────────────────────────────────────────

const fitted = createFittedList({
  list, pager, testPrefix: "automations", scroll: true,
  emptyText: "No automation matches. Choose All to see every one.",
  async fetchPage(page, size) {
    const rows = statusFilters.apply(visibleRows());
    return { total: rows.length, items: rows.slice((page - 1) * size, page * size) };
  },
  renderItem: renderRow,
});

function lastCell(row) {
  const [text, tone] = LAST_STATES[row.last.state] ?? [row.last.state, ""];
  const cell = makeNode("span", `automation-last ${tone}`.trim());
  // A run that went well is only its time; anything else says what happened.
  const when = row.last.at && !["running", "never", "paused"].includes(row.last.state) ? ago(row.last.at) : "";
  cell.textContent = [when && tone === "ok" ? "" : text, when].filter(Boolean).join(" · ");
  cell.dataset.testid = "automation-last";
  cell.title = [row.last.detail, row.last.at ? new Date(row.last.at).toLocaleString() : ""].filter(Boolean).join("\n");
  return cell;
}

const KIND_ICON = { schedule: "clock", webhook: "bolt", bob: "chat" };

/** What starts it, as a small tile; a worker with a character keeps its face. */
function kindTile(row) {
  const tile = testid(makeNode("span", "automation-tile"), "automation-kind");
  tile.title = KIND_LABEL[row.kind];
  tile.setAttribute("aria-label", KIND_LABEL[row.kind]);
  tile.append(row.character ? renderCharacterAvatar(row.character, { size: 28, running: (row.activeRuns ?? 0) > 0 || row.last?.state === "running" }) : menuIcon(KIND_ICON[row.kind]));
  return tile;
}

function renderRow(row) {
  const item = makeNode("div", "automation-row");
  item.setAttribute("role", "row");
  item.dataset.testid = "automation-row";
  item.dataset.kind = row.kind;
  item.dataset.id = row.id;

  const toggle = makeNode("button", "automation-toggle");
  toggle.type = "button";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(row.enabled));
  toggle.setAttribute("aria-label", `${row.enabled ? "Pause" : "Turn on"} ${row.name}`);
  toggle.dataset.testid = "automation-toggle";
  toggle.disabled = !row.editable;
  toggle.title = row.editable ? (row.enabled ? "Pause it" : "Turn it on") : "Only the person who made it can change it";
  toggle.addEventListener("click", () => change(toggle, () => api(`${BASE}/${row.kind}/${row.id}/enabled`, { method: "PUT", body: JSON.stringify({ enabled: !row.enabled }) })));

  const name = makeNode("span", "automation-name");
  const nameLine = makeNode("span", "automation-name-line");
  nameLine.append(testid(makeNode("strong", "", row.name), "automation-name"));
  if (row.aidlc || row.scope === "general") {
    const owner = testid(makeNode("span", "aflow-plan-chip", row.aidlc ? "AI-DLC" : "General"), "automation-scope");
    owner.title = SCOPES.find(([id]) => id === (row.aidlc ? "aidlc" : "general"))[3];
    nameLine.append(owner);
  }
  if (row.plan?.phases?.length) {
    const count = row.plan.phases.length;
    const stages = row.plan.automatic && !row.plan.draftedAt;
    const label = stages ? "stage" : "phase";
    const badge = makeNode("span", "aflow-plan-chip", `${count} ${label}${count === 1 ? "" : "s"}`);
    badge.title = stages ? "Execution stages" : `Phase plan v${row.plan.version}`;
    nameLine.append(badge);
  }
  name.append(nameLine);
  const project = makeNode("span", "automation-project");
  project.append(makeNode("span", "", row.projectName));
  if (row.nodeId && row.nodeName && row.nodeId !== state.localNodeId) project.append(makeNode("span", "automation-machine", `on ${row.nodeName}`));

  const locked = row.editable ? "" : " (only the person who made it can)";
  const more = iconButton("more", `${row.name}: menu`, "automation-row-menu", () => popMenu(more, [
    ...(row.latestExecution?.sessionId ? [{ label: "Open the last conversation", testid: "automation-open-conversation", run: () => openConversation(row.projectId, row.latestExecution.sessionId) }] : []),
    ...(row.kind === "bob" ? [{ label: "Send now", testid: "automation-send", run: () => sendNow(more, row) }] : [{ label: "Run now", testid: "automation-run", disabled: !row.editable, run: () => runNow(row) }]),
    { label: `Edit…${locked}`, testid: "automation-edit", disabled: !row.editable, run: () => editRow(row) },
    { label: "Delete…", testid: "automation-delete", danger: true, run: () => remove(row) },
  ]));

  const meta = makeNode("span", "automation-meta");
  meta.append(project, makeNode("span", "automation-when", row.when));
  name.append(meta);
  if (row.detail) name.append(Object.assign(makeNode("small", "", row.detail), { title: row.detail }));
  item.append(kindTile(row), name, lastCell(row), toggle, more);
  if (row.kind !== "bob" && row.editable) {
    item.classList.add("clickable");
    item.addEventListener("click", (event) => { if (!event.target.closest("button")) editRow(row); });
  }
  return item;
}

async function change(button, work) {
  button.disabled = true;
  try { await work(); await load(); } catch (error) { toast.error(error.message); button.disabled = false; }
}

async function remove(row) {
  const sure = await confirmAction({ title: `Delete “${row.name}”?`, message: "It stops for good. Conversations it started stay.", eyebrow: "Automations", confirmLabel: "Delete", destructive: true });
  if (!sure) return;
  try { await api(`${BASE}/${row.kind}/${row.id}`, { method: "DELETE" }); await load(); } catch (error) { toast.error(error.message); }
}

async function sendNow(button, row) {
  button.disabled = true;
  try {
    await api(`${BASE}/bob/${row.id}/send`, { method: "POST", body: "{}" });
    toast(`${row.name} is in Bob's chat`);
    await load();
  } catch (error) { toast.error(error.message); } finally { button.disabled = false; }
}

function openScopes() {
  const rows = data.rows.filter((row) => matchesFilter(row, state.controlCenter.filter));
  popMenu(scopes, SCOPES.map(([id, label, matches]) => ({
    label: `${label} (${rows.filter(matches).length})`, checked: id === scopeFilter, testid: `automations-scope-${id}`,
    run: () => { scopeFilter = id; paint(); },
  })));
}

function openProjects() {
  const withRows = new Set(data.rows.flatMap((row) => row.projectIds));
  const chosen = state.controlCenter.filter;
  popMenu(projectChoice, [
    { label: "All projects", checked: !chosen.length, testid: "automations-filter-all", run: () => setFilter([]) },
    ...data.projects.filter((item) => withRows.has(item.id) || chosen.includes(item.id)).map((project) => ({
      label: project.name, checked: chosen.includes(project.id), testid: `automations-filter-${project.id}`,
      run: () => setFilter(chosen.includes(project.id) ? chosen.filter((id) => id !== project.id) : [...chosen, project.id]),
    })),
  ]);
}

function renderChoices() {
  scopes.textContent = SCOPES.find(([id]) => id === scopeFilter)[1];
  scopes.classList.toggle("on", scopeFilter !== "all");
  const chosen = state.controlCenter.filter;
  const [first] = chosen;
  projectChoice.textContent = !chosen.length ? "All projects" : chosen.length > 1 ? `${chosen.length} projects` : data.projects.find((project) => project.id === first)?.name ?? "1 project";
  projectChoice.classList.toggle("on", chosen.length > 0);
}

function setFilter(next) {
  state.controlCenter.filter = next;
  saveControlCenter();
  liveFilterStale = true;
  paint();
}

/** Draws the table for the current filter. The filter belongs to the whole control center, so the live board catches up when it is shown. */
function paint(page = "first") {
  filterKey = JSON.stringify(state.controlCenter.filter);
  renderChoices();
  renderProblems(data.errors);
  renderNotices(data.notices, data.conflicts);
  const rows = visibleRows();
  lead.textContent = rows.length ? `Work that starts by itself. ${rows.filter((row) => row.enabled).length} of ${rows.length} are on.` : "Work that starts by itself, on a schedule or when something calls it.";
  handle.setBadge(rows.length);
  syncViewMode();
  statusFilters.render(rows);
  if (viewMode === "flow") { flowView.render(statusFilters.apply(rows)); return; }
  return page === "first" ? fitted.first() : fitted.reload();
}

/** Reads the list again and keeps the page the person is on. */
export function load() {
  if (loading) return loading;
  loading = (async () => {
    const account = state.accountId;
    const result = await api(BASE);
    if (!state.authenticated || state.accountId !== account) return;
    data = result;
    notifySteps();
    await paint("same");
  })().finally(() => { loading = null; });
  return loading;
}

function notifySteps() {
  if (!alertsEnabled() || !pageActive()) return;
  const key = alertsKey();
  // Start at first use rather than alerting on historical results.
  if (!localStorage.getItem(key)) localStorage.setItem(key, String(Date.now()));
  const since = Number(localStorage.getItem(key));
  for (const row of visibleRows()) {
    const seen = key + "." + row.id;
    const previous = JSON.parse(localStorage.getItem(seen) || "[]");
    const alerts = automationAlerts(row).filter(alert => Date.parse(alert.at) >= since);
    if (!alerts.length) continue;
    const ids = alerts.map(alert => alert.requestId || alert.at);
    const fresh = alerts.filter((_, i) => !previous.includes(ids[i]));
    if (!fresh.length) continue;
    localStorage.setItem(seen, JSON.stringify([...new Set([...ids, ...previous])].slice(0, 50)));
    const alert = fresh.find(item => item.severity === "error") ?? fresh[0];
    const id = alert.requestId || alert.at;
    const more = fresh.length > 1 ? " (+" + (fresh.length - 1) + " other runs)" : "";
    toast(alert.message + more, 30_000, alert.severity, {
      key: seen + id, label: "Review", run() {
        if (alertsKey() !== key) return;
        openAutomationsFor(row.projectId);
        statusFilters.reset();
        setViewMode("flow");
        void flowView.selectRow(row, alert.requestId);
      },
    });
  }
}

// Remote workers may finish without a socket notice on this machine.
function refreshStepAlerts() {
  if (state.authenticated && pageActive() && Number(localStorage.getItem(alertsKey())) > 0) {
    load().catch(error => console.warn("Could not check automation steps", error));
  }
}
onPageWake(refreshStepAlerts);
setInterval(refreshStepAlerts, 60_000);

// ── Create and edit ───────────────────────────────────────────────────────────────────────────────────

function field(label, control, id, wide = false) {
  const wrapper = makeNode("label", wide ? "automation-field full" : "automation-field");
  wrapper.append(makeNode("span", "", label), control);
  if (id) control.dataset.testid = id;
  return wrapper;
}

function input(type, value = "", attributes = {}) {
  const node = makeNode("input");
  node.type = type;
  node.value = value;
  for (const [key, setting] of Object.entries(attributes)) node[key] = setting;
  return node;
}

function select(options, value) {
  const node = makeNode("select");
  node.append(...options.map(([optionValue, label]) => new Option(label, optionValue)));
  if (value !== undefined) node.value = value;
  return node;
}

function closeForm() {
  form.hidden = true;
  syncViewMode();
  form.replaceChildren();
}

/** Scheduled tasks and webhooks open in the full editor at once; it reads the automation from its machine behind a spinner. */
function openAutomation(row) {
  const nodeId = row.nodeId && row.nodeId !== state.localNodeId ? row.nodeId : "";
  return openAutomationEditor({ id: row.id, name: row.name, nodeId });
}

function editRow(row) {
  if (row.kind === "bob") return openForm(row);
  return editAutomation(row).catch((error) => toast.error(error.message));
}

/** An AI-DLC automation's instructions and schedule live in the project's AI-DLC settings; a save there overwrites them here. */
async function editAutomation(row) {
  const project = state.projects.find((item) => row.projectIds.includes(item.id) && item.aidlcEnabled && item.locallyOwned !== false);
  if (!project) return openAutomation(row);
  const { managedAutomations } = await api(`/api/projects/${encodeURIComponent(project.id)}/aidlc`);
  const managed = managedAutomations.find((item) => item.webhookId === row.id);
  if (!managed) return openAutomation(row);
  const choice = await chooseOption({
    eyebrow: "AI-DLC automation",
    title: row.name,
    options: [
      { value: "flow", label: "Instructions and what starts it", hint: "Opens the project's AI-DLC flow. Saved in the repository." },
      { value: "settings", label: "Agent, model and address", hint: "Opens the automation editor. AI-DLC keeps these." },
    ],
  });
  if (choice === "flow") return openAidlcWizard(project, { slotKey: managed.slotKey });
  if (choice === "settings") return openAutomation(row);
}

/** The compact editor for Bob's reports. */
function openForm(row) {
  const editing = Boolean(row);
  const zone = row?.edit.timezone ?? browserZone();
  const controls = {};
  const body = makeNode("div", "automation-form-fields");
  const error = testid(makeNode("p", "automations-error"), "automation-form-error");

  if (!editing) {
    controls.report = select([["morning", REPORT_NAMES.morning], ["evening", REPORT_NAMES.evening]], "morning");
    body.append(field("Report", controls.report, "automation-form-report"));
  }
  controls.name = input("text", row?.name ?? "", { maxLength: 120, placeholder: REPORT_NAMES.morning });
  body.append(field("Name", controls.name, "automation-form-name", true));
  controls.time = input("time", row?.edit.time ?? REPORT_TIMES.morning, { required: true });
  body.append(field("Every day at", controls.time, "automation-form-time"));
  if (!editing) controls.report.addEventListener("change", () => { controls.time.value = REPORT_TIMES[controls.report.value]; controls.name.placeholder = REPORT_NAMES[controls.report.value]; });
  const chosen = new Set(row?.projectIds ?? []);
  const group = testid(makeNode("div", "automation-projects"), "automation-form-projects");
  controls.projectBoxes = data.projects.map((project) => {
    const box = input("checkbox", project.id, { checked: chosen.has(project.id) });
    box.dataset.testid = `automation-form-project-${project.id}`;
    const label = makeNode("label", "automation-check");
    label.append(box, document.createTextNode(` ${project.name}`));
    group.append(label);
    return box;
  });
  body.append(field("Projects", group, undefined, true), makeNode("p", "automations-hint full", `Leave all unchecked for every project. Bob writes it in his chat in ${zone} time, while he is not paused.`));
  controls.enabled = input("checkbox", "on", { checked: row?.enabled ?? true });
  const enabled = makeNode("label", "automation-check");
  enabled.append(controls.enabled, document.createTextNode(" On"));
  controls.enabled.dataset.testid = "automation-form-enabled";
  body.append(enabled);

  const buttons = makeNode("div", "automation-form-buttons");
  const save = makeNode("button", "primary compact", "Save");
  save.type = "submit";
  save.dataset.testid = "automation-form-save";
  buttons.append(save, makeButton("Cancel", "automation-form-cancel", closeForm));

  form.replaceChildren(makeNode("h3", "", editing ? `Edit ${row.name}` : "New Bob report"), body, error, buttons);
  form.onsubmit = async (event) => {
    event.preventDefault();
    save.disabled = true;
    error.textContent = "";
    try {
      await submit(row, controls, zone);
    } catch (failure) { error.textContent = failure.message; } finally { save.disabled = false; }
  };
  table.hidden = true;
  flowView.element.hidden = true;
  statusFilters.element.hidden = true;
  form.hidden = false;
  controls.name.focus();
}

async function submit(row, controls, zone) {
  const json = (value) => JSON.stringify(value);
  const projectIds = controls.projectBoxes.filter((box) => box.checked).map((box) => box.value);
  const name = controls.name.value.trim();
  const enabled = controls.enabled.checked;
  if (row) await api(`${BASE}/bob/${row.id}`, { method: "PUT", body: json({ ...(name ? { name } : {}), time: controls.time.value, projectIds, enabled }) });
  else await api(`${BASE}/bob`, { method: "POST", body: json({ report: controls.report.value, ...(name ? { name } : {}), time: controls.time.value, timezone: zone, projectIds, enabled }) });
  closeForm();
  await load();
}

// ── The tab ───────────────────────────────────────────────────────────────────────────────────────────

const handle = registerControlView({
  id: "automations", title: "Automations", order: 10, element: root,
  onShow() {
    if (root.classList.contains("editing")) return;
    prefetchAutomationOptions();
    closeForm();
    load().catch((error) => toast.error(error.message));
  },
});
// The editor takes the place of the table; when it closes the table shows what it changed.
mountAutomationEditor({
  host: root,
  onClose: () => {
    prefetchAutomationOptions();
    window.dispatchEvent(new CustomEvent("automation-editor-closed"));
    load().catch((error) => toast.error(error.message));
  },
});

/** Shows the Automations tab, filtered to one project. For the project and conversation menus. */
export function openAutomationsFor(projectId) {
  closeAutomationEditor();
  if (!isControlCenterOpen()) setMobileView("control");
  scopeFilter = "all";
  setFilter(projectId ? [projectId] : []);
  showControlView("automations");
}

/** Opens the Automations tab on a new automation for a project; `target` pins where its conversations go (for example a conversation or an assistant). */
export function openNewAutomation({ projectId, nodeId = null, target = null }) {
  openAutomationsFor(projectId);
  return openAutomationEditor({ projectId, nodeId, target });
}

window.addEventListener("automations-changed", () => { load().catch((error) => console.warn("Could not load the automations", error)); });
// The badge shows as soon as the control center opens, not only after the tab is visited.
window.addEventListener("control-center-activated", () => { load().catch((error) => console.warn("Could not load the automations", error)); });
// The filter is shared: the board's chips or the project list may have changed it while this tab was hidden.
window.addEventListener("control-center-rendered", async () => {
  if (JSON.stringify(state.controlCenter.filter) === filterKey) return;
  try { await paint(); }
  catch (error) { console.warn("Could not redraw the automations", error); }
});
window.addEventListener("control-view-changed", (event) => {
  if (event.detail.id === "live" && liveFilterStale) { liveFilterStale = false; refreshControlCenter().catch(() => undefined); }
});
