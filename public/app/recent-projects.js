// The projects in the left bar: the ones worked in last, and under each of them its newest conversations, so another
// project's conversation is one click away. The board (workspace-conversations) says what there is. Styles: native.css.
import { amountOf, followedProjects } from "./control-panel.js";
import { conversationRow } from "./recents-bar.js";
import { state } from "./state.js";

const SHOWN = 9, CONVERSATIONS = 5, OPEN_KEY = "joint-bob-bar-projects-open";
/** Before the person folds or unfolds one, the projects worked in last are open. */
const OPEN_AT_FIRST = 2;
const host = document.getElementById("workspaceRecentProjects");
let cards = [], followed = [];
let unfolded = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null");

/** The projects by their newest conversation, each with its own, newest first; the ones without any keep their order after them. */
function recentProjects() {
  const own = Map.groupBy([...cards].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""))), ({ projectId }) => projectId);
  const newest = (project) => Date.parse(own.get(project.id)?.[0].updatedAt) || 0;
  return [...(state.projects ?? [])].sort((a, b) => newest(b) - newest(a)).map((project) => ({ project, conversations: own.get(project.id) ?? [] }));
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

function projectGroup({ project, conversations, waiting, open }, actions, redraw) {
  const group = document.createElement("div"), head = document.createElement("div");
  group.className = "bar-project";
  head.className = "bar-project-head";
  const row = button("ws-place ws-recent-row", project.name, project.path ?? project.name, "workspace-recent-project", () => {
    const now = new Set(unfolded ?? recentProjects().slice(0, OPEN_AT_FIRST).map((item) => item.project.id));
    if (!now.delete(project.id)) now.add(project.id);
    unfolded = [...now];
    localStorage.setItem(OPEN_KEY, JSON.stringify(unfolded));
    redraw();
  });
  row.dataset.projectId = project.id;
  row.setAttribute("aria-expanded", String(open));
  const chevron = document.createElement("span");
  chevron.className = "bar-chevron";
  chevron.setAttribute("aria-hidden", "true");
  row.prepend(chevron);
  if (waiting) {
    const count = document.createElement("i");
    count.className = "ws-place-note";
    count.textContent = String(waiting);
    count.title = `${waiting} need${waiting === 1 ? "s" : ""} you`;
    row.append(count);
  }
  const start = button("bar-project-new", "+", `New conversation in ${project.name}`, "bar-project-new", () => actions.start(project));
  start.setAttribute("aria-label", start.title);
  const costs = followed.find(({ projectId }) => projectId === project.id);
  head.append(row);
  if (costs?.checkedAt) {
    head.append(amountOf(costs));
  }
  head.append(start);
  group.append(head);
  if (!open) return group;
  group.append(...conversations.slice(0, CONVERSATIONS).map((card) => conversationRow(card, { testid: "bar-project-conversation", onOpen: () => actions.open(card) })));
  const more = conversations.length > CONVERSATIONS ? `All ${conversations.length} conversations` : "Conversations and notes";
  group.append(button("cp-project bar-project-all", more, `Every conversation of ${project.name}, with search, filters, notes and worktrees`, "bar-project-all", () => actions.openProject(project)));
  return group;
}

let drawn = "";
function render(actions, redraw) {
  const projects = recentProjects(), first = projects.slice(0, OPEN_AT_FIRST).map((item) => item.project.id);
  const listed = projects.slice(0, SHOWN).map((item) => ({ ...item, open: (unfolded ?? first).includes(item.project.id), waiting: item.conversations.filter((card) => card.column === "needs-you").length }));
  const signature = JSON.stringify([projects.length, followed, state.activeProjectId, state.activeSessionId, state.activeSessionPath, listed.map(({ project, open, waiting, conversations }) =>
    [project.id, project.name, open, waiting, conversations.length, open && conversations.slice(0, CONVERSATIONS).map((card) => [card.conversationId, card.title, card.column, card.updatedAt])])]);
  if (signature === drawn) return;
  drawn = signature;
  const focused = host.contains(document.activeElement) ? document.activeElement.dataset.projectId : undefined;
  const heading = document.createElement("div"), words = document.createElement("h2");
  heading.className = "sidebar-recents-head";
  words.textContent = "Projects";
  heading.append(words, button("", `All ${projects.length}`, "Every project, with search and filters", "workspace-recent-all", actions.all));
  host.replaceChildren(...(projects.length ? [heading] : []), ...listed.map((item) => projectGroup(item, actions, redraw)));
  if (focused) host.querySelector(`[data-project-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** `open` opens a conversation, `openProject` a project's whole list, `start` a new conversation in it, `all` the list of projects. */
export function initRecentProjects(actions) {
  const draw = () => render(actions, draw);
  window.addEventListener("workspace-conversations", (event) => { cards = event.detail.cards; draw(); });
  window.addEventListener("control-panel-projects", () => { followed = followedProjects(); draw(); });
  for (const name of ["project-selected", "workspace-column-changed", "running-refreshed", "app-preferences-applied", "app-signed-in", "app-view-changed"]) window.addEventListener(name, draw);
  new MutationObserver(draw).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  draw();
}
