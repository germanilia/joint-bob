import { api } from "./api.js";
import { refreshProjectsQuietly } from "./project-selection.js";
import { loadSecretAccounts, secretAccounts } from "./secrets.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const STEPS = [
  { key: "connections", title: "Code & tasks", hint: "Choose where this project keeps its code and where its tasks are. They can be two different tools." },
  { key: "roles", title: "Default roles pool", hint: "Choose which human roles exist on this project. Missing roles collapse cleanly onto Tech Lead or automated QA." },
  { key: "scopes", title: "AWS AI-DLC scopes", hint: "Pick which awslabs/aidlc-workflows scopes are enabled and the default planning depth." },
  { key: "modules", title: "Delivery modules", hint: "Toggle which Part 2 automation modules run after handoff. You adjust each automation in the Automations step." },
  { key: "merge", title: "Merge classification", hint: "Decide what auto-merges after independent QA review and passing tests vs what stops for final human signoff." },
  { key: "identities", title: "Identities & secrets", hint: "Choose the Joint Bob secret accounts the automations sign in with. Secrets stay in Joint Bob and never enter Git. Give the reviewer its own account, because code hosts refuse or ignore a self-approval." },
  { key: "automations", title: "Automations", hint: "How work moves through this project. Press Edit on any automation to change when it runs or what it does, then save." },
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
    button.addEventListener("click", () => {
      wizardState.step = step.key;
      renderWizardStep().catch((error) => toast.error(error.message));
    });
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

function connectionNotes(connection, required, testid) {
  const notes = document.createElement("textarea");
  notes.rows = 3;
  notes.maxLength = 4000;
  notes.value = connection.notes;
  notes.placeholder = required ? "Its address and API, the variables its account has, and how to propose or update things there" : "Anything the automations should know, such as board columns or issue types";
  notes.addEventListener("input", () => { connection.notes = notes.value; });
  return field(`${required ? "How to reach it" : "Notes for the automations (optional)"} — saved in the repository, never put a secret here`, notes, testid);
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
    connectionNotes(code, code.provider === "other", "aidlc-code-notes"),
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
      field("Task tool", connectionSelect(wizardState.catalog.taskTrackers, tasks, () => { bindings.tasksAccountId = null; tasks.location = ""; }), "aidlc-tasks-provider"),
      field(taskTracker().locationLabel, location, "aidlc-tasks-location"),
      connectionNotes(tasks, tasks.provider === "other", "aidlc-tasks-notes")),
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
  container.append(depthRow, skipRow, grid);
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
  const row = document.createElement("label");
  row.textContent = labelText;
  const select = document.createElement("select");
  select.dataset.testid = testid;
  select.append(new Option("(Not bound yet)", ""));
  for (const account of secretAccounts) {
    if (providers.length && !providers.includes(account.provider) && account.id !== currentValue) continue;
    select.append(new Option(`${account.label} (${account.provider})`, account.id));
  }
  select.value = currentValue ?? "";
  select.addEventListener("change", () => onChange(select.value || null));
  row.append(select);
  return row;
}

function renderIdentitiesStep(container) {
  const wrap = document.createElement("div");
  wrap.dataset.testid = "aidlc-identities";
  wrap.style.display = "grid";
  wrap.style.gap = "10px";

  const { bindings } = wizardState;
  const host = codeHost();
  const tracker = taskTracker();
  wrap.append(
    accountSelect(`${host.label}: account that writes the code (${host.accountHint})`, "aidlc-binding-implementer", bindings.implementerAccountId, (val) => { bindings.implementerAccountId = val; }, host.accountProviders),
    accountSelect(`${host.label}: separate account that reviews it`, "aidlc-binding-reviewer", bindings.reviewerAccountId, (val) => { bindings.reviewerAccountId = val; }, host.accountProviders),
  );
  if (!tasksShareCodeAccount()) {
    wrap.append(accountSelect(`${tracker.label}: account for the tasks (${tracker.accountHint})`, "aidlc-binding-tasks", bindings.tasksAccountId, (val) => { bindings.tasksAccountId = val; }, tracker.accountProviders));
  }
  wrap.append(
    accountSelect("Notifications (optional)", "aidlc-binding-notifications", bindings.notificationsAccountId, (val) => { bindings.notificationsAccountId = val; }),
    Object.assign(document.createElement("p"), { className: "muted compact-copy", textContent: "Missing an account? Add it in Settings → Secrets, then reopen this wizard." }),
  );
  container.append(wrap);
}

function loadPreview() {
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

/** Creates the project's settings for one automation the first time something about it changes. */
function changeAutomation(slotKey, changes) {
  const automations = wizardState.config.automations;
  automations[slotKey] = { enabled: true, ...automations[slotKey], ...changes };
}

function automationScheduleRow(automation) {
  const schedule = wizardState.config.automations[automation.slotKey]?.schedule ?? automation.schedule;
  const row = document.createElement("div");
  row.className = "aidlc-automation-schedule";
  const input = document.createElement("input");
  input.dataset.testid = `aidlc-automation-schedule-${automation.slotKey}`;
  if (schedule.frequency === "hourly") {
    input.type = "number";
    input.min = "1";
    input.max = "168";
    input.value = String(schedule.intervalHours);
    input.setAttribute("aria-label", `Hours between runs of ${automation.name}`);
    input.addEventListener("change", () => {
      if (!input.reportValidity() || !input.value) return;
      changeAutomation(automation.slotKey, { schedule: { ...schedule, intervalHours: Number(input.value) } });
    });
    row.append("Runs every", input, "hours");
    return row;
  }
  const times = [`${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`, ...(schedule.additionalTimes ?? [])];
  input.value = times.join(", ");
  input.pattern = "([01][0-9]|2[0-3]):[0-5][0-9](, *([01][0-9]|2[0-3]):[0-5][0-9])*";
  input.required = true;
  input.title = "Times such as 08:00, 15:00";
  input.setAttribute("aria-label", `Daily run times of ${automation.name}`);
  input.addEventListener("change", () => {
    if (!input.reportValidity()) return;
    const [first, ...others] = [...new Set(input.value.split(",").map((time) => time.trim()))];
    const [hour, minute] = first.split(":").map(Number);
    const { additionalTimes: _previous, ...rest } = schedule;
    changeAutomation(automation.slotKey, { schedule: { ...rest, hour, minute, ...(others.length ? { additionalTimes: others } : {}) } });
  });
  row.append("Runs daily at", input, schedule.timezone);
  return row;
}

function flowBox(label, text) {
  const box = document.createElement("div");
  box.className = "aidlc-flow-end";
  const caption = document.createElement("strong");
  caption.textContent = label;
  box.append(caption, text);
  return box;
}

function automationStatus(automation, enabled, moduleOn) {
  const hook = wizardState.managed.find((item) => item.slotKey === automation.slotKey)?.webhook;
  if (!moduleOn || !enabled) return hook ? "Removed when you save" : "Off";
  if (!hook) return "Created when you save";
  return hook.enabled ? "Running" : "Paused in Automations";
}

/** The full instructions, editable; only a text that differs from the built-in one is saved. */
function automationPrompt(automation, onChange) {
  const wrap = document.createElement("div");
  wrap.className = "aidlc-flow-edit";
  const label = document.createElement("label");
  label.textContent = "Instructions the agent follows";
  const text = document.createElement("textarea");
  text.rows = 8;
  text.maxLength = 20000;
  text.value = wizardState.config.automations[automation.slotKey]?.prompt ?? automation.instructions;
  text.dataset.testid = `aidlc-automation-prompt-${automation.slotKey}`;
  label.append(text);
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "ghost compact";
  reset.textContent = "Reset to built-in";
  reset.dataset.testid = `aidlc-automation-reset-${automation.slotKey}`;
  const note = document.createElement("p");
  note.className = "muted compact-copy";
  const save = () => {
    const own = text.value.trim() && text.value.trim() !== automation.instructions.trim();
    changeAutomation(automation.slotKey, { prompt: own ? text.value.trim() : undefined });
    reset.hidden = !own;
    note.textContent = own ? "Your own text. Later changes to merge rules or labels no longer update it." : "Built-in text. It follows your merge rules and labels.";
    onChange();
  };
  text.addEventListener("input", save);
  reset.addEventListener("click", () => { text.value = automation.instructions; save(); });
  save();
  wrap.append(label, note, reset);
  return wrap;
}

function automationCard(automation, moduleOn) {
  const card = document.createElement("div");
  card.className = "aidlc-option-card aidlc-automation-card";
  card.dataset.testid = `aidlc-automation-${automation.slotKey}`;
  const isEnabled = () => wizardState.config.automations[automation.slotKey]?.enabled !== false;

  const head = document.createElement("div");
  head.className = "aidlc-option-head";
  const title = document.createElement("label");
  title.className = "aidlc-option-title";
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.checked = isEnabled();
  enabled.disabled = !moduleOn;
  enabled.dataset.testid = `aidlc-automation-enabled-${automation.slotKey}`;
  title.append(enabled, automation.name);
  const status = document.createElement("span");
  status.className = "aidlc-badge";
  status.dataset.testid = `aidlc-automation-status-${automation.slotKey}`;
  head.append(title, status);

  const description = document.createElement("div");
  description.textContent = automation.description;

  const edit = document.createElement("details");
  edit.dataset.testid = `aidlc-automation-edit-${automation.slotKey}`;
  edit.open = wizardState.openSlot === automation.slotKey;
  edit.addEventListener("toggle", () => { if (edit.open) wizardState.openSlot = automation.slotKey; });
  const summary = document.createElement("summary");
  const paint = () => {
    const on = moduleOn && isEnabled();
    card.classList.toggle("selected", on);
    status.textContent = automationStatus(automation, isEnabled(), moduleOn);
    summary.textContent = wizardState.config.automations[automation.slotKey]?.prompt ? "Edit (customised)" : "Edit";
  };
  enabled.addEventListener("change", () => { changeAutomation(automation.slotKey, { enabled: enabled.checked }); paint(); });
  const accounts = document.createElement("div");
  accounts.className = "aidlc-example";
  const labels = automation.secretAccountIds.map((id) => secretAccounts.find((account) => account.id === id)?.label ?? id);
  accounts.textContent = labels.length ? `Uses: ${labels.join(", ")}` : "No account bound. Choose one in Identities & secrets.";
  const connect = document.createElement("div");
  connect.className = "aidlc-example";
  connect.dataset.testid = `aidlc-automation-connect-${automation.slotKey}`;
  connect.textContent = `Add its address in: ${automation.connect.join("; ")}.`;
  edit.append(summary, ...(automation.schedule ? [automationScheduleRow(automation)] : []), automationPrompt(automation, paint), accounts, ...(automation.connect.length ? [connect] : []));
  paint();
  card.append(head, description, edit);
  return card;
}

function flowRow(automation, moduleOn) {
  const row = document.createElement("div");
  row.className = "aidlc-flow-row";
  const schedule = wizardState.config.automations[automation.slotKey]?.schedule ?? automation.schedule;
  const when = schedule
    ? schedule.frequency === "hourly" ? `Every ${schedule.intervalHours} h` : `Daily at ${[`${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`, ...(schedule.additionalTimes ?? [])].join(", ")} ${schedule.timezone}`
    : automation.when;
  const arrow = () => Object.assign(document.createElement("span"), { className: "aidlc-flow-arrow", textContent: "→", ariaHidden: "true" });
  row.append(flowBox("When", when), arrow(), automationCard(automation, moduleOn), arrow(), flowBox("Then", automation.then));
  return row;
}

function flowLane(module, automations) {
  const moduleOn = wizardState.config.modules[module.id].enabled;
  const lane = document.createElement("section");
  lane.className = `aidlc-flow-lane${moduleOn ? "" : " off"}`;
  const head = document.createElement("label");
  head.className = "aidlc-option-title";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = moduleOn;
  input.dataset.testid = `aidlc-lane-${module.id}`;
  input.addEventListener("change", () => {
    wizardState.config.modules[module.id].enabled = input.checked;
    lane.replaceWith(flowLane(module, automations));
  });
  head.append(input, module.label);
  lane.append(head);
  if (moduleOn) lane.append(...automations.map((automation) => flowRow(automation, true)));
  else lane.append(Object.assign(document.createElement("p"), { className: "muted compact-copy", textContent: module.summary }));
  if (moduleOn && module.id === "coreDelivery") {
    const merge = document.createElement("p");
    merge.className = "aidlc-example";
    const names = { hotfix: "hotfixes", small_fix: "small bug fixes", non_user_facing: "changes users do not see" };
    const merging = wizardState.config.mergePolicy.autoMergeCategories.map((id) => names[id]).filter(Boolean);
    merge.textContent = !codeHost().hasMergeGate
      ? `Merging: you merge every ${codeHost().change} yourself.`
      : merging.length
      ? `Merging: ${merging.join(", ")} can merge by themselves. Everything else waits for your signoff (change in Merge classification).`
      : "Merging: everything waits for your signoff (change in Merge classification).";
    lane.append(merge);
  }
  return lane;
}

async function renderAutomationsStep(container) {
  const map = document.createElement("div");
  map.className = "aidlc-flow";
  map.dataset.testid = "aidlc-automations-list";
  map.textContent = "Loading automations...";
  container.append(map);
  const { automations } = await loadPreview();
  const start = document.createElement("p");
  start.className = "aidlc-suggestion-banner";
  start.textContent = `It starts in a conversation: you plan the work, choose Hand off, and it becomes a ${taskTracker().item} that these automations pick up.`;
  map.replaceChildren(start, ...wizardState.catalog.modules.map((module) => flowLane(module, automations.filter((item) => item.moduleId === module.id))));
}

async function renderPreviewStep(container) {
  const wrap = document.createElement("div");
  wrap.dataset.testid = "aidlc-preview-panel";
  wrap.textContent = "Building preview...";
  container.append(wrap);
  const preview = await loadPreview();
  wrap.replaceChildren();
  const summary = document.createElement("p");
  summary.textContent = `Ready to write ${preview.filesToWrite.length} repo files and reconcile ${preview.automationsCount} AI-DLC managed automations.`;
  wrap.append(summary);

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
  wizardBody.replaceChildren();

  if (wizardState.step === "connections") renderConnectionsStep(wizardBody);
  else if (wizardState.step === "roles") renderRolesStep(wizardBody);
  else if (wizardState.step === "scopes") renderScopesStep(wizardBody);
  else if (wizardState.step === "modules") renderModulesStep(wizardBody);
  else if (wizardState.step === "merge") renderMergePolicyStep(wizardBody);
  else if (wizardState.step === "identities") renderIdentitiesStep(wizardBody);
  else if (wizardState.step === "automations" || wizardState.step === "preview") {
    try { await (wizardState.step === "automations" ? renderAutomationsStep : renderPreviewStep)(wizardBody); }
    catch (error) {
      // The server refuses unfinished settings; its message says which step to complete.
      wizardBody.replaceChildren(Object.assign(document.createElement("p"), { className: "aidlc-suggestion-banner", textContent: error.message }));
    }
  }
}

export async function openAidlcWizard(project, { slotKey = null } = {}) {
  const [catalog, status] = await Promise.all([
    getCatalog(),
    api(`/api/projects/${encodeURIComponent(project.id)}/aidlc`),
    loadSecretAccounts().catch(() => {}),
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
    openSlot: slotKey,
    // A configured project opens on the automations map, the part people come back to change.
    step: status.enabled ? "automations" : status.legacyDetected ? "existing" : "connections",
  };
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
  wizardState.config = { ...deepClone(wizardState.catalog.recommended), connections: wizardState.config.connections };
  toast("Applied all recommended AI-DLC defaults");
  renderWizardStep().catch((error) => toast.error(error.message));
});

wizardSyncRepoBtn.addEventListener("click", async () => {
  if (!wizardState) return;
  wizardSyncRepoBtn.disabled = true;
  try {
    const synced = await api(`/api/projects/${encodeURIComponent(wizardState.project.id)}/aidlc/sync`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    wizardState.config = deepClone(synced.config);
    wizardState.managed = synced.managedAutomations;
    toast(`Synced ${synced.managedAutomations.length} managed automations from .aidlc/config.json`);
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
    const result = await api(`/api/projects/${encodeURIComponent(wizardState.project.id)}/aidlc/apply`, {
      method: "POST",
      body: JSON.stringify({
        config: wizardState.config,
        bindings: wizardState.bindings,
        replaceLegacy: wizardReplaceLegacy.checked,
        commit: true,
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
    if (result.reconcile.newAddresses) {
      const note = document.createElement("p");
      note.textContent = `Created ${result.reconcile.newAddresses} webhook triggers (open each in Automations, use New address, and add it where its Edit panel here says).`;
      wizardResultBox.append(note);
    }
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
