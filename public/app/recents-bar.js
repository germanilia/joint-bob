// Recents in the left bar: the conversations opened last, in every project, one click away. "All" opens the full list
// (recents.js), which also has the search and the pins. A project's own conversations are under it (recent-projects.js).
import { lastOpenedConversations, openRecentSession, openRecentSessions, recentSessionKey } from "./recents.js";
import { sessionDisplayTitle } from "./layout.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const SHOWN = 5, FOLDED_KEY = "joint-bob-recents-folded";
const section = document.querySelector("#sidebarRecents"), toggle = document.querySelector("#sidebarRecentsToggle"), list = document.querySelector("#sidebarRecentsList");
const DOTS = { "needs-you": ["need", "Needs you"], running: ["run", "Running"], review: ["rev", "To review"] };
let order = [], cards = [];

/** Opening a conversation that is in view leaves every row where it is; another one comes on top. */
function listed() {
  const opened = lastOpenedConversations(SHOWN), keys = opened.map(recentSessionKey);
  order = order.length === keys.length && keys.every((key) => order.includes(key)) ? order : keys;
  return order.map((key) => opened[keys.indexOf(key)]);
}

const cardOf = (entry) => cards.find((card) => card.projectId === entry.projectId && (entry.sessionId ? card.conversationId === entry.sessionId : card.path === entry.sessionPath));

function isOpen({ projectId, conversationId, path }) {
  if (projectId !== state.activeProjectId) return false;
  const session = state.sessions.find(({ id }) => id === state.activeSessionId);
  return conversationId === (session?.conversationId ?? state.activeSessionId) || Boolean(path) && path === state.activeSessionPath;
}

/** One conversation as a line of the bar: its title, what it waits for, and a quiet note. */
export function conversationRow(card, { note = "", testid, onOpen }) {
  const row = document.createElement("button"), title = document.createElement("span"), [dot, meaning] = DOTS[card.column] ?? [];
  row.type = "button";
  row.className = "ghost cp-project sidebar-recent";
  row.dataset.testid = testid;
  row.classList.toggle("on", isOpen(card));
  title.textContent = card.title;
  row.title = [card.title, note, meaning].filter(Boolean).join(" · ");
  row.append(title);
  if (dot) {
    const mark = document.createElement("i");
    mark.className = `ws-dot ${dot}`;
    mark.setAttribute("aria-label", meaning);
    row.append(mark);
  }
  if (note) {
    const words = document.createElement("small");
    words.textContent = note;
    row.append(words);
  }
  row.addEventListener("click", onOpen);
  return row;
}

let drawn = "";
function draw({ open, leavePage }) {
  const rows = listed().map((entry) => {
    const card = cardOf(entry), session = entry.projectId === state.activeProjectId ? state.sessions.find(({ id }) => id === entry.sessionId) : undefined;
    return {
      entry, card, note: state.projects.find(({ id }) => id === entry.projectId)?.name ?? "",
      shown: { projectId: entry.projectId, conversationId: entry.sessionId, path: entry.sessionPath, column: card?.column, title: card?.title ?? (session ? sessionDisplayTitle(session) : entry.title) },
    };
  });
  const signature = JSON.stringify(rows.map(({ shown, note }) => [shown, note, isOpen(shown)]));
  if (signature === drawn) return;
  drawn = signature;
  section.hidden = !rows.length;
  list.replaceChildren(...rows.map(({ entry, card, note, shown }) => conversationRow(shown, { note, testid: "sidebar-recent", onOpen: () => {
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
  window.addEventListener("workspace-conversations", (event) => { cards = event.detail.cards; redraw(); });
  for (const name of ["recents-updated", "app-preferences-applied", "project-selected", "app-view-changed", "running-refreshed"]) window.addEventListener(name, redraw);
}
