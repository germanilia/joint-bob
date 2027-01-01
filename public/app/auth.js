import { DEFAULT_KEYMAP, normalizeKeymap } from "../keymap.js";
import { setShortcutKeymap } from "./shortcuts.js";
import { applyAdminVisibility, showAdminTransferOffer, showTerminalNoticeOnce } from "./node-admin.js";
import { api, savePreferences, savePreferencesInBackground } from "./api.js";
import { clearAttachments } from "./attachments.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { setComposerEnabled } from "./chat-controls.js";
import { clearChat } from "./chat-transcript.js";
import { elements } from "./elements.js";
import { applyFocusUi } from "./focus-ui.js";
import { setMobileView, setSidebarCollapsed } from "./layout.js";
import { clearMfaSecrets } from "./mfa.js";
import { renderProjects } from "./project-list.js";
import { renderQuickNotes } from "./quick-notes.js";
import { loadProjects, startProjectSyncPolling } from "./project-selection.js";
import { renderSessions } from "./session-list.js";
import { showWhatsNew, syncSettingsAccess } from "./settings.js";
import { syncNotifyButton, toast, updateInstallButton } from "./shell.js";
import { syncShortcutHints } from "./shortcut-hints.js";
import { closeSocket, closeWatchSocket } from "./socket.js";
import { BOOT_MINIMUM_MS, BOOT_REQUEST_TIMEOUT_MS, bootStartedAt, LEGACY_PREFERENCE_KEYS, shared, state } from "./state.js";
import { loadWorkspaces } from "./workspaces.js";
import { watchVisitorProfile } from "./roaming.js";
import { forgetBoardSnapshots } from "./board-snapshot.js";

// A short-lived password proof, held only in memory. It never authorizes app requests.
let mfaChallenge = "";
let mfaSetup = false;

async function migrateLegacyPreferences(preferences) {
  if (preferences.legacyMigrated) return preferences;
  let legacy;
  try {
    legacy = Object.fromEntries(LEGACY_PREFERENCE_KEYS.map((key) => [key, localStorage.getItem(key) ?? sessionStorage.getItem(key)]));
  } catch (error) {
    await savePreferences({ legacyMigrated: true });
    throw error;
  }

  const partial = { legacyMigrated: true };
  if (["light", "dark"].includes(legacy.piWebTheme)) partial.theme = legacy.piWebTheme;
  if (["1", "true", "0", "false"].includes(legacy.piWebNotifications)) partial.notificationsEnabled = ["1", "true"].includes(legacy.piWebNotifications);
  if (["1", "true", "0", "false"].includes(legacy.piWebInstallDismissed)) partial.installDismissed = ["1", "true"].includes(legacy.piWebInstallDismissed);
  if (["projects", "sessions", "chat"].includes(legacy.piWebActiveView)) partial.mobileView = legacy.piWebActiveView;
  if (legacy.piWebActiveProjectId?.trim() && legacy.piWebActiveProjectId.length <= 120) partial.activeProjectId = legacy.piWebActiveProjectId;
  if (legacy.piWebActiveSessionPath?.trim() && legacy.piWebActiveSessionPath.length <= 2000) partial.activeSessionPath = legacy.piWebActiveSessionPath;

  const migrated = await savePreferences(partial);
  for (const key of LEGACY_PREFERENCE_KEYS) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
  return migrated;
}

function loginError(message = "") {
  elements.loginError.hidden = !message;
  elements.loginError.textContent = message;
}

function showLogin() {
  if (state.initialAction === "bob-master-login" && !document.getElementById("masterSignInGuide")) {
    const guide = document.createElement("strong");
    guide.id = "masterSignInGuide";
    guide.className = "eyebrow";
    guide.textContent = "Bob Master is paused. Sign in here, then choose Resume in Bob Master.";
    elements.loginMessage.after(guide);
  }
  if (!elements.loginDialog.open) elements.loginDialog.showModal();
}

export function showSignedOut() {
  // A late 401 from a request sent before sign-out must not wipe what the person is typing into the sign-in form.
  if (!state.authenticated && elements.loginDialog.open) return;
  applyAuthStatus({ authenticated: false, setupRequired: false });
  elements.loginPasswordInput.value = "";
  elements.newPasswordInput.value = "";
  loginError();
  clearMfaSecrets();
  if (state.projectSyncTimer) clearInterval(state.projectSyncTimer);
  state.projectSyncTimer = null;
  state.authenticated = false;
  state.preferencesLoaded = false;
  state.username = "";
  state.accountId = "";
  state.csrfToken = "";
  state.mustChangePassword = false;
  state.activeProjectId = null;
  state.activeSessionPath = null;
  state.activeSessionId = null;
  state.projects = [];
  state.sessions = [];
  state.sessionsProjectId = null;
  state.keptSessionLists.clear();
  // Nothing of this person's conversations stays in the browser once they are signed out.
  forgetBoardSnapshots();
  state.quickNotes = [];
  state.pendingQuickNoteConversion = null;
  closeSocket();
  closeWatchSocket();
  clearChat();
  clearAttachments();
  setComposerEnabled(false);
  elements.sessionTitle.textContent = "Select a conversation";
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  renderProjects();
  renderSessions();
  renderQuickNotes();
  setMobileView("projects");
  showLogin();
}

export function revealApplication() {
  if (!document.body.classList.contains("booting") || shared.bootRevealTimer) return;
  const delay = Math.max(0, BOOT_MINIMUM_MS - (performance.now() - bootStartedAt));
  if (delay) {
    shared.bootRevealTimer = setTimeout(() => {
      shared.bootRevealTimer = null;
      document.body.classList.remove("booting");
    }, delay);
    return;
  }
  document.body.classList.remove("booting");
}

/** The app opens on Bob (the control center) on a wide screen and on the Inbox on the phone. A link to a conversation or project opens that
    instead, and the key set to "last" reopens the view the person left. */
const START_VIEW_KEY = "joint-bob-start-view";
function startingView(preferences) {
  // The Teams page opens straight on its teams; the Inbox is not shown on the way.
  if (state.teamsPage) return "control";
  const linked = state.initialSessionId || state.initialSessionPath || state.initialProjectId;
  if (!linked && localStorage.getItem(START_VIEW_KEY) !== "last") {
    // The phone opens on the Inbox, which is its home; wider screens open on Bob.
    if (!matchMedia("(max-width: 700px)").matches) return "control";
    window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: "inbox" } }));
    return "projects";
  }
  return preferences.mobileView === "board" ? (state.activeProjectId ? "sessions" : "projects") : preferences.mobileView;
}

function applyAuthStatus(status) {
  mfaChallenge = "";
  mfaSetup = false;
  document.querySelector("#loginMfaSetupKey").value = "";
  document.querySelector("#loginMfaRecoveryCodes").value = "";
  document.querySelector("#loginMfaSetupLabel").hidden = true;
  document.querySelector("#loginMfaRecoveryLabel").hidden = true;
  elements.loginMfaCodeInput.value = "";
  elements.loginMfaCodeInput.required = false;
  elements.loginMfaCodeLabel.hidden = true;
  elements.loginBackButton.hidden = true;
  elements.loginUsernameLabel.hidden = false;
  elements.loginUsernameInput.required = true;
  state.authenticated = status.authenticated;
  if (state.authenticated && !status.mustChangePassword && !status.needsEmail) {
    document.getElementById("masterSignInGuide")?.remove();
    if (state.initialAction === "bob-master-login") state.initialAction = null;
  }
  if (!state.authenticated) connectMasterWindow();
  state.username = status.username || "";
  state.accountId = status.accountId || "";
  state.email = status.email || "";
  state.role = status.role || null;
  state.needsEmail = status.authenticated === true && status.needsEmail === true;
  // A replicated user has only the conversations feature, so settings-only tabs are hidden.
  state.isRemoteLogin = status.isRemoteLogin === true;
  applyAdminVisibility();
  syncSettingsAccess();
  state.setupRequired = status.setupRequired === true;
  state.mustChangePassword = status.mustChangePassword === true;
  state.csrfToken = status.csrfToken || "";
  elements.loginPasswordLabel.hidden = state.setupRequired;
  elements.loginPasswordInput.required = !state.setupRequired;
  elements.newPasswordLabel.hidden = !(state.mustChangePassword || state.setupRequired);
  elements.newPasswordInput.required = state.mustChangePassword || state.setupRequired;
  elements.loginSubmitButton.textContent = state.setupRequired ? "Create administrator" : state.mustChangePassword ? "Change password" : "Sign in";
  elements.loginMessage.textContent = state.setupRequired ? "Create this node's administrator. You'll be its admin." : state.mustChangePassword ? "Change the generated initial password before using this node." : "Sign in to this node.";
  elements.loginUsernameText.textContent = state.setupRequired ? "Username" : "Username or email";
  // A machine being set up can join its owner's other machines in the same step.
  document.querySelector("#loginMachineLinkLabel").hidden = !state.setupRequired;
  const askEmail = state.setupRequired || (state.needsEmail && !state.mustChangePassword);
  elements.loginEmailLabel.hidden = !askEmail;
  elements.loginEmailInput.required = askEmail;
  if (state.needsEmail && !state.mustChangePassword) {
    elements.loginUsernameLabel.hidden = true;
    elements.loginUsernameInput.required = false;
    elements.loginPasswordLabel.hidden = true;
    elements.loginPasswordInput.required = false;
    elements.loginSubmitButton.textContent = "Save email";
    elements.loginMessage.textContent = "Add your email. It's how people see you on every node.";
  }
}

let announceAuthKnown;
/**
 * Resolves once this node has said who is signed in. Until then `state.role` is empty, and a screen that draws
 * its admin-only parts from it draws them wrong for the whole visit: Settings opened by a key or a script while the
 * app was still starting showed Harnesses without its path fields.
 */
export const authKnown = new Promise((resolve) => { announceAuthKnown = resolve; });

export async function initializeApplication() {
  const status = await api("/api/auth/status", { signal: AbortSignal.timeout(BOOT_REQUEST_TIMEOUT_MS) });
  applyAuthStatus(status);
  announceAuthKnown();
  if (!status.authenticated) {
    revealApplication();
    showLogin();
    return;
  }
  if (status.mustChangePassword || state.needsEmail) {
    revealApplication();
    showLogin();
    return;
  }
  // The app can be used while this loads: what the person opened meanwhile stays open.
  let personActed = false;
  const acted = () => { personActed = true; };
  for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, acted, { capture: true, once: true });
  let [preferences, pins, recents] = await Promise.all([
    api("/api/preferences", { signal: AbortSignal.timeout(BOOT_REQUEST_TIMEOUT_MS) }),
    api("/api/pins", { signal: AbortSignal.timeout(BOOT_REQUEST_TIMEOUT_MS) }),
    api("/api/recents", { signal: AbortSignal.timeout(BOOT_REQUEST_TIMEOUT_MS) }),
  ]);
  preferences = await migrateLegacyPreferences(preferences);
  const { applyTerminalDockPreference } = await import("./terminal.js");
  applyTerminalDockPreference(preferences.terminalDock);
  state.preferencesLoaded = false;
  state.installDismissed = preferences.installDismissed;
  state.notificationsEnabled = preferences.notificationsEnabled;
  state.completionSound = preferences.completionSound;
  state.notifyOnlyMine = preferences.notifyOnlyMine;
  state.activeProjectId = preferences.activeProjectId;
  state.activeSessionPath = preferences.activeSessionPath;
  state.activeSessionId = preferences.activeSessionId;
  state.activeNodeId = preferences.activeNodeId;
  state.pinnedProjectIds = preferences.pinnedProjectIds || [];
  state.pinnedSessionPaths = preferences.pinnedSessionPaths || [];
  state.conversationLastRead = preferences.conversationLastRead || {};
  state.projectConversationVisibility = preferences.projectConversationVisibility || {};
  state.gitReviewer = preferences.gitReviewer;
  state.replicatedPinnedProjectIds = pins.projectIds || [];
  state.pinnedConversations = pins.conversations || [];
  state.recentSessions = recents.recentSessions || [];
  setSidebarCollapsed(Boolean(preferences.projectsPanelCollapsed));
  applyFocusUi();
  syncNotifyButton();
  updateInstallButton();
  // The node normalizes on the way out; normalizing again costs nothing and keeps a
  // stale shape (or an older node) from reaching the dispatcher unvalidated.
  state.keymap = normalizeKeymap(preferences.canvasKeymap || DEFAULT_KEYMAP);
  state.controlCenter = preferences.controlCenter;
  syncShortcutHints();
  setShortcutKeymap(state.keymap);
  if (!personActed) setMobileView(startingView(preferences));
  revealApplication();
  // Home and the Inbox can draw the board kept from the last visit now (workspace.js), before the projects are read.
  window.dispatchEvent(new CustomEvent("app-preferences-applied"));
  void watchVisitorProfile();
  await loadWorkspaces();
  await loadProjects();
  for (const type of ["pointerdown", "keydown"]) document.removeEventListener(type, acted, { capture: true });
  if (!personActed && !state.initialSessionId && !state.initialSessionPath) setMobileView(startingView(preferences));
  state.preferencesLoaded = true;
  window.dispatchEvent(new CustomEvent("app-signed-in"));
  void showWhatsNew(preferences.lastSeenVersion).catch((error) => console.warn("Could not load the changelog", error));
  if (state.initialProjectId || state.initialSessionPath) {
    savePreferencesInBackground({ activeProjectId: state.activeProjectId, activeSessionPath: state.activeSessionPath, activeSessionId: state.activeSessionId });
  }
  if (state.authenticated) startProjectSyncPolling();
  connectMasterWindow();
  if (state.authenticated) void showTerminalNoticeOnce();
  if (state.authenticated) void showAdminTransferOffer();
  const hasDeepLinkAction = Boolean(
    state.masterDestination
    || state.initialAction
    || state.initialAwsCosts
    || state.initialTeamId
    || state.initialSessionId
    || state.initialSessionPath
    || state.initialProjectId
    || state.teamsPage,
  );
  if (state.authenticated && state.masterDestination) {
    const destination = state.masterDestination;
    state.masterDestination = null;
    void import("./bob-master-navigation.js")
      .then(({ openMasterDestination }) => openMasterDestination(destination))
      .catch(error => toast.error(error.message));
  }
  if (state.initialAction === "new-conversation") {
    state.initialAction = null;
    const { startGlobalConversation } = await import("./new-session.js");
    await startGlobalConversation();
  }
  // The app icon's "Control center" shortcut (public/manifest.webmanifest).
  if (state.initialAction === "control-center") {
    state.initialAction = null;
    setMobileView("control");
  }
  if (state.initialAction === "running-conversations") {
    state.initialAction = null;
    const { openRunningConversationsDialog } = await import("./running.js");
    await openRunningConversationsDialog();
  }
  if (state.initialAction === "bob-master-settings") {
    state.initialAction = null;
    const { openSettings } = await import("./settings.js");
    await openSettings("bob-master");
  }
  if (state.initialAwsCosts) {
    const tab = state.initialAwsCosts;
    state.initialAwsCosts = null;
    await openProjectCosts(state.initialProjectId, tab);
  }
  // Direct team deep link (/?team=<id>&tab=live|assistants|memory|settings or /team/<id>).
  if (state.initialTeamId) {
    const teamId = state.initialTeamId;
    const tab = state.initialTeamTab || "live";
    state.initialTeamId = null;
    state.initialTeamTab = null;
    setMobileView("control");
    window.dispatchEvent(new CustomEvent("open-team-workspace", { detail: { teamId, tab } }));
  }
  if (state.authenticated && !hasDeepLinkAction) {
    void import("./onboarding.js")
      .then(({ maybeOpenOnboardingOnBoot }) => maybeOpenOnboardingOnBoot())
      .catch((error) => console.warn("Could not check onboarding status", error));
  }
}

async function submitLogin(event) {
  event.preventDefault();
  loginError();
  elements.loginSubmitButton.disabled = true;
  elements.loginBackButton.disabled = true;
  try {
    if (state.setupRequired) {
      const response = await api("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({ username: elements.loginUsernameInput.value.trim(), email: elements.loginEmailInput.value.trim(), password: elements.newPasswordInput.value }),
      });
      const machineLink = document.querySelector("#loginMachineLinkInput").value.trim();
      applyAuthStatus({ authenticated: true, setupRequired: false, ...response });
      elements.newPasswordInput.value = "";
      document.querySelector("#loginMachineLinkInput").value = "";
      elements.loginDialog.close();
      await initializeApplication();
      if (machineLink) void import("./machine-link.js").then(({ startWithMachineLink }) => startWithMachineLink(machineLink)).catch((error) => console.warn("Could not use the machine link", error));
      return;
    }
    if (state.needsEmail && !state.mustChangePassword) {
      await api("/api/auth/email", { method: "PUT", body: JSON.stringify({ email: elements.loginEmailInput.value.trim() }) });
      state.needsEmail = false;
      elements.loginEmailInput.value = "";
      elements.loginDialog.close();
      await initializeApplication();
      return;
    }
    if (state.mustChangePassword) {
      const changed = await api("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({
          currentPassword: elements.loginPasswordInput.value,
          newPassword: elements.newPasswordInput.value,
        }),
      });
      void changed;
      state.mustChangePassword = false;
      elements.newPasswordInput.value = "";
      elements.loginDialog.close();
      await initializeApplication();
      return;
    }
    if (document.querySelector("#loginMfaRecoveryLabel").hidden === false) {
      applyAuthStatus({ authenticated: true, setupRequired: false });
      elements.loginDialog.close();
      await initializeApplication();
      return;
    }
    const response = mfaChallenge
      ? await api(mfaSetup ? "/api/auth/login/mfa/confirm" : "/api/auth/login/mfa", { method: "POST", body: JSON.stringify({ challenge: mfaChallenge, code: elements.loginMfaCodeInput.value.trim() }) })
      : await api("/api/auth/login", { method: "POST", body: JSON.stringify({ username: elements.loginUsernameInput.value.trim(), password: elements.loginPasswordInput.value }) });
    if (response.mfaRequired) {
      if (response.mfaSetupRequired) {
        const setup = await api("/api/auth/login/mfa/setup", { method: "POST", body: JSON.stringify({ challenge: response.challenge }) });
        document.querySelector("#loginMfaSetupKey").value = setup.secret;
        document.querySelector("#loginMfaSetupLabel").hidden = false;
        mfaSetup = true;
      }
      mfaChallenge = response.challenge;
      elements.loginPasswordInput.value = "";
      elements.loginPasswordInput.required = false;
      elements.loginPasswordLabel.hidden = true;
      elements.loginUsernameInput.required = false;
      elements.loginUsernameLabel.hidden = true;
      elements.loginMfaCodeLabel.hidden = false;
      elements.loginMfaCodeInput.required = true;
      elements.loginBackButton.hidden = false;
      elements.loginMessage.textContent = mfaSetup
        ? "Add this key to an offline authenticator (6 digits, 30 seconds, SHA-1), then enter its code. Setup expires after 5 minutes."
        : response.remoteMfa
        ? response.offlineMfa
          ? "Use the same authenticator you set up at home. Authenticator codes work even when home is offline; recovery codes need home online. Sign-in expires after 5 minutes."
          : "Use your home node's authenticator or an unused recovery code. MFA has not synced here yet, so home must be online. Sign-in expires after 5 minutes."
        : "Enter a fresh 6-digit authenticator code or an unused recovery code. Sign-in expires after 5 minutes.";
      elements.loginSubmitButton.textContent = mfaSetup ? "Enable MFA and sign in" : "Verify and sign in";
      elements.loginMfaCodeInput.focus();
      return;
    }
    if (response.recoveryCodes) {
      mfaChallenge = "";
      mfaSetup = false;
      document.querySelector("#loginMfaSetupKey").value = "";
      document.querySelector("#loginMfaSetupLabel").hidden = true;
      elements.loginMfaCodeInput.value = "";
      elements.loginMfaCodeLabel.hidden = true;
      elements.loginMfaCodeInput.required = false;
      elements.loginBackButton.hidden = true;
      document.querySelector("#loginMfaRecoveryCodes").value = response.recoveryCodes.join("\n");
      document.querySelector("#loginMfaRecoveryLabel").hidden = false;
      elements.loginMessage.textContent = "MFA enabled. Save these recovery codes before continuing.";
      elements.loginSubmitButton.textContent = "I saved these codes";
      return;
    }
    applyAuthStatus({ authenticated: true, setupRequired: false, ...response });
    if (state.mustChangePassword) return;
    elements.loginPasswordInput.value = "";
    elements.loginDialog.close();
    await initializeApplication();
  } catch (error) {
    loginError(error.message);
  } finally {
    elements.loginSubmitButton.disabled = false;
    elements.loginBackButton.disabled = false;
  }
}

elements.loginDialog.addEventListener("close", () => {
  document.querySelector("#loginMfaSetupKey").value = "";
  document.querySelector("#loginMfaRecoveryCodes").value = "";
});
elements.loginBackButton.addEventListener("click", () => {
  applyAuthStatus({ authenticated: false, setupRequired: false });
  loginError();
  elements.loginPasswordInput.focus();
});
elements.loginForm.addEventListener("submit", submitLogin);

// Only a visible, signed-in page can accept a desktop command. The server checks the
// connection is local and revalidates the administrator session for each delivery.
let masterWindow;
function connectMasterWindow() {
  if (!state.authenticated || !state.preferencesLoaded || state.role !== "admin" || document.hidden) {
    masterWindow?.close();
    masterWindow = null;
    return;
  }
  if (masterWindow || !navigator.platform.startsWith("Mac") || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return;
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host +
    "/ws?mode=bob-master" + (standalone ? "&standalone=1" : ""));
  masterWindow = socket;
  socket.onclose = event => {
    if (masterWindow !== socket) return;
    masterWindow = null;
    if (event.code !== 1008) setTimeout(connectMasterWindow, 2500);
  };
  socket.onmessage = async event => {
    if (event.data === "ready") return;
    const { id, step } = JSON.parse(event.data);
    try {
      const { openDesktopStep } = await import("./bob-master-navigation.js");
      if (socket !== masterWindow || socket.readyState !== WebSocket.OPEN) return;
      if (document.hidden || !state.authenticated || state.role !== "admin") {
        socket.send("hidden:" + id);
        return;
      }
      await openDesktopStep(step, outcome => socket.send(outcome ? id + ":" + outcome : id));
    } catch (error) { toast.error(error.message); }
  };
}
document.addEventListener("visibilitychange", connectMasterWindow);
window.addEventListener("focus", () => {
  if (masterWindow?.readyState === WebSocket.OPEN) masterWindow.send("focus");
});
