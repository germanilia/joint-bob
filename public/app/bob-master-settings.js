import { api } from "./api.js";
import { confirmAction } from "./shell.js";

const panel = document.querySelector("#settingsPanel-bob-master");
const field = id => panel.querySelector(`#master-${id}`);
const providers = {
  "joint-bob": "Connection or pool",
  "openai-realtime": "OpenAI Realtime (API)",
  "google-realtime": "Google Realtime (Gemini Live)",
  ollama: "Ollama",
  "openai-compatible": "OpenAI or compatible API",
  bedrock: "Amazon Bedrock",
  sagemaker: "Amazon SageMaker",
  jev: "TypeSafe Jev",
  laya: "Laya",
  "openai-decisions": "OpenAI Decisions",
};
const openaiRealtimeModels = [
  ["gpt-realtime-2.1", "GPT Realtime 2.1"],
  ["gpt-realtime-2.1-mini", "GPT Realtime 2.1 Mini"],
  ["gpt-realtime-2", "GPT Realtime 2"],
  ["gpt-realtime", "GPT Realtime"],
  ["gpt-realtime-mini", "GPT Realtime Mini"],
];
const googleRealtimeModels = [
  ["gemini-4-live", "Gemini 4 Live"],
  ["gemini-3.8-live", "Gemini 3.8 Live"],
  ["gemini-3.1-flash-live-preview", "Gemini 3.1 Flash Live Preview"],
];
const isRealtime = provider => provider === "openai-realtime" || provider === "google-realtime";
const realtimeHints = {
  "openai-realtime": "Choose a saved OpenAI key or add an OpenAI Realtime key in Settings → Secrets. API usage is billed separately. While Bob works inside an app or browser window, this planner also gets a picture of that window with each step. That takes Screen Recording, which you allow from Bob → Permissions in the Mac menu bar. GPT Realtime 2.1 Mini costs less than GPT Realtime 2.1 and made more mistakes in our tests.",
  "google-realtime": "Choose a saved Google AI Studio key (GEMINI_API_KEY, GOOGLE_API_KEY or API_KEY) or add a Google AI Studio secret in Settings → Secrets. API usage is billed separately. Turn on billing for the key in Google AI Studio: on the free tier Bob gets only a few decisions a minute, and Google may use what he sends to improve its products. While Bob works inside an app or browser window, this planner also gets a picture of that window with each step. That takes Screen Recording, which you allow from Bob → Permissions in the Mac menu bar. Gemini 3.8 Live is fastest; Gemini 4 Live is the flagship model.",
};
const keys = ["provider", "model", "endpoint", "region", "awsProfile", "keyEnv"];

let sources = [], jevAccounts = [], openaiDecisionAccounts = [], realtimeAccounts = [], googleRealtimeAccounts = [];
const sourceId = source => source ? `${source.type}:${source.id}` : "";
const modelId = model => JSON.stringify([model.harnessId, model.provider, model.id]);
const describeShortcut = chord => chord.split("+").map(key => ({
  ctrl: "⌃", option: "⌥", shift: "⇧", escape: "Esc", space: "Space",
})[key] ?? key.toUpperCase()).join(" ");

function providerFields(kind) {
  const select = field(`${kind}-provider`);
  const source = field(`${kind}-source`);
  const model = field(`${kind}-choice`);
  const info = field(`${kind}-catalog`);
  const reasoning = field(`${kind}-reasoning`);
  const secret = field(kind + "-secret");
  let revision = 0, catalog = [], saved = null;
  const generates = kind !== "decision";
  const realtimeModel = field(kind === "memory" ? "memory-realtime-model" : "realtime-model");
  if (kind === "memory") {
    select.add(new Option("Use planning model", "planner"));
    for (const option of field("realtime-model").options) realtimeModel.add(option.cloneNode(true));
  }
  const local = { planner: "Built-in commands only", decision: "Match workflow names only", memory: "Off" };
  select.add(new Option(local[kind], "local"));
  const advanced = document.createElement("optgroup");
  advanced.label = "Direct providers";
  for (const [id, name] of Object.entries(providers)) {
    if (kind === "decision" && isRealtime(id)) continue;
    if (generates && ["jev", "laya", "openai-decisions"].includes(id)) continue;
    if (id === "joint-bob") select.add(new Option(name, id));
    else advanced.append(new Option(name, id));
  }
  select.append(advanced);
  function setSources(current) {
    source.replaceChildren(new Option("Choose a connection or pool", ""));
    for (const [type, label] of [["connection", "Connections"], ["pool", "Pools"]]) {
      const group = document.createElement("optgroup");
      group.label = label;
      for (const item of sources.filter(entry => entry.type === type)) group.append(new Option(item.label, sourceId(item)));
      if (group.childElementCount) source.append(group);
    }
    if (current && ![...source.options].some(item => item.value === current)) source.add(new Option("Saved source unavailable", current));
    source.value = current;
  }

  function setReasoning(current = "") {
    const offered = catalog.find(item => modelId(item) === model.value)?.thinkingLevels ?? [];
    const levels = [...new Set(offered)].filter(level => level !== "default");
    reasoning.replaceChildren(new Option("Model default", ""),
      ...levels.map(level => new Option(level[0].toUpperCase() + level.slice(1), level)));
    if (current && current !== "default" && !levels.includes(current)) {
      reasoning.add(new Option(`${current} (unavailable)`, current));
    }
    reasoning.value = current === "default" ? "" : current;
    reasoning.closest("label").hidden = select.value !== "joint-bob" || !(levels.length || reasoning.value);
  }

  function setAccounts(config, activeProvider = select.value || config.provider) {
    if (generates) {
      const google = activeProvider === "google-realtime";
      const live = isRealtime(activeProvider);
      const accounts = google ? googleRealtimeAccounts : realtimeAccounts;
      const models = google ? googleRealtimeModels : openaiRealtimeModels;
      const secretLabel = secret.closest("label").querySelector(".master-secret-label");
      if (secretLabel) secretLabel.textContent = google ? "Google AI Studio secret" : "OpenAI Realtime secret";
      secret.replaceChildren(new Option(accounts.length ? "Choose a saved secret" : "Add a key in Settings → Secrets", ""),
        ...accounts.map(account => new Option(account.label, account.id)));
      const matchesSaved = config.provider === activeProvider;
      if (live && matchesSaved && config.secretAccountId && !accounts.some(account => account.id === config.secretAccountId)) {
        secret.add(new Option("Saved secret unavailable", config.secretAccountId));
      }
      secret.value = live && matchesSaved ? config.secretAccountId : "";
      realtimeModel.replaceChildren(...models.map(([value, label]) => new Option(label, value)));
      realtimeModel.value = live && matchesSaved && models.some(([value]) => value === config.model)
        ? config.model
        : google ? "gemini-4-live" : "gpt-realtime-2.1";
      return;
    }
    const openai = activeProvider === "openai-decisions";
    const accounts = openai ? openaiDecisionAccounts : jevAccounts;
    const secretLabel = secret.closest("label").querySelector(".master-secret-label");
    if (secretLabel) secretLabel.textContent = openai ? "OpenAI secret" : "Jev secret";
    secret.replaceChildren(new Option(openai ? "Use System AI’s OpenAI secret" : "Use System AI’s Jev secret", ""),
      ...accounts.map(account => new Option(account.label, account.id)));
    const matchesSaved = config.provider === activeProvider;
    if (matchesSaved && config.secretAccountId && !accounts.some(account => account.id === config.secretAccountId)) {
      secret.add(new Option("Saved secret unavailable", config.secretAccountId));
    }
    if (matchesSaved && config.keyEnv) secret.add(new Option("Existing environment key", "environment"));
    secret.value = matchesSaved ? (config.secretAccountId ?? (config.keyEnv ? "environment" : "")) : "";
  }

  async function loadModels() {
    const current = ++revision, target = source.value;
    catalog = [];
    model.replaceChildren(new Option(target ? "Loading models…" : "Choose a source first", ""));
    model.disabled = true;
    setReasoning();
    info.hidden = true;
    if (!target) {
      info.textContent = sources.length ? "" : "Add a connection or enable a pool for automations in Settings → Connections.";
      info.hidden = Boolean(sources.length);
      return;
    }
    const [type, id] = target.split(":");
    try {
      const result = await api(`/api/bob-master/models?${new URLSearchParams({ type, id })}`);
      if (current !== revision) return;
      catalog = result.models;
      info.textContent = catalog.length ? "" : "This source has no signed-in models on this Mac.";
      info.hidden = Boolean(catalog.length);
    } catch (error) {
      if (current !== revision) return;
      info.textContent = error.message;
      info.hidden = false;
    }
    const selected = saved?.source && sourceId(saved.source) === target
      ? modelId({ harnessId: saved.harnessId, provider: saved.modelProvider, id: saved.model }) : "";
    model.replaceChildren(new Option("Choose a model", ""), ...catalog.map(item => new Option(item.label, modelId(item))));
    if (selected && !catalog.some(item => modelId(item) === selected)) model.add(new Option(`${saved.model} (unavailable)`, selected));
    model.value = selected;
    model.disabled = !catalog.length;
    setReasoning(selected ? saved.thinkingLevel : "");
  }
  model.addEventListener("change", () => setReasoning());
  source.addEventListener("change", () => { saved = null; void loadModels(); });

  function visibility() {
    const provider = select.value;
    const connected = provider === "joint-bob";
    const realtime = isRealtime(provider);
    const usesDecisionSecret = provider === "jev" || provider === "openai-decisions";
    secret.closest("label").hidden = generates ? !realtime : !usesDecisionSecret;
    if (generates) realtimeModel.closest("label").hidden = !realtime;
    if (kind === "planner") {
      const hint = field("realtime-hint");
      hint.hidden = !realtime;
      if (realtime) hint.textContent = realtimeHints[provider];
    }
    if (!connected) reasoning.closest("label").hidden = true;
    for (const element of [source, model]) element.closest("label").hidden = !connected;
    if (!connected) { revision++; info.hidden = true; }
    field(`test-${kind}`).hidden = provider === "local";
    const aws = ["bedrock", "sagemaker"].includes(provider);
    for (const key of keys.slice(1)) {
      const show = !connected && !realtime && provider !== "planner" && !usesDecisionSecret && (key === "model" ? provider !== "local" :
        key === "endpoint" ? ["laya", "ollama", "openai-compatible"].includes(provider) :
        key === "keyEnv" ? provider !== "local" && !aws : aws);
      field(`${kind}-${key}`).closest("label").hidden = !show;
    }
  }
  select.addEventListener("change", () => {
    for (const key of keys.slice(1)) field(`${kind}-${key}`).value = "";
    setAccounts(saved ?? {}, select.value);
    visibility();
    if (select.value === "joint-bob") { setSources(source.value); void loadModels(); }
  });
  return {
    load(config) {
      saved = config;
      for (const key of keys) field(`${kind}-${key}`).value = config[key] ?? "";
      setAccounts(config, config.provider);
      visibility();
      setSources(sourceId(config.source));
      if (select.value === "joint-bob") void loadModels();
    },
    get() {
      if (select.value === "planner") return undefined;
      if (isRealtime(select.value)) {
        if (!secret.value) {
          throw new Error(select.value === "google-realtime"
            ? "Choose a Google AI Studio secret or use a connection or pool."
            : "Choose an OpenAI Realtime secret or use a connection or pool.");
        }
        return { provider: select.value, model: realtimeModel.value, secretAccountId: secret.value };
      }
      if (select.value === "joint-bob") {
        if (!source.value || !model.value) throw new Error("Choose a connection or pool and a model.");
        const [type, id] = source.value.split(":");
        const [harnessId, modelProvider, selected] = JSON.parse(model.value);
        return { provider: "joint-bob", source: { type, id }, harnessId, modelProvider, model: selected,
          ...(reasoning.value ? { thinkingLevel: reasoning.value } : {}) };
      }
      if (select.value === "jev" || select.value === "openai-decisions") {
        return {
          provider: select.value,
          ...(saved?.provider === select.value && saved.model ? { model: saved.model } : {}),
          ...(secret.value === "environment" ? { keyEnv: saved.keyEnv } :
            secret.value ? { secretAccountId: secret.value } : {}),
        };
      }
      return Object.fromEntries(keys.flatMap(key => {
        const input = field(`${kind}-${key}`);
        return !input.closest("label").hidden && input.value.trim() ? [[key, input.value.trim()]] : [];
      }));
    },
  };
}

const planner = providerFields("planner");
const decision = providerFields("decision");
const memory = providerFields("memory");
function showMemoryStatus() {
  const choice = field("memory-provider").value;
  const hint = field("memory-hint");
  hint.textContent = choice === "local" ? "Memory is off." :
    field("decision-provider").value !== "jev" ? "To use memory, choose TypeSafe Jev for workflow matching and verification." :
    choice === "planner" && field("planner-provider").value === "local" ? "Choose a planning model or a separate memory model." : "";
  hint.hidden = !hint.textContent;
}
for (const kind of ["planner", "decision", "memory"]) field(kind + "-provider").addEventListener("change", showMemoryStatus);
const status = field("status");
const save = field("save");
const shortcuts = ["show", "mute", "kill"];
for (const id of shortcuts) {
  for (const mods of ["ctrl+option", "ctrl+option+shift", "ctrl+shift"]) {
    const group = document.createElement("optgroup");
    group.label = describeShortcut(mods);
    for (const key of [..."abcdefghijklmnopqrstuvwxyz0123456789", "space", "escape"]) {
      const chord = `${mods}+${key}`;
      group.append(new Option(describeShortcut(chord), chord));
    }
    field(id).append(group);
  }
}
function showShortcut({ shortcut }) {
  const label = field("shortcut-status");
  if (!shortcut) { label.textContent = ""; return; }
  const version = shortcut.release ? `Running v${shortcut.release}.` : "Earlier version running. Choose Open Bob Master to update.";
  const hint = shortcut.failed.length
    ? `Unavailable shortcuts: ${shortcut.failed.map(describeShortcut).join(", ")}. Choose another below.`
    : `Press ${describeShortcut(shortcut.show)} and speak. Pause to run the command.`;
  label.textContent = `${version} ${hint}`;
}

function showAppList() {
  field("allowed-apps").closest("label").hidden = field("all-apps").checked;
}
field("all-apps").addEventListener("change", showAppList);

let flowRevision = 0;
async function showFlows() {
  const revision = ++flowRevision;
  const results = field("flow-results");
  try {
    const { flows } = await api("/api/bob-master/flows?q=" + encodeURIComponent(field("flow-query").value));
    if (revision !== flowRevision) return;
    results.replaceChildren(...flows.map(flow => {
      const item = document.createElement("li");
      item.textContent = [flow.title, flow.source, flow.tags.map(tag => "#" + tag).join(" ")].join(" · ");
      return item;
    }));
    if (!flows.length) results.textContent = "No matching workflows.";
  } catch (error) {
    if (revision === flowRevision) results.textContent = error.message;
  }
}
field("flow-query").addEventListener("input", showFlows);

const amount = (count, noun) => count ? `${count} ${noun}${count === 1 ? "" : "s"}` : "";

function forgetButton(label, description, forget) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost compact";
  button.textContent = label;
  button.setAttribute("aria-label", description);
  button.addEventListener("click", forget);
  return button;
}

// One part of the list that folds open. What the person had open stays so when the list is shown again.
function fold(id, title, open) {
  const details = document.createElement("details"), summary = document.createElement("summary");
  details.dataset.place = id;
  details.open = open.has(id);
  summary.textContent = title;
  details.append(summary);
  return details;
}

// What Bob learned in one app or on one website: the jobs it can do there again, how the place works and what its panels hold.
function learnedPlace({ place, name, notes, flows, rooms }, open) {
  const details = fold(place, [name, amount(flows.length, "job"), amount(notes.length, "note"), amount(rooms.length, "panel")].filter(Boolean).join(" · "), open);
  for (const [heading, entries] of [["Jobs Bob can do again", flows], ["How it works", notes], ["Where its controls are", rooms]]) {
    if (!entries.length) continue;
    const title = document.createElement("strong"), list = document.createElement("ul");
    title.textContent = heading;
    list.append(...entries.map(({ id, text }) => {
      const item = document.createElement("li"), words = document.createElement("span");
      words.textContent = text;
      item.append(words, forgetButton("Remove", `Remove “${text}”`, () => forget({ place, item: id })));
      return item;
    }));
    if (entries === rooms) {
      const panels = fold(place + " panels", heading, open);
      panels.append(list);
      details.append(panels);
    } else details.append(title, list);
  }
  details.append(forgetButton(`Forget ${name}`, `Forget all that Bob learned in ${name}`, async () => {
    if (await confirmAction({ eyebrow: "Bob Master", title: `Forget ${name}?`, message: `Bob drops all it learned there and starts anew the next time you ask for something in ${name}.`, confirmLabel: "Forget", destructive: true })) await forget({ place });
  }));
  return details;
}

function showLearned({ places }) {
  const list = field("learned");
  const open = new Set([...list.querySelectorAll("details[open]")].map(details => details.dataset.place));
  list.replaceChildren(...places.map(entry => learnedPlace(entry, open)));
  if (!places.length) list.textContent = "Nothing yet.";
}

const listLearned = () => api("/api/bob-master/learned").then(showLearned, error => { field("learned").textContent = error.message; });

async function showApps() {
  const { apps } = await api("/api/bob-master/apps");
  field("learn-app").replaceChildren(new Option("Choose an app", ""), ...apps.map(name => new Option(name)));
  field("learn").disabled = true;
  field("teach").hidden = !apps.length;
}
field("learn-app").addEventListener("change", () => { field("learn").disabled = !field("learn-app").value; });
field("learn").addEventListener("click", async () => {
  const button = field("learn"), told = field("learn-status");
  button.disabled = true;
  told.textContent = "Opening Bob Master on this Mac…";
  try { told.textContent = (await api("/api/bob-master/learn", { method: "POST", body: JSON.stringify({ app: field("learn-app").value }) })).message; }
  catch (error) { told.textContent = error.message; }
  finally { button.disabled = false; }
});
// The app that Bob learns is in front meanwhile. Whoever comes back to this page finds what he learned.
window.addEventListener("focus", () => { if (!panel.hidden) void listLearned(); });

async function forget(what) {
  try {
    showLearned(await api("/api/bob-master/learned?" + new URLSearchParams(what), { method: "DELETE" }));
    await showFlows();
  } catch (error) { status.textContent = error.message; }
}

export async function loadBobMasterSettings() {
  save.disabled = true;
  const [view, catalog] = await Promise.all([api("/api/bob-master/settings"), api("/api/bob-master/sources")]);
  const { available, bundled, settings } = view;
  sources = catalog.sources;
  jevAccounts = catalog.jevAccounts;
  openaiDecisionAccounts = catalog.openaiDecisionAccounts ?? [];
  realtimeAccounts = catalog.realtimeAccounts;
  googleRealtimeAccounts = catalog.googleRealtimeAccounts ?? [];
  showShortcut(view);
  field("open").hidden = !bundled;
  field("setup").textContent = bundled
    ? "Open the Mac companion to use voice and desktop commands."
    : available
      ? "Install the latest Joint Bob release from Settings → Updates to get the Mac companion."
      : "Open these settings on the Mac where you want to use Bob Master.";
  planner.load(settings.planner);
  decision.load(settings.decision);
  memory.load(settings.memory ?? { provider: "planner" });
  showMemoryStatus();
  for (const id of ["voice", "language"]) field(id).value = settings[id];
  const listening = field("voice-secret");
  listening.replaceChildren(new Option(realtimeAccounts.length ? "Choose a saved secret" : "Add an OpenAI key in Settings → Secrets", ""),
    ...realtimeAccounts.map(account => new Option(account.label, account.id)));
  if (settings.voiceSecretAccountId && !realtimeAccounts.some(account => account.id === settings.voiceSecretAccountId)) {
    listening.add(new Option("Saved secret unavailable", settings.voiceSecretAccountId));
  }
  listening.value = settings.voiceSecretAccountId ?? "";
  showVoiceSecret();
  field("speak").checked = settings.speak;
  field("read-inbox").checked = settings.readInbox;
  field("sight").checked = settings.sight;
  field("learn-flows").checked = settings.learnFlows;
  void showFlows();
  void listLearned();
  if (bundled) showApps().catch(error => { status.textContent = error.message; });
  for (const id of ["show", "mute", "kill"]) field(id).value = settings.shortcuts[id];
  field("all-apps").checked = settings.allowAllApps;
  showAppList();
  field("allowed-apps").value = settings.allowedApps.join("\n");
  field("workflows").value = JSON.stringify(settings.workflows, null, 2);
  save.disabled = false;
}

field("open").addEventListener("click", async () => {
  const button = field("open");
  button.disabled = true;
  status.textContent = "Opening Bob Master on this Mac…";
  try {
    const result = await api("/api/bob-master/open", { method: "POST" });
    status.textContent = result.message;
    showShortcut(await api("/api/bob-master/settings"));
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});

// Listening through OpenAI needs one of the saved OpenAI keys.
function showVoiceSecret() {
  const live = field("voice").value === "openai-live";
  field("voice-secret").closest("label").hidden = !live;
  field("voice-hint").hidden = !live;
}
field("voice").addEventListener("change", showVoiceSecret);

function requestBody() {
  const listening = field("voice").value === "openai-live" && field("voice-secret").value;
  return {
    planner: planner.get(), decision: decision.get(), memory: memory.get(),
    ...(listening ? { voiceSecretAccountId: listening } : {}),
    voice: field("voice").value, language: field("language").value.trim(), speak: field("speak").checked, readInbox: field("read-inbox").checked,
    shortcuts: Object.fromEntries(["show", "mute", "kill"].map(id => [id, field(id).value.trim().toLowerCase()])),
    learnFlows: field("learn-flows").checked,
    sight: field("sight").checked,
    allowAllApps: field("all-apps").checked,
    allowedApps: field("allowed-apps").value.split(/[\n,]/).map(id => id.trim()).filter(Boolean),
    workflows: JSON.parse(field("workflows").value || "[]"),
  };
}

save.addEventListener("click", async () => {
  save.disabled = true;
  try {
    await api("/api/bob-master/settings", { method: "PUT", body: JSON.stringify(requestBody()) });
    void showFlows();
    status.textContent = "Saved. Reopen the Bob Master panel to refresh its voice and shortcut settings.";
  } catch (error) { status.textContent = error.message; }
  finally { save.disabled = false; }
});

for (const kind of ["planner", "decision", "memory"]) {
  const button = field(`test-${kind}`);
  const feedback = field(`${kind}-test-result`);
  button.closest("fieldset").addEventListener("input", () => { feedback.textContent = ""; });
  button.addEventListener("click", async () => {
    button.disabled = true;
    feedback.dataset.state = "pending";
    feedback.textContent = "Testing saved model…";
    try {
      const result = await api("/api/bob-master/test-model", {
        method: "POST", body: JSON.stringify({ kind }), quietStatuses: [502], signal: AbortSignal.timeout(45000),
      });
      if (!feedback.textContent) return;
      feedback.dataset.state = "passed";
      feedback.textContent = `✓ ${result.message}`;
    } catch (error) {
      if (!feedback.textContent) return;
      feedback.dataset.state = "failed";
      feedback.textContent = `Test failed. ${error.cause?.message || error.message}`;
    }
    finally { button.disabled = false; }
  });
}

field("example").addEventListener("click", () => {
  try {
    const workflows = JSON.parse(field("workflows").value || "[]");
    if (!workflows.some(workflow => workflow.name === "Start my day")) {
      workflows.push({ name: "Start my day", aliases: ["get ready for work"], steps: [
        { kind: "open", target: "Calendar" }, { kind: "bob", target: "home" },
      ] });
      field("workflows").value = JSON.stringify(workflows, null, 2);
    }
    field("workflows").focus();
  } catch (error) { status.textContent = error.message; }
});
