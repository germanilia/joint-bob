// The projects in the left bar, under their workspaces: the ones worked in last first, and under each of them its newest
// conversations, so another project's conversation is one click away. The board (workspace-conversations) says what there
// is; the view menu and the search box above choose what of it is listed. Styles: native.css.
import { amountOf, followedProjects } from "./control-panel.js";
import { menuIcon } from "./icons.js";
import { groupedProjects, openWorkspaceMenu, WORKSPACE_HUES } from "./project-list.js";
import { conversationRow, hideDoneConversations, lineMenu, setHideDoneConversations, sidebarConversationVisible } from "./recents-bar.js";
import { openRowMenu } from "./row-menu.js";
import { isProjectPinned, sortPinnedFirst } from "./session-rows.js";
import { state } from "./state.js";

/** How many projects and conversations show at first, and how many "Show more" adds. */
const PROJECTS = 5, UNGROUPED = 9, CONVERSATIONS = 5, STEP = 10;
/** Before the person folds or unfolds one, the projects worked in last are open. */
const OPEN_AT_FIRST = 2;
const ACTIVE = ["needs-you", "running", "review"];
const host = document.getElementById("workspaceRecentProjects"), find = document.getElementById("barFind"), bar = document.getElementById("workspaceRecent");
const kept = (key, otherwise) => JSON.parse(localStorage.getItem(key) ?? "null") ?? otherwise;
const keep = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const OPEN_KEY = "joint-bob-bar-projects-open", FOLDED_KEY = "joint-bob-bar-workspaces-folded", VIEW_KEY = "joint-bob-bar-view";
let cards = [], followed = [], opened = [];
let unfolded = kept(OPEN_KEY, null), folded = kept(FOLDED_KEY, []), view = kept(VIEW_KEY, { workspaces: true, byName: false, activeOnly: false });
/** What "Show more" added, by project or workspace, until the page is loaded again. */
const added = new Map();

/** The projects with their conversations, newest first, or by name; the ones without any keep their order after them. */
function listedProjects(query) {
  const own = Map.groupBy([...cards].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""))), ({ projectId }) => projectId);
  const newest = (project) => Date.parse(own.get(project.id)?.[0].updatedAt) || 0;
  const recent = [...(state.projects ?? [])].sort((a, b) => newest(b) - newest(a));
  opened = unfolded ?? recent.slice(0, OPEN_AT_FIRST).map(({ id }) => id);
  if (view.byName) recent.sort((a, b) => a.name.localeCompare(b.name));
  return recent.map((project) => {
    let conversations = (own.get(project.id) ?? []).filter(({ column }) => sidebarConversationVisible(column));
    if (view.activeOnly) conversations = conversations.filter((card) => ACTIVE.includes(card.column));
    const waiting = conversations.filter((card) => card.column === "needs-you").length;
    const named = project.name.toLowerCase().includes(query), found = query ? conversations.filter((card) => card.title?.toLowerCase().includes(query)) : [];
    if (found.length) conversations = found;
    return { project, conversations, waiting, open: found.length > 0 || opened.includes(project.id), listed: query ? named || found.length > 0 : !view.activeOnly || conversations.length > 0 };
  }).filter((item) => item.listed);
}

/** The listed projects under their workspaces, the one worked in last first; or all in one. */
function groups(items) {
  if (!view.workspaces) return [{ id: "", label: "", items: sortPinnedFirst(items, ({ project }) => isProjectPinned(project.id)) }];
  const byId = new Map(items.map((item) => [item.project.id, item])), place = new Map(items.map((item, index) => [item.project.id, index]));
  const first = (group) => Math.min(...group.projects.map(({ id }) => place.get(id)));
  const found = groupedProjects(items.map((item) => item.project), "").filter((group) => group.projects.length);
  if (!view.byName) found.sort((a, b) => first(a) - first(b));
  return found.map((group) => ({ ...group, color: WORKSPACE_HUES[group.index % WORKSPACE_HUES.length], items: group.projects.map(({ id }) => byId.get(id)) }));
}

function button(className, label, title, testid, onClick) {
  const made = document.createElement("button");
  made.type = "button";
  made.className = `ghost ${className}`;
  made.title = title;
  made.dataset.testid = testid;
  const name = document.createElement("span");
  name.className = "ws-place-label";
  name.textContent = label;
  made.append(name);
  made.addEventListener("click", onClick);
  return made;
}

function chevron() {
  const mark = document.createElement("span");
  mark.className = "bar-chevron";
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

function note(text, title) {
  const count = document.createElement("i");
  count.className = "ws-place-note";
  count.textContent = text;
  count.title = title;
  return count;
}

/** "Show 10 more" adds to the list where it is. */
function showMore(id, shown, total, what, redraw) {
  const count = Math.min(STEP, total - shown);
  return button("bar-show-more", `Show ${count} more`, `${total - shown} more ${what}`, "bar-show-more", () => { added.set(id, (added.get(id) ?? 0) + STEP); redraw(); });
}

function projectGroup({ project, conversations, waiting, open }, actions, redraw) {
  const group = document.createElement("div"), head = document.createElement("div");
  group.className = "bar-project";
  head.className = "bar-project-head";
  const row = button("ws-place ws-recent-row", project.name, project.path ?? project.name, "workspace-recent-project", () => {
    const now = new Set(opened);
    if (!now.delete(project.id)) now.add(project.id);
    unfolded = [...now];
    keep(OPEN_KEY, unfolded);
    redraw();
  });
  row.dataset.projectId = project.id;
  row.setAttribute("aria-expanded", String(open));
  row.prepend(chevron());
  if (waiting) row.append(note(String(waiting), `${waiting} need${waiting === 1 ? "s" : ""} you`));
  const start = button("bar-project-new", "+", `New conversation in ${project.name}`, "bar-project-new", () => actions.start(project));
  start.setAttribute("aria-label", start.title);
  const costs = followed.find(({ projectId }) => projectId === project.id);
  head.append(row);
  if (costs?.checkedAt) head.append(amountOf(costs));
  head.append(start);
  lineMenu(head, project.name, (anchor) => actions.projectMenu(project, anchor));
  group.append(head);
  if (!open) return group;
  const shown = conversations.slice(0, CONVERSATIONS + (added.get(project.id) ?? 0)), foot = document.createElement("div");
  group.append(...shown.map((card) => conversationRow(card, { testid: "bar-project-conversation", onOpen: () => actions.open(card), onMenu: (anchor) => actions.menu(card, anchor) })));
  foot.className = "bar-project-foot";
  if (shown.length < conversations.length) foot.append(showMore(project.id, shown.length, conversations.length, `conversations of ${project.name}`, redraw));
  foot.append(button("bar-show-more bar-project-all", "Open project", `Every conversation of ${project.name}, with search, filters, notes and worktrees`, "bar-project-all", () => actions.openProject(project)));
  group.append(foot);
  return group;
}

function workspaceGroup(group, query, actions, redraw) {
  const section = document.createElement("section"), isFolded = !query && folded.includes(group.id);
  section.className = "bar-workspace";
  if (group.label) {
    const head = document.createElement("div"), waiting = group.items.reduce((sum, item) => sum + item.waiting, 0);
    head.className = "bar-workspace-head";
    head.dataset.color = group.color;
    const row = button("ws-recent-row", group.label, `Workspace ${group.label}`, "bar-workspace", () => {
      folded = isFolded ? folded.filter((id) => id !== group.id) : [...folded, group.id];
      keep(FOLDED_KEY, folded);
      redraw();
    });
    row.dataset.workspaceId = group.id;
    row.setAttribute("aria-expanded", String(!isFolded));
    const mark = document.createElement("i");
    mark.className = "bar-workspace-mark";
    row.prepend(mark);
    row.append(chevron());
    if (isFolded && waiting) row.append(note(String(waiting), `${waiting} need you`));
    head.append(row, note(String(group.items.length), `${group.items.length} project${group.items.length === 1 ? "" : "s"}`));
    lineMenu(head, group.label, (anchor) => openWorkspaceMenu(anchor, group));
    section.append(head);
  }
  if (isFolded) return section;
  const shown = group.items.slice(0, query ? undefined : (group.label ? PROJECTS : UNGROUPED) + (added.get(group.id) ?? 0));
  section.append(...shown.map((item) => projectGroup(item, actions, redraw)));
  if (shown.length < group.items.length) section.append(showMore(group.id, shown.length, group.items.length, "projects", redraw));
  return section;
}

/** What the list shows and how; each entry is a switch. */
function openViewMenu(anchor, redraw) {
  const entry = (label, name, on, change) => ({ label, icon: on ? "check" : "none", testid: `bar-view-${name}`, onSelect: () => { view = { ...view, ...change }; keep(VIEW_KEY, view); redraw(); } });
  openRowMenu(anchor, [
    entry("Group by workspace", "workspaces", view.workspaces, { workspaces: !view.workspaces }),
    entry("Newest first", "newest", !view.byName, { byName: false }),
    entry("By name", "name", view.byName, { byName: true }),
    entry("Only waiting or running", "active", view.activeOnly, { activeOnly: !view.activeOnly }),
    {
      label: "Hide done conversations",
      icon: hideDoneConversations ? "check" : "none",
      pressed: hideDoneConversations,
      testid: "bar-view-hide-done",
      onSelect: () => { setHideDoneConversations(!hideDoneConversations); redraw(); },
    },
  ]);
}

function heading(actions, redraw) {
  const head = document.createElement("div"), words = document.createElement("h2");
  head.className = "sidebar-recents-head";
  words.textContent = view.activeOnly ? "Projects · waiting or running" : "Projects";
  const choose = button("bar-view", "", "What the list shows", "bar-view", () => openViewMenu(choose, redraw));
  choose.classList.toggle("on", view.activeOnly || hideDoneConversations);
  choose.setAttribute("aria-label", choose.title);
  choose.setAttribute("aria-haspopup", "true");
  choose.replaceChildren(menuIcon("sliders"));
  head.append(words, choose, button("", `All ${state.projects.length}`, "Every project, with search and filters", "workspace-recent-all", actions.all));
  return head;
}

let drawn = "";
function render(actions, redraw) {
  const query = find.value.trim().toLowerCase(), items = groups(listedProjects(query));
  bar.classList.toggle("finding", Boolean(query));
  const signature = JSON.stringify([query, view, hideDoneConversations, folded, [...added], followed, state.projects?.length, state.activeProjectId, state.activeSessionId, state.activeSessionPath, items.map((group) =>
    [group.id, group.label, group.items.map(({ project, open, waiting, conversations }) => [project.id, project.name, open, waiting, conversations.length, open && conversations.slice(0, CONVERSATIONS + (added.get(project.id) ?? 0)).map((card) => [card.conversationId, card.title, card.column, card.updatedAt])])])]);
  if (signature === drawn) return;
  drawn = signature;
  const focused = host.contains(document.activeElement) ? document.activeElement.dataset : {};
  const nothing = document.createElement("p");
  nothing.className = "bar-nothing";
  nothing.textContent = query ? "Nothing found here. Press Search above to look everywhere." : "Nothing waits for you or runs.";
  host.replaceChildren(...(state.projects?.length ? [heading(actions, redraw), ...(items.some((group) => group.items.length) ? items.map((group) => workspaceGroup(group, query, actions, redraw)) : [nothing])] : []));
  const again = focused.projectId ? `[data-project-id="${CSS.escape(focused.projectId)}"]` : focused.workspaceId ? `[data-workspace-id="${CSS.escape(focused.workspaceId)}"]` : "";
  if (again) host.querySelector(again)?.focus({ preventScroll: true });
}

/** `open` opens a conversation and `menu` its menu, `openProject` a project's whole list and `projectMenu` its menu, `start` a new conversation in it, `all` the list of projects. */
export function initRecentProjects(actions) {
  const draw = () => render(actions, draw);
  window.addEventListener("workspace-conversations", (event) => { cards = event.detail.cards; draw(); });
  window.addEventListener("control-panel-projects", () => { followed = followedProjects(); draw(); });
  find.addEventListener("input", draw);
  find.addEventListener("keydown", (event) => {
    if (event.key === "Enter") host.querySelector('[data-testid="bar-project-conversation"], [data-testid="workspace-recent-project"]')?.click();
    if (event.key !== "Escape" || !find.value) return;
    event.stopPropagation();
    find.value = "";
    draw();
  });
  for (const name of ["project-selected", "workspace-column-changed", "running-refreshed", "app-preferences-applied", "app-signed-in", "app-view-changed"]) window.addEventListener(name, draw);
  new MutationObserver(draw).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  draw();
}
