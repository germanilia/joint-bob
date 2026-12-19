import { api } from "./api.js";
import { state } from "./state.js";

const dialog = document.getElementById("organizeRulesDialog");
const form = document.getElementById("organizeRulesForm");
const project = document.getElementById("organizeRulesProject");
const days = document.getElementById("organizeRulesDays");
const scanButton = document.getElementById("organizeRulesScan");
const status = document.getElementById("organizeRulesStatus");
const reportList = document.getElementById("organizeRulesReport");
const allRules = document.getElementById("organizeRulesAll");
const rulesList = document.getElementById("organizeRulesList");
const daysKey = "joint-bob-rule-inactivity-days";
let rules = [];
let report = null;
let operation = null;

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function button(label, action, primary = false) {
  const item = node("button", label, primary ? "primary" : "ghost");
  item.type = "button";
  item.disabled = Boolean(operation);
  item.addEventListener("click", action);
  return item;
}

function sameRule(left, right) {
  return left.subject === right.subject && left.id === right.id;
}

function formatRule(rule) {
  const meta = [rule.subject];
  if (rule.pinned) meta.push("Pinned");
  if (rule.lastUsed) {
    meta.push(`Last observed use ${new Date(rule.lastUsed).toLocaleDateString()}`);
    if (rule.useConversation) meta.push(rule.useConversation);
  }
  else if (rule.usageUnclear) meta.push("Use unclear");
  else if (report) meta.push("No use observed");
  const block = node("div");
  block.append(node("div", meta.join(" · "), "learning-rule-meta"), node("p", rule.text));
  return block;
}

function ruleCard(rule) {
  const card = node("article", "", "learning-rule");
  const actions = node("div", "", "learning-toolbar");
  const pin = button(rule.pinned ? "Unpin" : "Pin", () => {
    const pinned = !rule.pinned;
    void act(pinned ? "Pinning rule…" : "Unpinning rule…", async (base, signal) => {
      await post(base + "/rules/pin", { subject: rule.subject, ruleId: rule.id, pinned }, signal);
      rule.pinned = pinned;
      if (pinned && report) report.changes = report.changes.filter(change => !sameRule(change.rule, rule));
      return pinned ? "Rule pinned." : "Rule unpinned. Scan again to update suggestions.";
    });
  });
  pin.setAttribute("aria-pressed", String(Boolean(rule.pinned)));
  actions.append(pin);
  card.append(formatRule(rule), actions);
  return card;
}

function changeCard(change) {
  const rule = rules.find(item => sameRule(item, change.rule));
  const card = node("article", "", "learning-rule");
  card.append(node("strong", change.target ? "Merge duplicate" : "Remove inactive rule"), formatRule(rule));
  if (change.target) {
    const target = rules.find(item => sameRule(item, change.target));
    card.append(node("strong", "Keep this rule"), formatRule(target));
  }
  const actions = node("div", "", "learning-toolbar");
  actions.append(
    button(change.target ? "Approve merge" : "Approve removal", () => {
      void act("Applying approved change…", async (base, signal) => {
        await post(`${base}/scan/${report.id}/approve`, { changeId: change.id }, signal);
        rules = rules.filter(item => !sameRule(item, change.rule));
        report.changes = report.changes.filter(item => item.id !== change.id);
        return change.target ? "Rules merged." : "Rule removed.";
      });
    }, true),
    button(change.target ? "Keep both" : "Keep rule", () => {
      report.changes = report.changes.filter(item => item.id !== change.id);
      render();
    }),
  );
  card.append(actions);
  return card;
}

function render() {
  project.disabled = Boolean(operation);
  days.disabled = Boolean(operation);
  scanButton.disabled = Boolean(operation) || !project.value;
  rulesList.replaceChildren(...rules.map(ruleCard));
  allRules.hidden = !rules.length;
  reportList.replaceChildren();
  if (!report) return;
  const count = report.reviewed === 1 ? "1 conversation" : `${report.reviewed} conversations`;
  reportList.append(node("p", `Reviewed ${count} using a ${report.days}-day inactivity window.`));
  if (!report.historyComplete && rules.length) reportList.append(node("p", "Available history did not cover the full window. Inactivity suggestions require a complete review."));
  reportList.append(...(report.changes.length ? report.changes.map(changeCard) : [node("p", "No changes pending.")]));
}

async function act(message, action) {
  if (operation || !project.value) return;
  const controller = new AbortController();
  operation = controller;
  status.textContent = message;
  render();
  try {
    const result = await action(`/api/projects/${encodeURIComponent(project.value)}/knowledge`, controller.signal);
    if (!controller.signal.aborted) status.textContent = result;
  } catch (error) {
    if (!controller.signal.aborted) status.textContent = error.message;
  } finally {
    if (operation === controller) {
      operation = null;
      render();
    }
  }
}

function post(path, data, signal) {
  return api(path, { method: "POST", body: JSON.stringify(data), signal });
}

function scan(loadFirst = false) {
  const inactivityDays = days.valueAsNumber;
  if (!form.reportValidity()) return;
  try { localStorage.setItem(daysKey, String(inactivityDays)); } catch { /* The field still works without browser storage. */ }
  report = null;
  void act("Reviewing project rules and available conversations…", async (base, signal) => {
    if (loadFirst) await fetchRules(base, signal);
    const result = await post(base + "/scan", { days: inactivityDays }, signal);
    if (signal.aborted) return "";
    report = result;
    rules = result.rules;
    return "Scan complete.";
  });
}

async function fetchRules(base, signal) {
  const { subjects } = await api(base, { signal });
  if (signal.aborted) return;
  rules = subjects.flatMap(subject => subject.rules.map(rule => ({ ...rule, subject: subject.slug })));
}

function loadRules() {
  report = null;
  rules = [];
  status.textContent = "";
  render();
  void act("Loading rules…", async (base, signal) => {
    await fetchRules(base, signal);
    return rules.length ? "" : "This project has no rules.";
  });
}

for (const trigger of document.querySelectorAll("[data-organize-rules-open]")) {
  trigger.addEventListener("click", () => {
    const active = state.projects.find(item => item.id === state.activeProjectId);
    project.replaceChildren(new Option("Select a project", ""), ...state.projects.map(item => new Option(item.name, item.id)));
    project.value = active?.id ?? "";
    try {
      const saved = localStorage.getItem(daysKey);
      if (saved) days.value = saved;
      if (!days.validity.valid) days.value = days.defaultValue;
    } catch { /* Leave the default in place. */ }
    status.textContent = "";
    render();
    dialog.showModal();
    if (active) scan(true);
  });
}

project.addEventListener("change", loadRules);
form.addEventListener("submit", event => {
  event.preventDefault();
  scan();
});
dialog.addEventListener("close", () => {
  operation?.abort();
  operation = null;
  report = null;
  rules = [];
});
