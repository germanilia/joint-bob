// Recents in the left bar: the conversations opened last, in every project, one click away. "All" opens the full list
// (recents.js), which also has the search and the pins.
import { lastOpenedConversations, openRecentSession, openRecentSessions, recentSessionKey, sessionMatchesRecent } from "./recents.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const FOLDED_KEY = "joint-bob-recents-folded";
/** The list below keeps most of the bar; a tall window has room for more. */
const tall = matchMedia("(min-height: 1051px)");
const section = document.querySelector("#sidebarRecents"), toggle = document.querySelector("#sidebarRecentsToggle"), list = document.querySelector("#sidebarRecentsList");
let order = [];

/** Opening a conversation that is in view leaves every row where it is; another one comes on top. */
function listed() {
  const opened = lastOpenedConversations(tall.matches ? 5 : 3), keys = opened.map(recentSessionKey);
  order = order.length === keys.length && keys.every((key) => order.includes(key)) ? order : keys;
  return order.map((key) => opened[keys.indexOf(key)]);
}

function rowOf(entry) {
  const row = document.createElement("button"), title = document.createElement("span"), project = document.createElement("small");
  const open = state.sessions.find((session) => session.id === state.activeSessionId);
  row.type = "button";
  row.className = "ghost cp-project sidebar-recent";
  row.dataset.testid = "sidebar-recent";
  row.classList.toggle("on", Boolean(open) && sessionMatchesRecent(open, entry));
  title.textContent = entry.title;
  project.textContent = state.projects.find(({ id }) => id === entry.projectId)?.name ?? "";
  row.title = [entry.title, project.textContent].filter(Boolean).join(" · ");
  row.append(title, project);
  row.addEventListener("click", () => openRecentSession(entry).catch((error) => toast.error(error.message)));
  return row;
}

let drawn = "";
function draw() {
  const entries = listed(), signature = JSON.stringify([state.activeSessionId, entries.map((entry) => [recentSessionKey(entry), entry.title]), state.projects.map(({ name }) => name)]);
  if (signature === drawn) return;
  drawn = signature;
  section.hidden = !entries.length;
  list.replaceChildren(...entries.map(rowOf));
}

function setFolded(folded) {
  section.classList.toggle("folded", folded);
  toggle.setAttribute("aria-expanded", String(!folded));
}
setFolded(localStorage.getItem(FOLDED_KEY) === "1");
toggle.addEventListener("click", () => {
  const folded = !section.classList.contains("folded");
  setFolded(folded);
  localStorage.setItem(FOLDED_KEY, folded ? "1" : "0");
});
document.querySelector("#sidebarRecentsAll").addEventListener("click", openRecentSessions);
for (const name of ["recents-updated", "app-preferences-applied", "project-selected", "app-view-changed", "running-refreshed"]) window.addEventListener(name, draw);
tall.addEventListener("change", draw);
