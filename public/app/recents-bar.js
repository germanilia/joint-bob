// Recents in the left bar: the conversations opened last, in every project, one click away. "All" opens the full list
// (recents.js), which also has the search and the pins. A project's own conversations are under it (recent-projects.js).
import { lastOpenedConversations, openRecentSession, openRecentSessions, recentSessionKey } from "./recents.js";
import { menuIcon } from "./icons.js";
import { sessionDisplayTitle } from "./layout.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

/** How many show at first, with "Show more" pressed (all that are kept), and above the list of an open project. */
const SHOWN = 8, ALL = 20, IN_PROJECT = 5, FOLDED_KEY = "joint-bob-recents-folded";
const section = document.querySelector("#sidebarRecents"), toggle = document.querySelector("#sidebarRecentsToggle"), list = document.querySelector("#sidebarRecentsList");
const DOTS = { "needs-you": ["need", "Needs you"], running: ["run", "Running"], review: ["rev", "To review"], done: ["done", "Done"] };
const more = document.querySelector("#sidebarRecentsMore"), find = document.querySelector("#barFind"), projectPanel = document.querySelector("#chatsPanel");
let order = [], cards = [], expanded = false;

const HIDE_DONE_KEY = "joint-bob-sidebar-hide-done";
export let hideDoneConversations = localStorage.getItem(HIDE_DONE_KEY) === "true";

export function setHideDoneConversations(hide) {
  hideDoneConversations = hide;
  localStorage.setItem(HIDE_DONE_KEY, String(hide));
  window.dispatchEvent(new Event("sidebar-hide-done-changed"));
}

export function sidebarConversationVisible(column) {
  return !hideDoneConversations || column !== "done";
}

/** Opening a conversation that is in view leaves every row where it is; another one comes on top. */
function listed(visible) {
  const room = expanded ? ALL : section.parentElement === projectPanel ? IN_PROJECT : SHOWN;
  const opened = visible.slice(0, room), keys = opened.map(({ entry }) => recentSessionKey(entry));
  order = order.length === keys.length && keys.every((key) => order.includes(key)) ? order : keys;
  return order.map((key) => opened[keys.indexOf(key)]);
}

const cardOf = (entry) => cards.find((card) => card.projectId === entry.projectId && (entry.sessionId
  ? card.conversationId === entry.sessionId || (card.sessionId === entry.sessionId && card.harnessId === entry.engine)
  : card.path === entry.sessionPath));

function isOpen({ projectId, conversationId, path }) {
  if (projectId !== state.activeProjectId) return false;
  const session = state.sessions.find(({ id }) => id === state.activeSessionId);
  return conversationId === (session?.conversationId ?? state.activeSessionId) || Boolean(path) && path === state.activeSessionPath;
}

/** The quiet ⋮ at the end of a line of the bar; the right button opens the same menu. */
export function lineMenu(line, name, open) {
  const more = document.createElement("button");
  more.type = "button";
  more.className = "ghost bar-more";
  more.dataset.testid = "bar-row-menu";
  more.textContent = "⋮";
  more.title = "Actions";
  more.setAttribute("aria-label", `Actions for ${name}`);
  more.setAttribute("aria-haspopup", "true");
  more.addEventListener("click", () => open(more));
  line.append(more);
  line.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    // Linux and macOS send this on the press: opened before the button is let go, the menu would close at once.
    if (event.buttons) line.addEventListener("pointerup", () => open(more), { once: true });
    else open(more);
  });
}

/** One conversation as a line of the bar: its title, what it waits for, a quiet note, and its menu when it has one. */
export function conversationRow(card, { note = "", testid, onOpen, onMenu }) {
  const line = document.createElement("div"), row = document.createElement("button"), title = document.createElement("span"), [dot, meaning] = DOTS[card.column] ?? [];
  row.type = "button";
  row.className = "ghost cp-project sidebar-recent";
  row.dataset.testid = testid;
  row.classList.toggle("on", isOpen(card));
  title.textContent = card.title;
  row.title = [card.title, note, meaning].filter(Boolean).join(" · ");
  row.append(title);
  if (note) {
    const words = document.createElement("small");
    words.textContent = note;
    row.append(words);
  }
  if (dot) {
    const mark = document.createElement("i");
    mark.className = `ws-dot ${dot}`;
    mark.setAttribute("aria-label", meaning);
    if (dot === "done") {
      mark.setAttribute("role", "img");
      mark.append(menuIcon("check"));
    }
    row.append(mark);
  }
  row.addEventListener("click", onOpen);
  line.className = "bar-line";
  line.append(row);
  if (onMenu) lineMenu(line, card.title, onMenu);
  return line;
}

let drawn = "";
function draw({ open, leavePage, menu }) {
  // In a project's own list the recent conversations stay above it.
  const inProject = document.body.classList.contains("ws-desktop") && document.body.classList.contains("ws-column-projects") && !document.body.classList.contains("ws-picker");
  if (inProject && section.parentElement !== projectPanel) projectPanel.prepend(section);
  if (!inProject && section.parentElement === projectPanel) find.after(section);
  const visible = lastOpenedConversations(ALL).map((entry) => ({ entry, card: cardOf(entry) }))
    .filter(({ card }) => sidebarConversationVisible(card?.column));
  const rows = listed(visible).map(({ entry, card }) => {
    const session = entry.projectId === state.activeProjectId ? state.sessions.find(({ id }) => id === entry.sessionId) : undefined;
    return {
      entry, card, note: state.projects.find(({ id }) => id === entry.projectId)?.name ?? "",
      shown: { projectId: entry.projectId, conversationId: entry.sessionId, path: entry.sessionPath, column: card?.column, title: card?.title ?? (session ? sessionDisplayTitle(session) : entry.title) },
    };
  });
  const kept = visible.length;
  more.hidden = !expanded && kept <= rows.length;
  more.textContent = expanded ? "Show fewer" : `Show ${kept - rows.length} more`;
  const signature = JSON.stringify(rows.map(({ shown, note, card }) => [shown, note, isOpen(shown), Boolean(card)]));
  if (signature === drawn) return;
  drawn = signature;
  section.hidden = !rows.length;
  list.replaceChildren(...rows.map(({ entry, card, note, shown }) => conversationRow(shown, { note, testid: "sidebar-recent", onMenu: card && ((anchor) => menu(card, anchor)), onOpen: () => {
    if (card) { open(card); return; }
    leavePage();
    openRecentSession(entry).catch((error) => toast.error(error.message));
  } })));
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

/** `open` opens a conversation of the board; `leavePage` gives the middle back to the conversation. */
export function initRecents(actions) {
  const redraw = () => draw(actions);
  more.addEventListener("click", () => { expanded = !expanded; redraw(); });
  window.addEventListener("workspace-conversations", (event) => { cards = event.detail.cards; redraw(); });
  for (const name of ["recents-updated", "sidebar-hide-done-changed", "app-preferences-applied", "project-selected", "app-view-changed", "running-refreshed"]) window.addEventListener(name, redraw);
  // Which list the bar shows is a class of the page (workspace.js).
  new MutationObserver(redraw).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}
