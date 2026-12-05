import { api } from "./api.js";
import { isNodeAdmin } from "./node-admin.js";
import { state } from "./state.js";

const root = "/api/error-publication";
const field = (id) => document.getElementById(id);
const dialog = field("publishErrorDialog");
const select = field("publishErrorDestination");
const create = field("publishErrorCreate");
const send = field("publishErrorSend");
const close = field("publishErrorClose");
const status = field("publishErrorStatus");
const linkCheck = field("publishErrorLink");
const linkPreview = field("publishErrorLinkPreview");
let current;
let sending = false;

export const errorDestinationLabels = { teams: "Microsoft Teams", slack: "Slack", ntfy: "ntfy", custom: "Custom URL" };
export const errorCauseLabels = { provider: "LLM / provider", infrastructure: "Infrastructure", application: "Application", unknown: "Unknown cause" };
export function errorDestinationOption(entry) { return new Option(`${entry.name} · ${errorDestinationLabels[entry.type]}${entry.label ? ` · ${entry.label}` : ""}`, entry.id); }

export function errorPublicationRequest(path, method, body) {
  return api(path, { method, body: body === undefined ? undefined : JSON.stringify(body), quietStatuses: [0, 400, 403, 404, 409, 500, 502, 503, 504] });
}

export function errorDeliveryStatus({ state, type, name }) {
  if (state === "sending") return "A send for this destination is already in progress.";
  if (state === "uncertain") return `Could not confirm delivery to ${name}. Check the destination before trying again.`;
  return type === "teams" ? `Accepted by Teams Workflow for ${name}. Check the channel for the post.` : `Accepted by ${name}.`;
}

export function addConversationErrorPublishAction(bubble, failure) {
  const project = state.activeConversationProjectId || state.activeProjectId;
  if (!project) return;
  const path = `/api/projects/${encodeURIComponent(project)}/sessions/error-publication`;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "ghost compact";
  action.textContent = "Publish error…";
  action.addEventListener("click", () => void openPublication("conversation", path, failure));
  const actions = document.createElement("div");
  actions.className = "turn-error-actions";
  actions.append(action);
  bubble.append(actions);
}

export function openSystemErrorPublication(error) {
  return openPublication("system", `${root}/system-errors/${encodeURIComponent(error.id)}/publish`, undefined, error);
}

export function selectCreatedErrorDestination(entry) {
  select.add(errorDestinationOption(entry));
  select.value = entry.id;
  send.disabled = select.disabled = false;
  status.textContent = "Destination saved. Review the preview before publishing.";
  select.focus();
}

function renderPreview(report) {
  field("publishErrorCategory").textContent = `${report.scope === "system" ? "System error" : "Conversation error"} · ${errorCauseLabels[report.cause]}`;
  field("publishErrorSummary").textContent = report.summary;
  field("publishErrorMetadata").textContent = `${report.node} · ${new Date(report.at).toLocaleString()} · v${report.version}${report.source ? ` · ${report.source}` : ""}`;
  field("publishErrorLinkRow").hidden = !report.link;
  linkPreview.hidden = !report.link;
  if (report.link) linkPreview.href = report.link;
  else linkPreview.removeAttribute("href");
  field("publishErrorPreview").hidden = false;
}

async function openPublication(scope, path, failure, systemError) {
  if (dialog.open) return;
  const attempt = {};
  current = attempt;
  create.hidden = true;
  select.replaceChildren(new Option("Loading destinations…", ""));
  select.disabled = true;
  send.disabled = true;
  close.textContent = "Cancel";
  linkCheck.checked = true;
  field("publishErrorPreview").hidden = true;
  status.textContent = "Loading preview…";
  dialog.showModal();
  try {
    const [settings, report] = await Promise.all([
      errorPublicationRequest(`${root}/destinations`, "GET"),
      systemError || errorPublicationRequest(path, "POST", failure),
    ]);
    if (current !== attempt || !dialog.open) return;
    Object.assign(attempt, { path, failure, report, submitted: new Set() });
    renderPreview(report);
    select.replaceChildren(new Option("Choose a destination", ""), ...settings.destinations.map(errorDestinationOption));
    select.value = settings.defaults[scope] || "";
    select.disabled = !settings.destinations.length;
    send.disabled = !select.value;
    create.hidden = !isNodeAdmin();
    status.textContent = settings.destinations.length ? "" : isNodeAdmin() ? "Create a destination to publish this error." : "Ask a node admin to create a destination before publishing.";
    if (!select.disabled) select.focus();
  } catch (error) { if (current === attempt && dialog.open) status.textContent = error.message; }
}

select.addEventListener("change", () => {
  send.disabled = !select.value || current.submitted.has(select.value);
  status.textContent = current.submitted.has(select.value) ? "This destination was already tried. Check it before sending again." : "";
});
linkCheck.addEventListener("change", () => { linkPreview.hidden = !linkCheck.checked; });
dialog.addEventListener("cancel", (event) => { if (sending) event.preventDefault(); });

send.addEventListener("click", async () => {
  const destinationId = select.value;
  current.submitted.add(destinationId);
  sending = true;
  create.disabled = send.disabled = close.disabled = select.disabled = linkCheck.disabled = true;
  status.textContent = "Publishing…";
  const input = current.failure ? { ...current.failure, destinationId, includeLink: linkCheck.checked } : { destinationId };
  try { status.textContent = errorDeliveryStatus(await errorPublicationRequest(current.path, "POST", input)); }
  catch (error) { status.textContent = error.message; }
  finally {
    sending = false;
    create.disabled = close.disabled = select.disabled = linkCheck.disabled = false;
    close.textContent = "Done";
  }
});
