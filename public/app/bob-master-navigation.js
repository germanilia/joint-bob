// Desktop links only navigate. Resolve names after sign-in, using the same identity and access checks as the page.
import { api } from "./api.js";
import { openConversation } from "./control-center.js";
import { openTeamPicker, TAB_DEFS } from "./control-team.js";
import { showControlView } from "./control-views.js";
import { elements } from "./elements.js";
import { setMobileView } from "./layout.js";
import { navDestinations } from "./nav-destinations.js";
import { isNodeAdmin } from "./node-admin.js";
import { selectProject } from "./project-selection.js";
import { openRecentSessions } from "./recents.js";
import { openPendingReviews } from "./reviews.js";
import { openRunningConversationsDialog } from "./running.js";
import { openSettings } from "./settings.js";
import { chooseOption, toast } from "./shell.js";
import { openSpotlight } from "./spotlight.js";
import { state } from "./state.js";

const key = text => text.trim().toLowerCase().replace(/\s+/g, " ");
const sameDay = (date, day) => new Date(date).toDateString() === day.toDateString();

// Speech writes a name the way it sounds: "dock live" for Dak-Live, "easy bob" for Ezbob.
const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const sound = text => letters(text).replace(/ph|v/g, "f").replace(/[ckq]+/g, "k").replace(/z/g, "s")
  .replace(/(?!^)[aeiouyhw]/g, "").replace(/(.)\1+/g, "$1");

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}

// The projects a spoken name means: the same letters, else the same sound, else names that start with it.
// When none does, every project is listed with the closest sound first.
function heard(projects, name) {
  for (const same of [
    item => letters(item.title) === letters(name),
    item => sound(item.title) === sound(name),
    item => letters(item.title).startsWith(letters(name)),
  ]) {
    const named = projects.filter(same);
    if (named.length) return { named };
  }
  const far = item => distance(sound(item.title), sound(name)) / Math.max(sound(item.title).length, sound(name).length);
  return { named: [], closest: [...projects].sort((a, b) => far(a) - far(b)) };
}

async function choose(title, entries, message = "") {
  if (!entries.length) return toast(message || "No matches in this account.");
  const selection = await chooseOption({
    eyebrow: "Bob Master", title, message, confirmLabel: "Open",
    options: entries.map(({ label, hint }, index) => ({ value: String(index), label, hint })),
  });
  if (selection !== null && state.authenticated) return entries[Number(selection)].run();
}

function control(id) {
  setMobileView("control");
  showControlView(id);
}

function places() {
  const list = navDestinations().filter(item => item.id !== "bob");
  for (const tab of document.querySelectorAll("#controlTabs [data-view]")) {
    const id = tab.dataset.view;
    const existing = list.find(item => item.id === id);
    if (existing) {
      existing.run = () => control(id);
      continue;
    }
    const label = id === "live" ? "Control center" : tab.firstChild.textContent.trim();
    list.push({ label, run: () => control(id) });
  }
  list.push(
    { label: "Recent conversations", run: openRecentSessions },
    { label: "Running conversations", run: openRunningConversationsDialog },
    { label: "Pending reviews", run: openPendingReviews },
    { label: "Search", run: () => openSpotlight("") },
    { label: "Teams", run: () => openTeamPicker() },
    ...TAB_DEFS.map(([id, title]) => ({ label: "Team " + title, run: () => openTeamPicker("", id) })),
  );
  for (const tab of elements.settingsTabs) {
    if (tab.hidden || (!isNodeAdmin() && tab.hasAttribute("data-admin-only"))) continue;
    const title = tab.querySelector(".settings-tab-label").textContent.trim();
    list.push({ label: title + " settings", section: title, run: () => openSettings(tab.dataset.settingsTab) });
  }
  return list;
}

async function settings(query) {
  await openSettings();
  if (!query || !elements.settingsDialog.open) return;
  const input = elements.settingsSearchInput;
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

// A project name is looked up at once, so the desktop app hears how it ended. Other searches read every conversation.
async function workspace(kind, query, recent, acknowledge) {
  const params = new URLSearchParams({ kind, q: query });
  const day = kind === "project" && /^I worked on (today|yesterday)$/i.exec(query);
  if (day) {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    if (key(day[1]) === "yesterday") from.setDate(from.getDate() - 1);
    const until = new Date(from);
    until.setDate(from.getDate() + 1);
    params.delete("q");
    params.set("activeFrom", from.getTime());
    params.set("activeUntil", until.getTime());
  }
  const spoken = kind === "project" && query && !day && !recent;
  if (spoken) params.set("q", "");
  if (kind !== "project" || day) acknowledge();
  const { results } = await api("/api/search?" + params);
  let items = results.filter(item => item.kind === kind);
  if (recent) items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  let exact = day ? [] : items.filter(item => item.title.trim().toLowerCase() === query.trim().toLowerCase());
  let message = "";
  if (spoken) {
    const { named, closest } = heard(items, query);
    exact = named;
    items = closest ?? named;
    if (closest) message = `No project is called “${query}”. The closest names come first.`;
  } else if (exact.length) items = exact;
  const entries = items.map(item => ({
    label: item.title, hint: [item.subtitle, item.updatedAt && new Date(item.updatedAt).toLocaleString()].filter(Boolean).join(" · "),
    run: async () => {
      if (kind === "conversation") return openConversation({ ...item, path: item.sessionPath });
      window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: "projects" } }));
      await selectProject(item.projectId);
    },
  }));
  const opens = items.length === 1 && exact.length && state.authenticated;
  if (kind === "project" && !day) acknowledge(opens ? "opened" : message || !items.length ? "none" : "choices");
  if (opens) return entries[0].run();
  return choose(recent ? "Most recent matches first" : "Choose a " + kind, entries, message);
}

function team(query) {
  const learned = /^what (?:the )?(.+?) team (?:has )?learned$/i.exec(query);
  if (learned) return openTeamPicker(learned[1], "memory");
  const name = query.replace(/^teams? ?/i, "").replace(/ team$/i, "");
  for (const [id, title] of TAB_DEFS) {
    const labels = [key(title), id];
    if (id === "assistants") labels.push("members", "work");
    if (id === "memory") labels.push("knowledge");
    for (const label of labels) {
      if (key(name) === label) return openTeamPicker("", id);
      if (key(name).endsWith(" " + label)) return openTeamPicker(name.slice(0, -label.length - 1).replace(/ team$/i, ""), id);
    }
  }
  return openTeamPicker(name);
}

async function activity(query) {
  const columns = new Set();
  if (/running|active|in progress/.test(query)) columns.add("running");
  if (/waiting(?! for (?:my )?review)|need|attention|blocked/.test(query)) columns.add("needs-you");
  if (/review/.test(query)) columns.add("review");
  if (/snooz/.test(query)) columns.add("snoozed");
  const { cards } = await api("/api/control-center/board");
  const labels = { running: "Running", "needs-you": "Needs you", review: "To review", snoozed: "Snoozed" };
  const entries = cards.filter(card => !columns.size || columns.has(card.column)).map(card => ({
    label: card.title, hint: [labels[card.column], card.projectName, card.activity].filter(Boolean).join(" · "),
    run: () => openConversation(card),
  }));
  return choose("Current activity", entries, entries.length ? "" : "No matching conversations on the board.");
}

async function automations(query) {
  const { rows, errors } = await api("/api/control-center/automations");
  const failed = /fail|error/.test(query);
  const today = /\btoday\b/.test(query);
  const entries = [];
  for (const row of rows) {
    if (/scheduled (tasks|runs)/.test(query) && row.kind !== "schedule") continue;
    if (/webhook/.test(query) && row.kind !== "webhook") continue;
    const failure = row.recentIssues?.find(issue => issue.status === "failed" && (!today || sameDay(issue.at, new Date())));
    const lastFailed = row.last.state === "failed" && (!today || sameDay(row.last.at, new Date()));
    if (failed ? !lastFailed && !failure : today && !sameDay(row.last.at, new Date())) continue;
    const at = failed && !lastFailed ? failure.at : row.last.at;
    const status = failed && !lastFailed ? "Failed earlier · latest " + row.last.state : row.last.state;
    entries.push({
      label: row.name, hint: [row.projectName, status, at && new Date(at).toLocaleString()].filter(Boolean).join(" · "),
      run: () => control("automations"),
    });
  }
  const partial = errors.length ? " Some sources could not be reached." : "";
  return choose("Recent automation results", entries, (entries.length ? "Open the Automations page to inspect runs." : "No matching recent runs.") + partial);
}

// acknowledge tells the desktop app the request arrived; a project lookup adds how it ended.
export async function openMasterDestination(value, acknowledge = () => {}) {
  if (!state.authenticated) return;
  const query = key(value);
  const list = places();
  const destination = list.filter(item => key(item.label) === query);
  const when = /^(?:which|what) (?:of )?(?:my )?projects? (?:was|were) active (today|yesterday)$/.exec(query);
  const lookup = /^(?:(most recent|latest|last|recent) )?(project|conversation|chat)s?(?: (?:called |named |about |for )?(.+))?$/i.exec(value);
  const asksActivity = /^(?:what|which|who|how many|activity|status|needs|waiting|to review|snoozed|conversations (?:waiting|needing|to review|running))/.test(query) &&
      /\b(running|active|waiting|needs?|attention|review|snoozed|blocked|activity|status)\b/.test(query);
  if (destination.length === 1 || !(when || (lookup && !asksActivity))) acknowledge();
  if (/^(map|navigation|all destinations|features|help)$/.test(query)) return choose("Explore Joint Bob", list);
  if (destination.length === 1) return destination[0].run();
  if (when) return workspace("project", "I worked on " + when[1], true, acknowledge);
  if (!lookup && /^(?:teams?\b|what .+ team learned$)| team(?: |$)/.test(query)) return team(value);
  if (!lookup && /^(?:(?:how|where) (?:can|do) i (?:find|change|set)|settings?(?: for)?) | settings$/.test(query)) {
    return settings(value.replace(/^(?:(?:how|where) (?:can|do) i (?:find|change|set)|settings?(?: for)?) (?:my |the )?| settings$/gi, ""));
  }
  if (/\b(automations?|scheduled tasks?|scheduled runs?|webhooks?|schedules?)\b/.test(query) && !lookup) {
    if (/fail|status|today|results|errors/.test(query)) return automations(query);
    return control("automations");
  }
  if (asksActivity) return activity(query);
  if (lookup) return workspace(key(lookup[2]) === "project" ? "project" : "conversation", lookup[3] || "", Boolean(lookup[1]), acknowledge);
  const section = list.find(item => item.section && key(item.section) === query);
  if (section) return section.run();
  // Unknown requests show the same search and Ask Bob draft as a typed query. Never run the top action.
  openSpotlight(value);
}

export async function openDesktopStep(step, acknowledge) {
  if (!state.authenticated || !isNodeAdmin() || step.kind !== "bob") return;
  if (step.target !== "navigate") acknowledge();
  switch (step.target) {
    case "navigate": return openMasterDestination(step.value, acknowledge);
    case "home": return openMasterDestination("Home");
    case "control-center": return setMobileView("control");
    case "running-conversations": return openRunningConversationsDialog();
    case "bob-master-settings": return openSettings("bob-master");
    case "new-conversation": {
      const { startGlobalConversation } = await import("./new-session.js");
      return startGlobalConversation();
    }
  }
}
