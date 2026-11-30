import { api } from "./api.js";
import { confirmAction } from "./shell.js";

const $ = (name) => document.getElementById(`learning${name}`);
const panel = document.querySelector("#settingsPanel-learning");
const scopes = panel.querySelectorAll("[data-learning-scope]");
let data, routing, configureRouting, editing;
let scope = "general", clusterId, projectId, rules = [];
let renderId = 0;

const only = (tag, text, className) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(text, id, action, style = "ghost") {
  const node = only("button", text, style);
  node.type = "button";
  node.dataset.testid = `learning-${id}`;
  node.addEventListener("click", action);
  return node;
}
function choices(select, items, selected) {
  select.replaceChildren(...items.map(({ id, name }) => new Option(name, id)));
  if (items.some(({ id }) => id === selected)) select.value = selected;
  return select.value;
}
function status(text, error = false) {
  $("Status").textContent = text;
  $("Status").classList.toggle("error", error);
}
async function handle(work) {
  status("");
  try { await work(); }
  catch (error) { status(error.message, true); }
}
const selectedCluster = () => data.clusters.find(({ id }) => id === clusterId);
const projects = () => selectedCluster()?.projects ?? data.projects;
const selectedProject = () => projects().find(({ id }) => id === projectId);
const clusterQuery = () => clusterId ? `?${new URLSearchParams({ clusterId })}` : "";
function location() {
  if (scope === "general") return { scope, clusterId: clusterId || null };
  if (scope === "project") return { scope, projectId };
  return { scope, clusterId: clusterId || null };
}
const canEdit = () => scope === "general" ? data.canManage : scope === "project" && selectedProject()?.editable;

function counter(value, label) {
  const card = only("div", "", "learning-metric");
  card.append(only("strong", value), only("span", label));
  return card;
}
function paintOverview() {
  const group = selectedCluster();
  const general = data.lessons.filter((lesson) => lesson.clusterId === (clusterId || null));
  const own = general.filter(({ contributor }) => contributor === data.local.id).length;
  const toggle = only("div", "", "learning-metric learning-toggle");
  if (data.canManage) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = data.contributes;
    input.dataset.testid = "learning-contributes";
    const label = only("label", "");
    label.append(input, "Contribute to learning");
    input.addEventListener("change", () => {
      input.disabled = true;
      void handle(async () => {
        try { data.contributes = (await api("/api/learning/settings", { method: "PUT", body: JSON.stringify({ contributes: input.checked }) })).contributes; }
        finally { input.checked = data.contributes; input.disabled = false; }
      });
    });
    toggle.append(label);
  } else toggle.append(only("strong", data.contributes ? "Contributing" : "Not contributing"));
  toggle.append(only("span", "Off stops reviews here. This node still applies shared lessons."));
  $("Summary").replaceChildren(counter(data.local.name, "This node"), counter(general.length, "General lessons in scope"), counter(own, "Contributed here"), toggle);
  $("ClusterProjects").replaceChildren(only("strong", group ? `Projects in ${group.name}` : "Projects visible on this node"),
    only("p", (group?.projects ?? data.projects).map(({ name }) => name).join(" · ") || "No shared projects."));
}

export async function loadLearning(openRouting) {
  configureRouting = openRouting;
  await handle(async () => {
    status("Loading learning…");
    data = await api("/api/learning");
    clusterId = choices($("Cluster"), [...data.clusters, { id: "", name: "This node only" }], clusterId);
    choices($("Harness"), data.harnesses.map(({ id, label }) => ({ id, name: label })), $("Harness").value);
    $("Content").hidden = false;
    await render();
    status("");
  });
}

function hideEditor() {
  $("Editor").hidden = true;
  editing = null;
}
function showEditor(rule = null) {
  editing = rule;
  $("SubjectLabel").hidden = $("EvidenceLabel").hidden = Boolean(rule);
  $("Text").value = rule?.text ?? "";
  $("Subject").value = "";
  $("Evidence").value = "";
  $("Editor").hidden = false;
  $(rule ? "Text" : "Subject").focus();
}
function source(rule) {
  if (rule.shipped) return "Shipped with Joint Bob";
  if (scope === "project") return rule.added || "Project rule";
  if (rule.contributor === data.local.id) return "Contributed by this node";
  const name = selectedCluster()?.members.find(({ nodeId }) => nodeId === rule.contributor)?.name;
  return name ? `From ${name}` : "From another node";
}
function ruleCard(rule) {
  const card = only("article", "", "learning-rule");
  card.append(only("div", `${rule.subject} · ${source(rule)}`, "learning-rule-meta"), only("p", rule.text));
  if (rule.evidence) card.append(only("small", rule.evidence));
  if (!rule.shipped && canEdit()) {
    const actions = only("div", "", "learning-toolbar");
    actions.append(button("Edit", "edit", () => showEditor(rule)), button("Remove", "remove", async () => {
      if (await confirmAction({ title: "Remove this lesson?", message: rule.text, confirmLabel: "Remove", destructive: true })) void handle(() => saveRule(rule, null));
    }));
    card.append(actions);
  }
  return card;
}
const flatten = (subjects) => subjects.flatMap(({ slug, rules }) => rules.map((rule) => ({ ...rule, subject: slug })));

async function render() {
  const id = ++renderId;
  hideEditor();
  rules = [];
  paintOverview();
  for (const tab of scopes) tab.setAttribute("aria-pressed", String(tab.dataset.learningScope === scope));
  $("ListToolbar").hidden = scope === "routing";
  $("ProjectLabel").hidden = scope !== "project";
  $("New").hidden = true;
  $("Ask").disabled = true;
  $("List").replaceChildren();
  if (scope === "routing") {
    $("List").append(only("p", "Loading routing decisions…", "learning-empty"));
    const result = await api(`/api/learning/routing${clusterQuery()}`);
    if (id === renderId) { routing = result; paintRouting(); }
    return;
  }
  if (scope === "general") {
    rules = data.lessons.filter((lesson) => lesson.clusterId === (clusterId || null));
    rules.push(...flatten(data.shipped).map((rule) => ({ ...rule, shipped: true })));
  } else {
    projectId = choices($("Project"), projects(), projectId);
    $("Project").disabled = !projectId;
    if (projectId) {
      $("List").append(only("p", "Loading project lessons…", "learning-empty"));
      const { subjects } = await api(`/api/learning/projects/${encodeURIComponent(projectId)}`);
      if (id !== renderId) return;
      rules = flatten(subjects);
    }
  }
  $("Ask").disabled = scope === "project" && !projectId;
  $("New").hidden = !canEdit();
  $("List").replaceChildren(...(rules.length ? rules.map(ruleCard) : [only("p", "No lessons in this scope yet.", "learning-empty")]));
}

function paintRouting() {
  const { active, selectedId, options, defaultsReviewedAt, decisions } = routing;
  const card = only("div", "", "learning-rule");
  const select = document.createElement("select");
  select.dataset.testid = "learning-routing-config";
  const label = only("label", "Configuration used here");
  label.append(select);
  choices(select, options, selectedId);
  select.addEventListener("change", () => {
    select.disabled = true;
    void handle(async () => {
      try { await selectRouting(select.value); }
      finally { select.value = routing.selectedId; select.disabled = false; }
    });
  });
  const description = active ? `Revision ${active.revision}. Classifier: ${active.policy.classifierId}.` : "Automatic routing is inactive. Conversations keep their selected model.";
  card.append(label, only("p", description), only("p", `Shipped defaults reviewed ${defaultsReviewedAt}.`), button("Edit configurations in Classifiers", "routing-settings", configureRouting));
  const summary = Object.entries(active?.policy.harnesses ?? {}).map(([harness, { levels }]) => {
    const row = only("div", "", "learning-route");
    row.append(only("strong", harness));
    for (const [level, choice] of Object.entries(levels)) if (choice) row.append(only("span", `${level} · ${choice.modelId}`));
    return row;
  });
  const evidence = only("div", "", "learning-rule");
  evidence.append(only("strong", "Recent routing decisions"));
  if (!decisions.length) evidence.append(only("p", "No routing decisions recorded for these projects in the last 7 days."));
  for (const decision of decisions) {
    const project = projects().find(({ id }) => id === decision.projectId);
    const model = decision.modelId ?? decision.status;
    evidence.append(only("p", `${project?.name ?? "Project"} · ${decision.engine} · ${model}${decision.level ? ` · difficulty ${decision.level}` : ""}`));
    evidence.append(only("small", [new Date(decision.occurredAt).toLocaleString(), decision.reason, decision.outcome].filter(Boolean).join(" · ")));
  }
  $("List").replaceChildren(card, ...summary, evidence);
  $("Ask").disabled = false;
}

async function selectRouting(configId) {
  await api("/api/routing-configs/selection", { method: "PUT", body: JSON.stringify({ configId }) });
  await loadLearning(configureRouting);
  status("Routing selection saved.");
}
async function saveRule(rule, text, target = location()) {
  const body = !rule ? { ...target, subject: $("Subject").value, evidence: $("Evidence").value, text }
    : target.scope === "general" ? { ...target, id: rule.id, updatedAt: rule.updatedAt, text }
    : { ...target, id: rule.id, subject: rule.subject, revision: rule.revision, text };
  const save = $("Save");
  save.disabled = true;
  try {
    await api("/api/learning/lessons", { method: rule ? "PUT" : "POST", body: JSON.stringify(body) });
    await loadLearning(configureRouting);
    status(text === null ? "Lesson removed." : "Lesson saved.");
  } finally { save.disabled = false; }
}

function proposedChange(change, target, snapshot) {
  if (!change) return;
  const box = only("div", "", "learning-proposal");
  box.append(only("strong", "Proposed change"));
  let apply;
  if (target.scope === "routing" && change.action === "select-routing") {
    const option = routing.options.find(({ id }) => id === change.id);
    if (!option) return;
    box.append(only("p", `Use ${option.name}`));
    apply = () => selectRouting(change.id);
  } else if (target.scope !== "routing" && canEdit()) {
    if (change.action === "add") {
      box.append(only("p", `${change.subject}: ${change.text}`), only("small", change.evidence));
      apply = async () => {
        const { subject, text, evidence } = change;
        await api("/api/learning/lessons", { method: "POST", body: JSON.stringify({ ...target, subject, text, evidence }) });
        await loadLearning(configureRouting);
      };
    } else if (change.action === "edit" || change.action === "remove") {
      const rule = snapshot.find(({ id, shipped }) => id === change.id && !shipped);
      if (!rule) return;
      box.append(only("p", `Before: ${rule.text}`), only("p", change.action === "edit" ? `After: ${change.text}` : "Remove this lesson"));
      apply = () => saveRule(rule, change.action === "edit" ? change.text : null, target);
    }
  }
  if (!apply) return;
  box.append(button("Apply change", "apply", (event) => {
    event.currentTarget.disabled = true;
    void handle(async () => { try { await apply(); box.remove(); } finally { event.target.disabled = false; } });
  }, "primary"));
  $("Answer").append(box);
}

async function ask() {
  const question = $("Question").value.trim();
  if (!question) { $("Question").focus(); return; }
  const askAt = renderId;
  const target = location();
  const snapshot = rules;
  $("Ask").disabled = true;
  $("Answer").textContent = "Waiting for the selected harness…";
  try {
    const { answer, change, modelId } = await api("/api/learning/ask", { method: "POST", body: JSON.stringify({ location: target, harnessId: $("Harness").value, question }) });
    if (askAt !== renderId) return;
    $("Answer").replaceChildren(only("p", answer), only("small", modelId));
    proposedChange(change, target, snapshot);
  } catch (error) {
    if (askAt === renderId) $("Answer").textContent = error.message;
  } finally { if (askAt === renderId) $("Ask").disabled = false; }
}

function changeScope() {
  $("Answer").replaceChildren();
  void handle(render);
}
for (const tab of scopes) tab.addEventListener("click", () => { scope = tab.dataset.learningScope; changeScope(); });
$("Cluster").addEventListener("change", () => { clusterId = $("Cluster").value; changeScope(); });
$("Project").addEventListener("change", () => { projectId = $("Project").value; changeScope(); });
$("Refresh").addEventListener("click", () => { $("Answer").replaceChildren(); void loadLearning(configureRouting); });
$("New").addEventListener("click", () => showEditor());
$("Cancel").addEventListener("click", hideEditor);
$("Save").addEventListener("click", () => void handle(() => saveRule(editing, $("Text").value)));
$("Ask").addEventListener("click", () => void ask());
