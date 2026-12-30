// Automation editor, Run tab: where each run happens (a new conversation in the project, one
// conversation, or a personal assistant), on which machine, with which harness, model, reasoning and
// subscription pool, what happens around the run, and the optional auto reply.
import { harnessOption } from "../harness-metadata.js";
import { card, field, input, segmented, select, switchRow, textarea } from "./automation-trigger.js";
import { fillModelOptions, fillThinkingOptions, selectedModel } from "./git-reviewer-options.js";
import { createAutomationPoolPicker } from "./provider-profile-picker.js";
import { makeNode } from "./relay-ui.js";
import { state } from "./state.js";

/** Used when the server offers no auto reply defaults: the person writes the instructions. */
const ownerLabel = (owner) => `${owner.name} (${owner.local ? "this machine" : owner.twin ? "twin" : "shared machine"})`;

export function createRunTab(ctx) {
  const element = makeNode("div", "atab");
  element.addEventListener("input", () => ctx.markDirty());
  element.addEventListener("change", () => ctx.markDirty());
  let assistantId = null;
  let wantedSession = "";
  let conversationsKey = "";
  let auto = null; // { harnesses, defaults }, loaded once
  let autoReady = false;

  // Where it runs
  const kind = segmented("automation-target", [["project", "A new conversation each time in the project"], ["conversation", "One conversation"], ["assistant", "A personal assistant"]], () => { syncKind(); ctx.markDirty(); });
  const conversation = select();
  const conversationField = field("Conversation", conversation, "automation-conversation", "Each run adds to this conversation when Fresh worktree is off; with it on, each run starts its own conversation.");
  const assistantNote = makeNode("p", "atab-hint", "Every run routes through the personal assistant, and its decision model chooses the conversation. Its own settings decide the harness, model and reasoning.");
  const machine = select();
  const harness = select();
  const model = select();
  const reasoning = select();
  const machineField = field("Execution machine", machine, "automation-machine", "The machine that stores and runs it.");
  const harnessField = field("Harness", harness, "automation-harness");
  const modelField = field("Model", model, "automation-model");
  const reasoningField = field("Reasoning", reasoning, "automation-reasoning");
  const grid = makeNode("div", "atab-grid");
  grid.append(machineField, harnessField, modelField, reasoningField);
  const pool = createAutomationPoolPicker(reasoningField, "automation-pool", () => ctx.api(ctx.endpoint("/profiles?models=1"), { quietStatuses: [503] }), { allowProfile: true });
  const profile = select();
  const profileField = field("Provider profile", profile, "automation-provider-profile");
  pool.element.after(profileField);
  let sources = null;
  const worktree = switchRow("Fresh worktree each run", "Starts from origin/main in a temporary worktree and removes it after the run. Each run starts its own conversation.", "automation-worktree");
  const preserve = switchRow("Keep files between runs", "Leaves the run's files in place for the next run. Only without a fresh worktree.", "automation-preserve-files");
  const executionTarget = select();
  executionTarget.replaceChildren(new Option("This machine", "local"), new Option("AgentCore (cloud)", "agentcore"));
  const executionTargetField = field("Runs on", executionTarget, "automation-execution-target", "AgentCore needs a fresh worktree. Sign-ins and pools come from this machine.");
  const where = card("Where and with what", "", kind.element, conversationField, assistantNote, grid, worktree.row, preserve.row, executionTargetField);

  // Around the run
  const cleanup = switchRow("Clean up after run", "Removes the isolated worktree and its downloads, attachments and generated files after success or failure. Keeps run metadata and logs. Files outside the worktree are not removed.", "automation-cleanup-after-run");
  const pauseOnFailure = switchRow("Turn the automation off after a failed run", "Off tries again at the next scheduled time or call.", "automation-pause-on-failure");
  const markForReview = switchRow("Count completed runs toward Needs review", "", "automation-mark-for-review");
  const hideFromHistory = switchRow("Hide from conversation history", "Even when “Show automations” is on.", "automation-hide-from-history");
  const bypass = switchRow("Bypass Guardian for this automation's turns", "Enforced rules, relay rules and team safeguards still apply.", "automation-bypass-guardian");
  // Shown for a saved automation on the machine that hosts a team: the team's Chief posts a note about each finished run.
  const reportTeam = select();
  const reportField = field("Report to", reportTeam, "automation-team-report", "By default, the Chief summarizes each finished run for Telegram.");
  reportField.hidden = true;
  // Which of the team's linked Telegram groups gets the note: by default the team chat group, or every group without one.
  const reportGroup = select();
  const groupField = field("In the Telegram group", reportGroup, "automation-team-report-group", "Only this group gets the note.");
  groupField.hidden = true;
  // Told to the Chief with every report from this automation: what to include, when to stay quiet, whom to call.
  const direct = switchRow("Post the run’s answer as written", "Skip the Chief. Empty Chief replies also fall back to the original answer, without redaction.", "automation-report-direct", false);
  const onRequest = switchRow("Send only when the agent requests it", "AgentCore can post directly to the selected group during a run. No automatic summary is sent.", "automation-report-on-request", false);
  const reportHow = textarea(3);
  reportHow.maxLength = 2000;
  reportHow.placeholder = "For example: post only when there are new errors, as a short list with counts, and call /devops if one is critical.";
  const howField = field("How to report", reportHow, "automation-team-report-how", "The Chief follows this when it writes the note.");
  howField.hidden = true;
  let reportTeams = [];
  let reportSaved = null;
  const reportChoice = () => JSON.stringify([reportTeam.value || null, reportTeam.value && reportGroup.value || null, reportTeam.value && reportHow.value.trim() || null, !onRequest.input.checked && direct.input.checked, Boolean(reportTeam.value && onRequest.input.checked)]);
  function showReportOptions() {
    const requested = onRequest.input.checked;
    onRequest.row.hidden = !reportTeam.value || (executionTarget.value !== "agentcore" && !requested);
    direct.row.hidden = !reportTeam.value || requested;
    howField.hidden = !reportTeam.value || requested || direct.input.checked;
  }
  for (const control of [executionTarget, onRequest.input, direct.input]) control.addEventListener("change", showReportOptions);
  function showGroups(chatId) {
    const groups = reportTeams.find((team) => team.id === reportTeam.value)?.groups ?? [];
    reportGroup.replaceChildren(new Option("The team chat group, or every group", ""), ...groups.map((group) => new Option(group.title ?? `Group ${group.chatId}`, group.chatId)));
    reportGroup.value = groups.some((group) => group.chatId === chatId) ? chatId : "";
    groupField.hidden = !groups.length;
  }
  reportTeam.addEventListener("change", () => { showGroups(null); showReportOptions(); });
  // A run over the limit waits in line; a run that finds the line full is refused. The box shows the default, and saving the default stores 0, so a later change of the default reaches this automation.
  const RUNS_AT_ONCE = 4;
  const RUNS_WAITING = 15;
  const maxConcurrent = input("number", { min: 1, max: 1000, step: 1, value: String(RUNS_AT_ONCE) });
  const maxQueued = input("number", { min: 1, max: 1000, step: 1, value: String(RUNS_WAITING) });
  const limits = card("Limits", "",
    field("Most runs at once", maxConcurrent, "automation-max-concurrent", "A run that starts while this many are going waits in line. Settings → Node sets a limit for all automations on this machine."),
    field("Most runs waiting", maxQueued, "automation-max-queued", "When this many are already waiting, a new run is refused and recorded in History."));
  const limitOf = (box, fallback) => {
    const chosen = Number(box.value) || fallback;
    return chosen === fallback ? 0 : chosen;
  };
  const after = card("After the run", "", cleanup.row, pauseOnFailure.row, markForReview.row, hideFromHistory.row, bypass.row);
  const reporting = card("Telegram reports", "", reportField, groupField, onRequest.row, direct.row, howField);
  reporting.dataset.testid = "automation-reporting";
  reporting.hidden = true;
  const reportUrl = (item) => `/api/control-center/automations/${item.trigger}/${encodeURIComponent(item.id)}/team-report`;
  async function loadTeamReport(item) {
    const { teamId, chatId, instructions, teams, here, onRequest:requested, direct:asWritten } = await ctx.api(reportUrl(item));
    if (ctx.state.item?.id !== item.id || !here || !teams.length) return;
    onRequest.input.checked = Boolean(requested);
    direct.input.checked = Boolean(asWritten);
    reportTeams = teams;
    reportTeam.replaceChildren(new Option("No team", ""), ...teams.map((team) => new Option(team.name, team.id)));
    reportTeam.value = teamId ?? "";
    showGroups(chatId);
    reportHow.value = instructions ?? "";
    showReportOptions();
    reportSaved = reportChoice();
    reportField.hidden = false;
    reporting.hidden = false;
  }

  // Auto reply
  const autoSwitch = switchRow("Auto reply", "A second agent keeps the conversation going until your stop criteria, the reply limit or a manual Stop. Retries may incur model costs.", "automation-autoreply-switch", true);
  const arHarness = select();
  const arModel = select();
  const arThinking = select();
  const arInstructions = textarea(3);
  const arStop = textarea(3);
  const arLimit = input("number", { min: 1, step: 1, placeholder: "Unlimited" });
  const arTools = switchRow("Let the responder inspect files and run checks", "", "automation-autoreply-tools");
  const arThinkingField = field("Responder reasoning", arThinking, "automation-autoreply-reasoning");
  const arGrid = makeNode("div", "atab-grid");
  arGrid.append(field("Responder harness", arHarness, "automation-autoreply-harness"), field("Responder model", arModel, "automation-autoreply-model"), arThinkingField);
  const arPool = createAutomationPoolPicker(arThinkingField, "automation-autoreply-pool", () => ctx.api(ctx.endpoint("/profiles"), { quietStatuses: [503] }));
  const arBody = makeNode("div", "atab-stack");
  arBody.append(arGrid,
    field("Instructions", arInstructions, "automation-autoreply-instructions"),
    field("Stop only when", arStop, "automation-autoreply-stop"),
    field("Maximum replies", arLimit, "automation-autoreply-limit"),
    arTools.row);
  const autoReply = card("Auto reply", "", autoSwitch.row, arBody);

  element.append(where, limits, after, reporting, autoReply);

  // ---- harness, model and reasoning ----

  const restricted = () => Boolean(pool.select.value);
  const bobAuto = "bob-auto";
  const autoAllowed = () => pool.select.value !== "none";
  const modelKeyOf = (item) => `${item.provider}|${item.id}`;

  function executionOptions() {
    if (!restricted()) return ctx.state.options;
    const selected = sources?.pools.find(({ id }) => id === pool.select.value);
    const ids = new Set(pool.select.value === "none" ? [profile.value] : selected?.members.map(member => member.profileId));
    const harnesses = new Map(), models = new Map();
    for (const entry of sources?.catalogues ?? []) {
      if (!ids.has(entry.profileId) || !entry.models.length) continue;
      const harnessId = entry.harness.id;
      harnesses.set(harnessId, entry.harness);
      for (const model of entry.models) {
        const key = `${harnessId}|${modelKeyOf(model)}`;
        const thinkingLevels = [...new Set([...(models.get(key)?.thinkingLevels ?? []), ...model.thinkingLevels])];
        models.set(key, { ...model, thinkingLevels, harnessId });
      }
    }
    return { harnesses: [...harnesses.values()], models: [...models.values()] };
  }

  function fillHarnesses(engine, modelKey, effort, keepUnavailable = false) {
    const { harnesses } = executionOptions();
    const locked = kind.value() === "conversation" && conversation.selectedOptions[0]?.dataset.engine;
    if (locked) engine = locked;
    const choices = harnesses.map((item) => new Option(item.label, item.id));
    if (!restricted()) choices.unshift(new Option("Machine default", ""));
    if (!locked && autoAllowed() && harnesses.length) choices.push(new Option("Full Auto", bobAuto));
    if (engine && (keepUnavailable || locked) && !choices.some(option => option.value === engine)) choices.push(new Option(`${engine} (unavailable)`, engine));
    if (!choices.length) choices.push(new Option("No compatible harness", ""));
    harness.replaceChildren(...choices);
    if (choices.some(option => option.value === engine)) harness.value = engine;
    renderExecution(modelKey, effort, keepUnavailable);
  }

  function renderExecution(modelKey = "", effort = "", keepUnavailable = false) {
    const { harnesses, models } = executionOptions();
    const engine = harness.value || harnesses[0]?.id;
    const available = models.filter((item) => item.harnessId === engine);
    const choices = available.map((item) => new Option(item.label, modelKeyOf(item)));
    if (engine === bobAuto) choices.push(new Option("Bob Auto", bobAuto));
    else if (autoAllowed() && available.length) choices.unshift(new Option("Bob Auto", bobAuto));
    if (!restricted() && engine !== bobAuto) choices.unshift(new Option("Harness default", ""));
    if (modelKey && keepUnavailable && !choices.some(option => option.value === modelKey)) choices.push(new Option(`${modelKey.split("|")[1]} (unavailable)`, modelKey));
    if (!choices.length) choices.push(new Option("No compatible model", ""));
    model.replaceChildren(...choices);
    if (choices.some(option => option.value === modelKey)) model.value = modelKey;
    const selected = available.find((item) => modelKeyOf(item) === model.value);
    reasoning.disabled = model.value === bobAuto;
    if (reasoning.disabled) {
      reasoning.replaceChildren(new Option("Automatic", ""));
      return;
    }
    const levels = [...(selected?.thinkingLevels ?? (!restricted() ? harnesses.find((item) => item.id === engine)?.thinkingLevels : []) ?? [])];
    const options = restricted()
      ? levels.map(level => new Option(level === "default" ? "Model default" : level, level))
      : [new Option("Harness default", ""), ...levels.filter(level => level !== "default").map(level => new Option(level, level))];
    if (effort && keepUnavailable && !levels.includes(effort)) options.push(new Option(`${effort} (unavailable)`, effort));
    if (!options.length) options.push(new Option("No reasoning options", ""));
    reasoning.replaceChildren(...options);
    if (options.some(option => option.value === effort)) reasoning.value = effort;
    else if (restricted() && levels.includes("medium") && !levels.includes("default")) reasoning.value = "medium";
  }

  function fillProfiles(savedId) {
    const ready = new Set(sources?.catalogues.filter(entry => entry.models.length).map(entry => entry.profileId));
    const profiles = sources?.profiles.filter(entry => ready.has(entry.id)) ?? [];
    profile.replaceChildren(...profiles.map(entry => new Option(entry.label, entry.id)));
    if (savedId && !profiles.some(entry => entry.id === savedId)) profile.add(new Option("Saved profile (unavailable)", savedId));
    if (!profile.options.length) profile.add(new Option("No available profiles", ""));
    if (savedId) profile.value = savedId;
    profileField.hidden = kind.value() === "assistant" || pool.select.value !== "none";
  }

  async function refreshSources(item) {
    sources = null;
    const loaded = await pool.refresh(item);
    if (!loaded) return;
    sources = loaded;
    fillProfiles(item?.providerProfileId);
    fillHarnesses(harness.value, model.value, reasoning.value, Boolean(item));
  }

  function renderMachine() {
    const { owners } = ctx.state.options;
    machine.replaceChildren(...owners.map((owner) => new Option(ownerLabel(owner), owner.id)));
    machine.value = ctx.state.nodeId || owners.find((owner) => owner.local).id;
  }

  // ---- conversations ----

  /** A conversation runs on its own harness, so picking one sets the harness. */
  function syncConversationHarness() {
    const engine = conversation.selectedOptions[0]?.dataset.engine || "";
    if (engine && engine !== harness.value) fillHarnesses(engine, "", "");
  }

  /** Conversations an automation can write to: live ones, not read-only copies. */
  async function loadConversations() {
    const projectId = ctx.state.projectId;
    const key = `${ctx.state.nodeId}|${projectId}`;
    if (key === conversationsKey) return;
    conversationsKey = key;
    try {
      const { sessions } = await ctx.api(ctx.endpoint(`/projects/${encodeURIComponent(projectId)}/sessions`));
      if (key !== conversationsKey) return;
      const usable = sessions.filter((session) => !session.readOnly && !session.doneAt);
      const keep = conversation.value || wantedSession;
      conversation.replaceChildren(...(usable.length ? usable.map((session) => {
        const option = new Option(session.title || session.firstMessage || session.id, session.id);
        option.dataset.engine = session.harnessId;
        return option;
      }) : [new Option("No conversations in this project", "")]));
      if (usable.some((session) => session.id === keep)) conversation.value = keep;
      syncConversationHarness();
    } catch (error) {
      conversationsKey = "";
      ctx.say(error.message, "error");
    }
  }

  function syncKind() {
    const isCommand = ctx.state.executionMode === "command";
    const picked = kind.value();
    const isConversation = !isCommand && picked === "conversation";
    const isAssistant = !isCommand && picked === "assistant";
    kind.element.hidden = isCommand;
    conversationField.hidden = !isConversation;
    assistantNote.hidden = !isAssistant;
    pool.element.hidden = isCommand;
    profileField.hidden = isCommand || isAssistant || pool.select.value !== "none";
    harness.disabled = isCommand || isConversation || isAssistant;
    for (const node of [harnessField, modelField, reasoningField, preserve.row, executionTargetField]) node.hidden = isCommand || isAssistant;
    for (const node of [markForReview.row, hideFromHistory.row, bypass.row, autoReply]) node.hidden = isCommand;
    if (cleanup.input.checked) {
      worktree.input.checked = true;
      preserve.input.checked = false;
    }
    worktree.input.disabled = cleanup.input.checked;
    preserve.input.disabled = worktree.input.checked;
    machine.disabled = Boolean(ctx.state.item) || isAssistant;
    if (isConversation) void loadConversations();
  }

  // ---- auto reply ----

  async function loadAuto() {
    if (!state.harnesses.length) state.harnesses = (await ctx.api("/api/harnesses")).harnesses;
    auto ??= { harnesses: state.harnesses.filter((item) => item.runtimeConfigured), defaults: await ctx.api("/api/auto-respond/defaults") };
  }

  const autoHarness = () => auto.harnesses.find((item) => item.id === arHarness.value);

  /** Never pass null as `preferred`: fillModelOptions only defaults undefined. */
  function fillAutoReplyModels(saved) {
    const picked = autoHarness();
    if (picked) fillModelOptions(picked, ctx.state.options.models, arModel, arThinking, saved ?? {});
  }

  function editAutoReply(saved) {
    arHarness.replaceChildren(...auto.harnesses.map(harnessOption));
    const wanted = saved?.harnessId ?? harness.value;
    arHarness.value = auto.harnesses.some((item) => item.id === wanted) ? wanted : auto.harnesses[0].id;
    fillAutoReplyModels(saved);
    autoSwitch.input.checked = Boolean(saved);
    arBody.hidden = !saved;
    arInstructions.value = saved?.instructions ?? auto.defaults.instructions;
    arStop.value = saved?.stopInstructions ?? auto.defaults.stopInstructions;
    arLimit.value = saved ? saved.maxResponses ?? "" : auto.defaults.maxResponses;
    arTools.input.checked = saved?.useTools !== false;
    void arPool.refresh(saved);
  }

  function readAutoReply() {
    if (!autoSwitch.input.checked) return null;
    const picked = autoHarness();
    if (!picked) throw new Error("Choose an auto reply harness");
    const instructions = arInstructions.value.trim();
    if (!instructions) throw new Error("Write instructions for auto reply");
    const { provider, modelId } = selectedModel(arModel);
    return {
      ...arPool.value(), harnessId: picked.id,
      provider: provider || picked.configuration?.fixedProvider || picked.defaults.provider, modelId,
      thinkingLevel: arThinking.value, instructions,
      stopInstructions: arStop.value.trim(),
      maxResponses: arLimit.value ? Number(arLimit.value) : null,
      useTools: arTools.input.checked,
    };
  }

  // ---- events ----

  machine.addEventListener("change", () => ctx.run(() => ctx.setNode(machine.value)));
  harness.addEventListener("change", () => renderExecution());
  model.addEventListener("change", () => renderExecution(model.value, reasoning.value));
  pool.select.addEventListener("change", () => {
    profileField.hidden = pool.select.value !== "none";
    fillHarnesses(harness.value, model.value, reasoning.value);
  });
  profile.addEventListener("change", () => fillHarnesses(harness.value, model.value, reasoning.value));
  conversation.addEventListener("change", syncConversationHarness);
  worktree.input.addEventListener("change", syncKind);
  cleanup.input.addEventListener("change", syncKind);
  autoSwitch.input.addEventListener("change", () => { arBody.hidden = !autoSwitch.input.checked; });
  arHarness.addEventListener("change", () => fillAutoReplyModels());
  arModel.addEventListener("change", () => fillThinkingOptions(autoHarness(), ctx.state.options.models, arModel, arThinking, arThinking.value));

  return {
    element,
    fill(item, defaults) {
      const target = item?.target ?? defaults?.target;
      assistantId = target?.kind === "assistant" ? target.assistantId : null;
      kind.hide("assistant", !assistantId);
      kind.disable(Boolean(assistantId));
      kind.set(target?.kind ?? "project");
      wantedSession = target?.kind === "conversation" ? target.sessionId : "";
      conversationsKey = "";
      conversation.replaceChildren();
      renderMachine();
      machineField.lastChild.textContent = item ? "Use Transfer in the ⋯ menu to move it." : "The machine that stores and runs it.";
      // A new automation starts on Full Auto wherever that is allowed.
      const fullAuto = item?.routingScope === "all" || !item && !target?.engine && target?.kind !== "assistant" && autoAllowed();
      const engine = fullAuto ? bobAuto : target?.kind === "assistant" ? "" : target?.engine ?? "";
      const modelKey = item?.routingScope ? bobAuto : item?.model ? `${item.model.provider}|${item.model.modelId}` : "";
      void refreshSources(item);
      fillHarnesses(engine, modelKey, item?.reasoning ?? "", Boolean(item));
      worktree.input.checked = item?.runInWorktree ?? (ctx.state.executionMode !== "command");
      preserve.input.checked = item?.preserveFiles ?? false;
      cleanup.input.checked = item?.cleanupAfterRun ?? false;
      executionTarget.value = item?.executionTarget ?? "local";
      pauseOnFailure.input.checked = item?.pauseOnFailure ?? false;
      maxConcurrent.value = String(item?.maxConcurrent || RUNS_AT_ONCE);
      maxQueued.value = String(item?.maxQueued || RUNS_WAITING);
      markForReview.input.checked = item?.markForReview ?? false;
      hideFromHistory.input.checked = item?.hideFromHistory ?? false;
      bypass.input.checked = item?.bypassGuardian ?? false;
      syncKind();
      reportField.hidden = true;
      groupField.hidden = true;
      howField.hidden = true;
      reporting.hidden = true;
      reportSaved = null;
      if (item && !assistantId) loadTeamReport(item).catch((error) => ctx.say(error.message, "error"));
      autoReady = false;
      loadAuto().then(() => { editAutoReply(item?.autoRespond ?? null); autoReady = true; }).catch((error) => ctx.say(error.message, "error"));
    },
    read(shared) {
      const projectId = shared.projectId;
      if (reportSaved !== null && reportTeam.value && onRequest.input.checked) {
        if (ctx.state.executionMode === "command" || executionTarget.value !== "agentcore" || kind.value() === "assistant")
          throw new Error("Choose AgentCore or turn off on-demand Telegram reports");
        if (!reportGroup.value) throw new Error("Choose one Telegram group for on-demand reports");
      }
      if (ctx.state.executionMode === "command") {
        return {
          target: { kind: "project", projectId },
          model: null, reasoning: null, providerProfileId: null, providerPoolId: null, routingScope: null,
          runInWorktree: worktree.input.checked, cleanupAfterRun: cleanup.input.checked, executionTarget: "local", preserveFiles: false, bypassGuardian: false,
          markForReview: false, hideFromHistory: false, pauseOnFailure: pauseOnFailure.input.checked, maxConcurrent: limitOf(maxConcurrent, RUNS_AT_ONCE), maxQueued: limitOf(maxQueued, RUNS_WAITING),
          autoRespond: null,
        };
      }
      const picked = kind.value();
      if (picked === "conversation" && !conversation.value) throw new Error("Choose the conversation each run adds to");
      if (!autoReady) throw new Error("Auto reply settings are still loading");
      const target = picked === "assistant" ? { kind: "assistant", projectId, assistantId }
        : picked === "conversation" ? { kind: "conversation", projectId, sessionId: conversation.value, engine: conversation.selectedOptions[0].dataset.engine }
          : { kind: "project", projectId, ...(harness.value && harness.value !== bobAuto ? { engine: harness.value } : {}) };
      const poolChoice = pool.value();
      const noPool = pool.select.value === "none";
      const assignment = noPool ? { providerProfileId: profile.value || null, providerPoolId: null } : poolChoice;
      const routingScope = picked !== "assistant" && model.value === bobAuto ? (harness.value === bobAuto ? "all" : "harness") : null;
      if (routingScope === "harness" && target.kind === "project" && !target.engine) target.engine = executionOptions().harnesses[0]?.id;
      const saved = ctx.state.item;
      const unchanged = saved && assignment.providerProfileId === (saved.providerProfileId ?? null)
        && assignment.providerPoolId === (saved.providerPoolId ?? null) && harness.value === (saved.target.engine ?? "")
        && model.value === (saved.model ? modelKeyOf({ ...saved.model, id: saved.model.modelId }) : "") && reasoning.value === (saved.reasoning ?? "");
      if (picked !== "assistant" && restricted() && !unchanged && !routingScope) {
        const selected = executionOptions().models.find(item => item.harnessId === harness.value && modelKeyOf(item) === model.value);
        if (!selected) throw new Error(noPool ? "Choose a profile and a model it can run" : "Choose a harness and model available in the selected pool");
        if (reasoning.value && !selected.thinkingLevels.includes(reasoning.value)) throw new Error("Choose a reasoning level available for this model");
      }
      const [provider, modelId] = model.value.split("|");
      const chosenModel = picked !== "assistant" && modelId ? { provider, modelId } : null;
      const chosenReasoning = picked === "assistant" ? null : reasoning.value || null;
      // With the machine default harness, a model or reasoning choice is pinned to the first harness so it cannot land on another one.
      if (target.kind === "project" && !target.engine && (chosenModel || chosenReasoning)) target.engine = ctx.state.options.harnesses[0]?.id;
      return {
        target, model: chosenModel, reasoning: chosenReasoning, routingScope, ...assignment,
        runInWorktree: worktree.input.checked, cleanupAfterRun: cleanup.input.checked, executionTarget: picked === "assistant" ? "local" : executionTarget.value, preserveFiles: preserve.input.checked, bypassGuardian: bypass.input.checked,
        markForReview: markForReview.input.checked, hideFromHistory: hideFromHistory.input.checked, pauseOnFailure: pauseOnFailure.input.checked, maxConcurrent: limitOf(maxConcurrent, RUNS_AT_ONCE), maxQueued: limitOf(maxQueued, RUNS_WAITING),
        autoRespond: readAutoReply(),
      };
    },
    /** Saved on its own after the automation itself: it lives on the machine that runs it. */
    async saveTeamReport(item) {
      if (reportSaved === null || reportChoice() === reportSaved) return;
      const [teamId, chatId, instructions, direct, onRequest] = JSON.parse(reportChoice());
      await ctx.api(reportUrl(item), { method: "PUT", body: JSON.stringify({ teamId, chatId, instructions, direct, onRequest }) });
      reportSaved = reportChoice();
    },
    onShow: syncKind,
    onExecutionMode(mode) {
      if (!ctx.state.item && mode === "command") {
        worktree.input.checked = false;
        cleanup.input.checked = false;
      }
      syncKind();
    },
    /** Resolves when the machine's pools are in, so a save pressed right after a machine change sees them. */
    onNode() {
      renderMachine();
      const refreshed = [refreshSources(ctx.state.item)];
      conversationsKey = "";
      syncKind();
      if (autoReady) {
        fillAutoReplyModels({ ...selectedModel(arModel), thinkingLevel: arThinking.value });
        refreshed.push(arPool.refresh(ctx.state.item?.autoRespond));
      }
      return Promise.all(refreshed);
    },
  };
}

