// The Control panel in the left bar: a link to the page with what the projects run and cost on AWS, and under it every
// project whose costs are followed, on this machine or another one. The list is read when somebody signs in, when a project
// starts being followed, when it is read for the first time and when the page is closed.
import { api } from "./api.js";
import { dollars } from "./aws-cost-charts.js";
import { roughly } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const FOLDED_KEY = "joint-bob-control-panel-folded", LAST_KEY = "joint-bob-control-panel-project";
const section = document.querySelector("#controlPanel"), fold = document.querySelector("#controlPanelFold"), list = document.querySelector("#controlPanelProjects");
let followed = [], openProject = null;

/** The projects whose costs are followed, as they were read last. */
export const followedProjects = () => followed;

function rowOf({ projectId, name, error, spent, budget, checkedAt }) {
  const row = document.createElement("button"), label = document.createElement("span");
  const over = budget !== null && spent > budget;
  row.type = "button";
  row.className = "ghost cp-project";
  row.dataset.testid = "control-panel-project";
  row.dataset.projectId = projectId;
  row.classList.toggle("on", projectId === openProject);
  row.classList.toggle("warn", Boolean(error) || over);
  row.title = error ? `AWS could not be read: ${error}` : checkedAt === null ? "Not read yet" : `${dollars(spent)} this month${over ? `, over the budget of ${roughly(budget)}` : ""}`;
  label.textContent = name;
  row.append(label);
  if (checkedAt !== null) {
    const amount = document.createElement("small");
    amount.textContent = roughly(spent);
    row.append(amount);
  }
  row.addEventListener("click", () => void openProjectCosts(projectId));
  return row;
}

function draw() {
  fold.hidden = !followed.length;
  list.replaceChildren(...followed.map(rowOf));
}

async function load() {
  const { projects, complete } = await api("/api/aws-costs/projects?everywhere=1"), found = new Set(projects.map(({ projectId }) => projectId));
  // A machine that cannot say now has not stopped following its projects.
  followed = complete ? projects : [...projects, ...followed.filter(({ projectId }) => !found.has(projectId))];
  draw();
  window.dispatchEvent(new CustomEvent("control-panel-projects"));
}
export const loadControlPanel = () => { if (!state.isRemoteLogin) load().catch((error) => console.warn("The projects with AWS costs could not be read", error)); };

/** The page read what a project costs. The list is behind when that is the first time, or when somebody else set it up. */
export function checkRow(id, { accounts }) {
  const row = followed.find(({ projectId }) => projectId === id);
  if (!row || row.checkedAt === null && accounts.some(({ check }) => check)) loadControlPanel();
}

/** The link opens the project the page showed last, or else one that is followed, or the one in use. */
function openPage() {
  const wanted = [localStorage.getItem(LAST_KEY), followed[0]?.projectId, state.activeProjectId, state.projects[0]?.id].find((id) => state.projects.some((project) => project.id === id));
  if (wanted) void openProjectCosts(wanted);
  else toast("Add a project first. The Control panel shows what a project runs and costs on AWS.");
}
document.querySelector("#controlPanelButton").addEventListener("click", () => {
  // While the app starts, its projects are still being read.
  if (state.preferencesLoaded) openPage();
  else window.addEventListener("app-signed-in", openPage, { once: true });
});

function setFolded(folded) {
  section.classList.toggle("folded", folded);
  fold.setAttribute("aria-expanded", String(!folded));
}
setFolded(localStorage.getItem(FOLDED_KEY) === "1");
fold.addEventListener("click", () => {
  const folded = !section.classList.contains("folded");
  setFolded(folded);
  localStorage.setItem(FOLDED_KEY, folded ? "1" : "0");
});

/** Another person follows other projects. */
window.addEventListener("app-signed-in", () => {
  followed = [];
  draw();
  loadControlPanel();
});
window.addEventListener("aws-costs-changed", ({ detail }) => { if (!followed.some(({ projectId, checkedAt }) => projectId === detail && checkedAt !== null)) loadControlPanel(); });
/** The page opened on a project, or closed (`null`). */
window.addEventListener("aws-costs-page", ({ detail }) => {
  openProject = detail;
  draw();
  if (detail === null) loadControlPanel();
  else localStorage.setItem(LAST_KEY, detail);
});
