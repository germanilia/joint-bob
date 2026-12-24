// A project's AWS costs (docs/aws-costs.md): the page, which machine it reads them from, and keeping them current while it is
// open. The views are in their own files; `ctx` is what they share.
import { api, NO_RESPONSE } from "./api.js";
import { select } from "./automation-trigger.js";
import { createActivity } from "./aws-costs-activity.js";
import { createAlerts } from "./aws-costs-alerts.js";
import { createAnomalies } from "./aws-costs-anomalies.js";
import { createBreakdown } from "./aws-costs-breakdown.js";
import { localTimezone } from "./aws-costs-fields.js";
import { ago, ahead, count, drawn, el, nothing, PERIODS, refill, SOURCE_NAMES } from "./aws-costs-format.js";
import { createOverview } from "./aws-costs-overview.js";
import { stateIcon } from "./aws-costs-panels.js";
import { createReports } from "./aws-costs-reports.js";
import { createCostSettings, tellLeft } from "./aws-costs-settings.js";
import { elements } from "./elements.js";
import { onPageWake, pageActive } from "./paced.js";
import { makeButton } from "./relay-ui.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

/** The views: their names, what makes them, and whether changing something in them needs to know what there is to choose from. */
const TABS = [["overview", "Overview", createOverview], ["breakdown", "Breakdown", createBreakdown], ["anomalies", "Anomalies", createAnomalies], ["activity", "Activity", createActivity], ["alerts", "Alerts", createAlerts, true], ["reports", "Reports", createReports, true], ["settings", "Settings", createCostSettings, true]];
const PERIOD_KEY = "joint-bob-aws-costs-period";
/** What only reads. The app takes any other request for a change: it marks what was pressed, and warns when no answer came. */
const READS = new Set(["overview", "breakdown", "activity", "options"]);
/** Answers the page tells about by itself: this person may not look, the project is gone, or the machine did not answer. */
const TOLD = [403, 404, 503];
/** What is tried without anything being kept. Whatever else is asked is followed by reading the costs again. */
const TRIES = new Set(["draft", "test-access", "test-alert"]);
const WATCH_MS = 60_000;
/** Without an open project or conversation, and with another machine's costs, nothing tells the page that something happened, so it asks more often. */
const UNTOLD_MS = 10_000;
const isTold = () => view.machine.local && [state.watchSocket, state.socket].some((socket) => socket?.readyState === WebSocket.OPEN);
/** While a machine reads or thinks, the page asks for the outcome. */
const BUSY_MS = 3_000;

/** A project's costs on one machine, for one person. It stays when the page closes, so what was typed is there when it opens again. */
let view = null;
let period = PERIODS.some(([value]) => value === localStorage.getItem(PERIOD_KEY)) ? localStorage.getItem(PERIOD_KEY) : "last-30-days";

// ---- the parts of the page ----

const icon = (path) => drawn(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"></path></svg>`);
const iconButton = (label, testid, path, onclick) => el("button", { type: "button", className: "usage-icon-button", title: label, testid, onclick, attrs: { "aria-label": label } }, icon(path));
const title = el("h2", { id: "awsCostsTitle" }), status = el("div", { className: "usage-updated", testid: "aws-status", attrs: { role: "status" } }), machines = select(), notices = el("div", { className: "aws-notices", testid: "aws-notices" });
machines.setAttribute("aria-label", "The machine that reads these costs");
machines.dataset.testid = "aws-machine";
const check = iconButton("Read AWS now, the bill too", "aws-check", "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7", () => void view.ctx.ask("check", { billing: true }));
const periods = select(PERIODS);
periods.setAttribute("aria-label", "Period");
periods.dataset.testid = "aws-period";
const tools = el("div", { className: "aws-tools" }), toolbar = el("div", { className: "aws-toolbar" }, periods, tools), content = el("div", { className: "aws-content" });
const tabs = new Map(TABS.map(([id, label]) => [id, makeButton(label, `aws-tab-${id}`, () => show(id), "")])), tabRow = el("nav", { className: "usage-tabs", attrs: { "aria-label": "Views of the AWS costs" } }, ...tabs.values());
const dialog = document.querySelector("#awsCosts");
dialog.append(el("div", { className: "aws-card" },
  el("header", { className: "usage-heading" }, el("div", { className: "usage-title" }, el("span", { className: "eyebrow" }, "AWS costs"), title), tabRow, el("div", { className: "usage-head-actions" }, status, machines, check, iconButton("Close", "aws-close", "M6 6l12 12M18 6L6 18", () => dialog.close()))),
  el("div", { className: "aws-body atab" }, notices, toolbar, content)));

// ---- asking ----

const address = ({ project, machine }) => ({ projectId: project.id, ...(machine.local ? {} : { nodeId: machine.id }) });
function command(of, action, params) {
  const { projectId, ...machine } = address(of), body = JSON.stringify({ action, projectId, ...params });
  if (READS.has(action)) return api(`/api/aws-costs?${new URLSearchParams({ ...machine, command: body })}`, { background: true, quietStatuses: TOLD });
  return api(`/api/aws-costs?${new URLSearchParams(machine)}`, { method: "POST", body });
}

/** What the views share. */
function contextOf(mine) {
  const ctx = {
    project: () => mine.project, machine: () => mine.machine, costs: () => mine.costs, canChange: () => mine.canChange, options: () => mine.options, period: () => period, address: () => address(mine),
    /** Answers null after telling the person why something could not be done. */
    async ask(action, params = {}) {
      let answer = null;
      // While the costs cannot be read the page says so once, not for each part of it.
      try { answer = await command(mine, action, params); } catch (error) { if (!READS.has(action) || !mine.problem) toast.error(error.message); }
      // After a refusal too: the page can be behind what is saved.
      if (!READS.has(action) && !TRIES.has(action)) await refresh(mine);
      return answer;
    },
    /** Saves what `edit(settings)` changes. One save follows the other, so each starts from what the one before it left. */
    save(edit) {
      const next = async () => {
        const { costs, options } = mine, settings = costs?.settings ?? options.defaults, saved = await ctx.ask("save", { settings: { ...settings, ...edit(settings) }, replaces: costs?.savedAt ?? null });
        if (saved && !costs) await recount(mine);
        return saved;
      };
      mine.saving = mine.saving.then(next, next);
      return mine.saving;
    },
    async remove() {
      const removed = await ctx.ask("remove");
      if (!removed) return;
      tellLeft(removed.left);
      forget(mine);
      await recount(mine);
    },
    async loadOptions() {
      const options = await ctx.ask("options", { timezone: localTimezone() });
      if (options) mine.options = options;
      return options !== null;
    },
    open: (tab, place) => void show(tab, place),
  };
  return ctx;
}

// ---- keeping current ----

let timer = 0;

/** Reads the costs, one reading at a time. A wish that comes during one is met by another after it. */
function refresh(mine) {
  mine.again = true;
  mine.reading ??= (async () => {
    while (mine.again) {
      mine.again = false;
      await readCosts(mine);
    }
    mine.reading = null;
    plan();
  })();
  return mine.reading;
}

/** An untouched page shows what the schedule reads. Only one that is used makes the machine read AWS every minute. */
async function readCosts(mine) {
  try { Object.assign(mine, await command(mine, "overview", { period, watching: pageActive() }), { problem: null }); }
  catch (error) { mine.problem = error.status ? error.cause.message : NO_RESPONSE; }
  if (mine === view) draw();
}

const current = () => dialog.open && view.machine && document.visibilityState === "visible";
function plan() {
  clearTimeout(timer);
  if (!dialog.open || !view.machine) return;
  const working = view.costs?.working, busy = working && (working.check || working.analysis || working.question || working.report);
  timer = setTimeout(() => { if (current()) void refresh(view); }, busy ? BUSY_MS : isTold() ? WATCH_MS : UNTOLD_MS);
}
onPageWake(() => { if (current()) void refresh(view); });
window.addEventListener("aws-costs-changed", (event) => { if (current() && view.machine.local && event.detail === view.project.id) void refresh(view); });
// An AWS account added in Secrets can be chosen at once.
elements.secretScopeDialog.addEventListener("close", async () => {
  const mine = view;
  if (dialog.open && mine.options && await mine.ctx.loadOptions()) mine.made.get("settings")?.offer();
});

// ---- drawing ----

function statusWords({ settings, check: last, next, working }) {
  if (working.check) return "Reading AWS…";
  if (!last) return "";
  return `Read ${ago(last.at)}.${settings.enabled ? ` Next ${ahead(next.check)}.` : " Paused."}`;
}

const notice = (state, words, ...rest) => el("div", { className: "aws-notice", attrs: { "data-state": state } }, stateIcon(state), el("div", {}, words, ...rest));
function noticesOf({ problem, costs, canChange, ctx }) {
  const list = problem ? [notice("critical", `The costs could not be read: ${problem}`)] : [];
  if (!costs) return list;
  const { settings, check: last, sources, account, working } = costs, failed = Object.entries(sources).filter(([, source]) => source.error);
  if (!settings.enabled) list.push(notice("info", "These costs are paused: nothing new is read. ", canChange && makeButton("Go on", "aws-resume", () => void ctx.save(() => ({ enabled: true })), "aws-link")));
  if (last?.error) list.push(notice("critical", `AWS could not be read: ${last.error} `, canChange && makeButton("Check the access", "aws-fix-access", () => void show("settings"), "aws-link")));
  else if (failed.length) list.push(notice("warning", el("details", {}, el("summary", { testid: "aws-not-read" }, `${count(failed.length, "part")} could not be read; everything else is here`), el("ul", {}, failed.map(([source, { error }]) => el("li", {}, el("b", {}, SOURCE_NAMES[source]), `: ${error}`))))));
  if (!account && !last?.error && working.check) list.push(notice("info", "The first reading goes back four months, so it takes a minute."));
  return list;
}

/** The machines a person can choose: those that follow the costs, and their own, which can start to. */
function drawMachines() {
  const list = view.machines.filter((machine) => machine.costs || machine.twin);
  refill(machines, list.map(({ id, name, local, costs, error }) => new Option(`${name}${local ? " (this machine)" : ""}${costs ? "" : error ? ", did not answer" : ", not set up"}`, id)));
  machines.value = view.machine.id;
  machines.hidden = list.length < 2;
}

/** What is there before the first answer. */
function blank() {
  title.textContent = view.project.name;
  status.textContent = "";
  tabRow.hidden = check.hidden = toolbar.hidden = true;
  refill(notices, []);
  content.replaceChildren(nothing("Reading…"));
}

function draw() {
  const { costs, canChange, project, problem, tab } = view, setUp = costs !== null, next = !setUp ? "settings" : tab === "settings" && !canChange ? "overview" : tab;
  title.textContent = project.name;
  drawMachines();
  status.textContent = setUp ? statusWords(costs) : "";
  refill(notices, noticesOf(view));
  tabRow.hidden = !setUp;
  check.hidden = !setUp || !canChange;
  check.disabled = setUp && costs.working.check;
  tabs.get("settings").hidden = !canChange;
  if (problem && !setUp) {
    // The form to set them up stays, with what was typed in it.
    if (!view.shown) content.replaceChildren();
  } else if (!setUp && !canChange) {
    view.shown = null;
    content.replaceChildren(nothing(`Nobody follows the AWS costs of ${project.name} on ${view.machine.name}.`));
  } else if (view.shown === next) view.made.get(next).update();
  else void show(next);
}

/** Shows a view, made when it is first wanted. `wanted` is what in it another view points at. */
async function show(id, wanted = null) {
  const mine = view, [, , create, choosing] = TABS.find(([tab]) => tab === id);
  if (mine.costs) mine.tab = id;
  if (choosing && mine.canChange && !mine.options && !await mine.ctx.loadOptions()) return;
  if (mine !== view || mine.costs && mine.tab !== id) return;
  if (!mine.made.has(id)) mine.made.set(id, create(mine.ctx));
  const tab = mine.made.get(id);
  mine.shown = id;
  for (const [name, button] of tabs) button.setAttribute("aria-pressed", String(name === id));
  toolbar.hidden = !tab.usesPeriod && !tab.tools.length;
  periods.hidden = !tab.usesPeriod;
  tools.replaceChildren(...tab.tools);
  if (content.firstElementChild !== tab.element) {
    content.replaceChildren(tab.element);
    content.parentElement.scrollTop = 0;
  }
  tab.show(wanted);
  tab.update();
}

periods.value = period;
periods.addEventListener("change", () => {
  period = periods.value;
  localStorage.setItem(PERIOD_KEY, period);
  void refresh(view);
});

// ---- opening ----

async function readMachines(mine) {
  const { machines: list } = await api(`/api/aws-costs/machines?${new URLSearchParams({ projectId: mine.project.id })}`);
  mine.machines = list;
}

/** The views of a project start again: nothing typed or opened in them is kept. */
const forget = (mine) => Object.assign(mine, { made: new Map(), shown: null });

/** The costs of a project on one machine. Another machine's are another view, so an answer that comes late never lands in it. */
function viewOf(project, list, machine, tab) {
  const mine = forget({ project, machines: list, machine, tab, person: state.accountId, costs: null, canChange: false, options: null, problem: null, reading: null, again: false, saving: Promise.resolve() });
  mine.ctx = contextOf(mine);
  return mine;
}

/** The list of machines says which of them follow the costs, so it is read again when that changed. */
async function recount(mine) {
  try { await readMachines(mine); if (mine === view) draw(); } catch (error) { toast.error(error.message); }
}

function choose(machine) {
  view = viewOf(view.project, view.machines, machine, view.tab);
  blank();
  return refresh(view);
}
machines.addEventListener("change", () => void choose(view.machines.find(({ id }) => id === machines.value)));

/** Opens a project's AWS costs, on a view when one is asked for. */
export async function openAwsCosts(project, tab = null) {
  const known = view?.project.id === project.id && view.person === state.accountId && view.machine;
  if (known) view.project = project;
  else view = viewOf(project, [], null, "overview");
  if (tab && tabs.has(tab)) view.tab = tab;
  showPage();
  if (known) { draw(); await refresh(view); return; }
  const mine = view;
  machines.hidden = true;
  blank();
  try { await readMachines(mine); } catch (error) { if (mine === view) { view = null; dialog.close(); } throw error; }
  if (mine !== view) return;
  await choose(mine.machines.find(({ local, costs }) => local && costs) ?? mine.machines.find(({ costs }) => costs) ?? mine.machines[0]);
}

/*
 * Wherever the app has its left column, the page is beside it, like Costs (usage-dashboard.js): the column stays usable, and
 * choosing something in it, or Esc, closes the page. A phone gets the whole screen.
 */
const side = document.querySelector("#workspaceSide"), usage = document.querySelector("#usageDialog");
const besideColumn = () => !document.body.classList.contains("focus-ui") && matchMedia("(min-width: 701px)").matches;
const measure = () => document.body.style.setProperty("--aws-left", `${Math.round(side.getBoundingClientRect().right)}px`);
function showPage() {
  if (dialog.open) return;
  if (usage.open) usage.close();
  if (!besideColumn()) { dialog.showModal(); return; }
  document.body.classList.add("aws-costs-page");
  measure();
  dialog.show();
}
dialog.addEventListener("close", () => { document.body.classList.remove("aws-costs-page"); clearTimeout(timer); });
new ResizeObserver(measure).observe(side);
// Another place takes the middle, whether it was chosen in the column, in the search or by Bob.
const makeRoom = () => { if (document.body.classList.contains("aws-costs-page")) dialog.close(); };
for (const column of document.querySelectorAll(".shell > :is(.ws-side, .ws-recent, .ws-foot)")) column.addEventListener("click", (event) => { if (event.target.closest("button")) makeRoom(); });
window.addEventListener("app-view-changed", makeRoom);
window.addEventListener("workspace-places-changed", () => { if (usage.open) makeRoom(); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || !document.body.classList.contains("aws-costs-page") || document.querySelector("dialog[open]:modal, [popover]:not([popover=manual]):popover-open")) return;
  event.preventDefault();
  dialog.close();
});
