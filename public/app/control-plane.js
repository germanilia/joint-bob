// The Control plane in the left bar: every project whose AWS costs are followed, on this machine or another one, one click
// from its page. The list is read when the app opens, when a project starts being followed and when a page is closed.
import { api } from "./api.js";
import { dollars } from "./aws-cost-charts.js";
import { roughly } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { state } from "./state.js";

const FOLDED_KEY = "joint-bob-control-plane-folded";
const section = document.querySelector("#controlPlane"), toggle = document.querySelector("#controlPlaneButton"), list = document.querySelector("#controlPlaneProjects");
let followed = [], openProject = null;

function rowOf({ projectId, name, error, spent, budget, checkedAt }) {
  const row = document.createElement("button"), label = document.createElement("span");
  const over = budget !== null && spent > budget;
  row.type = "button";
  row.className = "ghost cp-project";
  row.dataset.testid = "control-plane-project";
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
  const shown = state.isRemoteLogin ? [] : followed;
  section.hidden = !shown.length;
  list.replaceChildren(...shown.map(rowOf));
}

async function load() {
  if (state.isRemoteLogin) { draw(); return; }
  const { projects, complete } = await api("/api/aws-costs/projects?everywhere=1"), found = new Set(projects.map(({ projectId }) => projectId));
  // A machine that cannot say now has not stopped following its projects.
  followed = complete ? projects : [...projects, ...followed.filter(({ projectId }) => !found.has(projectId))];
  draw();
}
export const loadControlPlane = () => load().catch((error) => console.warn("The projects with AWS costs could not be read", error));

function setFolded(folded) {
  section.classList.toggle("folded", folded);
  toggle.setAttribute("aria-expanded", String(!folded));
}
setFolded(localStorage.getItem(FOLDED_KEY) === "1");

/** `openBar` opens the bar where it is folded to icons, and says whether it was. */
export function initControlPlane(openBar) {
  toggle.addEventListener("click", () => {
    const folded = !openBar() && !section.classList.contains("folded");
    setFolded(folded);
    localStorage.setItem(FOLDED_KEY, folded ? "1" : "0");
  });
}

window.addEventListener("aws-costs-changed", ({ detail }) => { if (!followed.some(({ projectId }) => projectId === detail)) void loadControlPlane(); });
/** The page opened on a project, or closed (`null`). */
window.addEventListener("aws-costs-page", ({ detail }) => {
  openProject = detail;
  draw();
  if (detail === null) void loadControlPlane();
});
