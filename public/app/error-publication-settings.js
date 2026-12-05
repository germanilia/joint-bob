import { errorCauseLabels, errorDeliveryStatus, errorDestinationLabels, errorDestinationOption, errorPublicationRequest as request, openSystemErrorPublication, selectCreatedErrorDestination } from "./error-publication.js";
import { isNodeAdmin } from "./node-admin.js";

const root = "/api/error-publication";
const field = id => document.getElementById(id);
const status = field("errorSettingsStatus");
const list = field("errorDestinationList");
const editor = field("errorDestinationEditor");
const editorStatus = field("errorDestinationStatus");
const cancel = field("errorDestinationCancel");
const type = field("errorDestinationType");
const service = field("errorDestinationService");
const conversation = field("errorDefaultConversation");
const system = field("errorDefaultSystem");
const recent = field("recentSystemErrors");
const cause = field("systemErrorCause");
const save = field("errorDestinationSave");
const remove = field("errorDestinationRemove");
let settings;
let editing;
let systemErrors = [];

function button(label, clicked) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "ghost compact";
  control.textContent = label;
  control.addEventListener("click", clicked);
  return control;
}

function row(title, detail, actions) {
  const item = document.createElement("li");
  const text = document.createElement("div");
  const name = document.createElement("strong");
  const note = document.createElement("div");
  name.textContent = title;
  note.className = "settings-hint";
  note.textContent = detail;
  text.append(name, note);
  const controls = document.createElement("div");
  controls.className = "error-settings-actions";
  controls.append(...actions);
  item.append(text, controls);
  return item;
}

export async function loadErrorPublicationSettings() {
  if (!isNodeAdmin()) return;
  const add = field("errorDestinationAdd");
  add.disabled = conversation.disabled = system.disabled = true;
  status.textContent = "Loading destinations…";
  try {
    settings = await request(`${root}/destinations`, "GET");
    list.replaceChildren(...settings.destinations.map(entry => row(entry.name,
      [errorDestinationLabels[entry.type], entry.label, entry.topic || entry.origin].filter(Boolean).join(" · "), [
        button("Edit", () => void edit(entry)),
        button("Send test", event => void testDestination(entry, event.currentTarget)),
      ])));
    if (!settings.destinations.length) list.append(row("No destinations yet", "Add a Teams channel, Slack channel, ntfy topic or HTTPS endpoint.", []));
    for (const [scope, select] of Object.entries({ conversation, system })) {
      select.replaceChildren(new Option("No suggestion", ""), ...settings.destinations.map(errorDestinationOption));
      select.value = settings.defaults[scope] || "";
    }
    add.disabled = conversation.disabled = system.disabled = false;
    status.textContent = "";
  } catch (error) { status.textContent = error.message; }
  if (recent.open) void loadSystemErrors();
}

function syncType() {
  field("errorDestinationNtfy").hidden = type.value !== "ntfy";
  field("errorDestinationWebhook").hidden = type.value === "ntfy";
  const instructions = {
    teams: ["Teams Workflow URL", "In Teams Workflows, create a flow using ‘When a Teams webhook request is received’ and add a step that posts the card to the channel you chose. The URL must accept requests without a Microsoft sign-in."],
    slack: ["Slack incoming webhook URL", "Create an incoming webhook for the Slack channel you want to use."],
    custom: ["HTTPS URL", "Joint Bob sends the error as JSON to this address."],
  };
  if (type.value === "ntfy") return;
  const [label, help] = instructions[type.value];
  field("errorDestinationUrlLabel").textContent = label;
  field("errorDestinationHelp").textContent = `${help} ${editing ? "Leave the URL blank to keep the saved one." : "Keep the URL private."}`;
}

async function edit(entry) {
  editing = entry;
  editor.showModal();
  field("errorDestinationHeading").textContent = entry ? "Edit destination" : "Add destination";
  type.value = entry?.type || "teams";
  type.disabled = Boolean(entry);
  remove.hidden = !entry;
  remove.textContent = "Remove";
  field("errorDestinationName").value = entry?.name || "";
  field("errorDestinationLabel").value = entry?.label || "";
  field("errorDestinationUrl").value = "";
  field("errorDestinationTopic").value = entry?.topic || "";
  editorStatus.textContent = "";
  syncType();
  field("errorDestinationName").focus({ preventScroll: true });
  if (type.value === "ntfy") await loadServices(entry.serviceId);
}

async function loadServices(selected) {
  service.replaceChildren(new Option("Loading services…", ""));
  try {
    const { services } = await request("/api/ntfy/services", "GET");
    service.replaceChildren(new Option("Choose a saved service", ""), ...services.map(item => new Option(item.name, item.id)));
    if (selected) service.value = selected;
    if (!services.length) editorStatus.textContent = "Add an ntfy service in Settings → Notifications first.";
  } catch (error) { editorStatus.textContent = error.message; }
}

async function testDestination(entry, control) {
  control.disabled = true;
  status.textContent = `Sending a test to ${entry.name}…`;
  try { status.textContent = errorDeliveryStatus(await request(`${root}/destinations/${entry.id}/test`, "POST", {})); }
  catch (error) { status.textContent = error.message; }
  finally { control.disabled = false; }
}

async function saveDefaults() {
  const input = { conversation: conversation.value || null, system: system.value || null };
  conversation.disabled = system.disabled = true;
  status.textContent = "Saving suggestions…";
  try {
    const { defaults } = await request(`${root}/defaults`, "PUT", input);
    settings.defaults = defaults;
    status.textContent = "Suggestions saved.";
  } catch (error) {
    conversation.value = settings.defaults.conversation || "";
    system.value = settings.defaults.system || "";
    status.textContent = error.message;
  } finally { conversation.disabled = system.disabled = false; }
}

async function loadSystemErrors() {
  const output = field("systemErrorStatus");
  output.textContent = "Loading system errors…";
  try {
    ({ errors: systemErrors } = await request(`${root}/system-errors`, "GET"));
    renderSystemErrors();
  } catch (error) { output.textContent = error.message; }
}

function renderSystemErrors() {
  const filtered = systemErrors.filter(error => cause.value === "all" || error.cause === cause.value);
  const container = field("systemErrorList");
  container.replaceChildren(...filtered.map(error => row(error.summary,
    `${errorCauseLabels[error.cause]} · ${error.node} · ${new Date(error.at).toLocaleString()}`,
    [button("Publish…", () => void openSystemErrorPublication(error))])));
  field("systemErrorStatus").textContent = filtered.length ? `${filtered.length} recent ${filtered.length === 1 ? "error" : "errors"}` : "No matching system errors recorded on this node.";
}

field("errorDestinationAdd").addEventListener("click", () => void edit());
field("publishErrorCreate").addEventListener("click", () => void edit());
cancel.addEventListener("click", () => editor.close());
editor.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
editor.addEventListener("close", () => { field("errorDestinationUrl").value = ""; });
type.addEventListener("change", () => { syncType(); if (type.value === "ntfy") void loadServices(); });
for (const select of [conversation, system]) select.addEventListener("change", () => void saveDefaults());
recent.addEventListener("toggle", () => { if (recent.open) void loadSystemErrors(); });
cause.addEventListener("change", renderSystemErrors);
remove.addEventListener("click", async () => {
  if (remove.textContent === "Remove") { remove.textContent = "Confirm removal"; return; }
  cancel.disabled = save.disabled = remove.disabled = true;
  try {
    await request(`${root}/destinations/${editing.id}`, "DELETE");
    editor.close();
    await loadErrorPublicationSettings();
    field("errorDestinationAdd").focus({ preventScroll: true });
  } catch (error) { editorStatus.textContent = error.message; }
  finally { cancel.disabled = save.disabled = remove.disabled = false; }
});
save.addEventListener("click", async () => {
  const input = { ...(editing ? { id: editing.id } : {}), type: type.value, name: field("errorDestinationName").value.trim(), label: field("errorDestinationLabel").value.trim() };
  if (!input.name) { editorStatus.textContent = "Give this destination a name."; return; }
  if (input.type === "ntfy") Object.assign(input, { serviceId: service.value, topic: field("errorDestinationTopic").value.trim() });
  else input.url = field("errorDestinationUrl").value.trim();
  if (input.type === "ntfy" && (!input.serviceId || !/^[A-Za-z0-9_-]{1,64}$/.test(input.topic))) { editorStatus.textContent = "Choose a saved ntfy service and a topic of 1–64 letters, digits, - or _."; return; }
  cancel.disabled = remove.disabled = save.disabled = true;
  editorStatus.textContent = "Saving destination…";
  try {
    const { id } = await request(`${root}/destinations`, "PUT", input);
    editor.close();
    if (field("publishErrorDialog").open) selectCreatedErrorDestination({ id, type: input.type, name: input.name, label: input.label });
    if (field("settingsDialog").open) await loadErrorPublicationSettings();
  } catch (error) { editorStatus.textContent = error.message; }
  finally { cancel.disabled = remove.disabled = save.disabled = false; }
});