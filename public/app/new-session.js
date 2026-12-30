import { FULL_AUTO, harnessIdFromPath, harnessOption } from "../harness-metadata.js";
import { api, savePreferencesInBackground } from "./api.js";
import { newSessionAidlcPrompt, newSessionRunsAssessment, syncNewSessionAidlc } from "./aidlc.js";
import { resetNewSessionScope } from "./aidlc-workspace.js";
import { classificationPicker } from "./classification.js";
import { loadHarnesses, sendSocket } from "./chat-controls.js";
import { elements } from "./elements.js";
import { rememberDraft, restoreDraft } from "./composer.js";
import { selectProject } from "./project-selection.js";
import { brandIcon } from "./icons.js";
import { openRowMenu } from "./row-menu.js";
import { loadSecretAccounts, openNewSecretAccount, providerBadge, secretAccounts } from "./secrets.js";
import { rememberRecentSession } from "./recents.js";
import { createSearchableSelect } from "./searchable-select.js";
import { renderSessionColorSwatches, selectedSessionColor } from "./session-identity.js";
import { chooseOption, toast } from "./shell.js";
import { openSession } from "./socket.js";
import { state } from "./state.js";
import { createConversationWorktree } from "./worktrees.js";

const classification = classificationPicker(document.querySelector("#newSessionClassification"), "new-session");
const projectPicker = createSearchableSelect({ id: "newSessionProjectSelect", testid: "new-session-project-select", optionTestid: "new-session-project-option", label: "Project", prompt: "Choose a project", placeholder: "Search projects", emptyText: "No projects found" });
document.querySelector("#newSessionProjectPicker").replaceWith(projectPicker.root);
const harnessSelect = document.querySelector("#newSessionHarnessSelect");
let newSessionNodes = [];
let preselectedWorktreeId = null;
const NEW_WORKTREE = "new";
const visibilitySelect = document.querySelector("#newSessionVisibility");
// From Settings: the dialog picks New worktree unless the user chooses otherwise.
let newWorktreeByDefault = false;
let worktreeChosen = false;

/** Worktrees are known for the open project only; another project's conversation runs in its folder. */
function renderNewSessionWorktrees(selected = null) {
  const draft = state.newSessionDraft;
  const offered = Boolean(draft);
  const worktrees = offered && draft.projectId === state.activeProjectId ? state.worktrees : [];
  const select = elements.newSessionWorktreeSelect;
  elements.newSessionNewWorktreeLabel.hidden = !offered;
  const fresh = new Option("New worktree", NEW_WORKTREE);
  fresh.dataset.testid = "new-session-new-worktree-option";
  select.replaceChildren(new Option("Project folder", ""), fresh, ...worktrees.map((worktree) => new Option(`Worktree: ${worktree.name}`, worktree.id)));
  const wanted = selected ?? (newWorktreeByDefault ? NEW_WORKTREE : "");
  select.value = [...select.options].some((option) => option.value === wanted && !option.disabled) ? wanted : "";
  elements.newSessionNewWorktree.checked = select.value === NEW_WORKTREE;
  elements.newSessionWorktreeLabel.hidden = !offered || elements.newSessionNewWorktree.checked;
}

function checkedNewSessionSecretIds() {
  return [...elements.newSessionSecretList.querySelectorAll("input:checked")].map((input) => input.value);
}

/** Re-rendering keeps the ticks already made, so changing the node or adding an account
    never silently drops a pick. */
function renderNewSessionSecrets(selected = checkedNewSessionSecretIds()) {
  elements.newSessionSecretList.replaceChildren();
  if (!secretAccounts.length) {
    elements.newSessionSecretList.textContent = "No node-local secret accounts yet. Add one below.";
    return;
  }
  const remote = elements.newSessionNodeSelect.value !== newSessionNodes.find(node => node.local)?.id;
  // Project-owned accounts are offered only to conversations in their own project.
  for (const account of secretAccounts.filter((account) => !account.projectId || account.projectId === state.newSessionDraft?.projectId)) {
    const item = document.createElement("label");
    item.className = "checkbox-row secret-scope-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = account.id;
    input.checked = selected.includes(account.id);
    input.disabled = remote && account.replicate !== true;
    input.dataset.testid = "conversation-secrets-checkbox";
    const detail = account.websiteOrigin ? ` — ${account.websiteOrigin}` : "";
    item.append(input, providerBadge(account.provider, "secret-scope-provider-badge"), document.createTextNode(` ${account.label}${detail}${input.disabled ? " · local only" : ""}`));
    elements.newSessionSecretList.append(item);
  }
}

// A conversation can need a credential that does not exist yet — a website sign-in most of
// all — so the account is created here and starts ticked.
elements.newSessionSecretAddButton.addEventListener("click", () => {
  const ticked = checkedNewSessionSecretIds();
  openNewSecretAccount((account) => renderNewSessionSecrets([...ticked, account.id]));
});

// The ticked AWS account pays for and launches the machine; nothing is stored beyond the instance in the person's own AWS account.
elements.newSessionEc2Button.addEventListener("click", async () => {
  const awsIds = checkedNewSessionSecretIds().filter((id) => secretAccounts.find((account) => account.id === id)?.provider === "aws");
  if (awsIds.length !== 1) { toast("Tick exactly one AWS secret account above"); return; }
  const status = elements.newSessionEc2Status;
  elements.newSessionEc2Button.disabled = true;
  status.textContent = "Launching...";
  try {
    const node = await api("/api/ec2-nodes", { method: "POST", body: JSON.stringify({
      accountId: awsIds[0], region: elements.newSessionEc2Region.value.trim(), instanceType: elements.newSessionEc2Type.value.trim(),
      keyName: elements.newSessionEc2Key.value.trim() || undefined, securityGroupId: elements.newSessionEc2Group.value.trim() || undefined,
    }) });
    status.textContent = `Launched ${node.instanceId} (${node.state}). Joint Bob installs in a few minutes; then sign in to it, create its administrator and pair it with this cluster.`;
  } catch (error) {
    status.textContent = "";
    toast.error(error.message);
  } finally {
    elements.newSessionEc2Button.disabled = false;
  }
});

/** The dialog is a three-step wizard so a conversation is set up one decision at a
    time, and every step is reachable from the keyboard alone: Enter walks forward,
    Cmd/Ctrl+Enter starts straight away with whatever has been chosen so far. */
const WIZARD_STEPS = [
  {
    title: "Name this conversation",
    hint: "The name shows in your conversation list from now on. Leave it blank to keep the automatic title.",
    focus: () => elements.newSessionNameInput,
  },
  {
    title: "Classify this conversation",
    hint: "A label groups the conversation in the list and in the filters. Skip it to leave it unclassified.",
    focus: () => elements.newSessionNameForm.querySelector('[data-testid="new-session-classification-select"]'),
  },
  {
    title: "Choose where it runs",
    hint: "The node runs the conversation, and its secret accounts are composed into the environment at spawn.",
    focus: () => elements.newSessionNodeSelect,
  },
];
let wizardStep = 1;

function showWizardStep(step) {
  wizardStep = Math.min(Math.max(step, 1), WIZARD_STEPS.length);
  const current = WIZARD_STEPS[wizardStep - 1];
  elements.newSessionStepTitle.textContent = current.title;
  elements.newSessionStepHint.textContent = current.hint;
  for (const panel of elements.newSessionNameForm.querySelectorAll(".wizard-panel")) {
    panel.hidden = Number(panel.dataset.step) !== wizardStep;
  }
  for (const marker of elements.newSessionStepList.querySelectorAll(".wizard-step")) {
    const step = Number(marker.dataset.step);
    marker.classList.toggle("active", step === wizardStep);
    marker.classList.toggle("done", step < wizardStep);
    marker.setAttribute("aria-current", step === wizardStep ? "step" : "false");
  }
  elements.newSessionBackButton.disabled = wizardStep === 1;
  elements.newSessionNextButton.disabled = wizardStep === WIZARD_STEPS.length;
  current.focus()?.focus();
}

/** Sends a new conversation's first message by itself: a worktree still being made queues it, otherwise it goes once the conversation connects. */
function launchFirstMessage(sessionId, message) {
  if (state.pendingWorktreeSessions.has(sessionId)) sendSocket({ type: "prompt", message, images: [], files: [] });
  else state.pendingQuickNoteConversion = { message };
}

export function addOptimisticSession(sessionId, sessionPath, title, color, classification = null, worktree = undefined) {
  const newSessionPath = sessionPath || "new";
  const harness = state.harnesses.find((candidate) => candidate.newSessionPath === newSessionPath);
  if (!harness) throw new Error(`No harness owns new-session path: ${newSessionPath}`);
  const now = new Date().toISOString();
  const session = {
    id: sessionId,
    path: `draft:${harness.id}:${sessionId}`,
    harnessId: harness.id,
    agentId: harness.id,
    agentLabel: harness.label,
    title,
    color,
    classification,
    ...(worktree ? { worktree: { id: worktree.id, name: worktree.name, color: worktree.color } } : {}),
    createdAt: now,
    updatedAt: now,
    draft: true,
  };
  state.sessions = [session, ...state.sessions.filter((candidate) => candidate.id !== sessionId)];
  const pending = state.pendingWorktreeSessions.get(sessionId);
  if (pending) pending.session = session;
  rememberRecentSession(session);
}

/** A conversation is named up front so the list shows the user's own label from the first turn. */
async function openNewSessionNameDialog(sessionPath, defaultTitle, global = false, referenceDraft = null, fullAuto = false) {
  const projectId = state.activeProjectId;
  const [settings] = await Promise.all([
    api("/api/settings"),
    state.harnesses.length ? undefined : loadHarnesses(),
  ]);
  if (state.activeProjectId !== projectId) return false;
  classification.reset(settings.conversationLabels, null, settings.conversationLabelIcons);
  newWorktreeByDefault = settings.newConversationWorktree === true;
  worktreeChosen = preselectedWorktreeId !== null;
  state.newSessionDraft = { sessionPath, defaultTitle, projectId: projectId || state.projects[0]?.id, referenceDraft, fullAuto };
  // "Conversation…" is "any project", so it always offers the picker; the agent buttons keep it to focus-ui.
  projectPicker.setOptions(state.projects.map((project) => ({ value: project.id, label: project.name })));
  projectPicker.setValue(state.newSessionDraft.projectId || "");
  projectPicker.disabled = false;
  document.querySelector("#newSessionHarnessLabel").hidden = !global;
  harnessSelect.replaceChildren(new Option("Full Auto", FULL_AUTO), ...state.harnesses.filter(harness => harness.runtimeConfigured).map(harnessOption));
  harnessSelect.value = fullAuto ? FULL_AUTO : harnessIdFromPath(state.harnesses, sessionPath);
  elements.newSessionNameInput.value = "";
  visibilitySelect.value = "public";
  newSessionNodes = [];
  elements.newSessionNodeSelect.replaceChildren();
  renderSessionColorSwatches(null, elements.newSessionColorSwatches);
  renderNewSessionWorktrees(preselectedWorktreeId);
  preselectedWorktreeId = null;
  elements.newSessionSecretList.replaceChildren();
  const draft = state.newSessionDraft;
  loadSecretAccounts().then(() => {
    if (state.newSessionDraft === draft && elements.newSessionNameDialog.open) renderNewSessionSecrets();
  }).catch((error) => toast.error(error.message));
  elements.newSessionNameDialog.showModal();
  resetNewSessionScope();
  syncNewSessionAidlc(state.newSessionDraft.projectId).catch((error) => toast.error(error.message));
  showWizardStep(1);
  try {
    await loadNewSessionNodes();
  } catch (error) {
    if (state.newSessionDraft === draft) {
      state.newSessionDraft = null;
      elements.newSessionNameDialog.close();
    }
    throw error;
  }
  return state.newSessionDraft === draft && elements.newSessionNameDialog.open;
}

async function loadNewSessionNodes() {
  const draft = state.newSessionDraft;
  const projectId = draft?.projectId;
  newSessionNodes = [];
  elements.newSessionNodeSelect.replaceChildren();
  elements.newSessionSecretList.replaceChildren();
  if (!projectId) return;
  const body = await api(`/api/projects/${encodeURIComponent(projectId)}/session-nodes`);
  if (state.newSessionDraft !== draft || draft.projectId !== projectId || !elements.newSessionNameDialog.open) return;
  newSessionNodes = body.nodes;
  renderNewSessionNodes();
  renderNewSessionSecrets([]);
  renderNewSessionWorktrees(worktreeChosen ? elements.newSessionWorktreeSelect.value : null);
}

function renderNewSessionNodes() {
  const select = elements.newSessionNodeSelect;
  const selected = select.value;
  const allowed = newSessionNodes.filter(node => visibilitySelect.value === "public" || node.local || node.twin);
  select.replaceChildren(...allowed.map(node => {
    const option = new Option(node.name, node.id);
    option.disabled = !node.online || !node.mapped;
    return option;
  }));
  const usable = allowed.filter(node => node.online && node.mapped);
  select.value = (usable.find(node => node.id === selected) || usable.find(node => node.local) || usable[0])?.id || "";
}

visibilitySelect.addEventListener("change", () => {
  renderNewSessionNodes();
  renderNewSessionSecrets();
});

function startingHarness(selection) {
  const ready = state.harnesses.filter(harness => harness.ready);
  const harness = selection === FULL_AUTO ? ready.find(harness => harness.id === state.engine) ?? ready[0] : ready.find(harness => harness.id === selection);
  if (!harness) throw new Error(selection === FULL_AUTO ? "No agent is installed and signed in on this node" : "That agent is not installed and signed in on this node");
  return harness;
}

/** With no explicit agent, let the router pick both the agent and its model. */
export async function startGlobalConversation(harnessId = null) {
  if (!state.projects.length) throw new Error("Create a project first");
  if (!state.harnesses.length) await loadHarnesses();
  const selection = typeof harnessId === "string" ? harnessId : FULL_AUTO;
  const harness = startingHarness(selection);
  await openNewSessionNameDialog(harness.newSessionPath, selection === FULL_AUTO ? "New conversation" : `New ${harness.label} conversation`, true, null, selection === FULL_AUTO);
}

function chooseDraftProject(projectId) {
  if (!state.newSessionDraft || state.newSessionDraft.projectId === projectId) return;
  state.newSessionDraft.projectId = projectId;
  renderNewSessionWorktrees(worktreeChosen ? elements.newSessionWorktreeSelect.value : null);
  syncNewSessionAidlc(projectId).catch((error) => toast.error(error.message));
  loadNewSessionNodes().catch(error => toast.error(error.message));
}
projectPicker.onChange(chooseDraftProject);
// A workspace's AI-DLC moves the dialog between its orchestrator and one of its projects.
window.addEventListener("new-session-project", ({ detail }) => {
  projectPicker.setValue(detail);
  chooseDraftProject(detail);
});
harnessSelect.addEventListener("change", () => {
  if (!state.newSessionDraft) return;
  const fullAuto = harnessSelect.value === FULL_AUTO;
  const harness = startingHarness(harnessSelect.value);
  state.newSessionDraft.fullAuto = fullAuto;
  state.newSessionDraft.sessionPath = harness.newSessionPath;
  state.newSessionDraft.defaultTitle = fullAuto ? "New conversation" : `New ${harness.label} conversation`;
});
const HARNESS_SHORTCUTS = { pi: "newPiChat", claude: "newClaudeChat", kiro: "newKiroChat" };

/** "New conversation" in a given project: the project is opened and the name dialog follows. */
export async function startConversationInProject(projectId) {
  if (state.activeProjectId !== projectId) await selectProject(projectId);
  await startGlobalConversation();
}

export async function startNewHarnessConversation(harnessId, references = null) {
  if (!state.harnesses.length) await loadHarnesses();
  const fullAuto = harnessId === FULL_AUTO;
  const harness = startingHarness(harnessId);
  const title = references?.title ?? (references ? `Review ${references.count} reference${references.count === 1 ? "" : "s"}` : fullAuto ? "New conversation" : `New ${harness.label} conversation`);
  return openNewSessionNameDialog(harness.newSessionPath, title, false, references?.draft, fullAuto);
}

export async function startConversationWithReferences(draft, count) {
  return chooseNewSessionHarness({ draft, count });
}

/** Starts a conversation for a GitHub issue in its project, optionally in a new worktree; the issue text pre-fills the composer. */
export async function startConversationFromIssue({ projectId, title, draft, newWorktree }) {
  if (state.activeProjectId !== projectId) await selectProject(projectId);
  if (newWorktree) preselectedWorktreeId = NEW_WORKTREE;
  try { return await chooseNewSessionHarness({ draft, title }); }
  finally { preselectedWorktreeId = null; }
}

export function renderNewSessionHarnesses() {
  const harnesses = state.harnesses.filter(({ runtimeConfigured }) => runtimeConfigured);
  elements.newSessionHarnesses.replaceChildren(...harnesses.map((harness) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = harness.ready ? "primary new-chat-harness-button" : "primary new-chat-harness-button unready";
    button.disabled = !state.activeProjectId || !state.sessionNodes.length || !harness.ready;
    button.dataset.harnessId = harness.id;
    button.dataset.newSessionHarness = "";
    button.dataset.testid = harness.id === "pi" ? "session-create-button" : harness.id === "claude" ? "session-create-claude-button" : `session-create-${harness.id}-button`;
    if (HARNESS_SHORTCUTS[harness.id]) button.dataset.shortcutHint = HARNESS_SHORTCUTS[harness.id];
    button.setAttribute("aria-label", `New ${harness.label} conversation`);
    button.title = harness.ready ? `New ${harness.label} conversation` : harness.unavailableReason;
    button.append(brandIcon(harness.id, `new-chat-harness-icon ${harness.id}`));
    button.addEventListener("click", () => startNewHarnessConversation(harness.id).catch((error) => toast.error(error.message)));
    return button;
  }));
  if (harnesses.length) elements.newSessionHarnesses.append(newMenuButton(harnesses));
  window.dispatchEvent(new CustomEvent("shortcut-targets-changed"));
}

/** "▾" after the agent icons: the same agents by name, then a quick note in this project and a new project. */
function newMenuButton(harnesses) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "new-chat-menu-button";
  button.textContent = "▾";
  button.title = "New: choose an agent by name, or a quick note or a project";
  button.setAttribute("aria-label", "More ways to start");
  button.dataset.testid = "new-chat-menu-button";
  button.addEventListener("click", () => openRowMenu(button, [
    { label: "Full Auto", icon: "plus", testid: "new-chat-menu-full-auto", disabled: !state.activeProjectId || !state.sessionNodes.length || !harnesses.some(harness => harness.ready), onSelect: () => startNewHarnessConversation(FULL_AUTO).catch(error => toast.error(error.message)) },
    ...harnesses.map((harness) => ({
      label: `New ${harness.label} conversation`, icon: "plus", testid: `new-chat-menu-${harness.id}`,
      disabled: !state.activeProjectId || !state.sessionNodes.length || !harness.ready, title: harness.ready ? "" : harness.unavailableReason,
      onSelect: () => startNewHarnessConversation(harness.id).catch((error) => toast.error(error.message)),
    })),
    { label: "Quick note", icon: "canvas", testid: "new-chat-menu-note", onSelect: () => import("./quick-notes.js").then(({ openQuickNote }) => openQuickNote()).catch((error) => toast.error(error.message)) },
    { label: "New project", icon: "plus", testid: "new-chat-menu-project", onSelect: () => elements.newProjectButton.click() },
  ]));
  return button;
}

/** Opens the new-conversation dialog with a worktree already chosen as where it runs. */
export async function startNewConversationIn(worktreeId) {
  preselectedWorktreeId = worktreeId;
  try { await chooseNewSessionHarness(); }
  finally { preselectedWorktreeId = null; }
}

async function chooseNewSessionHarness(references = null) {
  if (!state.harnesses.length) await loadHarnesses();
  const harnesses = state.harnesses.filter(({ runtimeConfigured }) => runtimeConfigured);
  const harnessId = await chooseOption({
    eyebrow: "New conversation",
    title: "Choose an agent",
    confirmLabel: "Continue",
    options: [
      { value: FULL_AUTO, label: "Full Auto", disabled: !harnesses.some(harness => harness.ready), hint: "Bob picks the agent and model from your available subscriptions." },
      ...harnesses.map((harness) => ({ value: harness.id, label: harness.label, icon: brandIcon(harness.id, `choice-option-icon ${harness.id}`), disabled: !harness.ready, hint: harness.ready ? "Bob Auto stays with this agent." : harness.unavailableReason })),
    ],
  });
  if (!harnessId) return false;
  return startNewHarnessConversation(harnessId, references);
}

// On the phone, "New" over a project's conversation list starts a conversation in that project, as its "+" does;
// on Home and Projects it keeps opening the New menu (its popovertarget).
document.querySelector("#phoneNewButton").addEventListener("click", (event) => {
  if (!document.body.classList.contains("view-sessions") || !state.activeProjectId) return;
  event.preventDefault();
  document.querySelector("#conversationSearchCreateButton").click();
});
window.addEventListener("harnesses-changed", renderNewSessionHarnesses);
renderNewSessionHarnesses();
elements.newSessionButton.addEventListener("click", () => chooseNewSessionHarness().catch((error) => toast.error(error.message)));
elements.cancelNewSessionNameButton.addEventListener("click", () => {
  state.newSessionDraft = null;
  elements.newSessionNameDialog.close();
});
elements.newSessionNameDialog.addEventListener("cancel", () => {
  state.newSessionDraft = null;
});
elements.newSessionBackButton.addEventListener("click", () => showWizardStep(wizardStep - 1));
elements.newSessionNextButton.addEventListener("click", () => showWizardStep(wizardStep + 1));
for (const marker of elements.newSessionStepList.querySelectorAll(".wizard-step")) {
  marker.addEventListener("click", () => showWizardStep(Number(marker.dataset.step)));
}
// Enter walks the wizard forward; only the last step, or Cmd/Ctrl+Enter, submits it.
elements.newSessionNameForm.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.metaKey || event.ctrlKey || wizardStep === WIZARD_STEPS.length) return;
  event.preventDefault();
  showWizardStep(wizardStep + 1);
});
elements.newSessionNameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const draft = state.newSessionDraft;
  const title = elements.newSessionNameInput.value.trim();
  const color = selectedSessionColor(elements.newSessionColorSwatches);
  if (!draft) return;
  const node = newSessionNodes.find((candidate) => candidate.id === elements.newSessionNodeSelect.value);
  if (!node || !node.online || !node.mapped) { showWizardStep(3); toast("Choose an online node with this project mapped"); return; }
  const secretIds = [...elements.newSessionSecretList.querySelectorAll("input:checked:not(:disabled)")].map(input => input.value);
  let worktreeId = elements.newSessionWorktreeSelect.value || null;
  const submit = elements.newSessionNameForm.querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  const submitLabel = submit.textContent;
  projectPicker.disabled = true;
  harnessSelect.disabled = true;
  try {
    if (classification.needsOther()) showWizardStep(2);
    const label = classification.value();
    const routingScope = draft.fullAuto ? "all" : "harness";
    const sessionId = crypto.randomUUID();
    const projectId = draft.projectId;
    const privateConversation = visibilitySelect.value === "private";
    const aidlcPrompt = await newSessionAidlcPrompt(projectId, {
      sessionId, engine: harnessIdFromPath(state.harnesses, draft.sessionPath || "new"), title: privateConversation ? "Private" : title || draft.defaultTitle, local: node.local,
    });
    if (privateConversation) await api(`/api/projects/${encodeURIComponent(projectId)}/sessions/private-start`, {
      method: "POST",
      body: JSON.stringify({ sessionId, nodeId: node.id, engine: harnessIdFromPath(state.harnesses, draft.sessionPath || "new"), title: title || draft.defaultTitle, secretAccountIds: secretIds }),
    });
    if (label) await api(`/api/projects/${encodeURIComponent(projectId)}/sessions/classification`, {
      method: "PUT",
      body: JSON.stringify({ sessionId, engine: harnessIdFromPath(state.harnesses, draft.sessionPath || "new"), classification: label }),
    });
    if (!elements.newSessionNameDialog.open || state.newSessionDraft !== draft || draft.projectId !== projectId) return;
    if (state.activeProjectId !== projectId) {
      rememberDraft();
      await selectProject(projectId);
      if (!elements.newSessionNameDialog.open || state.newSessionDraft !== draft || draft.projectId !== projectId) return;
    }
    // An assessment session works in the project folder, where the earlier ones wrote.
    if (newSessionRunsAssessment(projectId)) worktreeId = null;
    const worktree = state.worktrees.find((candidate) => candidate.id === worktreeId);
    if (worktreeId === NEW_WORKTREE && node.local && !privateConversation) {
      const pending = {
        projectId, sessionPath: draft.sessionPath, title: title || draft.defaultTitle, color,
        nodeId: node.id, secretIds, routingScope, prompts: [], worktree: null, error: null,
      };
      state.pendingWorktreeSessions.set(sessionId, pending);
      pending.ready = createConversationWorktree(projectId, pending.title).then(
        (created) => { pending.worktree = created; },
        (error) => { pending.error = error; },
      );
      worktreeId = null;
    }
    state.newSessionSecretAccountIds = secretIds;
    state.newSessionRoutingScope = routingScope;
    state.newSessionWorktreeId = worktreeId ?? "";
    state.activeNodeId = node.id;
    if (state.preferencesLoaded) savePreferencesInBackground({ activeNodeId: node.id });
    elements.newSessionNameDialog.close();
    state.newSessionDraft = null;
    state.activeSessionId = sessionId;
    addOptimisticSession(sessionId, draft.sessionPath, title || draft.defaultTitle, color, label, worktree);
    openSession(draft.sessionPath, title || draft.defaultTitle);
    // openSession first remembers the old composer, which may share the "new" path.
    if (aidlcPrompt) launchFirstMessage(sessionId, [aidlcPrompt, draft.referenceDraft].filter(Boolean).join("\n\n"));
    else if (draft.referenceDraft) {
      state.drafts.set(state.activeSessionPath, draft.referenceDraft);
      restoreDraft();
    }
    state.pendingSessionTitle = title || null;
    state.pendingSessionColor = color;
  } catch (error) {
    toast.error(error.message);
  } finally {
    submit.disabled = false;
    submit.textContent = submitLabel;
    projectPicker.disabled = false;
    harnessSelect.disabled = false;
  }
});
elements.newSessionNodeSelect.addEventListener("change", () => {
  renderNewSessionSecrets();
  renderNewSessionWorktrees(worktreeChosen ? elements.newSessionWorktreeSelect.value : null);
});
elements.newSessionNewWorktree.addEventListener("change", () => {
  worktreeChosen = true;
  renderNewSessionWorktrees(elements.newSessionNewWorktree.checked ? NEW_WORKTREE : "");
});
elements.newSessionWorktreeSelect.addEventListener("change", () => {
  worktreeChosen = true;
  renderNewSessionWorktrees(elements.newSessionWorktreeSelect.value);
});
