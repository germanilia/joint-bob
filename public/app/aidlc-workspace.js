// AI-DLC across a workspace: choosing its projects (which creates the orchestrator project that holds the shared
// settings, specs and conversations), and in the New Conversation dialog which of them a conversation works on.
import { api } from "./api.js";
import { refreshProjectsQuietly } from "./project-selection.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const dialog = document.querySelector("#aidlcWorkspaceDialog");
const title = document.querySelector("#aidlcWorkspaceTitle");
const list = document.querySelector("#aidlcWorkspaceProjects");
const saveButton = document.querySelector("#aidlcWorkspaceSave");
const settingsButton = document.querySelector("#aidlcWorkspaceSettings");
let workspace = null;

const address = () => `/api/workspaces/${encodeURIComponent(workspace.id)}/aidlc`;

function checkRow(label, testid, { checked, disabled = false, note = "" }) {
  const row = makeNode("label", "checkbox-row");
  const input = makeNode("input");
  input.type = "checkbox";
  input.checked = checked;
  input.disabled = disabled;
  input.dataset.testid = testid;
  row.append(input, note ? `${label} (${note})` : label);
  return { row, input };
}

const memberGroup = (rows) => {
  const group = makeNode("div", "aidlc-members-group");
  group.append(...rows.map((item) => item.row));
  return group;
};

/** "It is on another machine" reads as a heading over the projects it is true for. */
const problemLabel = (problem) => problem.replace(/^It is on/, "On").replace(/^Its folder is not/, "Folder not");

/** Creating needs a project to work on; a workspace that has AI-DLC may also give all of them up. */
function syncSave() {
  saveButton.disabled = !workspace.orchestratorId && !workspace.rows.some((item) => item.input.checked);
}

async function openSettings(projectId) {
  const project = state.projects.find((item) => item.id === projectId);
  const { openAidlcWizard } = await import("./aidlc.js");
  await openAidlcWizard(project);
}

export async function openWorkspaceAidlc(group) {
  workspace = { id: group.id, label: group.label };
  title.textContent = `AI-DLC · ${group.label}`;
  list.replaceChildren("Loading…");
  saveButton.disabled = true;
  settingsButton.hidden = true;
  dialog.showModal();
  const { orchestrator, projects } = await api(address());
  workspace.orchestratorId = orchestrator?.id ?? null;
  workspace.rows = projects.map((project) => {
    const { row, input } = checkRow(project.name, `aidlc-workspace-project-${project.id}`, { checked: project.selected, disabled: Boolean(project.problem) });
    return { id: project.id, row, input, problem: project.problem };
  });
  const groups = Map.groupBy(workspace.rows, (item) => item.problem);
  list.replaceChildren();
  if (groups.has(null)) list.append(memberGroup(groups.get(null)));
  for (const [problem, rows] of groups) if (problem) list.append(makeNode("p", "aidlc-members-label", problemLabel(problem)), memberGroup(rows));
  if (!workspace.rows.length) list.append(makeNode("p", "muted compact-copy", "This workspace has no projects yet."));
  else if (!groups.has(null)) list.prepend(makeNode("p", "aidlc-members-none", "None of these projects can be used from this machine. Open Joint Bob on the machine that has them."));
  saveButton.textContent = orchestrator ? "Save" : "Create";
  syncSave();
  // Nothing to choose and nothing to save: the button would only stand there disabled.
  saveButton.hidden = !orchestrator && !groups.has(null);
  settingsButton.hidden = !orchestrator;
}

async function save() {
  const projectIds = workspace.rows.filter((item) => item.input.checked).map((item) => item.id);
  saveButton.disabled = true;
  try {
    const { orchestrator, created } = await api(address(), { method: "PUT", body: JSON.stringify({ projectIds }) });
    await refreshProjectsQuietly();
    dialog.close();
    toast(projectIds.length ? `AI-DLC covers ${projectIds.length} project${projectIds.length === 1 ? "" : "s"} of ${workspace.label}` : `AI-DLC no longer covers the projects of ${workspace.label}`);
    // A new orchestrator has only the recommended settings: how the workspace works is chosen next.
    if (created) await openSettings(orchestrator.id);
  } catch (error) {
    toast.error(error.message);
    saveButton.disabled = false;
  }
}

list.addEventListener("change", syncSave);
saveButton.addEventListener("click", () => { void save(); });
settingsButton.addEventListener("click", () => {
  dialog.close();
  openSettings(workspace.orchestratorId).catch((error) => toast.error(error.message));
});
document.querySelector("#aidlcWorkspaceClose").addEventListener("click", () => dialog.close());

// --- New Conversation dialog: all the workspace's projects, or only this one? ---

const scopeBox = document.querySelector("#newSessionAidlcScope");
const managedCheckbox = document.querySelector("#newSessionAidlcCheckbox");
// Without AI-DLC the conversation gets no worktrees, so there are no projects to choose.
managedCheckbox.addEventListener("change", () => { if (chosen.length) scopeBox.hidden = !managedCheckbox.checked; });
/** The project the person asked for before the dialog moved to the orchestrator, and whether they moved back. */
let cameFrom = null;
let onlyThis = false;
let chosen = [];

export function resetNewSessionScope() {
  cameFrom = null;
  onlyThis = false;
}

const orchestratorOf = (projectId) => state.projects.find((project) => project.aidlcWorkspace?.includes(projectId));
const moveDialogTo = (projectId) => window.dispatchEvent(new CustomEvent("new-session-project", { detail: projectId }));

function scopeSwitch(text, testid, onClick) {
  return makeButton(text, testid, onClick, "ghost compact");
}

/** True when the dialog is moving to the orchestrator: what it shows for this project no longer matters. */
export function syncNewSessionScope(projectId) {
  scopeBox.hidden = true;
  scopeBox.replaceChildren();
  chosen = [];
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return false;
  if (project.aidlcWorkspace?.length) {
    const members = state.projects.filter((item) => project.aidlcWorkspace.includes(item.id));
    chosen = members.map((member) => ({ id: member.id, ...checkRow(member.name, `new-session-aidlc-project-${member.id}`, { checked: true }) }));
    scopeBox.append(makeNode("span", "field-label", "Projects in this conversation"),
      makeNode("p", "muted compact-copy", "Each gets a worktree of its own, and its changes are committed to its own repository."), ...chosen.map((item) => item.row));
    const from = members.find((member) => member.id === cameFrom);
    if (from) scopeBox.append(scopeSwitch(`Only ${from.name}, as usual`, "new-session-aidlc-only", () => { onlyThis = true; moveDialogTo(from.id); }));
    scopeBox.hidden = false;
    return false;
  }
  const orchestrator = orchestratorOf(projectId);
  if (!orchestrator) return false;
  if (!onlyThis) {
    cameFrom = projectId;
    moveDialogTo(orchestrator.id);
    return true;
  }
  scopeBox.append(makeNode("p", "muted compact-copy", `Only ${project.name}.`),
    scopeSwitch("All projects of the workspace", "new-session-aidlc-all", () => { onlyThis = false; syncNewSessionScope(projectId); }));
  scopeBox.hidden = false;
  return false;
}

/** What to send so the conversation gets its worktrees; nothing outside an orchestrator project. */
export function newSessionScope(projectId, { sessionId, engine, title: name, local }) {
  if (!state.projects.find((project) => project.id === projectId)?.aidlcWorkspace?.length) return {};
  const projectIds = chosen.filter((item) => item.input.checked).map((item) => item.id);
  if (!projectIds.length) throw new Error("Tick at least one project for this conversation");
  if (!local) throw new Error("A conversation across projects runs on this machine. Choose it under Runs on");
  return { workspace: { sessionId, engine, title: name, projectIds } };
}
