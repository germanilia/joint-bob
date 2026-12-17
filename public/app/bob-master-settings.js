import { api } from "./api.js";

const panel = document.querySelector("#settingsPanel-bob-master");
const field = id => panel.querySelector(`#master-${id}`);
const providers = {
  local: "Local rules",
  ollama: "Ollama",
  "openai-compatible": "OpenAI or compatible API",
  bedrock: "Amazon Bedrock",
  sagemaker: "Amazon SageMaker",
  jev: "TypeSafe Jev",
  laya: "Laya",
  "openai-decisions": "OpenAI Decisions",
};
const keys = ["provider", "model", "endpoint", "region", "awsProfile", "keyEnv"];

function providerFields(kind) {
  const select = field(`${kind}-provider`);
  for (const [id, name] of Object.entries(providers)) {
    if (kind === "planner" && ["jev", "laya", "openai-decisions"].includes(id)) continue;
    select.add(new Option(name, id));
  }
  function visibility() {
    const provider = select.value;
    const aws = ["bedrock", "sagemaker"].includes(provider);
    for (const key of keys.slice(1)) {
      const show = key === "model" ? provider !== "local" :
        key === "endpoint" ? ["laya", "ollama", "openai-compatible"].includes(provider) :
        key === "keyEnv" ? provider !== "local" && !aws : aws;
      field(`${kind}-${key}`).closest("label").hidden = !show;
    }
  }
  select.addEventListener("change", () => {
    for (const key of keys.slice(1)) field(`${kind}-${key}`).value = "";
    visibility();
  });
  return {
    load(config) {
      for (const key of keys) field(`${kind}-${key}`).value = config[key] ?? "";
      visibility();
    },
    get() {
      return Object.fromEntries(keys.flatMap(key => {
        const input = field(`${kind}-${key}`);
        return !input.closest("label").hidden && input.value.trim() ? [[key, input.value.trim()]] : [];
      }));
    },
  };
}

const planner = providerFields("planner");
const decision = providerFields("decision");
const status = field("status");
const save = field("save");

export async function loadBobMasterSettings() {
  save.disabled = true;
  const { available, bundled, settings } = await api("/api/bob-master/settings");
  field("open").hidden = !bundled;
  field("setup").textContent = bundled
    ? "Open the companion on this Mac. Use the Bob menu to check permissions."
    : available
      ? "Install the latest Joint Bob release from Settings → Updates to get the Mac companion."
      : "Open these settings on the Mac where you want to use Bob Master.";
  planner.load(settings.planner);
  decision.load(settings.decision);
  for (const id of ["voice", "language"]) field(id).value = settings[id];
  field("speak").checked = settings.speak;
  for (const id of ["show", "mute", "kill"]) field(id).value = settings.shortcuts[id];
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
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});

function requestBody() {
  return {
    planner: planner.get(), decision: decision.get(),
    voice: field("voice").value, language: field("language").value.trim(), speak: field("speak").checked,
    shortcuts: Object.fromEntries(["show", "mute", "kill"].map(id => [id, field(id).value.trim().toLowerCase()])),
    allowedApps: field("allowed-apps").value.split(/[\n,]/).map(id => id.trim()).filter(Boolean),
    workflows: JSON.parse(field("workflows").value || "[]"),
  };
}

save.addEventListener("click", async () => {
  save.disabled = true;
  try {
    await api("/api/bob-master/settings", { method: "PUT", body: JSON.stringify(requestBody()) });
    status.textContent = "Saved. Reopen the Bob Master panel to refresh its voice and shortcut settings.";
  } catch (error) { status.textContent = error.message; }
  finally { save.disabled = false; }
});

for (const kind of ["planner", "decision"]) {
  const button = field(`test-${kind}`);
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "Checking the saved model…";
    try {
      const result = await api("/api/bob-master/test-model", { method: "POST", body: JSON.stringify({ kind }) });
      status.textContent = result.message;
    } catch (error) { status.textContent = error.message; }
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
