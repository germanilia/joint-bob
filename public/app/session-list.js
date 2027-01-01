import { api, savePreferencesInBackground } from "./api.js";
import { AUTOMATION_GROUPS } from "./automation-groups.js";
import { chooseConversationFeedback } from "./conversation-feedback.js";
import { openAutomationsFor, openNewAutomation } from "./control-automations.js";
import { cardListedSession } from "./control-center.js";
import { clearAttachments } from "./attachments.js";
import { renderChatSessionControls, setComposerEnabled } from "./chat-controls.js";
import { clearChat } from "./chat-transcript.js";
import { mineOnly, onMineChange, setMineOnly } from "./mine-filter.js";
import { createMultiSelect } from "./multi-select.js";
import { elements } from "./elements.js";
import { agentIcon } from "./icons.js";
import { conversationListView, filteredSessions, isAutomationRun, normalizedQuery, selectedProject, sessionDisplayState, sessionDisplayTitle, setMobileView, shortSessionTitle, updateChatFilterCounts } from "./layout.js";
import { toggleSessionNtfy } from "./ntfy.js";
import { announceDoneChange, changeSessionOptimistically } from "./optimistic-sessions.js";
import { keepListScroll } from "./list-scroll.js";
import { drawChunked } from "./long-scroll.js";
import { renderProjects } from "./project-list.js";
import { syncRecentSessionActivity } from "./recents.js";
import { dropPendingReview, markSessionReviewed, openListedSession, reviewableSessions } from "./reviews.js";
import { conversationBudgetTarget, openBudgetDialog } from "./budget-dialog.js";
import { openRowMenu, pinButton, refreshRowMenuAnchor } from "./row-menu.js";
import { openSecretScope } from "./secrets.js";
import { labelIcon, labelOptionText } from "./classification.js";
import { openConversationClassificationDialog, openConversationColorDialog, openRenameDialog, sessionAgentId, sessionEngine } from "./session-identity.js";
import { autoRespondBadge, isSessionPinned, nestedSessionRows, togglePinnedSession } from "./session-rows.js";
import { worktreeBadge, worktreeDeleting, worktreesHeading } from "./worktrees.js";
import { confirmAction, enableNotifications, formatDate, toast } from "./shell.js";
import { closeSocket, refreshSessionsQuietly } from "./socket.js";
import { chooseTransferDestination } from "./session-transfer.js";
import { state } from "./state.js";
import { activeChatSession } from "./terminal.js";
import { usageBadge } from "./usage-format.js";

const classificationFilter = createMultiSelect({ id: "conversationClassificationFilter", testid: "conversation-classification-filter", label: "Labels", prompt: "All labels", placeholder: "Search labels" });
const worktreeFilter = createMultiSelect({ id: "conversationWorktreeFilter", testid: "conversation-worktree-filter", label: "Worktrees", prompt: "All worktrees", placeholder: "Search worktrees" });
document.querySelector("#conversationFilterRow").prepend(classificationFilter.root, worktreeFilter.root);
// "Only mine" is the Inbox's Mine filter (mine-filter.js): one choice for both lists.
const onlyMineToggle = document.querySelector("#showOnlyMineConversations");
onlyMineToggle.checked = mineOnly();
onlyMineToggle.addEventListener("change", () => setMineOnly(onlyMineToggle.checked));

function renderWorktreeFilter() {
  const worktrees = new Map(state.worktrees.map((worktree) => [worktree.id, worktree]));
  for (const session of state.sessions) {
    if (session.worktree && !worktrees.has(session.worktree.id) && !worktreeDeleting(session.worktree.id)) worktrees.set(session.worktree.id, session.worktree);
  }
  worktreeFilter.setOptions([
    { value: "project", label: "Project folder" },
    ...[...worktrees.values()].map((worktree) => ({ value: worktree.id, label: worktree.name })),
  ]);
  worktreeFilter.setValues(state.worktreeFilters);
}

function renderClassificationFilter() {
  const selected = state.classificationFilters;
  const labels = new Set([...state.conversationLabels, ...state.sessions.map((session) => session.classification).filter(Boolean)]);
  // Keep a selected retired label listed until the user clears it or changes project.
  for (const value of selected) if (value.startsWith("label:")) labels.add(value.slice(6));
  classificationFilter.setOptions([
    { value: "unclassified", label: "Unclassified" },
    ...[...labels].sort((left, right) => left.localeCompare(right)).map((label) => ({ value: `label:${label}`, label: labelOptionText(label, state.conversationLabelIcons) })),
  ]);
  classificationFilter.setValues(selected);
}

const chatFilterNames = { active: "running", review: "needs review", done: "reviewed", cron: "scheduled" };

function syncChatFilterChips() {
  for (const chip of elements.chatFilters.querySelectorAll("button[data-filter]")) {
    const active = chip.dataset.filter === "all" ? !state.chatFilters.size : state.chatFilters.has(chip.dataset.filter);
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  }
}

/** Conversations marked done whose lessons are worked out on the server after the fact: the list says once how it went. */
const learning = new Map();

function reportLearning() {
  for (const [id, projectId] of learning) {
    if (state.activeProjectId !== projectId) continue;
    const feedback = state.sessions.find((session) => (session.conversationId || session.id) === id)?.feedback;
    if (feedback?.status === "error") toast.error(`Conversation is done, but learning failed: ${feedback.error}`);
    else if (feedback?.status === "complete") toast("Feedback reviewed. Anything learned is in the project's knowledge.");
    else continue;
    learning.delete(id);
  }
}

/** The conversation's own automation: a new one whose conversations go to this conversation. */
function openAutomationForSession(session) {
  const projectId = state.activeProjectId;
  openNewAutomation({ projectId, target: { kind: "conversation", projectId, sessionId: session.id, engine: session.harnessId } })
    .catch((error) => toast.error(error.message));
}

document.querySelector("#chatCronButton").addEventListener("click", () => {
  const session = state.sessions.find((candidate) => candidate.id === state.activeSessionId || candidate.path === state.activeSessionPath);
  if (session) openAutomationForSession(session);
  else openAutomationsFor(state.activeProjectId);
});

window.addEventListener("team-conversations-changed", () => {
  if (state.activeProjectId && !state.sessionsLoading) renderSessions();
});

export function renderSessions() {
  reportLearning();
  syncRecentSessionActivity();
  keepListScroll(elements.sessionList);
  // A background refresh must not leave a menu floating over rows that just moved.
  queueMicrotask(refreshRowMenuAnchor);
  const otherWorktrees = elements.sessionList.querySelector(".other-worktrees");
  const otherWorktreesOpen = otherWorktrees?.dataset.projectId === state.activeProjectId && otherWorktrees.open;
  elements.sessionList.replaceChildren();
  renderChatSessionControls();
  syncChatDoneButton();
  // A conversation entering or leaving review changes its project's badge, so redraw that too.
  renderProjects();
  const project = selectedProject();
  elements.projectName.textContent = project?.name || "No project selected";
  elements.projectPath.textContent = project?.path || "Create or select a local folder.";
  elements.chatProjectName.textContent = project?.name || "No project selected";
  elements.chatProjectName.title = project?.name || "";
  const newSessionDisabled = !project || !state.sessionNodes.length;
  elements.newSessionButton.disabled = newSessionDisabled;
  for (const button of elements.newSessionHarnesses.querySelectorAll("[data-new-session-harness]")) {
    button.disabled = newSessionDisabled || !state.harnesses.find(({ id }) => id === button.dataset.harnessId).ready;
  }
  renderClassificationFilter();
  renderWorktreeFilter();
  elements.showDoneConversations.checked = state.showDoneConversations;
  updateChatFilterCounts();
  elements.markAllReviewedButton.disabled = !project || !reviewableSessions().length;

  if (!project) return;
  if (state.sessionsLoading) {
    const loading = document.createElement("p");
    loading.className = "muted";
    loading.dataset.testid = "session-list-loading";
    loading.textContent = "Loading conversations…";
    elements.sessionList.append(loading);
    return;
  }
  const sessions = filteredSessions();
  const narrowed = Boolean(mineOnly() || state.classificationFilters.size || state.worktreeFilters.size || state.sessionClusterFilters.size || normalizedQuery(elements.sessionSearchInput.value || ""));
  const sessionIsActive = (candidate) => state.activeSessionId ? candidate.id === state.activeSessionId : candidate.path === state.activeSessionPath;
  const rows = nestedSessionRows(sessions, (parent, childSessions) => state.expandedSessionParents.has(parent.path) || childSessions.some(sessionIsActive));
  const list = elements.sessionList;
  // The rows are made as the person scrolls to them (long-scroll.js): what is listed here are the entries, in order.
  const entries = [worktreesHeading(otherWorktreesOpen)];
  let activeAt = -1;
  const addRow = (row, readRun = false) => {
    const active = sessionIsActive(row.session);
    if (active && activeAt < 0) activeAt = entries.length;
    entries.push(() => {
      const element = sessionRow(row, active);
      return readRun ? readOnOpen(element, row.session) : element;
    });
  };
  // One continuous list that scrolls; another project, search or filter is another list and starts at the top.
  const draw = () => drawChunked(list, entries, { key: listKey(project, narrowed), ensure: activeAt });
  if (state.sessions.length === 0 || sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = state.sessions.length === 0
      ? "No conversations yet. Start a new conversation above."
      : narrowed
        ? "No matching conversations."
        : `No ${[...state.chatFilters].map((filter) => chatFilterNames[filter]).join(" or ")} conversations.`;
    entries.push(empty);
    draw();
    return;
  }
  const runsByStatus = new Map();
  let status = null;
  for (const row of rows) {
    // A sub-agent's row stays with the automation run that started it.
    if (!row.depth) status = isAutomationRun(row.session) ? automationSessionStatus(row.session) : null;
    if (!status) addRow(row);
    else {
      if (!runsByStatus.has(status)) runsByStatus.set(status, []);
      runsByStatus.get(status).push(row);
    }
  }
  if (runsByStatus.size) addAutomationSections(entries, project.id, runsByStatus, sessionIsActive, addRow);
  draw();
  showOpenConversation(list);
}

function automationSessionStatus(session) {
  if (session.guardianPending) return "needs-you";
  if (session.doneAt) return "history";
  if (session.turnRunning || session.waitActive) return "running";
  if (session.waitsForYou || session.pendingPromptCount || (session.reviewState === "needs_review" && session.autoRespond?.status === "stopped")) return "needs-you";
  const status = sessionDisplayState(session);
  if (status === "active" || status === "background") return "running";
  return status === "review" ? "review" : "history";
}

const automationSections = [...AUTOMATION_GROUPS, { status: "history", title: "Automations" }];
const automationSectionChoices = new Map();

function addAutomationSections(entries, projectId, runsByStatus, sessionIsActive, addRow) {
  for (const { status, title } of automationSections) {
    const rows = runsByStatus.get(status) ?? [];
    if (!rows.length) continue;
    const key = `${projectId}:${status}`;
    const open = automationSectionChoices.get(key) ?? (state.chatFilters.has("cron") || rows.some((row) => sessionIsActive(row.session)));
    entries.push(automationsHeading(key, status, title, rows.filter((row) => !row.depth).length, open));
    if (open) for (const row of rows) addRow(row, status === "review");
  }
}

function automationsHeading(key, status, title, count, open) {
  const heading = document.createElement("button");
  heading.type = "button";
  heading.className = "ghost session-automations-heading";
  heading.dataset.testid = status === "history" ? "session-automations-group" : `session-automations-group-${status}`;
  heading.setAttribute("aria-expanded", String(open));
  heading.textContent = `${open ? "▾" : "▸"} ${title} · ${count}`;
  heading.addEventListener("click", () => {
    automationSectionChoices.set(key, !open);
    renderSessions();
    elements.sessionList.querySelector(`[data-testid="${heading.dataset.testid}"]`)?.focus({ preventScroll: true });
  });
  return heading;
}

/** An automation's run waits for no review: opening it is reading it. */
function readOnOpen(row, session) {
  row.querySelector(".session-card")?.addEventListener("click", () => {
    if (!canMarkReviewed(session) || session.running) return;
    markSessionReviewed(state.activeProjectId, session).catch((error) => console.warn("Could not mark a run read", error));
  });
  return row;
}

/** What makes the list another list: the project, the search and the filters. A refresh keeps all of them. */
function listKey(project, narrowed) {
  return JSON.stringify([project?.id, mineOnly(), normalizedQuery(elements.sessionSearchInput.value || ""), narrowed, [...state.chatFilters], [...state.classificationFilters], [...state.worktreeFilters], [...state.sessionClusterFilters], state.showDoneConversations, state.showScheduledConversations]);
}

/** Another conversation opened (from Home, a shortcut): its row is brought into view once, not on every refresh. */
let shownConversation = "";
function showOpenConversation(list) {
  const key = `${state.activeProjectId || ""}|${state.activeSessionId || ""}|${state.activeSessionPath || ""}`;
  if (key === shownConversation) return;
  shownConversation = key;
  const row = list.querySelector(".list-row.active, .session-card.active");
  if (row && list.getClientRects().length) queueMicrotask(() => row.scrollIntoView({ block: "nearest" }));
}

/** A list says when in one word: the time today, else the day, with the year only when it is not this one. The full date is its tooltip. */
function listTime(value) {
  if (!value) return "recent";
  const date = new Date(value), now = new Date();
  if (date.toDateString() === now.toDateString()) return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(date);
}

function sessionCard(session, sessionActive, sessionPinned) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `session-card${sessionActive ? " active" : ""}${sessionPinned ? " pinned" : ""}`;
  if (sessionActive) button.setAttribute("aria-current", "true");
  if (session.color) button.dataset.color = session.color;
  const sessionName = document.createElement("strong");
  const title = sessionDisplayTitle(session);
  sessionName.textContent = title;
  const meta = document.createElement("span");
  const time = document.createElement("time");
  time.textContent = listTime(session.updatedAt || session.createdAt);
  time.title = formatDate(session.updatedAt || session.createdAt);
  meta.append(time);
  const agentId = sessionAgentId(session);
  const agent = document.createElement("em");
  agent.className = "session-agent-label";
  agent.dataset.testid = "session-agent-label";
  const agentMark = agentIcon(agentId);
  agentMark.dataset.testid = "session-agent-icon";
  agent.setAttribute("aria-label", session.agentLabel);
  agent.append(agentMark);
  meta.append(" ", agent);
  if (session.classification) {
    const classification = document.createElement("span");
    classification.className = "session-classification";
    classification.dataset.testid = "session-classification";
    const icon = labelIcon(session.classification, state.conversationLabelIcons);
    // An icon replaces the name visually; the name stays for assistive tech and hover.
    classification.textContent = icon || session.classification;
    if (icon) {
      classification.classList.add("session-classification-icon");
      classification.title = session.classification;
      classification.setAttribute("role", "img");
      classification.setAttribute("aria-label", session.classification);
    }
    // The last word and its label wrap as one piece, so a full-width title never leaves the label alone on a row.
    const cut = title.lastIndexOf(" ") + 1;
    const tail = document.createElement("span");
    tail.className = "session-title-tail";
    tail.append(title.slice(cut), classification);
    sessionName.replaceChildren(title.slice(0, cut), tail);
  }
  button.append(sessionName, meta, usageBadge(session.usage, "session-usage-cost"));
  const displayState = sessionDisplayState(session);
  const badge = document.createElement("em");
  badge.className = `chat-badge chat-badge-${displayState}`;
  const dot = document.createElement("i");
  dot.className = "chat-status-dot";
  dot.setAttribute("aria-hidden", "true");
  const statusLabel = document.createElement("b");
  statusLabel.textContent = displayState === "attention" ? "Attention required" : displayState === "active" ? "Running" : displayState === "background" ? "Background tasks" : displayState === "review" ? "Needs review" : session.draft ? "Ready" : "Reviewed";
  badge.append(dot, statusLabel);
  if (displayState === "attention" && session.waitsForYou?.reason) badge.title = `Bob's check: ${session.waitsForYou.reason}`;
  meta.append(" ", badge);
  if (session.doneAt) {
    const doneBadge = document.createElement("em");
    doneBadge.className = "session-done-badge";
    doneBadge.dataset.testid = "session-done-badge";
    const feedback = session.feedback;
    doneBadge.title = `Marked done ${formatDate(session.doneAt)}${feedback ? ` · ${feedback.source}${feedback.feedback ? ` · ${feedback.feedback.rating}: ${feedback.feedback.description}` : ""}${feedback.error ? ` · Learning failed: ${feedback.error}` : ""}` : ""}`;
    doneBadge.textContent = feedback?.status === "error" ? "Done · learning failed" : feedback?.status === "pending" ? "Done · learning…" : feedback?.feedback?.rating === "good" ? "Done 👍" : feedback?.feedback?.rating === "bad" ? "Done 👎" : "Done";
    meta.append(" ", doneBadge);
  }
  // The list snapshot may lag behind the live chat or come from a different node.
  const autoRespond = state.activeConversationProjectId === state.activeProjectId
    && (session.conversationId || session.id) === state.activeConversationId
    ? state.autoRespond : session.autoRespond;
  if (autoRespond) meta.append(" ", autoRespondBadge(autoRespond));
  if (session.worktree) meta.append(" ", worktreeBadge(session.worktree));
  button.addEventListener("click", () => openListedSession(session));
  return button;
}

function sessionRow({ session, depth, childCount }, sessionActive) {
  const sessionPinned = isSessionPinned(session);
  const row = document.createElement("div");
  row.className = `list-row${sessionActive ? " active" : ""}${sessionPinned ? " pinned" : ""}${session.doneAt ? " done" : ""}${session.worktree ? " has-worktree" : ""}${childCount ? " has-children" : ""}`;
  row.dataset.sessionDepth = String(depth);
  // The row menu is re-pointed at this row after a refresh replaces it.
  row.dataset.sessionPath = session.path;

  const button = sessionCard(session, sessionActive, sessionPinned);

  const menuButton = document.createElement("button");
  menuButton.type = "button";
  menuButton.className = "ghost icon-button row-action-button row-menu-button";
  menuButton.setAttribute("aria-label", `Actions for ${shortSessionTitle(session)}`);
  menuButton.setAttribute("aria-haspopup", "true");
  menuButton.title = "Conversation actions";
  menuButton.textContent = "\u22EE";
  menuButton.dataset.testid = "session-menu-button";
  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    openRowMenu(menuButton, sessionMenuItems(session, sessionActive), `[data-session-path="${CSS.escape(session.path)}"] [data-testid="session-menu-button"]`, shortSessionTitle(session));
  });

  const pinToggle = sessionPinToggle(session);

  let childToggle = null;
  if (childCount) {
    const expanded = state.expandedSessionParents.has(session.path);
    childToggle = document.createElement("button");
    childToggle.type = "button";
    childToggle.className = "ghost icon-button row-action-button session-children-toggle";
    childToggle.dataset.testid = "session-children-toggle";
    childToggle.setAttribute("aria-expanded", String(expanded));
    childToggle.setAttribute("aria-label", `${expanded ? "Hide" : "Show"} ${childCount} sub-agent conversation${childCount === 1 ? "" : "s"}`);
    childToggle.textContent = String(childCount);
    childToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      if (expanded) state.expandedSessionParents.delete(session.path);
      else state.expandedSessionParents.add(session.path);
      renderSessions();
    });
  }

  // Sub-agent task lines below the card make the row taller than the card, so the
  // action lanes hang off a wrapper that ends where the card does — otherwise they
  // centre on the whole row and slide out past the card's border.
  const rowMain = document.createElement("div");
  rowMain.className = "list-row-main";
  if (session.color) rowMain.dataset.color = session.color;
  rowMain.append(button, pinToggle, menuButton);
  if (childToggle) rowMain.append(childToggle);
  row.append(rowMain);
  if (session.agentRuns?.length) {
    const tasks = session.agentRuns.flatMap((run) => run.tasks);
    const collapsed = !state.expandedAgentRuns.has(session.path);
    row.append(agentRunToggle(session, tasks, collapsed));
    if (!collapsed) row.append(agentRunList(tasks));
  }
  return row;
}

/** A conversation fanning out to several sub-agents buries the rows under it, so the
    run lines start folded behind one summary and open only when the reader asks. */
function agentRunToggle(session, tasks, collapsed) {
  const running = tasks.filter((task) => task.status === "running").length;
  const failed = tasks.filter((task) => task.status === "failed").length;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = running || !collapsed ? "agent-run-toggle" : "agent-run-toggle finished";
  toggle.dataset.testid = "agent-run-toggle";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.append(`${tasks.length.toLocaleString()} sub-agent step${tasks.length === 1 ? "" : "s"}`);
  if (running) toggle.append(` · ${running} running`);
  if (failed) {
    const failures = document.createElement("b");
    failures.textContent = `${failed} failed`;
    toggle.append(" · ", failures);
  }
  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    if (collapsed) state.expandedAgentRuns.add(session.path);
    else state.expandedAgentRuns.delete(session.path);
    renderSessions();
  });
  return toggle;
}

function agentRunList(tasks) {
  const runs = document.createElement("div");
  runs.className = "agent-run-list";
  for (const task of tasks) {
    const taskElement = document.createElement("div");
    taskElement.className = `agent-run-task agent-run-task-${task.status}`;
    taskElement.dataset.testid = "agent-run-task";
    taskElement.dataset.role = task.role;
    taskElement.dataset.status = task.status;
    taskElement.textContent = `${task.name} · ${task.role} · ${task.status}`;
    if (task.task) taskElement.title = task.task;
    runs.append(taskElement);
    const reason = agentRunTaskReason(task);
    if (reason) {
      const reasonElement = document.createElement("p");
      reasonElement.className = "agent-run-task-reason";
      reasonElement.dataset.testid = "agent-run-task-reason";
      reasonElement.textContent = reason;
      reasonElement.title = reason;
      runs.append(reasonElement);
    }
    if (task.finalOutput) {
      const output = document.createElement("details");
      output.className = "agent-run-task-output";
      const summaryElement = document.createElement("summary");
      summaryElement.textContent = `${task.name} output`;
      summaryElement.dataset.testid = "agent-run-task-output-toggle";
      const body = document.createElement("pre");
      body.textContent = task.finalOutput;
      output.append(summaryElement, body);
      runs.append(output);
    }
  }
  return runs;
}

/** A failed task with no explanation is the worst outcome, so say the dashboard stayed silent
    rather than showing a bare "failed" the reader cannot act on. */
function agentRunTaskReason(task) {
  if (task.status !== "failed") return "";
  return task.error || "No reason reported by the agent dashboard";
}

/** Pinning is the one action a row needs often enough to earn its own button;
    everything else stays in the overflow menu. */
function sessionPinToggle(session) {
  const name = shortSessionTitle(session);
  const pinned = isSessionPinned(session);
  return pinButton({
    pinned,
    label: pinned ? `Unpin ${name}` : `Pin ${name}`,
    testid: "session-pin-button",
    onToggle: () => togglePinnedSession(session),
  });
}

/** Whether the machine that runs this conversation refuses runs from this one (its Settings → Node).
    The open conversation's own socket says so for sure; a row goes by the Runs on probe, and an
    offline machine is not counted as refusing. */
function runnerRefusesThisMachine(session, sessionActive) {
  if (sessionActive && state.conversationReadOnly && state.conversationReadOnlyReason === "runnerAccess") return true;
  const node = session.executionNodeId ? state.sessionNodes.find((candidate) => candidate.id === session.executionNodeId) : undefined;
  return Boolean(node && !node.local && node.online && node.runner === false);
}

function canMarkReviewed(session) {
  return Boolean(session?.reviewState === "needs_review" && session.updatedAt && !session.readOnly);
}

/** Fork, move and copy snapshot every segment's transcript; an agent without a snapshot (Antigravity) refuses them. */
function agentsCanFork(engines) {
  return engines.every((engine) => state.harnesses.find(({ id }) => id === engine)?.forks);
}

/** An Inbox card lists the agent of every segment, as the conversation's own menu checks them. */
function cardCanFork(card) {
  return agentsCanFork(card.engines ?? [card.harnessId]);
}

/** Every other row action lives in the overflow menu, so the row itself stays one tap target. */
function sessionMenuItems(session, sessionActive) {
  const name = shortSessionTitle(session);
  const runnerRefused = runnerRefusesThisMachine(session, sessionActive);
  const readOnly = runnerRefused || session.readOnly === true;
  const pinned = isSessionPinned(session);
  const forkable = agentsCanFork(session.segments?.map(({ engine }) => engine) ?? [sessionEngine(session)]);
  return [
    {
      label: pinned ? "Unpin" : "Pin",
      group: "keep", icon: "pin",
      testid: "session-pin-menu-button",
      title: "Pinned conversations stay on top and are never deleted automatically",
      onSelect: () => togglePinnedSession(session),
    },
    {
      label: "Budget…",
      group: "keep", icon: "wallet",
      testid: "session-budget-button",
      title: "Limit what this conversation may spend",
      onSelect: () => openBudgetDialog(conversationBudgetTarget(state.activeProjectId, session.conversationId || session.id, name)).catch((error) => toast.error(error.message)),
    },
    // A fork is made where its source runs: a refusing machine would hold one this machine can't write in either.
    ...(runnerRefused || !forkable ? [] : [{
      label: "Fork conversation",
      group: "copy", icon: "fork",
      testid: "session-fork-button",
      title: "Copy history and settings into an independent conversation",
      onSelect: () => forkSessionFromRow(session).catch((error) => toast.error(error.message)),
    }]),
    ...(forkable ? [{
      label: "Move or copy to project…",
      group: "copy", icon: "transfer",
      testid: "session-transfer-button",
      title: "Move this conversation to another project, or copy it there",
      onSelect: () => transferSessionFromRow(session, sessionActive).catch((error) => toast.error(error.message)),
    }] : []),
    // Mark reviewed shares its row with Mark done; it is always offered, and greyed when nothing waits for review.
    {
      label: "Mark reviewed",
      group: "state", icon: "check",
      testid: "session-mark-reviewed-button",
      title: canMarkReviewed(session) ? "Clear the review requirement without closing this conversation" : "Nothing waits for review",
      disabled: !canMarkReviewed(session),
      pairNext: true,
      onSelect: () => markSessionReviewed(state.activeProjectId, session).catch((error) => toast.error(error.message)),
    },
    {
      label: session.doneAt ? "Mark not done" : "Mark done",
      group: "state", icon: "check",
      testid: "session-done-button",
      title: session.doneAt ? "Put it back in the active list" : "Hide it from the list until you ask for done conversations",
      onSelect: () => toggleSessionDone(session).catch((error) => toast.error(error.message)),
    },
    ...(readOnly ? [] : [
      {
        label: session.reviewNotificationsEnabled ? "Stop review notifications" : "Notify when ready for review",
        group: "follow", icon: "bell",
        testid: "session-review-notifications-button",
        onSelect: () => toggleSessionReviewNotifications(session).catch((error) => toast.error(error.message)),
      },
      {
        label: session.ntfyEnabled ? "Stop ntfy publishing" : "Publish reviews to ntfy",
        group: "follow", icon: "send",
        testid: "session-ntfy-button",
        onSelect: () => toggleSessionNtfy(session).catch((error) => toast.error(error.message)),
      },
      { label: "New automation", group: "follow", icon: "refresh", testid: "session-automation-button", onSelect: () => openAutomationForSession(session) },
      {
        label: "Secret accounts",
        group: "follow", icon: "key",
        testid: "session-secrets-button",
        title: "Accounts this conversation gets on top of its project's and workspace's",
        onSelect: () => openSecretScope("conversation", `${sessionEngine(session)}:${session.id}`, name).catch((error) => toast.error(error.message)),
      },
      {
        label: "Classification",
        group: "edit", icon: "tag",
        testid: "session-classification-button",
        onSelect: () => openConversationClassificationDialog(session).catch((error) => toast.error(error.message)),
      },
      {
        label: "Colour",
        group: "edit", icon: "palette",
        testid: "session-color-button",
        onSelect: () => openConversationColorDialog(session),
      },
      {
        label: "Rename",
        group: "edit", icon: "pencil",
        testid: "session-rename-button",
        onSelect: () => openRenameDialog(session.conversationId || session.id, sessionEngine(session), name),
      },
      {
        label: "Delete conversation",
        group: "remove", icon: "trash",
        testid: "session-remove-button",
        danger: true,
        onSelect: () => removeSessionFromRow(session, sessionActive).catch((error) => toast.error(error.message)),
      },
    ]),
  ];
}

/**
 * What the Inbox's row menu offers from this list: the same entries, by the id the list's own menu gives them (so the two cannot drift
 * apart). The Inbox row names a conversation of any project; the action opens it first, then runs the list's entry on the real row.
 */
export const SESSION_ACTIONS = [
  { id: "done", testid: "session-done-button", group: "state", icon: "check", label: (card) => (card.done ? "Mark not done" : "Mark done"), title: "Done conversations leave the active groups for Done" },
  { id: "fork", testid: "session-fork-button", group: "copy", icon: "fork", label: () => "Fork conversation", title: "Copy history and settings into an independent conversation", when: cardCanFork },
  { id: "transfer", testid: "session-transfer-button", group: "copy", icon: "transfer", label: () => "Move or copy to project…", when: cardCanFork },
  { id: "budget", testid: "session-budget-button", group: "follow", icon: "wallet", label: () => "Budget…", title: "Limit what this conversation may spend" },
  { id: "notify", testid: "session-review-notifications-button", group: "follow", icon: "bell", label: () => "Review notifications" },
  { id: "ntfy", testid: "session-ntfy-button", group: "follow", icon: "send", label: () => "ntfy notifications" },
  { id: "automation", testid: "session-automation-button", group: "follow", icon: "refresh", label: () => "New automation" },
  { id: "secrets", testid: "session-secrets-button", group: "follow", icon: "key", label: () => "Secret accounts", title: "Accounts this conversation gets on top of its project's and workspace's" },
  { id: "classification", testid: "session-classification-button", group: "edit", icon: "tag", label: () => "Classification" },
  { id: "color", testid: "session-color-button", group: "edit", icon: "palette", label: () => "Colour" },
  { id: "rename", testid: "session-rename-button", group: "edit", icon: "pencil", label: () => "Rename" },
  { id: "delete", testid: "session-remove-button", group: "remove", icon: "trash", label: () => "Delete conversation", danger: true },
];

/** Opens the Inbox card's conversation (`open`), then runs the list's entry with that id on its row. */
export async function openSessionAction(card, id, open) {
  await open(card);
  const session = await cardListedSession(card);
  // A card that outlived its conversation: the open already said so, and the Inbox drops it. Not an error to report.
  if (!session) { toast("That conversation is no longer listed"); return; }
  const testid = SESSION_ACTIONS.find((action) => action.id === id).testid;
  const item = sessionMenuItems(session, true).find((candidate) => candidate.testid === testid);
  if (!item || item.disabled) throw new Error("That action is not available for this conversation");
  await item.onSelect();
}

/**
 * The open conversation gets the same menu its row gets, built from the same list,
 * so the two can never drift apart. Desktop flattens the More menu into the toolbar,
 * which leaves this button on screen to anchor the popup; mobile closes the More menu
 * on the click, so the popup anchors to the More button that stays visible.
 */
elements.chatSessionMenuButton.addEventListener("click", () => {
  const session = activeChatSession();
  if (!session) { toast("Open a conversation first"); return; }
  const anchor = elements.chatMoreMenu.open ? elements.chatMoreMenu.querySelector("summary") : elements.chatSessionMenuButton;
  openRowMenu(anchor, sessionMenuItems(session, true), null, shortSessionTitle(session));
});

/**
 * Closing a conversation out is the action people reach for most from inside one, so it
 * sits in the chat menu itself rather than behind Conversation actions, which on a phone
 * means opening a second menu on top of the first.
 */
elements.chatDoneButton.addEventListener("click", () => {
  const session = activeChatSession();
  if (!session) { toast("Open a conversation first"); return; }
  elements.chatMoreMenu.open = false;
  toggleSessionDone(session).catch((error) => toast.error(error.message));
});

elements.chatMarkReviewedButton.addEventListener("click", () => {
  const session = activeChatSession();
  if (!canMarkReviewed(session)) return;
  elements.chatMoreMenu.open = false;
  markSessionReviewed(state.activeProjectId, session).catch((error) => toast.error(error.message));
});

elements.chatDeleteButton.addEventListener("click", () => {
  const session = activeChatSession();
  if (!session) { toast("Open a conversation first"); return; }
  elements.chatMoreMenu.open = false;
  removeSessionFromRow(session, true).catch((error) => toast.error(error.message));
});

/** The one label has to say what the click will do, on whichever conversation is open. */
function syncChatDoneButton() {
  const session = activeChatSession();
  const label = session?.doneAt ? "Mark not done" : "Mark done";
  elements.chatDoneButton.querySelector(".chat-action-label").textContent = label;
  elements.chatDoneButton.setAttribute("aria-label", label);
  elements.chatDoneButton.title = session?.doneAt
    ? `${label} — put it back in the active list`
    : `${label} — hide it from the list until you ask for done conversations`;
  elements.chatDoneButton.disabled = !session;
  elements.chatMarkReviewedButton.disabled = !canMarkReviewed(session);
  elements.chatMarkReviewedButton.title = canMarkReviewed(session) ? "Clear the review requirement without closing this conversation" : "Nothing waits for review";
  elements.chatDeleteButton.disabled = !session;
  elements.chatDeleteButton.hidden = Boolean(session && (session.readOnly === true || runnerRefusesThisMachine(session, true)));
}

async function forkSessionFromRow(session) {
  const projectId = state.activeProjectId;
  const body = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions/fork`, {
    method: "POST",
    body: JSON.stringify({ engine: sessionEngine(session), sessionId: session.id }),
  });
  if (state.activeProjectId !== projectId) { toast("Conversation forked"); return; }
  // A remote fork may arrive before its replicated record or transcript does.
  state.sessions = [body.session, ...state.sessions.filter((candidate) => candidate.id !== body.session.id)];
  elements.sessionSearchInput.value = "";
  state.chatFilters.clear();
  syncChatFilterChips();
  renderSessions();
  openListedSession(body.session);
  toast("Conversation forked");
}

async function transferSessionFromRow(session, sessionActive) {
  const choice = await chooseTransferDestination(session, state.activeProjectId);
  if (!choice) return;
  const destination = state.projects.find((project) => project.id === choice.projectId);
  const projectId = state.activeProjectId;
  const transfer = () => api(`/api/projects/${encodeURIComponent(projectId)}/sessions/transfer`, {
    method: "POST",
    body: JSON.stringify({ engine: sessionEngine(session), sessionId: session.id, destinationProjectId: choice.projectId, mode: choice.mode }),
  });
  if (choice.mode === "move") {
    // A moved conversation leaves this list at once; a refusal brings it back.
    if (sessionActive) clearActiveSession();
    try {
      await changeSessionOptimistically(session, { remove: true }, transfer, renderSessions);
    } catch (error) {
      if (sessionActive && state.activeProjectId === projectId && !state.activeSessionPath) openListedSession(session);
      throw new Error(`Could not move the conversation: ${error.message}`);
    }
  } else {
    await transfer();
  }
  void refreshSessionsQuietly();
  toast(`Conversation ${choice.mode === "move" ? "moved" : "copied"} to ${destination?.name ?? "the project"}`);
}

/** Closing Done hides the row and closes its chat immediately. Cleanup runs on the server
 * without holding up the save; a refusal restores the row and, if still empty, the chat. */
async function toggleSessionDone(session) {
  const done = !session.doneAt;
  const projectId = state.activeProjectId;
  const engine = sessionEngine(session);
  const feedback = done ? await chooseConversationFeedback(session) : undefined;
  if ((done && !feedback) || state.activeProjectId !== projectId) return;
  const active = activeChatSession();
  const closeActive = done && active && (active.conversationId || active.id) === (session.conversationId || session.id);
  if (closeActive) clearActiveSession();
  toast(done ? "Conversation marked done; learning from it in the background" : "Conversation reopened");
  // Done is the review: it stops waiting for review at once, and stays reviewed if it is reopened later.
  const reviews = done && session.reviewState === "needs_review" && !session.running;
  if (reviews) {
    dropPendingReview(projectId, session.path);
    if (session.updatedAt) api(`/api/projects/${encodeURIComponent(projectId)}/sessions/reviewed`, { method: "PUT", body: JSON.stringify({ sessionPath: session.path, updatedAt: session.updatedAt }) })
      .catch((error) => console.warn("Could not store the review mark of a conversation marked done", error));
  }
  try {
    const saving = changeSessionOptimistically(session, { patch: { doneAt: done ? new Date().toISOString() : undefined, ...(reviews ? { reviewState: "reviewed" } : {}) } }, () => api(`/api/projects/${encodeURIComponent(projectId)}/sessions/done`, {
      method: "PUT",
      body: JSON.stringify({ sessionId: session.conversationId || session.id, engine, done, ...(feedback ? { feedback } : {}) }),
    }), renderSessions);
    // The Inbox column and Home draw from the board, not this list: they move the row now too.
    announceDoneChange(projectId, session.conversationId || session.id, done, saving);
    await saving;
  } catch (error) {
    if (closeActive && state.activeProjectId === projectId && !state.activeSessionPath && !state.activeSessionId) {
      openListedSession(active, { keepView: document.body.classList.contains("view-control") });
    }
    throw new Error(`${done ? "Could not mark the conversation done" : "Could not reopen the conversation"}: ${error.message}`);
  }
  if (done) learning.set(session.conversationId || session.id, projectId);
  if (state.activeProjectId === projectId) void refreshSessionsQuietly();
}

async function toggleSessionReviewNotifications(session) {
  const enabled = !session.reviewNotificationsEnabled;
  if (enabled && !await enableNotifications()) return;
  const projectId = state.activeProjectId;
  await changeSessionOptimistically(session, { patch: { reviewNotificationsEnabled: enabled } }, () => api(`/api/projects/${encodeURIComponent(projectId)}/sessions/review-notifications`, {
    method: "PUT",
    body: JSON.stringify({ sessionPath: session.path, enabled }),
  }), renderSessions);
  toast(enabled ? "Review notifications enabled" : "Review notifications disabled");
}

function clearActiveSession() {
  closeSocket();
  clearChat();
  clearAttachments();
  state.activeSessionPath = null;
  state.activeSessionId = null;
  if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: null, activeSessionId: null });
  elements.sessionTitle.textContent = "Select a conversation";
  setComposerEnabled(false);
  if (!document.body.classList.contains("view-control")) setMobileView(conversationListView());
}

async function removeSessionFromRow(session, sessionActive) {
  const confirmed = await confirmAction({
    eyebrow: "Delete conversation",
    title: `Delete conversation "${shortSessionTitle(session)}"?`,
    message: "The transcript is deleted from this node.",
    confirmLabel: "Delete conversation",
    destructive: true,
  });
  if (!confirmed) return;
  const projectId = state.activeProjectId;
  const url = `/api/projects/${encodeURIComponent(projectId)}/sessions?sessionId=${encodeURIComponent(session.id)}&engine=${sessionEngine(session)}`;
  // The row and the open chat go at once; a refusal brings both back.
  if (sessionActive) clearActiveSession();
  try {
    await changeSessionOptimistically(session, { remove: true }, () => api(url, { method: "DELETE" }), renderSessions);
  } catch (error) {
    if (sessionActive && state.activeProjectId === projectId && !state.activeSessionPath) openListedSession(session);
    if (error.turnRunning) { toast(`“${shortSessionTitle(session)}” was not deleted. Wait for its current turn to finish.`, 8000, "warning"); return; }
    if (error.ownershipConflict) { toast(`“${shortSessionTitle(session)}” was not deleted. Two machines claim it: open it and choose Take ownership, then delete it.`, 8000, "warning"); return; }
    throw new Error(`Could not remove the conversation: ${error.message}`);
  }
  void refreshSessionsQuietly();
}
for (const button of elements.chatFilters.querySelectorAll("button[data-filter]")) {
  button.addEventListener("click", () => {
    const filter = button.dataset.filter;
    if (filter === "all") state.chatFilters.clear();
    else if (state.chatFilters.has(filter)) state.chatFilters.delete(filter);
    else state.chatFilters.add(filter);
    syncChatFilterChips();
    renderSessions();
  });
}
syncChatFilterChips();
elements.sessionSearchInput.addEventListener("input", () => renderSessions());
function saveProjectVisibility() {
  if (!state.activeProjectId) return;
  state.projectConversationVisibility = {
    ...state.projectConversationVisibility,
    [state.activeProjectId]: { done: state.showDoneConversations, scheduled: state.showScheduledConversations },
  };
  if (state.preferencesLoaded) savePreferencesInBackground({ projectConversationVisibility: state.projectConversationVisibility });
  renderSessions();
}
elements.showDoneConversations.addEventListener("change", () => {
  state.showDoneConversations = elements.showDoneConversations.checked;
  saveProjectVisibility();
});
onMineChange(() => {
  onlyMineToggle.checked = mineOnly();
  renderSessions();
});
classificationFilter.onChange((values) => {
  state.classificationFilters = values;
  renderSessions();
});
worktreeFilter.onChange((values) => {
  state.worktreeFilters = values;
  renderSessions();
});
window.addEventListener("cluster-filters-changed", (event) => {
  if (event.detail.list === "sessions") renderSessions();
});
