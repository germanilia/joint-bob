import { api } from "./api.js";
import { openBudgetDialog, workspaceBudgetTarget } from "./budget-dialog.js";
import { isNodeAdmin } from "./node-admin.js";
import { elements } from "./elements.js";
import { rowActions } from "./list-pager.js";
import { createChunkedList } from "./long-scroll.js";
import { renderProjects } from "./project-list.js";
import { fillProjectBases } from "./project-forms.js";
import { openSecretScope } from "./secrets.js";
import { confirmAction, toast } from "./shell.js";
import { shared, state } from "./state.js";
import { installWorkspaceCreationSharing, openWorkspaceSharing, resetWorkspaceCreationSharing, workspaceCreationSharing } from "./workspace-sharing.js";

export async function loadWorkspaces() {
  shared.workspaces = (await api("/api/workspaces")).workspaces;
  renderWorkspaces();
  fillWorkspaceSelect();
  renderProjects();
}

/** A shared workspace names the node it comes from: two nodes can both have "Contigos". */
export function workspaceName(workspace) {
  return workspace.source ? `${workspace.label} · ${workspace.source.name}` : workspace.label;
}

/** Keeps the create-project picker in step with the workspaces configured in Settings. */
function fillWorkspaceSelect() {
  const previous = elements.projectWorkspaceInput.value;
  elements.projectWorkspaceInput.replaceChildren();
  for (const workspace of shared.workspaces) {
    const option = document.createElement("option");
    option.value = workspace.id;
    option.textContent = workspaceName(workspace);
    elements.projectWorkspaceInput.append(option);
  }
  if (!shared.workspaces.length) {
    const option = document.createElement("option");
    option.value = "";
    option.disabled = true;
    option.textContent = "Create a workspace in Settings > Workspaces first";
    elements.projectWorkspaceInput.append(option);
  }
  elements.projectWorkspaceInput.value = shared.workspaces.some((workspace) => workspace.id === previous) ? previous : shared.workspaces[0]?.id ?? "";
}

// One long list that the section scrolls, drawn in chunks (long-scroll.js); `revealWorkspaceId` draws a new workspace's row once.
const workspacePager = createChunkedList({ list: elements.workspaceList, render: renderWorkspaces });
let revealWorkspaceId = null;

function renderWorkspaces() {
  const rows = workspacePager.slice(shared.workspaces, shared.workspaces.findIndex((workspace) => workspace.id === revealWorkspaceId)).map(workspaceRow);
  revealWorkspaceId = null;
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "project-type-empty long-list-empty";
    empty.textContent = "No workspaces yet. Add one to choose where new projects land.";
    rows.push(empty);
  }
  elements.workspaceList.replaceChildren(...rows);
  workspacePager.update();
}

/** One row of fixed height: the name, its folder, and its actions (behind ⋯ on a phone). */
function workspaceRow(workspace) {
  const row = document.createElement("div");
  row.className = "project-type-row long-list-row";
  row.dataset.testid = "workspace-row";

  const main = document.createElement("span");
  main.className = "long-row-main";
  const name = document.createElement("strong");
  name.textContent = workspaceName(workspace);
  name.title = name.textContent;
  main.append(name);

  const folder = document.createElement("code");
  folder.className = "long-row-folder";
  folder.textContent = `/${workspace.id}`;
  folder.title = folder.textContent;

  const action = (label, testid, onClick, extra = "") => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = `ghost compact${extra}`;
    control.textContent = label;
    control.dataset.testid = testid;
    control.addEventListener("click", onClick);
    return control;
  };
  const secrets = action("Secrets", "workspace-secrets-button", () => openSecretScope("workspace", workspace.id, workspace.label).catch((error) => toast.error(error.message)));
  const buttons = [];
  if (!workspace.source) buttons.push(action("Share", "workspace-share-button", () => openWorkspaceSharing(workspace).catch((error) => toast.error(error.message))));
  if (isNodeAdmin() && !workspace.source) buttons.push(action("Budget", "workspace-budget-button", () => openBudgetDialog(workspaceBudgetTarget(workspace)).catch((error) => toast.error(error.message))));
  buttons.push(action("Delete", "workspace-delete-button", async () => {
    const confirmed = await confirmAction({
      eyebrow: "Delete workspace",
      title: `Delete the "${workspace.label}" workspace?`,
      message: "Its folder stays on disk.",
      confirmLabel: "Delete workspace",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await api(`/api/workspaces/${encodeURIComponent(workspace.id)}`, { method: "DELETE" });
      await loadWorkspaces();
      toast(`Deleted ${workspace.label}`);
    } catch (error) {
      toast.error(error.message);
    }
  }, " danger"));
  const { controls, more } = rowActions(buttons, `Actions for ${workspace.label}`, secrets);
  more.dataset.testid = "workspace-more";
  row.append(main, folder, controls);
  return row;
}

async function addWorkspace() {
  const label = elements.workspaceNameInput.value.trim();
  if (!label) return;
  if (elements.workspaceAddButton.disabled) return;
  elements.workspaceAddButton.disabled = true;
  try {
    await createWorkspace(label, workspaceCreationSharing());
    elements.workspaceNameInput.value = "";
    resetWorkspaceCreationSharing();
    await loadWorkspaces();
    toast(`Added ${label}`);
  } finally { elements.workspaceAddButton.disabled = false; }
}

async function createWorkspace(label, sharing) {
  const { workspace } = await api("/api/workspaces", { method: "PUT", body: JSON.stringify({ label, sharing }) });
  revealWorkspaceId = workspace.id;
}

const newWorkspaceDialog = document.querySelector("#newWorkspaceDialog");
const newWorkspaceForm = newWorkspaceDialog.querySelector("form");
const workspaceLabel = newWorkspaceForm.elements.namedItem("label");
const workspaceCancel = newWorkspaceForm.querySelector('[value="cancel"]');
const workspaceSubmit = newWorkspaceForm.querySelector('[value="create"]');

export function openNewWorkspace() {
  newWorkspaceForm.reset();
  workspaceLabel.setCustomValidity("");
  newWorkspaceDialog.showModal();
}

workspaceCancel.addEventListener("click", () => newWorkspaceDialog.close());
workspaceLabel.addEventListener("input", () => workspaceLabel.setCustomValidity(""));
newWorkspaceDialog.addEventListener("cancel", (event) => {
  if (workspaceSubmit.disabled) event.preventDefault();
});
newWorkspaceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (workspaceSubmit.disabled) return;
  const label = workspaceLabel.value.trim();
  if (!label) {
    workspaceLabel.setCustomValidity("Enter a workspace name.");
    workspaceLabel.reportValidity();
    return;
  }
  workspaceCancel.disabled = workspaceSubmit.disabled = true;
  try {
    await createWorkspace(label);
    newWorkspaceDialog.close();
    await loadWorkspaces();
    toast(`Added ${label}`);
  } catch (error) {
    toast.error(error.message);
  } finally {
    workspaceCancel.disabled = workspaceSubmit.disabled = false;
  }
});

export function openProjectPathMapping(project) {
  state.mappingProjectId = project.id;
  elements.projectPathTitle.textContent = `${project.name} session paths`;
  elements.projectHomeserverPathInput.value = project.path;
  elements.projectMacPathInput.value = project.macPath || "";
  elements.projectPathDialog.showModal();
}
elements.projectWorkspaceInput.addEventListener("change", () => fillProjectBases().catch((error) => toast.error(error.message)));
installWorkspaceCreationSharing(elements.workspaceAddButton);
elements.workspaceAddButton.addEventListener("click", () => addWorkspace().catch((error) => toast.error(error.message)));
elements.workspaceNameInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  addWorkspace().catch((error) => toast.error(error.message));
});
