import { connectionResults, pickupText, renderAutomationsStep } from "./aidlc-flow.js";
import { keepImportedOn, preselectExisting, renderImportStep } from "./aidlc-import.js";
import { api } from "./api.js";
import { refreshProjectsQuietly } from "./project-selection.js";
import { loadSecretAccounts, secretAccounts } from "./secrets.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const STEPS = [
  { key: "connections", title: "Code & tasks", hint: "Choose where this project keeps its code and where its tasks are. They can be two different tools." },
  { key: "roles", title: "Default roles pool", hint: "Choose which human roles exist on this project. Missing roles collapse cleanly onto Tech Lead or automated QA." },
  { key: "scopes", title: "AWS AI-DLC scopes", hint: "Pick which awslabs/aidlc-workflows scopes are enabled and the default planning depth." },
  { key: "modules", title: "Delivery modules", hint: "Choose the kinds of work to automate. In the Automations step you decide who does each job and what starts it." },
  { key: "merge", title: "Merge classification", hint: "Decide what auto-merges after independent QA review and passing tests vs what stops for final human signoff." },
  { key: "identities", title: "Accounts & notifications", hint: "Which saved accounts the automations sign in with, and where they send you messages. This stays on this machine and never enters the repository." },
  { key: "import", title: "Your automations", hint: "Bring automations this project already has into the process, so AI-DLC does not create a second one for the same job." },
  { key: "automations", title: "Automations", hint: "How work moves through this project, who does each job and what starts it. Imported automations are shown in the job they do." },
  { key: "preview", title: "Preview & commit", hint: "Review the exact repo files and managed automations before committing into the project repository." },
];

/** Shown first, and only when the project already holds AI-DLC files. */
const EXISTING_STEP = { key: "existing", title: "Existing AI-DLC files", hint: "Decide whether to delete the AI-DLC files already in this project, or keep them." };

const wizardDialog = document.querySelector("#aidlcWizardDialog");
const wizardForm = document.querySelector("#aidlcWizardForm");
const wizardProjectLabel = document.querySelector("#aidlcWizardProjectLabel");
const wizardStepTitle = document.querySelector("#aidlcWizardStepTitle");
const wizardStepHint = document.querySelector("#aidlcWizardStepHint");
const wizardStepsEl = document.querySelector("#aidlcWizardSteps");
const wizardBody = document.querySelector("#aidlcWizardBody");
const wizardLegacyBanner = document.querySelector("#aidlcLegacyBanner");
const wizardLegacyList = document.querySelector("#aidlcLegacyList");
const wizardReplaceLegacy = document.querySelector("#aidlcReplaceLegacyCheckbox");
const wizardSelectRecommendedBtn = document.querySelector("#aidlcSelectRecommendedButton");
const wizardSyncRepoBtn = document.querySelector("#aidlcSyncRepoButton");
const wizardBackBtn = document.querySelector("#aidlcWizardBackButton");
const wizardNextBtn = document.querySelector("#aidlcWizardNextButton");
const wizardApplyBtn = document.querySelector("#aidlcWizardApplyButton");
const wizardCloseBtn = document.querySelector("#aidlcWizardCloseButton");
const wizardResultBox = document.querySelector("#aidlcWizardResult");

let catalogCache = null;
let wizardState = null;

async function getCatalog() {
  if (!catalogCache) catalogCache = await api("/api/aidlc/catalog");
  return catalogCache;
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function wizardSteps() {
  return wizardState.legacyDetected ? [EXISTING_STEP, ...STEPS] : STEPS;
}

function stepIndex() {
  return wizardSteps().findIndex((step) => step.key === wizardState.step);
}

function openStep(key) {
  wizardState.step = key;
  renderWizardStep().catch((error) => toast.error(error.message));
}

function moveStep(offset) {
  const next = wizardState && wizardSteps()[stepIndex() + offset];
  if (!next) return;
  wizardState.step = next.key;
  renderWizardStep().catch((error) => toast.error(error.message));
}

function renderStepMarkers() {
  wizardStepsEl.replaceChildren(...wizardSteps().map((step, index) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wizard-step";
    button.dataset.step = step.key;
    button.dataset.testid = `aidlc-step-${step.key}`;
    button.textContent = `${index + 1} · ${step.title}`;
    button.classList.toggle("active", step.key === wizardState.step);
    button.classList.toggle("done", index < stepIndex());
    button.addEventListener("click", () => openStep(step.key));
    li.append(button);
    return li;
  }));
}

function codeHost() {
  return wizardState.catalog.codeHosts.find((host) => host.id === wizardState.config.connections.code.provider);
}

function taskTracker() {
  return wizardState.catalog.taskTrackers.find((tracker) => tracker.id === wizardState.config.connections.tasks.provider);
}

/** Tasks kept on the code host use the implementer's account. */
function tasksShareCodeAccount() {
  const { code, tasks } = wizardState.config.connections;
  return code.provider === tasks.provider && code.provider !== "other";
}

function field(labelText, control, testid) {
  const label = document.createElement("label");
  label.textContent = labelText;
  control.dataset.testid = testid;
  label.append(control);
  return label;
}

function helpText(text) {
  return Object.assign(document.createElement("p"), { className: "muted compact-copy", textContent: text });
}

function connectionNotes(connection, required, example, testid) {
  const notes = document.createElement("textarea");
  notes.rows = 3;
  notes.maxLength = 4000;
  notes.value = connection.notes;
  notes.placeholder = required ? "Its address and API, the variables its account has, and how to propose or update things there" : `Example: ${example}`;
  notes.addEventListener("input", () => { connection.notes = notes.value; });
  return [
    field(required ? "How to reach it" : "Extra rules (optional)", notes, testid),
    helpText(`${required ? "The automations follow this to work with it." : "Plain sentences that every automation reads before it works here. Leave it empty if you have none."} Saved in the repository, so never put a secret here.`),
  ];
}

const PICKUP_WAYS = [["label", "it has a label"], ["status", "it is moved to a status, column or list"], ["assignee", "it is assigned to someone"]];

/** What makes the AI start a task, and the labels that stop it. */
function pickupRows() {
  const { config } = wizardState;
  const { pickup } = config.connections.tasks;
  const sentence = helpText("");
  sentence.dataset.testid = "aidlc-pickup-summary";
  const paint = () => { sentence.textContent = `The AI starts working on a ${taskTracker().item} when it ${pickupText(config)}. Creating one is not enough, and it ignores every other one.`; };
  const way = document.createElement("select");
  way.append(...PICKUP_WAYS.map(([id, text]) => new Option(text, id)));
  way.value = pickup.by;
  way.addEventListener("change", () => { pickup.by = way.value; pickup.value = ""; renderWizardStep().catch((error) => toast.error(error.message)); });
  const textInput = (value, onInput) => {
    const input = document.createElement("input");
    input.value = value;
    input.addEventListener("input", () => { onInput(input.value.trim()); paint(); });
    return input;
  };
  const names = { label: "Label name", status: "Status, column or list name", assignee: "User name" };
  const value = pickup.by === "label" ? textInput(config.labels.aiTask, (text) => { config.labels.aiTask = text; }) : textInput(pickup.value, (text) => { pickup.value = text; });
  paint();
  return [
    field("The AI starts a task when", way, "aidlc-pickup-by"),
    field(names[pickup.by], value, "aidlc-pickup-value"),
    sentence,
    field("Label the AI adds when it needs your decision", textInput(config.labels.needsDecision, (text) => { config.labels.needsDecision = text; }), "aidlc-label-needs-decision"),
    field("Label you add to make the AI leave something alone", textInput(config.labels.keepOpen, (text) => { config.labels.keepOpen = text; }), "aidlc-label-keep-open"),
  ];
}

function connectionSelect(options, connection, onChange) {
  const select = document.createElement("select");
  select.append(...options.map((option) => new Option(option.label, option.id)));
  select.value = connection.provider;
  select.addEventListener("change", () => {
    connection.provider = select.value;
    onChange();
    renderWizardStep().catch((error) => toast.error(error.message));
  });
  return select;
}

function renderConnectionsStep(container) {
  const { code, tasks } = wizardState.config.connections;
  const { bindings } = wizardState;
  const section = (title, ...rows) => {
    const box = document.createElement("section");
    box.className = "aidlc-connection";
    box.append(Object.assign(document.createElement("strong"), { textContent: title }), ...rows);
    return box;
  };

  const repository = document.createElement("input");
  repository.value = bindings.repoSlug ?? "";
  repository.placeholder = codeHost().repositoryPlaceholder;
  repository.addEventListener("input", () => { bindings.repoSlug = repository.value.trim() || null; });
  // Another tool needs other accounts, so the ones chosen for the previous tool are let go.
  const codeRows = [
    field("Code host", connectionSelect(wizardState.catalog.codeHosts, code, () => { bindings.implementerAccountId = null; bindings.reviewerAccountId = null; }), "aidlc-code-provider"),
    field("Repository (empty: the project's own remote)", repository, "aidlc-repo-slug-input"),
    ...connectionNotes(code, code.provider === "other", "Run make test before you propose a change. Branch names start with ai/.", "aidlc-code-notes"),
  ];
  if (!codeHost().hasMergeGate) {
    codeRows.push(Object.assign(document.createElement("p"), { className: "muted compact-copy", textContent: `Automatic merging works only on GitHub. Here you merge every ${codeHost().change} yourself after the reviewer approves it.` }));
  }

  const location = document.createElement("input");
  location.value = tasks.location;
  location.placeholder = taskTracker().locationPlaceholder;
  location.addEventListener("input", () => { tasks.location = location.value.trim(); });
  container.append(
    section("Code", ...codeRows),
    section("Tasks",
      field("Task tool", connectionSelect(wizardState.catalog.taskTrackers, tasks, () => { bindings.tasksAccountId = null; tasks.location = ""; tasks.pickup = { by: "label", value: "" }; }), "aidlc-tasks-provider"),
      field(taskTracker().locationLabel, location, "aidlc-tasks-location"),
      ...pickupRows(),
      ...connectionNotes(tasks, tasks.provider === "other", "Use the issue type Story. Move a task to Done only after the release.", "aidlc-tasks-notes")),
  );
}

function renderRolesStep(container) {
  const grid = document.createElement("div");
  grid.className = "aidlc-card-grid";
  grid.dataset.testid = "aidlc-roles-list";
  for (const role of wizardState.catalog.roles) {
    const checked = wizardState.config.rolesPool.includes(role.id);
    const label = document.createElement("label");
    label.className = `aidlc-option-card${checked ? " selected" : ""}`;
    const head = document.createElement("div");
    head.className = "aidlc-option-head";
    const titleWrap = document.createElement("span");
    titleWrap.className = "aidlc-option-title";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.dataset.testid = `aidlc-role-${role.id}`;
    input.addEventListener("change", () => {
      const next = new Set(wizardState.config.rolesPool);
      if (input.checked) next.add(role.id);
      else if (next.size > 1) next.delete(role.id);
      else { input.checked = true; toast("Keep at least one role"); return; }
      wizardState.config.rolesPool = [...next];
      label.classList.toggle("selected", input.checked);
    });
    titleWrap.append(input, document.createTextNode(role.label));
    head.append(titleWrap);
    if (role.recommended) {
      const badge = document.createElement("span");
      badge.className = "aidlc-badge";
      badge.textContent = "Recommended";
      head.append(badge);
    }
    const desc = document.createElement("div");
    desc.textContent = role.summary;
    const ex = document.createElement("div");
    ex.className = "aidlc-example";
    ex.textContent = `Example: ${role.example}`;
    label.append(head, desc, ex);
    grid.append(label);
  }
  container.append(grid);
}

/** What the awslabs/aidlc-workflows depth levels change: how much is asked and written before any code. */
const DEPTHS = {
  minimal: "Minimal: about 2–4 questions per planning stage and short documents. For bug fixes and small, well-understood changes.",
  standard: "Standard: about 5–8 questions per planning stage and full documents at moderate detail. For most features.",
  comprehensive: "Comprehensive: about 8–12 or more questions per planning stage and deep analysis. For large, risky or regulated work.",
};

function renderScopesStep(container) {
  const depthRow = document.createElement("label");
  depthRow.textContent = "Default depth ";
  const depthSelect = document.createElement("select");
  depthSelect.dataset.testid = "aidlc-depth-select";
  for (const depth of ["minimal", "standard", "comprehensive"]) {
    depthSelect.append(new Option(depth[0].toUpperCase() + depth.slice(1), depth));
  }
  depthSelect.value = wizardState.config.defaultDepth;
  depthSelect.addEventListener("change", () => { wizardState.config.defaultDepth = depthSelect.value; });
  depthRow.append(depthSelect);
  const depthHelp = helpText("");
  depthHelp.dataset.testid = "aidlc-depth-help";
  const explainDepth = () => { depthHelp.textContent = `${DEPTHS[depthSelect.value]} It applies to every kind of work below, and you can ask for another depth in any conversation.`; };
  depthSelect.addEventListener("change", explainDepth);
  explainDepth();

  const skipRow = document.createElement("label");
  skipRow.className = "checkbox-row";
  const skipInput = document.createElement("input");
  skipInput.type = "checkbox";
  skipInput.checked = wizardState.config.allowSkipPerConversation;
  skipInput.dataset.testid = "aidlc-allow-skip-checkbox";
  skipInput.addEventListener("change", () => { wizardState.config.allowSkipPerConversation = skipInput.checked; });
  skipRow.append(skipInput, document.createTextNode("Allow skipping AI-DLC per conversation (direct chat escape hatch)"));

  const grid = document.createElement("div");
  grid.className = "aidlc-card-grid";
  grid.dataset.testid = "aidlc-scopes-list";
  for (const workType of wizardState.catalog.workTypes.filter((item) => item.id !== "auto")) {
    const checked = wizardState.config.enabledScopes.includes(workType.id);
    const label = document.createElement("label");
    label.className = `aidlc-option-card${checked ? " selected" : ""}`;
    const head = document.createElement("div");
    head.className = "aidlc-option-head";
    const titleWrap = document.createElement("span");
    titleWrap.className = "aidlc-option-title";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.dataset.testid = `aidlc-scope-${workType.id}`;
    input.addEventListener("change", () => {
      const next = new Set(wizardState.config.enabledScopes);
      if (input.checked) next.add(workType.id);
      else if (next.size > 1) next.delete(workType.id);
      else { input.checked = true; toast("Keep at least one scope"); return; }
      wizardState.config.enabledScopes = [...next];
      label.classList.toggle("selected", input.checked);
    });
    titleWrap.append(input, document.createTextNode(workType.label));
    head.append(titleWrap);
    if (workType.recommended) {
      const badge = document.createElement("span");
      badge.className = "aidlc-badge";
      badge.textContent = "Recommended";
      head.append(badge);
    }
    const desc = document.createElement("div");
    desc.textContent = workType.summary;
    const ex = document.createElement("div");
    ex.className = "aidlc-example";
    ex.textContent = `Example: ${workType.example}`;
    label.append(head, desc, ex);
    grid.append(label);
  }
  container.append(depthRow, depthHelp, skipRow, grid);
}

function renderModulesStep(container) {
  const grid = document.createElement("div");
  grid.className = "aidlc-card-grid";
  grid.dataset.testid = "aidlc-modules-list";
  for (const mod of wizardState.catalog.modules) {
    const modConfig = wizardState.config.modules[mod.id];
    const label = document.createElement("label");
    label.className = `aidlc-option-card${modConfig.enabled ? " selected" : ""}`;
    const head = document.createElement("div");
    head.className = "aidlc-option-head";
    const titleWrap = document.createElement("span");
    titleWrap.className = "aidlc-option-title";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = modConfig.enabled;
    input.dataset.testid = `aidlc-module-${mod.id}`;
    input.addEventListener("change", () => {
      modConfig.enabled = input.checked;
      label.classList.toggle("selected", input.checked);
    });
    titleWrap.append(input, document.createTextNode(mod.label));
    head.append(titleWrap);
    if (mod.recommended) {
      const badge = document.createElement("span");
      badge.className = "aidlc-badge";
      badge.textContent = "Recommended";
      head.append(badge);
    }
    const desc = document.createElement("div");
    desc.textContent = mod.summary;
    const ex = document.createElement("div");
    ex.className = "aidlc-example";
    ex.textContent = `Example: ${mod.example}`;
    label.append(head, desc, ex);
    grid.append(label);
  }
  container.append(grid);
}

function renderMergePolicyStep(container) {
  if (!codeHost().hasMergeGate) {
    const note = document.createElement("p");
    note.className = "aidlc-suggestion-banner";
    note.dataset.testid = "aidlc-merge-by-person";
    note.textContent = `Nothing merges by itself on ${codeHost().label}: you merge every ${codeHost().change} after the reviewer approves it.`;
    container.append(note);
    return;
  }
  const wrap = document.createElement("div");
  wrap.dataset.testid = "aidlc-merge-policy";
  wrap.style.display = "grid";
  wrap.style.gap = "10px";

  const categories = [
    ["hotfix", "Hotfixes (urgent production fixes)"],
    ["small_fix", "Small bug fixes"],
    ["non_user_facing", "Non-user-facing changes (internal refactors, tests, plumbing)"],
    ["non_security", "Non-security changes only"],
  ];
  const catHeading = document.createElement("strong");
  catHeading.textContent = "Auto-merge eligible categories (when QA approves and tests pass)";
  wrap.append(catHeading);

  for (const [id, text] of categories) {
    const row = document.createElement("label");
    row.className = "checkbox-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = wizardState.config.mergePolicy.autoMergeCategories.includes(id);
    input.dataset.testid = `aidlc-automerge-${id}`;
    input.addEventListener("change", () => {
      const next = new Set(wizardState.config.mergePolicy.autoMergeCategories);
      if (input.checked) next.add(id);
      else next.delete(id);
      wizardState.config.mergePolicy.autoMergeCategories = [...next];
    });
    row.append(input, document.createTextNode(text));
    wrap.append(row);
  }

  const guardHeading = document.createElement("strong");
  guardHeading.textContent = "Always require final human signoff";
  wrap.append(guardHeading);
  const guards = [
    ["requireHumanSignoffForUserFacing", "User-facing features or behavior changes"],
    ["requireHumanSignoffForSecurity", "Security, auth, permissions, or credential changes"],
    ["requireHumanSignoffOnAmbiguous", "Ambiguous, large, or protected-path diffs"],
  ];
  for (const [key, text] of guards) {
    const row = document.createElement("label");
    row.className = "checkbox-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(wizardState.config.mergePolicy[key]);
    input.dataset.testid = `aidlc-guard-${key}`;
    input.addEventListener("change", () => { wizardState.config.mergePolicy[key] = input.checked; });
    row.append(input, document.createTextNode(text));
    wrap.append(row);
  }
  container.append(wrap);
}

function accountSelect(labelText, testid, currentValue, onChange, providers = []) {
  const select = document.createElement("select");
  select.append(new Option("Choose an account", ""));
  for (const account of secretAccounts) {
    if (providers.length && !providers.includes(account.provider) && account.id !== currentValue) continue;
    select.append(new Option(`${account.label} (${account.provider})`, account.id));
  }
  select.value = currentValue ?? "";
  select.addEventListener("change", () => onChange(select.value || null));
  return field(labelText, select, testid);
}

function accountSection(title, purpose, ...rows) {
  const box = document.createElement("section");
  box.className = "aidlc-connection";
  box.append(Object.assign(document.createElement("strong"), { textContent: title }), helpText(purpose), ...rows);
  return box;
}

const CHANNELS = [["none", "Nowhere: I read the reports in their conversations"], ["ntfy", "ntfy"], ["telegram", "Telegram"], ["slack", "Slack"], ["other", "Another way"]];

function notificationRows() {
  const { bindings } = wizardState;
  const { notifications } = bindings;
  const channel = document.createElement("select");
  channel.append(...CHANNELS.map(([id, text]) => new Option(text, id)));
  channel.value = notifications.channel;
  channel.addEventListener("change", () => {
    bindings.notifications = { channel: channel.value, serviceId: channel.value === "ntfy" ? wizardState.ntfyServices[0]?.id ?? null : null, destination: "" };
    bindings.notificationsAccountId = null;
    renderWizardStep().catch((error) => toast.error(error.message));
  });
  const destination = (label, placeholder, control = document.createElement("input")) => {
    control.value = notifications.destination;
    control.placeholder = placeholder;
    control.addEventListener("input", () => { notifications.destination = control.value.trim(); });
    return field(label, control, "aidlc-notify-destination");
  };
  const account = (label) => accountSelect(label, "aidlc-binding-notifications", bindings.notificationsAccountId, (val) => { bindings.notificationsAccountId = val; });
  const rows = [field("Send messages to", channel, "aidlc-notify-channel")];
  if (notifications.channel === "ntfy") {
    const server = document.createElement("select");
    server.append(...wizardState.ntfyServices.map((service) => new Option(service.name, service.id)));
    server.value = notifications.serviceId ?? "";
    server.addEventListener("change", () => { notifications.serviceId = server.value; });
    rows.push(field("ntfy server", server, "aidlc-notify-server"), destination("Topic (required)", "for example my-project"));
    if (!wizardState.ntfyServices.length) rows.push(helpText("No ntfy server is saved yet. Add one in Settings → Notifications, then reopen this wizard."));
  }
  if (notifications.channel === "telegram") rows.push(destination("Chat ID or @channel name", "@my_team"), account("Bot account (Custom, with TELEGRAM_BOT_TOKEN)"));
  if (notifications.channel === "slack") rows.push(destination("Channel (empty: the webhook's own)", "#releases"), account("Slack account (Custom, with SLACK_WEBHOOK_URL or SLACK_BOT_TOKEN)"));
  if (notifications.channel === "other") rows.push(destination("How to send a message", "Post to the Teams webhook in $TEAMS_WEBHOOK_URL", document.createElement("textarea")), account("Account with what it needs (optional)"));
  return rows;
}

function renderIdentitiesStep(container) {
  const { bindings } = wizardState;
  const host = codeHost();
  const tracker = taskTracker();
  const wrap = document.createElement("div");
  wrap.className = "aidlc-accounts";
  wrap.dataset.testid = "aidlc-identities";
  wrap.append(
    helpText("An account is a saved sign-in from Settings → Secrets. The automations use it instead of your own login. If one is missing, add it there and reopen this wizard."),
    accountSection(`The AI developer on ${host.label}`, `Reads the code, pushes changes and opens every ${host.change} as this user${tasksShareCodeAccount() ? `, and reads and updates each ${tracker.item}` : ""}. It needs: ${host.permissions}.`,
      accountSelect(host.accountHint, "aidlc-binding-implementer", bindings.implementerAccountId, (val) => { bindings.implementerAccountId = val; }, host.accountProviders)),
    accountSection(`The AI reviewer on ${host.label}`, `Reviews and approves as this user. Use a different ${host.label} user than the developer, because nobody can approve their own ${host.change}. If you leave it empty, the developer account reviews and ${host.hasMergeGate ? "nothing can merge by itself" : "its approval does not count"}.`,
      accountSelect(host.accountHint, "aidlc-binding-reviewer", bindings.reviewerAccountId, (val) => { bindings.reviewerAccountId = val; }, host.accountProviders)),
  );
  if (!tasksShareCodeAccount()) {
    wrap.append(accountSection(`Tasks in ${tracker.label}`, `Reads, creates and updates each ${tracker.item} as this user. It needs: ${tracker.permissions}.`,
      accountSelect(tracker.accountHint, "aidlc-binding-tasks", bindings.tasksAccountId, (val) => { bindings.tasksAccountId = val; }, tracker.accountProviders)));
  }
  wrap.append(accountSection("Notifications", "Where the status report, release and release-notes automations send their messages. The other automations send none.", ...notificationRows()));
  container.append(wrap);
}

async function loadPreview() {
  await wizardState.existingReady;
  return api(`/api/projects/${encodeURIComponent(wizardState.project.id)}/aidlc/preview`, {
    method: "POST",
    // The step itself shows what is still missing.
    quietStatuses: [400],
    body: JSON.stringify({
      config: wizardState.config,
      bindings: wizardState.bindings,
      replaceLegacy: wizardReplaceLegacy.checked,
    }),
  });
}

/** Joint Bob can create webhooks at GitHub and GitLab, with an account it may use there. */
function canConnect() {
  const { code, tasks } = wizardState.config.connections;
  const { implementerAccountId, tasksAccountId } = wizardState.bindings;
  const creates = (provider) => provider === "github" || provider === "gitlab";
  return Boolean(creates(code.provider) && implementerAccountId || creates(tasks.provider) && tasksAccountId);
}

function showConnections(connections, leftovers, failed = []) {
  const nameOf = (slotKey) => wizardState.catalog.modules.flatMap((module) => module.jobs).find((job) => job.slotKey === slotKey).name;
  wizardResultBox.hidden = false;
  const named = (items) => items.map((item) => ({ ...item, name: nameOf(item.slotKey) }));
  wizardResultBox.append(...connectionResults(named(connections), leftovers, named(failed)));
}

const flowContext = {
  get wizard() { return wizardState; },
  codeHost, taskTracker, canConnect, loadPreview, showConnections, unfinishedNote, openStep,
  rerender() {
    const top = wizardBody.scrollTop;
    renderWizardStep().then(() => { wizardBody.scrollTop = top; }).catch((error) => toast.error(error.message));
  },
};

/** What still has to be filled in before saving, with the way to the step that has it. */
function unfinishedNote(message) {
  const note = document.createElement("div");
  note.className = "aidlc-warning";
  note.dataset.testid = "aidlc-unfinished";
  const open = Object.assign(document.createElement("button"), { type: "button", className: "ghost compact", textContent: "Fill it in" });
  open.dataset.testid = "aidlc-unfinished-open";
  open.addEventListener("click", () => openStep("identities"));
  note.append(`Before you can save: ${message} `, open);
  return note;
}

async function renderPreviewStep(container) {
  const wrap = document.createElement("div");
  wrap.dataset.testid = "aidlc-preview-panel";
  wrap.textContent = "Building preview...";
  container.append(wrap);
  const preview = await loadPreview();
  wrap.replaceChildren();
  const summary = document.createElement("p");
  const kept = [...new Set(Object.values(wizardState.bindings.existing).flat().map((link) => link.name))];
  if (preview.missing) wrap.append(unfinishedNote(preview.missing));
  summary.textContent = `Saving writes ${preview.filesToWrite.length} files to the repository and leaves AI-DLC running ${preview.automationsCount} automations of its own.`;
  wrap.append(summary);
  if (wizardState.existingErrors.length) {
    const unread = document.createElement("p");
    unread.className = "aidlc-warning";
    unread.textContent = `Some automations of this project could not be read, so check for duplicates before you save. ${wizardState.existingErrors.join(" ")}`;
    wrap.append(unread);
  }
  if (kept.length) wrap.append(Object.assign(document.createElement("p"), { textContent: `Your own automations keep doing their jobs, unchanged: ${kept.join(", ")}.` }));

  const filesTitle = document.createElement("strong");
  filesTitle.textContent = "Files committed to repository";
  const filesList = document.createElement("ul");
  filesList.className = "aidlc-preview-list";
  for (const file of preview.filesToWrite) {
    const li = document.createElement("li");
    li.textContent = `${file.path} — ${file.summary}`;
    filesList.append(li);
  }
  wrap.append(filesTitle, filesList);

  if (preview.pathsToDelete.length) {
    const delTitle = document.createElement("strong");
    delTitle.textContent = `Paths to delete (${preview.pathsToDelete.length})`;
    const delList = document.createElement("ul");
    delList.className = "aidlc-preview-list";
    for (const rel of preview.pathsToDelete) {
      const li = document.createElement("li");
      li.textContent = rel;
      delList.append(li);
    }
    wrap.append(delTitle, delList);
  }
}

async function renderWizardStep() {
  if (!wizardState) return;
  const steps = wizardSteps();
  const index = stepIndex();
  wizardStepTitle.textContent = steps[index].title;
  wizardStepHint.textContent = steps[index].hint;
  renderStepMarkers();
  const last = index === steps.length - 1;
  wizardBackBtn.disabled = index === 0;
  wizardNextBtn.hidden = last;
  // A configured project can save from any step; a new one reviews the preview first.
  wizardApplyBtn.hidden = !wizardState.enabled && !last;
  wizardApplyBtn.textContent = wizardState.enabled ? "Save changes" : "Commit & Sync AI-DLC";
  wizardForm.classList.toggle("wide", wizardState.step === "automations");
  wizardLegacyBanner.hidden = wizardState.step !== "existing";
  // A change on the Automations step redraws in place, so the window does not jump.
  if (wizardState.step !== "automations") wizardBody.replaceChildren();

  if (wizardState.step === "connections") renderConnectionsStep(wizardBody);
  else if (wizardState.step === "roles") renderRolesStep(wizardBody);
  else if (wizardState.step === "scopes") renderScopesStep(wizardBody);
  else if (wizardState.step === "modules") renderModulesStep(wizardBody);
  else if (wizardState.step === "merge") renderMergePolicyStep(wizardBody);
  else if (wizardState.step === "identities") renderIdentitiesStep(wizardBody);
  else if (wizardState.step === "import") await renderImportStep(wizardBody, flowContext);
  else if (wizardState.step === "automations" || wizardState.step === "preview") {
    try { await (wizardState.step === "automations" ? renderAutomationsStep(wizardBody, flowContext) : renderPreviewStep(wizardBody)); }
    catch (error) {
      // The server refuses unfinished settings; its message says which step to complete.
      wizardBody.replaceChildren(Object.assign(document.createElement("p"), { className: "aidlc-suggestion-banner", textContent: error.cause ? error.cause.message : error.message }));
    }
  }
}

async function loadExisting(wizard) {
  try {
    const { existing, byName, errors } = await api(`/api/projects/${encodeURIComponent(wizard.project.id)}/aidlc/existing`);
    wizard.existing = existing;
    wizard.comparedByName = byName;
    wizard.existingErrors = errors;
    preselectExisting(wizard);
  } catch (error) {
    wizard.existingErrors = [error.message];
  }
}

export async function openAidlcWizard(project, { slotKey = null } = {}) {
  const [catalog, status, , ntfy] = await Promise.all([
    getCatalog(),
    api(`/api/projects/${encodeURIComponent(project.id)}/aidlc`),
    loadSecretAccounts().catch(() => {}),
    api("/api/ntfy/services"),
  ]);
  wizardState = {
    project,
    catalog,
    enabled: status.enabled,
    legacyDetected: status.legacyDetected,
    legacyPaths: status.legacyPaths,
    config: deepClone(status.config),
    bindings: deepClone(status.bindings),
    managed: status.managedAutomations,
    openSlots: new Set(slotKey ? [slotKey] : []),
    // Automations the project already has, read from every machine while the first steps are filled in.
    existing: [],
    existingErrors: [],
    comparedByName: false,
    preselected: new Set(),
    connect: true,
    ntfyServices: ntfy.services,
    // A configured project opens on the automations map, the part people come back to change.
    step: status.enabled ? "automations" : status.legacyDetected ? "existing" : "connections",
  };
  wizardState.existingReady = loadExisting(wizardState);
  wizardProjectLabel.textContent = `AI-DLC · ${project.name}`;
  wizardSyncRepoBtn.hidden = !status.enabled;
  // These folders can hold a current install and its specs, so deleting them is always the person's own choice.
  wizardReplaceLegacy.checked = false;
  wizardLegacyList.textContent = status.legacyPaths.join(", ");
  wizardResultBox.hidden = true;
  wizardResultBox.replaceChildren();
  wizardDialog.showModal();
  await renderWizardStep();
}

wizardSelectRecommendedBtn.addEventListener("click", () => {
  if (!wizardState) return;
  wizardState.config = { ...deepClone(wizardState.catalog.recommended), connections: wizardState.config.connections, labels: wizardState.config.labels };
  keepImportedOn(wizardState);
  toast("Applied all recommended AI-DLC defaults");
  renderWizardStep().catch((error) => toast.error(error.message));
});

wizardSyncRepoBtn.addEventListener("click", async () => {
  if (!wizardState) return;
  wizardSyncRepoBtn.disabled = true;
  try {
    // Only reads the file. Saving is a step of its own, after the person has seen who does each job.
    const { config } = await api(`/api/projects/${encodeURIComponent(wizardState.project.id)}/aidlc`);
    await wizardState.existingReady;
    wizardState.config = deepClone(config);
    keepImportedOn(wizardState);
    preselectExisting(wizardState);
    toast("Read .aidlc/config.json. Check the Automations step, then choose Save changes.");
    renderWizardStep().catch((error) => toast.error(error.message));
  } catch (error) {
    toast.error(error.message);
  } finally {
    wizardSyncRepoBtn.disabled = false;
  }
});

wizardBackBtn.addEventListener("click", () => moveStep(-1));

wizardNextBtn.addEventListener("click", () => moveStep(1));

wizardCloseBtn.addEventListener("click", () => wizardDialog.close());

wizardForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!wizardState) return;
  wizardApplyBtn.disabled = true;
  try {
    await wizardState.existingReady;
    const result = await api(`/api/projects/${encodeURIComponent(wizardState.project.id)}/aidlc/apply`, {
      method: "POST",
      body: JSON.stringify({
        config: wizardState.config,
        bindings: wizardState.bindings,
        replaceLegacy: wizardReplaceLegacy.checked,
        commit: true,
        connect: wizardState.connect && canConnect(),
      }),
    });
    wizardState.enabled = true;
    wizardState.legacyDetected = false;
    wizardState.managed = result.managedAutomations;
    if (wizardState.step === "existing") wizardState.step = "automations";
    wizardReplaceLegacy.checked = false;
    wizardSyncRepoBtn.hidden = false;
    state.projects = state.projects.map((item) => item.id === wizardState.project.id ? { ...item, aidlcEnabled: true } : item);
    wizardResultBox.hidden = false;
    wizardResultBox.replaceChildren();
    const headline = document.createElement("strong");
    headline.textContent = result.repo.committed
      ? `AI-DLC committed (${result.repo.commitSha.slice(0, 7)}) and ${result.managedAutomations.length} managed automations synced.`
      : `AI-DLC files written and ${result.managedAutomations.length} managed automations synced.`;
    wizardResultBox.append(headline);
    if (result.repo.committed) {
      const push = document.createElement("p");
      push.textContent = "The commit is local. Push it so the rest of the team and the automations have it.";
      wizardResultBox.append(push);
    }
    showConnections(result.connections, result.leftovers, result.failed);
    toast("AI-DLC configured for project");
    await renderWizardStep();
    await refreshProjectsQuietly();
  } catch (error) {
    toast.error(error.message);
  } finally {
    wizardApplyBtn.disabled = false;
  }
});

// --- New Conversation dialog: is this conversation managed by AI-DLC? ---

const newSessionSection = document.querySelector("#newSessionAidlcSection");
const newSessionCheckbox = document.querySelector("#newSessionAidlcCheckbox");
const newSessionRequiredNote = document.querySelector("#newSessionAidlcRequired");
const newSessionFields = document.querySelector("#newSessionAidlcFields");
const newSessionTypeSelect = document.querySelector("#newSessionAidlcType");
const newSessionRolesBox = document.querySelector("#newSessionAidlcRoles");
const newSessionSpecsInput = document.querySelector("#newSessionAidlcSpecs");
const newSessionSuggestion = document.querySelector("#newSessionAidlcSuggestion");
const CLASSIFY_DELAY_MS = 600;

/** Project the dialog offers AI-DLC for, or null. */
let newSessionProjectId = null;
/** The last classification, with the text it was made for. */
let classified = null;
let classifyTimer = null;
let syncGeneration = 0;

function workTypeLabel(id) {
  return catalogCache.workTypes.find((item) => item.id === id).label;
}

function roleLabel(id) {
  return catalogCache.roles.find((item) => item.id === id).label;
}

/** The automatic answer stays in view after an override, so it is easy to go back to. */
function renderClassification(message = "") {
  const automatic = newSessionTypeSelect.querySelector('option[value="auto"]');
  automatic.textContent = classified ? `Automatic: ${workTypeLabel(classified.suggestion.workType)}` : "Automatic";
  newSessionRolesBox.querySelector("[data-roles-auto-text]").textContent = classified
    ? `Ask me in the conversation (suggested: ${classified.suggestion.roles.map(roleLabel).join(", ")})`
    : "Ask me in the conversation";
  if (message) newSessionSuggestion.textContent = message;
  else if (!classified) newSessionSuggestion.textContent = "Describe the work and it is classified automatically. You can change the type.";
  else if (newSessionTypeSelect.value === "auto") newSessionSuggestion.textContent = classified.suggestion.reason;
  else newSessionSuggestion.textContent = `You chose ${workTypeLabel(newSessionTypeSelect.value)}. Automatic suggestion: ${workTypeLabel(classified.suggestion.workType)}.`;
}

async function classifyNewSession() {
  const projectId = newSessionProjectId;
  const specs = newSessionSpecsInput.value.trim();
  classified = null;
  if (!specs) { renderClassification(); return; }
  renderClassification("Classifying…");
  try {
    const suggestion = await api(`/api/projects/${encodeURIComponent(projectId)}/aidlc/suggest`, {
      method: "POST",
      body: JSON.stringify({ initialSpecs: specs }),
    });
    if (projectId !== newSessionProjectId || specs !== newSessionSpecsInput.value.trim()) return;
    classified = { specs, suggestion };
    renderClassification();
  } catch (error) {
    if (projectId === newSessionProjectId) renderClassification(`Could not classify: ${error.message}`);
  }
}

newSessionCheckbox.addEventListener("change", () => { newSessionFields.hidden = !newSessionCheckbox.checked; });
newSessionTypeSelect.addEventListener("change", () => renderClassification());
newSessionSpecsInput.addEventListener("input", () => {
  clearTimeout(classifyTimer);
  classifyTimer = setTimeout(() => { void classifyNewSession(); }, CLASSIFY_DELAY_MS);
});

function roleCheckbox(testid, text, title = "") {
  const label = document.createElement("label");
  label.className = "checkbox-row";
  label.title = title;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.testid = testid;
  const caption = document.createElement("span");
  caption.textContent = text;
  label.append(input, caption);
  return { label, input, caption };
}

function renderNewSessionRoles(roles) {
  const auto = roleCheckbox("new-session-aidlc-roles-auto", "Ask me in the conversation");
  auto.input.checked = true;
  auto.caption.dataset.rolesAutoText = "";
  const people = roles.map((role) => {
    const person = roleCheckbox(`new-session-aidlc-role-${role.id}`, role.label, `Asked about ${role.asks}`);
    person.input.dataset.roleId = role.id;
    person.input.addEventListener("change", () => { auto.input.checked = !people.some((entry) => entry.input.checked); });
    return person;
  });
  auto.input.addEventListener("change", () => {
    if (auto.input.checked) people.forEach((person) => { person.input.checked = false; });
    else auto.input.checked = !people.some((person) => person.input.checked);
  });
  newSessionRolesBox.replaceChildren(auto.label, ...people.map((person) => person.label));
}

export async function syncNewSessionAidlc(projectId) {
  const generation = ++syncGeneration;
  clearTimeout(classifyTimer);
  newSessionProjectId = null;
  classified = null;
  newSessionSection.hidden = true;
  if (!state.projects.find((project) => project.id === projectId)?.aidlcEnabled) return;
  const [catalog, status] = await Promise.all([
    getCatalog(),
    api(`/api/projects/${encodeURIComponent(projectId)}/aidlc`),
  ]);
  if (generation !== syncGeneration || !status.enabled) return;
  newSessionProjectId = projectId;
  newSessionSpecsInput.value = "";
  newSessionTypeSelect.replaceChildren(...catalog.workTypes
    .filter((item) => item.id === "auto" || status.config.enabledScopes.includes(item.id))
    .map((item) => new Option(item.label, item.id)));
  newSessionTypeSelect.value = "auto";
  renderNewSessionRoles(catalog.roles);
  const required = !status.config.allowSkipPerConversation;
  newSessionCheckbox.checked = true;
  newSessionCheckbox.disabled = required;
  newSessionRequiredNote.hidden = !required;
  newSessionFields.hidden = false;
  renderClassification();
  newSessionSection.hidden = false;
}

/** The first message of an AI-DLC conversation, or null when AI-DLC does not manage it. */
export async function newSessionAidlcPrompt(projectId) {
  if (newSessionProjectId !== projectId || !newSessionCheckbox.checked) return null;
  const initialSpecs = newSessionSpecsInput.value.trim();
  const people = [...newSessionRolesBox.querySelectorAll("input[data-role-id]:checked")].map((input) => input.dataset.roleId);
  const { prompt } = await api(`/api/projects/${encodeURIComponent(projectId)}/aidlc/launch-prompt`, {
    method: "POST",
    body: JSON.stringify({
      workType: newSessionTypeSelect.value,
      roles: people.length ? people : "auto",
      initialSpecs,
      ...(classified?.specs === initialSpecs ? { suggestion: classified.suggestion } : {}),
    }),
  });
  return prompt;
}
