// The Control panel in the left bar: a link to the page with what the projects run and cost, and what every
// project whose costs are followed, on this machine or another one, spent this month (beside its name in the bar). The list is read when somebody signs in, when a project
// starts being followed, when it is read for the first time and when the page is closed.
import { api } from "./api.js";
import { dollars } from "./aws-cost-charts.js";
import { roughly } from "./aws-costs-format.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { onPageWake } from "./paced.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const LAST_KEY = "joint-bob-control-panel-project";
let followed = [], whole = true;

/** The projects whose costs are followed, as they were read last, each with its host: the machine that reads them. */
export const followedProjects = () => followed;
/** Whether every machine said then what it follows. */
export const isWhole = () => whole;

/** What a project spent this month, as a button that opens its page: it lies beside the project's name (recent-projects.js). */
export function amountOf({ projectId, name, error, spent, budget }) {
  const amount = document.createElement("button"), over = budget !== null && spent > budget;
  amount.type = "button";
  amount.className = "ghost bar-project-costs";
  amount.dataset.testid = "bar-project-costs";
  amount.classList.toggle("warn", Boolean(error) || over);
  amount.title = `Control panel: ${error ? `it could not be read: ${error}` : `${dollars(spent)} this month${over ? `, over the budget of ${roughly(budget)}` : ""}`}`;
  amount.setAttribute("aria-label", `${name}, ${amount.title}`);
  amount.textContent = roughly(spent);
  amount.addEventListener("click", () => void openProjectCosts(projectId));
  return amount;
}

const announce = () => window.dispatchEvent(new CustomEvent("control-panel-projects"));

export async function readFollowed() {
  const { projects, complete } = await api("/api/aws-costs/projects"), found = new Set(projects.map(({ projectId }) => projectId));
  // A machine that cannot say now has not stopped following its projects.
  followed = complete ? projects : [...projects, ...followed.filter(({ projectId }) => !found.has(projectId))];
  whole = complete;
  announce();
}
export const loadControlPanel = () => void readFollowed().catch((error) => console.warn("The projects whose costs are followed could not be read", error));

/** The page read what a project costs. The list is behind when that is the first time, or when somebody else set it up. */
export function checkRow(id, { accounts }) {
  const row = followed.find(({ projectId }) => projectId === id);
  if (!row || row.checkedAt === null && accounts.some(({ check }) => check)) loadControlPanel();
}

/** The link opens the project the page showed last, or else one that is followed, or the one in use. */
function openPage() {
  const wanted = [localStorage.getItem(LAST_KEY), followed[0]?.projectId, state.activeProjectId, state.projects[0]?.id].find((id) => state.projects.some((project) => project.id === id));
  if (wanted) void openProjectCosts(wanted);
  else toast("Add a project first. The Control panel shows what a project runs and costs.");
}
document.querySelector("#controlPanelButton").addEventListener("click", () => {
  // While the app starts, its projects are still being read.
  if (state.preferencesLoaded) openPage();
  else window.addEventListener("app-signed-in", openPage, { once: true });
});

/** Another person follows other projects. */
window.addEventListener("app-signed-in", () => {
  followed = [];
  announce();
  loadControlPanel();
});
/** Every check of an account says that something changed. The alerts beside the projects need no more than one reading a minute for it. */
const CHANGES_MS = 60_000;
let changes = 0;
window.addEventListener("aws-costs-changed", ({ detail }) => {
  if (!followed.some(({ projectId, checkedAt }) => projectId === detail && checkedAt !== null)) { loadControlPanel(); return; }
  changes ||= setTimeout(() => { changes = 0; loadControlPanel(); }, CHANGES_MS);
});
/** An alert was raised, on this machine or another one, or some may have been while the app was in the background. */
window.addEventListener("aws-cost-alert", loadControlPanel);
onPageWake(() => { if (state.authenticated && followed.length) loadControlPanel(); });
/** The page opened on a project, or closed (`null`). */
window.addEventListener("aws-costs-page", ({ detail }) => {
  if (detail === null) loadControlPanel();
  else localStorage.setItem(LAST_KEY, detail);
});
