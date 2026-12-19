import { api } from "./api.js";
import { state } from "./state.js";

const dialog = document.getElementById("organizeRulesDialog");
const form = document.getElementById("organizeRulesForm");
const project = document.getElementById("organizeRulesProject");
const days = document.getElementById("organizeRulesDays");
const scanButton = document.getElementById("organizeRulesScan");
const indexButton = document.getElementById("organizeRulesIndex");
const guideButton = document.getElementById("organizeRulesGuide");
const status = document.getElementById("organizeRulesStatus");
const content = document.getElementById("organizeRulesContent");
const daysKey = "joint-bob-rule-inactivity-days";

let index = null;
let topic = null;
let report = null;
let page = "index";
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
  const evidence = report?.rules.find(item => sameRule(item, rule));
  const meta = [rule.subject];
  if (rule.pinned) meta.push("Pinned");
  if (evidence?.lastUsed) {
    meta.push(`Last observed use ${new Date(evidence.lastUsed).toLocaleDateString()}`);
    if (evidence.useConversation) meta.push(evidence.useConversation);
  } else if (evidence?.usageUnclear) meta.push("Use unclear");
  else if (evidence) meta.push("No use observed");
  const block = node("div");
  block.append(node("div", meta.join(" · "), "learning-rule-meta"), node("p", rule.text));
  return block;
}

function pinButton(rule, subject = rule.subject) {
  const pin = button(rule.pinned ? "Unpin" : "Pin", () => {
    const pinned = !rule.pinned;
    void act(pinned ? "Pinning rule…" : "Unpinning rule…", async (base, signal) => {
      await post(base + "/rules/pin", { subject, ruleId: rule.id, pinned }, signal);
      if (signal.aborted) return "";
      rule.pinned = pinned;
      if (pinned && report) report.changes = report.changes.filter(change => !sameRule(change.rule, { id: rule.id, subject }));
      return pinned ? "Rule pinned." : "Rule unpinned. Scan again to update suggestions.";
    });
  });
  pin.setAttribute("aria-pressed", String(Boolean(rule.pinned)));
  return pin;
}

function renderIndex() {
  if (!index) return;
  const list = node("ul");
  for (const entry of index.topics) {
    const row = node("li");
    row.append(button(entry.slug, () => openTopic(entry.slug)),
      node("span", [entry.description, `${entry.count} ${entry.count === 1 ? "rule" : "rules"}`].filter(Boolean).join(" · "), "learning-rule-meta"));
    list.append(row);
  }
  content.append(index.topics.length ? list : node("p", "This project has no knowledge topics yet."));
  if (!index.guideLinked) content.append(button("Link index in AGENTS.md", () => {
    void act("Updating the index and AGENTS.md…", async (base, signal) => {
      const result = await post(base + "/index", {}, signal);
      if (signal.aborted) return "";
      index = result;
      return result.guideLinked ? "Index linked in AGENTS.md." : "AGENTS.md points outside this project.";
    });
  }));
}

function renderTopic() {
  if (!topic) return;
  content.append(node("h3", topic.slug), node("p", topic.description));
  for (const rule of topic.rules) {
    const card = node("article", "", "learning-rule");
    card.append(formatRule({ ...rule, subject: topic.slug }));
    if (rule.evidence) card.append(node("p", rule.evidence, "learning-rule-meta"));
    const actions = node("div", "", "learning-toolbar");
    actions.append(pinButton(rule, topic.slug));
    if (!rule.pinned) actions.append(button("Remove rule", () => removeTopicRule(rule)));
    card.append(actions);
    content.append(card);
  }
  if (topic.links.length) {
    const links = node("div", "", "learning-toolbar");
    links.append(node("span", "Related topics"), ...topic.links.map(slug => button(slug, () => openTopic(slug))));
    content.append(links);
  }
}

function removeTopicRule(rule) {
  const subject = topic.slug;
  void act("Removing rule…", async (base, signal) => {
    const result = await post(base + "/rules/remove", { scope: "project", subject, ruleId: rule.id }, signal);
    if (signal.aborted) return "";
    topic.rules = topic.rules.filter(item => item.id !== rule.id);
    if (report) report.changes = report.changes.filter(change => ![change.rule, change.target].some(item => item?.id === rule.id && item.subject === subject));
    if (!topic.rules.length) {
      index = { topics: result.subjects.map(({ slug, description, rules }) => ({ slug, description, count: rules.length })), guideLinked: Boolean(index?.guideLinked) };
      page = "index";
    }
    return "Rule removed.";
  });
}

function changeCard(change) {
  const card = node("article", "", "learning-rule");
  card.append(node("strong", change.target ? "Merge duplicate" : "Remove inactive rule"), formatRule(change.rule));
  if (change.target) card.append(node("strong", "Keep this rule"), formatRule(change.target));
  const actions = node("div", "", "learning-toolbar");
  actions.append(
    button(change.target ? "Approve merge" : "Approve removal", () => {
      void act("Applying approved change…", async (base, signal) => {
        await post(`${base}/scan/${report.id}/approve`, { changeId: change.id }, signal);
        if (signal.aborted) return "";
        report.changes = report.changes.filter(item => item.id !== change.id);
        return change.target ? "Rules merged." : "Rule removed.";
      });
    }, true),
    pinButton(change.rule),
    button(change.target ? "Keep both" : "Keep rule", () => {
      report.changes = report.changes.filter(item => item.id !== change.id);
      render();
    }),
  );
  card.append(actions);
  return card;
}

function renderReport() {
  if (!report) return;
  const count = report.reviewed === 1 ? "1 conversation" : `${report.reviewed} conversations`;
  content.append(node("p", `Reviewed ${count} using a ${report.days}-day inactivity window.`));
  if (!report.historyComplete && report.rules.length) content.append(node("p", "Available history did not cover the full window. Inactivity suggestions require a complete review."));
  content.append(...(report.changes.length ? report.changes.map(changeCard) : [node("p", "No changes pending.")]));
}

function render() {
  project.disabled = Boolean(operation);
  days.disabled = Boolean(operation);
  scanButton.disabled = Boolean(operation) || !project.value;
  indexButton.disabled = Boolean(operation) || !project.value || page === "index";
  guideButton.disabled = Boolean(operation) || !index?.guideLinked;
  content.replaceChildren();
  if (page === "index") renderIndex();
  else if (page === "topic") renderTopic();
  else renderReport();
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

function openIndex() {
  page = "index";
  index = null;
  topic = null;
  render();
  void act("Loading the knowledge index…", async (base, signal) => {
    const result = await api(base + "/index", { signal });
    if (!signal.aborted) index = result;
    return "";
  });
}

function openTopic(slug) {
  page = "topic";
  topic = null;
  void act("Loading topic…", async (base, signal) => {
    const result = await api(`${base}/topics/${encodeURIComponent(slug)}`, { signal });
    if (!signal.aborted) topic = result;
    return "";
  });
}

function scan() {
  const inactivityDays = days.valueAsNumber;
  if (!form.reportValidity()) return;
  try { localStorage.setItem(daysKey, String(inactivityDays)); } catch { /* The field still works without browser storage. */ }
  page = "report";
  report = null;
  void act("Reviewing project rules and available conversations…", async (base, signal) => {
    const result = await post(base + "/scan", { days: inactivityDays }, signal);
    if (!signal.aborted) report = result;
    return "Scan complete.";
  });
}

export function openProjectKnowledge(projectId = state.activeProjectId) {
  project.replaceChildren(new Option("Select a project", ""), ...state.projects.map(item => new Option(item.name, item.id)));
  project.value = state.projects.some(item => item.id === projectId) ? projectId : "";
  try {
    const saved = localStorage.getItem(daysKey);
    if (saved) days.value = saved;
    if (!days.validity.valid) days.value = days.defaultValue;
  } catch { /* Leave the default in place. */ }
  status.textContent = "";
  dialog.showModal();
  openIndex();
}

for (const trigger of document.querySelectorAll("[data-organize-rules-open]")) {
  trigger.addEventListener("click", () => {
    const menu = trigger.closest("[popover]");
    if (menu?.matches(":popover-open")) menu.hidePopover();
    openProjectKnowledge();
  });
}
project.addEventListener("change", () => {
  report = null;
  status.textContent = "";
  openIndex();
});
indexButton.addEventListener("click", openIndex);
guideButton.addEventListener("click", () => {
  const contentUrl = `/api/projects/${encodeURIComponent(project.value)}/instructions/content`;
  dialog.close();
  document.dispatchEvent(new CustomEvent("open-instructions-editor", { detail: { title: "AGENTS.md", contentUrl } }));
});
form.addEventListener("submit", event => {
  event.preventDefault();
  scan();
});
dialog.addEventListener("close", () => {
  operation?.abort();
  operation = null;
  topic = null;
  index = null;
  report = null;
});
