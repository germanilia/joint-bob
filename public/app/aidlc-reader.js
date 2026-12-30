// Which model reads what a person writes on AI-DLC's first step. The default is the one from Settings → AI-DLC, else
// Full Auto; when it is not available on this machine, a model that is gets selected instead and the page says so.
import { api } from "./api.js";
import { tagged } from "./aidlc-import.js";
import { makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";

const keyOf = ({ harnessId, provider, modelId }) => JSON.stringify([harnessId, provider, modelId]);

async function loadReader(projectId) {
  const [{ harnesses }, { models }, { automatic, fullAuto }] = await Promise.all([
    api("/api/harnesses"), api("/api/models"), api(`/api/projects/${encodeURIComponent(projectId)}/aidlc/reader`),
  ]);
  const labels = new Map(harnesses.filter((harness) => harness.runtimeConfigured && harness.ready).map((harness) => [harness.id, harness.label]));
  const nameOf = (harnessId, provider, modelId) => {
    const harness = labels.get(harnessId) ?? harnesses.find((item) => item.id === harnessId)?.label ?? harnessId;
    if (!modelId) return `${harness}'s default model`;
    return `${harness} · ${provider && provider !== harnessId ? `${provider}/` : ""}${modelId}`;
  };
  const options = models.filter((model) => labels.has(model.harnessId))
    .map(({ harnessId, provider, id }) => ({ harnessId, provider, modelId: id, name: nameOf(harnessId, provider, id) }));
  // No model named means the agent's own default, which only the agent can judge.
  const available = Boolean(automatic) && (!automatic.modelId || options.some((option) => option.harnessId === automatic.harnessId
    && option.modelId === automatic.modelId && (!automatic.provider || option.provider === automatic.provider)));
  const fallback = available ? null : options.find((option) => option.harnessId === automatic?.harnessId) ?? options[0] ?? null;
  return {
    options, missing: !available, kind: fullAuto ? "Full Auto" : "Default",
    automaticName: automatic ? nameOf(automatic.harnessId, automatic.provider, automatic.modelId) : "",
    chosen: fallback ? keyOf(fallback) : "",
  };
}

/** The model to send with the text, or nothing for the automatic choice. */
export function chosenReader(reader) {
  const option = reader.options?.find((item) => keyOf(item) === reader.chosen);
  return option && { harnessId: option.harnessId, provider: option.provider, modelId: option.modelId };
}

function fill(box, reader, disabled, onChange) {
  const select = tagged(document.createElement("select"), "aidlc-reader-model");
  select.disabled = disabled;
  const name = reader.automaticName ? `: ${reader.automaticName}` : "";
  const automatic = new Option(`${reader.kind}${name}${reader.missing ? " (not available here)" : ""}`, "");
  automatic.disabled = reader.missing;
  select.append(automatic, ...reader.options.map((option) => new Option(option.name, keyOf(option))));
  select.value = reader.chosen;
  select.addEventListener("change", () => { reader.chosen = select.value; onChange(); });
  const label = makeNode("label", "aidlc-control", "Model that reads it");
  label.append(select);
  box.replaceChildren(label);
  const picked = reader.options.find((option) => keyOf(option) === reader.chosen);
  if (!reader.missing) return;
  const instead = picked ? `${picked.name} is selected instead.` : "No other model is available on this machine.";
  box.append(tagged(makeNode("p", "compact-copy", `The default choice${name ? `, ${reader.automaticName},` : ""} is not available on this machine. ${instead}`), "aidlc-reader-missing"));
}

/** The picker on a first step. `reader` is an empty object the dialog keeps, so the choice survives a redraw. */
export function readerPicker(reader, projectId, { disabled, onChange }) {
  const box = tagged(makeNode("div", "aidlc-flow"), "aidlc-reader");
  reader.loading ??= loadReader(projectId).then((found) => { Object.assign(reader, found); }).catch((error) => toast.error(error.message));
  void reader.loading.then(() => {
    if (!reader.options) return;
    fill(box, reader, disabled, onChange);
    onChange();
  });
  return box;
}
