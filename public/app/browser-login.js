import { api, NO_RESPONSE } from "./api.js";
import { createBrowserViewer } from "./browser-viewer.js";
import { onPageWake, pageActive } from "./paced.js";
import { createBrowserLoginCard } from "./browser-login-card.js";
import { elements } from "./elements.js";
import { sessionDisplayTitle } from "./layout.js";
import { confirmAction, toast } from "./shell.js";
import { state } from "./state.js";

const dismissed = new Set(), announced = new Set();
const DISMISSAL_PREFIX = "joint-bob.browser-login-dismissed:";
const ANNOUNCEMENT_PREFIX = "joint-bob.browser-login-announced:";
// Only notice state is saved, never login completion or browser control.
// Request IDs keep a later sign-in visible, even for the same profile and session.
function isDismissed(key) {
  if (dismissed.has(key)) return true;
  try { return localStorage.getItem(DISMISSAL_PREFIX + key) === "1"; }
  catch { return false; }
}
function dismissRequest(key) {
  dismissed.add(key);
  try { localStorage.setItem(DISMISSAL_PREFIX + key, "1"); }
  catch { /* Storage may be unavailable; still dismiss for this page. */ }
}
function isAnnounced(key) {
  if (announced.has(key)) return true;
  try { return localStorage.getItem(ANNOUNCEMENT_PREFIX + key) === "1"; }
  catch { return false; }
}
function markAnnounced(key) {
  announced.add(key);
  try { localStorage.setItem(ANNOUNCEMENT_PREFIX + key, "1"); }
  catch { /* Storage may be unavailable; still announce only once for this page. */ }
}
let popup = null, discovering = false, discoverAgain = false, discoveryOutage = false, timer = null;
// Every open page asked for the browser list every two seconds, and each answer asks every
// browser machine in turn. While no browser is running anywhere there is no sign-in to find,
// so the page then asks four times a minute. A browser that starts announces itself
// (browserSessionsChanged), and the busy pace returns as soon as one is running. Sign-in requests are not announced, so a
// running browser is still asked after; every two seconds made it 60 lookups a minute across the cluster for two open pages,
// for browsers that sat idle (2026-12-12). A sign-in now shows within five seconds.
const QUIET_POLL_MS = 15000;
const BUSY_POLL_MS = 5000;
let quietUntil = 0;

function identity() {
  const conversationId = state.activeConversationId || state.activeSessionId;
  const appNodeId = state.conversationLock?.nodeId || state.activeNodeId;
  const projectId = state.activeConversationProjectId || state.activeProjectId;
  if (!state.authenticated || !projectId || !state.engine || !conversationId || !appNodeId) return null;
  return { projectId, engine: state.engine, conversationId, appNodeId };
}
// A conversation can move to another app node while its browser remains on the original
// machine. The handoff follows the conversation, not its current execution node.
const identityKey = value => value && JSON.stringify([value.projectId, value.engine, value.conversationId]);
const requestKey = session => `${session.nodeId}:${session.id}:${session.loginRequest.id}`;
const sessionIdentity = session => ({ projectId: session.projectId, engine: session.engine, conversationId: session.conversationId, appNodeId: session.appNodeId });

function close(current, markDismissed = false) {
  if (!current || current.closed) return;
  current.closed = true;
  if (markDismissed) dismissRequest(current.requestKey);
  current.viewer?.dispose();
  document.removeEventListener("keydown", current.escape, true);
  current.host.remove();
  if (popup === current) popup = null;
  if (current.focus?.isConnected && typeof current.focus.focus === "function") current.focus.focus();
  if (markDismissed) toast("Browser remains paused. Reopen this conversation's Browser panel to finish signing in.", 8000);
}

// The sign-in belongs to the conversation that asked for it, so it renders in that
// conversation, directly above its composer, and leaves with it.
function mount(session) {
  const current = {
    requestKey: requestKey(session), requestId: session.loginRequest.id, identityKey: identityKey(sessionIdentity(session)),
    sessionId: session.id, nodeId: session.nodeId, focus: document.activeElement, viewer: null, closed: false, host: null,
  };
  const host = document.createElement("section");
  host.className = "browser-login-inline";
  host.dataset.testid = "browser-login-panel";
  host.setAttribute("aria-label", "Browser sign-in");
  elements.composer.before(host);
  current.host = host;
  popup = current;
  const dismiss = () => close(current, true);
  // A modeless block inside the conversation has to claim Escape on the document.
  current.escape = event => {
    if (event.key !== "Escape") return;
    event.preventDefault(); event.stopImmediatePropagation();
    // Exit full screen before dismissing a sign-in that can be shown inline.
    const expand = host.querySelector('[data-testid="browser-login-expand"]');
    if (host.classList.contains("browser-login-fullscreen") && expand?.offsetParent) { expand.click(); return; }
    dismiss();
  };
  document.addEventListener("keydown", current.escape, true);
  const onSession = next => {
    if (popup !== current || current.closed) return;
    if (!state.authenticated || identityKey(identity()) !== current.identityKey) { close(current, false); return; }
    if (next?.id !== current.sessionId || next?.nodeId !== current.nodeId) return;
    if (next.state !== "running" || !next.loginRequest) {
      dismissed.add(current.requestKey); close(current, false);
    } else if (next.loginRequest.id !== current.requestId) { close(current, false); queueMicrotask(schedule); }
  };
  function showViewer(inlineMfa = false) {
    current.viewer?.dispose();
    host.classList.remove("browser-login-card");
    host.classList.toggle("browser-login-mfa-message", inlineMfa);
    const placeInline = () => inlineMfa ? elements.messages.append(host) : elements.composer.before(host);
    placeInline();
    current.viewer = createBrowserViewer(host, {
      api, identity: sessionIdentity(session), sessionId: session.id, nodeId: session.nodeId,
      confirm: confirmAction, loginMode: true, onClose: dismiss,
      isCurrent: () => state.authenticated && popup === current && !current.closed && identityKey(identity()) === current.identityKey && host.isConnected && !document.hidden,
      onSession,
    });
    // Explicit takeover needs the whole screen, especially above a phone keyboard.
    // Reparent so ancestor containment cannot pin the fixed panel to the chat column.
    const expandButton = host.querySelector('[data-testid="browser-login-expand"]');
    expandButton.addEventListener("click", () => {
      const on = host.classList.toggle("browser-login-fullscreen");
      expandButton.textContent = on ? "Exit full screen" : "Full screen";
      expandButton.setAttribute("aria-pressed", String(on));
      if (on) document.body.append(host);
      else placeInline();
    });
    if (window.innerWidth >= 700) expandButton.style.display = "revert";
    if (inlineMfa) host.scrollIntoView({ block: "end" });
    else expandButton.click();
    const back = document.createElement("button");
    back.type = "button"; back.textContent = "Back to sign-in card"; back.dataset.testid = "browser-login-back-to-card";
    back.addEventListener("click", () => showCard(false)); expandButton.before(back);
    if (!inlineMfa) host.querySelector('[data-testid="browser-login-done"]')?.focus();
  }
  function showCard(autoMfa = true) {
    current.viewer?.dispose();
    host.classList.remove("browser-login-fullscreen", "browser-login-mode", "browser-login-mfa-message");
    elements.composer.before(host);
    current.viewer = createBrowserLoginCard(host, {
      api, session,
      isCurrent: () => state.authenticated && popup === current && !current.closed && identityKey(identity()) === current.identityKey && host.isConnected,
      onSession, onMfa: autoMfa ? () => showViewer(true) : undefined, onTakeover: () => showViewer(), onDismiss: dismiss,
    });
  }
  showCard();
}

async function discover() {
  const currentIdentityKey = identityKey(identity());
  if (popup && (!state.authenticated || popup.identityKey !== currentIdentityKey || !popup.host.isConnected)) close(popup, false);
  // A browser announced while a look is under way may not be in its answer: look once more after it.
  if (discovering) { discoverAgain = true; return; }
  if (popup || !state.authenticated || window.top !== window || document.hidden) return;
  discovering = true;
  try {
    const result = await api("/api/browser/sessions");
    discoveryOutage = false;
    quietUntil = Date.now() + ((result.sessions || []).some(row => row.state === "running") ? BUSY_POLL_MS : QUIET_POLL_MS);
    if (!state.authenticated) return;
    if (identityKey(identity()) !== currentIdentityKey || popup || document.hidden) return;
    const pending = (result.sessions || []).filter(row => row.projectId && row.engine && row.conversationId && row.appNodeId
      && row.state === "running" && row.loginRequest && row.id && row.nodeId && !isDismissed(requestKey(row)));
    const mine = currentIdentityKey && pending.find(row => identityKey(sessionIdentity(row)) === currentIdentityKey);
    if (mine) { mount(mine); return; }
    // Another conversation's sign-in stays there; announce it once instead of taking over this screen.
    for (const row of pending) {
      const key = requestKey(row);
      if (isAnnounced(key)) continue;
      // Ask for this one conversation: the plain project list holds only the newest ones, so an older
      // conversation's sign-in was reported as an error (2.367.28).
      const { sessions: [conversation] } = await api(`/api/projects/${encodeURIComponent(row.projectId)}/sessions?sessionId=${encodeURIComponent(row.conversationId)}`, { quietStatuses: [404] })
        .catch(error => { if (error.status === 404) return { sessions: [] }; throw error; });
      if (!state.authenticated || identityKey(identity()) !== currentIdentityKey || document.hidden) return;
      // A deleted conversation, or one this person cannot see, has nothing to announce here.
      if (!conversation) { markAnnounced(key); continue; }
      const title = sessionDisplayTitle(conversation);
      const notice = toast(`Sign-in needed for ${row.profileLabel || "the browser"} in “${title}”.`, 8000);
      const open = document.createElement("button");
      open.type = "button";
      open.className = "browser-login-open";
      open.dataset.testid = "browser-login-open-conversation";
      open.textContent = "Open conversation";
      open.addEventListener("click", async () => {
        try {
          const { openConversation } = await import("./control-center.js");
          await openConversation({ ...sessionIdentity(row), path: conversation.path, title });
          notice.remove();
        } catch (error) { toast.error(error.message); }
      });
      notice.querySelector(".toast-message").append(open);
      markAnnounced(key);
    }
  } catch (error) {
    // A lost connection already shows the one connection notice (api.js); it is not an error to report.
    if (!discoveryOutage && error.status !== 401 && !error.message.includes(NO_RESPONSE)) toast.error("Could not check for browser sign-in requests. Check your connection.");
    discoveryOutage = true;
  }
  finally {
    discovering = false;
    if (discoverAgain) { discoverAgain = false; void discover(); }
  }
}

function schedule() { void discover(); }
// The poll only starts a look while the page is actively viewed; a browser starting announces itself over the socket.
function poll() { if (pageActive() && !discovering && Date.now() >= quietUntil) schedule(); }
// Selecting another conversation must take its sign-in away immediately, not on the next poll.
// The signal arrives as a DOM event so chat rendering never has to import this module. It is
// announced on every redraw of the chat controls, about once a second while an agent works, and
// each look asks every browser machine (31 a minute on the Mac, 2026-11-22): only another
// conversation needs a look of its own. A browser that starts announces itself.
let lookedFor;
function syncBrowserLogin() {
  const current = identityKey(identity());
  if (popup && current !== popup.identityKey) close(popup, false);
  if (current === lookedFor) return;
  lookedFor = current;
  schedule();
}
document.addEventListener("activeConversationChanged", syncBrowserLogin);
document.addEventListener("browserSessionsChanged", schedule);
window.addEventListener("focus", schedule);
document.addEventListener("visibilitychange", schedule);
const stopWake = onPageWake(schedule);
timer = setInterval(poll, 2000);
window.addEventListener("pagehide", () => {
  clearInterval(timer); timer = null;
  stopWake();
  document.removeEventListener("activeConversationChanged", syncBrowserLogin);
  document.removeEventListener("browserSessionsChanged", schedule);
  window.removeEventListener("focus", schedule);
  document.removeEventListener("visibilitychange", schedule);
  close(popup, false);
}, { once: true });
