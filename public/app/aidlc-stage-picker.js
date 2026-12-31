// The stages of a new AI-DLC conversation: AWS's matrix ticks them for the type of work, and the person may change them.
import { AIDLC_PHASES } from "./aidlc-progress.js";
import { makeNode } from "./relay-ui.js";

const box = document.querySelector("#newSessionAidlcStages");
const summary = box.querySelector("summary");
const list = document.querySelector("#newSessionAidlcStageList");
const resetButton = document.querySelector("#newSessionAidlcStagesReset");

let plan = { stages: [], tracks: {} };
/** The type of work whose stages are offered. */
let track = null;
let trackLabel = "";
/** The person's ticks, or null while they are the type's own. */
let picked = null;

const ofTrack = () => new Set(plan.tracks[track] ?? []);
const ticked = () => picked ?? ofTrack();

function renderSummary() {
  const whose = picked ? "your choice" : `AWS's pick for ${trackLabel}`;
  summary.textContent = `Stages: ${ticked().size} of ${plan.stages.length}, ${whose}`;
  resetButton.hidden = !picked;
}

function stageBox(stage) {
  const label = makeNode("label", "checkbox-row");
  const input = makeNode("input");
  input.type = "checkbox";
  input.dataset.testid = `new-session-aidlc-stage-${stage.slug}`;
  input.checked = stage.required || ticked().has(stage.slug);
  input.disabled = stage.required;
  input.addEventListener("change", () => {
    const next = new Set(ticked());
    if (input.checked) next.add(stage.slug);
    else next.delete(stage.slug);
    const own = ofTrack();
    picked = next.size === own.size && [...next].every((slug) => own.has(slug)) ? null : next;
    renderSummary();
  });
  const note = stage.required ? "always runs" : stage.conditional ? "if needed" : "";
  label.append(input, makeNode("span", "", note ? `${stage.name} · ${note}` : stage.name));
  return label;
}

function render() {
  box.hidden = !plan.stages.length || !track;
  if (box.hidden) return;
  list.replaceChildren(...Object.entries(AIDLC_PHASES).map(([phase, name]) => {
    const section = makeNode("section");
    section.append(makeNode("h4", "", name), ...plan.stages.filter((stage) => stage.phase === phase).map(stageBox));
    return section;
  }).filter((section) => section.children.length > 1));
  renderSummary();
}

export function setStagePlan(next) {
  plan = next;
  track = null;
  picked = null;
  box.open = false;
  render();
}

/** Offers the stages of this type of work. While the type is not known yet, what is shown stays. */
export function showStagesOf(workType, label) {
  if (!workType || workType === track) return;
  track = workType;
  trackLabel = label;
  render();
}

export function resetPickedStages() {
  picked = null;
  render();
}

export const pickedStages = () => picked ? [...picked] : null;

resetButton.addEventListener("click", resetPickedStages);
