// Control center: Flow view for automations.
// Renders each automation as an n8n-style horizontal lane (Trigger -> Worker portrait -> Phase pipeline -> Outcome)
// plus a drill-down inspector drawer showing live running instances, recent executions, and per-phase verdicts.
import { api } from "./api.js";
import { selectProject } from "./project-selection.js";
import { menuIcon } from "./icons.js";
import { formatWhen, makeBadge, makeButton, makeNode } from "./relay-ui.js";
import { openListedSession } from "./reviews.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export const CHARACTERS = {
  alex: { name: "Alex", blurb: "hoodie and round glasses", skin: "#f6cdae", hair: "#5a3a2a", top: "#86d8c0", eye: "#2d211b", lips: "#b5584a", glasses: true, earring: null, style: "short" },
  maya: { name: "Maya", blurb: "jumper, bun, earrings", skin: "#c98f6b", hair: "#2c201b", top: "#f7bd5d", eye: "#22180f", lips: "#9c4a3e", glasses: false, earring: "#37cfab", style: "bun" },
  jonah: { name: "Jonah", blurb: "jumper, curls, beard", skin: "#efc4a2", hair: "#8a4f2c", top: "#9dbcf0", eye: "#2a1d14", lips: "#a85546", glasses: false, earring: null, style: "curly" },
};

const VERDICT_META = {
  met: { label: "Verified", tone: "ok" },
  missed: { label: "Possibly missed", tone: "warn" },
  uncertain: { label: "Unverified", tone: "" },
  not_applicable: { label: "Not applicable", tone: "" },
};

const TRIGGER_LABEL = { schedule: "Schedule", webhook: "Webhook", bob: "Bob" };
const TRIGGER_ICON = { schedule: "clock", webhook: "bolt", bob: "chat" };

/** The one step of an automation without a plan. Rows carry this in words only: "Every minute · command", "Runs a command · 1 allowed sender". */
function whatItDoes(row) {
  if (row.kind === "bob") return "Bob writes the report";
  return /\bcommand\b/i.test(row.when) ? "Runs a command" : "Starts a conversation";
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Crisp SVG portrait of one cast member (Alex, Maya, Jonah). */
export function renderCharacterAvatar(characterId, { size = 40, running = false } = {}) {
  const c = CHARACTERS[characterId] ?? CHARACTERS.alex;
  const wrap = makeNode("span", `aflow-avatar${running ? " running" : ""}`);
  wrap.style.width = `${size}px`;
  wrap.style.height = `${size}px`;
  wrap.dataset.character = characterId in CHARACTERS ? characterId : "alex";
  wrap.title = `${c.name} — ${c.blurb}`;

  const svg = svgEl("svg", { viewBox: "0 0 64 64", width: size, height: size, "aria-hidden": "true" });
  svg.append(svgEl("circle", { cx: 32, cy: 32, r: 30, fill: "var(--field, #22262c)" }));
  // Shoulders / top
  svg.append(svgEl("path", { d: "M10 62 C12 48 20 44 32 44 C44 44 52 48 54 62 Z", fill: c.top }));
  // Neck
  svg.append(svgEl("rect", { x: 27, y: 38, width: 10, height: 9, rx: 4, fill: c.skin }));
  // Hair back
  if (c.style === "bun") {
    svg.append(svgEl("circle", { cx: 32, cy: 10, r: 7, fill: c.hair }));
    svg.append(svgEl("ellipse", { cx: 32, cy: 25, rx: 16, ry: 15, fill: c.hair }));
  } else if (c.style === "curly") {
    for (const [cx, cy, r] of [[20, 17, 7], [28, 13, 7], [37, 13, 7], [44, 18, 7], [18, 25, 6], [46, 25, 6]]) {
      svg.append(svgEl("circle", { cx, cy, r, fill: c.hair }));
    }
  } else {
    svg.append(svgEl("path", { d: "M17 27 C17 15 24 11 32 11 C40 11 47 15 47 27 L45 23 C41 18 23 18 19 23 Z", fill: c.hair }));
  }
  // Ears + optional earrings
  svg.append(svgEl("circle", { cx: 18, cy: 29, r: 3.2, fill: c.skin }));
  svg.append(svgEl("circle", { cx: 46, cy: 29, r: 3.2, fill: c.skin }));
  if (c.earring) {
    svg.append(svgEl("circle", { cx: 18, cy: 33.2, r: 2, fill: c.earring }));
    svg.append(svgEl("circle", { cx: 46, cy: 33.2, r: 2, fill: c.earring }));
  }
  // Face
  svg.append(svgEl("ellipse", { cx: 32, cy: 28, rx: 13.5, ry: 14.5, fill: c.skin }));
  // Front hair fringe
  if (c.style === "short") {
    svg.append(svgEl("path", { d: "M19 24 C21 15 43 15 45 24 C40 19 25 19 19 24 Z", fill: c.hair }));
  } else if (c.style === "bun") {
    svg.append(svgEl("path", { d: "M19 25 C20 15 44 15 45 25 C39 20 26 20 19 25 Z", fill: c.hair }));
  }
  // Eyes
  svg.append(svgEl("circle", { cx: 26.5, cy: 28, r: 1.9, fill: c.eye }));
  svg.append(svgEl("circle", { cx: 37.5, cy: 28, r: 1.9, fill: c.eye }));
  // Round glasses (Alex)
  if (c.glasses) {
    svg.append(svgEl("circle", { cx: 26.5, cy: 28, r: 4.8, fill: "none", stroke: "#2b2b2b", "stroke-width": 1.6 }));
    svg.append(svgEl("circle", { cx: 37.5, cy: 28, r: 4.8, fill: "none", stroke: "#2b2b2b", "stroke-width": 1.6 }));
    svg.append(svgEl("line", { x1: 31.3, y1: 28, x2: 32.7, y2: 28, stroke: "#2b2b2b", "stroke-width": 1.6 }));
  }
  // Beard (Jonah)
  if (c.style === "curly") {
    svg.append(svgEl("path", { d: "M21 32 C22 41 42 41 43 32 C40 37 24 37 21 32 Z", fill: c.hair, opacity: "0.75" }));
  }
  // Smile
  svg.append(svgEl("path", { d: "M28 34.5 Q32 37.5 36 34.5", fill: "none", stroke: c.lips, "stroke-width": 1.7, "stroke-linecap": "round" }));

  wrap.append(svg);
  return wrap;
}

function ago(iso) {
  if (!iso) return "";
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

function durationText(startIso, endIso) {
  if (!startIso) return "";
  const end = endIso ? Date.parse(endIso) : Date.now();
  const sec = Math.max(0, Math.round((end - Date.parse(startIso)) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

function nodeQuery(nodeId, sep = "?") {
  return nodeId && nodeId !== state.localNodeId ? `${sep}nodeId=${encodeURIComponent(nodeId)}` : "";
}

export function phaseReason(verdict) {
  const reason = verdict.reason || "No reason was saved for this older assessment. Choose Evaluate in Flow to check it again.";
  if (verdict.choice === "not_applicable") return "No action needed. This run did not require the step. " + reason;
  if (verdict.choice === "missed") return "Check the run record before retrying. The reviewer suspects a required step was skipped or incomplete. " + reason;
  return reason;
}

export function phaseHistoryChip(name, verdict) {
  const info = makeNode("details", "aflow-check-detail");
  const meta = VERDICT_META[verdict.choice];
  const title = makeNode("summary");
  title.append(makeBadge(name + ": " + meta.label, meta.tone));
  info.append(title, makeNode("p", "aflow-reason", phaseReason(verdict)));
  info.addEventListener("click", event => event.stopPropagation());
  return info;
}

function verdictPill(verdict) {
  if (!verdict) return null;
  const meta = VERDICT_META[verdict.choice] ?? { label: verdict.choice, tone: "" };
  const pill = makeBadge(meta.label, meta.tone);
  pill.title = phaseReason(verdict);
  pill.classList.add("aflow-verdict");
  return pill;
}

const failedBeforeStart = exec => exec?.status === "failed" && exec.startedAt === null;
const usesExecutionStages = row => row.plan?.automatic && !row.plan.draftedAt;
const isRunning = (row) => (row.activeRuns ?? 0) > 0 || row.last?.state === "running";

export function automationAlerts(row) {
  const alerts = (row.recentIssues ?? []).map(issue => {
    const gap = issue.status === "missed";
    const detail = gap ? "Possible gap in " + issue.steps.join(", ") : "Run " + issue.status;
    return { ...issue, severity: gap ? "warning" : "error", message: row.name + " · " + detail };
  });
  // A failing webhook command also records a failed delivery. Prefer its execution ID.
  if (!row.alertsManaged && row.last?.state === "failed" && row.last.at && !alerts.some(issue => issue.status === "failed" &&
      Math.abs(Date.parse(issue.at) - Date.parse(row.last.at)) < 5000)) {
    const label = row.kind === "webhook" ? "Webhook delivery failed" : "Run failed";
    alerts.push({ at: row.last.at, severity: "error", message: row.name + " · " + label });
  }
  return alerts;
}

export function createAutomationFilters(onChange) {
  const element = makeNode("div", "aflow-summary");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Filter automations by status");
  const hasCheck = choice => row => !usesExecutionStages(row) && !failedBeforeStart(row.latestExecution)
    && row.plan?.phases.some(phase => row.latestPlanState?.verdicts?.[phase.id]?.choice === choice);
  const options = [
    ["All", () => true, ""],
    ["Running", isRunning, "live"],
    ["Failed", row => row.last?.state === "failed" || row.latestExecution?.status === "failed", "error"],
    ["Possible gaps", hasCheck("missed"), "warn"],
    ["Unverified", hasCheck("uncertain"), ""],
    ["Paused", row => !row.enabled, ""],
  ];
  // Seldom true: these two are there only while they have something, or are chosen.
  const seldom = new Set(["Possible gaps", "Unverified"]);
  let selected = 0;
  const buttons = options.map(([label], index) => {
    const button = makeNode("button", "aflow-stat");
    button.type = "button";
    button.setAttribute("aria-pressed", String(index === selected));
    button.append(makeNode("span", "", label), makeNode("strong"));
    button.addEventListener("click", () => {
      selected = selected === index ? 0 : index;
      buttons.forEach((item, i) => item.setAttribute("aria-pressed", String(i === selected)));
      onChange();
    });
    return button;
  });
  const legend = makeNode("details", "aflow-key");
  legend.append(makeNode("summary", "", "Status guide"));
  for (const [label, meaning, tone] of [
    ["Failed", "The latest run or webhook delivery failed.", "error"],
    ["Verified", "The AI found evidence that the step was completed.", "ok"],
    ["Possibly missed", "Review the evidence in the conversation. Evaluate checks again without repeating the work.", "warn"],
    ["Unverified", "The reviewer could not tell. Open the step for the reason.", ""],
    ["Not applicable", "This run did not require the step. No action needed.", ""],
  ]) {
    const line = makeNode("div");
    line.append(makeBadge(label, tone), makeNode("span", "", meaning));
    legend.append(line);
  }
  legend.append(makeNode("small", "", "AI checks can flag successful runs. Each filter counts workers once. A worker can match several filters."));
  element.append(...buttons);
  return {
    element,
    legend,
    reset() { if (selected) buttons[0].click(); },
    apply: rows => rows.filter(options[selected][1]),
    render(rows) {
      options.forEach(([, matches, tone], i) => {
        const count = rows.filter(matches).length;
        buttons[i].lastElementChild.textContent = String(count);
        buttons[i].hidden = seldom.has(options[i][0]) && !count && i !== selected;
        buttons[i].className = count && tone ? "aflow-stat " + tone : "aflow-stat";
      });
    },
  };
}

/** Opens the conversation a run worked in. */
export async function openConversation(projectId, sessionId) {
  try {
    const { sessions: [session] } = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions?sessionId=${encodeURIComponent(sessionId)}`);
    if (!session) throw new Error("That conversation is no longer available.");
    if (state.activeProjectId !== projectId) void selectProject(projectId).catch(error => toast.error(error.message));
    await openListedSession(session);
  } catch (error) {
    toast.error(error.message);
  }
}

export function createAutomationFlowView({ onEdit, onRun, onRefresh }) {
  const root = makeNode("div", "aflow");
  root.dataset.testid = "automations-flow";
  root.hidden = true;


  const body = makeNode("div", "aflow-body");
  const lanes = makeNode("div", "aflow-lanes");
  lanes.dataset.testid = "automations-flow-lanes";
  const drawer = makeNode("aside", "aflow-drawer");
  drawer.dataset.testid = "automations-flow-drawer";
  drawer.hidden = true;
  body.append(lanes, drawer);
  root.append(body);

  let currentRows = [];
  let selectedId = null;
  let selectedExecId = null;
  let drawerHistory = null;
  let drawerLoading = false;

  function renderLane(row) {
    const running = isRunning(row);
    const lane = makeNode("article", `aflow-lane${selectedId === row.id ? " selected" : ""}${running ? " running" : ""}${!row.enabled ? " paused" : ""}`);
    lane.dataset.testid = "automation-flow-card";
    lane.dataset.id = row.id;
    lane.dataset.kind = row.kind;

    // 1. What starts it
    const triggerNode = makeNode("div", `aflow-node aflow-trigger ${row.kind}`);
    const triggerText = makeNode("div", "aflow-trigger-text");
    triggerText.append(makeNode("span", "aflow-node-tag", TRIGGER_LABEL[row.kind]), makeNode("small", "aflow-node-sub", row.when || ""));
    triggerNode.title = row.when || "";
    triggerNode.append(menuIcon(TRIGGER_ICON[row.kind]), triggerText);

    // 2. Worker station (avatar + name + plan chip)
    const workerNode = makeNode("div", "aflow-node aflow-worker");
    const avatar = renderCharacterAvatar(row.character, { size: 40, running });
    const workerInfo = makeNode("div", "aflow-worker-info");
    const titleLine = makeNode("div", "aflow-worker-title");
    titleLine.append(makeNode("strong", "", row.name));
    if (running) titleLine.append(makeBadge(row.activeRuns > 1 ? `${row.activeRuns} running` : "running", "ok"));
    if (row.plan?.phases?.length) titleLine.append(makeNode("span", "aflow-plan-chip", usesExecutionStages(row) ? "Execution stages" : `plan v${row.plan.version}`));
    const subLine = makeNode("small", "aflow-node-sub", [row.projectName, row.nodeName && row.nodeId !== state.localNodeId ? `on ${row.nodeName}` : ""].filter(Boolean).join(" · "));
    workerInfo.append(titleLine, subLine);
    if (row.detail) {
      const description = makeNode("small", "aflow-description", row.detail);
      description.title = row.detail;
      workerInfo.append(description);
    }
    workerNode.append(avatar, workerInfo);

    // 3. Phase pipeline
    const pipeline = makeNode("div", "aflow-pipeline");
    const phases = row.plan?.phases ?? [];
    const builtIn = usesExecutionStages(row);
    // Older owners report the schedule outcome only. Webhook delivery never proves execution.
    const latest = builtIn || failedBeforeStart(row.latestExecution) ? row.latestExecution ??
      (row.kind === "schedule" && row.last?.state === "ok" ? { status: "succeeded" } : null) : row.latestPlanState;
    if (phases.length) {
      phases.forEach((phase, index) => {
        const verdict = latest?.verdicts?.[phase.id] ?? null;
        const activeHere = running && latest?.currentPhaseId === phase.id;
        const step = makeNode("button", `aflow-phase${activeHere ? " active" : ""}${!activeHere && verdict ? ` v-${verdict.choice}` : ""}`);
        step.type = "button";
        step.dataset.testid = "automation-flow-phase";
        step.dataset.phaseId = phase.id;
        step.title = verdict ? phaseReason(verdict) : phase.question;
        step.append(makeNode("span", "aflow-phase-name", `${index + 1}. ${phase.name}`));
        if (builtIn && latest) step.append(stageBadge(latest, phase.id));
        else if (failedBeforeStart(latest)) step.append(makeBadge("Not started", ""));
        else if (activeHere) step.append(makeBadge("here now", "ok"));
        else if (verdict) step.append(verdictPill(verdict));
        step.addEventListener("click", (event) => { event.stopPropagation(); selectRow(row, latest?.requestId); });
        // Its connector travels with the step, so a wrapped line starts with one.
        const linked = makeNode("span", "aflow-step");
        if (index > 0) linked.append(makeNode("i", "aflow-link"));
        linked.append(step);
        pipeline.append(linked);
      });
    } else {
      const single = makeNode("div", "aflow-phase empty");
      single.append(makeNode("span", "aflow-phase-name", whatItDoes(row)));
      pipeline.append(single);
    }

    // 4. Outcome + quick actions
    const outcome = makeNode("div", "aflow-node aflow-outcome");
    const status = row.last?.state ?? "never";
    const labels = row.kind === "webhook"
      ? { ok: "Webhook received", failed: "Webhook failed", refused: "Webhook refused" }
      : { ok: "Succeeded", failed: "Failed" };
    let label = labels[status] ?? status;
    if (row.last?.at && !["running", "never", "paused"].includes(status)) label += " · " + ago(row.last.at);
    const tone = status === "failed" ? "error" : ["ok", "running"].includes(status) ? "ok" : "";
    const outcomeBadge = makeBadge(label, tone);
    if (row.last?.detail) outcomeBadge.title = row.last.detail;
    const quick = makeNode("div", "aflow-quick");
    // Commands and Bob's reports have no conversation of their own; an older machine does not say which it was.
    const sessionId = row.latestExecution?.sessionId;
    if (sessionId) {
      const open = makeButton("Open conversation", "automation-flow-open", (event) => { event.stopPropagation(); openConversation(row.projectId, sessionId); }, "compact");
      open.title = "The conversation of the last run";
      quick.append(open);
    }
    if (row.kind !== "bob" && row.editable) {
      quick.append(makeButton("Run", "automation-flow-run", (event) => { event.stopPropagation(); onRun(row); }, "compact"));
    }
    if (row.editable) {
      quick.append(makeButton("Edit", "automation-flow-edit", (event) => { event.stopPropagation(); onEdit(row); }, "compact"));
    }
    outcome.append(outcomeBadge);

    // Who works and what to do with it on top; under it the path: what starts it, its steps, how it ended.
    const head = makeNode("div", "aflow-lane-head");
    head.append(workerNode, quick);
    const path = makeNode("div", "aflow-path");
    path.append(triggerNode, makeNode("i", "aflow-link"), pipeline, makeNode("i", "aflow-link"), outcome);
    lane.append(head, path);
    lane.addEventListener("click", () => selectRow(row));
    return lane;
  }

  async function selectRow(row, requestId) {
    selectedId = row.id;
    selectedExecId = null;
    drawerHistory = null;
    drawerLoading = row.kind !== "bob";
    renderLanes();
    drawer.hidden = false;
    renderDrawer(row);
    if (row.kind === "bob") return;
    try {
      const history = await api(`/api/automations/${encodeURIComponent(row.id)}/history${nodeQuery(row.nodeId)}`);
      if (selectedId !== row.id) return;
      drawerHistory = history;
      selectedExecId = history.executions?.find(exec => exec.requestId === requestId)?.requestId ?? history.executions?.[0]?.requestId ?? null;
    } catch (error) {
      toast.error(error.message);
    } finally {
      if (selectedId === row.id) {
        drawerLoading = false;
        const latestRow = currentRows.find(r => r.id === selectedId) ?? row;
        renderDrawer(latestRow);
      }
    }
  }

  async function evaluateExecution(row, requestId, button) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "Checking…";
    try {
      const { planState } = await api(`/api/automations/${encodeURIComponent(row.id)}/executions/${encodeURIComponent(requestId)}/evaluate${nodeQuery(row.nodeId)}`, { method: "POST", body: "{}" });
      toast("Phase check updated");
      if (selectedId === row.id) {
        const exec = drawerHistory?.executions.find(item => item.requestId === requestId);
        if (exec) {
          exec.planState = planState;
          selectedExecId = requestId;
          renderDrawer(row);
          drawer.scrollTop = 0;
        }
      }
      await onRefresh();
    } catch (error) {
      toast.error(error.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  function stageBadge(exec, id) {
    if (id === "accepted" || exec.status === "succeeded") return makeBadge("Completed", "ok");
    if (id === "started") {
      if (exec.status === "running") return makeBadge("Running", "ok");
      if (exec.startedAt) return makeBadge("Completed", "ok");
      return makeBadge(exec.status === "queued" ? "Queued" : "Not started", "");
    }
    if (!exec.finishedAt) return makeBadge("Pending", "");
    return makeBadge(exec.status[0].toUpperCase() + exec.status.slice(1), exec.status === "failed" ? "error" : "");
  }

  function renderDrawer(row) {
    if (!row) { drawer.hidden = true; return; }
    drawer.replaceChildren();
    const running = isRunning(row);

    const head = makeNode("div", "aflow-drawer-head");
    const who = makeNode("div", "aflow-drawer-who");
    who.append(renderCharacterAvatar(row.character, { size: 46, running }));
    const titleWrap = makeNode("div");
    titleWrap.append(
      makeNode("h3", "", row.name),
      makeNode("p", "aflow-drawer-sub", `${row.kind} · ${row.projectName} · ${CHARACTERS[row.character]?.name ?? "Alex"}${row.characterAssigned ? "" : " (auto)"}`),
    );
    who.append(titleWrap);
    const headBtns = makeNode("div", "aflow-drawer-actions");
    const shownRun = drawerHistory?.executions.find(run => run.requestId === selectedExecId);
    if (shownRun?.sessionId) headBtns.append(makeButton("Open conversation", "aflow-drawer-open", () => openConversation(row.projectId, shownRun.sessionId), "primary compact"));
    if (row.kind !== "bob" && row.editable) headBtns.append(makeButton("Run now", "aflow-drawer-run", () => onRun(row), shownRun?.sessionId ? "compact" : "primary compact"));
    if (row.editable) headBtns.append(makeButton("Edit", "aflow-drawer-edit", () => onEdit(row), "compact"));
    headBtns.append(makeButton("✕", "aflow-drawer-close", () => { selectedId = null; drawer.hidden = true; renderLanes(); }, "compact"));
    head.append(who, headBtns);
    drawer.append(head);
    if (row.detail) drawer.append(makeNode("p", "aflow-drawer-sub", row.detail));

    // Selected execution's planState (or automation's latestPlanState)
    const executions = drawerHistory?.executions ?? [];
    const activeExec = executions.find(e => e.requestId === selectedExecId) ?? null;
    const builtIn = usesExecutionStages(row);
    const startupFailed = !builtIn && failedBeforeStart(activeExec);
    const planState = builtIn || startupFailed ? null : activeExec ? activeExec.planState : row.latestPlanState;

    // Phases checklist
    const phaseSection = makeNode("section", "aflow-drawer-section");
    const phaseHead = makeNode("div", "aflow-drawer-sec-head");
    phaseHead.append(makeNode("h4", "", builtIn ? "Execution stages" : row.plan?.phases?.length ? `Phases (plan v${row.plan.version})` : "Phases"));
    phaseSection.append(phaseHead);
    if (activeExec) {
      phaseSection.append(makeBadge("Run " + activeExec.status + " · " + formatWhen(activeExec.acceptedAt), activeExec.status === "failed" ? "error" : activeExec.status === "succeeded" ? "ok" : ""));
    }
    if (startupFailed) {
      phaseSection.append(makeNode("p", "aflow-exec-error", activeExec.error || "No start was recorded for this run."));
      phaseSection.append(makeNode("p", "aflow-drawer-empty", "No phase results are available. Check for a later successful run before retrying."));
    } else if (!builtIn && row.plan?.phases?.length) {
      phaseSection.append(makeNode("p", "aflow-drawer-empty", "Select a run below to see why each step received its label. Evaluate checks the transcript again without rerunning the automation."));
    }
    if (row.plan?.phases?.length) {
      const list = makeNode("ol", "aflow-drawer-phases");
      for (const phase of row.plan.phases) {
        const li = makeNode("li", "aflow-drawer-phase");
        const verdict = planState?.verdicts?.[phase.id] ?? null;
        const here = (activeExec ? (activeExec.status === "running" || activeExec.status === "queued") : running) && planState?.currentPhaseId === phase.id;
        const top = makeNode("div", "aflow-drawer-phase-top");
        top.append(makeNode("strong", "", phase.name));
        if (builtIn && activeExec) top.append(stageBadge(activeExec, phase.id));
        else if (startupFailed) top.append(makeBadge("Not started", ""));
        else if (here) top.append(makeBadge("Active", "ok"));
        else if (verdict) top.append(verdictPill(verdict));
        else top.append(makeBadge("not evaluated", ""));
        li.append(top, makeNode("small", "", phase.question));
        if (!builtIn && verdict && !here) li.append(makeNode("p", "aflow-reason", phaseReason(verdict)));
        list.append(li);
      }
      phaseSection.append(list);
    } else {
      const empty = makeNode("p", "aflow-drawer-empty", "Phases appear automatically when the worker refreshes.");
      phaseSection.append(empty);
    }
    drawer.append(phaseSection);

    // Executions list (live & recent)
    if (row.kind !== "bob") {
      const execSection = makeNode("section", "aflow-drawer-section");
      execSection.append(makeNode("h4", "", "Live & recent executions"));
      if (drawerLoading) {
        execSection.append(makeNode("p", "aflow-drawer-empty", "Loading executions…"));
      } else if (!executions.length) {
        execSection.append(makeNode("p", "aflow-drawer-empty", "No recorded executions yet."));
      } else {
        const execList = makeNode("div", "aflow-exec-list");
        for (const exec of executions.slice(0, 12)) {
          const item = makeNode("div", `aflow-exec-row${selectedExecId === exec.requestId ? " selected" : ""}`);
          item.dataset.testid = "automation-flow-execution";
          const tone = exec.status === "succeeded" || exec.status === "running" ? "ok" : exec.status === "failed" ? "error" : "";
          const top = makeNode("div", "aflow-exec-top");
          top.append(
            makeBadge(exec.status, tone),
            makeNode("span", "aflow-exec-when", formatWhen(exec.acceptedAt)),
            makeNode("span", "aflow-exec-dur", durationText(exec.startedAt, exec.finishedAt)),
          );
          const btns = makeNode("div", "aflow-exec-btns");
          if (exec.sessionId) {
            btns.append(makeButton("Open conversation", "aflow-exec-open", (event) => { event.stopPropagation(); openConversation(row.projectId, exec.sessionId); }, "compact"));
          }
          if (!builtIn && !failedBeforeStart(exec) && row.plan?.phases?.length) {
            const label = exec.status === "running" || exec.status === "queued" ? "Locate phase" : "Evaluate";
            btns.append(makeButton(label, "aflow-exec-eval", (event) => { event.stopPropagation(); evaluateExecution(row, exec.requestId, event.currentTarget); }, "compact"));
          }
          item.append(top);
          if (exec.error) item.append(makeNode("small", "aflow-exec-error", exec.error));
          if (!failedBeforeStart(exec) && exec.planState?.verdicts && Object.keys(exec.planState.verdicts).length) {
            const chips = makeNode("div", "aflow-exec-verdicts");
            for (const [pid, v] of Object.entries(exec.planState.verdicts)) {
              const pName = row.plan?.phases?.find(p => p.id === pid)?.name ?? pid;
              chips.append(phaseHistoryChip(pName, v));
            }
            item.append(chips);
          }
          if (btns.childNodes.length) item.append(btns);
          item.addEventListener("click", () => { selectedExecId = exec.requestId; renderDrawer(row); drawer.scrollTop = 0; });
          execList.append(item);
        }
        execSection.append(execList);
      }
      drawer.append(execSection);
    }
  }

  function renderLanes() {
    if (!currentRows.length) {
      lanes.replaceChildren(makeNode("p", "relay-empty", "No matching automations. Select Workers to clear the status filter."));
      return;
    }
    lanes.replaceChildren(...currentRows.map(renderLane));
  }

  return {
    element: root,
    selectRow,
    render(rows) {
      currentRows = rows;
      renderLanes();
      if (selectedId) {
        const found = rows.find(r => r.id === selectedId);
        if (found) renderDrawer(found);
        else { selectedId = null; drawer.hidden = true; }
      }
    },
  };
}
