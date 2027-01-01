import { api, savePreferencesInBackground } from "./api.js";
import { openAidlcWizard } from "./aidlc.js";
import { openWorkspaceAidlc } from "./aidlc-workspace.js";
import { openProjectCosts } from "./aws-costs-open.js";
import { openAutomationsFor } from "./control-automations.js";
import { teamNameForProject } from "./control-team.js";
import { elements } from "./elements.js";
import { filteredProjects, normalizedQuery } from "./layout.js";
import { loadProjects, refreshProjectsQuietly, selectProject } from "./project-selection.js";
import { pendingReviewCountForProject, renderPendingReviews } from "./reviews.js";
import { runningCountForProject } from "./running.js";
import { openResources } from "./resources.js";
import { openProjectGit } from "./project-git.js";
import { openProjectKnowledge } from "./organize-rules.js";
import { openProjectIssues } from "./project-issues.js";
import { openBudgetDialog, projectBudgetTarget } from "./budget-dialog.js";
import { openDashboardMode } from "./dashboards.js";
import { menuIcon } from "./icons.js";
import { keepListScroll } from "./list-scroll.js";
import { drawChunked } from "./long-scroll.js";
import { openRowMenu, pinButton, refreshRowMenuAnchor } from "./row-menu.js";
import { mobileProjectFilterActions } from "./focus-project-controls.js";
import { openSecretScope } from "./secrets.js";
import { openProjectRename } from "./session-identity.js";
import { isProjectPinned, sortPinnedFirst, togglePinnedProject } from "./session-rows.js";
import { confirmAction, toast } from "./shell.js";
import { closeWatchSocket } from "./socket.js";
import { shared, state } from "./state.js";
import { openProjectPathMapping } from "./workspaces.js";
import { usageBadge } from "./usage-format.js";
import { chosenProjects, createProjectPicker, onProjectFilterChange } from "./project-filter.js";

const projectsPicker = createProjectPicker("projectListProjects", "project-list-projects", () => state.projects.map(({ id, name }) => [id, name]));
document.querySelector("#projectFilterRow").prepend(projectsPicker.root);
onProjectFilterChange(renderProjects);
window.addEventListener("team-project-names-changed", renderProjects);

export function renderProjects() {
  projectsPicker.update();
  // The badges, the menu count and the inbox read the same per-project counts as these rows,
  // so they redraw with them and never show a different number.
  renderPendingReviews();
  keepListScroll(elements.projectList);
  // A background refresh must not leave a menu floating over rows that just moved.
  queueMicrotask(refreshRowMenuAnchor);
  const projects = filteredProjects();
  elements.projectList.replaceChildren();
  if (state.projectsLoading) return;
  // A visitor's own projects at home show only while home answers; nothing stale is kept.
  if (state.liveHome && !state.liveHome.online) {
    const offline = document.createElement("p");
    offline.className = "muted project-live-offline";
    offline.dataset.testid = "project-live-offline";
    offline.textContent = `Your projects at ${state.liveHome.name || "your home node"} are offline. They show again when it's back.`;
    elements.projectList.append(offline);
  }
  const query = normalizedQuery(elements.projectSearchInput.value);
  const groups = groupedProjects(projects, query);
  if (!groups.length || !state.projects.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = state.projects.length ? "No matching projects." : "No projects yet.";
    elements.projectList.append(empty);
  }

  // One continuous list that scrolls (long-scroll.js): each group is there, its rows are drawn as the person scrolls to them.
  const entries = [];
  let activeAt = -1;
  const emptyWorkspaces = [];
  for (const group of groups) {
    if (!group.projects.length) {
      emptyWorkspaces.push(group.label);
      continue;
    }
    const details = projectGroupElement(group);
    elements.projectList.append(details);
    for (const project of group.projects) {
      if (project.id === state.activeProjectId && activeAt < 0) activeAt = entries.length;
      entries.push({ make: () => projectRow(project), into: details });
    }
  }
  if (emptyWorkspaces.length) {
    const section = emptyWorkspacesSection(emptyWorkspaces.length, Boolean(query) || !state.projects.length);
    elements.projectList.append(section);
    for (const name of emptyWorkspaces) {
      entries.push({
        make: () => Object.assign(document.createElement("div"), {
          className: "empty-workspace-name", textContent: name, title: name,
        }),
        into: section,
      });
    }
  }
  drawChunked(elements.projectList, entries, { key: JSON.stringify([elements.projectSearchInput.value || "", [...state.projectClusterFilters], [...chosenProjects]]), ensure: activeAt });
}

/** Remembered for this page view only — preferences live on the server and Web Storage is banned here. */
const collapsedProjectGroups = new Set();
let emptyWorkspacesOpen = false;

function emptyWorkspacesSection(count, showMatches) {
  const section = document.createElement("details");
  section.className = "project-group empty-workspaces";
  section.dataset.testid = "empty-workspaces";
  section.open = showMatches || emptyWorkspacesOpen;
  section.addEventListener("toggle", () => {
    if (section.isConnected && !showMatches) emptyWorkspacesOpen = section.open;
  });
  const summary = document.createElement("summary");
  summary.className = "project-group-summary";
  const label = document.createElement("span");
  label.textContent = "Empty workspaces";
  const total = document.createElement("span");
  total.className = "project-group-count";
  total.textContent = String(count);
  summary.append(label, total);
  section.append(summary);
  return section;
}

/** A shared workspace names its source node, as in the workspace picker. */
function groupLabel(workspace, typeId) {
  if (!workspace) return typeId;
  let label = workspace.label;
  // Team workspaces are created with a generated label and shared with their team's cluster.
  if (/^Team [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{6}$/.test(label)) {
    const projects = state.projects.filter((project) => project.type === typeId);
    const teamName = projects.map((project) => teamNameForProject(project.id)).find(Boolean);
    const clusterIds = new Set(projects.flatMap((project) => project.clusterIds || []));
    const cluster = clusterIds.size === 1 && state.clusters.find((entry) => clusterIds.has(entry.id));
    label = teamName || (cluster ? (/\bteam$/i.test(cluster.name) ? cluster.name : `${cluster.name} team`) : "Assistant team");
  }
  return workspace.source ? `${label} · ${workspace.source.name}` : label;
}

/** Groups follow the order types are configured in Settings; anything unknown sorts last. */
export function groupedProjects(projects, query) {
  const byType = new Map();
  for (const project of projects) {
    const typeId = project.type || "personal";
    if (!byType.has(typeId)) byType.set(typeId, []);
    byType.get(typeId).push(project);
  }
  const occupied = new Set(state.projects.map((project) => project.type || "personal"));
  const configured = new Map(shared.workspaces.map((workspace) => [workspace.id, workspace]));
  const unknown = [...byType.keys()].filter((typeId) => !configured.has(typeId)).sort();
  return [...configured.keys(), ...unknown].map((typeId, index) => ({
    id: typeId,
    index,
    label: groupLabel(configured.get(typeId), typeId),
    projects: sortPinnedFirst(byType.get(typeId) || [], (project) => isProjectPinned(project.id)),
  })).filter((group) => group.projects.length || (!occupied.has(group.id) && group.label.toLowerCase().includes(query)));
}

/** Each workspace has an accent colour of its own, among the project colours: its place in the list (Settings order), so neighbours differ. */
export const WORKSPACE_HUES = ["blue", "violet", "teal", "amber", "magenta", "green", "orange", "indigo", "cyan", "pink"];

/** Dashboard mode for a workspace; it runs in one of the workspace's projects, chosen on creation. */
function workspaceDashboardButton(group) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost icon-button project-group-dashboard";
  button.dataset.testid = "workspace-dashboard-button";
  button.title = `${group.label} dashboard`;
  button.setAttribute("aria-label", `${group.label} dashboard`);
  button.append(menuIcon("dashboard"));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openDashboardMode({ kind: "workspace", id: group.id, projectId: group.projects[0].id }).catch((error) => toast.error(error.message));
  });
  return button;
}

function workspaceAidlcButton(group) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost icon-button project-group-dashboard project-group-aidlc";
  button.dataset.testid = "workspace-aidlc-button";
  button.title = `${group.label} AI-DLC`;
  button.setAttribute("aria-label", `${group.label} AI-DLC`);
  button.append(menuIcon("sliders"));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openWorkspaceAidlc(group).catch((error) => toast.error(error.message));
  });
  return button;
}

/** A native <details> so collapsing, keyboard support, and accessibility come for free. */
function projectGroupElement(group) {
  const details = document.createElement("details");
  details.className = "project-group";
  details.dataset.testid = "project-group";
  details.dataset.projectType = group.id;
  details.dataset.color = WORKSPACE_HUES[group.index % WORKSPACE_HUES.length];
  details.open = !collapsedProjectGroups.has(group.id);
  details.addEventListener("toggle", () => {
    if (details.open) collapsedProjectGroups.delete(group.id);
    else collapsedProjectGroups.add(group.id);
  });

  const summary = document.createElement("summary");
  summary.className = "project-group-summary";
  summary.dataset.testid = "project-group-toggle";
  const label = document.createElement("span");
  label.textContent = group.label;
  // One line with an ellipsis: the full name is the tooltip.
  summary.title = group.label;
  const count = document.createElement("span");
  count.className = "project-group-count";
  count.textContent = String(group.projects.length);
  summary.append(label, count);
  const groupRunningCount = group.projects.reduce((total, project) => total + runningCountForProject(project.id), 0);
  if (groupRunningCount) {
    const runningBadge = document.createElement("em");
    runningBadge.className = "project-group-running-badge";
    runningBadge.dataset.testid = "project-group-running-badge";
    runningBadge.textContent = groupRunningCount > 99 ? "99+" : String(groupRunningCount);
    runningBadge.setAttribute("aria-label", `${groupRunningCount} conversations running in ${group.label}`);
    summary.append(runningBadge);
  }
  const groupReviewCount = group.projects.reduce((total, project) => total + pendingReviewCountForProject(project.id), 0);
  if (groupReviewCount) {
    const reviewBadge = document.createElement("em");
    reviewBadge.className = "project-group-review-badge";
    reviewBadge.dataset.testid = "project-group-review-badge";
    reviewBadge.textContent = groupReviewCount > 99 ? "99+" : String(groupReviewCount);
    reviewBadge.setAttribute("aria-label", `${groupReviewCount} conversations need review in ${group.label}`);
    summary.append(reviewBadge);
  }
  summary.append(workspaceDashboardButton(group));
  if (group.projects.length) summary.append(workspaceAidlcButton(group));
  details.append(summary);
  return details;
}

function projectRow(project) {
    const pinned = isProjectPinned(project.id);
    const row = document.createElement("div");
    row.className = `list-row${project.id === state.activeProjectId ? " active" : ""}`;
    // The row menu is re-pointed at this row after a refresh replaces it.
    row.dataset.projectId = project.id;
    if (project.color) row.dataset.color = project.color;

    const button = document.createElement("button");
    button.type = "button";
    button.className = `project-card${project.id === state.activeProjectId ? " active" : ""}${pinned ? " pinned" : ""}`;
    if (project.id === state.activeProjectId) button.setAttribute("aria-current", "true");
    if (project.color) button.dataset.color = project.color;
    const name = document.createElement("strong");
    name.textContent = project.name;
    const heading = document.createElement("div");
    heading.className = "project-card-heading";
    heading.append(name);
    const badges = document.createElement("span");
    badges.className = "project-card-badges";
    const runningCount = runningCountForProject(project.id);
    if (runningCount) {
      const runningBadge = document.createElement("em");
      runningBadge.className = "project-running-badge";
      runningBadge.dataset.testid = "project-running-badge";
      const runningValue = document.createElement("span");
      runningValue.className = "project-badge-count";
      runningValue.textContent = runningCount > 99 ? "99+" : String(runningCount);
      const runningLabel = document.createElement("span");
      runningLabel.className = "project-badge-label";
      runningLabel.textContent = " running";
      runningBadge.append(runningValue, runningLabel);
      runningBadge.setAttribute("aria-label", `${runningCount} conversations running in ${project.name}`);
      badges.append(runningBadge);
    }
    const reviewCount = pendingReviewCountForProject(project.id);
    if (reviewCount) {
      const reviewBadge = document.createElement("em");
      reviewBadge.className = "project-review-badge";
      reviewBadge.dataset.testid = "project-review-badge";
      const reviewValue = document.createElement("span");
      reviewValue.className = "project-badge-count";
      reviewValue.textContent = reviewCount > 99 ? "99+" : String(reviewCount);
      const reviewLabel = document.createElement("span");
      reviewLabel.className = "project-badge-label";
      reviewLabel.textContent = " to review";
      reviewBadge.append(reviewValue, reviewLabel);
      reviewBadge.setAttribute("aria-label", `${reviewCount} conversations need review in ${project.name}`);
      badges.append(reviewBadge);
    }
    if (badges.childElementCount) heading.append(badges);
    const projectPath = document.createElement("span");
    projectPath.className = "project-path";
    projectPath.textContent = project.path;
    // The sync status is a sibling of the path, not a child: the path truncates,
    // and a truncated path used to swallow the status entirely.
    const syncStatus = document.createElement("em");
    const status = project.syncStatus || { state: "unavailable", message: "Sync status is unavailable" };
    const syncLabels = { synced: "Synced", syncing: "Syncing", paused: "Paused", error: "Error", unavailable: "Unavailable" };
    syncStatus.className = `project-sync-status project-sync-status-${status.state}`;
    syncStatus.dataset.testid = "project-sync-status";
    syncStatus.classList.toggle("project-sync-none", status.engine === "none");
    // A project shared with no other machine has nothing to sync: that is not a fault.
    syncStatus.textContent = status.engine === "none" ? "Not shared" : status.state === "error" && status.message ? `Error: ${status.message}` : syncLabels[status.state] || syncLabels.unavailable;
    syncStatus.title = status.message || "";
    button.append(heading, projectPath, syncStatus, usageBadge(project.usage, "project-usage-cost"));
    const clusterBadge = projectClusterBadge(project);
    if (clusterBadge) button.append(clusterBadge);
    if (project.live) {
      const liveBadge = document.createElement("em");
      liveBadge.className = "project-live-badge";
      liveBadge.dataset.testid = "project-live-badge";
      liveBadge.textContent = "⌂ At home";
      liveBadge.title = "Runs on your home node. Nothing of it is kept on this node.";
      button.append(liveBadge);
    }
    if (project.lock) {
      const lockBadge = document.createElement("em");
      lockBadge.className = `project-lock-badge${project.lockedElsewhere ? " foreign" : ""}`;
      lockBadge.dataset.testid = "project-lock-badge";
      lockBadge.textContent = project.lockedElsewhere ? `\u{1F512} Locked by ${project.lock.nodeName}` : "\u{1F512} Locked to this node";
      button.append(lockBadge);
    }
    // The folder is the row's tooltip, not a line of it.
    button.title = project.path;
    button.addEventListener("click", () => selectProject(project.id));

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "ghost icon-button row-action-button row-menu-button";
    menuButton.setAttribute("aria-label", `Actions for ${project.name}`);
    menuButton.setAttribute("aria-haspopup", "true");
    menuButton.title = "Project actions";
    menuButton.textContent = "\u22EE";
    menuButton.dataset.testid = "project-menu-button";
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      openRowMenu(menuButton, projectMenuItems(project), `[data-project-id="${CSS.escape(project.id)}"] [data-testid="project-menu-button"]`, project.name);
    });

    const pinToggle = projectPinToggle(project);

    row.append(button, pinToggle, menuButton);
    return row;
}

/** Names the clusters a project is shared through, and the node it came from when another node owns it. */
function projectClusterBadge(project) {
  const clusters = (project.clusterIds || []).map((id) => state.clusters.find((cluster) => cluster.id === id)).filter(Boolean);
  if (!clusters.length) return null;
  const badge = document.createElement("em");
  badge.className = "project-cluster-badge";
  badge.dataset.testid = "project-cluster-badge";
  const names = clusters.map((cluster) => cluster.name).sort((left, right) => left.localeCompare(right)).join(", ");
  const owner = project.locallyOwned === false
    && clusters.flatMap((cluster) => cluster.members).find((member) => member.nodeId === project.ownerNodeId);
  badge.textContent = owner ? `◇ ${names} · from ${owner.name || owner.nodeId}` : `◇ ${names}`;
  badge.title = owner ? `Shared with this node through ${names}` : `Shared through ${names}`;
  return badge;
}

/** Pinning is the one action worth a tap of its own, on projects exactly as on
    conversations; everything else stays in the overflow menu. */
function projectPinToggle(project) {
  const pinned = isProjectPinned(project.id);
  return pinButton({
    pinned,
    label: pinned ? `Unpin ${project.name}` : `Pin ${project.name}`,
    testid: "project-pin-button",
    onToggle: () => togglePinnedProject(project.id),
  });
}

/** Seven inline buttons crowded the row off the screen; they all live in the menu now. */
function projectMenuItems(project) {
  return [
    ...mobileProjectFilterActions(project),
    { label: isProjectPinned(project.id) ? "Unpin" : "Pin", group: "view", icon: "pin", testid: "project-menu-pin", onSelect: () => togglePinnedProject(project.id) },
    { label: "Dashboard", group: "work", icon: "dashboard", testid: "project-dashboard-button", onSelect: () => openDashboardMode({ kind: "project", id: project.id, projectId: project.id }).catch((error) => toast.error(error.message)) },
    { label: "Git repositories", group: "work", icon: "git", testid: "project-git-button", onSelect: () => { void openProjectGit(project); } },
    { label: "GitHub issues", group: "work", icon: "github", testid: "project-issues-button", onSelect: () => openProjectIssues(project.id) },
    { label: "Automations", group: "work", icon: "refresh", testid: "project-automations-button", onSelect: () => openAutomationsFor(project.id) },
    ...(project.locallyOwned !== false ? [{ label: "AI-DLC", group: "work", icon: "compass", testid: "project-aidlc-button", onSelect: () => openAidlcWizard(project).catch((error) => toast.error(error.message)) }] : []),
    { label: "Control panel", group: "work", icon: "chart", testid: "project-aws-costs-button", onSelect: () => void openProjectCosts(project.id) },
    { label: "Project knowledge", group: "work", icon: "file", testid: "project-knowledge-button", onSelect: () => openProjectKnowledge(project.id) },
    { label: "Skills & tools", group: "work", icon: "wrench", testid: "project-resources-button", onSelect: () => openResources({ scope: "project", projectId: project.id }) },
    ...(project.locallyOwned !== false ? [{
      label: "Budget…", group: "manage", icon: "wallet", testid: "project-budget-button",
      title: "Limit what this project may spend",
      onSelect: () => openBudgetDialog(projectBudgetTarget(project)).catch(error => toast.error(error.message)),
    }] : []),
    {
      label: "Edit project",
      group: "manage", icon: "pencil",
      testid: "project-rename-button",
      onSelect: () => openProjectRename(project).catch((error) => toast.error(error.message)),
    },
    {
      label: project.lock ? "Unlock from this node" : "Lock to this node",
      group: "manage", icon: "lock",
      testid: "project-lock-button",
      title: project.lockedElsewhere ? `Locked by ${project.lock.nodeName} — select to unlock` : "",
      onSelect: () => toggleProjectLock(project).catch((error) => toast.error(error.message)),
    },
    ...(project.locallyOwned !== false && !project.live ? [{
      label: project.hiddenFromOtherNodes ? "Show on other nodes" : "Hide from other nodes",
      group: "manage", icon: "share",
      testid: "project-other-nodes-button",
      title: "Whether this project shows on the nodes you sign in to, through a live link home",
      onSelect: () => toggleOtherNodes(project).catch((error) => toast.error(error.message)),
    }] : []),
    {
      label: "Session path mappings",
      group: "manage", icon: "folder",
      testid: "project-path-mapping-button",
      onSelect: () => openProjectPathMapping(project),
    },
    {
      label: "Secret accounts",
      group: "manage", icon: "key",
      testid: "project-secrets-button",
      onSelect: () => openSecretScope("project", project.id, project.name).catch((error) => toast.error(error.message)),
    },
    {
      label: "Rescan files",
      group: "manage", icon: "refresh",
      testid: "project-rescan-button",
      disabled: !project.syncFolderId,
      title: project.syncFolderId ? "Look for changed files in this project now" : "This project is not synchronized with other machines",
      onSelect: () => rescanProject(project).catch((error) => toast.error(error.message)),
    },
    {
      label: "Remove",
      group: "remove", icon: "trash",
      testid: "project-remove-button",
      danger: true,
      onSelect: () => removeProject(project).catch((error) => toast.error(error.message)),
    },
  ];
}

/** The project's menu, for a place that is not the project list (the Inbox grouped by project); `before` are entries of that place. */
export function openProjectMenu(anchor, project, before = []) {
  openRowMenu(anchor, [...before, ...projectMenuItems(project)], null, project.name);
}

/** The menu of a workspace, for a place that is not the project list. */
export function openWorkspaceMenu(anchor, group) {
  const projectId = group.projects[0].id, tell = (error) => toast.error(error.message);
  openRowMenu(anchor, [
    { label: "Add project", icon: "folder", testid: "bar-workspace-add-project", onSelect: () => document.querySelector("#newProjectButton").click() },
    { label: "Dashboard", icon: "dashboard", testid: "bar-workspace-dashboard", onSelect: () => openDashboardMode({ kind: "workspace", id: group.id, projectId }).catch(tell) },
    { label: "AI-DLC", icon: "compass", testid: "bar-workspace-aidlc", onSelect: () => openWorkspaceAidlc(group).catch(tell) },
  ], null, group.name);
}

async function toggleOtherNodes(project) {
  const { hiddenFromOtherNodes } = await api(`/api/projects/${encodeURIComponent(project.id)}/other-nodes`, { method: "PUT", body: JSON.stringify({ hidden: !project.hiddenFromOtherNodes }) });
  toast(hiddenFromOtherNodes ? `${project.name} stays off the nodes you visit` : `${project.name} shows on the nodes you visit`);
  await refreshProjectsQuietly();
}

async function toggleProjectLock(project) {
  await api(`/api/projects/${encodeURIComponent(project.id)}/lock`, { method: "PUT", body: JSON.stringify({ locked: !project.lock }) });
  await refreshProjectsQuietly();
}

async function rescanProject(project) {
  toast(`Rescanning ${project.name}`);
  await api(`/api/projects/${encodeURIComponent(project.id)}/sync/rescan`, { method: "POST" });
  await refreshProjectsQuietly();
  toast(`Rescan complete for ${project.name}`);
}

async function removeProject(project) {
  const confirmed = await confirmAction({
    eyebrow: "Remove project",
    title: `Remove ${project.name} from Joint Bob?`,
    message: "Files are not deleted.",
    confirmLabel: "Remove project",
    destructive: true,
  });
  if (!confirmed) return;
  await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: "DELETE" });
  if (state.activeProjectId === project.id) {
    state.activeProjectId = null;
    state.activeSessionPath = null;
    state.activeSessionId = null;
    if (state.preferencesLoaded) savePreferencesInBackground({ activeProjectId: null, activeSessionPath: null, activeSessionId: null });
    state.sessions = [];
    state.sessionsProjectId = null;
    closeWatchSocket();
  }
  await loadProjects();
}
elements.projectSearchInput.addEventListener("input", () => renderProjects());
window.addEventListener("cluster-filters-changed", (event) => {
  if (event.detail.list === "projects") renderProjects();
});
