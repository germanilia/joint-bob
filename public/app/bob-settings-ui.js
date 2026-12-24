// In-window model, memory, and UI flow configuration for Bob's floating and full-page chat window.
import { api } from "./api.js";
import { toast } from "./shell.js";

const PROVIDER_LABELS = {
  "joint-bob": "Specific connection / pool model",
  "google-realtime": "Google Realtime (Gemini Live)",
  "openai-realtime": "OpenAI Realtime (API)",
  jev: "TypeSafe Jev",
  laya: "Laya",
  "openai-decisions": "OpenAI Decisions",
  ollama: "Ollama",
  "openai-compatible": "OpenAI or compatible API",
  bedrock: "Amazon Bedrock",
  sagemaker: "Amazon SageMaker",
};

const ADMIN_PROVIDERS = new Set(["ollama", "openai-compatible", "bedrock", "sagemaker", "laya", "openai-decisions"]);
const REALTIME_PROVIDERS = new Set(["google-realtime", "openai-realtime"]);
const DECISION_PROVIDERS = new Set(["jev", "laya", "openai-decisions"]);

const ROLES = [
  { id: "assistant", key: "assistantModel", title: "Assistant", hint: "Answers questions, status, and conversations", defaultLabel: "Bob Auto (project pool)" },
  { id: "ui", key: "uiModel", title: "UI operator", hint: "Clicks, types, scrolls, and operates the app", defaultLabel: "Auto (Bob Master / project pool)" },
  { id: "decision", key: "decisionModel", title: "Decision", hint: "Picks UI flows and routes requests", defaultLabel: "Auto (Bob Master / default)" },
  { id: "memory", key: "memoryModel", title: "Memory", hint: "Remembers preferences and facts", defaultLabel: "Follow Assistant (Bob Auto)" },
];

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const sourceKey = (src) => (src ? `${src.type}:${src.id}` : "");
const modelKey = (m) => JSON.stringify([m.harnessId, m.provider, m.id]);

export function initBobSettingsUi({ container, memoryMount }) {
  let catalog = null;
  let modelState = null;
  const sourceModelsCache = new Map();
  const cards = new Map();

  async function ensureCatalog() {
    if (catalog) return catalog;
    const raw = await api("/api/control-center/bob/sources");
    catalog = {
      isAdmin: Boolean(raw.isAdmin),
      pools: raw.pools ?? [],
      sources: raw.sources ?? [],
      jevAccounts: raw.jevAccounts ?? [],
      realtimeAccounts: raw.realtimeAccounts ?? [],
      googleRealtimeAccounts: raw.googleRealtimeAccounts ?? [],
      openaiRealtimeModels: raw.openaiRealtimeModels ?? [],
      googleRealtimeModels: raw.googleRealtimeModels ?? [],
    };
    return catalog;
  }

  async function loadModelState() {
    modelState = await api("/api/control-center/bob/model-settings");
    return modelState;
  }

  async function loadSourceModels(type, id) {
    const key = `${type}:${id}`;
    if (sourceModelsCache.has(key)) return sourceModelsCache.get(key);
    const { models } = await api(`/api/control-center/bob/models?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`);
    sourceModelsCache.set(key, models);
    return models;
  }

  function advancedProviders(roleId, isAdmin) {
    const list = [];
    if (roleId === "decision") list.push(["jev", PROVIDER_LABELS.jev]);
    if (roleId !== "decision") list.push(["google-realtime", PROVIDER_LABELS["google-realtime"]], ["openai-realtime", PROVIDER_LABELS["openai-realtime"]]);
    list.push(["joint-bob", PROVIDER_LABELS["joint-bob"]]);
    if (isAdmin) {
      if (roleId === "decision") list.push(["laya", PROVIDER_LABELS.laya], ["openai-decisions", PROVIDER_LABELS["openai-decisions"]]);
      list.push(["ollama", PROVIDER_LABELS.ollama], ["openai-compatible", PROVIDER_LABELS["openai-compatible"]], ["bedrock", PROVIDER_LABELS.bedrock], ["sagemaker", PROVIDER_LABELS.sagemaker]);
    }
    return list;
  }

  function effectiveBadge(roleId, effective) {
    if (!effective) return "";
    if (roleId === "decision") {
      if (effective.decisionSource === "bob-master") return `Bob Master (${effective.decisionModel?.provider ?? ""})`;
      if (effective.decisionSource === "saved") return "Custom";
      return "Default";
    }
    if (roleId === "ui") {
      if (effective.uiSource === "bob-master") return `Bob Master (${effective.uiModel?.model ?? effective.uiModel?.provider ?? ""})`;
      if (effective.uiSource === "assistant") return "Follows Assistant";
      if (effective.uiSource === "saved") return "Custom";
      return "Bob Auto";
    }
    if (roleId === "assistant") return effective.assistantSource === "saved" ? "Custom" : "Bob Auto";
    return effective.memorySource === "saved" ? "Custom" : "Follows Assistant";
  }

  function quickValueFor(roleId, savedCfg, cat) {
    if (!savedCfg) return "";
    if (roleId === "memory") {
      if (savedCfg === "assistant") return "";
      if (savedCfg === "off") return "off";
    }
    if (typeof savedCfg !== "object") return "";
    if (savedCfg.provider === "local" && roleId === "decision") return "local";
    if (savedCfg.provider === "jev" && roleId === "decision" && (!savedCfg.secretAccountId || savedCfg.secretAccountId === cat.jevAccounts[0]?.id)) return "jev";
    if (savedCfg.provider === "bob-auto") {
      if (!savedCfg.poolId) return "";
      if ((cat.pools ?? []).some((p) => p.id === savedCfg.poolId)) return `pool:${savedCfg.poolId}`;
      return "more";
    }
    if (savedCfg.provider === "google-realtime" && roleId !== "decision" && cat.googleRealtimeAccounts.length && savedCfg.secretAccountId === cat.googleRealtimeAccounts[0]?.id && cat.googleRealtimeModels.includes(savedCfg.model)) {
      return `google-realtime:${savedCfg.model}`;
    }
    if (savedCfg.provider === "openai-realtime" && roleId !== "decision" && cat.realtimeAccounts.length && savedCfg.secretAccountId === cat.realtimeAccounts[0]?.id && cat.openaiRealtimeModels.includes(savedCfg.model)) {
      return `openai-realtime:${savedCfg.model}`;
    }
    return "more";
  }

  function renderRoleCard(role, cat) {
    const card = el("div", "bob-model-card");
    card.dataset.role = role.id;
    card.dataset.testid = `bob-model-card-${role.id}`;

    const top = el("div", "bob-model-card-head");
    const titleWrap = el("div");
    titleWrap.append(el("strong", "", role.title), el("span", "bob-model-badge", ""));
    top.append(titleWrap);

    const hint = el("p", "bob-model-hint", role.hint);

    const quickSelect = el("select");
    quickSelect.dataset.testid = `bob-model-provider-${role.id}`;
    quickSelect.add(new Option(role.defaultLabel, ""));
    if (role.id === "memory") quickSelect.add(new Option("Off", "off"));
    if (role.id === "decision") {
      quickSelect.add(new Option("Built-in matching only", "local"));
      if (cat.isAdmin || cat.jevAccounts.length) quickSelect.add(new Option("TypeSafe Jev", "jev"));
    } else {
      for (const pool of cat.pools ?? []) quickSelect.add(new Option(`Bob Auto · ${pool.label}`, `pool:${pool.id}`));
      if (role.id !== "memory") {
        if (cat.googleRealtimeAccounts.length) {
          for (const model of cat.googleRealtimeModels) quickSelect.add(new Option(`Gemini Live · ${model}`, `google-realtime:${model}`));
        }
        if (cat.realtimeAccounts.length) {
          for (const model of cat.openaiRealtimeModels) quickSelect.add(new Option(`OpenAI Realtime · ${model}`, `openai-realtime:${model}`));
        }
      }
    }
    quickSelect.add(new Option("More providers…", "more"));

    const testBtn = el("button", "ghost compact bob-model-test", "Test");
    testBtn.type = "button";
    testBtn.dataset.testid = `bob-model-test-${role.id}`;

    const row = el("div", "bob-model-row");
    row.append(quickSelect, testBtn);

    const extra = el("div", "bob-model-extra");
    const status = el("p", "bob-model-status", "");
    status.hidden = true;

    card.append(top, hint, row, extra, status);

    let draft = null;

    async function persist(nextConfig) {
      status.hidden = true;
      card.classList.remove("bob-model-broken");
      try {
        modelState = await api("/api/control-center/bob/model-settings", { method: "PUT", body: JSON.stringify({ [role.key]: nextConfig }) });
        refreshBadges();
      } catch (error) {
        toast.error(error.message);
      }
    }

    async function drawProviderFields(target, provider, current) {
      target.replaceChildren();
      if (!provider) return;

      if (provider === "joint-bob") {
        const srcSelect = el("select");
        srcSelect.dataset.testid = `bob-model-source-${role.id}`;
        srcSelect.add(new Option("Choose connection or pool", ""));
        for (const src of cat.sources) srcSelect.add(new Option(`${src.label} (${src.type})`, sourceKey(src)));
        const modelSelect = el("select");
        modelSelect.dataset.testid = `bob-model-choice-${role.id}`;
        const effortSelect = el("select");
        effortSelect.dataset.testid = `bob-model-effort-${role.id}`;
        const srcWrap = el("label", "", "Source"); srcWrap.append(srcSelect);
        const modWrap = el("label", "", "Model"); modWrap.append(modelSelect);
        const effWrap = el("label", "", "Effort"); effWrap.append(effortSelect);
        effWrap.hidden = true;
        target.append(srcWrap, modWrap, effWrap);

        let loadedModels = [];
        const populateEfforts = (chosenModel, savedLevel = "") => {
          const levels = chosenModel?.thinkingLevels ?? [];
          effortSelect.replaceChildren(new Option("Default", ""));
          for (const lvl of levels) effortSelect.add(new Option(lvl, lvl));
          effWrap.hidden = !levels.length;
          effortSelect.value = levels.includes(savedLevel) ? savedLevel : "";
        };

        const populateModels = async (type, id, savedCfg) => {
          modelSelect.replaceChildren(new Option("Loading models…", ""));
          try {
            loadedModels = await loadSourceModels(type, id);
            modelSelect.replaceChildren(new Option("Choose a model", ""));
            for (const m of loadedModels) modelSelect.add(new Option(m.label, modelKey(m)));
            const match = savedCfg?.harnessId && savedCfg?.modelProvider && savedCfg?.model
              ? loadedModels.find((m) => m.harnessId === savedCfg.harnessId && m.provider === savedCfg.modelProvider && m.id === savedCfg.model)
              : null;
            if (match) {
              modelSelect.value = modelKey(match);
              populateEfforts(match, savedCfg.thinkingLevel ?? "");
            } else {
              populateEfforts(null);
            }
          } catch (error) {
            modelSelect.replaceChildren(new Option(error.message, ""));
          }
        };

        const emitJointBob = () => {
          const [type, id] = srcSelect.value.split(":");
          if (!type || !id || !modelSelect.value) return;
          const [harnessId, modelProvider, model] = JSON.parse(modelSelect.value);
          void persist({
            provider: "joint-bob",
            source: { type, id },
            harnessId,
            modelProvider,
            model,
            ...(effortSelect.value ? { thinkingLevel: effortSelect.value } : {}),
          });
        };

        srcSelect.addEventListener("change", () => {
          const [type, id] = srcSelect.value.split(":");
          if (type && id) void populateModels(type, id, null);
          else { modelSelect.replaceChildren(); effWrap.hidden = true; }
        });
        modelSelect.addEventListener("change", () => {
          populateEfforts(loadedModels.find((m) => modelKey(m) === modelSelect.value), "");
          emitJointBob();
        });
        effortSelect.addEventListener("change", emitJointBob);

        if (current?.source) {
          srcSelect.value = sourceKey(current.source);
          await populateModels(current.source.type, current.source.id, current);
        }
        return;
      }

      if (provider === "google-realtime" || provider === "openai-realtime") {
        const accounts = provider === "google-realtime" ? cat.googleRealtimeAccounts : cat.realtimeAccounts;
        const models = provider === "google-realtime" ? cat.googleRealtimeModels : cat.openaiRealtimeModels;
        const accSelect = el("select");
        accSelect.dataset.testid = `bob-model-secret-${role.id}`;
        accSelect.add(new Option(accounts.length ? "Choose API secret" : "Add key in Settings → Secrets", ""));
        for (const acc of accounts) accSelect.add(new Option(acc.label, acc.id));
        const modSelect = el("select");
        modSelect.dataset.testid = `bob-model-rt-${role.id}`;
        for (const m of models) modSelect.add(new Option(m, m));
        const accWrap = el("label", "", "API secret"); accWrap.append(accSelect);
        const modWrap = el("label", "", "Realtime model"); modWrap.append(modSelect);
        target.append(accWrap, modWrap);

        accSelect.value = current?.secretAccountId ?? accounts[0]?.id ?? "";
        modSelect.value = current?.model && models.includes(current.model) ? current.model : models[0];
        const emitRt = () => {
          if (!accSelect.value || !modSelect.value) return;
          void persist({ provider, secretAccountId: accSelect.value, model: modSelect.value });
        };
        accSelect.addEventListener("change", emitRt);
        modSelect.addEventListener("change", emitRt);
        if (accSelect.value && (!current || current.provider !== provider)) emitRt();
        return;
      }

      if (provider === "jev") {
        const accSelect = el("select");
        accSelect.dataset.testid = `bob-model-secret-${role.id}`;
        if (cat.isAdmin) accSelect.add(new Option("Node default / System AI key", ""));
        else accSelect.add(new Option("Choose your TypeSafe secret", ""));
        for (const acc of cat.jevAccounts) accSelect.add(new Option(acc.label, acc.id));
        const accWrap = el("label", "", "TypeSafe secret"); accWrap.append(accSelect);
        target.append(accWrap);
        accSelect.value = current?.secretAccountId ?? (cat.isAdmin ? "" : cat.jevAccounts[0]?.id ?? "");
        const emitJev = () => {
          if (!cat.isAdmin && !accSelect.value) return;
          void persist({ provider: "jev", ...(accSelect.value ? { secretAccountId: accSelect.value } : {}) });
        };
        accSelect.addEventListener("change", emitJev);
        if ((cat.isAdmin || accSelect.value) && (!current || current.provider !== "jev")) emitJev();
        return;
      }

      const endpointInput = el("input");
      endpointInput.type = "url";
      endpointInput.placeholder = provider === "ollama" ? "http://127.0.0.1:11434" : "https://…";
      endpointInput.value = current?.endpoint ?? "";
      const modelInput = el("input");
      modelInput.type = "text";
      modelInput.placeholder = provider === "sagemaker" ? "Endpoint name" : "Model ID";
      modelInput.value = current?.model ?? "";
      const regionInput = el("input");
      regionInput.type = "text";
      regionInput.placeholder = "us-east-1";
      regionInput.value = current?.region ?? "";

      const needsEndpoint = ["ollama", "openai-compatible", "laya"].includes(provider);
      const needsModel = ["ollama", "openai-compatible", "bedrock", "sagemaker", "openai-decisions", "laya"].includes(provider);
      const needsRegion = ["bedrock", "sagemaker"].includes(provider);
      if (needsEndpoint) { const w = el("label", "", "Endpoint URL"); w.append(endpointInput); target.append(w); }
      if (needsModel) { const w = el("label", "", "Model"); w.append(modelInput); target.append(w); }
      if (needsRegion) { const w = el("label", "", "AWS Region"); w.append(regionInput); target.append(w); }

      const emitDirect = () => {
        const cfg = {
          provider,
          ...(endpointInput.value.trim() ? { endpoint: endpointInput.value.trim() } : {}),
          ...(modelInput.value.trim() ? { model: modelInput.value.trim() } : {}),
          ...(regionInput.value.trim() ? { region: regionInput.value.trim() } : {}),
        };
        if (["ollama", "openai-compatible", "bedrock", "sagemaker"].includes(provider) && !cfg.model) return;
        if (["bedrock", "sagemaker"].includes(provider) && !cfg.region) return;
        if (provider === "laya" && !cfg.endpoint) return;
        void persist(cfg);
      };
      for (const input of [endpointInput, modelInput, regionInput]) input.addEventListener("change", emitDirect);
    }

    function drawMore(current) {
      extra.replaceChildren();
      const advSelect = el("select");
      advSelect.add(new Option("Choose provider…", ""));
      for (const [id, name] of advancedProviders(role.id, cat.isAdmin)) {
        if (!cat.isAdmin && ADMIN_PROVIDERS.has(id)) continue;
        if (role.id === "decision" && REALTIME_PROVIDERS.has(id)) continue;
        if (role.id !== "decision" && DECISION_PROVIDERS.has(id)) continue;
        advSelect.add(new Option(name, id));
      }
      const advWrap = el("label", "", "Provider");
      advWrap.append(advSelect);
      const fields = el("div", "bob-model-extra");
      extra.append(advWrap, fields);
      advSelect.addEventListener("change", () => {
        void drawProviderFields(fields, advSelect.value, current?.provider === advSelect.value ? current : null);
      });
      if (current?.provider && [...advSelect.options].some((o) => o.value === current.provider)) {
        advSelect.value = current.provider;
        void drawProviderFields(fields, current.provider, current);
      }
    }

    quickSelect.addEventListener("change", () => {
      const val = quickSelect.value;
      if (!val) { extra.replaceChildren(); void persist(role.id === "memory" ? "assistant" : null); return; }
      if (val === "off") { extra.replaceChildren(); void persist("off"); return; }
      if (val === "local") { extra.replaceChildren(); void persist({ provider: "local" }); return; }
      if (val === "jev") {
        extra.replaceChildren();
        const secretAccountId = cat.isAdmin ? undefined : cat.jevAccounts[0]?.id;
        void persist({ provider: "jev", ...(secretAccountId ? { secretAccountId } : {}) });
        return;
      }
      if (val.startsWith("pool:")) {
        extra.replaceChildren();
        void persist({ provider: "bob-auto", poolId: val.slice(5) });
        return;
      }
      if (val.startsWith("google-realtime:")) {
        extra.replaceChildren();
        const secretAccountId = cat.googleRealtimeAccounts[0]?.id;
        if (secretAccountId) void persist({ provider: "google-realtime", secretAccountId, model: val.slice("google-realtime:".length) });
        return;
      }
      if (val.startsWith("openai-realtime:")) {
        extra.replaceChildren();
        const secretAccountId = cat.realtimeAccounts[0]?.id;
        if (secretAccountId) void persist({ provider: "openai-realtime", secretAccountId, model: val.slice("openai-realtime:".length) });
        return;
      }
      if (val === "more") drawMore(draft);
    });

    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true;
      status.hidden = false;
      status.className = "bob-model-status";
      status.textContent = "Testing…";
      try {
        // A model that does not answer is what the test finds out: the card says so, and it is no fault of the app.
        const res = await api("/api/control-center/bob/test-model", { method: "POST", body: JSON.stringify({ role: role.id }), quietStatuses: [400, 403, 422, 502] });
        status.textContent = res.message;
        status.classList.add("ok");
      } catch (error) {
        status.textContent = error.message;
        status.classList.add("err");
      } finally {
        testBtn.disabled = false;
      }
    });

    const sync = (savedCfg, effective) => {
      draft = savedCfg && typeof savedCfg === "object" ? savedCfg : null;
      card.querySelector(".bob-model-badge").textContent = effectiveBadge(role.id, effective);
      const qv = quickValueFor(role.id, savedCfg, cat);
      quickSelect.value = qv;
      if (qv === "more") drawMore(draft);
      else extra.replaceChildren();
    };

    cards.set(role.id, { card, sync, status });
    return card;
  }

  function refreshBadges() {
    if (!modelState) return;
    for (const role of ROLES) {
      const entry = cards.get(role.id);
      if (!entry) continue;
      entry.card.querySelector(".bob-model-badge").textContent = effectiveBadge(role.id, modelState.effectiveModels);
    }
  }

  async function renderModels() {
    const [cat, current] = await Promise.all([ensureCatalog(), loadModelState()]);
    if (!cards.size) {
      container.replaceChildren(...ROLES.map((role) => renderRoleCard(role, cat)));
    }
    for (const role of ROLES) {
      cards.get(role.id)?.sync(current?.models?.[role.key], current?.effectiveModels);
    }
  }

  async function renderMemoryAndFlows() {
    if (!memoryMount) return;
    memoryMount.replaceChildren(el("p", "bob-model-hint", "Loading memory and learned UI flows…"));
    try {
      const [memRes, flowRes] = await Promise.all([
        api("/api/control-center/memory/topics"),
        api("/api/control-center/bob/flows"),
      ]);
      const wrap = el("div", "bob-mem-flows");

      const memHead = el("div", "bob-subhead");
      memHead.append(el("strong", "", `Memory (${memRes.topics.length})`));
      const addMemBtn = el("button", "ghost compact", "+ Remember");
      addMemBtn.type = "button";
      addMemBtn.dataset.testid = "bob-inline-memory-add";
      memHead.append(addMemBtn);
      wrap.append(memHead);

      const addForm = el("form", "bob-inline-mem-form");
      addForm.hidden = true;
      const nameIn = el("input"); nameIn.placeholder = "Topic slug (e.g. preferences)"; nameIn.required = true;
      const descIn = el("input"); descIn.placeholder = "Short summary"; descIn.required = true;
      const bodyIn = el("textarea"); bodyIn.rows = 3; bodyIn.placeholder = "What Bob should remember…"; bodyIn.required = true;
      const saveBtn = el("button", "primary compact", "Save memory"); saveBtn.type = "submit";
      addForm.append(nameIn, descIn, bodyIn, saveBtn);
      addMemBtn.addEventListener("click", () => { addForm.hidden = !addForm.hidden; if (!addForm.hidden) nameIn.focus(); });
      addForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const slug = nameIn.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "note";
        try {
          await api(`/api/control-center/memory/topics/${encodeURIComponent(slug)}`, {
            method: "PUT",
            body: JSON.stringify({ description: descIn.value.trim(), body: bodyIn.value.trim() }),
          });
          toast(`Saved memory "${slug}"`);
          await renderMemoryAndFlows();
        } catch (error) { toast.error(error.message); }
      });
      wrap.append(addForm);

      if (!memRes.topics.length) {
        wrap.append(el("p", "bob-model-hint", "No memory topics yet. Tell Bob to remember something or add one above."));
      } else {
        const list = el("div", "bob-inline-list");
        for (const topic of memRes.topics.slice(0, 20)) {
          const row = el("div", "bob-inline-row");
          const info = el("div");
          info.append(el("b", "", topic.name), el("small", "", topic.description));
          const del = el("button", "ghost compact", "×");
          del.type = "button";
          del.title = `Delete ${topic.name}`;
          del.addEventListener("click", async () => {
            try {
              await api(`/api/control-center/memory/topics/${encodeURIComponent(topic.name)}`, { method: "DELETE" });
              await renderMemoryAndFlows();
            } catch (error) { toast.error(error.message); }
          });
          row.append(info, del);
          list.append(row);
        }
        wrap.append(list);
      }

      const learned = (flowRes.flows ?? []).filter((f) => f.source === "learned");
      const builtInCount = (flowRes.flows ?? []).filter((f) => f.source === "built-in").length;
      const flowHead = el("div", "bob-subhead");
      flowHead.append(el("strong", "", `UI Flows (${learned.length} learned · ${builtInCount} built-in)`));
      wrap.append(flowHead);

      if (!learned.length) {
        wrap.append(el("p", "bob-model-hint", "Bob learns new Joint Bob UI flows automatically after completing multi-step UI tasks."));
      } else {
        const list = el("div", "bob-inline-list");
        for (const flow of learned) {
          const row = el("div", "bob-inline-row");
          const info = el("div");
          info.append(el("b", "", flow.name), el("small", "", `${flow.steps.length} step${flow.steps.length === 1 ? "" : "s"}`));
          const del = el("button", "ghost compact", "×");
          del.type = "button";
          del.title = `Forget flow ${flow.name}`;
          del.addEventListener("click", async () => {
            try {
              await api(`/api/control-center/bob/flows/${encodeURIComponent(flow.id)}`, { method: "DELETE" });
              await renderMemoryAndFlows();
            } catch (error) { toast.error(error.message); }
          });
          row.append(info, del);
          list.append(row);
        }
        wrap.append(list);
      }

      memoryMount.replaceChildren(wrap);
    } catch (error) {
      memoryMount.replaceChildren(el("p", "bob-model-status err", error.message));
    }
  }

  function highlightRole(roleId) {
    for (const [id, entry] of cards) {
      entry.card.classList.toggle("bob-model-broken", id === roleId);
      if (id === roleId) entry.card.scrollIntoView({ block: "nearest" });
    }
  }

  return { renderModels, renderMemoryAndFlows, highlightRole };
}
