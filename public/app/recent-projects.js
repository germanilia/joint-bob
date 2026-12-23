// The sidebar's recent projects: the ones worked in last, each with how many of its conversations need the person.
// The board's cards (workspace-cards) say when a project was last worked in. Styles: native.css.
import { state } from "./state.js";

const SHOWN = 9;
const host = document.getElementById("workspaceRecentProjects");
let cards = [];

/** The projects by their newest conversation; the ones without any keep their own order after them. */
function recentProjects() {
  const newest = new Map();
  for (const card of cards) {
    const at = Date.parse(card.updatedAt) || 0;
    if (at > (newest.get(card.projectId) ?? 0)) newest.set(card.projectId, at);
  }
  return [...(state.projects ?? [])].sort((a, b) => (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0));
}

const FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7h6l2 2h9v10h-17z"/></svg>';

function row(label, title, onClick, testid) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost ws-place ws-recent-row";
  button.title = title;
  button.dataset.testid = testid;
  const name = document.createElement("span");
  name.className = "ws-place-label";
  name.textContent = label;
  button.append(name);
  button.addEventListener("click", onClick);
  return button;
}

/** A project is the open place only beside its list; Home, Costs and the control center's pages are places of their own. */
function showsProject() {
  const { classList } = document.body;
  return classList.contains("ws-column-projects") && !["view-control", "ws-home", "costs-page"].some((name) => classList.contains(name));
}

let drawn = "";
function render({ open, all }) {
  const projects = recentProjects();
  const listed = projects.slice(0, SHOWN).map((project) => ({
    project,
    waiting: cards.filter((card) => card.projectId === project.id && card.column === "needs-you").length,
    active: project.id === state.activeProjectId && showsProject(),
  }));
  const signature = JSON.stringify([projects.length, listed.map((item) => [item.project.id, item.project.name, item.waiting, item.active])]);
  if (signature === drawn) return;
  drawn = signature;
  const heading = document.createElement("h2");
  heading.textContent = "Recent projects";
  host.replaceChildren(...(projects.length ? [heading] : []), ...listed.map(({ project, waiting, active }) => {
    const button = row(project.name, project.path ?? project.name, () => open(project), "workspace-recent-project");
    button.dataset.projectId = project.id;
    button.classList.toggle("on", active);
    button.insertAdjacentHTML("afterbegin", FOLDER);
    if (waiting) {
      const count = document.createElement("i");
      count.className = "ws-place-note";
      count.textContent = String(waiting);
      count.title = `${waiting} need${waiting === 1 ? "s" : ""} you`;
      button.append(count);
    }
    return button;
  }));
  if (projects.length > SHOWN) host.append(row(`All ${projects.length} projects`, "Every project", all, "workspace-recent-all"));
}

/** `open` shows a project's conversations, `all` the list of projects. */
export function initRecentProjects(actions) {
  const draw = () => render(actions);
  window.addEventListener("workspace-cards", (event) => { cards = event.detail.cards ?? []; draw(); });
  for (const name of ["project-selected", "workspace-column-changed", "running-refreshed", "app-preferences-applied", "app-signed-in", "app-view-changed"]) window.addEventListener(name, draw);
  new MutationObserver(draw).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  draw();
}
