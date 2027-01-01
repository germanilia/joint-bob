// A project's Control panel (docs/aws-costs.md): the page, which machine it reads the costs from, and keeping them current
// while it is open. The views are in their own files; `ctx` is what they share.
import { api } from "./api.js";
import { select } from "./automation-trigger.js";
import { createActivity } from "./aws-costs-activity.js";
import { createAlerts } from "./aws-costs-alerts.js";
import { createAnomalies } from "./aws-costs-anomalies.js";
import { itemTools } from "./aws-costs-bob.js";
import { createBreakdown } from "./aws-costs-breakdown.js";
import { localTimezone } from "./aws-costs-fields.js";
import { count, counting, countOn, drawn, el, moment, nameAccounts, nothing, PERIODS, refill, roughly, SERVICE_NAMES, serviceOf, sourceName, stateIcon, whyNot } from "./aws-costs-format.js";
import { drawKill } from "./aws-costs-kill.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { createOverview } from "./aws-costs-overview.js";
import { createReports } from "./aws-costs-reports.js";
import { createCostSettings, createStart, TAKES_CHANGES } from "./aws-costs-settings.js";
import { checkRow, followedProjects, loadControlPanel } from "./control-panel.js";
import { elements } from "./elements.js";
import { onPageWake, pageActive } from "./paced.js";
import { makeButton } from "./relay-ui.js";
import { createSearchableSelect } from "./searchable-select.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

/** The views: their names, what makes them, and whether changing something in them needs to know what there is to choose from. */
const TABS = [["overview", "Overview", createOverview], ["breakdown", "Breakdown", createBreakdown], ["anomalies", "Anomalies", createAnomalies], ["activity", "Activity", createActivity], ["alerts", "Alerts", createAlerts, true], ["reports", "Reports", createReports, true], ["settings", "Settings", createCostSettings, true]];
/** What is there instead of them until the costs are set up. */
const START = ["start", "", createStart, true];
const PERIOD_KEY = "joint-bob-aws-costs-period", REFRESH_KEY = "joint-bob-aws-costs-refresh", accountsKey = (project) => `joint-bob-aws-costs-accounts-${project.id}`;
/** What only reads. The app takes any other request for a change: it marks what was pressed, and warns when no answer came. */
const READS = new Set(["board", "breakdown", "activity", "options"]);
/** Answers the page tells about by itself: this person may not look, the project is gone, or the machine did not answer. */
const TOLD = [403, 404, 503];
/** A change the machine refuses for a reason the person can act on, or a machine that did not answer: the page warns, and it is no fault to report. */
const REFUSED = [409, 503];
/** What changes nothing on the page. Whatever else is asked is followed by reading the costs again. That an access does not work is no fault of the app either. */
const TRIES = new Set(["draft", "try-alert", "look", "test-access", "save-key", "test-alert", "kill-preview"]), NOT_WORKING = [400, 403, 409, 503];
const WATCH_MS = 60_000;
/** Without an open project or conversation, and with another machine's costs, nothing tells the page that something happened, so it asks more often. */
const UNTOLD_MS = 10_000;
const isTold = () => view.machine.local && [state.watchSocket, state.socket].some((socket) => socket?.readyState === WebSocket.OPEN);
/** While a machine reads or thinks, the page asks for the outcome. */
const BUSY_MS = 3_000;
/** How often the page is refreshed: in seconds, as soon as something happens, or only when somebody presses something. */
const AT_ONCE = "at-once", BY_HAND = "by-hand", REFRESHES = [[AT_ONCE, "Live"], ["5", "Every 5 s"], ["10", "Every 10 s"], ["30", "Every 30 s"], ["60", "Every minute"], ["300", "Every 5 min"], [BY_HAND, "By hand"]];

/** A project's costs on one machine, for one person: those the page is about, and those of every project it was about before. They stay, so what was read and typed is there when the person comes back. */
let view = null;
const views = new Map();
/** What this person chose earlier, among the choices there are. */
const kept = (key, choices, first) => choices.some(([value]) => value === localStorage.getItem(key)) ? localStorage.getItem(key) : first;
let period = kept(PERIOD_KEY, PERIODS, "last-30-days"), refreshes = kept(REFRESH_KEY, REFRESHES, AT_ONCE);

// ---- the parts of the page ----

const icon = (path) => drawn(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"></path></svg>`);
const iconButton = (label, testid, path, onclick) => el("button", { type: "button", className: "usage-icon-button", title: label, testid, onclick, attrs: { "aria-label": label } }, icon(path));
const status = el("span", { className: "aws-status", testid: "aws-status" }), machines = select(), notices = el("div", { className: "aws-notices", testid: "aws-notices" });
/** The project's name is where another project is chosen. The heading says it to who hears the page, and to Bob (current-screen.js). */
const title = el("h2", { id: "awsCostsTitle", className: "sr-only", attrs: { tabindex: "-1", autofocus: "" } }), projects = createSearchableSelect({ id: "awsCostsProject", testid: "aws-project", label: "Project", placeholder: "Search projects", emptyText: "No projects found" });
projects.root.classList.add("aws-project");
projects.onChange((id) => void openProjectCosts(id, view.tab));
const runsOn = el("label", { className: "aws-runs-on", title: "The machine that reads the costs of this project" }, "Host", machines);
machines.dataset.testid = "aws-machine";
const check = iconButton("Read everything now", "aws-check", "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7", () => void view.ctx.ask("check", { accounts: view.ctx.picked() }));
const periods = select(PERIODS), pace = select(REFRESHES), filter = el("div", { className: "aws-filter", testid: "aws-filter", attrs: { role: "group", "aria-label": "Accounts" } });
periods.setAttribute("aria-label", "Period");
periods.dataset.testid = "aws-period";
pace.setAttribute("aria-label", "How often this page is refreshed");
pace.title = "How often this page is refreshed. How often the accounts are read is in Settings.";
pace.dataset.testid = "aws-refresh";
const tools = el("div", { className: "aws-tools" }), toolbar = el("div", { className: "aws-toolbar" }, periods, tools), content = el("div", { className: "aws-content" });
const tabs = new Map(TABS.map(([id, label]) => [id, makeButton(label, `aws-tab-${id}`, () => show(id), "")])), tabRow = el("nav", { className: "usage-tabs", attrs: { "aria-label": "Views of the Control panel" } }, ...tabs.values());
const dialog = document.querySelector("#awsCosts");
dialog.append(el("div", { className: "aws-card" },
  el("header", { className: "usage-heading" }, el("div", { className: "usage-title" }, el("span", { className: "eyebrow" }, "Control panel", status), title, projects.root), tabRow, el("div", { className: "usage-head-actions" }, runsOn, pace, check, iconButton("Close", "aws-close", "M6 6l12 12M18 6L6 18", () => dialog.close()))),
  el("div", { className: "aws-body atab" }, filter, notices, toolbar, content)));

// ---- asking ----

/** `via` is the machine that passes on what the host is asked, when this one has no line to it. */
const address = ({ project, machine: { local, id, via } }) => ({ projectId: project.id, ...(local ? {} : { nodeId: id }), ...(via ? { via } : {}) });
function command(of, action, params) {
  const { projectId, ...machine } = address(of), body = JSON.stringify({ action, projectId, ...params });
  if (READS.has(action)) return api(`/api/aws-costs?${new URLSearchParams({ ...machine, command: body })}`, { background: true, quietStatuses: TOLD });
  return api(`/api/aws-costs?${new URLSearchParams(machine)}`, { method: "POST", body, quietStatuses: TRIES.has(action) ? NOT_WORKING : REFUSED });
}

/** What could not be deleted in AWS after instant events were switched off or got other credentials. A machine with an earlier version does not have them. */
function tellLeft(left = []) {
  if (left.length) toast.error(`This is still in AWS. ${left[0]}${left.length > 1 ? ` (and ${left.length - 1} more)` : ""}`);
}

/** What the views share. */
function contextOf(mine) {
  const ctx = {
    project: () => mine.project, machine: () => mine.machine, costs: () => mine.costs, canChange: () => mine.canChange, options: () => mine.options, period: () => period, address: () => address(mine),
    /** What the machine shares that the costs run on, while another one is chosen for them. */
    from: () => mine.from?.costs ? mine.from.ctx : null,
    /** Has a field choose the machine too. */
    fillMachines: (control) => fillMachines(control, mine),
    choose,
    /** The accounts the person chose to see; all that are followed when there are none. */
    picked: () => mine.accounts,
    pick(accounts) {
      mine.accounts = accounts;
      localStorage.setItem(accountsKey(mine.project), JSON.stringify(accounts));
      drawFilter(mine, mine.shown);
      void refresh(mine);
    },
    /** Answers, or throws why not. */
    command: (action, params) => command(mine, action, params),
    /** Answers null after telling the person why something could not be done. */
    async ask(action, params = {}) {
      let answer = null;
      // While the costs cannot be read the page says so once, not for each part of it. A machine that did not answer is
      // restarting or away: the person is warned, and it is no fault to report.
      try { answer = await command(mine, action, params); } catch (error) {
        const told = READS.has(action) && mine.problem;
        if (error.status === 409 || (error.status === 503 && !told)) toast(error.message, 8000, "warning");
        else if (!told) toast.error(error.message);
      }
      // After a refusal too: the page can be behind what is saved.
      if (!READS.has(action) && !TRIES.has(action)) { mine.awaits = true; await refresh(mine); }
      // What is not told any more leaves the left bar at once, too.
      if (action === "save" || action === "dismiss") loadControlPanel();
      return answer;
    },
    /** Saves what `edit(settings)` changes. One save follows the other, so each starts from what the one before it left. */
    save(edit) {
      const next = async () => {
        const { costs, options } = mine, settings = costs?.settings ?? options.defaults, saved = await ctx.ask("save", { settings: { ...settings, ...edit(settings) }, replaces: costs?.savedAt ?? null });
        if (saved) tellLeft(saved.left);
        if (saved && !costs) await recount();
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
      await recount();
    },
    /** Reads what there is to choose from, and has the view that is shown offer it. Answers whether that worked. */
    async loadOptions() {
      const options = await ctx.ask("options", { timezone: localTimezone() });
      if (options) { mine.options = options; mine.made.get(mine.shown)?.offer?.(); }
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
  const { canChange } = mine;
  try { Object.assign(mine, await command(mine, "board", { accounts: mine.accounts, period, watching: pageActive() }), { problem: null }); }
  catch (error) { mine.problem = whyNot(error); }
  // The views have other things in them for someone who may only look.
  if (mine.canChange !== canChange) forget(mine);
  if (mine.costs) checkRow(mine.project.id, mine.costs);
  if (mine === view) draw();
}

const current = () => dialog.open && view.machine && document.visibilityState === "visible";
/** How long until the page asks again, or null when only the person makes it. What they asked for is awaited at any pace. */
function pause(mine) {
  const working = mine.costs?.working, busy = Boolean(working && (working.check || working.analysis || working.question || working.report || mine.costs.accounts.some(({ kill }) => kill?.going)));
  mine.awaits &&= busy;
  if (busy && (mine.awaits || refreshes === AT_ONCE)) return BUSY_MS;
  if (refreshes === AT_ONCE) return isTold() ? WATCH_MS : UNTOLD_MS;
  return refreshes === BY_HAND ? null : Number(refreshes) * 1000;
}
function plan() {
  clearTimeout(timer);
  if (!dialog.open || !view.machine) return;
  const ms = pause(view);
  if (ms !== null) timer = setTimeout(() => { if (current()) void refresh(view); }, ms);
}
onPageWake(() => { if (current() && refreshes !== BY_HAND) void refresh(view); });
window.addEventListener("aws-costs-changed", (event) => { if (current() && refreshes === AT_ONCE && view.machine.local && event.detail === view.project.id) void refresh(view); });
// How long ago the accounts were read counts on between two readings.
setInterval(() => { if (current()) countOn(dialog); }, 1000);
// A key added in Secrets can be chosen at once.
elements.secretScopeDialog.addEventListener("close", () => { if (dialog.open && view.options) void view.ctx.loadOptions(); });

// ---- drawing ----

/** The accounts the page is about now. */
const shownAccounts = ({ accounts, picked }) => accounts.filter(({ id }) => picked.includes(id));

/** When everything was last read, and when it is next. Of several accounts it is the latest and the soonest. */
function statusWords(costs) {
  const { settings, working } = costs, shown = shownAccounts(costs), read = shown.flatMap(({ check: last }) => last ? [last.at] : []), next = shown.filter(({ enabled }) => enabled).map((account) => account.next.check);
  if (!read.length) return [working.check ? "Reading…" : ""];
  return ["Read ", counting("ago", Math.max(...read)), settings.enabled && next.length ? "." : ". Paused.", ...(settings.enabled && next.length ? working.check ? [" Reading again…"] : [" Next ", counting("soon", Math.min(...next)), "."] : [])];
}

const notice = (state, words, tools) => el("div", { className: "aws-notice", attrs: { "data-state": state } }, stateIcon(state), el("div", {}, words), tools);

/** What is wrong with the reading of one account. `whose` begins the sentence when there are several. */
function accountNotice(ctx, account, whose) {
  const { id, name, check: last, sources, enabled } = account, service = SERVICE_NAMES[serviceOf(account)], failed = Object.entries(sources).filter(([, source]) => source.error), read = last && ` · ${moment(last.at)}`;
  // Put away by what it says: something else that cannot be read is told again.
  const said = last?.error?.slice(0, 500) ?? failed.map(([source]) => source).join(" "), title = last?.error ? `${service} could not be read` : `${count(failed.length, "part")} could not be read`;
  if (ctx.costs().dismissedNotices?.some((item) => item.account === id && item.id === said)) return [];
  const tools = (about) => itemTools(ctx, { title: about, accounts: [id], about: () => account, dismiss: { what: "notice", account: id, id: said, title: `${whose}${title}` } });
  if (last?.error) return [notice("critical", [`${whose}${service} could not be read: ${last.error}${read} `, ctx.canChange() && makeButton("Change the access", "aws-fix-access", () => void show("settings", id), "aws-link")], tools(`why the ${service} account “${name}” could not be read`))];
  if (failed.length) return [notice("warning", el("details", {}, el("summary", { testid: "aws-not-read" }, `${whose}${count(failed.length, "part")} could not be read; everything else is here${read}`), el("ul", {}, failed.map(([source, { error }]) => el("li", {}, el("b", {}, sourceName(account, source)), `: ${error}`)))), tools(`what could not be read of the ${service} account “${name}”`))];
  return last || !enabled ? [] : [notice("info", `${whose}The first reading looks everywhere, so it takes up to a minute.`)];
}

function noticesOf({ problem, costs, canChange, ctx }) {
  const list = problem ? [notice("critical", `The costs could not be read: ${problem}`)] : [];
  if (!costs) return list;
  if (!costs.settings.enabled) list.push(notice("info", ["These costs are paused: nothing new is read. ", canChange && makeButton("Go on", "aws-resume", () => void ctx.save(() => ({ enabled: true })), "aws-link")]));
  return [...list, ...shownAccounts(costs).flatMap((account) => accountNotice(ctx, account, costs.accounts.length > 1 ? `${account.name}: ` : ""))];
}

/** Which of several accounts the page is about: all of them, or those that are pressed. */
function drawFilter({ costs, accounts: picked, ctx }, tab) {
  const all = costs?.accounts ?? [], isPicked = ({ id }) => picked.includes(id);
  const chip = (label, testid, on, id, onclick) => el("button", { type: "button", className: "aws-chip", testid, dir: "auto", onclick, attrs: { "aria-pressed": String(on), "data-account": id } }, label);
  filter.hidden = all.length < 2 || tab === "settings";
  refill(filter, [chip("All accounts", "aws-filter-all", !all.some(isPicked), "", () => ctx.pick([])), ...all.map((account) => chip(account.name, "aws-filter-account", isPicked(account), account.id, () => {
    const now = view.costs.accounts.filter(({ id }) => view.accounts.includes(id) !== (id === account.id)).map(({ id }) => id);
    ctx.pick(now);
  }))]);
}

/** Every project of this person can be chosen, first those whose costs are followed. */
function fillProjects() {
  const followed = followedProjects(), known = new Set(followed.map(({ projectId }) => projectId));
  projects.setOptions([
    ...followed.map(({ projectId, name, spent, checkedAt }) => ({ value: projectId, label: name, group: "Set up", detail: checkedAt === null ? "Not read yet" : `${roughly(spent)} this month` })),
    ...state.projects.filter(({ id }) => !known.has(id)).map(({ id, name }) => ({ value: id, label: name, group: "Not set up yet" })),
  ]);
}
window.addEventListener("control-panel-projects", fillProjects);

/** The machines that share the project. One that did not answer can be chosen too, and is asked again then. */
function fillMachines(control, { machines: list, machine }) {
  refill(control, list.map(({ id, name, local, costs, error }) => new Option(`${name}${local ? " (this machine)" : ""}${error && !costs ? ", did not answer" : ""}`, id)));
  control.value = machine.id;
}
/** The form that sets the costs up has a field of its own for the machine. */
function drawMachines(inForm) {
  fillMachines(machines, view);
  runsOn.hidden = inForm || view.machines.length < 2;
}

/** Why there is nothing to see and nothing to start. A person can always start the costs on the machine they sit at. */
const refusal = ({ project, machine: { name } }) => `${name} does not follow the costs of ${project.name}, and does not let you set them up from here. ${TAKES_CHANGES}`;

/** What is there before the first answer. */
function blank() {
  status.textContent = "";
  tabRow.hidden = check.hidden = pace.hidden = filter.hidden = toolbar.hidden = true;
  refill(notices, []);
  content.replaceChildren(nothing("Reading…"));
}

function draw() {
  const { costs, canChange, problem, tab } = view, setUp = costs !== null, next = setUp ? tab : "start";
  drawMachines(!setUp && canChange);
  if (setUp) nameAccounts(costs.accounts);
  status.replaceChildren(...(setUp ? statusWords(costs) : []));
  refill(notices, noticesOf(view));
  drawFilter(view, next);
  tabRow.hidden = pace.hidden = !setUp;
  check.hidden = !setUp || !canChange;
  check.disabled = setUp && costs.working.check;
  if (problem && !setUp) {
    // The form to set them up stays, with what was typed in it.
    if (!view.shown) content.replaceChildren();
  } else if (!setUp && !canChange) {
    view.shown = null;
    content.replaceChildren(nothing(refusal(view)));
  } else if (view.shown === next) view.made.get(next).update();
  else void show(next);
  drawKill();
}

/** Shows a view, made when it is first wanted. `wanted` is what in it another view points at. */
async function show(id, wanted = null) {
  const mine = view, [, , create, choosing] = [...TABS, START].find(([tab]) => tab === id);
  if (mine.costs) mine.tab = id;
  if (choosing && mine.canChange) {
    // Since it was read, keys can have been added to Secrets or deleted there. Only the first time, and for an editor that opens at once, it is waited for.
    const loaded = mine.ctx.loadOptions();
    if ((!mine.options || wanted) && !await loaded) return;
  }
  if (mine !== view || mine.costs && mine.tab !== id) return;
  if (!mine.made.has(id)) mine.made.set(id, create(mine.ctx));
  const tab = mine.made.get(id);
  mine.shown = id;
  for (const [name, button] of tabs) button.setAttribute("aria-pressed", String(name === id));
  drawFilter(mine, id);
  toolbar.hidden = !tab.usesPeriod && !tab.tools.length;
  periods.hidden = !tab.usesPeriod;
  tools.replaceChildren(...tab.tools.flat().filter(Boolean));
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

pace.value = refreshes;
pace.addEventListener("change", () => {
  refreshes = pace.value;
  localStorage.setItem(REFRESH_KEY, refreshes);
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
function viewOf(project, list, machine, tab, from = null) {
  const mine = forget({ project, machines: list, machine, tab, from, person: state.accountId, accounts: JSON.parse(localStorage.getItem(accountsKey(project)) ?? "[]"), costs: null, canChange: false, options: null, problem: null, reading: null, again: false, awaits: false, saving: Promise.resolve() });
  mine.ctx = contextOf(mine);
  return mine;
}

/** The machines and the left bar are read again when somebody started or stopped following the costs. */
async function recount() {
  const mine = view;
  loadControlPanel();
  try { await readMachines(mine); if (mine === view) draw(); } catch (error) { toast.error(error.message); }
}

function choose(id) {
  const { project, machines: list, tab, costs, canChange, from } = view, before = costs && canChange ? view : from;
  view = viewOf(project, list, list.find((machine) => machine.id === id), tab, before?.machine.id === id ? null : before);
  views.set(project.id, view);
  blank();
  drawMachines(false);
  return refresh(view);
}
machines.addEventListener("change", () => void choose(machines.value));

/** Opens a project's Control panel, on a view and at a place in it when they are asked for. */
export async function openAwsCosts(project, tab = null, place = null) {
  const before = view, kept = views.get(project.id), known = kept?.person === state.accountId;
  view = known ? Object.assign(kept, { project, shown: null }) : viewOf(project, [], null, "overview");
  if (tab && tabs.has(tab)) view.tab = tab;
  showPage();
  window.dispatchEvent(new CustomEvent("aws-costs-page", { detail: project.id }));
  title.textContent = project.name;
  fillProjects();
  projects.setValue(project.id);
  // The page still has another project's view in it.
  if (view !== before) blank();
  if (known) {
    draw();
    await refresh(view);
  } else await openFirst(view);
  // Meanwhile another project can have been opened, and these costs can be gone.
  if (place && view.project === project && view.costs) await show(tab, place);
}

/** Finds the machine that a project's costs are on. */
async function openFirst(mine) {
  runsOn.hidden = true;
  try { await readMachines(mine); } catch (error) { if (mine === view) { view = null; dialog.close(); } throw error; }
  if (mine !== view) return;
  await choose((mine.machines.find(({ local, costs }) => local && costs) ?? mine.machines.find(({ costs }) => costs) ?? mine.machines[0]).id);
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
dialog.addEventListener("close", () => { document.body.classList.remove("aws-costs-page"); clearTimeout(timer); window.dispatchEvent(new CustomEvent("aws-costs-page", { detail: null })); });
new ResizeObserver(measure).observe(side);
// Another place takes the middle, whether it was chosen in the column, in the search or by Bob.
const makeRoom = () => { if (document.body.classList.contains("aws-costs-page")) dialog.close(); };
// What opens this page, and what only moves or shortens the list of alerts, leaves it open. A button can be drawn anew by its own click, in Safari before its click gets here: the path still knows what was clicked.
const staysOpen = (event) => event.composedPath().some((node) => node instanceof Element && node.matches("#controlPanel, .bar-project-costs, .bar-alert-open.costs, .bar-alert-close, .bar-alerts-head, .bar-alerts-more"));
for (const column of document.querySelectorAll(".shell > :is(.ws-side, .ws-recent, .ws-foot)")) column.addEventListener("click", (event) => { if (event.target.closest("button") && !staysOpen(event)) makeRoom(); });
window.addEventListener("app-view-changed", makeRoom);
window.addEventListener("workspace-places-changed", () => { if (usage.open) makeRoom(); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || !document.body.classList.contains("aws-costs-page") || document.querySelector("dialog[open]:modal, [popover]:not([popover=manual]):popover-open")) return;
  event.preventDefault();
  dialog.close();
});
