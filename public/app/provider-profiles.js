import { api } from "./api.js";
import { codexLoginControls } from "./codex-login.js";
import { isNodeAdmin } from "./node-admin.js";
import { state } from "./state.js";
import { createPiProfileProviderEditor } from "./pi-profile-providers.js";
import { createSearchableSelect } from "./searchable-select.js";
import { brandIcon, menuIcon } from "./icons.js";
import { confirmAction, toast } from "./shell.js";

const PROVIDERS = [
  { id: "claude", name: "Claude", via: "Claude subscription", brand: "claude", note: "Claude subscriptions. Check status to verify the sign-in on this node." },
  { id: "openai-codex", name: "ChatGPT via Pi", via: "ChatGPT subscription via Pi", brand: "openai", note: "These ChatGPT profiles run through Pi. They do not sign in the OpenAI Codex engine." },
  { id: "pi", name: "Pi", via: "Multiple providers · API keys and OAuth", brand: "pi", note: "API keys and OAuth sign-ins for any provider Pi supports. Connect them under Manage providers." },
  { id: "kiro", name: "Kiro", via: "API key or AWS IAM Identity Center", brand: "kiro", note: "Kiro accounts that sign in with an API key or AWS IAM Identity Center. Their sign-ins stay on this node. Profiles can join connection pools and be shared for automation." },
  { id: "antigravity", name: "Google Antigravity", via: "Google Antigravity CLI", brand: "antigravity", note: "Google accounts with a separate native CLI sign-in for each profile on this node. Profiles stay private and can join connection pools." },
];
const POOL_PROVIDERS = PROVIDERS;
const POOL_HARNESSES = [{ id: "claude", name: "Claude" }, { id: "pi", name: "Pi" }];
const SCOPES = [
  { id: "workspace", label: "Workspace", icon: "folder" },
  { id: "cluster", label: "Cluster", icon: "share" },
  { id: "project", label: "Project", icon: "folder" },
  { id: "conversation", label: "Conversation", icon: "chat" },
];
/** A pool needs no provider, so a pool assignment can also cover everything at once. */
const POOL_SCOPES = [{ id: "default", label: "Default", icon: "folder" }, ...SCOPES];
const HISTORY_WARNING = "The next turn may send conversation history under a different provider account. Running turns keep their current account.";

let root;
/** `relayRules`: pools relays set for their whole groups, which win over these choices. `scopeClusters`: what a cluster choice can name, relay groups included. */
let profiles = [], pools = [], selections = [], projects = [], workspaces = [], relayRules = [], scopeClusters = [], modelCatalog = [];
let modelCatalogError = "";
let modelCatalogLoad;
let conversationDefaultProvider = "claude";
let simulationModelChoice = "configured-default";
const simulationUnavailable = new Map();
const profileStatuses = new Map();
const claudeReadinessNotices = new Map();
/** Which tab is open, which provider each provider tab bar shows, and what the Pools tab shows. */
let view = "profiles";
/** Empty until the first load picks the first provider that has profiles. */
let profileProvider = "", assignmentProvider = "";
let poolMode = "list", testedPoolId = "";
let poolEditor = emptyPoolEditor();
/** The exception or pool assignment being added on the Assignments tab: its scope, and `pool` for a pool, while the form is open. */
let exceptionDraft = null;
let loginPolls = 0;
const conversationTitles = new Map();
const sections = {};
let loginTimer;

const providerOf = (id) => PROVIDERS.find((item) => item.id === id);
const ownProfiles = (provider) => profiles.filter((item) => item.provider === provider);
const profileNamed = (id) => profiles.find((item) => item.id === id);
const poolNamed = (id) => pools.find((item) => item.id === id);
const selectionValue = (entry) => entry?.poolId ? `pool:${entry.poolId}` : entry?.machine ? "machine" : entry?.profileId ? `profile:${entry.profileId}` : null;
const saved = (provider, scope, scopeId) => selectionValue(selections.find((item) => item.provider === provider && item.scope === scope && item.scopeId === scopeId));

function el(tag, { text, testid, className } = {}) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (testid) item.dataset.testid = testid;
  if (className) item.className = className;
  return item;
}
function actionButton(text, testid, action, { icon, className = "ghost profile-action" } = {}) {
  const item = el("button", { testid, className }); item.type = "button";
  if (icon) item.append(menuIcon(icon));
  item.append(text);
  item.addEventListener("click", () => { item.disabled = true; Promise.resolve().then(action).catch((error) => toast.error(error.message)).finally(() => { item.disabled = false; }); });
  return item;
}
/** Without a value the first option stays selected. */
function select(testid, options, value) {
  const item = el("select", { testid });
  item.replaceChildren(...options.map(([optionValue, label]) => new Option(label, optionValue)));
  if (value !== undefined) item.value = value;
  return item;
}
function labeled(text, control) { const label = el("label"); label.append(text, control); return label; }
function providerMark(provider) { return brandIcon(providerOf(provider).brand, `profile-brand ${provider}`); }
function sectionHeader(title, hint) {
  const head = el("div", { className: "profile-section-head" });
  head.append(el("h4", { text: title }));
  if (hint) head.append(el("p", { className: "settings-hint", text: hint }));
  return head;
}
const nativeCodex = { id: "codex", name: "OpenAI Codex", brand: "openai" };
const isPiProvider = (id) => id === "pi" || id === "openai-codex";

function providerTabs(selected, onSelect, testPrefix, count, showCodex = false) {
  const piSelected = isPiProvider(selected);
  const engines = PROVIDERS.filter(({ id }) => id !== "openai-codex");
  if (showCodex) engines.splice(2, 0, nativeCodex);
  const tabs = el("div", { className: "settings-subtabs profile-provider-tabs", testid: `${testPrefix}-tabs` });
  tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Engine");
  for (const item of engines) {
    const active = item.id === "pi" ? piSelected : item.id === selected;
    const total = item.id === "pi" ? count("pi") + count("openai-codex") : item.id === "codex" ? undefined : count(item.id);
    tabs.append(providerTab(item, active, testPrefix, total, () => onSelect(active ? selected : item.id)));
  }
  if (!piSelected) return [tabs];
  const piTabs = el("div", { className: "settings-subtabs profile-provider-tabs" });
  piTabs.setAttribute("role", "tablist"); piTabs.setAttribute("aria-label", "Pi connections");
  for (const item of [{ ...providerOf("pi"), name: "Pi profiles" }, providerOf("openai-codex")]) {
    const prefix = item.id === "pi" ? `${testPrefix}-kind` : testPrefix;
    piTabs.append(providerTab(item, item.id === selected, prefix, count(item.id), () => onSelect(item.id)));
  }
  return [tabs, piTabs];
}

function providerTab(item, active, testPrefix, count, selectProvider) {
  const tab = el("button", { className: "settings-subtab", testid: `${testPrefix}-${item.id}` }); tab.type = "button";
  tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(active));
  tab.append(brandIcon(item.brand, `profile-brand ${item.id}`), item.name);
  if (count !== undefined) tab.append(el("span", { className: "profile-tab-count", text: String(count) }));
  tab.addEventListener("click", selectProvider);
  return tab;
}

/** Opening Settings → Connections starts from the saved profiles, pools, and choices. */
export async function loadProviderProfiles() {
  clearTimeout(loginTimer);
  if (!root) {
    root = el("section", { testid: "provider-profiles", className: "engines-card provider-profiles" });
    root.setAttribute("aria-labelledby", "providerProfilesTitle");
    document.querySelector("#settingsPanel-connections").append(root);
  }
  const [body, poolBody, projectBody, workspaceBody, relayRuleBody, scopeClusterBody, settingsBody] = await Promise.all([
    api("/api/provider-profiles"), api("/api/provider-profiles/pools"), api("/api/projects"), api("/api/workspaces"), api("/api/provider-profiles/relay-rules"), api("/api/provider-profiles/clusters"), api("/api/settings"),
  ]);
  profiles = body.profiles; pools = poolBody.pools; selections = body.selections; projects = projectBody.projects; workspaces = workspaceBody.workspaces; relayRules = relayRuleBody.rules; scopeClusters = scopeClusterBody.clusters;
  conversationDefaultProvider = settingsBody.conversationDefaults.pi.provider;
  profileStatuses.clear();
  claudeReadinessNotices.clear();
  if (!profileProvider) profileProvider = assignmentProvider = (PROVIDERS.find(({ id }) => profiles.some((profile) => profile.provider === id)) ?? PROVIDERS[0]).id;
  if (profileProvider === "codex" && !isNodeAdmin()) profileProvider = "pi";
  render();
  prefetchStatuses();
  void loadModelCatalog();
}
/** Pool cards show each member's sign-in, including profiles on another provider tab or page. */
function prefetchStatuses() {
  const shown = new Set(profiles.filter((profile) => profile.provider === profileProvider).map((profile) => profile.id));
  for (const profile of profiles) {
    if (shown.has(profile.id)) continue;
    void fetchStatus(profile).catch((error) => {
      for (const item of sections.pools.querySelectorAll(`[data-pool-status-id="${CSS.escape(profile.id)}"]`)) { item.textContent = "Status unavailable"; item.title = error.message; }
    });
  }
}
async function fetchStatus(profile) {
  const before = claudeReadinessNotices.get(profile.id);
  const body = await api(`/api/provider-profiles/${profile.id}/status`, { method: profile.provider === "claude" ? "POST" : "GET" });
  const notice = claudeReadinessNotices.get(profile.id);
  const current = body.signedIn && notice && notice !== before ? { ...body, ...notice } : body;
  rememberStatus(profile.id, current);
  return current;
}
function rememberStatus(profileId, body) {
  profileStatuses.set(profileId, body);
  const status = statusOf(body);
  for (const item of sections.pools.querySelectorAll(`[data-pool-status-id="${CSS.escape(profileId)}"]`)) {
    item.textContent = status.label;
    item.title = status.detail;
  }
}
document.addEventListener("claude-profile-readiness", ({ detail: { profileId, readiness, message } }) => {
  if (profileNamed(profileId)?.provider !== "claude") return;
  claudeReadinessNotices.set(profileId, { readiness, message });
  const body = { ...profileStatuses.get(profileId), provider: "claude", readiness, message };
  rememberStatus(profileId, body);
  const card = sections.profiles.querySelector(`[data-profile-id="${CSS.escape(profileId)}"]`);
  if (card) showStatus(card.querySelector('[data-testid="provider-profile-status"]'), statusOf(body));
});
function loadModelCatalog() {
  if (modelCatalogLoad) return modelCatalogLoad;
  modelCatalogLoad = Promise.all(POOL_HARNESSES.map(async ({ id, name }) => {
    try {
      const body = await api(`/api/harnesses/${id}/model-options`);
      return body.models.map((model) => ({ ...model, harnessId: id }));
    } catch (error) {
      modelCatalogError += `${name}: ${error.message}. `;
      return [];
    }
  })).then((groups) => { modelCatalog = groups.flat(); })
    .then(() => { if (root && poolMode === "edit") rerender("pools"); });
  return modelCatalogLoad;
}
const builders = { profiles: profilesSection, pools: poolsSection, assignments: assignmentsSection };
const VIEWS = [
  { id: "profiles", label: "Profiles", count: () => profiles.length },
  { id: "pools", label: "Pools", count: () => pools.length },
  { id: "assignments", label: "Assignments", count: () => poolAssignments().length + selections.filter((item) => !item.poolId).length },
];
function render() {
  const header = el("header", { className: "engines-card-header" });
  const icon = el("span", { className: "engines-card-icon", text: "🔌" }); icon.style.setProperty("--tile", "#f59e0b"); icon.setAttribute("aria-hidden", "true");
  const title = el("div", { className: "engines-card-title" });
  const heading = el("h3", { text: "Connections" }); heading.id = "providerProfilesTitle";
  title.append(heading, el("p", { text: "Sign in to your accounts under Profiles, group them for failover under Pools, and choose which one each conversation uses under Assignments." }));
  const synced = el("span", { className: "profile-badge synced", text: "Synced with your twins" }); synced.prepend(menuIcon("transfer"));
  header.append(icon, title, synced);
  const about = el("p", { className: "settings-hint", text: "A sign-in stays on the machine where you signed in and never goes through the relay. Subscription profiles on a twin can borrow short-lived tokens from that machine; Kiro and Antigravity credentials never relay or borrow. Sign in locally on each machine that runs turns. A profile shared for automation stays yours to use as well." });
  for (const name of Object.keys(builders)) sections[name] = builders[name]();
  sections.header = header; sections.about = about;
  showView();
}
/** Switching tabs moves the built sections; it does not refetch or rebuild them. */
function showView() {
  const panel = el("div", { testid: "provider-profiles-panel", className: "profile-view" });
  panel.setAttribute("role", "tabpanel");
  panel.append(sections[view]);
  root.replaceChildren(sections.header, sections.about, viewTabs(), panel);
}
function viewTabs() {
  const tabs = el("div", { className: "settings-subtabs profile-view-tabs", testid: "provider-profiles-tabs" });
  tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Connection sections");
  for (const item of VIEWS) {
    const tab = el("button", { className: "settings-subtab", testid: `provider-profiles-tab-${item.id}` }); tab.type = "button";
    tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(item.id === view));
    tab.append(item.label, el("span", { className: "profile-tab-count", text: String(item.count()) }));
    tab.addEventListener("click", () => { view = item.id; showView(); });
    tabs.append(tab);
  }
  return tabs;
}
function rerender(name) {
  const next = builders[name]();
  sections[name].replaceWith(next); sections[name] = next;
}

function profilesSection() {
  const section = el("section", { testid: "provider-profile-section", className: "profile-section" });
  const own = profiles.filter((profile) => profile.provider === profileProvider);
  const tabs = providerTabs(profileProvider, (id) => { profileProvider = id; rerender("profiles"); }, "provider-profile-provider",
    (id) => ownProfiles(id).length, isNodeAdmin());
  section.append(...tabs);
  if (profileProvider === "codex") {
    const controls = codexLoginControls(state.harnesses.find(({ id }) => id === "codex")?.ready, refreshHarnessAvailability);
    section.append(controls);
    void refreshHarnessAvailability().then(() => controls.setReady(state.harnesses.find(({ id }) => id === "codex")?.ready), (error) => toast.error(error.message));
    return section;
  }
  const list = el("div", { testid: "provider-profile-list", className: "profile-grid" });
  list.append(...own.map(profileCard));
  if (!own.length) list.append(el("p", { className: "profile-empty", text: `No ${providerOf(profileProvider).name} profiles yet. Add one above, then sign in.` }));
  section.append(el("p", { className: "settings-hint", text: providerOf(profileProvider).note }), addProfileForm(profileProvider), list);
  return section;
}
function addProfileForm(provider) {
  const form = el("div", { testid: "provider-profile-add-form", className: "profile-add" });
  const name = el("input", { testid: "provider-profile-label" }); name.maxLength = 80; name.placeholder = `${providerOf(provider).name} profile name, e.g. Work account`; name.setAttribute("aria-label", "Profile name");
  const kiro = provider === "kiro" ? kiroFields() : null;
  const add = actionButton("Add profile", "provider-profile-add", async () => {
    if (!name.value.trim()) { name.focus(); toast("Enter a profile name first.", 4000, "warning"); return; }
    await api("/api/provider-profiles", { method: "POST", body: JSON.stringify({ provider, label: name.value, ...(kiro ? { kiro: kiro.value() } : {}) }) });
    await loadProviderProfiles();
  }, { icon: "plus", className: "primary profile-action" });
  form.append(name, ...(kiro ? kiro.fields : []), add);
  return form;
}
function kiroFields() {
  const method = select("kiro-profile-method", [["identity-center", "AWS IAM Identity Center"], ["api-key", "API key"]]); method.setAttribute("aria-label", "Kiro sign-in method");
  const url = el("input", { testid: "kiro-profile-start-url" }); url.type = "url"; url.placeholder = "https://your-organization.awsapps.com/start"; url.setAttribute("aria-label", "IAM Identity Center start URL");
  const region = el("input", { testid: "kiro-profile-region" }); region.placeholder = "AWS region, e.g. us-east-1"; region.setAttribute("aria-label", "AWS region");
  const apiKey = () => method.value === "api-key";
  const showMethod = () => { url.hidden = region.hidden = apiKey(); };
  method.addEventListener("change", showMethod); showMethod();
  const value = () => {
    if (apiKey()) return { apiKey: true };
    if (!url.value.trim() || !region.value.trim()) throw new Error("Enter the IAM Identity Center start URL and AWS region");
    return { startUrl: url.value.trim(), region: region.value.trim() };
  };
  return { fields: [method, url, region], value };
}
async function refreshHarnessAvailability() {
  const { loadHarnesses } = await import("./chat-controls.js");
  await loadHarnesses();
}

function profileStatusLabel(profileId) { return profileStatuses.has(profileId) ? statusOf(profileStatuses.get(profileId)).label : "Checking status…"; }
function poolMemberRow(index) {
  const row = el("div", { className: "pool-member-editor", testid: "subscription-pool-member-row" });
  const value = poolEditor.profileIds[index] ?? "";
  const usedElsewhere = new Set(poolEditor.profileIds.filter((id, position) => position !== index && id));
  const options = profiles.filter((profile) => !usedElsewhere.has(profile.id) || profile.id === value).map((profile) => ({
    value: profile.id, label: profile.label, detail: `${providerOf(profile.provider).name} · ${profileStatusLabel(profile.id)}`,
  }));
  if (value && !options.some((option) => option.value === value)) options.unshift({ value, label: profileNamed(value)?.label ?? "Unavailable profile", detail: "Choose another profile" });
  const picker = createSearchableSelect({ id: `subscriptionPoolMember${index}`, testid: `subscription-pool-member-${index}`, label: `Pool profile ${index + 1}`, prompt: "Choose a profile", placeholder: "Search profiles", emptyText: "No profiles found" });
  picker.setOptions(options); picker.setValue(value);
  // The fallback fields depend on which providers the pool holds.
  picker.onChange((profileId) => { poolEditor.profileIds[index] = profileId; rerender("pools"); });
  const position = el("span", { className: "pool-member-position", text: String(index + 1) }); position.setAttribute("aria-hidden", "true");
  const move = (from, to) => { [poolEditor.profileIds[from], poolEditor.profileIds[to]] = [poolEditor.profileIds[to], poolEditor.profileIds[from]]; rerender("pools"); };
  const up = iconButton("↑", "Move up", `subscription-pool-member-up-${index}`, () => move(index - 1, index));
  const down = iconButton("↓", "Move down", `subscription-pool-member-down-${index}`, () => move(index + 1, index));
  const remove = iconButton("✕", "Remove from pool", `subscription-pool-member-remove-${index}`, () => { poolEditor.profileIds.splice(index, 1); rerender("pools"); });
  up.disabled = index === 0; down.disabled = index === poolEditor.profileIds.length - 1; remove.disabled = poolEditor.profileIds.length === 1;
  row.append(position, picker.root, up, down, remove);
  return row;
}
function iconButton(glyph, label, testid, action) {
  const item = actionButton(glyph, testid, action, { className: "ghost profile-action icon-only" });
  item.setAttribute("aria-label", label); item.title = label;
  return item;
}
const DATED_SNAPSHOT = /-\d{8}$/;
const modelVersion = (id) => (id.match(/\d+/g) ?? []).slice(0, 2).map(Number);
/** Newest first. A dated snapshot is left out when its alias is listed, so each model appears once. */
function fallbackModelOptions(harness) {
  const listed = modelCatalog.filter((model) => model.harnessId === harness);
  const ids = new Set(listed.map((model) => `${model.provider}/${model.id}`));
  return listed
    .filter((model) => !DATED_SNAPSHOT.test(model.id) || !ids.has(`${model.provider}/${model.id.replace(DATED_SNAPSHOT, "")}`))
    .map((model) => ({ value: harness === "pi" ? `${model.provider}/${model.id}` : model.id, label: (model.label || model.id).replace(/ \(latest\)$/, ""), detail: `${model.provider}/${model.id}`, version: modelVersion(model.id) }))
    .sort((left, right) => (right.version[0] ?? 0) - (left.version[0] ?? 0) || (right.version[1] ?? 0) - (left.version[1] ?? 0) || left.label.localeCompare(right.label))
    .map(({ version: _version, ...option }) => option);
}
function fallbackModelControl(provider) {
  const id = `subscription-pool-fallback-${provider}`;
  const current = poolEditor.fallbackModels[provider] ?? "";
  const models = fallbackModelOptions(provider);
  if (current && !models.some((model) => model.value === current)) poolEditor.customModels.add(provider);
  const custom = poolEditor.customModels.has(provider);
  const name = POOL_HARNESSES.find(({ id }) => id === provider).name;
  const picker = createSearchableSelect({ id: `poolFallback${provider}`, testid: id, label: `${name} model after switching`, prompt: "Use default", placeholder: "Search models", emptyText: "No models found" });
  picker.setOptions([{ value: "", label: "Use default" }, ...models, { value: "__custom__", label: "Enter model ID…", detail: "Use an ID not listed on this node" }]);
  picker.setValue(custom ? "__custom__" : current);
  const input = el("input", { testid: `${id}-custom` }); input.placeholder = "Model ID"; input.autocomplete = "off"; input.value = custom ? current : ""; input.hidden = !custom;
  input.addEventListener("input", () => { poolEditor.fallbackModels[provider] = input.value.trim(); });
  picker.onChange((value) => {
    if (value === "__custom__") { poolEditor.customModels.add(provider); input.hidden = false; input.focus(); return; }
    poolEditor.customModels.delete(provider); poolEditor.fallbackModels[provider] = value; input.value = ""; input.hidden = true;
  });
  const hint = "Optional. If blank or incompatible with the next profile, its compatible default is used.";
  const field = el("div", { className: "pool-fallback-field" });
  field.append(labeled(`${name} model after switching`, picker.root), input, el("span", { className: "profile-status-detail", text: hint }));
  return field;
}
function poolForm() {
  const form = el("div", { testid: "subscription-pool-form", className: "pool-form" });
  const name = el("input", { testid: "subscription-pool-name" }); name.maxLength = 80; name.placeholder = "e.g. Team Claude accounts"; name.value = poolEditor.name;
  name.addEventListener("input", () => { poolEditor.name = name.value; });
  const members = el("div", { className: "pool-member-editors" });
  members.append(...poolEditor.profileIds.map((_, index) => poolMemberRow(index)));
  const addMember = actionButton("Add another profile", "subscription-pool-member-add", () => { poolEditor.profileIds.push(""); rerender("pools"); }, { icon: "plus" });
  const fallback = el("div", { className: "pool-fallback-grid" });
  fallback.append(...POOL_HARNESSES.map(({ id }) => fallbackModelControl(id)));
  if (modelCatalogError) fallback.append(el("p", { className: "settings-hint", text: `Model suggestions unavailable: ${modelCatalogError}. You can enter a model ID.` }));
  const save = actionButton(poolEditor.id ? "Save pool" : "Create pool", "subscription-pool-save", savePool, { icon: poolEditor.id ? "check" : "plus", className: "primary profile-action" });
  const cancel = actionButton("Cancel", "subscription-pool-cancel", () => { poolEditor = emptyPoolEditor(); poolMode = "list"; rerender("pools"); });
  const actions = el("div", { className: "profile-actions" }); actions.append(save, cancel);
  form.append(
    poolStep(1, "Name the pool"), name,
    poolStep(2, "Add profiles in the order they are tried", "A turn starts with the first profile of the conversation's provider. If its quota runs out or its sign-in fails before the reply starts, the turn moves to the next profile."), members, addMember,
    poolStep(3, "Model to use after switching profile", "One optional model per harness. Models come from each harness's catalogue on this node."), fallback, actions);
  return form;
}
function poolStep(number, title, hint) {
  const head = sectionHeader(title, hint); head.classList.add("pool-step");
  head.firstChild.prepend(el("span", { className: "pool-step-number", text: String(number) }));
  return head;
}
function emptyPoolEditor() { return { id: null, name: "", profileIds: [""], fallbackModels: {}, customModels: new Set() }; }
async function savePool() {
  const profileIds = poolEditor.profileIds.filter(Boolean);
  if (!poolEditor.name.trim() || !profileIds.length) throw new Error("Enter a pool name and choose at least one profile");
  if (new Set(profileIds).size !== profileIds.length) throw new Error("Choose each profile only once");
  const members = profileIds.map((id) => profileNamed(id));
  if (members.some((profile) => !profile)) throw new Error("Pools can contain only your own profiles");
  const fallbackModels = Object.fromEntries(POOL_HARNESSES.map(({ id }) => [id, poolEditor.fallbackModels[id]?.trim()]).filter(([, value]) => value));
  const payload = { name: poolEditor.name.trim(), profileIds, fallbackModels };
  if (poolEditor.id) await api(`/api/provider-profiles/pools/${poolEditor.id}`, { method: "PUT", body: JSON.stringify(payload) });
  else await api("/api/provider-profiles/pools", { method: "POST", body: JSON.stringify(payload) });
  poolEditor = emptyPoolEditor(); poolMode = "list";
  await loadProviderProfiles();
  toast("Subscription pool saved.");
}
function sortedMembers(pool) { return [...pool.members].sort((left, right) => left.position - right.position); }
/** Where a pool is chosen, in words, so a card says whether it does anything yet. */
function poolUses(pool) {
  const uses = [...new Set(selections.filter((selection) => selection.poolId === pool.id).map((selection) => scopeName(selection)))];
  for (const rule of relayRules) if (rule.ownedHere && rule.poolId === pool.id) uses.push(`Relay rule for ${rule.groupName}`);
  return uses;
}
function poolCard(pool) {
  const card = el("article", { testid: "subscription-pool-card", className: "subscription-pool-card" }); card.dataset.poolId = pool.id;
  const head = el("div", { className: "pool-card-head" }); head.append(el("h4", { text: pool.name }), el("span", { className: "profile-badge", text: `${pool.members.length} profile${pool.members.length === 1 ? "" : "s"}` }));
  if (pool.automation) head.append(el("span", { testid: "subscription-pool-automation-badge", className: "profile-badge shared", text: "For automations" }));
  const members = el("ol", { className: "pool-card-members" });
  for (const member of sortedMembers(pool)) {
    const profile = profileNamed(member.profileId), row = el("li", { className: "pool-card-member" });
    if (profile) row.append(providerMark(profile.provider), el("strong", { text: profile.label }), el("span", { className: "profile-pill", text: profileStatusLabel(profile.id) }));
    else row.append(el("strong", { text: "Unavailable profile" }));
    if (profile) row.lastChild.dataset.poolStatusId = profile.id;
    members.append(row);
  }
  const switched = POOL_HARNESSES.filter(({ id }) => pool.fallbackModels[id]).map(({ id, name }) => `${name}: ${pool.fallbackModels[id]}`);
  const fallback = el("p", { className: "profile-status-detail", text: switched.length ? `After switching profile: ${switched.join(" · ")}` : "After switching profile: use default" });
  const uses = poolUses(pool);
  const used = el("p", { className: "profile-status-detail pool-card-uses", text: uses.length ? `Used for ${uses.join(", ")}` : "Not used yet. Choose it under Assignments." });
  const actions = el("div", { className: "profile-actions" });
  actions.append(actionButton("Edit", "subscription-pool-edit", () => {
    poolEditor = { id: pool.id, name: pool.name, profileIds: sortedMembers(pool).map(({ profileId }) => profileId), fallbackModels: { ...pool.fallbackModels }, customModels: new Set() };
    poolMode = "edit"; rerender("pools");
  }, { icon: "pencil" }), actionButton("Test failover", "subscription-pool-test", () => { testedPoolId = pool.id; poolMode = "test"; rerender("pools"); }, { icon: "play" }));
  const remove = actionButton("Delete", "subscription-pool-delete", async () => {
    const assignments = uses.length ? ` This also clears these assignments: ${uses.join(", ")}. Affected conversations fall back to their next matching choice.` : "";
    const message = `The profiles in this pool stay intact.${assignments} Automations using this pool switch to another compatible pool or pause if none is available.`;
    if (!await confirmAction({ title: `Delete ${pool.name}?`, message, destructive: true, confirmLabel: "Delete" })) return;
    await api(`/api/provider-profiles/pools/${pool.id}`, { method: "DELETE" }); await loadProviderProfiles();
  }, { icon: "trash", className: "ghost danger profile-action" });
  const automation = actionButton(pool.automation ? "Stop automations" : "Use for automations", "subscription-pool-automation", async () => {
    const message = pool.automation
      ? "Automations set to this pool stop at their next run unless one of its profiles is shared for automation. Choose another pool for them."
      : "Automations can run on this pool, also in projects whose cluster requires its own pool. Every profile in it counts as shared for automation, so every user on this node can assign them to automations.";
    if (!await confirmAction({ title: pool.automation ? `Stop automations on ${pool.name}?` : `Use ${pool.name} for automations?`, message })) return;
    await api(`/api/provider-profiles/pools/${pool.id}/automation`, { method: "PUT", body: JSON.stringify({ automation: !pool.automation }) });
    await loadProviderProfiles();
  }, { icon: pool.automation ? "lock" : "share" });
  actions.append(automation, remove);
  card.append(head, members, fallback, used, actions);
  return card;
}
function poolsSection() {
  const section = el("section", { testid: "subscription-pools", className: "profile-section" });
  if (poolMode === "edit") {
    section.append(sectionHeader(poolEditor.id ? `Edit ${poolEditor.name || "pool"}` : "New pool"), poolForm());
    return section;
  }
  if (poolMode === "test" && poolNamed(testedPoolId)) { section.append(...simulationView(poolNamed(testedPoolId))); return section; }
  poolMode = "list";
  const create = actionButton("New pool", "subscription-pool-new", () => { poolEditor = emptyPoolEditor(); poolMode = "edit"; rerender("pools"); }, { icon: "plus", className: "primary profile-action" });
  const head = el("div", { className: "profile-section-toolbar" });
  head.append(sectionHeader("Pools", "A pool is an ordered list of your private profiles. When the one in use runs out of quota or its sign-in fails, the next one takes over. To use a pool only in one cluster's projects, assign it to that cluster under Assignments."), create);
  const list = el("div", { testid: "subscription-pool-list", className: "subscription-pool-grid" });
  list.append(...pools.map(poolCard));
  if (!pools.length) list.append(el("p", { className: "profile-empty", text: "No pools yet. Add profiles on the Profiles tab, then group them here so a turn can move to the next one when a quota runs out." }));
  section.append(head, list);
  return section;
}

/** A dry run on the page only: marking a card unavailable never touches a real sign-in. */
function simulationView(pool) {
  const back = actionButton("Back to pools", "subscription-pool-simulation-back", () => { poolMode = "list"; rerender("pools"); }, { icon: "back" });
  const head = el("div", { className: "profile-section-toolbar" });
  head.append(sectionHeader(`Test failover: ${pool.name}`, "A dry run on this page. Click a profile to pretend its quota ran out and see which one the next turn would use. Nothing is sent and no sign-in changes."), back);
  const modelPicker = createSearchableSelect({ id: "subscriptionPoolSimulationModel", testid: "subscription-pool-simulation-model", label: "Conversation starts on", prompt: "Choose a provider", placeholder: "Search providers", emptyText: "No providers found" });
  modelPicker.setOptions([
    { value: "configured-default", label: "The provider new conversations use", detail: `Currently ${conversationDefaultProvider}` },
    ...POOL_PROVIDERS.map(({ id, name }) => ({ value: id, label: name })),
  ]);
  modelPicker.setValue(simulationModelChoice);
  const cards = el("ol", { testid: "subscription-pool-simulation-cards", className: "pool-simulation-grid" });
  const summary = el("p", { testid: "subscription-pool-simulation-result", className: "pool-simulation-result" }); summary.setAttribute("role", "status");
  const renderCards = () => {
    const members = sortedMembers(pool).map(({ profileId }) => profileNamed(profileId)).filter(Boolean);
    const unavailable = simulationUnavailable.get(pool.id) ?? new Set();
    const configuredProvider = conversationDefaultProvider === "anthropic" ? "claude" : conversationDefaultProvider;
    const preferred = modelPicker.value === "configured-default" ? configuredProvider : modelPicker.value;
    const ordered = [...members.filter((member) => member.provider === preferred), ...members.filter((member) => member.provider !== preferred)];
    const next = ordered.find((member) => !unavailable.has(member.id));
    summary.textContent = next ? `The next turn uses ${next.label}.` : "Every profile in this pool is out of quota, so the turn stops.";
    cards.replaceChildren(...ordered.map((member) => simulationCard(pool, member, unavailable, member === next, renderCards)));
  };
  modelPicker.onChange((value) => { simulationModelChoice = value; renderCards(); });
  renderCards();
  return [head, labeled("Conversation starts on", modelPicker.root), cards, summary];
}
function simulationCard(pool, member, unavailable, isNext, changed) {
  const blocked = unavailable.has(member.id);
  const card = el("button", { testid: `subscription-pool-simulation-member-${member.id}`, className: `pool-simulation-card ${blocked ? "unavailable" : "available"}${isNext ? " next" : ""}` });
  card.type = "button"; card.setAttribute("aria-pressed", String(blocked));
  card.append(providerMark(member.provider), el("strong", { text: member.label }), el("span", { className: `profile-pill ${blocked ? "warn" : isNext ? "ok" : ""}`, text: blocked ? "Quota reached" : isNext ? "In use" : "Waiting" }),
    el("span", { className: "profile-status-detail", text: blocked ? "Click to restore" : "Click to simulate quota reached" }));
  card.addEventListener("click", () => {
    const updated = new Set(unavailable); blocked ? updated.delete(member.id) : updated.add(member.id); simulationUnavailable.set(pool.id, updated); changed();
  });
  const item = el("li"); item.append(card);
  return item;
}

/** The pill names the state; the line beside it says only what the pill does not. */
function statusOf(body) {
  if (body.login?.state === "waiting") return { kind: "pending", label: "Sign-in in progress", detail: body.login.message };
  // A Pi profile has no Sign in button; its providers are connected under Manage providers.
  if (body.provider === "pi") return { kind: body.signedIn ? "ok" : "warn", label: body.signedIn ? "Providers configured" : "No providers configured", detail: body.signedIn ? body.message : "Connect one under Manage providers." };
  if (body.readiness === "ready") return { kind: "ok", label: "Ready on this node", detail: body.message };
  if (body.readiness === "reauthenticate") return { kind: "warn", label: "Sign in again", detail: "Claude couldn’t renew this login. Sign out of this profile, then sign back in." };
  if (body.readiness === "unverified") return { kind: "warn", label: "Unable to verify", detail: body.message };
  if (body.signedIn && body.provider === "claude") return { kind: "warn", label: "Sign-in not verified", detail: "A sign-in is saved on this node." };
  if (body.signedIn) return { kind: "ok", label: "Signed in on this node", detail: body.provider === "antigravity" ? "This profile's Google sign-in is stored on this node." : "Tokens refresh automatically here." };
  // Twins never borrow a Kiro sign-in, so only this node can sign it in.
  if (body.provider === "kiro" && body.message.startsWith("Sign in on this node")) return { kind: "warn", label: "Not signed in", detail: "Kiro sign-ins stay on this node." };
  if (body.provider === "antigravity" && body.message.startsWith("Sign in on this node")) return { kind: "warn", label: "Not signed in", detail: "Each Google sign-in stays in this profile on this node." };
  if (body.twin && body.provider === "claude") return { kind: "twin", label: `Sign-in saved on ${body.twin}`, detail: "Check the profile on that machine to verify its sign-in." };
  if (body.twin) return { kind: "twin", label: `Using the sign-in on ${body.twin}`, detail: `Turns here stop while ${body.twin} is offline. Sign in here too so this machine works on its own.` };
  if (body.message.startsWith("Sign in on this node")) return { kind: "warn", label: "Not signed in", detail: `Sign in on this node or on a twin.${body.message.slice("Sign in on this node".length)}` };
  return { kind: "error", label: "Sign-in unavailable", detail: body.message };
}
function showStatus(container, { kind, label, detail = "" }) {
  container.dataset.kind = kind;
  container.replaceChildren(el("span", { className: `profile-pill ${kind}`, text: label }), ...(detail ? [el("span", { className: "profile-status-detail", text: detail })] : []));
}
function profileCard(profile) {
  const card = el("article", { testid: "provider-profile-row", className: `profile-card ${profile.provider}` }); card.dataset.profileId = profile.id;
  const tile = el("span", { className: `profile-tile ${profile.provider}` }); tile.append(providerMark(profile.provider));
  const kiro = profile.provider === "kiro";
  const standalone = kiro || profile.provider === "antigravity";
  const via = kiro ? (profile.kiro.apiKey ? "API key" : `${profile.kiro.startUrl} · ${profile.kiro.region}`) : providerOf(profile.provider).via;
  const meta = el("div", { className: "profile-card-meta" }); meta.append(el("strong", { text: profile.label }), el("span", { text: via }));
  const sharing = el("span", { className: `profile-badge ${profile.shared ? "shared" : "private"}`, text: profile.shared ? "Shared for automation" : "Private" });
  sharing.prepend(menuIcon(profile.shared ? "share" : "lock"));
  const head = el("div", { className: "profile-card-head" }); head.append(tile, meta, sharing);
  const status = el("div", { testid: "provider-profile-status", className: "profile-status" }); status.setAttribute("role", "status");
  const login = el("div", { testid: "provider-profile-login", className: "profile-login" });
  async function checkStatus({ quietly = false } = {}) {
    if (!quietly) showStatus(status, { kind: "checking", label: "Checking…" });
    const body = await fetchStatus(profile);
    showStatus(status, statusOf(body));
    signIn.hidden = body.signedIn; signOut.hidden = !body.signedIn;
    if (body.login?.state === "waiting") showLogin(profile, login, body.login, signedIn);
  }
  // Standalone native-login harnesses are ready once one of their profiles is signed in.
  const signedIn = async () => { await checkStatus(); if (standalone) await refreshHarnessAvailability(); };
  const signIn = actionButton("Sign in", "provider-profile-signin", async () => {
    const { login: state } = await api(`/api/provider-profiles/${profile.id}/login`, { method: "POST" });
    showLogin(profile, login, state, signedIn);
  }, { icon: "key" });
  const signOutMessage = kiro ? "Signs out only this Kiro profile on this node. Other Kiro accounts and conversations stay intact."
    : profile.provider === "antigravity" ? "Signs out only this Antigravity profile on this node. Other profiles and conversations stay intact."
      : "Signs out on this node only. Conversations here that select this profile pause until you sign in again, unless a twin still holds a sign-in for it.";
  const signOut = actionButton("Sign out", "provider-profile-signout", async () => {
    if (!await confirmAction({ title: `Sign out of ${profile.label}?`, message: signOutMessage })) return;
    await api(`/api/provider-profiles/${profile.id}/logout`, { method: "POST" }); await signedIn();
  }, { icon: "transfer" });
  signOut.hidden = true;
  const share = actionButton(profile.shared ? "Make private" : "Share for automation", "provider-profile-sharing", async () => {
    if (!await confirmAction({ title: profile.shared ? "Make profile private?" : "Share profile for automation?", message: profile.shared ? "Other users' automations using this profile will stop. You can still use it." : "Every user on this node can assign this profile to automations. You can still use it in your own conversations and pools." })) return;
    const { profile: changed } = await api(`/api/provider-profiles/${profile.id}/sharing`, { method: "PUT", body: JSON.stringify({ shared: !profile.shared }) });
    // Only who may use the profile changed: the card and the lists that show it are drawn again from what the node answered,
    // without reading the whole page again (that waited for every project and cluster, about six seconds on a busy machine).
    profiles = profiles.map((item) => item.id === changed.id ? changed : item);
    render();
  }, { icon: profile.shared ? "lock" : "share" });
  const remove = actionButton("Delete", "provider-profile-delete", async () => {
    const deleting = kiro ? "Its native Kiro sign-in is removed; saved conversation transcripts remain."
      : profile.provider === "antigravity" ? "Its native Google sign-in is removed; saved conversation transcripts remain."
        : "Deleting removes the profile and its sign-in from this node and from your twins.";
    const inPool = pools.some((pool) => pool.members.some((member) => member.profileId === profile.id));
    const poolNote = inPool ? " The profile will be removed from its pools. Pools with no profiles left will need a replacement before they can run." : "";
    if (!await confirmAction({ title: `Delete ${profile.label}?`, message: `Clear any assignments that select this profile directly first. ${deleting}${poolNote}`, destructive: true, confirmLabel: "Delete" })) return;
    await api(`/api/provider-profiles/${profile.id}`, { method: "DELETE" }); await loadProviderProfiles();
    if (kiro) await refreshHarnessAvailability();
  }, { icon: "trash", className: "ghost danger profile-action" });
  const actions = el("div", { className: "profile-actions" });
  // Antigravity profiles are private and standalone: the server refuses to share them.
  actions.append(actionButton("Check status", "provider-profile-check", checkStatus, { icon: "refresh" }), ...(profile.provider === "pi" ? [] : [signIn, signOut]), ...(profile.provider === "antigravity" ? [] : [share]), remove);
  card.append(head, status);
  // A Pi provider's key is asked for below the provider it is for, where the user just clicked Connect.
  if (profile.provider === "pi") card.append(createPiProfileProviderEditor(profile, login, (state, settled) => showLogin(profile, login, state, settled), checkStatus).root);
  else card.append(login);
  card.append(actions);
  // A card drawn again keeps the status already read and checks it again without going back to "Checking…".
  const known = profileStatuses.get(profile.id);
  if (known) { showStatus(status, statusOf(known)); signIn.hidden = known.signedIn; signOut.hidden = !known.signedIn; }
  void checkStatus({ quietly: Boolean(known) }).catch((error) => showStatus(status, { kind: "error", label: "Status unavailable", detail: error.message }));
  return card;
}
/** One box per sign-in: the provider's question, or its link and code, with Continue and Cancel in one row. */
function showLogin(profile, container, state, settled) {
  clearTimeout(loginTimer);
  container.dataset.shownLogin = JSON.stringify(state);
  // Once the provider asks a question, "Starting sign-in" is no longer true; the question says what to do.
  container.replaceChildren(...(state.prompt ? [] : [el("p", { text: state.message })]));
  if (state.url) {
    const url = new URL(state.url);
    if (url.protocol !== "https:") throw new Error("Provider returned a non-HTTPS sign-in URL");
    const link = el("a", { text: "Open provider sign-in", testid: "provider-profile-login-link" }); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; container.append(link);
  }
  if (state.deviceCode) container.append(el("p", { text: `Provider code: ${state.deviceCode}` }));
  const actions = el("div", { className: "profile-actions" });
  if (state.prompt) {
    const answer = state.prompt.type === "select"
      ? select("provider-profile-login-answer", state.prompt.options.map((option) => [option.id, option.label]))
      : el("input", { testid: "provider-profile-login-answer" });
    if (answer.tagName === "INPUT") { answer.type = "password"; answer.autocomplete = "off"; answer.maxLength = 8192; }
    const submit = async () => {
      await api(`/api/provider-profiles/${profile.id}/login`, { method: "PUT", body: JSON.stringify({ answer: answer.value }) }); answer.value = "";
      await refreshLogin(profile, container, settled);
    };
    const proceed = actionButton("Continue", "provider-profile-login-continue", submit, { icon: "check", className: "primary profile-action" });
    answer.addEventListener("keydown", (event) => { if (event.key === "Enter" && answer.tagName === "INPUT") { event.preventDefault(); proceed.click(); } });
    const question = profile.provider === "openai-codex" && state.prompt.type === "select" ? "Select a ChatGPT sign-in method for Pi:" : state.prompt.message;
    container.append(labeled(question, answer)); actions.append(proceed);
  }
  if (state.state !== "waiting") { void settled().catch((error) => toast.error(error.message)); return; }
  actions.append(actionButton("Cancel sign-in", "provider-profile-login-cancel", async () => {
    await api(`/api/provider-profiles/${profile.id}/login`, { method: "DELETE" }); clearTimeout(loginTimer); await refreshLogin(profile, container, settled);
  }));
  container.append(actions);
  // A card on another tab keeps polling; a card replaced by a rebuild stops.
  // Device-code sign-ins can finish within seconds, so the link and code must show quickly.
  pollLogin(profile, container, settled, 1000);
}
function pollLogin(profile, container, settled, delay) {
  loginTimer = setTimeout(() => { if (sections.profiles.contains(container) && !root.closest("[hidden]")) void refreshLogin(profile, container, settled).catch((error) => { container.textContent = error.message; }); }, delay);
}
async function refreshLogin(profile, container, settled) {
  // A poll that started before Continue was clicked must not bring back the answered question.
  const poll = ++loginPolls;
  const { login } = await api(`/api/provider-profiles/${profile.id}/login`);
  if (poll !== loginPolls) return;
  // Do not rebuild a focused authorization-code input while the user is typing.
  const input = container.querySelector('[data-testid="provider-profile-login-answer"]');
  if (login.state === "waiting" && login.prompt && input === document.activeElement) { pollLogin(profile, container, settled, 2000); return; }
  // Redrawing an unchanged question would reset the answer chosen in its dropdown to the first option.
  if (login.state === "waiting" && container.dataset.shownLogin === JSON.stringify(login)) { pollLogin(profile, container, settled, 1000); return; }
  showLogin(profile, container, login, settled);
}

/**
 * Pools first, since a pool needs no provider. Then one provider at a time: the account every
 * conversation uses, then the exceptions that replace it for a workspace, project, or conversation.
 */
function assignmentsSection() {
  const section = el("section", { testid: "provider-assignments", className: "profile-section" });
  const tabs = providerTabs(assignmentProvider, (id) => { assignmentProvider = id; exceptionDraft = null; rerender("assignments"); }, "provider-assignment-provider",
    (id) => new Set([
      ...selections.filter((item) => item.provider === id).map((item) => JSON.stringify([item.scope, item.scopeId])),
      ...relayRules.filter((rule) => rule.providers.includes(id)).map((rule) => JSON.stringify(["cluster", rule.clusterId])),
    ]).size);
  section.append(poolAssignmentsBlock(), ...tabs, ...relayRuleNote(assignmentProvider), defaultChoice(assignmentProvider), exceptionsBlock(assignmentProvider));
  return section;
}
/** A relay rule wins in its group's projects over every choice here; set on the relay, never on this page. */
function relayRuleNote(provider) {
  if (["kiro", "antigravity"].includes(provider) || !relayRules.length) return [];
  const uses = relayRules.filter((rule) => rule.providers.includes(provider)).map((rule) => `${rule.groupName} uses ${rule.poolName}`);
  if (!uses.length) return [];
  return [el("p", { testid: "provider-assignment-cluster-note", className: "assignment-cluster-note",
    text: `Shared with every cluster member: ${uses.join("; ")}. These pools apply to the cluster's shared projects, overriding personal choices. Sign-ins stay on the pool's host. Your other choices apply elsewhere.` })];
}
/** What a turn uses when nothing is chosen at any level, as the server resolves it. */
function automaticDefault(provider) {
  const own = ownProfiles(provider);
  if (own.length !== 1) return undefined;
  return provider === "pi" ? { label: `Automatic: ${own[0].label}`, hint: `With none chosen, your only Pi profile, ${own[0].label}, is used for the providers it holds.` }
    : { label: `Automatic: ${own[0].label}`, hint: `With none chosen, your only ${providerOf(provider).name} profile, ${own[0].label}, is used. Once you add another, choose one here.` };
}
function choiceOptions(provider) {
  return [
    ...(provider === "claude" || provider === "openai-codex" || provider === "antigravity" ? [{ value: "machine", label: "This machine's own sign-in", detail: "No profile: the sign-in on this machine" }] : []),
    ...ownProfiles(provider).map((profile) => ({ value: `profile:${profile.id}`, label: profile.label, detail: `${providerOf(provider).name} profile · ${profileStatusLabel(profile.id)}` })),
    ...poolOptions().map((option) => ({ ...option, value: `pool:${option.value}` })),
  ];
}
function choiceLabel(value) {
  if (value === "machine") return "This machine's own sign-in";
  if (value.startsWith("pool:")) return poolNamed(value.slice(5))?.name ?? "Unavailable pool";
  return profileNamed(value.slice(8))?.label ?? "Unavailable profile";
}
/** A choice the provider can no longer use, such as a deleted profile. */
const usableChoice = (provider, value) => choiceOptions(provider).some((option) => option.value === value);
function selectionPayload(provider, scope, scopeId, value) {
  if (value === "machine") return { provider, scope, scopeId, profileId: null, machine: true };
  return { provider, scope, scopeId, profileId: value?.startsWith("profile:") ? value.slice(8) : null };
}
/** A pool is saved without a provider, for every provider its profiles use; replacing or clearing a scope's pool does the same. */
async function saveChoice(provider, scope, scopeId, value) {
  if (value?.startsWith("pool:")) return putSelection({ scope, scopeId, poolId: value.slice(5) }, POOL_PATH);
  if (!value && saved(provider, scope, scopeId)?.startsWith("pool:")) return putSelection({ scope, scopeId, poolId: null }, POOL_PATH);
  return putSelection(selectionPayload(provider, scope, scopeId, value));
}
function defaultChoice(provider) {
  const name = providerOf(provider).name;
  const block = el("div", { testid: "provider-assignment-default", className: "assignment-block" });
  const current = saved(provider, "default", "");
  const automatic = automaticDefault(provider);
  const none = automatic ? { value: "", label: automatic.label, detail: "Nothing chosen" } : { value: "", label: "None", detail: "No profile chosen" };
  const options = [none, ...choiceOptions(provider)];
  const usable = !current || usableChoice(provider, current);
  if (!usable) options.push({ value: current, label: `${choiceLabel(current)} — unavailable, choose another` });
  const picker = createSearchableSelect({ id: `providerDefault${provider}`, testid: "provider-assignment-default-select", label: `Default for ${name} conversations`, prompt: none.label, placeholder: "Search profiles and pools", emptyText: "No profiles or pools found" });
  picker.setOptions(options); picker.setValue(current ?? ""); picker.trigger.classList.toggle("invalid", !usable);
  picker.onChange((value) => void changeChoice(() => saveChoice(provider, "default", "", value || null), `Use ${value ? choiceLabel(value) : automatic ? none.label.toLowerCase() : "no profile"} for ${name} conversations?`)
    .catch((error) => { toast.error(error.message); rerender("assignments"); }));
  const hint = automatic?.hint ?? "With none chosen, only the node administrator falls back to this node's own sign-in.";
  block.append(sectionHeader(`Every ${name} conversation uses`, `Unless an exception below matches. ${hint}`), picker.root);
  return block;
}
async function changeChoice(save, title) {
  if (!await confirmAction({ title, message: HISTORY_WARNING, confirmLabel: "Save" })) { rerender("assignments"); return; }
  await save();
}
const SCOPE_RANK = { default: -1, workspace: 0, cluster: 1, project: 2, conversation: 3 };
function exceptionsBlock(provider) {
  const name = providerOf(provider).name;
  const exceptions = selections.filter((item) => item.provider === provider && item.scope !== "default" && !item.poolId)
    .sort((left, right) => SCOPE_RANK[left.scope] - SCOPE_RANK[right.scope] || scopeName(left).localeCompare(scopeName(right)));
  const block = el("div", { testid: "provider-assignment-exceptions", className: "assignment-block" });
  const list = el("ul", { testid: "provider-exception-list", className: "assignment-exception-list" });
  list.append(...exceptions.map(exceptionRow));
  if (!exceptions.length) list.append(el("li", { className: "profile-empty", text: `No exceptions. Every ${name} conversation uses the profile above.` }));
  const add = exceptionDraft && !exceptionDraft.pool ? exceptionForm(provider) : actionButton("Add exception", "provider-exception-new", () => { exceptionDraft = { scope: "workspace" }; rerender("assignments"); }, { icon: "plus" });
  block.append(sectionHeader("Exceptions", "Use a different profile or pool in one workspace, in the projects shared through one cluster, in one project, or in one conversation. A pool applies to every provider its profiles use. These are your choices: they apply on this machine and your twins, never to other members. When several match, the most specific wins: a conversation over its project, a project over its cluster, a cluster over its workspace."), list, add);
  void loadConversationTitles(exceptions).catch((error) => toast.error(error.message));
  return block;
}
function exceptionRow(entry) {
  const scope = SCOPES.find((item) => item.id === entry.scope);
  const value = selectionValue(entry);
  const row = el("li", { testid: "provider-exception-row", className: "assignment-exception-row" }); row.dataset.scope = entry.scope; row.dataset.scopeId = entry.scopeId;
  const where = el("span", { className: "assignment-exception-where" }); where.append(menuIcon(scope.icon), scopeName(entry));
  const usable = usableChoice(entry.provider, value);
  const who = el("span", { className: `assignment-exception-choice${usable ? "" : " invalid"}`, testid: "provider-exception-choice" });
  who.append(providerMark(entry.provider), usable ? choiceLabel(value) : `${choiceLabel(value)} — unavailable, choose another`);
  if (entry.scope === "cluster" && relayRules.some((rule) => rule.clusterId === entry.scopeId)) who.append(" — the relay's pool wins here");
  const remove = actionButton("Remove", "provider-exception-remove", async () => {
    if (!await confirmAction({ title: "Remove exception?", message: `${scopeName(entry)} goes back to the next matching choice. ${HISTORY_WARNING}`, confirmLabel: "Remove" })) return;
    await putSelection({ provider: entry.provider, scope: entry.scope, scopeId: entry.scopeId, profileId: null });
  }, { icon: "close" });
  row.append(el("span", { className: "assignment-scope-chip", text: scope.label }), where, el("span", { className: "assignment-uses", text: "uses" }), who, remove);
  return row;
}
/** "In [scope] [target] use [profile or pool]", one sentence; only changing the scope rebuilds it. */
function exceptionForm(provider) {
  const pool = exceptionDraft.pool === true, prefix = pool ? "pool-assignment" : "provider-exception";
  const form = el("div", { testid: `${prefix}-form`, className: "assignment-exception-form" });
  const scope = select(`${prefix}-scope`, (pool ? POOL_SCOPES : SCOPES).map((item) => [item.id, item.label]), exceptionDraft.scope);
  scope.addEventListener("change", () => { exceptionDraft = { scope: scope.value, pool }; rerender("assignments"); });
  const workspace = select(`${prefix}-workspace`, workspaces.map((item) => [item.id, item.label]));
  // Only the cluster manager can assign a cluster's mandatory pool, so a pool assignment lists only those clusters.
  const cluster = select(`${prefix}-cluster`, scopeClusters.filter((item) => !pool || item.managedHere).map((item) => [item.id, item.name]));
  const project = select(`${prefix}-project`, projects.map((item) => [item.id, item.name]));
  const conversation = select(`${prefix}-conversation`, []);
  const targets = exceptionDraft.scope === "default" ? []
    : exceptionDraft.scope === "workspace" ? [labeled("Workspace", workspace)]
    : exceptionDraft.scope === "cluster" ? [labeled("Cluster", cluster)]
      : [labeled("Project", project), ...(exceptionDraft.scope === "conversation" ? [labeled("Conversation", conversation)] : [])];
  const fillConversations = async () => {
    const body = await api(`/api/projects/${encodeURIComponent(project.value)}/sessions`);
    conversation.replaceChildren(...body.sessions.map((item) => new Option(item.title, item.conversationId || item.id)));
  };
  if (exceptionDraft.scope === "conversation" && project.value) {
    project.addEventListener("change", () => void fillConversations().catch((error) => toast.error(error.message)));
    void fillConversations().catch((error) => toast.error(error.message));
  }
  const account = pool
    ? createSearchableSelect({ id: "poolAssignmentChoice", testid: "pool-assignment-choice-select", label: "Pool", prompt: "Choose a pool", placeholder: "Search pools", emptyText: "No pools found" })
    : createSearchableSelect({ id: "providerExceptionChoice", testid: "provider-exception-choice-select", label: "Profile or pool", prompt: "Choose a profile or pool", placeholder: "Search profiles and pools", emptyText: "No profiles or pools found" });
  account.setOptions(pool ? poolOptions() : choiceOptions(provider));
  const scopeId = () => ({ default: "", workspace: workspace.value, cluster: cluster.value, project: project.value })[exceptionDraft.scope] ?? JSON.stringify([project.value, conversation.value]);
  const save = actionButton(pool ? "Assign pool" : "Add exception", `${prefix}-add`, async () => {
    if ((exceptionDraft.scope !== "default" && !scopeId()) || (exceptionDraft.scope === "conversation" && !conversation.value)) throw new Error(`Choose a ${exceptionDraft.scope} first`);
    if (!account.value) throw new Error(pool ? "Choose a pool first" : `Choose a ${providerOf(provider).name} profile or a pool first`);
    const clusterPool = exceptionDraft.scope === "cluster" && (pool || account.value.startsWith("pool:"));
    if (clusterPool && !scopeClusters.find((item) => item.id === scopeId())?.managedHere) throw new Error("Only the cluster manager can assign this cluster's pool. Assign it there, or choose a profile.");
    const message = clusterPool ? `Every member of this cluster will use this pool for its shared projects. Sign-ins stay on this machine. ${HISTORY_WARNING}` : HISTORY_WARNING;
    if (!await confirmAction({ title: pool ? "Assign pool?" : "Add exception?", message, confirmLabel: pool ? "Assign pool" : "Add exception" })) return;
    const { scope: chosen } = exceptionDraft, target = scopeId();
    exceptionDraft = null;
    if (pool) await putSelection({ scope: chosen, scopeId: target, poolId: account.value }, POOL_PATH);
    else await saveChoice(provider, chosen, target, account.value);
  }, { icon: "check", className: "primary profile-action" });
  const cancel = actionButton("Cancel", `${prefix}-cancel`, () => { exceptionDraft = null; rerender("assignments"); });
  form.append(labeled("In", scope), ...targets, labeled("use", account.root), save, cancel);
  return form;
}
function scopeName(entry) {
  if (entry.scope === "default") return "My default";
  if (entry.scope === "workspace") return workspaces.find((item) => item.id === entry.scopeId)?.label ?? "Unknown workspace";
  if (entry.scope === "cluster") return scopeClusters.find((item) => item.id === entry.scopeId)?.name ?? "Unknown cluster";
  if (entry.scope === "project") return projects.find((item) => item.id === entry.scopeId)?.name ?? "Unknown project";
  const [projectId, conversationId] = JSON.parse(entry.scopeId);
  const project = projects.find((item) => item.id === projectId)?.name ?? "Unknown project";
  return `${conversationTitles.get(projectId)?.get(conversationId) ?? "Conversation"} · ${project}`;
}
async function loadConversationTitles(entries) {
  const missing = [...new Set(entries.filter((item) => item.scope === "conversation").map((item) => JSON.parse(item.scopeId)[0]))].filter((id) => !conversationTitles.has(id));
  if (!missing.length) return;
  await Promise.all(missing.map(async (projectId) => {
    const body = await api(`/api/projects/${encodeURIComponent(projectId)}/sessions`);
    conversationTitles.set(projectId, new Map(body.sessions.map((item) => [item.conversationId || item.id, item.title])));
  }));
  rerender("assignments");
}
const POOL_PATH = "/api/provider-profiles/pool-selection";
async function putSelection(value, path = "/api/provider-profiles/selection") {
  const body = await api(path, { method: "PUT", body: JSON.stringify(value) });
  selections = body.selections;
  relayRules = (await api("/api/provider-profiles/relay-rules")).rules;
  // Pool cards and tab counts reflect the saved assignments.
  rerender("assignments"); rerender("pools"); showView();
  toast(value.scope === "cluster" && path === POOL_PATH ? "Cluster pool assignment saved for every member." : "Choice saved. Your twins receive it automatically.");
}
/** Pool assignments: one row per pool at one scope, however many providers that pool covers. */
function poolAssignmentsBlock() {
  const block = el("div", { testid: "pool-assignments", className: "assignment-block" });
  const entries = poolAssignments();
  const list = el("ul", { testid: "pool-assignment-list", className: "assignment-exception-list" });
  list.append(...entries.map(poolAssignmentRow));
  if (!entries.length) list.append(el("li", { className: "profile-empty", text: "No pool assigned. Each provider uses its own choices below." }));
  const add = exceptionDraft?.pool ? exceptionForm(null) : actionButton("Add pool assignment", "pool-assignment-new", () => { exceptionDraft = { scope: "default", pool: true }; rerender("assignments"); }, { icon: "plus" });
  block.append(sectionHeader("Pool assignments", "A pool already holds the profiles to use, so no provider is chosen here: every provider those profiles cover follows the pool. Assign it to everything, a workspace, the projects shared through one cluster, one project, or one conversation. Cluster pool assignments are shared with every cluster member and take priority in the cluster's shared projects. Other assignments apply to you and your twins; the most specific one wins."), list, add);
  void loadConversationTitles(entries).catch((error) => toast.error(error.message));
  return block;
}
/** One entry per pool assignment: a pool at one scope, however many providers it covers. */
function poolAssignments() {
  const entries = new Map();
  for (const { scope, scopeId, poolId } of selections) if (poolId) entries.set(JSON.stringify([scope, scopeId]), { scope, scopeId, poolId });
  for (const rule of relayRules) entries.set(JSON.stringify(["cluster", rule.clusterId]), { scope: "cluster", scopeId: rule.clusterId, poolId: rule.poolId });
  return [...entries.values()].sort((left, right) => SCOPE_RANK[left.scope] - SCOPE_RANK[right.scope] || scopeName(left).localeCompare(scopeName(right)));
}
function poolAssignmentRow(entry) {
  const scope = POOL_SCOPES.find((item) => item.id === entry.scope);
  const row = el("li", { testid: "pool-assignment-row", className: "assignment-exception-row" }); row.dataset.scope = entry.scope; row.dataset.scopeId = entry.scopeId;
  const where = el("span", { className: "assignment-exception-where" }); where.append(menuIcon(scope.icon), scopeName(entry));
  const rule = entry.scope === "cluster" ? relayRules.find((item) => item.clusterId === entry.scopeId) : undefined;
  const pool = poolNamed(entry.poolId);
  const who = el("span", { className: `assignment-exception-choice${pool || rule ? "" : " invalid"}`, testid: "pool-assignment-choice" });
  who.append(rule ? rule.poolName : pool ? pool.name : "Unavailable pool");
  if (rule) who.append(" · shared with every member");
  const remove = actionButton("Remove", "pool-assignment-remove", async () => {
    const effect = rule ? `Every member of ${scopeName(entry)} goes back to their next matching choice.` : `${scopeName(entry)} goes back to the next matching choice.`;
    if (!await confirmAction({ title: "Remove pool assignment?", message: `${effect} ${HISTORY_WARNING}`, confirmLabel: "Remove" })) return;
    await putSelection({ scope: entry.scope, scopeId: entry.scopeId, poolId: null }, POOL_PATH);
  }, { icon: "close" });
  row.append(el("span", { className: "assignment-scope-chip", text: scope.label }), where, el("span", { className: "assignment-uses", text: "uses" }), who);
  // Clearing a cluster pool needs the cluster manager as well as the pool's host.
  if (!rule || rule.ownedHere && pool && scopeClusters.find((item) => item.id === entry.scopeId)?.managedHere) row.append(remove);
  else row.append(el("span", { className: "settings-hint", text: "Managed by the cluster" }));
  return row;
}
function poolOptions() {
  return pools.map((pool) => ({ value: pool.id, label: pool.name, detail: `Pool · ${pool.members.length} profile${pool.members.length === 1 ? "" : "s"}` }));
}
