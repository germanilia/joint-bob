// AI-DLC "Assessment": setting up the people and flows of a company, and saying who is in the room when a session
// starts. The sessions write the plan; nothing is built.
import { tagged } from "./aidlc-import.js";
import { chosenReader, readerPicker } from "./aidlc-reader.js";
import { api } from "./api.js";
import { elements } from "./elements.js";
import { refreshProjectsQuietly } from "./project-selection.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const POLL_MS = 1_500;
const STEPS = [
  { key: "about", title: "About the company", hint: "Optional. Write what the company does, why it is being assessed, who will be there and what hurts. The next steps come filled in." },
  { key: "people", title: "People", hint: "Who takes part, and what to ask each of them about. Change, remove or add anyone." },
  { key: "flows", title: "Flows", hint: "The processes of each person's domain, in their own words. Optional: the sessions find them too." },
  { key: "documents", title: "Documents", hint: "What the sessions know about the company, and the language the plan is written in." },
  { key: "review", title: "Review & save", hint: "Nothing is saved before this. The sessions then write the plan with its milestones in the assessment folder." },
];

const dialog = document.querySelector("#assessmentDialog");
const label = document.querySelector("#assessmentProjectLabel");
const title = document.querySelector("#assessmentStepTitle");
const hint = document.querySelector("#assessmentStepHint");
const stepsEl = document.querySelector("#assessmentSteps");
const body = document.querySelector("#assessmentBody");
const kind = document.querySelector("#assessmentKind");
const backButton = document.querySelector("#assessmentBackButton");
const nextButton = document.querySelector("#assessmentNextButton");
const saveButton = document.querySelector("#assessmentSaveButton");

let setup = null;

const base = (projectId) => `/api/projects/${encodeURIComponent(projectId)}/assessment`;
export const assessmentStatus = (projectId) => api(base(projectId));
const newId = () => crypto.randomUUID().slice(0, 8);
const steps = () => STEPS.filter((step) => !setup.enabled || step.key !== "about");

export async function openAssessmentSetup(project, data = null) {
  const status = data ?? await assessmentStatus(project.id);
  setup = { ...status, project, config: structuredClone(status.config), step: status.enabled ? "people" : "about", text: "", read: "", readWith: "", reader: {}, working: false, notes: "" };
  label.textContent = `AI-DLC assessment · ${project.name}`;
  kind.hidden = status.enabled;
  dialog.showModal();
  render();
}

function input(value, placeholder, testid, set, multiline = false) {
  const control = tagged(document.createElement(multiline ? "textarea" : "input"), testid);
  control.value = value;
  control.placeholder = placeholder;
  control.setAttribute("aria-label", placeholder);
  if (multiline) control.rows = 2;
  control.addEventListener("input", () => { set(control.value); paintNext(); });
  return control;
}

function renderAbout() {
  const box = input(setup.text, "We import kitchen equipment. Orders, stock and purchasing live in different spreadsheets…", "assessment-about-text", (value) => { setup.text = value; }, true);
  box.rows = 8;
  const picker = readerPicker(setup.reader, setup.project.id, { disabled: setup.working, onChange: paintNext });
  body.append(box, picker, makeNode("p", "compact-copy", "This model reads your text. The text itself is not saved; what is taken from it is shown in the next steps."));
  if (setup.working) body.append(makeNode("p", "aidlc-suggestion-banner", "Reading…"));
  if (setup.notes) body.append(tagged(makeNode("p", "aidlc-suggestion-banner", setup.notes), "assessment-intake-notes"));
}

function renderPeople() {
  const { config } = setup;
  for (const persona of config.personas) {
    const row = tagged(makeNode("div", "assessment-row"), "assessment-person");
    row.append(
      input(persona.title, "Title, such as CFO", "assessment-person-title", (value) => { persona.title = value; }),
      input(persona.asks, "What to ask them about", "assessment-person-asks", (value) => { persona.asks = value; }, true),
      makeButton("Remove", "assessment-person-remove", () => {
        config.personas = config.personas.filter((item) => item !== persona);
        for (const flow of config.flows) flow.personas = flow.personas.filter((id) => id !== persona.id);
        render();
      }),
    );
    body.append(row);
  }
  body.append(makeButton("Add a person", "assessment-person-add", () => { config.personas.push({ id: newId(), title: "", asks: "" }); render(); }));
}

function flowRow(flow) {
  const { config } = setup;
  const row = tagged(makeNode("div", "assessment-row"), "assessment-flow");
  const who = makeNode("div", "assessment-chips");
  for (const persona of config.personas) {
    const chip = makeNode("label", "checkbox-row");
    const check = Object.assign(document.createElement("input"), { type: "checkbox", checked: flow.personas.includes(persona.id) });
    check.addEventListener("change", () => {
      flow.personas = check.checked ? [...flow.personas, persona.id] : flow.personas.filter((id) => id !== persona.id);
    });
    chip.append(check, persona.title || "Unnamed");
    who.append(chip);
  }
  row.append(
    input(flow.name, "Name of the flow, such as Receiving goods", "assessment-flow-name", (value) => { flow.name = value; }),
    input(flow.description, "How it goes, in their own words", "assessment-flow-description", (value) => { flow.description = value; }, true),
    who,
    makeButton("Remove", "assessment-flow-remove", () => { config.flows = config.flows.filter((item) => item !== flow); render(); }),
  );
  return row;
}

function renderFlows() {
  const { config } = setup;
  body.append(...config.flows.map(flowRow));
  const add = makeNode("div", "assessment-chips");
  add.append(makeButton("Add a flow", "assessment-flow-add", () => { config.flows.push({ id: newId(), name: "", description: "", personas: [] }); render(); }));
  for (const example of setup.exampleFlows.filter((item) => !config.flows.some((flow) => flow.name === item.name))) {
    add.append(makeButton(`+ ${example.name}`, "assessment-flow-example", () => {
      const personas = example.personas.filter((id) => config.personas.some((persona) => persona.id === id));
      config.flows.push({ id: newId(), name: example.name, description: example.description, personas });
      render();
    }));
  }
  body.append(add);
}

function renderDocuments() {
  const { config } = setup;
  const about = input(config.about, "What the company does and why it is being assessed", "assessment-company", (value) => { config.about = value; }, true);
  about.rows = 5;
  const language = input(config.language, "Language of the documents", "assessment-language", (value) => { config.language = value; });
  const field = (name, control) => { const node = makeNode("label", "", name); node.append(control); return node; };
  body.append(field("About the company", about), field("Language of the documents", language));
}

function renderReview() {
  const { config } = setup;
  const summary = makeNode("p", "compact-copy", `${config.personas.length} people, ${config.flows.length} flows. Saving writes .aidlc/assessment.json and .aidlc/assessment-guide.md, which the sessions follow.`);
  const shared = makeNode("p", "compact-copy", "The notes record what named people say. They stay in the project folder and reach every machine the project is shared with.");
  body.append(tagged(summary, "assessment-summary"), shared);
  if (!setup.git) return;
  const row = makeNode("label", "checkbox-row");
  const check = tagged(Object.assign(document.createElement("input"), { type: "checkbox", checked: config.commit }), "assessment-commit");
  check.addEventListener("change", () => { config.commit = check.checked; });
  row.append(check, "Commit to Git (local commits of the settings and the assessment folder, never pushed)");
  body.append(row);
}

const RENDERERS = { about: renderAbout, people: renderPeople, flows: renderFlows, documents: renderDocuments, review: renderReview };

/** Whether what is filled in came from this text and this model. */
const isRead = () => setup.text.trim() === setup.read && setup.readWith === (setup.reader.chosen ?? "");

function paintNext() {
  if (setup.step !== "about") { nextButton.textContent = "Next"; return; }
  const text = setup.text.trim();
  nextButton.textContent = !text ? "Skip" : setup.working ? "Continue without waiting" : isRead() ? "Next" : "Read and fill in";
}

function render() {
  const list = steps();
  const index = list.findIndex((step) => step.key === setup.step);
  title.textContent = list[index].title;
  hint.textContent = list[index].hint;
  stepsEl.replaceChildren(...list.map((step, at) => {
    const item = document.createElement("li");
    const button = makeButton(`${at + 1} · ${step.title}`, `assessment-step-${step.key}`, () => { setup.step = step.key; render(); }, "wizard-step");
    button.classList.toggle("active", step.key === setup.step);
    button.classList.toggle("done", at < index);
    item.append(button);
    return item;
  }));
  body.replaceChildren();
  RENDERERS[setup.step]();
  backButton.disabled = index === 0;
  nextButton.hidden = index === list.length - 1;
  saveButton.hidden = !setup.enabled && index !== list.length - 1;
  paintNext();
}

/** The model reads what the person wrote; what it finds replaces the ready-made answers, to be checked. */
async function readAbout() {
  const current = setup;
  const text = current.text.trim();
  current.working = true;
  render();
  try {
    const url = `${base(current.project.id)}/intake`;
    await current.reader.loading;
    const readWith = current.reader.chosen ?? "";
    let result = await api(url, { method: "POST", body: JSON.stringify({ text, current: current.config, model: chosenReader(current.reader) }) });
    while (result.working && setup === current) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      result = await api(url);
    }
    if (setup !== current) return;
    if (result.error) toast.error(result.error);
    else {
      const { notes, ...found } = result.answers;
      for (const [key, value] of Object.entries(found)) if (value) current.config[key] = value;
      const known = new Set(current.config.personas.map((persona) => persona.id));
      for (const flow of current.config.flows) flow.personas = flow.personas.filter((id) => known.has(id));
      current.read = text;
      current.readWith = readWith;
      current.notes = `${notes} Check the next steps.`.trim();
    }
  } catch (error) {
    toast.error(error.message);
  }
  current.working = false;
  if (setup === current && current.step === "about") render();
}

function move(offset) {
  const list = steps();
  setup.step = list[list.findIndex((step) => step.key === setup.step) + offset].key;
  render();
}

nextButton.addEventListener("click", () => {
  const text = setup.text.trim();
  if (setup.step === "about" && text && !setup.working && !isRead()) void readAbout();
  else move(1);
});
backButton.addEventListener("click", () => move(-1));
document.querySelector("#assessmentCloseButton").addEventListener("click", () => dialog.close());
document.querySelector("#assessmentKindSoftware").addEventListener("click", async () => {
  const { project } = setup;
  dialog.close();
  const { openAidlcWizard } = await import("./aidlc.js");
  await openAidlcWizard(project);
});

document.querySelector("#assessmentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  saveButton.disabled = true;
  const current = setup;
  try {
    const result = await api(base(current.project.id), { method: "PUT", body: JSON.stringify(current.config) });
    state.projects = state.projects.map((item) => item.id === current.project.id ? { ...item, aidlcAssessment: true } : item);
    toast(result.commitSha ? `Assessment saved and committed (${result.commitSha.slice(0, 7)}). Start a new conversation to begin.` : "Assessment saved. Start a new conversation to begin.");
    dialog.close();
    await refreshProjectsQuietly();
  } catch (error) {
    toast.error(error.message);
  } finally {
    saveButton.disabled = false;
  }
});

// --- New Conversation dialog: who is in the room. ---

const section = document.querySelector("#newSessionAssessment");
const checkbox = document.querySelector("#newSessionAssessmentCheckbox");
const fields = document.querySelector("#newSessionAssessmentFields");
const roomBox = document.querySelector("#newSessionAssessmentRoom");
const flowsBox = document.querySelector("#newSessionAssessmentFlows");
const notesInput = document.querySelector("#newSessionAssessmentNotes");
let sessionProjectId = null;

/** A session reads what earlier ones wrote, so it runs in the project folder, never in a worktree. */
function applyManaged() {
  fields.hidden = !checkbox.checked;
  elements.newSessionNameDialog.classList.toggle("assessment-session", sessionProjectId !== null && checkbox.checked);
}
checkbox.addEventListener("change", applyManaged);

export function resetNewSessionAssessment() {
  sessionProjectId = null;
  section.hidden = true;
  applyManaged();
}

function choice(text, testid, value) {
  const row = makeNode("label", "checkbox-row");
  const check = tagged(Object.assign(document.createElement("input"), { type: "checkbox", value }), testid);
  row.append(check, text);
  return row;
}

export async function syncNewSessionAssessment(projectId, stillWanted) {
  const status = await assessmentStatus(projectId);
  if (!stillWanted() || !status.enabled) return;
  sessionProjectId = projectId;
  roomBox.replaceChildren(...status.config.personas.map((persona) => {
    const row = makeNode("div", "assessment-attendee");
    const name = tagged(Object.assign(document.createElement("input"), { placeholder: "Name (optional)" }), `new-session-assessment-name-${persona.id}`);
    name.setAttribute("aria-label", `${persona.title}: name`);
    row.append(choice(persona.title, `new-session-assessment-person-${persona.id}`, persona.id), name);
    return row;
  }));
  flowsBox.replaceChildren(...status.config.flows.map((flow) => choice(flow.name, `new-session-assessment-flow-${flow.id}`, flow.id)));
  if (!status.config.flows.length) flowsBox.replaceChildren(makeNode("p", "muted compact-copy", "None listed yet. The session finds them with the people."));
  notesInput.value = "";
  checkbox.checked = true;
  section.hidden = false;
  applyManaged();
}

export const newSessionRunsAssessment = (projectId) => sessionProjectId === projectId && checkbox.checked;

export async function newSessionAssessmentPrompt(projectId) {
  const present = [...roomBox.children].filter((row) => row.querySelector('input[type="checkbox"]').checked)
    .map((row) => ({ id: row.querySelector('input[type="checkbox"]').value, name: row.querySelector("input:not([type])").value.trim() }));
  const flows = [...flowsBox.querySelectorAll("input:checked")].map((item) => item.value);
  const { prompt } = await api(`${base(projectId)}/launch-prompt`, { method: "POST", body: JSON.stringify({ present, flows, notes: notesInput.value.trim() }) });
  return prompt;
}
