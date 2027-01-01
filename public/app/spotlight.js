// One bar over the whole workspace: type a few letters, reach any project or any
// conversation in any project. The node does the searching and the ranking; this file
// only draws the list and hands the chosen row back to the normal open path.

import { isMacPlatform } from "../keymap.js";
import { api } from "./api.js";
import { isBobFabHidden, restoreBobFab } from "./bob-float.js";
import { isNodeAdmin } from "./node-admin.js";
import { runChatShortcut, CHAT_SHORTCUT_CONTROLS } from "./chat-shortcuts.js";
import { navDestinations, teamDestinations } from "./nav-destinations.js";
import { elements } from "./elements.js";
import { markedText } from "./choice-popover.js";
import { openConversation } from "./control-center.js";
import { fuzzyHits, rankChoices } from "./fuzzy.js";
import { attachDigitShortcuts, isRowSelectorQuery, LIST_SHORTCUT_LIMIT, shortcutIndexBadge } from "./list-shortcuts.js";
import { setMobileView } from "./layout.js";
import { selectProject } from "./project-selection.js";
import { openSettings } from "./settings.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

/** Typing is faster than the node can answer, so only the newest answer is drawn. */
let generation = 0;
let results = [];
let highlighted = 0;

/** The desktop workspace's left column follows a destination that names it (app/workspace.js listens). */
const place = (name) => window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: name } }));

const press = (selector) => () => document.querySelector(selector).click();

const baseWindows = [
  { kind: "destination", title: "Projects window", subtitle: "Workspace window", action: () => { place("projects"); setMobileView("projects"); } },
  { kind: "destination", title: "Conversations window", subtitle: "Workspace window", action: () => { place("project"); setMobileView("sessions"); } },
  { kind: "destination", title: "Messages window", subtitle: "Current conversation", action: () => setMobileView("chat") },
  { kind: "destination", title: "Control center", subtitle: "Every running conversation", action: () => setMobileView("control") },
  { kind: "destination", title: "Recent conversations", subtitle: "Recently opened conversations", action: press("[data-recent-sessions-open]") },
];

function settingsWindowPlaces() {
  const admin = isNodeAdmin();
  return elements.settingsTabs
    .filter((tab) => !tab.hidden && (admin || !tab.hasAttribute("data-admin-only")))
    .map((tab) => ({
      kind: "settings",
      title: (tab.querySelector(".settings-tab-label") ?? tab).textContent.trim(),
      subtitle: "Settings tab",
      action: () => openSettings(tab.dataset.settingsTab),
    }));
}

const PLACE_DETAILS = {
  inbox: "Needs you, running and to review, in every project",
  automations: "Scheduled runs, webhooks and triggers",
  "control-panel": "What your projects run and cost",
  costs: "Costs and subscriptions",
};

/** The app's places by name: the left column's, read as the search opens, and the teams. */
function placeResults() {
  return [...navDestinations(), ...teamDestinations()].map((item) => ({
    kind: "destination", title: item.label, subtitle: item.picture === "team" ? "Team" : PLACE_DETAILS[item.id] ?? "Page", badge: item.badge,
    tile: item.picture === "team" ? `Team: ${item.label}` : item.label,
    // The phone's Projects and Inbox are its own tabs; the column's place event moves both interfaces.
    action: () => { if (item.id === "inbox") place("inbox"); else item.run(); },
  }));
}

/** Things to do rather than places to go, each pressing the control that does it. */
const APP_ACTIONS = [
  ["New conversation", "#workspaceNewConversation"],
  ["New quick note", "#workspaceNewNote"],
  ["New project", "#workspaceNewProject"],
  ["Pending reviews", "#pendingReviewsButton"],
  ["Running conversations", "[data-running-conversations-open]"],
  ["Project notes", "#projectNotesButton"],
  ["Issues across projects", "#workspaceIssuesButton"],
  ["Theme and text size", "#workspacePersonButton"],
];

/** What the open conversation can do, by its shortcut command; offered while the conversation is on screen. */
const CHAT_ACTIONS = {
  markDone: "Mark done", rename: "Rename conversation", terminal: "Open terminal", browser: "Open browser",
  git: "Git changes", chatFiles: "Conversation files", backgroundTasks: "Background tasks",
  scheduledTasks: "Conversation automations", activity: "Show or hide activity", selectModel: "Choose model",
  notify: "Toggle notifications", savedCommands: "Saved commands",
};

function actionResults() {
  const app = APP_ACTIONS.map(([title, selector]) => ({ kind: "action", title, subtitle: "Action", action: press(selector) }));
  app.push({
    kind: "action",
    title: "Setup guide / Onboarding",
    subtitle: "Open the first-time setup wizard",
    tile: "Setup guide",
    action: () => import("./onboarding.js").then(({ openOnboarding }) => openOnboarding({ force: true })),
  });
  const chatShown = Boolean(state.activeSessionId || state.activeSessionPath) && document.getElementById("chatPanel").checkVisibility();
  const chat = !chatShown ? [] : Object.entries(CHAT_ACTIONS)
    .filter(([command]) => !document.getElementById(CHAT_SHORTCUT_CONTROLS[command]).disabled)
    .map(([command, title]) => ({ kind: "action", title, subtitle: "This conversation", action: () => runChatShortcut(command) }));
  return [...chat, ...app];
}

function masterBobActions() {
  const hidden = isBobFabHidden();
  return [{
    kind: "bob",
    title: hidden ? "Master Bob: Bring back Bob button" : "Master Bob: Reset Bob button position",
    subtitle: hidden ? "Restore the floating Bob icon on screen" : "Move the floating Bob icon back to its default spot",
    tile: "Bring back Bob",
    action: () => restoreBobFab(),
  }];
}

/** Every page, settings section and command, by its title: what Bob can open when he is asked to (bob-hands.js). */
export const appPlaces = () => [...placeResults(), ...actionResults(), ...masterBobActions(), ...baseWindows, ...settingsWindowPlaces()];

const OPEN_WORDS = /^(?:(?:please|bob|hey|ok|okay|can you|could you)[\s,]+)*(?:open|show(?: me)?|go(?: back)? to|take me(?: back)? to)\s+(?:(?:the|my)\s+)?(.+?)[\s.!?]*$/i;
const placeName = (text) => text.toLowerCase().replace(/\b(?:page|screen|window|tab|section|settings)\b/g, "").replace(/\s+/g, " ").trim();

/** "Open the costs page", "show me voice settings": the one place it names, which needs no thinking. Null for anything else. */
export function placeNamed(text) {
  const asked = text.match(OPEN_WORDS)?.[1];
  if (!asked) return null;
  if (/^settings$/i.test(asked)) return appPlaces().find((place) => place.title === "Settings") ?? null;
  const settingsOnly = /\bsettings\b/i.test(asked);
  return appPlaces().find((place) => (!settingsOnly || place.kind === "settings") && placeName(place.title) === placeName(asked)) ?? null;
}

function matchingDestinations(query) {
  if (!query.trim()) return [];
  const all = appPlaces();
  return rankChoices(query, all.map((result) => ({ ...result, label: result.title, detail: result.subtitle })))
    .map(({ choice }) => choice);
}

/** Before anything is typed, the places and actions are tiles over the recent conversations and projects. */
function renderGoto(query) {
  elements.spotlightGoto.hidden = Boolean(query.trim());
  if (elements.spotlightGoto.hidden) return;
  const tiles = [...placeResults(), ...actionResults(), ...(isBobFabHidden() ? masterBobActions() : [])];
  elements.spotlightGoto.replaceChildren(...tiles.map((result) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `ghost spotlight-tile ${result.kind}`;
    button.dataset.testid = "spotlight-tile";
    const name = result.tile ?? result.title;
    button.textContent = result.badge ? `${name} · ${result.badge}` : name;
    button.addEventListener("click", () => { elements.spotlightDialog.close(); void run(result); });
    return button;
  }));
}

async function run(result) {
  try {
    await result.action();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not do that");
  }
}

/** Opens Bob's chat with these words in its box, ready to send. */
export function openBobChat(text) {
  // On a computer his window floats over the page; on a phone his chat is a page, which an open dialog would cover.
  if (!document.body.classList.contains("bob-desk")) {
    for (const dialog of document.querySelectorAll("dialog:modal")) dialog.close();
    setMobileView("control");
  }
  window.dispatchEvent(new CustomEvent("bob-chat-wanted"));
  const input = document.querySelector("#controlChatInput");
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

/** The last row hands what was typed to Bob. */
function askBob(query) {
  const text = query.trim();
  if (!text) return [];
  return [{
    kind: "bob", title: "Ask Bob", subtitle: "Opens Bob's chat with what you typed",
    action: () => openBobChat(text),
  }];
}

function renderResults() {
  elements.spotlightResults.replaceChildren();
  for (const [index, result] of results.entries()) {
    const option = document.createElement("button");
    option.type = "button";
    option.id = `spotlight-option-${index}`;
    option.className = `spotlight-option${index === highlighted ? " active" : ""}`;
    option.dataset.testid = "spotlight-option";
    option.dataset.kind = result.kind;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(index === highlighted));
    option.setAttribute("aria-label", `${result.kind === "action" ? "Do" : "Go to"} ${result.title}`);
    if (index < LIST_SHORTCUT_LIMIT) option.append(shortcutIndexBadge("spotlight-option-index", index + 1));
    const kind = document.createElement("span");
    kind.className = "spotlight-kind";
    kind.textContent = ({ project: "Project", conversation: "Chat", destination: "Go to", action: "Action", settings: "Settings", bob: "Bob" })[result.kind];
    const title = document.createElement("strong");
    title.append(markedText(result.title, fuzzyHits(elements.spotlightInput.value, result.title)?.hits ?? []));
    const subtitle = document.createElement("span");
    subtitle.className = "spotlight-subtitle";
    subtitle.textContent = result.subtitle;
    option.append(kind, title, subtitle);
    option.addEventListener("click", () => { void chooseResult(index); });
    elements.spotlightResults.append(option);
  }
  elements.spotlightInput.setAttribute("aria-expanded", String(results.length > 0));
  if (results.length) elements.spotlightInput.setAttribute("aria-activedescendant", `spotlight-option-${highlighted}`);
  else elements.spotlightInput.removeAttribute("aria-activedescendant");
  elements.spotlightStatus.textContent = results.length ? "" : "Nothing matches that yet.";
}

async function runSearch() {
  const mine = ++generation;
  const typed = elements.spotlightInput.value.trim();
  // A lone digit is naming one of the rows on screen, so the search does not move.
  if (isRowSelectorQuery(typed)) return;
  const query = typed;
  try {
    const body = await api(`/api/search?q=${encodeURIComponent(query)}`);
    if (mine !== generation) return;
    results = [...matchingDestinations(query), ...(body.results || []), ...askBob(query)];
    highlighted = 0;
    renderResults();
  } catch (error) {
    if (mine !== generation) return;
    elements.spotlightStatus.textContent = error instanceof Error ? error.message : "Could not search";
  }
}

/** A keystroke should not cost a round trip, and a burst should cost exactly one. */
let searchTimer = null;
function scheduleSearch() {
  clearTimeout(searchTimer);
  generation += 1;
  renderGoto(elements.spotlightInput.value);
  results = [...matchingDestinations(elements.spotlightInput.value.trim()), ...askBob(elements.spotlightInput.value)];
  highlighted = 0;
  renderResults();
  searchTimer = setTimeout(() => { void runSearch(); }, 120);
}

async function chooseResult(index) {
  const result = results[index];
  if (!result) return;
  elements.spotlightDialog.close();
  try {
    if (result.action) {
      await result.action();
      return;
    }
    if (result.kind === "project") {
      await selectProject(result.projectId);
      place("project");
      return;
    }
    await openConversation({ ...result, path: result.sessionPath }, { overBoard: false });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not open that");
  }
}

/** The shortcut toggles the search. The workspace's search box opens it with what was typed there (`initial`). */
export function openSpotlight(initial) {
  const typed = typeof initial === "string" ? initial : null;
  if (elements.spotlightDialog.open) {
    if (typed === null) { elements.spotlightDialog.close(); return; }
    elements.spotlightInput.value += typed;
    elements.spotlightInput.focus();
    scheduleSearch();
    return;
  }
  elements.spotlightInput.value = typed ?? "";
  results = [];
  highlighted = 0;
  renderResults();
  renderGoto(typed ?? "");
  elements.spotlightDialog.showModal();
  elements.spotlightInput.focus();
  if (!typed) { void runSearch(); return; }
  const end = elements.spotlightInput.value.length;
  elements.spotlightInput.setSelectionRange(end, end);
  scheduleSearch();
}

elements.spotlightInput.addEventListener("input", scheduleSearch);
elements.spotlightDialog.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    elements.spotlightDialog.close();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!results.length) return;
    highlighted = (highlighted + (event.key === "ArrowDown" ? 1 : results.length - 1)) % results.length;
    renderResults();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    void chooseResult(highlighted);
  }
});
for (const trigger of document.querySelectorAll("[data-spotlight-open]")) {
  trigger.addEventListener("click", openSpotlight);
}
// A digit opens that result. The input keeps focus while typing, so its digits
// stay typed; Tab or a click moves focus out and the digits become shortcuts.
attachDigitShortcuts(elements.spotlightDialog, () => results, (_, position) => chooseResult(position - 1));

// Command+K (Ctrl+K elsewhere) opens the search beside its keymap shortcut. A terminal and an editor keep the key.
document.addEventListener("keydown", (event) => {
  const modifier = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!modifier || event.altKey || event.shiftKey || event.code !== "KeyK" || event.defaultPrevented) return;
  if (event.target.closest?.(".xterm, .CodeMirror") || document.querySelector("dialog[open]:not(#spotlightDialog)")) return;
  event.preventDefault();
  openSpotlight();
});
