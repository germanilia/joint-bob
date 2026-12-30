// Settings → AI-DLC: what every AI-DLC setup on the person's machines starts from. A project already set up keeps its own.
import { api } from "./api.js";
import { tagged } from "./aidlc-import.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";

const CATEGORIES = [["hotfix", "Hotfixes"], ["small_fix", "Small fixes"], ["non_user_facing", "Non-user-facing changes"], ["non_security", "Non-security changes"]];
const SIGNOFFS = [["requireHumanSignoffForUserFacing", "User-facing changes"], ["requireHumanSignoffForSecurity", "Security changes"], ["requireHumanSignoffOnAmbiguous", "Ambiguous or large changes"]];
const DEPTHS = ["minimal", "standard", "comprehensive"];

const keyOf = ({ harnessId, provider, modelId }) => JSON.stringify([harnessId, provider, modelId]);
let view = null;

async function save(changes) {
  view.settings = { ...view.settings, ...changes };
  try {
    await api("/api/aidlc/settings", { method: "PUT", body: JSON.stringify(view.settings) });
    toast("AI-DLC settings saved");
  } catch (error) {
    toast.error(error.message);
    await loadAidlcSettings();
  }
}

const defaults = () => view.settings.defaults ?? view.recommended;
const saveDefaults = (changes) => save({ defaults: { ...defaults(), ...changes } });
const savePolicy = (changes) => saveDefaults({ mergePolicy: { ...defaults().mergePolicy, ...changes } });

function group(title, testid) {
  const box = tagged(makeNode("fieldset", "phase-settings"), testid);
  box.append(makeNode("legend", "", title));
  return box;
}

function labelled(text, control) {
  const label = makeNode("label", "aidlc-control", text);
  label.append(control);
  return label;
}

function check(text, testid, checked, onChange) {
  const input = tagged(makeNode("input"), testid);
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const label = makeNode("label", "checkbox-row");
  label.append(input, text);
  return label;
}

/** One checkbox per item; at least `min` stay ticked. Saved ids the list does not show are kept. */
function choices(box, items, selected, testid, min, onChange) {
  const chosen = new Set(selected);
  for (const [id, text] of items) {
    box.append(check(text, `${testid}-${id}`, chosen.has(id), (on) => {
      chosen[on ? "add" : "delete"](id);
      if (chosen.size < min) { toast.error("Keep at least one ticked"); render(); return; }
      onChange([...chosen]);
    }));
  }
}

function modelGroup() {
  const box = group("Model", "aidlc-settings-model-group");
  const select = tagged(makeNode("select"), "aidlc-settings-model");
  const { harnessId, modelId } = view.fullAuto;
  const nameOf = (item) => `${view.harnesses.get(item.harnessId) ?? item.harnessId} · ${item.modelId}`;
  select.append(new Option(`Full Auto${modelId ? `: ${nameOf({ harnessId, modelId })}` : ""}`, ""), ...view.models.map((item) => new Option(nameOf(item), keyOf(item))));
  const saved = view.settings.model;
  if (saved && !view.models.some((item) => keyOf(item) === keyOf(saved))) select.append(new Option(`${nameOf(saved)} (not available here, Full Auto reads instead)`, keyOf(saved)));
  select.value = saved ? keyOf(saved) : "";
  select.addEventListener("change", () => {
    const [chosenHarness, provider, chosenModel] = select.value ? JSON.parse(select.value) : [];
    void save({ model: select.value ? { harnessId: chosenHarness, provider, modelId: chosenModel } : null });
  });
  box.append(labelled("Model that reads what you write", select));
  return box;
}

function setupGroup() {
  const box = group("New setups start with", "aidlc-settings-setup-group");
  const current = defaults();
  box.append(makeNode("strong", "", "Roles"));
  choices(box, view.catalog.roles.map((role) => [role.id, role.label]), current.rolesPool, "aidlc-settings-role", 1, (rolesPool) => void saveDefaults({ rolesPool }));
  box.append(makeNode("strong", "", "Types of work"));
  choices(box, view.catalog.workTypes.filter((type) => type.id !== "auto").map((type) => [type.id, type.label]), current.enabledScopes, "aidlc-settings-scope", 1, (enabledScopes) => void saveDefaults({ enabledScopes }));
  const depth = tagged(makeNode("select"), "aidlc-settings-depth");
  depth.append(...DEPTHS.map((id) => new Option(id[0].toUpperCase() + id.slice(1), id)));
  depth.value = current.defaultDepth;
  depth.addEventListener("change", () => void saveDefaults({ defaultDepth: depth.value }));
  box.append(labelled("Depth", depth));
  box.append(check("A conversation may skip AI-DLC", "aidlc-settings-skip", current.allowSkipPerConversation, (on) => void saveDefaults({ allowSkipPerConversation: on })));
  box.append(check("Install new AI-DLC releases from AWS without asking", "aidlc-settings-auto-update", current.autoUpdate, (on) => void saveDefaults({ autoUpdate: on })));
  return box;
}

function mergeGroup() {
  const box = group("Merging in new setups", "aidlc-settings-merge-group");
  const policy = defaults().mergePolicy;
  box.append(makeNode("strong", "", "May merge by itself"));
  choices(box, CATEGORIES, policy.autoMergeCategories, "aidlc-settings-merge", 0, (autoMergeCategories) => void savePolicy({ autoMergeCategories }));
  box.append(makeNode("strong", "", "Needs your signoff"));
  for (const [key, text] of SIGNOFFS) box.append(check(text, `aidlc-settings-${key}`, policy[key], (on) => void savePolicy({ [key]: on })));
  const paths = tagged(makeNode("textarea"), "aidlc-settings-paths");
  paths.rows = 4;
  paths.value = policy.protectedPaths.join("\n");
  paths.addEventListener("change", () => void savePolicy({ protectedPaths: paths.value.split("\n").map((line) => line.trim()).filter(Boolean) }));
  box.append(labelled("Protected paths, one per line", paths));
  for (const [key, text] of [["maxAutoMergeChangedFiles", "Most files merged by itself"], ["maxAutoMergeDiffLines", "Most changed lines merged by itself"]]) {
    const input = tagged(makeNode("input"), `aidlc-settings-${key}`);
    input.type = "number";
    input.value = policy[key];
    input.addEventListener("change", () => void savePolicy({ [key]: Number(input.value) }));
    box.append(labelled(text, input));
  }
  return box;
}

function render() {
  const host = document.querySelector("#aidlcSettings");
  const reset = makeButton("Use the recommended setup", "aidlc-settings-reset", () => void save({ defaults: null }).then(render));
  host.replaceChildren(
    makeNode("p", "settings-hint", "Shared with your own machines. A project already set up keeps its settings; change those from the project's AI-DLC."),
    modelGroup(), setupGroup(), mergeGroup(), reset,
  );
}

export async function loadAidlcSettings() {
  const [aidlc, catalog, { harnesses }, { models }] = await Promise.all([
    api("/api/aidlc/settings"), api("/api/aidlc/catalog"), api("/api/harnesses"), api("/api/models"),
  ]);
  const ready = new Map(harnesses.filter((harness) => harness.runtimeConfigured && harness.ready).map((harness) => [harness.id, harness.label]));
  view = { ...aidlc, catalog, harnesses: ready, models: models.filter((model) => ready.has(model.harnessId)).map(({ harnessId, provider, id }) => ({ harnessId, provider, modelId: id })) };
  render();
}
