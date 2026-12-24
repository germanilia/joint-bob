// The automation editor: one full page inside the control-center Automations tab for every automation, whatever starts it.
// This file is the shell: it owns the page, the Setup and History tabs, the save bar and every call that saves. The
// Trigger, Run and Context tabs are their own modules and answer the interface in
// docs/superpowers/plans/2026-11-17-automations-ui-contract.md.
import { api } from "./api.js";
import { createAutomationTagPicker } from "./automation-tag-picker.js";
import { createContextTab } from "./automation-context.js";
import { CHARACTERS, renderCharacterAvatar, phaseHistoryChip } from "./automation-flow.js";
import { createRunTab } from "./automation-run.js";
import { createTriggerTab } from "./automation-trigger.js";
import { selectProject } from "./project-selection.js";
import { state as appState } from "./state.js";
import { copyText, createFittedList, formatWhen, makeBadge, makeButton, makeNode, makeTwoStepButton, showStatus } from "./relay-ui.js";
import { openListedSession } from "./reviews.js";
import { toast } from "./shell.js";

const TRIGGERS = {
  schedule: {
    badge: "⏱ schedule", title: "⏱ On a schedule", hint: "Runs at set times: once, every few minutes or hours, daily, weekly or monthly.",
    label: "What should the agent do each time?", help: "This is the whole message each run starts with.", summary: "⏱ On a schedule",
    warning: "Switching to a schedule removes this automation's webhook address when you save. Calls to it will be refused.",
  },
  webhook: {
    badge: "⚡ webhook", title: "⚡ When a webhook is called", hint: "Another service calls a secret address. The call's content goes to the agent.",
    label: "What should the agent do with each call?", help: "Goes ahead of the call's content in every message.", summary: "⚡ On each webhook call",
    warning: "Switching to a webhook stops the schedule and makes a secret address when you save.",
  },
};
const EXECUTION_MODES = {
  agent: {
    title: "Run an agent",
    hint: "Starts or updates a conversation with an LLM using your instructions.",
    summary: "Agent",
  },
  command: {
    title: "Run a command / script",
    hint: "Runs a shell command directly on the execution machine with no LLM.",
    summary: "Command",
    scheduleLabel: "Command or script to run",
    scheduleHelp: "Runs with sh -c in the project directory (or fresh worktree). Attached secrets, $JOINT_BOB_SECRET_CLI and $JOINT_BOB_NTFY_CLI are available. Exit 0 succeeds; non-zero fails.",
    webhookLabel: "Command or script to run",
    webhookHelp: "Runs with sh -c in the project directory (or fresh worktree). Request body goes to stdin; headers/query/method/sender go to JOINT_BOB_WEBHOOK_* env vars. Attached secrets, $JOINT_BOB_SECRET_CLI and $JOINT_BOB_NTFY_CLI are available.",
  },
};
const TABS = [["setup", "Setup"], ["trigger", "Trigger"], ["run", "Run"], ["context", "Context"], ["history", "History"]];
const INPUT_KEYS = ["trigger", "executionMode", "name", "description", "target", "context", "enabled", "tags", "model", "reasoning", "titleTemplate", "secretAccountIds", "providerProfileId", "providerPoolId", "preferredModels", "routingScope",
  "bypassGuardian", "markForReview", "hideFromHistory", "preserveFiles", "runInWorktree", "cleanupAfterRun", "executionTarget", "character", "plan", "autoRespond", "pauseOnFailure", "maxConcurrent", "maxQueued", "schedule", "attachments", "senders"];
const NO_TAGS = { managedTagIds: [], manualTags: [] };
const BADGE_TONES = { ok: "ok", succeeded: "ok", delivered: "ok", failed: "bad", refused: "bad" };

let host = null;
let afterClose = () => undefined;
let active = null;
/** How long the harnesses and models this machine offers are reused: they come from slow checks of every installed harness. */
const OPTIONS_REUSE_MS = 60_000;
let prefetchedOptions = null;

/** The Automations list starts reading this machine's options when it shows, so opening an automation from it does not wait for them. */
export function prefetchAutomationOptions() {
  if (prefetchedOptions && Date.now() - prefetchedOptions.at < OPTIONS_REUSE_MS) return;
  const read = { at: Date.now(), promise: api("/api/automations/options", { quietStatuses: [503] }) };
  prefetchedOptions = read;
  read.promise.catch(() => { if (prefetchedOptions === read) prefetchedOptions = null; });
}

const reusableOptions = (nodeId) => (!nodeId && prefetchedOptions && Date.now() - prefetchedOptions.at < OPTIONS_REUSE_MS ? prefetchedOptions.promise : null);

const errorText = (error) => error?.message || "Something went wrong";
const nodeQuery = (nodeId, separator = "?") => (nodeId ? `${separator}nodeId=${encodeURIComponent(nodeId)}` : "");
/** "" is this machine, whatever its real id. */
const ownerKey = (owner) => (owner.local ? "" : owner.id);
const pickInput = (item) => Object.fromEntries(INPUT_KEYS.map((key) => [key, item[key]]));

/** Called once by the Automations tab: `host` holds the page while it is open and `onClose` runs when it goes away. */
export function mountAutomationEditor({ host: element, onClose }) {
  host = element;
  afterClose = onClose;
}

export function closeAutomationEditor() {
  if (!active) return;
  active.remove();
  active = null;
  host.classList.remove("editing");
  afterClose();
}

function labeled(label, control, hint = "") {
  const wrapper = makeNode("label", "automation-field");
  wrapper.append(makeNode("span", "automation-field-label", label), control, makeNode("small", "automation-field-hint", hint));
  return wrapper;
}

function card(title, hint) {
  const node = makeNode("section", "automation-card");
  const heading = makeNode("header", "automation-card-head");
  heading.append(makeNode("h4", "automation-card-title", title));
  if (hint) heading.append(makeNode("p", "automation-hint", hint));
  node.append(heading);
  return node;
}

// ── Setup ─────────────────────────────────────────────────────────────────────────────────────────────

function createSetupTab(ctx, { onPick, onPickMode, onProject }) {
  const { state } = ctx;
  const element = makeNode("div", "automation-panel");
  let originalTrigger = null;

  const choice = card("What starts it", "Pick one. You can change it later; the Trigger tab holds its settings.");
  const picker = makeNode("div", "automation-trigger-cards");
  picker.setAttribute("role", "radiogroup");
  picker.setAttribute("aria-label", "What starts it");
  const cards = Object.entries(TRIGGERS).map(([kind, copy]) => {
    const button = makeNode("button", "automation-trigger-card");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.dataset.testid = `automation-trigger-${kind}`;
    const text = makeNode("span", "automation-trigger-text");
    text.append(makeNode("b", "", copy.title), makeNode("small", "", copy.hint));
    button.append(makeNode("span", "automation-radio"), text);
    button.addEventListener("click", () => onPick(kind));
    picker.append(button);
    return [kind, button];
  });
  const warning = makeNode("p", "automation-callout");
  warning.dataset.testid = "automation-trigger-warning";
  warning.hidden = true;
  choice.append(picker, warning);

  const modeChoice = card("What runs", "Choose whether each run invokes an LLM agent or executes a shell command directly.");
  const modePicker = makeNode("div", "automation-trigger-cards");
  modePicker.setAttribute("role", "radiogroup");
  modePicker.setAttribute("aria-label", "What runs");
  const modeCards = Object.entries(EXECUTION_MODES).map(([mode, copy]) => {
    const button = makeNode("button", "automation-trigger-card");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.dataset.testid = `automation-mode-${mode}`;
    const text = makeNode("span", "automation-trigger-text");
    text.append(makeNode("b", "", copy.title), makeNode("small", "", copy.hint));
    button.append(makeNode("span", "automation-radio"), text);
    button.addEventListener("click", () => onPickMode(mode));
    modePicker.append(button);
    return [mode, button];
  });
  modeChoice.append(modePicker);

  const name = makeNode("input");
  name.type = "text";
  name.maxLength = 120;
  name.placeholder = "e.g. Weekly dependency check – [week]";
  name.dataset.testid = "automation-setup-name";
  const project = makeNode("select");
  project.dataset.testid = "automation-setup-project";
  const description = makeNode("input");
  description.maxLength = 240;
  description.dataset.testid = "automation-setup-description";
  const descriptionField = labeled("Description", description, "Optional. Explain what this automation does in Table and Flow.");
  const instructions = makeNode("textarea");
  instructions.rows = 6;
  instructions.dataset.testid = "automation-setup-instructions";
  const instructionsField = labeled("", instructions);
  const titleTemplate = makeNode("input");
  titleTemplate.type = "text";
  titleTemplate.maxLength = 120;
  titleTemplate.dataset.testid = "automation-setup-title";
  const titleTemplateField = labeled("Conversation title", titleTemplate, "Optional. Blank uses the name.");
  const tags = makeNode("div");
  const tagPicker = createAutomationTagPicker(tags, "automation-tags");
  const pair = makeNode("div", "automation-grid");
  pair.append(
    labeled("Name", name, "For new conversations the agent fills [placeholders] in the name. Text outside brackets stays fixed."),
    labeled("Project", project, "Each run runs in this project, with its settings and inherited credentials."),
  );
  const tagField = makeNode("div", "automation-field");
  tagField.append(makeNode("span", "automation-field-label", "Tags"), tags);

  // Worker character assignment
  let chosenCharacter = null;
  const charCard = card("Worker character", "Shown in the Automations Flow view. Auto spreads the cast across your automations.");
  const charPicker = makeNode("div", "automation-char-picker");
  charPicker.setAttribute("role", "radiogroup");
  charPicker.setAttribute("aria-label", "Worker character");
  const charOptions = [
    [null, "Auto", "Spread across Alex, Maya, Jonah"],
    ...Object.entries(CHARACTERS).map(([id, info]) => [id, info.name, info.blurb]),
  ];
  const charButtons = charOptions.map(([id, label, blurb]) => {
    const btn = makeNode("button", "automation-char-option");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.dataset.testid = `automation-character-${id ?? "auto"}`;
    if (id) btn.append(renderCharacterAvatar(id, { size: 32 }));
    else btn.append(makeNode("span", "automation-char-auto", "✦"));
    const copy = makeNode("span", "automation-char-copy");
    copy.append(makeNode("b", "", label), makeNode("small", "", blurb));
    btn.append(copy);
    btn.addEventListener("click", () => { chosenCharacter = id; syncCharacter(); ctx.markDirty(); });
    charPicker.append(btn);
    return [id, btn];
  });
  function syncCharacter() {
    for (const [id, btn] of charButtons) {
      btn.classList.toggle("picked", id === chosenCharacter);
      btn.setAttribute("aria-checked", String(id === chosenCharacter));
    }
  }
  charCard.append(charPicker);

  // Phase plan editor (AI split + manual editing)
  let currentPlan = null;
  const planCard = card("Phase plan", "Flow shows phases automatically. Agent instructions are split after saving. Commands show execution stages. Edit phases here to customize them.");
  const planBar = makeNode("div", "automation-plan-bar");
  const planBadge = makeNode("span", "aflow-plan-chip", "Automatic phases");
  planBadge.dataset.testid = "automation-plan-version";
  const planStatus = makeNode("span", "automation-status");
  const draftBtn = makeButton("Split into phases with AI", "automation-plan-draft", () => ctx.run(async () => {
    const text = instructions.value.trim();
    if (!text) { showStatus(planStatus, "Write instructions first.", "error"); return; }
    draftBtn.disabled = true;
    draftBtn.textContent = "Splitting…";
    showStatus(planStatus, "");
    try {
      const { plan } = await api(ctx.endpoint("/plan/draft"), {
        method: "POST",
        body: JSON.stringify({
          name: name.value.trim(),
          instructions: text,
          trigger: state.trigger,
          projectId: state.projectId,
          currentVersion: currentPlan?.version ?? 0,
        }),
        // An agent without a model it can run is a matter of settings: the line beside the button says so.
        quietStatuses: [422],
      });
      currentPlan = plan;
      renderPhases();
      ctx.markDirty();
      showStatus(planStatus, `Drafted ${plan.phases.length} phases (v${plan.version}). Save to keep.`, "ok");
    } catch (error) {
      showStatus(planStatus, error.status === 422 ? error.cause.message : errorText(error), "error");
    } finally {
      draftBtn.disabled = false;
      draftBtn.textContent = "Split into phases with AI";
    }
  }), "compact");
  const addPhaseBtn = makeButton("+ Add phase", "automation-plan-add", () => {
    const nextNum = (currentPlan?.phases?.length ?? 0) + 1;
    if (!currentPlan) currentPlan = { version: 1, phases: [], draftedAt: null };
    currentPlan.phases.push({ id: `phase_${nextNum}`, name: "", question: "" });
    renderPhases();
    ctx.markDirty();
  }, "compact");
  const clearPlanBtn = makeButton("Reset to automatic", "automation-plan-clear", () => {
    currentPlan = null;
    renderPhases();
    ctx.markDirty();
  }, "compact");
  planBar.append(planBadge, draftBtn, addPhaseBtn, clearPlanBtn, planStatus);
  const phasesList = makeNode("div", "automation-plan-list");
  phasesList.dataset.testid = "automation-plan-list";
  planCard.append(planBar, phasesList);

  function slugifyPhase(label, used) {
    const base = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "") || "phase";
    const trimmed = base.slice(0, 34);
    if (!used.has(trimmed)) { used.add(trimmed); return trimmed; }
    for (let i = 2; i < 100; i++) {
      const candidate = `${trimmed}_${i}`;
      if (!used.has(candidate)) { used.add(candidate); return candidate; }
    }
    const fallback = `phase_${used.size + 1}`;
    used.add(fallback);
    return fallback;
  }

  function renderPhases() {
    const phases = currentPlan?.phases ?? [];
    planBadge.textContent = phases.length ? `plan v${currentPlan.version} · ${phases.length} phase${phases.length === 1 ? "" : "s"}` : "Automatic phases";
    clearPlanBtn.hidden = !phases.length;
    phasesList.replaceChildren();
    phases.forEach((phase, index) => {
      const rowEl = makeNode("div", "automation-plan-row");
      rowEl.dataset.testid = "automation-plan-phase";
      const num = makeNode("span", "automation-plan-num", `${index + 1}`);
      const nameIn = makeNode("input");
      nameIn.type = "text";
      nameIn.maxLength = 80;
      nameIn.placeholder = "Phase name (e.g. Run tests)";
      nameIn.value = phase.name;
      nameIn.dataset.testid = "automation-plan-phase-name";
      nameIn.addEventListener("input", () => { phase.name = nameIn.value; ctx.markDirty(); });
      const qIn = makeNode("input");
      qIn.type = "text";
      qIn.maxLength = 400;
      qIn.placeholder = "Verification question (e.g. Did all tests pass?)";
      qIn.value = phase.question;
      qIn.dataset.testid = "automation-plan-phase-question";
      qIn.addEventListener("input", () => { phase.question = qIn.value; ctx.markDirty(); });
      const del = makeButton("✕", "automation-plan-phase-remove", () => {
        currentPlan.phases.splice(index, 1);
        if (!currentPlan.phases.length) currentPlan = null;
        renderPhases();
        ctx.markDirty();
      }, "compact");
      rowEl.append(num, nameIn, qIn, del);
      phasesList.append(rowEl);
    });
  }

  element.append(choice, modeChoice, pair, descriptionField, instructionsField, planCard, charCard, titleTemplateField, tagField);

  const fillProjects = () => {
    project.replaceChildren(...state.options.projects.map((option) => new Option(option.name, option.id)));
    project.value = state.projectId;
  };
  const syncWorkspace = async () => {
    const { project: chosen } = await api(`/api/projects/${encodeURIComponent(project.value)}`);
    await tagPicker.setWorkspace(chosen.type ?? "personal");
  };
  const syncCopy = () => {
    for (const [candidate, button] of cards) {
      button.classList.toggle("picked", candidate === state.trigger);
      button.setAttribute("aria-checked", String(candidate === state.trigger));
    }
    for (const [candidate, button] of modeCards) {
      button.classList.toggle("picked", candidate === state.executionMode);
      button.setAttribute("aria-checked", String(candidate === state.executionMode));
    }
    const isCommand = state.executionMode === "command";
    instructionsField.firstChild.textContent = isCommand
      ? (state.trigger === "schedule" ? EXECUTION_MODES.command.scheduleLabel : EXECUTION_MODES.command.webhookLabel)
      : TRIGGERS[state.trigger].label;
    instructionsField.lastChild.textContent = isCommand
      ? (state.trigger === "schedule" ? EXECUTION_MODES.command.scheduleHelp : EXECUTION_MODES.command.webhookHelp)
      : TRIGGERS[state.trigger].help;
    instructions.placeholder = isCommand ? "e.g. /home/ubuntu/.local/share/jb-ops/run-stuck-alarm.sh" : "";
    titleTemplateField.hidden = isCommand;
    warning.hidden = !originalTrigger || originalTrigger === state.trigger;
    warning.textContent = TRIGGERS[state.trigger].warning;
  };

  element.addEventListener("input", ctx.markDirty);
  element.addEventListener("change", ctx.markDirty);
  tags.addEventListener("click", ctx.markDirty);
  project.addEventListener("change", () => ctx.run(async () => {
    await syncWorkspace();
    tagPicker.setValue(NO_TAGS);
    await onProject(project.value);
  }));

  return {
    element,
    async fill(item, defaults) {
      originalTrigger = item?.trigger ?? null;
      name.value = item?.name ?? "";
      description.value = item?.description ?? "";
      instructions.value = item?.context ?? "";
      titleTemplate.value = item?.titleTemplate ?? "";
      fillProjects();
      const isAssistant = (item?.target ?? defaults.target)?.kind === "assistant";
      project.disabled = isAssistant;
      modeChoice.hidden = isAssistant;
      await syncWorkspace();
      tagPicker.setValue(item?.tags ?? NO_TAGS);
      chosenCharacter = item?.character ?? null;
      syncCharacter();
      currentPlan = item?.plan ? structuredClone(item.plan) : null;
      showStatus(planStatus, "");
      renderPhases();
      syncCopy();
    },
    read() {
      if (!name.value.trim()) throw new Error("Give the automation a name.");
      if (state.executionMode === "command" && !instructions.value.trim()) throw new Error("Enter the command or script to run.");
      if (state.executionMode !== "command" && state.trigger === "schedule" && !instructions.value.trim()) throw new Error("Say what the agent should do each time.");
      let plan = null;
      if (currentPlan?.phases?.length) {
        const used = new Set();
        const cleaned = currentPlan.phases
          .map(p => ({ name: p.name.trim(), question: p.question.trim() }))
          .filter(p => p.name || p.question);
        for (const p of cleaned) {
          if (!p.name || !p.question) throw new Error("Every phase needs both a name and a verification question.");
        }
        if (cleaned.length) {
          plan = {
            ...(currentPlan.automatic && JSON.stringify(currentPlan.phases) === JSON.stringify(state.item.plan.phases) ? { automatic: true } : {}),
            version: Math.max(1, Number(currentPlan.version) || 1),
            draftedAt: currentPlan.draftedAt ?? null,
            phases: cleaned.map(p => ({ id: slugifyPhase(p.name, used), name: p.name, question: p.question })),
          };
        }
      }
      return { name: name.value, description: description.value.trim() || (state.item?.description ? "" : undefined), context: instructions.value, tags: tagPicker.getValue(), titleTemplate: state.executionMode === "command" ? "" : titleTemplate.value, character: chosenCharacter, plan };
    },
    onTrigger() { syncCopy(); },
    onExecutionMode() { syncCopy(); },
    onNode: fillProjects,
  };
}

// ── History ───────────────────────────────────────────────────────────────────────────────────────────

function createHistoryTab(ctx, { onAdopt }) {
  const { state } = ctx;
  const element = makeNode("div", "automation-panel");
  let history = { runs: [], calls: [] };
  // The fitted list can redraw a row while its conversation is opening.
  const conversationActions = new WeakMap();

  const section = (title, testPrefix, emptyText, rows, renderItem) => {
    const box = card(title);
    const list = makeNode("div", "automation-history-list");
    const pager = makeNode("div", "automation-history-pager");
    box.append(list, pager);
    const fitted = createFittedList({
      list, pager, testPrefix, emptyText, initialSize: 6, renderItem,
      fetchPage: async (page, size) => ({ total: rows().length, items: rows().slice((page - 1) * size, page * size) }),
    });
    return { box, fitted };
  };
  const row = (...cells) => {
    const node = makeNode("div", "automation-history-row");
    node.append(...cells);
    return node;
  };
  const badge = (status) => makeBadge(status, BADGE_TONES[status] ?? "");

  function conversationAction(item, testId) {
    const existing = conversationActions.get(item);
    if (existing) return existing;
    const action = makeNode("div", "automation-history-open");
    const status = makeNode("span", "automation-status");
    status.setAttribute("role", "status");
    const button = makeButton("Open conversation", testId, () => ctx.run(async () => {
      button.disabled = true;
      button.textContent = "Opening…";
      showStatus(status, "");
      try {
        const { projectId } = state.item.target;
        const { sessions: [session] } = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions?sessionId=${encodeURIComponent(item.sessionId)}`);
        if (!session) throw new Error("That conversation is no longer available.");
        if (appState.activeProjectId !== projectId) void selectProject(projectId).catch(error => toast.error(errorText(error)));
        await openListedSession(session);
      } catch (error) {
        showStatus(status, errorText(error), "error");
      } finally {
        button.disabled = false;
        button.textContent = "Open conversation";
      }
    }));
    action.append(button, status);
    conversationActions.set(item, action);
    return action;
  }

  function allowSender(sender) {
    return ctx.run(async () => {
      const body = pickInput(state.item);
      body.senders = { ...body.senders, allowed: [...body.senders.allowed, { value: sender, label: "" }] };
      const { automation } = await api(ctx.url(), { method: "PUT", body: JSON.stringify(body) });
      await onAdopt(automation);
      await refresh();
      ctx.say(`Sender ${sender} is allowed. Add a name for it under Trigger.`, "ok");
    });
  }

  const attempts = item => {
    if (!item.attempts?.length) return "";
    const order = JSON.parse(item.attempts[0].preferences).map(m=>m.provider+"/"+m.modelId).join(" → ");
    return "Order · "+order+" · "+item.attempts.map(a=>a.pool+" · "+a.provider+"/"+a.model+" ("+a.reason+")").join(" → ");
  };
  const verdictChips = (item) => {
    const verdicts = item.planState?.verdicts;
    if (!verdicts || !Object.keys(verdicts).length) return null;
    const wrap = makeNode("span", "automation-history-verdicts");
    const phases = state.item?.plan?.phases ?? [];
    for (const [pid, v] of Object.entries(verdicts)) {
      const label = phases.find(p => p.id === pid)?.name ?? pid;
      wrap.append(phaseHistoryChip(label, v));
    }
    return wrap;
  };
  const runs = section("Runs", "automation-runs", "No runs yet.", () => history.runs, (item) => {
    const cells = [makeNode("span", "automation-history-when", formatWhen(item.dueAt)), badge(item.status), makeNode("span", "automation-history-detail", [item.error,attempts(item)].filter(Boolean).join(" · "))];
    const chips = verdictChips(item);
    if (chips) cells.push(chips);
    if (item.sessionId) cells.push(conversationAction(item, "automation-run-open"));
    return row(...cells);
  });
  const calls = section("Calls", "automation-calls", "No calls yet.", () => history.calls, (call) => {
    const cells = [makeNode("span", "automation-history-when", formatWhen(call.at)), badge(call.status), makeNode("span", "automation-history-detail", [call.detail,attempts(call)].filter(Boolean).join(" · "))];
    const chips = verdictChips(call);
    if (chips) cells.push(chips);
    if (call.sessionId) cells.push(conversationAction(call, "automation-call-open"));
    const senders = state.item.senders;
    if (call.status === "refused" && call.sender && senders && !senders.allowed.some(({ value }) => value === call.sender)) {
      cells.push(makeButton("Allow", "automation-call-allow", () => allowSender(call.sender)));
    }
    return row(...cells);
  });
  const download=makeNode("a","ghost compact","Export effective settings (JSON)");
  element.append(download,runs.box, calls.box);

  async function refresh() {
    download.href=ctx.url("/effective-settings");
    history = await api(ctx.url("/history"));
    await Promise.all([runs.fitted.reload(), calls.fitted.reload()]);
  }

  return {
    element,
    fill(item) { calls.box.hidden = item?.trigger !== "webhook"; },
    onShow: refresh,
  };
}

// ── The editor ────────────────────────────────────────────────────────────────────────────────────────

/** Opens the editor at once with a spinner; `id` and `name` open a saved automation that is read from its machine while the spinner shows. */
export async function openAutomationEditor({ item = null, id = null, name = "", projectId = null, nodeId = null, target = null }) {
  active?.remove();
  const element = makeNode("section", "automation-editor");
  element.dataset.testid = "automation-editor";
  element.setAttribute("aria-busy", "true");
  const loadPanel = makeNode("div", "automation-panels automation-load");
  const loadStatus = makeNode("p", "automation-hint automation-loading");
  loadStatus.setAttribute("role", "status");
  loadStatus.dataset.testid = "automation-loading";
  const spinner = makeNode("span", "control-spinner");
  spinner.setAttribute("aria-hidden", "true");
  const shownName = item?.name ?? name;
  loadStatus.append(spinner, makeNode("span", "", shownName ? `Opening ${shownName}…` : "Loading automation settings…"));
  loadPanel.append(makeButton("‹ Automations", "automation-back", closeAutomationEditor), loadStatus);
  /** Ends the loading state with a message and a Retry button instead of the spinner. */
  const failLoad = (message) => {
    element.removeAttribute("aria-busy");
    loadStatus.textContent = message;
    loadPanel.append(makeButton("Retry", "automation-load-retry", () => openAutomationEditor({ item, id, name, projectId, nodeId, target })));
  };
  element.append(loadPanel);
  active = element;
  host.classList.add("editing");
  host.append(element);

  const state = {
    item, nodeId: nodeId ?? "", trigger: item?.trigger ?? "schedule", executionMode: item?.executionMode ?? "agent", projectId: item?.target.projectId ?? target?.projectId ?? projectId ?? "",
    options: { harnesses: [], models: [], secretAccounts: [], projects: [], owners: [] }, telegramSenderFields: [],
  };
  let enabled = item?.enabled ?? true;
  let dirty = false;
  let busy = false;
  let current = Promise.resolve();
  let currentTab = "setup";
  const status = makeNode("p", "automation-status");
  status.setAttribute("role", "status");
  status.dataset.testid = "automation-status";

  const say = (message, kind = "info") => showStatus(status, message, kind);
  const endpoint = (suffix = "") => `/api/automations${suffix}${nodeQuery(state.nodeId, suffix.includes("?") ? "&" : "?")}`;
  const url = (suffix = "") => `/api/automations/${encodeURIComponent(state.item.id)}${suffix}${nodeQuery(state.nodeId, suffix.includes("?") ? "&" : "?")}`;
  /** One guarded action at a time; an action asked for while another runs (or from inside it) is ignored. */
  function run(work) {
    if (busy) return undefined;
    busy = true;
    say("");
    current = (async () => {
      try { await work(); } catch (error) { say(errorText(error), "error"); } finally { busy = false; }
    })();
    return current;
  }

  async function loadOwners(signal) {
    const { owners } = await api(`/api/automations/owners?projectId=${encodeURIComponent(state.projectId)}`, { signal });
    state.options = { ...state.options, owners };
  }
  /** Reads what the chosen machine offers: its projects, models and accounts. */
  async function loadMachine() {
    // An away machine answers 503; the editor shows that inline with Retry, so it is not reported as a fault.
    const request = { signal: AbortSignal.timeout(20_000), quietStatuses: [503] };
    const options = reusableOptions(state.nodeId) ?? api(endpoint("/options"), request);
    const [list, machineOptions, { projects }] = await Promise.all([api(endpoint(""), request), options, api(endpoint("/projects"), request)]);
    if (id && !state.item) {
      const found = list.automations.find((automation) => automation.id === id);
      if (!found) throw new Error("This automation is no longer on this machine");
      Object.assign(state, { item: found, trigger: found.trigger, executionMode: found.executionMode ?? "agent", projectId: found.target.projectId });
      enabled = found.enabled;
    }
    state.projectId ||= projects[0]?.id ?? "";
    state.telegramSenderFields = list.telegramSenderFields;
    state.options = { ...machineOptions, projects, owners: state.options.owners };
    if (state.projectId) await loadOwners(request.signal);
  }
  let loadMessage = "";
  try {
    await loadMachine();
    if (!state.projectId) loadMessage = "No projects are available on this machine. Create or share a project, then retry.";
  } catch (error) {
    loadMessage = `Could not load automation settings: ${errorText(error)}`;
  }
  if (active !== element) return;
  if (loadMessage) {
    failLoad(loadMessage);
    return;
  }

  const ctx = {
    api, say, state, endpoint, url, run, markDirty,
    reload,
    /** The Trigger tab calls this after it makes a new address. */
    showAddress: (_title, secret, bases) => showAddress(secret, bases),
    addressLines,
    /** The Context tab reports how many files and skills the automation has, and whether memory is on. */
    setCounts({ files, skills, memory }) {
      const count = files + skills;
      tabButtons.context.textContent = `Context${count ? ` · ${count}` : ""}${memory ? " ●" : ""}`;
    },
    /** The Run tab calls this when the person picks another machine. */
    async setNode(next) {
      state.nodeId = next;
      await loadMachine();
      await Promise.all(Object.values(tabs).map((tab) => tab.onNode?.()));
      markDirty();
    },
  };
  const setup = createSetupTab(ctx, { onPick: pickTrigger, onPickMode: pickExecutionMode, onProject: changeProject });
  const tabs = {
    setup, trigger: createTriggerTab(ctx), run: createRunTab(ctx), context: createContextTab(ctx),
    history: createHistoryTab(ctx, { onAdopt: adopt }),
  };

  // Header
  const title = makeNode("h3", "automation-title");
  const kind = makeNode("span", "automation-kind");
  kind.dataset.testid = "automation-editor-kind";
  const pill = makeNode("span", "automation-pill");
  pill.dataset.testid = "automation-editor-state";
  const runNow = makeButton("Run now", "automation-run-now", () => run(async () => {
    await api(url("/run"), { method: "POST", body: "{}" });
    say("Run started. It shows under History.", "ok");
    if (currentTab === "history") await tabs.history.onShow();
  }), "ghost compact");
  const toggle = makeButton("", "automation-toggle-enabled", () => run(async () => {
    await api(`/api/control-center/automations/${state.item.trigger}/${state.item.id}/enabled`, { method: "PUT", body: JSON.stringify({ enabled: !enabled }) });
    enabled = !enabled;
    state.item = { ...state.item, enabled };
    paintHeader();
    say(enabled ? "Turned on." : "Turned off.", "ok");
  }), "ghost compact");

  const more = makeButton("⋯", "automation-menu", () => togglePop(pop.hidden), "ghost compact");
  more.setAttribute("aria-label", "More actions");
  more.setAttribute("aria-haspopup", "menu");
  const pop = makeNode("div", "automation-menu-pop");
  pop.setAttribute("role", "menu");
  pop.hidden = true;
  const newAddress = makeTwoStepButton({
    label: "New address…", armedLabel: "Make a new address? The old one stops working", testid: "automation-new-address", className: "ghost compact automation-menu-item",
    onConfirm: () => run(async () => {
      const { automation, secret, bases } = await api(url("/regenerate"), { method: "POST", body: "{}" });
      state.item = automation;
      togglePop(false);
      showAddress(secret, bases);
    }),
  });
  const transferOpen = makeButton("Transfer to another machine…", "automation-transfer", () => { togglePop(false); openTransfer(); }, "ghost compact automation-menu-item");
  const remove = makeTwoStepButton({
    label: "Delete automation…", armedLabel: "Delete? This cannot be undone", testid: "automation-delete-confirm", className: "ghost compact danger automation-menu-item",
    onConfirm: () => run(async () => {
      await api(url(), { method: "DELETE" });
      closeAutomationEditor();
      toast("Automation deleted");
    }),
  });
  pop.append(newAddress, transferOpen, remove);
  const menu = makeNode("div", "automation-menu-wrap");
  menu.append(more, pop);
  const actions = makeNode("div", "automation-actions-bar");
  actions.append(runNow, toggle, menu);
  const crumb = makeNode("div", "automation-crumb");
  crumb.append(makeButton("‹ Automations", "automation-back", closeAutomationEditor, "ghost compact"), makeNode("span", "automation-hint", "/"), title, kind, pill);
  const header = makeNode("div", "automation-editor-head");
  header.append(crumb, actions);

  // Transfer panel: a machine to move to, and a two-step confirm that names what changes.
  const transfer = makeNode("div", "automation-callout automation-transfer");
  transfer.hidden = true;
  const destination = makeNode("select");
  destination.dataset.testid = "automation-transfer-machine";
  destination.setAttribute("aria-label", "Machine to move it to");
  const transferNote = makeNode("small", "automation-hint");
  const transferGo = makeTwoStepButton({
    label: "Transfer", armedLabel: "Transfer now?", testid: "automation-transfer-confirm", className: "primary compact",
    onConfirm: () => run(async () => {
      const chosen = state.options.owners.find((owner) => owner.id === destination.value);
      // A run still going (423) is a reason to wait, not an error: it is said here, without an error report.
      const { automation, secret, bases } = await api(url("/transfer"), { method: "POST", body: JSON.stringify({ nodeId: chosen.id }), quietStatuses: [423] })
        .catch((error) => { throw error.status === 423 ? error.cause : error; });
      state.nodeId = ownerKey(chosen);
      state.item = automation;
      transfer.hidden = true;
      await loadMachine();
      await fillAll();
      if (secret) showAddress(secret, bases);
      else say(`Moved to ${chosen.name}.`, "ok");
    }),
  });
  const transferBody = makeNode("div", "automation-transfer-row");
  transferBody.append(destination, transferGo, makeButton("Cancel", "automation-transfer-cancel", () => { transfer.hidden = true; }));
  transfer.append(makeNode("b", "", "Transfer to another machine"), transferBody, transferNote);

  // Tabs and their bodies
  const strip = makeNode("div", "automation-tabs");
  strip.setAttribute("role", "tablist");
  const tabButtons = Object.fromEntries(TABS.map(([id, label]) => {
    const button = makeNode("button", "automation-tab", label);
    button.type = "button";
    button.setAttribute("role", "tab");
    button.dataset.testid = `automation-tab-${id}`;
    button.addEventListener("click", () => showTab(id));
    strip.append(button);
    return [id, button];
  }));
  const panels = makeNode("div", "automation-panels");
  panels.append(...TABS.map(([id]) => tabs[id].element));

  // Save bar
  const summary = makeNode("span", "automation-summary");
  summary.dataset.testid = "automation-summary";
  const unsaved = makeNode("span", "automation-unsaved", "Unsaved changes");
  unsaved.dataset.testid = "automation-unsaved";
  unsaved.hidden = true;
  const saveButton = makeButton("", "automation-save", save, "primary");
  const saveText = makeNode("div", "automation-savebar-text");
  const summaryLine = makeNode("div", "automation-summary-line");
  summaryLine.append(summary, unsaved);
  saveText.append(summaryLine, status);
  const saveBar = makeNode("div", "automation-savebar");
  saveBar.append(saveText, makeButton("Cancel", "automation-cancel", closeAutomationEditor, "ghost"), saveButton);

  const view = makeNode("div", "automation-view");
  view.append(header, transfer, strip, panels, saveBar);
  const page = makeNode("div", "automation-view automation-address-page");
  page.hidden = true;
  // The form stays hidden behind the spinner until its tabs are filled, so it never shows half empty.
  view.hidden = true;
  element.append(view, page);
  element.addEventListener("click", (event) => { if (!menu.contains(event.target)) togglePop(false); });

  function togglePop(open) {
    pop.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
  }

  function openTransfer() {
    const here = state.nodeId;
    destination.replaceChildren(...state.options.owners.filter((owner) => ownerKey(owner) !== here).map((owner) => new Option(owner.name, owner.id)));
    transferNote.textContent = state.item.trigger === "webhook"
      ? "The address changes: you get a new secret address to copy after the transfer, and the old one stops working."
      : "The automation moves to the machine you pick and runs there from now on.";
    transferNote.textContent += " Runs already started finish on their original machine.";
    transfer.hidden = false;
  }

  function showTab(id) {
    currentTab = id;
    for (const [tabId, tab] of Object.entries(tabs)) {
      tab.element.hidden = tabId !== id;
      tabButtons[tabId].setAttribute("aria-selected", String(tabId === id));
    }
    Promise.resolve(tabs[id].onShow?.()).catch((error) => say(errorText(error), "error"));
  }

  function paintHeader() {
    const saved = Boolean(state.item);
    title.textContent = state.item?.name ?? "New automation";
    kind.className = `automation-kind ${state.trigger}`;
    kind.textContent = TRIGGERS[state.trigger].badge;
    pill.hidden = actions.hidden = tabButtons.history.hidden = !saved;
    pill.textContent = enabled ? "● On" : "○ Off";
    pill.dataset.on = String(enabled);
    toggle.textContent = enabled ? "Turn off" : "Turn on";
    newAddress.hidden = state.item?.trigger !== "webhook";
    saveButton.textContent = saved ? "Save changes" : "Create automation";
  }

  /** The save bar's one line: what starts it, where it runs and with which model (or command). */
  function paintSummary() {
    unsaved.hidden = !dirty;
    const owner = state.options.owners.find((candidate) => ownerKey(candidate) === state.nodeId);
    const parts = [TRIGGERS[state.trigger].summary, owner?.name];
    if (state.executionMode === "command") parts.push(EXECUTION_MODES.command.summary);
    // Mid-edit a field can be invalid; the line then simply leaves the model out.
    else try { parts.push(tabs.run.read({ projectId: state.projectId, trigger: state.trigger, nodeId: state.nodeId }).model?.modelId); } catch { /* shown when saving */ }
    summary.textContent = parts.filter(Boolean).join(" · ");
  }

  function markDirty() {
    dirty = true;
    paintSummary();
  }

  async function fillAll() {
    const defaults = { projectId: state.projectId, target, trigger: state.trigger };
    await Promise.all(Object.values(tabs).map((tab) => tab.fill(state.item, defaults)));
    dirty = false;
    paintHeader();
    paintSummary();
  }

  /** An automation changed from another place (a sender was allowed): refill unless the person has edits in progress. */
  async function adopt(automation) {
    state.item = automation;
    if (!dirty) await fillAll();
  }

  async function reload() {
    const { automations } = await api(endpoint(""));
    state.item = automations.find((candidate) => candidate.id === state.item.id);
    enabled = state.item.enabled;
    state.trigger = state.item.trigger;
    state.executionMode = state.item.executionMode ?? "agent";
    await fillAll();
  }

  function pickTrigger(next) {
    if (next === state.trigger) return;
    state.trigger = next;
    for (const tab of Object.values(tabs)) tab.onTrigger?.(next);
    paintHeader();
    markDirty();
  }

  function pickExecutionMode(next) {
    if (next === state.executionMode) return;
    state.executionMode = next;
    for (const tab of Object.values(tabs)) tab.onExecutionMode?.(next);
    paintHeader();
    markDirty();
  }

  function changeProject(next) {
    state.projectId = next;
    return loadOwners().then(() => { for (const tab of Object.values(tabs)) tab.onNode?.(); paintSummary(); });
  }

  function save() {
    // Pressed while another action (a machine change, say) is still running: wait for it, then save.
    if (busy) return current.then(save);
    return run(async () => {
      const shared = { projectId: state.projectId, trigger: state.trigger, nodeId: state.nodeId };
      const input = { trigger: state.trigger, executionMode: state.executionMode, enabled, ...setup.read(), ...tabs.trigger.read(shared), ...tabs.run.read(shared), ...tabs.context.read(shared) };
      const creating = !state.item;
      const missingFile = creating ? tabs.context.missingStaged() : null;
      if (missingFile) throw new Error(missingFile);
      // A refused form (a 400, such as a malformed conversation title) is said in the status line, not reported as an error.
      const { automation, secret, bases } = await api(creating ? endpoint() : url(), { method: creating ? "POST" : "PUT", body: JSON.stringify(input), quietStatuses: [400] });
      state.item = automation;
      enabled = automation.enabled;
      window.dispatchEvent(new CustomEvent("automations-changed"));
      await tabs.run.saveTeamReport(automation);
      // Files picked before the automation existed upload now, while the Context tab still holds them.
      if (creating) await tabs.context.uploadStagedFiles(automation);
      await fillAll();
      if (secret !== null) showAddress(secret, bases);
      else say(creating ? "Automation created." : "Changes saved.", "ok");
    });
  }

  /** One line with a Copy button for each way the address is reached. */
  function addressLines(secret, bases) {
    return bases.map((base) => {
      const address = `${base.base}/${secret}`;
      const line = makeNode("div", "automation-address");
      const code = makeNode("code", "", address);
      code.dataset.testid = "automation-address";
      line.append(makeNode("span", "automation-hint", base.label), code, makeButton("Copy", "automation-address-copy", () => copyText(address, "Webhook address copied")));
      return line;
    });
  }

  /** Shown right after a webhook is made, switched to, renewed or transferred. */
  function showAddress(secret, bases) {
    const crumbs = makeNode("div", "automation-crumb");
    crumbs.append(makeButton("‹ Automations", "automation-address-back", closeAutomationEditor, "ghost compact"), makeNode("span", "automation-hint", "/"),
      makeNode("h3", "automation-title", `Address for “${state.item.name}”`), makeNode("span", "automation-kind webhook", TRIGGERS.webhook.badge));
    const head = makeNode("div", "automation-editor-head");
    head.append(crumbs);
    const body = makeNode("div", "automation-panels");
    const inner = makeNode("div", "automation-panel");
    inner.append(makeNode("p", "automation-callout", "Copy the address and give it to whatever should call it. You can read it again from the Trigger tab."));
    if (!bases.length) inner.append(makeNode("p", "automation-hint", "No address is available yet. Join a relay in Settings → Relay, or give this machine a public address, then make a new address from the Trigger tab."));
    inner.append(...addressLines(secret, bases));
    const buttons = makeNode("div", "automation-address-buttons");
    buttons.append(
      makeButton("Done · open the automation", "automation-address-done", () => { page.replaceChildren(); page.hidden = true; view.hidden = false; showTab("setup"); }, "primary"),
      makeButton("Back to Automations", "automation-address-close", closeAutomationEditor, "ghost"),
    );
    inner.append(buttons);
    body.append(inner);
    page.replaceChildren(head, body);
    view.hidden = true;
    page.hidden = false;
  }

  try {
    await fillAll();
  } catch (error) {
    failLoad(`Could not load automation settings: ${errorText(error)}`);
    return;
  }
  showTab("setup");
  loadPanel.remove();
  view.hidden = false;
  element.removeAttribute("aria-busy");
}

