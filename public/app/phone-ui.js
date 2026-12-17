// The phone (≤ 700 px, body.focus-ui): Home, the bottom tabs and the New button. Bob is in the details menu. Home is the projects view with the
// workspace column on Inbox (the desktop's own choice, workspace.js): a greeting with what waits, the search that also
// asks Bob, then the same three groups as the desktop's left column. Costs is in every screen's ⋯ sheet.
// Spec: "Layout › Phone" in docs/superpowers/specs/2026-11-10-ui-redo-paper-design.md. Styles: public/phone.css.

import { openAppearance } from "./appearance.js";
import { openTeamPicker } from "./control-team.js";
import { currentControlView } from "./control-views.js";
import { currentMobileView, setMobileView } from "./layout.js";
import { releaseLabel } from "./release-version.js";
import { openSpotlight } from "./spotlight.js";
import { toast } from "./shell.js";
import { state } from "./state.js";
import { mobileFocusViewport } from "./focus-project-controls.js";

const byId = (id) => document.getElementById(id);
releaseLabel.then((label) => {
  const version = document.createElement("small");
  version.textContent = label;
  byId("phoneHomeTop").querySelector(".ph-mark").after(version);
});
const body = document.body;
const tabs = byId("phoneTabs");
const tabsHome = document.createComment("The phone's tabs live here outside Settings");
const settingsDialog = byId("settingsDialog");
let counts = null;
let openSettingsPage = null;

/* ---------- the greeting ---------- */

function greetingWord(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

function displayName() {
  const name = (state.username || "").trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "";
}

function syncGreeting() {
  const name = displayName();
  byId("phoneGreeting").textContent = name ? `${greetingWord()}, ${name}` : greetingWord();
  byId("phoneAvatar").textContent = name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("") || "·";
  const line = byId("phoneCounts");
  line.classList.toggle("loading", !counts);
  if (!counts) { line.textContent = ""; return; }
  // Everything that needs the person is counted, their own and the automations' (workspace.js lists them apart).
  const total = (id) => (counts[id] ?? 0) + (counts[`automations-${id}`] ?? 0);
  const need = total("needs-you");
  const needs = document.createElement(need ? "b" : "span");
  needs.textContent = `${need} need${need === 1 ? "s" : ""} you`;
  line.replaceChildren(needs, ` · ${total("running")} running · ${total("review")} to review`);
  const badge = byId("phoneInboxBadge");
  badge.hidden = !need;
  badge.textContent = need ? String(need) : "";
}

window.addEventListener("workspace-groups-counted", (event) => { counts = event.detail; syncGreeting(); });
window.addEventListener("running-refreshed", syncGreeting);
// The greeting follows the time of day while the app stays open.
setInterval(syncGreeting, 10 * 60_000);

/* ---------- search: the workspace search, which also asks Bob ---------- */

const search = byId("phoneSearchInput");
search.addEventListener("click", () => openSpotlight(""));

/* ---------- the tabs ---------- */

function activeTab() {
  if (settingsDialog.open) return "settings";
  const view = currentMobileView();
  if (view === "control") {
    if (body.classList.contains("team-context-active")) return "teams";
    return currentControlView() === "automations" ? "automations" : "";
  }
  if (view === "sessions") return "projects";
  if (view === "chat") return state.chatFromProject ? "projects" : "inbox";
  if (view === "projects") return body.classList.contains("ws-column-inbox") ? "inbox" : "projects";
  return "";
}

function syncTabs() {
  const active = activeTab();
  for (const button of tabs.querySelectorAll("[data-tab]")) {
    const on = button.dataset.tab === active;
    button.classList.toggle("on", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  body.classList.toggle("ph-home-view", active === "inbox");
}

function go(tab) {
  if (tab === "settings") {
    if (!settingsDialog.open) openSettingsPage?.().catch((error) => toast.error(error.message));
    return;
  }
  // Leaving Settings saves what waits, as its own back button does.
  if (settingsDialog.open) byId("cancelSettingsButton").click();
  if (tab === "automations") { byId("workspaceAutomationsButton").click(); return; }
  if (tab === "teams") { openTeamPicker().catch((error) => toast.error(error.message)); return; }
  window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: tab } }));
  if (currentMobileView() !== "projects") setMobileView("projects");
  syncTabs();
}

for (const button of tabs.querySelectorAll("[data-tab]")) button.addEventListener("click", () => go(button.dataset.tab));

/** Settings is a page over the app, so on the phone it carries the tabs too. */
function syncSettingsTabs() {
  const inside = settingsDialog.open && mobileFocusViewport.matches;
  if (inside && tabs.parentElement !== settingsDialog) {
    if (!tabsHome.isConnected) tabs.before(tabsHome);
    settingsDialog.append(tabs);
  } else if (!inside && tabsHome.isConnected) {
    tabsHome.replaceWith(tabs);
  }
  syncTabs();
}
new MutationObserver(syncSettingsTabs).observe(settingsDialog, { attributes: true, attributeFilter: ["open"] });

/* ---------- Back from a conversation goes to the Inbox, unless it was opened from a project's own list ---------- */

byId("sessionList").addEventListener("click", () => { state.chatFromProject = mobileFocusViewport.matches; }, true);

window.addEventListener("app-view-changed", () => {
  if (["projects", "control"].includes(currentMobileView())) state.chatFromProject = false;
  syncTabs();
});
window.addEventListener("workspace-column-changed", syncTabs);
window.addEventListener("team-context-changed", syncTabs);
window.addEventListener("control-view-changed", syncTabs);

function trackPhoneKeyboard() {
  const viewport = window.visualViewport;
  let fullWidth = innerWidth;
  let fullHeight = viewport?.height ?? innerHeight;

  (viewport ?? window).addEventListener("resize", () => {
    if (viewport && viewport.scale !== 1) return;
    const height = viewport?.height ?? innerHeight;
    const editing = document.activeElement.matches(":read-write");
    if (!editing || innerWidth !== fullWidth || height > fullHeight) {
      fullWidth = innerWidth;
      fullHeight = height;
    }
    // Android can dismiss the keyboard without blurring the field. Use the
    // viewport height, allowing for the smaller changes from browser chrome.
    body.classList.toggle("phone-keyboard-open", fullHeight - height > 100);
  });
}

/* ---------- start ---------- */

export function initializePhoneUi({ openSettings }) {
  // The Settings tab opens the same page as everywhere else.
  openSettingsPage = openSettings;
  byId("phoneThemeButton").addEventListener("click", () => openAppearance());
  byId("phoneAvatar").addEventListener("click", () => openSettings("account").catch((error) => toast.error(error.message)));
  mobileFocusViewport.addEventListener("change", syncSettingsTabs);
  trackPhoneKeyboard();
  syncGreeting();
  syncTabs();
}
