import { chosenProjects } from "./project-filter.js";
import { passesMine } from "./mine-filter.js";
import { savePreferencesInBackground } from "./api.js";
import { elements } from "./elements.js";
import { projectMatchesClusters, sessionMatchesClusters } from "./cluster-filters.js";
import { activateControlCenter } from "./control-center.js";
import { formatDate, toast } from "./shell.js";
import { state } from "./state.js";

export function shortSessionTitle(session) {
  // Pi names a session it could not title "Untitled Pi session"; any harness's untitled session reads the same.
  const title = session?.title || "Conversation";
  if (!session?.path) return title;
  if (title && !title.endsWith(".jsonl") && title !== "Untitled Pi session") return title;
  return `Conversation • ${formatDate(session.updatedAt || session.createdAt)}`;
}

/** The title as the list and chat header show it. Moves, recents and references keep the stored title. */
export function sessionDisplayTitle(session) {
  return shortSessionTitle({ ...session, title: session.displayTitle ?? session.title });
}

/**
 * The chat header must agree with the conversations list. Status updates and
 * sessionInfoChanged carry the engine's own live session name (for example a
 * generated one), which must not clobber a Joint Bob rename the list still shows.
 */
export function syncChatTitleFromSessions(engineName) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId)
    || state.sessions.find((item) => item.path === state.activeSessionPath);
  elements.sessionTitle.textContent = session ? sessionDisplayTitle(session) : engineName;
}

/**
 * Desktop-only: the mobile layout already shows a single panel at a time, so the
 * body class simply narrows one grid column down to the rail width.
 */
export function setPanelCollapsed(panel, collapsed) {
  const panelElement = panel === "projects" ? elements.projectsPanel : elements.chatsPanel;
  document.body.classList.toggle(`${panel}-collapsed`, collapsed);
  panelElement.classList.toggle("collapsed", collapsed && !document.body.classList.contains("focus-ui"));
  if (!state.preferencesLoaded) return;
  if (panel === "projects") savePreferencesInBackground({ projectsPanelCollapsed: collapsed });
  else savePreferencesInBackground({ chatsPanelCollapsed: collapsed });
}

export function togglePanel(panel) {
  // Above the phone width the workspace's left column folds to a rail of icons (workspace.css).
  if (matchMedia("(max-width: 700px)").matches) return;
  setPanelCollapsed(panel, !document.body.classList.contains(`${panel}-collapsed`));
}

const MOBILE_VIEWS = ["projects", "sessions", "chat", "control"];

export function currentMobileView() {
  return MOBILE_VIEWS.find((name) => document.body.classList.contains(`view-${name}`)) ?? "projects";
}

/**
 * The app-wide control center key. It opens the control center from anywhere and puts the user
 * back in the view they left, so one key moves in both directions.
 */
export function toggleControlView() {
  if (currentMobileView() === "control") {
    setMobileView(state.viewBeforeControl || (state.activeProjectId ? "sessions" : "projects"));
    return;
  }
  setMobileView("control");
}

const phoneWidth = matchMedia("(max-width: 700px)");

/** Moves to `parent` from the conversation; the phone's way home is the Inbox, not whichever list was last shown. */
function leaveChatTo(parent) {
  setMobileView(parent);
  if (parent === "projects" && phoneWidth.matches) window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: "inbox" } }));
}

/**
 * The view that lists conversations. On the phone with Inbox open it is Home: a project's own list is a screen the person
 * did not ask for there, and it showed for a moment whenever a conversation opened, closed or loaded.
 */
export function conversationListView() {
  return phoneWidth.matches && document.body.classList.contains("ws-column-inbox") ? "projects" : "sessions";
}

/** The view one level up: a conversation returns to its project's list, and the list and the control center to the projects. */
export function parentView(view) {
  // On the phone the Inbox is home: a conversation closes back to it, unless it was opened from a project's own list.
  if (view === "chat" && phoneWidth.matches && !state.chatFromProject) return "projects";
  if (view === "chat") return state.activeProjectId ? "sessions" : "projects";
  if (view === "sessions" || view === "control") return "projects";
  return null;
}
function controlExitView() {
  return state.viewBeforeControl || (state.activeProjectId ? conversationListView() : "projects");
}

// Back climbs one level and never leaves the app; it does not replay the places visited. History holds a stack of
// placeholder steps for Back to use up, and each tap or key press tops it up. Chrome's Back skips steps a page added
// without a tap or key press, so steps are added only during one. A phone keeps 20 steps, wider screens one.
const BACK_STEPS = matchMedia("(max-width: 700px)").matches ? 20 : 1;
let currentStep = history.state?.backStep ?? 0;

function refillBackSteps() {
  if (!navigator.userActivation.isActive) return;
  while (currentStep < BACK_STEPS) {
    currentStep += 1;
    history.pushState({ backStep: currentStep }, "");
  }
}
for (const type of ["pointerup", "keydown"]) document.addEventListener(type, refillBackSteps, true);

/**
 * What lies over the views takes Back before the views do, newest first: a list sheet, a menu sheet, a dialog (inside
 * Settings on a phone, a section first returns to the Settings list), then the phone's ⋯ sheet. Where the browser has
 * CloseWatcher (Android Chrome), Back goes to a dialog's or a sheet's own watcher and never reaches history, so
 * nothing here runs twice; this is what Back does in the others (iOS Safari), where it used to close all of Settings,
 * or leave the conversation under an open sheet. True when something closed.
 */
function closeTopLayer() {
  const sheet = [...document.querySelectorAll(".choice-scrim")].find((scrim) => !scrim.hidden);
  if (sheet) {
    // The scrim's own press handler closes the list and returns focus to its field.
    sheet.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    return true;
  }
  const menu = [...document.querySelectorAll("[popover]")].filter((popover) => popover.matches(":popover-open")).at(-1);
  if (menu) { menu.hidePopover(); return true; }
  const dialog = [...document.querySelectorAll("dialog[open]")].filter((open) => open.matches(":modal")).at(-1);
  // Signing in cannot be backed out of.
  if (dialog && dialog !== elements.loginDialog) {
    const form = dialog.querySelector("#settingsForm");
    if (form?.dataset.mobileView === "panel" && matchMedia("(max-width: 700px)").matches) { form.dataset.mobileView = "menu"; return true; }
    // As the browser's own close request: the dialog may refuse (an editor with unsaved text asks first).
    if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    return true;
  }
  if (dialog) return true;
  const focusSheet = document.getElementById("focusControls");
  if (focusSheet && !focusSheet.hidden && document.body.classList.contains("focus-ui")) { document.getElementById("focusScrim")?.click(); return true; }
  // On the Teams page a phone shows one team over the team list: Back first returns to the team's chat (control-team.js
  // takes "team-phone-back" for that), and from the chat to the list.
  if (document.body.classList.contains("teams-view") && document.body.classList.contains("team-context-active") && matchMedia("(max-width: 700px)").matches) {
    if (window.dispatchEvent(new CustomEvent("team-phone-back", { cancelable: true }))) window.dispatchEvent(new CustomEvent("exit-team-context"));
    return true;
  }
  return false;
}

function climbOneLevel() {
  if (closeTopLayer()) return;
  const view = currentMobileView();
  const parent = parentView(view);
  if (!parent) return;
  if (view === "chat") leaveChatTo(parent);
  else setMobileView(parent);
}

/** The few frames above setMobileView, so a log line names the code that changed the view. */
function viewChangeCaller() {
  return new Error().stack.split("\n").slice(2, 7).map((line) => line.trim().replace(/https?:\/\/[^/]+/, "")).join(" < ");
}

export function setMobileView(view) {
  const from = currentMobileView();
  // `person` is true within a few seconds of a tap or key press. Leaving the control center with it false was
  // automatic code (see .agents/knowledge/control-center-ui.md), and the caller names which.
  const change = { person: navigator.userActivation.isActive, keepControlView: state.keepControlView, caller: viewChangeCaller() };
  if (state.keepControlView && view !== "control") {
    console.info(`View ${from} → ${view} refused: a conversation is opening over the control center`, change);
    return;
  }
  if (from !== view) console.info(`View ${from} → ${view}`, change);
  if (view === "control" && currentMobileView() !== "control") state.viewBeforeControl = currentMobileView();
  if (state.preferencesLoaded) savePreferencesInBackground({ mobileView: view });

  // Which side the page comes in from on a phone (native.css, "pages arrive").
  const depth = ["control", "projects", "sessions", "chat"];
  document.documentElement.dataset.going = depth.indexOf(view) < depth.indexOf(from) ? "back" : "forward";
  document.body.classList.remove("view-projects", "view-sessions", "view-chat", "view-control");
  document.body.classList.add(`view-${view}`);
  for (const [name, navButton] of [
    ["projects", elements.navProjectsButton],
    ["sessions", elements.navSessionsButton],
    ["chat", elements.navChatButton],
  ]) {
    navButton.classList.toggle("active", name === view);
  }
  if (view === "control") activateControlCenter().catch((error) => toast.error(error.message));
  window.dispatchEvent(new CustomEvent("app-view-changed"));
}

window.addEventListener("popstate", () => {
  const wentBack = (history.state?.backStep ?? 0) < currentStep;
  currentStep = history.state?.backStep ?? 0;
  if (wentBack) climbOneLevel();
});

// Before the first tap there are no steps, so the first Back after opening the app would close it. Chrome lets a page
// hold one close watcher without a tap, and Back reaches it before history.
if (BACK_STEPS > 1 && "CloseWatcher" in window) new CloseWatcher().addEventListener("close", climbOneLevel);

export function selectedProject() {
  return state.projects.find((project) => project.id === state.activeProjectId) || null;
}

export function normalizedQuery(value) {
  return value.trim().toLowerCase();
}

export function sessionDisplayState(session) {
  if (session.guardianPending) return "attention";
  if (session.waitActive || session.turnRunning || (!session.backgroundRunning && (session.running || session.reviewState === "running"))) return "active";
  // Bob checked the finished turn and found it needs the person to act (an answer, access, a decision), not only to read it.
  if (session.waitsForYou) return "attention";
  // A finished turn waits for the person even while its background tasks run on.
  if (session.reviewState === "needs_review") return "review";
  if (session.backgroundRunning) return "background";
  return "done";
}

export function sessionChatState(session) {
  const display = sessionDisplayState(session);
  return display === "background" ? "active" : display === "attention" ? "review" : display;
}

/** A conversation the user closed out. Unrelated to the "done" status chip, which means reviewed. */
function isDoneConversation(session) {
  return Boolean(session.doneAt);
}

/**
 * Project lists and badges share visibility, including saved settings for unopened projects. Automation runs are only in the
 * list's own Automations group (`automations`): they never count in a project's badges.
 */
const teamConversationKeys = new Set();
window.addEventListener("team-conversation-cards", (event) => {
  const next = new Set(event.detail.cards.map((card) => `${card.projectId}:${card.conversationId}`));
  if (next.size === teamConversationKeys.size && [...next].every((key) => teamConversationKeys.has(key))) return;
  teamConversationKeys.clear();
  for (const key of next) teamConversationKeys.add(key);
  window.dispatchEvent(new Event("team-conversations-changed"));
});

export function sessionIsVisible(session, projectId = state.activeProjectId, automations = false) {
  if (teamConversationKeys.has(`${projectId}:${session.conversationId || session.id}`)) return false;
  const active = projectId === state.activeProjectId;
  const visibility = active ? { done: state.showDoneConversations } : state.projectConversationVisibility[projectId] || {};
  // Other projects' snapshots already exclude schedules hidden from history on the server.
  return (session.guardianPending || visibility.done === true || !isDoneConversation(session))
    && (!session.cronTaskId || (automations
      && (!active || (state.knownCronTaskIds.has(session.cronTaskId) && !state.hiddenCronTaskIds.has(session.cronTaskId)))))
    // A conversation a webhook started is an automation run like a scheduled one. An assistant
    // chat is a conversation with a person, so it stays. Hidden webhooks never reach the page.
    && (!isWebhookRun(session) || automations);
}

/** Started by a schedule or a webhook, not by a person: the project list keeps it in its Automations group. */
export function isAutomationRun(session) {
  return Boolean(session.cronTaskId) || isWebhookRun(session);
}

/** Started by a webhook delivery, not by a person. */
export function isWebhookRun(session) {
  return Boolean(session.webhookHistory && !session.webhookHistory.assistant);
}

function transcriptName(sessionPath) {
  return sessionPath.replace(/\\/g, "/").split("/").at(-1);
}

/**
 * Tells whether a row belongs in the active project's list. A sub-agent run follows the
 * conversation that started it: with that one hidden (done, or an automation run), the
 * sub-agent rows would otherwise be drawn as conversations of their own.
 */
function listVisibility() {
  const byPath = new Map(state.sessions.map((session) => [session.path, session]));
  const byName = new Map(state.sessions.map((session) => [transcriptName(session.path), session]));
  const shown = (session, seen) => {
    if (!sessionIsVisible(session, state.activeProjectId, true)) return false;
    if (!session.parentSessionPath || session.guardianPending || seen.has(session.path)) return true;
    const parent = byPath.get(session.parentSessionPath) || byName.get(transcriptName(session.parentSessionPath));
    return !parent || parent === session || shown(parent, new Set([...seen, session.path]));
  };
  return (session) => shown(session, new Set());
}

function matchesWorktree(session) {
  return !state.worktreeFilters.size || state.worktreeFilters.has(session.worktree?.id || "project");
}

function matchesClassification(session) {
  const value = session.classification ? `label:${session.classification}` : "unclassified";
  return !state.classificationFilters.size || state.classificationFilters.has(value);
}

/** Status chips combine: choosing Running and Needs review shows both. None chosen is All. */
function matchesChatFilters(session) {
  if (!state.chatFilters.size) return true;
  return [...state.chatFilters].some((filter) => filter === "cron" ? Boolean(session.cronTaskId) || isWebhookRun(session) : sessionChatState(session) === filter);
}

export function updateChatFilterCounts() {
  const visible = listVisibility();
  const sessions = state.sessions.filter((session) => passesMine(session) && matchesClassification(session) && matchesWorktree(session) && sessionMatchesClusters(session) && visible(session));
  const counts = { all: sessions.length, active: 0, review: 0, done: 0, cron: sessions.filter(session => session.cronTaskId || isWebhookRun(session)).length };
  for (const session of sessions) counts[sessionChatState(session)] += 1;
  for (const count of elements.chatFilters.querySelectorAll("[data-filter-count]")) {
    count.textContent = counts[count.dataset.filterCount];
  }
}

export function filteredSessions() {
  const query = normalizedQuery(elements.sessionSearchInput.value || "");
  const visible = listVisibility();
  return state.sessions.filter((session) => {
    if (!passesMine(session) || !matchesClassification(session) || !matchesWorktree(session) || !sessionMatchesClusters(session) || !visible(session)) return false;
    const searchableText = `${shortSessionTitle(session)}\n${session.firstMessage || ""}\n${session.path || ""}`.toLowerCase();
    if (query && !searchableText.includes(query)) return false;
    return matchesChatFilters(session);
  });
}

export function filteredProjects() {
  const query = normalizedQuery(elements.projectSearchInput.value || "");
  return state.projects.filter((project) => (!chosenProjects.size || chosenProjects.has(project.id)) && projectMatchesClusters(project)
    && (!query || `${project.name}\n${project.path}`.toLowerCase().includes(query)));
}

elements.navProjectsButton.addEventListener("click", () => setMobileView("projects"));
elements.navSessionsButton.addEventListener("click", () => setMobileView("sessions"));
elements.navChatButton.addEventListener("click", () => setMobileView("chat"));
elements.backToProjectsButton.addEventListener("click", () => setMobileView("projects"));
elements.backToSessionsButton.addEventListener("click", () => leaveChatTo(parentView("chat")));
elements.openControlCenterButton.addEventListener("click", () => setMobileView("control"));
const EXIT_PROMPT_MS = 3000;
let exitPromptTimer = null;

function hideExitPrompt() {
  clearTimeout(exitPromptTimer);
  elements.controlExitPrompt.hidden = true;
}

function leaveControlCenter() {
  hideExitPrompt();
  setMobileView(controlExitView());
}
elements.controlCenterCloseButton.addEventListener("click", leaveControlCenter);
elements.controlExitConfirm.addEventListener("click", leaveControlCenter);
// Esc twice is the quick way out, so one stray press does not leave: the first asks, the second leaves. It leaves typing in a
// field and open dialogs alone.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || currentMobileView() !== "control" || event.defaultPrevented) return;
  if (document.querySelector("dialog[open]") || event.target.closest?.("input, textarea, select")) return;
  if (!elements.controlExitPrompt.hidden) { leaveControlCenter(); return; }
  elements.controlExitPrompt.hidden = false;
  clearTimeout(exitPromptTimer);
  exitPromptTimer = setTimeout(hideExitPrompt, EXIT_PROMPT_MS);
});
elements.collapseProjectsButton.addEventListener("click", () => setPanelCollapsed("projects", true));

elements.expandProjectsButton.addEventListener("click", () => setPanelCollapsed("projects", false));
elements.collapseChatsButton.addEventListener("click", () => setPanelCollapsed("chats", true));
elements.expandChatsButton.addEventListener("click", () => setPanelCollapsed("chats", false));
