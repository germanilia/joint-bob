import { loadWorktrees } from "./worktrees.js";
import { api, savePreferencesInBackground } from "./api.js";
import { clearAttachments } from "./attachments.js";
import { loadHarnesses, loadSessionNodes, setComposerEnabled } from "./chat-controls.js";
import { clearChat, showChatEmptyState } from "./chat-transcript.js";
import { loadClusterDirectory } from "./cluster-filters.js";
import { hideCommandAutocomplete } from "./composer-dialogs.js";
import { elements } from "./elements.js";
import { conversationListView, setMobileView } from "./layout.js";
import { addOptimisticSession } from "./new-session.js";
import { withPendingSessionChanges } from "./optimistic-sessions.js";
import { renderProjects } from "./project-list.js";
import { refreshQuickNotes, renderQuickNotes, showConversations } from "./quick-notes.js";
import { openListedSession, refreshPendingReviews } from "./reviews.js";
import { refreshRunningConversations } from "./running.js";
import { renderSessions } from "./session-list.js";
import { setListLoading, subscribeToPush, toast } from "./shell.js";
import { closeSocket, ensureWatchSocket, openSession } from "./socket.js";
import { onPageWake, pageActive } from "./paced.js";
import { state } from "./state.js";

/** Which scheduled automations the history hides, and which ones exist at all (a conversation from a deleted one is shown as a plain conversation). */
export async function loadHiddenCronTasks(projectId) {
  const { automations } = await api(`/api/projects/${encodeURIComponent(projectId)}/automations`);
  if (state.activeProjectId !== projectId) return;
  state.hiddenCronTaskIds = new Set(automations.filter((automation) => automation.hideFromHistory).map((automation) => automation.id));
  state.knownCronTaskIds = new Set([...automations.map((automation) => automation.id), ...state.sessions.map((session) => session.cronTaskId).filter(Boolean)]);
  renderSessions();
}

const PROJECTS_STALE_MS = 15_000;
let projectsRefreshedAt = 0;
let crossProjectRefreshedAt = 0;

function projectsListShown() {
  return Boolean(elements.projectsPanel && elements.projectsPanel.offsetParent !== null);
}

function anyProjectSyncing() {
  return state.projects.some((project) => project.syncStatus?.state === "syncing" || project.syncStatus?.engine === "moving");
}

export async function refreshProjectsQuietly() {
  if (state.projectsRefreshing) return;
  state.projectsRefreshing = true;
  try {
    const body = await api("/api/projects");
    state.projects = body.projects;
    state.liveHome = body.liveHome;
    projectsRefreshedAt = Date.now();
    renderProjects();
  } catch (error) {
    console.warn("Could not refresh project sync status", error);
  } finally {
    state.projectsRefreshing = false;
  }
}

function refreshCrossProjectBadges() {
  crossProjectRefreshedAt = Date.now();
  refreshPendingReviews().catch((error) => console.warn("Could not refresh pending reviews", error));
  refreshRunningConversations().catch((error) => console.warn("Could not refresh running conversations", error));
}

export function startProjectSyncPolling() {
  if (state.projectSyncTimer) clearInterval(state.projectSyncTimer);
  // Project changes arrive over the watch socket (projectsChanged); only a visible Projects list with active file sync needs a 10 s poll.
  state.projectSyncTimer = setInterval(() => {
    if (!pageActive() || !projectsListShown() || !anyProjectSyncing()) return;
    void refreshProjectsQuietly();
  }, 10_000);
  // Scanning every project's transcripts is far heavier than a project list refresh,
  // so the review badge runs on its own, slower clock and pauses on hidden or idle tabs.
  if (state.pendingReviewsTimer) clearInterval(state.pendingReviewsTimer);
  state.pendingReviewsTimer = setInterval(() => {
    if (!pageActive()) return;
    if (projectsListShown()) void refreshProjectsQuietly();
    refreshCrossProjectBadges();
  }, 60_000);
  refreshCrossProjectBadges();
}

for (const eventName of ["workspace-column-changed", "app-view-changed"]) {
  window.addEventListener(eventName, () => {
    if (pageActive() && projectsListShown() && Date.now() - projectsRefreshedAt >= PROJECTS_STALE_MS) {
      void refreshProjectsQuietly();
    }
  });
}

onPageWake(() => {
  if (!state.authenticated) return;
  if (projectsListShown() && Date.now() - projectsRefreshedAt >= PROJECTS_STALE_MS) void refreshProjectsQuietly();
  if (crossProjectRefreshedAt && Date.now() - crossProjectRefreshedAt >= 60_000) refreshCrossProjectBadges();
});

/**
 * A link can name a project this machine cannot see (never had it, or it is no longer shared here).
 * The server still decides, since an unlisted id may be an older id of a merged project. A missing
 * project drops the whole link, so the page starts as if opened without one; before 2.426.13 it stopped starting.
 */
async function linkedProjectId(projectId) {
  try {
    const { project } = await api(`/api/projects/${encodeURIComponent(projectId)}`, { quietStatuses: [404] });
    return project.id;
  } catch (error) {
    if (error.status !== 404) throw error;
    state.initialProjectId = null;
    state.initialSessionPath = null;
    state.initialSessionId = null;
    state.activeSessionPath = null;
    state.activeSessionId = null;
    toast("That project is not available on this machine");
    return null;
  }
}

export async function loadProjects() {
  setListLoading("projects", true);
  try {
    const body = await api("/api/projects?syncStatus=false");
    state.projects = body.projects;
    state.liveHome = body.liveHome;
  } finally {
    setListLoading("projects", false);
  }
  void loadHarnesses().catch((error) => toast.error(error.message));
  void loadClusterDirectory().catch((error) => console.warn("Could not load clusters for the list filters", error));
  void api("/api/settings").then((settings) => {
    state.conversationLabels = settings.conversationLabels;
    state.conversationLabelIcons = settings.conversationLabelIcons;
    renderSessions();
  }).catch((error) => console.warn("Could not load conversation labels", error));

  if (state.initialProjectId) state.activeProjectId = state.initialProjectId;
  if (state.initialSessionPath) state.activeSessionPath = state.initialSessionPath;
  if (state.initialSessionId) {
    state.activeSessionId = state.initialSessionId;
    if (!state.initialSessionPath) state.activeSessionPath = null;
  }
  if (state.initialNodeId) state.activeNodeId = state.initialNodeId;

  if (state.activeProjectId && !state.projects.some((project) => project.id === state.activeProjectId)) {
    if (state.initialProjectId) {
      state.activeProjectId = await linkedProjectId(state.initialProjectId);
    } else {
      state.activeProjectId = null;
      state.activeSessionPath = null;
      state.activeSessionId = null;
      if (state.preferencesLoaded) savePreferencesInBackground({ activeProjectId: null, activeSessionPath: null, activeSessionId: null });
    }
  }

  renderProjects();
  void refreshProjectsQuietly();
  // On page load without a link the view is already chosen (auth.js), and the person may have opened something since.
  const keepsView = !state.preferencesLoaded && !state.initialProjectId && !state.initialSessionPath && !state.initialSessionId;
  if (!state.activeProjectId) {
    if (!keepsView) setMobileView("projects");
    return;
  }

  await selectProject(state.activeProjectId, false, !state.initialProjectId || Boolean(state.initialSessionPath || state.initialSessionId));
  const activeSession = state.sessions.find((session) => session.path === state.activeSessionPath
    || session.segments?.some((segment) => segment.path === state.activeSessionPath)
    || Boolean(state.activeSessionId && (session.conversationId === state.activeSessionId || session.id === state.activeSessionId || session.segments?.some((segment) => segment.sessionId === state.activeSessionId))));
  if ((state.activeSessionPath || state.activeSessionId) && activeSession) {
    // The list renders without harness metadata, but opening a conversation resolves its engine.
    if (!state.harnesses.length) await loadHarnesses().catch(() => undefined);
    // On page load (preferences not loaded yet) without a link to a conversation, the page goes back to the view it was in
    // (auth.js) and the conversation opens behind it: taking it over from a machine that is offline finishes later, and must
    // not pull the page out of the control center into the chat. A link to a conversation shows it.
    openListedSession(activeSession, { keepView: !state.preferencesLoaded && !state.initialSessionPath && !state.initialSessionId });
    return;
  }
  if (state.activeSessionPath) {
    state.activeSessionPath = null;
    state.activeSessionId = null;
    if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: null, activeSessionId: null });
  }

  if (!keepsView) setMobileView(conversationListView());
}

/** The choice of a project that is still fetching its list. */
let listingUnderWay = null;

/** The list of this project while it is on its way, for an open that must not read the empty list as "not listed". */
export const projectListing = (projectId) => (listingUnderWay?.projectId === projectId ? listingUnderWay.promise : null);

export function selectProject(projectId, shouldRender = true, preserveSession = false) {
  const entry = { projectId, promise: chooseProject(projectId, shouldRender, preserveSession) };
  listingUnderWay = entry;
  const settled = () => { if (listingUnderWay === entry) listingUnderWay = null; };
  entry.promise.then(settled, settled);
  return entry.promise;
}

async function chooseProject(projectId, shouldRender, preserveSession) {
  const started = performance.now();
  // A finished list is kept for the project it belongs to, so coming back to it shows rows at
  // once while the fresh list, which takes seconds on a busy machine, is fetched.
  if (state.sessionsProjectId && state.sessionsProjectId === state.activeProjectId && !state.sessionsLoading) state.keptSessionLists.set(state.sessionsProjectId, {
    sessions: state.sessions, worktrees: state.worktrees, hiddenCronTaskIds: state.hiddenCronTaskIds, knownCronTaskIds: state.knownCronTaskIds,
  });
  const kept = state.keptSessionLists.get(projectId);
  if (state.activeProjectId !== projectId) {
    state.classificationFilters.clear();
    state.worktreeFilters.clear();
    state.worktrees = [];
    state.worktreeCleanupReasons = {};
  }
  showConversations();
  state.activeProjectId = projectId;
  const visibility = state.projectConversationVisibility[projectId] || {};
  state.showDoneConversations = visibility.done === true;
  state.showScheduledConversations = visibility.scheduled === true;
  state.hiddenCronTaskIds = kept?.hiddenCronTaskIds ?? new Set();
  state.knownCronTaskIds = kept?.knownCronTaskIds ?? new Set();
  state.skills = [];
  state.skillsLoading = false;
  state.skillsProjectId = null;
  state.commands = [];
  state.commandsLoading = false;
  state.commandsKey = null;
  hideCommandAutocomplete();
  if (!preserveSession) {
    state.activeSessionPath = null;
    state.activeSessionId = null;
  }
  if (state.preferencesLoaded) savePreferencesInBackground({ activeProjectId: projectId, activeSessionPath: state.activeSessionPath, activeSessionId: state.activeSessionId });
  closeSocket();
  clearChat();
  clearAttachments();
  setComposerEnabled(false);
  elements.sessionTitle.textContent = "Select a conversation";
  state.sessionNodes = [];
  state.sessions = kept?.sessions ?? [];
  state.sessionsProjectId = kept ? projectId : null;
  if (kept) state.worktrees = kept.worktrees;
  state.quickNotes = [];
  // Kept rows stay usable while they refresh; the bar alone says a fresh list is coming.
  setListLoading("sessions", !kept);
  elements.sessionsLoading.hidden = false;
  renderSessions();
  renderQuickNotes();
  setMobileView(conversationListView());
  // The desktop workspace's left column turns from the project picker to this project's conversations.
  window.dispatchEvent(new CustomEvent("project-selected", { detail: { projectId } }));
  void loadSessionNodes(projectId).catch((error) => toast.error(error.message));
  // Worktrees wait: their listing starts a scan of every project's finished worktrees, which
  // competes with the list on a busy machine, and the rows already carry their worktree badges.
  // Shared notes can wait on an offline peer. They must not block local conversations.
  void refreshQuickNotes(projectId).catch((error) => {
    if (state.activeProjectId === projectId) toast.error(error.message);
  });
  // Rows already carry agent labels; model discovery is needed by controls, not the list.
  if (!state.harnesses.length) void loadHarnesses().then(() => {
    if (state.activeProjectId === projectId) renderSessions();
  }).catch((error) => toast.error(error.message));
  const requestStarted = performance.now();
  let body;
  try {
    const byTheWayQuery = state.byTheWayToken ? `?byTheWayToken=${encodeURIComponent(state.byTheWayToken)}` : "";
    body = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions${byTheWayQuery}`);
  } finally {
    if (state.activeProjectId === projectId) setListLoading("sessions", false);
  }
  // A newer switch can land while this request is in flight; a late response
  // must never paint one project's conversations under another.
  if (state.activeProjectId !== projectId) return;
  const renderStarted = performance.now();
  state.sessions = withPendingSessionChanges(projectId, body.sessions, requestStarted);
  state.sessionsProjectId = projectId;
  if (body.sessions.some((session) => session.cronTaskId)) {
    try { await loadHiddenCronTasks(projectId); }
    catch (error) { console.warn("Could not load scheduled task visibility", error); }
  }
  if (state.activeProjectId !== projectId) return;
  if (shouldRender) renderProjects();
  renderSessions();
  const ready = performance.now();
  if (ready - started >= 500) console.info("[performance] project.open", {
    durationMs: Math.round(ready - started), requestMs: Math.round(renderStarted - requestStarted),
    renderMs: Math.round(ready - renderStarted), conversations: body.sessions.length, keptListShown: Boolean(kept),
  });
  ensureWatchSocket();
  subscribeToPush({ background: true }).catch((error) => console.warn("Push subscription failed", error));
  loadWorktrees().catch((error) => console.warn(error));
}
