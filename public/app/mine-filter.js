// "Mine": only the conversations the person has written in (their account id or email is among its `authorIds`). One choice, kept in
// this browser, shared by the Inbox's filters (inbox-filters.js) and a project's "Only mine" checkbox (session-list.js).
// A conversation nobody's messages were recorded for (one started before authors were kept, or outside Joint Bob) is not mine.

import { state } from "./state.js";

const MINE_KEY = "joint-bob-only-mine";
let onlyMine = (() => { try { return localStorage.getItem(MINE_KEY) === "1"; } catch { return false; } })();
const listeners = new Set();

export const mineOnly = () => onlyMine;
// The same email on another node is the same person, though that node gives them another account id.
export const isMine = (entry) => Boolean((state.accountId && entry.authorIds?.includes(state.accountId)) || (state.email && entry.authorIds?.includes(state.email.toLowerCase())));
/** Other people wrote in it and the person did not: what "Only conversations I'm in" keeps quiet. A conversation with no
    recorded author is nobody else's, so a notification the person turned on for it still comes. */
export const isOthers = (entry) => Boolean(entry.authorIds?.length && !isMine(entry));
/** What a list keeps: everything, or only mine. */
export const passesMine = (entry) => !onlyMine || isMine(entry);
export function onMineChange(listener) { listeners.add(listener); }

export function setMineOnly(next) {
  if (next === onlyMine) return;
  onlyMine = next;
  try { localStorage.setItem(MINE_KEY, next ? "1" : "0"); } catch { /* private mode: the choice lasts the page */ }
  for (const listener of listeners) listener();
}

/** The choice as a button; every list's button shows the same state. */
export function createMineToggle(testid) {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "mine-toggle";
  toggle.dataset.testid = testid;
  const sync = () => {
    toggle.setAttribute("aria-pressed", String(onlyMine));
    toggle.textContent = onlyMine ? "Showing only mine" : "Only mine";
    toggle.title = onlyMine ? "Showing only conversations you wrote in; show everyone's" : "Show only conversations you wrote in";
  };
  toggle.addEventListener("click", () => setMineOnly(!onlyMine));
  listeners.add(sync);
  sync();
  return toggle;
}
