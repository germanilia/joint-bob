// The AI-DLC progress bar over a conversation: the chosen track and every stage, kept current by the chat connection.
import { sendSocket } from "./chat-controls.js";
import { makeNode } from "./relay-ui.js";

const box = document.querySelector("#aidlcProgress");
export const AIDLC_PHASES = { initialization: "Setup", ideation: "Ideation", inception: "Inception", construction: "Construction", operation: "Operation" };
const STATUS = { pending: "Not started", active: "In progress", waiting: "Waiting for you", done: "Done", skipped: "Skipped" };
const MARKS = { pending: "○", active: "●", waiting: "❚❚", done: "✓", skipped: "–" };
const CHANGES_SHOWN = 15;
/** Stays as the person left it while updates arrive. */
let expanded = false;
let shown = null;
/** The stages ticked while the person is changing them, else null. */
let draft = null;

const isStarted = (stage) => stage.status === "active" || stage.status === "waiting" || stage.status === "done";

const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The stage to name in the closed bar: one asking for the person, else the furthest running one, else the next. */
function currentStage(stages) {
  return stages.findLast((stage) => stage.status === "waiting") ?? stages.findLast((stage) => stage.status === "active") ?? stages.find((stage) => stage.status === "pending");
}

function byPhase(stages) {
  return Object.keys(AIDLC_PHASES).map((phase) => [phase, stages.filter((stage) => stage.phase === phase)]).filter(([, list]) => list.length);
}

function headline(progress, run) {
  if (progress.problem) return progress.problem;
  if (!progress.track) return "No track chosen yet";
  const current = currentStage(run);
  if (!current) return "All stages finished";
  const where = `${AIDLC_PHASES[current.phase]} · ${current.name}`;
  if (current.status === "pending") return `Next: ${where}`;
  return current.status === "waiting" ? `${where} · waiting for you` : where;
}

function summary(progress, run) {
  const button = makeNode("button", "aidlc-progress-summary");
  button.type = "button";
  button.dataset.testid = "aidlc-progress-summary";
  button.setAttribute("aria-expanded", String(expanded));
  const track = [progress.label ?? "AI-DLC", progress.depth ? `${progress.depth} depth` : null, progress.custom ? "your stages" : null].filter(Boolean).join(" · ");
  const headlineNode = makeNode("span", "aidlc-progress-stage", headline(progress, run));
  headlineNode.dataset.testid = "aidlc-progress-stage";
  const count = makeNode("span", "aidlc-progress-count", run.length ? `${run.filter((stage) => stage.status === "done").length} of ${run.length}` : "");
  count.dataset.testid = "aidlc-progress-count";
  const trackNode = makeNode("span", "aidlc-progress-track", track);
  trackNode.dataset.testid = "aidlc-progress-track";
  button.append(trackNode, headlineNode, count, makeNode("span", "aidlc-progress-chevron", expanded ? "▴" : "▾"));
  button.addEventListener("click", () => { expanded = !expanded; showAidlcProgress(shown); });
  return button;
}

function segments(run) {
  const bar = makeNode("div", "aidlc-progress-bar");
  bar.setAttribute("aria-hidden", "true");
  for (const [phase, stages] of byPhase(run)) {
    const group = makeNode("span", "aidlc-progress-phase");
    group.style.flexGrow = String(stages.length);
    group.title = AIDLC_PHASES[phase];
    group.append(...stages.map((stage) => {
      const segment = makeNode("span", "aidlc-progress-segment");
      segment.dataset.status = stage.status;
      segment.title = `${AIDLC_PHASES[phase]} · ${stage.name}: ${STATUS[stage.status]}`;
      return segment;
    }));
    bar.append(group);
  }
  return bar;
}

/** A stage's mark, or while the stages are being changed its tick box. */
function stageMark(stage) {
  if (!draft) return makeNode("span", "aidlc-progress-mark", stage.inTrack ? MARKS[stage.status] : "–");
  const box = makeNode("input", "aidlc-progress-mark");
  box.type = "checkbox";
  box.dataset.testid = `aidlc-stage-check-${stage.slug}`;
  box.setAttribute("aria-label", stage.name);
  // Setup always runs, and what is running or finished happened.
  box.disabled = stage.phase === "initialization" || isStarted(stage);
  box.checked = box.disabled || draft.has(stage.slug);
  box.addEventListener("change", () => {
    if (box.checked) draft.add(stage.slug);
    else draft.delete(stage.slug);
  });
  return box;
}

function actionButton(testid, className, text, onClick) {
  const button = makeNode("button", className, text);
  button.type = "button";
  button.dataset.testid = testid;
  button.addEventListener("click", () => {
    onClick();
    showAidlcProgress(shown);
  });
  return button;
}

function stageActions(progress) {
  const bar = makeNode("div", "aidlc-progress-actions");
  if (!draft) {
    bar.append(actionButton("aidlc-progress-edit", "ghost compact", "Change stages", () => {
      draft = new Set(progress.stages.filter((stage) => stage.inTrack && stage.status !== "skipped").map((stage) => stage.slug));
    }));
    return bar;
  }
  bar.append(
    actionButton("aidlc-progress-save", "primary compact", "Save and tell the agent", () => {
      sendSocket({ type: "aidlcStages", stages: [...draft] });
      draft = null;
    }),
    actionButton("aidlc-progress-cancel", "ghost compact", "Cancel", () => { draft = null; }),
  );
  return bar;
}

function stageRow(stage) {
  const row = makeNode("li", "aidlc-progress-row");
  row.dataset.testid = `aidlc-stage-${stage.slug}`;
  row.dataset.status = stage.inTrack ? stage.status : "outside";
  const state = stage.inTrack ? STATUS[stage.status] : "Not in this track";
  row.append(
    stageMark(stage),
    makeNode("span", "aidlc-progress-name", stage.name),
    makeNode("span", "aidlc-progress-status", stage.note ? `${state} · ${stage.note}` : state),
  );
  return row;
}

function changes(history) {
  const section = makeNode("section", "aidlc-progress-changes");
  section.dataset.testid = "aidlc-progress-changes";
  const list = makeNode("ol");
  list.append(...history.slice(-CHANGES_SHOWN).reverse().map((entry) => {
    const row = makeNode("li");
    const time = makeNode("time", "", new Date(entry.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
    time.dateTime = entry.at;
    row.append(time, makeNode("span", "", entry.text));
    return row;
  }));
  section.append(makeNode("h4", "", "Changes"), list);
  return section;
}

function details(progress) {
  const panel = makeNode("div", "aidlc-progress-details");
  panel.dataset.testid = "aidlc-progress-details";
  const about = makeNode("div", "aidlc-progress-about");
  if (progress.description) about.append(makeNode("p", "", `${capitalized(progress.description)}.`));
  if (progress.track) about.append(makeNode("p", "", progress.roles.length ? `Taking part: ${progress.roles.join(", ")}` : "Who takes part is asked in the conversation."));
  const phases = byPhase(progress.stages).map(([phase, stages]) => {
    const section = makeNode("section");
    const list = makeNode("ul");
    list.append(...stages.map(stageRow));
    section.append(makeNode("h4", "", AIDLC_PHASES[phase]), list);
    return section;
  });
  panel.append(about);
  if (progress.track && progress.stages.length) panel.append(stageActions(progress));
  panel.append(...phases);
  if (progress.history.length) panel.append(changes(progress.history));
  return panel;
}

export function showAidlcProgress(progress) {
  shown = progress;
  const scrolled = box.querySelector(".aidlc-progress-details")?.scrollTop ?? 0;
  const run = progress.stages.filter((stage) => stage.inTrack && stage.status !== "skipped");
  box.replaceChildren(summary(progress, run));
  if (run.length && progress.track) box.append(segments(run));
  if (expanded) {
    const panel = details(progress);
    box.append(panel);
    panel.scrollTop = scrolled;
  }
  box.hidden = false;
}

export function clearAidlcProgress() {
  shown = null;
  expanded = false;
  draft = null;
  box.hidden = true;
  box.replaceChildren();
}
