import { isOthers } from "./mine-filter.js";
import { watchAssessmentListen } from "./aidlc-listen.js";
import { clearAidlcProgress, showAidlcProgress } from "./aidlc-progress.js";
import { askAidlcVersion, showAidlcVersion, watchAidlcVersion } from "./aidlc-version-notice.js";
import { animate } from "./motion.js";
import { reloadTravellingPreferences } from "./roaming.js";
import { isTranscriptConflict, reconcileTranscriptConflict } from "./transcript-conflict.js";
import { loadWorktrees, refreshWorktreesSoon } from "./worktrees.js";
import { harnessIdFromPath, harnessLabel } from "../harness-metadata.js";
import { api, loadPins, savePreferencesInBackground } from "./api.js";
import { showCostAlert } from "./aws-costs-open.js";
import { clearAttachments } from "./attachments.js";
import { syncBackgroundTasks } from "./background-tasks.js";
import { loadHarnesses, renderChatSessionControls, renderConversationLock, sendSocket, setComposerEnabled, setModels, syncEngineUI, syncTurnBusy, updateRoutingMode, updateStatus } from "./chat-controls.js";
import { activityConversationChanged, activityDigestEvent, activityProgressed, activityReady } from "./activity-panel.js";
import { appendMessage, appendToolMessage, clearChat, clearQueuedMark, clearThinkingBubble, finalizeAssistantBubble, finishTurnTimer, markMessageQueued, markPromptRouted, markPromptConnection, appendErrorMessage, appendWorktreeWaitingMessage, markQueuedMessageFailed, markUserMessagesRead, removeQueuedMessage, renderBubbleContent, requestPinChat, rerenderChatTranscript, resetQueuedForceStart, restoreChatScrollTop, restoreConversationTimer, showChatEmptyState, startDurationTicker, startHarnessSegment, startTurnTimer, syncLiveActivity, syncQueuedMessageOrder, updateQueuedMessage, updateToolMessage, messageInSight, scrollToMessage, showEarlierMessages } from "./chat-transcript.js";
import { refreshBudgetNotice } from "./budget-dialog.js";
import { rememberDraft, restoreDraft, seedPromptHistory, setActiveSessionPath } from "./composer.js";
import { renderToolsDialog } from "./composer-dialogs.js";
import { elements } from "./elements.js";
import { syncQuickActionLabels } from "./focus-ui.js";
import { conversationListView, currentMobileView, sessionDisplayTitle, setMobileView, syncChatTitleFromSessions } from "./layout.js";
import { withPendingSessionChanges } from "./optimistic-sessions.js";
import { loadHiddenCronTasks, refreshProjectsQuietly } from "./project-selection.js"
import { loadRecentSessions } from "./recents.js";
import { reviewableSessions, schedulePendingReviewsRefresh } from "./reviews.js";
import { scheduleRunningRefresh } from "./running.js";
import { saveSessionColor, saveSessionTitle } from "./session-identity.js";
import { markAutoReply, setAutoRespond } from "./auto-respond.js";
import { renderSessions } from "./session-list.js";
import { maybeNotifyTurnComplete, playCompletionSound, setConnecting, setStatus, subscribeToPush, toast } from "./shell.js";
import { state } from "./state.js";
import { logTranscriptChanges } from "./transcript-diagnostics.js";
import { finishOpenTiming, markOpenStep } from "./open-timing.js";
import { onPageWake, paced, pageActive } from "./paced.js";

const GOAL_COMPLETE_MARKER = "BOB_GOAL_COMPLETE";

function visibleAssistantText(text, streaming = false) {
  const complete = text.replace(/\n?BOB_GOAL_COMPLETE\s*$/, "");
  if (!streaming || complete !== text) return complete;
  const lineStart = text.lastIndexOf("\n") + 1;
  const trailingLine = text.slice(lineStart);
  return trailingLine && GOAL_COMPLETE_MARKER.startsWith(trailingLine) ? text.slice(0, lineStart) : text;
}

export function socketOpen() {
  return Boolean(state.socket && state.socket.readyState === WebSocket.OPEN);
}

function sendPendingQuickNotePrompt() {
  const conversion = state.pendingQuickNoteConversion;
  if (!conversion || conversion.waitingForSettings) return;
  state.pendingQuickNoteConversion = null;
  if (!sendSocket({ type: "prompt", message: conversion.message, images: [], files: [] })) {
    toast.error("Conversation connected, but its first message could not be sent");
    return;
  }
  Promise.resolve(conversion.onStarted?.()).catch((error) => toast.error(error.message));
}

let connectionGeneration = 0;
/** The open conversation has answered (its ready payload arrived) since it was opened. */
let conversationReady = false;

export function activeConversationReady() {
  return conversationReady;
}

/**
 * The chat from the click until the conversation is asked for: finding it in its project's list can take seconds on a
 * busy machine, and the page went on showing what it showed before the click, with nothing to say a conversation was
 * on its way. The conversation being left is closed here, so nothing of it lands under the new title.
 */
export function showConversationOpening(title) {
  closeSocket();
  conversationReady = false;
  clearChat();
  elements.sessionTitle.textContent = title || "Conversation";
  showChatEmptyState("Opening…", `Loading ${title || "this conversation"}.`).classList.add("opening");
  setComposerEnabled(false);
  setStatus("Opening…", false, true);
  setMobileView("chat");
  window.dispatchEvent(new Event("conversation-opening"));
  markOpenStep("shown");
}

function clearOfflineTakeover() {
  elements.reconnectTakeoverButton.hidden = true;
  elements.reconnectTakeoverButton.onclick = null;
}

export function closeSocket(preserveChat = false) {
  if (!preserveChat) {
    clearOfflineTakeover();
    clearAidlcProgress();
  }
  connectionGeneration += 1;
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  stopHeartbeat();
  const socket = state.socket;
  state.socket = null;
  if (socket) socket.close();
  setStatus("Idle");
  setConnecting(false);
}

const RECONNECT_MS = 1500;
// The server closes with this code and a reason when it will not open the conversation
// (deleted, locked, signed out). Asking again at once hid the reason behind "Connecting…"
// for as long as the page stayed open, and made the node search for the conversation each time.
const REFUSED_CLOSE = 1008;
const REFUSED_RETRY_MAX_MS = 30000;
let refusedCloses = 0;

function scheduleReconnect(sessionPath, delay = RECONNECT_MS) {
  if (!state.activeProjectId || !sessionPath) return;
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    openSession(sessionPath, elements.sessionTitle.textContent || "Conversation", true);
  }, delay);
}

const PONG_TIMEOUT_MS = 30000;
const PROBE_TIMEOUT_MS = 5000;
let pingSentAt = 0;
let probeTimer = null;

function sendPing() {
  pingSentAt = Date.now();
  state.socket.send(JSON.stringify({ type: "ping" }));
  return pingSentAt;
}

function startHeartbeat() {
  stopHeartbeat();
  state.lastPongAt = Date.now();
  pingSentAt = 0;
  state.heartbeatTimer = setInterval(() => {
    const socket = state.socket;
    if (!socket) return;
    if (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) {
      resumeConnection(true, "heartbeat found the socket closed");
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    // Browsers throttle a hidden tab's timers past any pong deadline, so a healthy
    // socket looked dead and reloaded its whole transcript every few minutes.
    // Returning to the tab probes once instead.
    if (document.visibilityState === "hidden") return;
    if (pingSentAt > state.lastPongAt) {
      if (Date.now() - pingSentAt > PONG_TIMEOUT_MS) resumeConnection(true, `no pong ${Math.round((Date.now() - pingSentAt) / 1000)} s after a ping`);
      return;
    }
    sendPing();
  }, 15000);
}

function stopHeartbeat() {
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = null;
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = null;
}

/** One ping with a short deadline; a socket that stays silent is replaced. */
function probeConnection(reason) {
  const socket = state.socket;
  const sentAt = sendPing();
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(() => {
    probeTimer = null;
    if (state.socket === socket && state.lastPongAt < sentAt) resumeConnection(true, `${reason}: no pong within ${PROBE_TIMEOUT_MS / 1000} s`);
  }, PROBE_TIMEOUT_MS);
}

// Proactively restore the session connection. Mobile browsers freeze JS timers
// and kill sockets when the app is backgrounded or the screen locks, so the
// WebSocket "close" event often only fires after the user returns. This is
// called on visibilitychange / pageshow / online / focus and from the heartbeat.
function resumeConnection(force = false, reason = "resume") {
  if (!state.activeProjectId || !state.activeSessionPath) return;
  if (state.pendingWorktreeSessions.has(state.activeSessionId) && !state.socket) return;
  if (!force && socketOpen()) {
    probeConnection(reason);
    return;
  }
  console.info("Reconnecting conversation socket", { reason, engine: state.engine, sessionId: state.activeSessionId || null });
  if (state.socket) {
    const stale = state.socket;
    state.socket = null;
    try {
      stale.close();
    } catch {
      /* ignore */
    }
  }
  setStatus("Connecting…", false, true);
  setConnecting(true, "Connecting…");
  setComposerEnabled(false);
  scheduleReconnect(state.activeSessionPath, 250);
}

function websocketUrl(sessionPath) {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${protocol}//${location.host}/ws`);
  url.searchParams.set("projectId", state.activeProjectId);
  url.searchParams.set("sessionPath", sessionPath || "new");
  if (state.activeSessionId) url.searchParams.set("sessionId", state.activeSessionId);
  if (state.activeNodeId) url.searchParams.set("nodeId", state.activeNodeId);
  if (state.newSessionWorktreeId === "new") url.searchParams.set("worktree", "new");
  else if (state.newSessionWorktreeId === "") url.searchParams.set("worktree", "project");
  else if (state.newSessionWorktreeId) url.searchParams.set("worktreeId", state.newSessionWorktreeId);
  if (state.newSessionSecretAccountIds.length) url.searchParams.set("secretAccountIds", state.newSessionSecretAccountIds.join(","));
  if (state.newSessionRoutingScope) url.searchParams.set("routingScope", state.newSessionRoutingScope);
  // The newest messages first, so the conversation shows at once; all of it once the person asks (loadEarlierMessages).
  if (!state.fullHistoryFor || state.fullHistoryFor !== (state.activeSessionId || sessionPath)) url.searchParams.set("history", "recent");
  return url.toString();
}

/** Opens the conversation again with all of its history, keeping the reader on the message they were looking at. */
function loadEarlierMessages() {
  const key = state.activeSessionId || state.activeSessionPath;
  if (!key) return;
  state.fullHistoryFor = key;
  state.earlierAnchor = messageInSight();
  state.followChat = false;
  resumeConnection(true, "earlier messages");
}
document.addEventListener("transcript-load-earlier", loadEarlierMessages);

/* A conversation the person opened is ready for typing as soon as it connects, without a click in the message box. Not after
   a reconnect or an open done behind another view (keepView), and not on a touch screen, where the keyboard would cover it. */
let focusComposerWhenReady = false;

export function openSession(sessionPath, title = "New conversation", preserveChat = false, reviewHighlightAfter = null, keepView = false) {
  focusComposerWhenReady = !preserveChat && !keepView;
  // The list renders before harness metadata arrives, and the engine is resolved from it below.
  // Opening without it threw after "Connecting…" was already on screen, with nothing left to retry.
  if (!state.harnesses.length) {
    loadHarnesses().then(() => openSession(sessionPath, title, preserveChat, reviewHighlightAfter, keepView)).catch((error) => toast.error(error.message));
    return;
  }
  const pending = state.pendingWorktreeSessions.get(state.activeSessionId);
  if (pending) sessionPath = pending.sessionPath;
  rememberDraft();
  // Opening a conversation that already exists drops the picks made for a new one.
  const newConversation = state.harnesses.some(({ newSessionPath }) => newSessionPath === (sessionPath || "new"));
  if (sessionPath && !newConversation) {
    state.newSessionSecretAccountIds = [];
    state.newSessionWorktreeId = null;
    state.newSessionRoutingScope = null;
  }
  // Timers belong to the conversation being left. The ready payload restores
  // persisted totals and any turn still running in the conversation being opened.
  state.lastTurnStartedAt = 0;
  state.conversationDurationMs = 0;
  state.conversationStartedAt = null;
  if (!preserveChat) {
    state.conversationReadOnly = false;
    state.conversationReadOnlyReason = null;
  }
  closeSocket(preserveChat);
  if (!preserveChat) {
    refusedCloses = 0;
    state.reviewHighlightAfter = reviewHighlightAfter;
    state.pendingSessionTitle = null;
    state.pendingSessionColor = null;
    state.pendingQuickNoteConversion = null;
    state.conversationSegments = null;
    state.earlierAnchor = null;
    state.activeConversationId = null;
    state.activeConversationProjectId = null;
    activityConversationChanged();
    setAutoRespond(null);
    syncBackgroundTasks();
    state.scheduledTurn = false;
    state.scheduledAssistantText = "";
    state.assistantRawText = "";
    // A conversation being opened fresh starts out following the newest message.
    state.followChat = true;
    clearChat();
    clearAttachments();
    conversationReady = false;
    const node = state.sessionNodes.find((candidate) => candidate.id === state.activeNodeId);
    showChatEmptyState("Connecting…", `Opening this conversation on ${node?.name || "the selected node"}.`).classList.add("opening");
    markOpenStep("shown");
    animate(elements.messages, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], 320);
    markOpenStep("connecting");
  }
  const nextPath = pending ? `draft:${harnessIdFromPath(state.harnesses, sessionPath)}:${state.activeSessionId}` : sessionPath || "new";
  if (preserveChat) setActiveSessionPath(nextPath);
  else state.activeSessionPath = nextPath;
  restoreDraft();
  state.conversationLock = null;
  renderConversationLock();
  if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: state.activeSessionPath, activeSessionId: state.activeSessionId });
  state.engine = harnessIdFromPath(state.harnesses, state.activeSessionPath);
  syncQuickActionLabels();
  elements.sessionTitle.textContent = title;
  renderSessions();
  // A reconnect reuses this function. Switching panels there would yank the user
  // off the current view every time a socket blips.
  if (!preserveChat && !keepView) setMobileView("chat");
  setStatus("Connecting…", false, true);
  // A worktree draft can queue prompts until the socket is ready. Keep the input enabled through the handoff.
  setComposerEnabled(Boolean(pending && !pending.error));

  // Let the user type the first message while connecting; sending still waits for the socket.
  if (focusComposerWhenReady && newConversation && !pending?.error) {
    elements.messageInput.disabled = false;
    elements.messageInput.focus({ preventScroll: true });
  }

  if (pending) {
    state.pendingSessionTitle = pending.title;
    state.pendingSessionColor = pending.color;
    state.activeNodeId = pending.nodeId;
    state.newSessionSecretAccountIds = pending.secretIds;
    state.newSessionRoutingScope = pending.routingScope;
    if (!pending.worktree) {
      setStatus("Creating worktree…", false, true);
      if (!preserveChat) {
        showChatEmptyState("Creating worktree…", "You can send messages now. They will wait until the worktree is ready.");
        pending.prompts.forEach(appendWorktreeWaitingMessage);
      }
      if (pending.error) {
        setStatus("Worktree creation failed");
        appendErrorMessage(`The worktree could not be created: ${pending.error.message}. Your waiting messages have not been sent.`);
        elements.messageInput.disabled = false;
        return;
      }
      const generation = connectionGeneration;
      pending.ready.then(() => {
        if (generation !== connectionGeneration || state.activeProjectId !== pending.projectId) return;
        openSession(sessionPath, pending.title, true, null, true);
      });
      return;
    }
    state.newSessionWorktreeId = pending.worktree.id;
  }

  const socket = new WebSocket(websocketUrl(sessionPath));
  state.socket = socket;

  socket.addEventListener("open", () => {
    if (state.socket !== socket) return;
    window.dispatchEvent(new Event("joint-bob-server-answered"));
    setStatus("Connected", true);
    setConnecting(false);
    startHeartbeat();
  });
  socket.addEventListener("close", (event) => {
    if (state.socket !== socket) return;
    console.info("Conversation socket closed", { code: event.code, reason: event.reason || "none", engine: state.engine });
    stopHeartbeat();
    if (isTranscriptConflict(event.reason)) {
      setStatus("History needs reconciliation", false);
      clearOfflineTakeover();
      setConnecting(false);
      setComposerEnabled(false);
      if (elements.messages.querySelector(".empty-state")) showChatEmptyState("Two conversation histories", "Choose how to reconcile them, then reopen this conversation. Both versions are kept until you decide.");
      void reconcileTranscriptConflict(event.reason, { projectId: state.activeProjectId, engine: state.engine, sessionId: state.activeSessionId });
      return;
    }
    const refused = event.code === REFUSED_CLOSE;
    refusedCloses = refused ? refusedCloses + 1 : 0;
    setStatus(refused && event.reason ? event.reason : "Connecting…", false, true);
    setConnecting(true, event.reason ? `${event.reason}. Trying again…` : "Connecting…");
    // Only the placeholder is replaced; a transcript already on screen stays as it is.
    if (event.reason && elements.messages.querySelector(".empty-state")) {
      showChatEmptyState(refused ? "Can't open this conversation" : "Connecting…", `${event.reason}. Trying again…`);
    }
    setComposerEnabled(false);
    scheduleReconnect(state.activeSessionPath, refused ? Math.min(REFUSED_RETRY_MAX_MS, RECONNECT_MS * 2 ** (refusedCloses - 1)) : RECONNECT_MS);
    // A conversation this node refused may have been deleted; the list decides whether to leave it.
    if (refused) refreshSessionsQuietly();
  });
  // The connecting banner already shows this state, and reconnect attempts
  // repeat, so a toast per attempt is pure noise.
  socket.addEventListener("error", () => console.warn("WebSocket connection failed"));
  let openingReplay = null;
  socket.addEventListener("message", (event) => {
    if (state.socket !== socket) return;
    window.dispatchEvent(new Event("joint-bob-server-answered"));
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (error) {
      // The server sends only JSON. Safari can hand over a message cut short when the connection
      // breaks (a laptop sleeping, a network change); reopening reloads the conversation, that message included.
      console.warn("Conversation socket message unreadable; reconnecting", { error: error.message });
      resumeConnection(true, "unreadable message");
      return;
    }
    // Replay frames follow ready in order. Keep them in separate WebSocket
    // frames while applying the whole opening transcript before the next paint.
    let replay;
    if (openingReplay) {
      openingReplay.events.push(payload);
      if (openingReplay.events.length < openingReplay.ready.liveReplayCount) return;
      payload = openingReplay.ready;
      replay = openingReplay.events;
      openingReplay = null;
    } else if (payload.type === "ready" && payload.liveReplayCount > 0) {
      openingReplay = { ready: payload, events: [] };
      return;
    }
    if (payload.type === "ready") refusedCloses = 0;
    handleSocketPayload(payload, !preserveChat, replay);
    if (payload.type === "ready") {
      conversationReady = true;
      clearOfflineTakeover();
      setConnecting(false);
      finishOpenTiming(payload);
    }
  });
}

/** The pool and profile a turn runs on, as the reply label shows them. */
const connectionState = ({ pool, profile }) => ({ poolName: pool?.name ?? "", nodeName: pool?.nodeName ?? "", clusterName: pool?.clusterName ?? "", profileLabel: profile.label });

export function handleSocketPayload(payload, scrollOnReady = false, replay = []) {
  if (payload.type === "guardianReviews" || payload.type === "guardianWarning" || payload.type === "guardianBlocked") {
    document.dispatchEvent(new CustomEvent("guardian-event", { detail: payload }));
    return;
  }
  if (payload.type === "conversationChatStream") {
    document.dispatchEvent(new CustomEvent("conversation-chat-stream", { detail: payload }));
    return;
  }
  if (payload.type === "conversationChatChanged") {
    document.dispatchEvent(new CustomEvent("conversation-chat-changed", { detail: payload }));
    return;
  }
  if (payload.type === "updatePreparing") {
    const message = payload.message || "Joint Bob is restarting. Work will resume automatically.";
    setConnecting(true, message);
    setComposerEnabled(false);
    return;
  }
  if (payload.type === "pong") {
    state.lastPongAt = Date.now();
    return;
  }
  if (payload.type === "ready") {
    const pendingWorktreeSessionId = state.activeSessionId;
    const pendingWorktree = state.pendingWorktreeSessions.get(pendingWorktreeSessionId);
    const openingDraft = Boolean(pendingWorktree) || state.harnesses.some(({ newSessionPath }) => newSessionPath === state.activeSessionPath);
    state.conversationLock = payload.ownership ?? null;
    state.conversationReadOnly = payload.readOnly === true;
    state.conversationReadOnlyReason = payload.readOnly === true ? payload.readOnlyReason ?? null : null;
    state.conversationNodeName = payload.executionNodeName || null;
    document.dispatchEvent(new CustomEvent("guardian-event", { detail: { type: "guardianReviews", reviews: payload.guardianReviews || [] } }));
    setAutoRespond(payload.autoRespond ?? null, payload.autoRespondDecision ?? null, payload.autoRespondDefaults);
    state.conversationCommands = payload.conversationCommands || null;
    if (!payload.engine) throw new Error("Ready payload is missing its harness engine");
    state.engine = payload.engine;
    syncQuickActionLabels();
    if (payload.executionNodeId) {
      state.activeNodeId = payload.executionNodeId;
      if (state.preferencesLoaded) savePreferencesInBackground({ activeNodeId: payload.executionNodeId });
    }
    setComposerEnabled(true);
    renderConversationLock();
    watchAidlcVersion(payload.aidlc);
    watchAssessmentListen(payload.assessment);
    if (!openingDraft && scrollOnReady && focusComposerWhenReady && matchMedia("(pointer: fine)").matches && !elements.messageInput.disabled) elements.messageInput.focus({ preventScroll: true });
    focusComposerWhenReady = false;
    state.activeSessionId = payload.sessionId || state.activeSessionId;
    state.activeConversationId = payload.conversationId || payload.sessionId || null;
    state.newSessionRoutingScope = null;
    state.activeConversationProjectId = payload.project?.id || state.activeProjectId;
    refreshBudgetNotice();
    activityReady(payload);
    document.dispatchEvent(new CustomEvent("conversation-chat-reconnected"));
    state.conversationSegments = payload.segments || null;
    state.scheduledTurn = payload.scheduledTurn === true;
    state.turnConnection = payload.turnConnection ? connectionState(payload.turnConnection) : null;
    state.scheduledAssistantText = "";
    state.assistantRawText = "";
    updateRoutingMode(payload.routing ?? null);
    syncEngineUI();
    if (payload.sessionFile) {
      setActiveSessionPath(payload.sessionFile);
      if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: payload.sessionFile, activeSessionId: state.activeSessionId });
    }
    // The conversation now has an id, so a name typed before it existed can be
    // saved straight away instead of riding on the first turn finishing.
    const pendingTitle = state.pendingSessionTitle;
    if (pendingTitle && payload.sessionId) {
      state.pendingSessionTitle = null;
      saveSessionTitle(state.activeConversationId || payload.sessionId, state.engine, pendingTitle)
        .then(() => refreshSessionsQuietly())
        .catch((error) => toast.error(error.message));
    }
    const pendingColor = state.pendingSessionColor;
    if (pendingColor && payload.sessionId) {
      state.pendingSessionColor = null;
      saveSessionColor(state.activeConversationId || payload.sessionId, state.engine, pendingColor)
        .then(() => refreshSessionsQuietly())
        .catch((error) => toast.error(error.message));
    }
    // Match the conversations list by id first: a conversation reopened by id
    // carries it before its file path is known here, and
    // matching on the path alone fell back to a bare "<Harness> conversation".
    const matchingSession = state.sessions.find((session) => (state.activeSessionId && session.id === state.activeSessionId) || session.path === payload.sessionFile);
    elements.sessionTitle.textContent = pendingTitle
      ? pendingTitle
      : matchingSession
        ? sessionDisplayTitle(matchingSession)
        : openingDraft
          ? `New ${harnessLabel(state.harnesses, state.engine)} conversation`
          : `${harnessLabel(state.harnesses, state.engine)} conversation`;
    seedPromptHistory(payload.messages);
    updateStatus(payload.status);
    console.info("Conversation transcript ready", {
      engine: payload.engine,
      sessionId: payload.sessionId || null,
      load: scrollOnReady ? "open" : "reconnect",
      messages: payload.messages?.length || 0,
      characters: payload.messages?.reduce((total, message) => total + String(message.text || "").length, 0) || 0,
      segments: payload.segments?.length || 1,
      ...(payload.diagnostics || {}),
    });
    logTranscriptChanges(state.activeConversationId || payload.sessionId, payload.messages, scrollOnReady ? "open" : "reconnect");
    state.conversationStartedAt = payload.conversationStartedAt || null;
    const resumeFromTop = rerenderChatTranscript(payload.messages, payload.segments, state.conversationStartedAt);
    if (payload.poolAttempts?.length) handleSocketPayload({type:"poolAttempts",attempts:payload.poolAttempts});
    showEarlierMessages(payload.earlierMessages || 0);
    const activeTurnStartedAt = Date.parse(payload.turnStartedAt || "");
    restoreConversationTimer(payload.messages, Number.isFinite(activeTurnStartedAt) ? activeTurnStartedAt : 0, payload.earlierDurationMs || 0);
    for (const event of replay) handleSocketPayload(event);
    const anchor = state.earlierAnchor;
    state.earlierAnchor = null;
    // A fresh open starts on the newest message; a reconnect re-render follows
    // if the reader was following and otherwise puts them back where they were.
    // Earlier messages asked for keep the reader on the message they were reading.
    if (anchor && !scrollOnReady) {
      requestAnimationFrame(() => { if (!scrollToMessage(anchor)) restoreChatScrollTop(resumeFromTop); });
    } else if (scrollOnReady || state.followChat) {
      state.followChat = true;
      requestPinChat();
    } else {
      restoreChatScrollTop(resumeFromTop);
    }
    // A scheduled run's prompt is not shown, so its conversation has no message until the
    // report arrives. While a turn runs the thread shows it working, not an invitation to start.
    if (!payload.messages?.length && !state.sessionBusy && !payload.turnStartedAt) {
      const node = state.sessionNodes.find((candidate) => candidate.id === state.activeNodeId);
      showChatEmptyState("Ready for your first message", `${harnessLabel(state.harnesses, state.engine)} will run on ${node?.name || "the selected node"}. The conversation is created when you send.`).dataset.firstMessage = "";
    }
    renderSessions();
    sendSocket({ type: "models" });
    const conversion = state.pendingQuickNoteConversion;
    if (conversion?.provider && conversion.modelId) {
      conversion.waitingForSettings = true;
      if (!sendSocket({ type: "setModel", provider: conversion.provider, modelId: conversion.modelId, ...(conversion.thinkingLevel ? { level: conversion.thinkingLevel } : {}) })) {
        state.pendingQuickNoteConversion = null;
        toast.error("Conversation connected, but its saved model could not be selected");
      }
    } else if (conversion?.thinkingLevel) {
      conversion.waitingForSettings = true;
      if (!sendSocket({ type: "setThinking", level: conversion.thinkingLevel })) {
        state.pendingQuickNoteConversion = null;
        toast.error("Conversation connected, but its saved thinking level could not be selected");
      }
    } else {
      sendPendingQuickNotePrompt();
    }
    if (pendingWorktree && !state.conversationLock && !state.conversationReadOnly) {
      state.pendingWorktreeSessions.delete(pendingWorktreeSessionId);
      for (const prompt of pendingWorktree.prompts) sendSocket(prompt);
    }
    subscribeToPush({ background: true }).catch((error) => console.warn("Push subscription failed", error));
    refreshSessionsQuietly();
    return;
  }
  if (payload.type === "aidlcProgress") {
    showAidlcProgress(payload.progress);
    return;
  }
  if (payload.type === "aidlcVersion") {
    showAidlcVersion(payload);
    return;
  }
  if (payload.type === "ownership") {
    state.conversationLock = payload.ownership ?? null;
    setComposerEnabled(socketOpen());
    renderConversationLock();
    return;
  }
  if (payload.type === "engineChanged") {
    const oldEngine = state.engine;
    if (!payload.engine) throw new Error("Harness change payload is missing its engine");
    state.engine = payload.engine;
    syncQuickActionLabels();
    state.activeSessionId = payload.sessionId || null;
    state.activeConversationId = payload.conversationId || state.activeConversationId;
    state.conversationSegments = payload.segments || [...(state.conversationSegments || [{ engine: oldEngine }]), { engine: state.engine }];
    syncEngineUI();
    startHarnessSegment(state.engine);
    toast(`Switched to ${harnessLabel(state.harnesses, state.engine)} — context carries over on your next message`);
    return;
  }
  if (payload.type === "sessionFile") {
    if (payload.sessionId) state.activeSessionId = payload.sessionId;
    if (payload.sessionFile) {
      setActiveSessionPath(payload.sessionFile);
      if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: payload.sessionFile, activeSessionId: state.activeSessionId });
    }
    return;
  }
  if (payload.type === "models") {
    setModels(payload.models || [], payload.harnessId);
    return;
  }
  if (payload.type === "tools") {
    state.tools = payload.tools || [];
    state.toolsLoading = false;
    renderToolsDialog();
    return;
  }
  if (payload.type === "status") {
    updateStatus(payload.status);
    if (state.pendingQuickNoteConversion?.waitingForSettings) {
      state.pendingQuickNoteConversion.waitingForSettings = false;
      sendPendingQuickNotePrompt();
    }
    return;
  }
  if (payload.type === "bobGoal") {
    if (payload.announce) toast(payload.message, 6000);
    return;
  }
  if (payload.type === "autoRespond") {
    const stopped = payload.state?.status === "stopped" && state.autoRespond?.status !== "stopped";
    setAutoRespond(payload.state, payload.decision ?? null);
    syncTurnBusy();
    renderSessions();
    if (stopped) toast(payload.message, 8000);
    return;
  }
  if (payload.type === "userMessage") {
    finalizeAssistantBubble();
    // A scheduled task's trigger prompt is the scheduler talking; a person's own
    // message always shows, even in a conversation a schedule also drives.
    if (payload.scheduled) return;
    const sentAt = payload.timestamp ? new Date(payload.timestamp) : true;
    const bubble = appendMessage("user", payload.text, sentAt, payload.attachments, false, undefined, payload.author);
    if (payload.queued) markMessageQueued(bubble, payload.queueId, payload.editableText, payload.settings, payload.revision);
    if (payload.auto) markAutoReply(bubble, payload.auto);
    state.thinkingBubble = null;
    return;
  }
  // Prompts typed while the agent was busy live on the conversation, not on this
  // socket, so a reload or a reconnect gets them back instead of losing them.
  if (payload.type === "queuedPrompts") {
    state.queuePauseReason = payload.pauseReason;
    const prompts = payload.prompts;
    const retained = new Set(prompts.map((prompt) => prompt.id));
    for (const bubble of elements.messages.querySelectorAll("[data-queue-id]")) {
      if (!retained.has(bubble.dataset.queueId)) removeQueuedMessage(bubble.dataset.queueId);
    }
    for (const prompt of prompts) {
      let bubble = elements.messages.querySelector(`[data-queue-id="${prompt.id}"]`);
      if (bubble) {
        if (Number(bubble.dataset.queueRevision) !== prompt.revision) updateQueuedMessage(prompt.id, prompt.text, prompt.editableText, prompt.settings, prompt.revision, prompt.attachments);
      } else {
        const sentAt = prompt.timestamp ? new Date(prompt.timestamp) : true;
        bubble = markMessageQueued(appendMessage("user", prompt.text, sentAt, prompt.attachments, false, undefined, prompt.author), prompt.id, prompt.editableText, prompt.settings, prompt.revision);
        if (prompt.auto) markAutoReply(bubble, prompt.auto);
      }
      bubble.toggleAttribute("data-queue-starting", prompt.starting === true);
      bubble.toggleAttribute("data-queue-uncertain", prompt.uncertain === true);
    }
    syncQueuedMessageOrder(prompts.map((prompt) => prompt.id));
    syncLiveActivity();
    return;
  }
  if (payload.type === "conversationDigest") {
    activityDigestEvent(payload);
    return;
  }
  if (payload.type === "promptStarted") {
    state.scheduledTurn = payload.scheduled === true;
    clearQueuedMark(payload.queueId);
    syncLiveActivity();
    return;
  }
  if (payload.type === "promptRouted") {
    markPromptRouted(payload);
    return;
  }
  if (payload.type === "poolAttempts") {
    const header = [...elements.messages.querySelectorAll(".message-meta")].at(-1);
    // Worth a line only when more than one connection or model was tried.
    const tried = new Set(payload.attempts.map((attempt) => `${attempt.pool} ${attempt.provider}/${attempt.model}`));
    if (header && tried.size > 1) {
      const detail=document.createElement("small");
      detail.textContent=" · "+payload.attempts.map(a=>a.pool+" · "+a.provider+"/"+a.model+" ("+a.reason+")").join(" → ");
      detail.title="Effective order · "+JSON.parse(payload.attempts[0]?.preferences ?? "[]").map(entry=>entry.provider+"/"+entry.modelId).join(" → ");
      header.append(detail);
    }
    return;
  }
  if (payload.type === "turnConnection") {
    state.turnConnection = connectionState(payload);
    markPromptConnection(payload);
    return;
  }
  if (payload.type === "promptCompleted") {
    state.turnConnection = null;
    return;
  }
  if (payload.type === "stopped") {
    state.turnConnection = null;
    toast("Stopped. Queued messages paused.");
    return;
  }
  if (payload.type === "routingMode") {
    updateRoutingMode({ active: payload.active !== false, mode: payload.mode === "manual" ? "manual" : "auto", scope: payload.scope, ...(payload.classifierId ? { classifierId: payload.classifierId } : {}), ...(payload.editable !== undefined ? { editable: payload.editable } : {}), warning: payload.warning || "" });
    return;
  }
  // The harness refused to start this prompt (quota, auth, crash). It stays
  // queued for a retry, so the reason belongs on the bubble, not only in a toast.
  if (payload.type === "promptFailed") {
    state.turnConnection = null;
    markQueuedMessageFailed(payload.queueId, payload.error);
    appendErrorMessage(payload.error, true, payload.turnFailure);
    if (/Budget reached/.test(String(payload.error))) refreshBudgetNotice();
    return;
  }
  if (payload.type === "queuedPromptEdited") {
    updateQueuedMessage(payload.queueId, payload.text, payload.editableText, payload.settings, payload.revision, payload.attachments);
    return;
  }
  if (payload.type === "queuedPromptCancelled") {
    removeQueuedMessage(payload.queueId);
    return;
  }
  if (payload.type === "textDelta") {
    if (state.scheduledTurn) {
      state.scheduledAssistantText += payload.text;
      return;
    }
    clearThinkingBubble();
    if (!state.assistantBubble) state.assistantBubble = appendMessage("assistant", "");
    state.assistantRawText += payload.text;
    renderBubbleContent(state.assistantBubble, visibleAssistantText(state.assistantRawText, true));
    return;
  }
  if (payload.type === "assistantFinal") {
    if (state.scheduledTurn) {
      state.scheduledAssistantText = payload.text;
      return;
    }
    clearThinkingBubble();
    const text = visibleAssistantText(payload.text);
    if (!state.assistantBubble) appendMessage("assistant", text);
    else renderBubbleContent(state.assistantBubble, text);
    state.assistantBubble = null;
    state.assistantRawText = "";
    activityProgressed();
    return;
  }
  if (payload.type === "thinkingStart") {
    if (state.scheduledTurn) return;
    state.thinkingBubble = appendMessage("thinking", "Thinking…\n");
    syncLiveActivity();
    return;
  }
  if (payload.type === "thinkingDelta") {
    if (state.scheduledTurn) return;
    if (!state.thinkingBubble) state.thinkingBubble = appendMessage("thinking", "Thinking…\n");
    const currentText = state.thinkingBubble._raw || "";
    renderBubbleContent(state.thinkingBubble, `${currentText}${payload.text}`);
    return;
  }
  if (payload.type === "thinkingEnd") {
    clearThinkingBubble();
    return;
  }
  if (payload.type === "toolStart") {
    if (state.scheduledTurn) return;
    clearThinkingBubble();
    finalizeAssistantBubble();
    const startedAt = Date.parse(payload.timestamp || "");
    const bubble = appendToolMessage(payload.toolName, payload.toolCallId, Number.isFinite(startedAt) ? startedAt : Date.now(), undefined, payload.toolTarget);
    state.toolBubbles.set(payload.toolCallId, bubble);
    startDurationTicker();
    syncLiveActivity();
    return;
  }
  if (payload.type === "toolUpdate") {
    if (state.scheduledTurn) return;
    const bubble = state.toolBubbles.get(payload.toolCallId) || appendToolMessage(payload.toolName, payload.toolCallId);
    state.toolBubbles.set(payload.toolCallId, bubble);
    updateToolMessage(bubble, payload.text || "", "Running");
    return;
  }
  if (payload.type === "toolEnd") {
    if (state.scheduledTurn) return;
    const finishedAt = Date.parse(payload.timestamp || "");
    const bubble = state.toolBubbles.get(payload.toolCallId) || appendToolMessage(payload.toolName, payload.toolCallId, 0, Number.isFinite(finishedAt) ? finishedAt : Date.now());
    const durationMs = bubble._startedAt && Number.isFinite(finishedAt) ? Math.max(0, finishedAt - bubble._startedAt) : undefined;
    updateToolMessage(bubble, payload.text || "", payload.isError ? "Failed" : "Done", payload.isError, durationMs);
    state.toolBubbles.delete(payload.toolCallId);
    syncLiveActivity();
    return;
  }
  if (payload.type === "assistantError") {
    if (state.scheduledTurn) return;
    clearThinkingBubble();
    finalizeAssistantBubble();
    appendErrorMessage(`${harnessLabel(state.harnesses, state.engine)} error: ${payload.error}`);
  }
  if (payload.type === "agent_start") {
    if (state.scheduledTurn) state.scheduledAssistantText = "";
    state.assistantRawText = "";
    setStatus(`${harnessLabel(state.harnesses, state.engine)} is working`, true, false, true);
    const startedAt = Date.parse(payload.timestamp || "");
    startTurnTimer(Number.isFinite(startedAt) ? startedAt : Date.now());
    state.sessionBusy = true;
    syncLiveActivity();
    // The turn starting means the agent has everything sent before it.
    markUserMessagesRead();
    const session = state.sessions.find((candidate) => state.activeSessionId
      ? candidate.id === state.activeSessionId : candidate.path === state.activeSessionPath);
    if (session && !session.turnRunning) {
      session.turnRunning = true;
      session.running = true;
      renderSessions();
      // The row is already marked, so the list refresh will see no change to report.
      scheduleRunningRefresh();
    }
  }
  if (payload.type === "agent_end") {
    refreshBudgetNotice();
    askAidlcVersion();
    clearThinkingBubble();
    finalizeAssistantBubble();
    if (state.scheduledTurn && state.scheduledAssistantText.trim()) appendMessage("assistant", visibleAssistantText(state.scheduledAssistantText));
    state.scheduledAssistantText = "";
    state.assistantRawText = "";
    state.scheduledTurn = false;
    setStatus("Connected", true);
    state.sessionBusy = false;
    syncLiveActivity();
    activityProgressed();
    if (state.lastTurnStartedAt) {
      const finishedAt = Date.parse(payload.timestamp || "");
      finishTurnTimer(Number.isFinite(finishedAt) ? finishedAt : Date.now());
      maybeNotifyTurnComplete().catch((error) => console.warn("Notification failed", error));
    }
  }
  if (payload.type === "sessionInfoChanged" && payload.name) syncChatTitleFromSessions(payload.name);
  if (handleInvalidation(payload)) return;
  if (payload.type === "messages") {
    // Read-only Claude transcript synchronized from another node: re-render in
    // place, following if the reader was at the bottom, anchoring if not.
    const segments = payload.segments || state.conversationSegments;
    logTranscriptChanges(state.activeConversationId || state.activeSessionId, payload.messages, "synchronized update");
    const resumeFromTop = rerenderChatTranscript(payload.messages, segments, state.conversationStartedAt);
    restoreConversationTimer(payload.messages, state.lastTurnStartedAt);
    syncLiveActivity();
    if (state.followChat) requestPinChat();
    else restoreChatScrollTop(resumeFromTop);
    activityProgressed();
    return;
  }
  if (payload.type === "sessionFileChanged") {
    console.info("Conversation transcript changed on disk; reconnecting", { engine: state.engine });
    // The session file changed on disk after synchronization. Reconnect so the
    // server loads the updated conversation; "ready" re-renders the messages.
    openSession(state.activeSessionPath, elements.sessionTitle.textContent || "Conversation", true);
    return;
  }
  if (payload.type === "error") {
    if (state.pendingQuickNoteConversion?.waitingForSettings) state.pendingQuickNoteConversion = null;
    resetQueuedForceStart();
    if (elements.toolsDialog.open && state.toolsLoading) {
      state.toolsLoading = false;
      renderToolsDialog();
    }
    // A command refused because a turn is running, the model is not available, the queued message is another person's or changed since the page showed it, or Guardian withheld the message, is expected, and so is a relay out of reach, a sign-in the provider refused or a used-up usage limit: a warning, not an error report.
    if (payload.warning) { toast(payload.error, 5_000, "warning"); return; }
    void reconcileTranscriptConflict(payload.error, {
      projectId: state.activeProjectId, engine: state.engine, sessionId: state.activeSessionId,
    }).then((handled) => { if (!handled) toast.error(payload.error); });
  }
}

const deferredOnInactive = {
  sessions: false,
  worktrees: false,
  crossProject: false,
  projects: false,
  pins: false,
  recents: false,
};

function scheduleAgentRunPoll() {
  if (state.agentRunPollTimer) clearTimeout(state.agentRunPollTimer);
  state.agentRunPollTimer = null;
  if (!pageActive()) return;
  const hasActiveRun = state.sessions.some((session) =>
    session.running || session.backgroundRunning || session.reviewState === "running"
    || session.agentRuns?.some((run) => ["queued", "running"].includes(run.status)));
  if (!state.activeProjectId || !hasActiveRun) return;
  state.agentRunPollTimer = setTimeout(() => {
    state.agentRunPollTimer = null;
    if (!pageActive()) return;
    refreshSessionsQuietly({ poll: true });
  }, 2000);
}

/** Server "something changed" notices and the loader each one re-runs. Both sockets share it. */
const INVALIDATION_HANDLERS = {
  automationsChanged: () => {
    window.dispatchEvent(new CustomEvent("automations-changed"));
    if (state.activeProjectId && pageActive()) loadHiddenCronTasks(state.activeProjectId).catch((error) => console.warn("Could not load scheduled task visibility", error));
  },
  sessionsChanged: (payload) => {
    // A notice that names the projects it concerns (`projectIds`: those of them this page shows) leaves this project's
    // list alone when it is not among them. A notice that names none may concern any project.
    const named = Array.isArray(payload.projectIds) ? payload.projectIds : null;
    if (!pageActive()) {
      if (!named || named.includes(state.activeProjectId)) {
        deferredOnInactive.sessions = true;
        deferredOnInactive.worktrees = true;
      }
      if (!payload.projectId || payload.projectId !== state.activeProjectId) deferredOnInactive.crossProject = true;
      return;
    }
    if (!named || named.includes(state.activeProjectId)) {
      refreshSessionsOnNotice();
      // A worktree that arrived by sync has no notice of its own; the list refresh picks it up.
      refreshWorktreesSoon();
    }
    // The two scans below list every project, and a running conversation sends a notice
    // about its own project every second. That project's list refresh reruns them itself
    // when its running or review set changes, so only other notices start them here.
    if (payload.projectId && payload.projectId === state.activeProjectId) return;
    schedulePendingReviewsRefresh();
    scheduleRunningRefresh();
  },
  // A cleanup, another machine or a delete removed conversations: the Inbox reads its Earlier list again at once.
  conversationsRemoved: () => window.dispatchEvent(new CustomEvent("conversations-removed")),
  browserSessionsChanged: () => document.dispatchEvent(new Event("browserSessionsChanged")),
  takebackRequested: (payload) => document.dispatchEvent(new CustomEvent("takeback-requested", { detail: payload })),
  takebackClosed: (payload) => document.dispatchEvent(new CustomEvent("takeback-closed", { detail: payload.id })),
  guardianReviewsChanged: (payload) => {
    if (payload.projectId === state.activeProjectId) {
      if (pageActive()) refreshSessionsQuietly();
      else deferredOnInactive.sessions = true;
    }
    document.dispatchEvent(new CustomEvent("guardian-elsewhere", { detail: payload }));
  },
  instructionsChanged: () => document.dispatchEvent(new Event("instructions-changed")),
  projectsChanged: () => {
    if (pageActive()) refreshProjectsQuietly();
    else deferredOnInactive.projects = true;
  },
  pinsChanged: () => {
    if (pageActive()) loadPins().catch((error) => console.warn(error));
    else deferredOnInactive.pins = true;
  },
  controlCenterChanged: () => window.dispatchEvent(new CustomEvent("control-center-changed")),
  awsCostsChanged: (payload) => window.dispatchEvent(new CustomEvent("aws-costs-changed", { detail: payload.projectId })),
  awsCostAlert: (payload) => { showCostAlert(payload); window.dispatchEvent(new CustomEvent("aws-cost-alert")); },
  recentsChanged: () => {
    if (pageActive()) loadRecentSessions().catch((error) => console.warn(error));
    else deferredOnInactive.recents = true;
  },
  worktreesChanged: () => {
    if (pageActive()) loadWorktrees().catch((error) => console.warn(error));
    else deferredOnInactive.worktrees = true;
  },
  profileChanged: () => reloadTravellingPreferences().catch((error) => console.warn(error)),
  claudeProfileReadiness: (payload) => document.dispatchEvent(new CustomEvent("claude-profile-readiness", { detail: payload })),
};

/** Runs the loader for an invalidation notice; false when the payload is not one. */
function handleInvalidation(payload) {
  if (!Object.hasOwn(INVALIDATION_HANDLERS, payload.type)) return false;
  INVALIDATION_HANDLERS[payload.type](payload);
  return true;
}

let sessionsRefreshPending = false;
let sessionsRefreshPromise;
/** The version of the list last read for a project, which the two-second poll sends back. */
let listedRevision = null;

/** `poll` is the two-second check while something runs: when nothing changed, the server
    says so instead of building the list again, and the list on screen stays as it is. */
/** A running conversation sends a notice about its project every second; the open list follows at most every 1.5 s (paced.js). */
const refreshSessionsOnNotice = paced(() => { void refreshSessionsQuietly(); }, 1_500);

export async function refreshSessionsQuietly(options) {
  const poll = options?.poll === true;
  const projectId = state.activeProjectId;
  if (!projectId) return;
  if (state.sessionsRefreshing) { sessionsRefreshPending = true; return sessionsRefreshPromise; }
  sessionsRefreshPending = false;
  state.sessionsRefreshing = true;
  sessionsRefreshPromise = refreshSessionSnapshot(projectId, poll);
  return sessionsRefreshPromise;
}

async function refreshSessionSnapshot(projectId, poll = false) {
  const previousStates = new Map(state.sessions.map((session) => [session.path, session.reviewState]));
  const previouslyRunning = new Set(state.sessions.filter((session) => session.running).map((session) => session.path));
  const reviewablePaths = () => reviewableSessions().map((session) => session.path).sort().join("\n");
  const previouslyReviewable = reviewablePaths();
  try {
    const askedAt = performance.now();
    const since = poll && listedRevision?.projectId === projectId && state.sessionsProjectId === projectId
      ? `?since=${encodeURIComponent(listedRevision.revision)}` : "";
    const body = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions${since}`);
    // The active project can change mid-request; a late response must not
    // overwrite the newly selected project's conversations.
    if (state.activeProjectId !== projectId) return;
    if (body.unchanged) return;
    listedRevision = body.revision ? { projectId, revision: body.revision } : null;
    const sessions = withPendingSessionChanges(projectId, body.sessions, askedAt);
    // "Only conversations I'm in" (Settings → Notifications) keeps other people's conversations quiet.
    const newlyNeedsReview = sessions.some((session) => session.reviewState === "needs_review" && previousStates.get(session.path) !== "needs_review" && (!state.notifyOnlyMine || !isOthers(session)));
    state.sessions = sessions;
    state.sessionsProjectId = projectId;
    if (sessions.some((session) => session.cronTaskId && !state.knownCronTaskIds.has(session.cronTaskId))) {
      try { await loadHiddenCronTasks(projectId); }
      catch (error) { console.warn("Could not load scheduled task visibility", error); }
      if (state.activeProjectId !== projectId) return;
    }
    const nowRunning = state.sessions.filter((session) => session.running).map((session) => session.path);
    if (nowRunning.length !== previouslyRunning.size || nowRunning.some((path) => !previouslyRunning.has(path))) scheduleRunningRefresh();
    if (reviewablePaths() !== previouslyReviewable) schedulePendingReviewsRefresh();
    const activeSession = state.sessions.find((session) => session.id === state.activeSessionId || session.path === state.activeSessionPath);
    // The list can arrive after the conversation opened, so the header takes the
    // list's name as soon as it exists rather than keeping its harness fallback.
    if (activeSession && !state.pendingSessionTitle) elements.sessionTitle.textContent = sessionDisplayTitle(activeSession);
    if (newlyNeedsReview) playCompletionSound().catch((error) => console.warn("Completion sound failed", error));
    const activeNode = state.sessionNodes.find((node) => node.id === state.activeNodeId);
    const activeSessionExists = state.sessions.some((session) => state.activeSessionId ? session.id === state.activeSessionId : session.path === state.activeSessionPath);
    // Missing from the list is not enough to leave a conversation: one that has only run the
    // automatic start command is hidden there, and a socket that merely dropped is reconnecting.
    if (activeNode?.local && state.activeSessionPath && !state.harnesses.some(({ newSessionPath }) => newSessionPath === state.activeSessionPath) && !socketOpen() && refusedCloses > 0 && !activeSessionExists) {
      closeSocket();
      clearChat();
      clearAttachments();
      state.activeSessionPath = null;
      state.activeSessionId = null;
      if (state.preferencesLoaded) savePreferencesInBackground({ activeSessionPath: null, activeSessionId: null });
      elements.sessionTitle.textContent = "Select a conversation";
      setComposerEnabled(false);
      // Only the person leaves the control center (Esc twice, or its close button); a list refresh does not.
      if (currentMobileView() !== "control") setMobileView(conversationListView());
    }
    renderSessions();
  } catch (error) {
    console.warn(error);
  } finally {
    state.sessionsRefreshing = false;
    scheduleAgentRunPoll();
    if (sessionsRefreshPending) await refreshSessionsQuietly();
  }
}

// ---- Project watch socket (live conversation refresh) ----
// A lightweight per-project WebSocket subscription. The server watches the Pi
// and Claude session directories on disk, so conversations synchronized from peers
// (via file sync) show up here without reopening the app.

export function closeWatchSocket() {
  if (state.watchReconnectTimer) clearTimeout(state.watchReconnectTimer);
  state.watchReconnectTimer = null;
  if (state.watchPingTimer) clearInterval(state.watchPingTimer);
  state.watchPingTimer = null;
  const socket = state.watchSocket;
  state.watchSocket = null;
  state.watchProjectId = null;
  if (socket) socket.close();
  elements.chatsLiveDot.hidden = true;
}

export function ensureWatchSocket() {
  if (!state.activeProjectId) {
    closeWatchSocket();
    return;
  }
  // The subscription is bound to one project at connect time. Keeping a socket
  // that still watches the project we left costs the conversation list every live update.
  const live = state.watchSocket && (state.watchSocket.readyState === WebSocket.OPEN || state.watchSocket.readyState === WebSocket.CONNECTING);
  if (live && state.watchProjectId === state.activeProjectId) return;
  closeWatchSocket();

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${protocol}//${location.host}/ws`);
  url.searchParams.set("projectId", state.activeProjectId);
  url.searchParams.set("sessionPath", "watch");

  const socket = new WebSocket(url.toString());
  state.watchSocket = socket;
  state.watchProjectId = state.activeProjectId;
  socket.addEventListener("open", () => {
    if (state.watchSocket !== socket) return;
    window.dispatchEvent(new Event("joint-bob-server-answered"));
    elements.chatsLiveDot.hidden = false;
    document.dispatchEvent(new Event("takeback-watch-connected"));
    // Invalidations have no replay log. Every new subscription needs a snapshot,
    // including the gap between the initial HTTP load and subscribing.
    refreshSessionsQuietly();
    schedulePendingReviewsRefresh();
    scheduleRunningRefresh();
    loadPins().catch((error) => console.warn(error));
    loadRecentSessions().catch((error) => console.warn(error));
    state.watchPingTimer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
    }, 25000);
  });
  socket.addEventListener("message", (event) => {
    if (state.watchSocket !== socket) return;
    window.dispatchEvent(new Event("joint-bob-server-answered"));
    let invalidation;
    try {
      invalidation = JSON.parse(event.data);
    } catch (error) {
      // A message cut short by a breaking connection: a new subscription starts from a fresh snapshot.
      console.warn("Watch socket message unreadable; reconnecting", { error: error.message });
      closeWatchSocket();
      ensureWatchSocket();
      return;
    }
    handleInvalidation(invalidation);
  });
  socket.addEventListener("close", () => {
    if (state.watchSocket !== socket) return;
    if (state.watchPingTimer) clearInterval(state.watchPingTimer);
    state.watchPingTimer = null;
    elements.chatsLiveDot.hidden = true;
    state.watchReconnectTimer = setTimeout(() => {
      state.watchReconnectTimer = null;
      ensureWatchSocket();
    }, 3000);
  });
}

onPageWake(() => {
  const hadDeferred = Object.values(deferredOnInactive).some(Boolean);
  if (deferredOnInactive.projects) refreshProjectsQuietly();
  if (deferredOnInactive.worktrees && state.activeProjectId) loadWorktrees().catch((error) => console.warn(error));
  if (deferredOnInactive.recents) loadRecentSessions().catch((error) => console.warn(error));
  if (deferredOnInactive.sessions) refreshSessionsQuietly();
  if (deferredOnInactive.pins) loadPins().catch((error) => console.warn(error));
  if (deferredOnInactive.crossProject) {
    schedulePendingReviewsRefresh();
    scheduleRunningRefresh();
  }
  for (const key of Object.keys(deferredOnInactive)) deferredOnInactive[key] = false;
  if (!hadDeferred) scheduleAgentRunPoll();
});

// Resume the WebSocket after the phone UI returns to the foreground, after a
// back/forward cache restore, or when the network comes back online. Without
// this the connection stays "dropped" until the user sends a follow-up message.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  resumeConnection(false, "tab became visible");
  ensureWatchSocket();
  refreshSessionsQuietly();
  loadPins().catch((error) => console.warn(error));
  schedulePendingReviewsRefresh();
  scheduleRunningRefresh();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    resumeConnection(true, "page restored from the back/forward cache");
    ensureWatchSocket();
    refreshSessionsQuietly();
  }
});
window.addEventListener("online", () => {
  resumeConnection(true, "network came back online");
  ensureWatchSocket();
});
window.addEventListener("focus", () => resumeConnection(false, "window focused"));
