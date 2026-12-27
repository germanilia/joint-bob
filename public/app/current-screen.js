// What the person has on screen, in words. Bob is told it with every message, so "this conversation" and "here" mean
// something to him wherever his window is open.
import { currentControlView } from "./control-views.js";
import { state } from "./state.js";

const body = document.body;
const VIEWS = { live: "Bob home", "my-dashboard": "Dashboards", dashboards: "Project dashboards", automations: "Automations", memory: "Bob's memory", assistants: "Assistants" };
const quoted = (text) => `"${text.replace(/\s+/g, " ").trim().slice(0, 120)}"`;

/** `label` is for the person; `text` is what Bob reads. */
export function currentScreen() {
  const settings = document.querySelector("#settingsDialog");
  if (settings.open) {
    const section = settings.querySelector('.settings-tab[aria-selected="true"]').textContent.trim();
    return { label: `Settings · ${section}`, text: `Settings, the ${section} section` };
  }
  const costs = document.querySelector("#awsCosts[open] #awsCostsTitle");
  if (costs) return { label: `Control panel · ${costs.textContent}`, text: `the Control panel page (costs and security of the accounts) of the project ${quoted(costs.textContent)}` };
  const place = (label) => ({ label, text: `the ${label} page` });
  if (body.classList.contains("costs-page")) return place("Costs");
  const overView = body.classList.contains("control-popup");
  if (body.classList.contains("view-control") && !overView) return place(VIEWS[currentControlView()] ?? "Control center");
  if (body.classList.contains("ws-home") && !overView) return place("Home");
  const project = state.projects.find((entry) => entry.id === state.activeProjectId);
  const title = document.querySelector("#sessionTitle").textContent.trim();
  if (state.activeSessionPath && title) {
    const label = project ? `${project.name} · ${title}` : `Chat: ${title}`;
    return { label, text: `the conversation ${quoted(title)}${project ? ` in the project ${quoted(project.name)}` : ""}` };
  }
  return project ? { label: `Project: ${project.name}`, text: `the project ${quoted(project.name)}` } : place("Inbox");
}
