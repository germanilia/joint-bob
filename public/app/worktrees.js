import { api } from "./api.js";
import { isNodeAdmin } from "./node-admin.js";
import { elements } from "./elements.js";
import { menuIcon } from "./icons.js";
import { openRowMenu } from "./row-menu.js";
import { renderSessions } from "./session-list.js";
import { PROJECT_COLORS } from "./session-rows.js";
import { confirmAction, toast } from "./shell.js";
import { state } from "./state.js";

let editing = null;
let loadGeneration = 0;
const cleanupAfter = new Map();
/** Worktrees being deleted leave the list at once; a listing fetched meanwhile must not bring them back. */
const deletingWorktreeIds = new Set();

export function worktreeDeleting(worktreeId) {
  return deletingWorktreeIds.has(worktreeId);
}

function worktreesUrl(projectId, suffix = "") {
  return `/api/projects/${encodeURIComponent(projectId)}/worktrees${suffix}`;
}

const NOTICE_REFRESH_MS = 15_000;
let lastLoadAt = 0;
let noticeRefresh = null;

/**
 * For conversation notices: a worktree that arrived by file sync has no notice of its own, so
 * they refresh the worktrees too. They come several times a minute while anything runs, and each
 * listing reads every worktree folder (28 a minute at 2 s each on the homeserver, 2026-11-22), so
 * they refresh at most once per interval. Meanwhile the conversation rows name a new worktree.
 */
export function refreshWorktreesSoon() {
  if (noticeRefresh) return;
  noticeRefresh = setTimeout(() => {
    noticeRefresh = null;
    loadWorktrees().catch((error) => console.warn(error));
  }, Math.max(0, lastLoadAt + NOTICE_REFRESH_MS - Date.now()));
}

export async function loadWorktrees() {
  const projectId = state.activeProjectId;
  if (!projectId) return;
  lastLoadAt = Date.now();
  const generation = ++loadGeneration;
  // Listing must stay fast even when checking finished worktrees takes seconds.
  const { worktrees: listed } = await api(worktreesUrl(projectId));
  if (generation !== loadGeneration || state.activeProjectId !== projectId) return;
  const worktrees = listed.filter((worktree) => !deletingWorktreeIds.has(worktree.id));
  const changed = JSON.stringify(worktrees) !== JSON.stringify(state.worktrees);
  state.worktrees = worktrees;
  if (changed) renderSessions();
  cleanupFinishedWorktrees(projectId);
}

function cleanupFinishedWorktrees(projectId) {
  // Session notices can arrive every few seconds. Do not rescan a whole project
  // on each notice, or pile up requests while a scan is already running.
  if (Date.now() < (cleanupAfter.get(projectId) || 0)) return;
  cleanupAfter.set(projectId, Infinity);
  void api(worktreesUrl(projectId, "/cleanup"), { method: "POST", body: "{}", background: true })
    .then(async ({ deletedWorktreeIds, retainedWorktrees }) => {
      if (state.activeProjectId !== projectId) return;
      state.worktreeCleanupReasons = retainedWorktrees;
      renderSessions();
      if (deletedWorktreeIds.length) await loadWorktrees();
    })
    .catch((error) => console.warn("Could not clean up finished worktrees", error))
    .finally(() => cleanupAfter.set(projectId, Date.now() + 60_000));
}

function numberedName(base, worktrees) {
  const taken = new Set(worktrees.map((worktree) => worktree.name.toLowerCase()));
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) name = `${base} ${suffix}`;
  return name;
}

/** Creates a worktree of the open project named after a conversation, numbering the name when it is taken.
    Sends a client-chosen id, so a retry after a lost response adopts the worktree the first attempt created
    instead of failing with "already exists". Flaky connections retry a few times before giving up. */
export async function createConversationWorktree(projectId, title) {
  const base = title.replace(/\s+/g, " ").trim().slice(0, 74) || "Conversation";
  const id = crypto.randomUUID();
  let name = numberedName(base, state.worktrees);
  for (let attempt = 1; ; attempt += 1) {
    try {
      // A taken name (409) is handled below by renumbering, so it is neither shown nor reported.
      const { worktree } = await api(worktreesUrl(projectId), { method: "POST", body: JSON.stringify({ id, name, color: nextColor() }), quietStatuses: [409] });
      await loadWorktrees();
      return worktree;
    } catch (error) {
      if (attempt >= 4) throw error;
      if (error.status === 409) {
        // Our list missed a worktree holding this name. If it is ours (an older server replaying our id
        // as a conflict), adopt it; otherwise renumber from the server's list and try again.
        const { worktrees } = await api(worktreesUrl(projectId));
        const replayed = worktrees.find((worktree) => worktree.id === id);
        if (replayed) { await loadWorktrees(); return replayed; }
        name = numberedName(base, worktrees);
        continue;
      }
      if (error.status >= 400) throw error; // The server answered: the same request cannot succeed.
      // No response reached us: the id makes repeating the request safe once the connection recovers.
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

/** The badge that marks a conversation running inside a worktree, in that worktree's colour. */
export function worktreeBadge(worktree) {
  const badge = document.createElement("em");
  badge.className = "session-worktree-badge";
  badge.dataset.testid = "session-worktree-badge";
  badge.dataset.worktreeColor = worktree.color;
  badge.title = `Runs in worktree: ${worktree.name}`;
  const name = document.createElement("span");
  name.className = "worktree-badge-name";
  name.textContent = worktree.name;
  badge.append(worktreeGlyph(), name);
  return badge;
}

function worktreeGlyph() {
  const svg = menuIcon("merge");
  svg.classList.add("worktree-glyph");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

/** Worktree tools above the flat conversation list. */
export function worktreesHeading(worktreesOpen) {
  const heading = document.createElement("div");
  heading.className = "worktree-subsection-title";
  heading.dataset.testid = "worktree-subsection";
  const label = document.createElement("span");
  label.textContent = "Conversations";
  const review = document.createElement("button");
  review.type = "button";
  review.className = "ghost worktree-reference-button";
  review.dataset.testid = "context-references-open-button";
  review.title = "Start a conversation with references to several worktrees or conversations";
  review.textContent = "Review together";
  review.addEventListener("click", async () => {
    try {
      const { openContextReferencesDialog } = await import("./context-references.js");
      openContextReferencesDialog();
    } catch (error) {
      toast.error(error.message);
    }
  });
  const add = document.createElement("button");
  add.type = "button";
  add.className = "ghost worktree-add-button";
  add.dataset.testid = "worktree-create-button";
  add.title = "New worktree: a synced copy of this project's code for isolated work";
  add.textContent = "+ Worktree";
  add.addEventListener("click", () => openWorktreeDialog(null));
  heading.append(label, review, add);
  if (state.worktrees.length) heading.append(otherWorktreesSection(state.worktrees, worktreesOpen));
  return heading;
}

/** Worktree management stays folded away, separate from the flat conversation rows. */
function otherWorktreesSection(worktrees, expanded) {
  const section = document.createElement("details");
  section.className = "other-worktrees";
  section.dataset.testid = "other-worktrees";
  section.dataset.projectId = state.activeProjectId;
  section.open = expanded;
  const summary = document.createElement("summary");
  summary.dataset.testid = "other-worktrees-toggle";
  summary.textContent = `Worktrees ${worktrees.length}`;
  const counts = new Map();
  for (const session of state.sessions) {
    if (session.worktree) counts.set(session.worktree.id, (counts.get(session.worktree.id) || 0) + 1);
  }
  summary.title = "Merge, rename or delete this project's worktrees";
  section.append(summary);
  if (isNodeAdmin()) {
    const cleanup = document.createElement("button");
    cleanup.type = "button";
    cleanup.className = "ghost compact";
    cleanup.textContent = "Workspace cleanup";
    cleanup.addEventListener("click", () => import("./settings.js").then(({ openSettings }) => openSettings("workspace-cleanup")).catch((error) => toast.error(error.message)));
    section.append(cleanup);
  }
  section.append(...worktrees.map((worktree) => worktreeSectionHeader(worktree, counts.get(worktree.id) || 0)));
  return section;
}

/** One management row. It never hides or reorders conversations. */
function worktreeSectionHeader(worktree, count) {
  const header = document.createElement("div");
  header.className = "worktree-section-header";
  header.dataset.worktreeColor = worktree.color;
  header.dataset.testid = "worktree-section";
  header.dataset.worktreeId = worktree.id;
  const label = document.createElement("span");
  label.className = "worktree-section-label";
  const name = document.createElement("span");
  name.className = "worktree-section-name";
  name.textContent = worktree.name;
  const total = document.createElement("span");
  total.className = "worktree-section-count";
  total.dataset.testid = "worktree-section-count";
  total.textContent = String(count);
  total.title = `${count} conversations`;
  label.append(worktreeGlyph(), name, total);
  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "ghost icon-button worktree-section-menu";
  menu.dataset.testid = "worktree-menu-button";
  menu.setAttribute("aria-label", `Actions for worktree ${worktree.name}`);
  menu.setAttribute("aria-haspopup", "true");
  menu.textContent = "⋮";
  menu.addEventListener("click", (event) => {
    event.stopPropagation();
    openRowMenu(menu, worktreeMenuItems(worktree), `[data-worktree-id="${CSS.escape(worktree.id)}"] [data-testid="worktree-menu-button"]`, worktree.name);
  });
  // Its files have not reached this machine: every menu action needs them here.
  if (worktree.syncing) {
    const note = document.createElement("span");
    note.className = "worktree-cleanup-note";
    note.dataset.testid = "worktree-syncing-note";
    note.textContent = "Its files are still syncing to this machine. Until they arrive, manage it from the machine that created it.";
    header.append(label, note);
    return header;
  }
  header.append(label, menu);
  const reason = state.worktreeCleanupReasons[worktree.id];
  if (reason) {
    const note = document.createElement("span");
    note.className = "worktree-cleanup-note";
    note.dataset.testid = "worktree-cleanup-note";
    note.textContent = reason.replace(/^Worktree kept:/, "Kept:");
    header.append(note);
  }
  return header;
}

function worktreeMenuItems(worktree) {
  return [
    { label: "New conversation here", icon: "chat", testid: "worktree-menu-new-conversation", onSelect: () => startConversationInWorktree(worktree).catch((error) => toast.error(error.message)) },
    { label: "Merge to project", icon: "merge", testid: "worktree-menu-merge", onSelect: () => mergeWorktree(worktree).catch((error) => toast.error(error.message)) },
    { label: "Rename or recolour", icon: "pencil", testid: "worktree-menu-edit", onSelect: () => openWorktreeDialog(worktree) },
    { label: "Delete worktree", icon: "trash", danger: true, testid: "worktree-menu-delete", onSelect: () => deleteWorktree(worktree).catch((error) => toast.error(error.message)) },
  ];
}

async function startConversationInWorktree(worktree) {
  const { startNewConversationIn } = await import("./new-session.js");
  await startNewConversationIn(worktree.id);
}

async function mergeWorktree(worktree) {
  const confirmed = await confirmAction({
    eyebrow: "Worktree",
    title: `Merge ${worktree.name} into the project?`,
    message: "Changes made in the worktree since it was created or last merged are written into the project folder. If the same file changed in both places, nothing is written and the conflicting files are listed.",
    confirmLabel: "Merge to project",
  });
  if (!confirmed) return;
  const result = await api(worktreesUrl(state.activeProjectId, `/${encodeURIComponent(worktree.id)}/merge`), { method: "POST", body: "{}" });
  if (!result.merged) {
    const files = result.conflicts.map((conflict) => conflict.path);
    toast.error(`Not merged: ${files.length} file${files.length === 1 ? "" : "s"} changed in both the worktree and the project (${files.slice(0, 4).join(", ")}${files.length > 4 ? ", …" : ""}). Make them agree, then merge again.`);
    return;
  }
  const changes = result.applied + result.deleted;
  toast(changes ? `Merged ${worktree.name}: ${result.applied} file${result.applied === 1 ? "" : "s"} written, ${result.deleted} deleted.` : `${worktree.name} has no changes to merge.`);
  await loadWorktrees();
}

async function deleteWorktree(worktree) {
  const conversations = state.sessions.filter((session) => session.worktree?.id === worktree.id).length;
  const confirmed = await confirmAction({
    eyebrow: "Worktree",
    title: `Delete ${worktree.name}?`,
    message: `The worktree folder is removed on every node that shares this project. Unmerged changes in it are lost.${conversations ? ` Its ${conversations} conversation${conversations === 1 ? " stays" : "s stay"} in the list as history.` : ""}`,
    confirmLabel: "Delete worktree",
    destructive: true,
  });
  if (!confirmed) return;
  const projectId = state.activeProjectId;
  deletingWorktreeIds.add(worktree.id);
  state.worktrees = state.worktrees.filter((candidate) => candidate.id !== worktree.id);
  renderSessions();
  try {
    await api(worktreesUrl(projectId, `/${encodeURIComponent(worktree.id)}`), { method: "DELETE" });
  } catch (error) {
    deletingWorktreeIds.delete(worktree.id);
    void loadWorktrees().catch((loadError) => console.warn(loadError));
    throw new Error(`Could not delete ${worktree.name}: ${error.message}`);
  }
  try { await loadWorktrees(); }
  finally { deletingWorktreeIds.delete(worktree.id); }
}

function renderWorktreeSwatches(selected) {
  const container = elements.worktreeColorSwatches;
  container.replaceChildren(...PROJECT_COLORS.map((color) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = `color-swatch${selected === color ? " selected" : ""}`;
    swatch.dataset.testid = "worktree-color-swatch";
    swatch.dataset.colorValue = color;
    swatch.dataset.color = color;
    swatch.setAttribute("role", "radio");
    swatch.setAttribute("aria-checked", String(selected === color));
    swatch.setAttribute("aria-label", color);
    swatch.title = color;
    swatch.addEventListener("click", () => renderWorktreeSwatches(color));
    return swatch;
  }));
}

// Vivid hues first: a worktree must stand out in the list, and slate reads as no colour.
const DEFAULT_ORDER = ["teal", "violet", "amber", "blue", "magenta", "green", "red", "slate"];

function nextColor() {
  const used = new Set(state.worktrees.map((worktree) => worktree.color));
  return DEFAULT_ORDER.find((color) => PROJECT_COLORS.includes(color) && !used.has(color)) || DEFAULT_ORDER[state.worktrees.length % DEFAULT_ORDER.length];
}

export function openWorktreeDialog(worktree) {
  if (!state.activeProjectId) return;
  editing = worktree;
  elements.worktreeDialogTitle.textContent = worktree ? `Edit ${worktree.name}` : "New worktree";
  elements.saveWorktreeButton.textContent = worktree ? "Save worktree" : "Create worktree";
  elements.worktreeNameInput.value = worktree?.name || "";
  renderWorktreeSwatches(worktree?.color || nextColor());
  elements.worktreeDialog.showModal();
  elements.worktreeNameInput.focus();
}

elements.cancelWorktreeButton.addEventListener("click", () => elements.worktreeDialog.close());
elements.worktreeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const projectId = state.activeProjectId;
  const name = elements.worktreeNameInput.value.trim();
  const color = elements.worktreeColorSwatches.querySelector(".color-swatch.selected")?.dataset.colorValue;
  if (!projectId || !name) return;
  const button = elements.saveWorktreeButton;
  if (button.disabled) return;
  button.disabled = true;
  const original = button.textContent;
  if (!editing) button.textContent = "Copying project…";
  try {
    if (editing) {
      await api(worktreesUrl(projectId, `/${encodeURIComponent(editing.id)}`), { method: "PATCH", body: JSON.stringify({ name, color }) });
    } else {
      await api(worktreesUrl(projectId), { method: "POST", body: JSON.stringify({ name, color }) });
    }
    elements.worktreeDialog.close();
    await loadWorktrees();
    // An explicitly created empty worktree should be visible immediately.
    if (!editing && state.activeProjectId === projectId) elements.sessionList.querySelector(".other-worktrees")?.setAttribute("open", "");
  } catch (error) {
    toast.error(error.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

