// The AI-DLC wizard's optional first step: the person writes about the product and how they work, the System AI agent
// reads it with the project's automations, and the wizard's answers are filled in from that instead of the recommended
// ones. Everything stays a wizard answer: the person can change it, and nothing is saved before the plan is approved.
import { changeJob, jobName, linksOf, preselectExisting, tagged } from "./aidlc-import.js";
import { api } from "./api.js";
import { chosenReader, readerPicker } from "./aidlc-reader.js";
import { makeButton, makeNode } from "./relay-ui.js";
import { toast } from "./shell.js";

const POLL_MS = 1500;
const CHANNEL_NAMES = { none: "nowhere", ntfy: "ntfy", telegram: "Telegram", slack: "Slack", other: "another way" };
const CATEGORY_NAMES = { hotfix: "hotfixes", small_fix: "small fixes", non_user_facing: "non-user-facing changes", non_security: "non-security changes" };
const GUARDS = [["requireHumanSignoffForUserFacing", "user-facing changes"], ["requireHumanSignoffForSecurity", "security changes"], ["requireHumanSignoffOnAmbiguous", "ambiguous or large changes"]];

export const newIntake = () => ({ text: "", read: null, readWith: "", reader: {}, running: null, ready: null, notes: "", changes: [], reviews: [] });

/** Whether what is filled in came from this text and this model. */
const isRead = (intake) => intake.text === intake.read && intake.readWith === (intake.reader.chosen ?? "");

/** The wizard's Next button on this step: skipping, reading what was written, or going on. */
export function intakeNextLabel({ intake }) {
  if (!intake.text.trim()) return "Skip, use the recommended answers";
  if (intake.running) return "Continue without waiting";
  return isRead(intake) ? "Next" : "Read and fill in";
}

export const intakeNeedsReading = ({ intake }) => Boolean(intake.text.trim()) && !intake.running && !isRead(intake);

/** Sends the text and waits for the answers. A person who moved on gets them when they come back to this step. */
export async function readIntake(ctx) {
  const { wizard } = ctx;
  const { intake } = wizard;
  const url = `/api/projects/${encodeURIComponent(wizard.project.id)}/aidlc/intake`;
  const run = { text: intake.text };
  intake.running = run;
  ctx.rerender();
  try {
    await intake.reader.loading;
    const readWith = intake.reader.chosen ?? "";
    let state = await api(url, { method: "POST", body: JSON.stringify({ text: run.text, model: chosenReader(intake.reader) }) });
    while (state.working && ctx.wizard === wizard) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      state = await api(url);
    }
    await wizard.existingReady;
    if (ctx.wizard !== wizard) return;
    intake.running = null;
    if (state.error) { toast.error(state.error); }
    else intake.ready = { answers: state.answers, text: run.text, readWith };
  } catch (error) {
    intake.running = null;
    toast.error(error.message);
  }
  if (ctx.wizard !== wizard) return;
  if (wizard.step === "intake") ctx.rerender();
  else if (intake.ready) toast("Your answers are ready on the first step, “About you”.");
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function applyTools(wizard, tools = {}) {
  const { connections, labels } = wizard.config;
  const { code, tasks, ...others } = tools;
  if (code) Object.assign(connections.code, { provider: code.provider, notes: code.notes ?? "" });
  if (tasks) {
    const { pickup } = tasks;
    Object.assign(connections.tasks, { provider: tasks.provider, location: tasks.location ?? "", notes: tasks.notes ?? "" });
    if (pickup?.by === "label") { labels.aiTask = pickup.value; connections.tasks.pickup = { by: "label", value: "" }; }
    else if (pickup) connections.tasks.pickup = pickup;
  } else if (code && code.provider !== "other") connections.tasks.provider = code.provider;
  for (const [id, source] of Object.entries(others)) {
    Object.assign(connections[id], { provider: source.provider, location: source.location ?? "", notes: source.notes ?? "" });
  }
}

/** What the automations review says replaces the decision model's match, then clear matches are imported as usual. */
function applyReviews(wizard, reviews) {
  for (const item of wizard.existing) {
    item.matched ??= { suggestedSlot: item.suggestedSlot, confidence: item.confidence };
    const review = reviews.find(({ id }) => id === item.id);
    Object.assign(item, review ? { suggestedSlot: review.job, confidence: null, review: review.note } : { ...item.matched, review: undefined });
  }
  preselectExisting(wizard);
}

/** Starts from the recommended answers, so reading a changed text leaves nothing of the previous one behind. */
function apply(wizard, answers) {
  wizard.config = clone(wizard.defaults.config);
  wizard.bindings = clone(wizard.defaults.bindings);
  wizard.preselected.clear();
  const { config } = wizard;
  if (answers.localOnly !== undefined) wizard.bindings.automate = !answers.localOnly;
  if (answers.roles?.length) config.rolesPool = answers.roles;
  if (answers.scopes?.length) config.enabledScopes = answers.scopes;
  if (answers.defaultDepth) config.defaultDepth = answers.defaultDepth;
  if (answers.allowSkipPerConversation !== undefined) config.allowSkipPerConversation = answers.allowSkipPerConversation;
  for (const [id, enabled] of Object.entries(answers.modules ?? {})) config.modules[id].enabled = enabled;
  Object.assign(config.mergePolicy, answers.merge);
  applyTools(wizard, answers.tools);
  if (answers.notifications) {
    const { channel, destination = "" } = answers.notifications;
    wizard.bindings.notifications = { channel, serviceId: channel === "ntfy" ? wizard.ntfyServices[0]?.id ?? null : null, destination };
  }
  applyReviews(wizard, answers.existing);
  for (const slotKey of answers.jobsOff ?? []) if (!linksOf(wizard, slotKey).length) changeJob(wizard, slotKey, { enabled: false });
}

function toolChanges(wizard, before) {
  const { catalog, config } = wizard;
  const sources = [["code", "Code", catalog.codeHosts], ["tasks", "Tasks", catalog.taskTrackers], ...catalog.otherSources.map((source) => [source.id, source.title, source.tools])];
  const changes = sources.filter(([id]) => !same(config.connections[id], before.connections[id])).map(([id, title, tools]) => {
    const { provider, location, pickup } = config.connections[id];
    const picked = pickup?.value ? `, taken up by ${pickup.by} “${pickup.value}”` : "";
    return `${title}: ${tools.find((tool) => tool.id === provider).label}${location ? `, ${location}` : ""}${picked}`;
  });
  if (config.labels.aiTask !== before.labels.aiTask) changes.push(`A task is taken up by the label “${config.labels.aiTask}”`);
  return changes.map((text) => ["connections", text]);
}

function mergeChanges({ config }, before) {
  const policy = config.mergePolicy;
  const old = before.mergePolicy;
  const changes = [];
  if (!same(policy.autoMergeCategories, old.autoMergeCategories)) changes.push(`Merges by itself: ${policy.autoMergeCategories.map((id) => CATEGORY_NAMES[id]).join(", ") || "nothing"}`);
  for (const [key, text] of GUARDS) if (policy[key] !== old[key]) changes.push(`${policy[key] ? "Needs" : "No longer needs"} your signoff: ${text}`);
  if (!same(policy.protectedPaths, old.protectedPaths)) changes.push(`Protected paths: ${policy.protectedPaths.join(", ") || "none"}`);
  for (const [key, text] of [["maxAutoMergeChangedFiles", "files"], ["maxAutoMergeDiffLines", "changed lines"]]) if (policy[key] !== old[key]) changes.push(`Largest change merged by itself: ${policy[key]} ${text}`);
  return changes.map((text) => ["merge", text]);
}

/** Every answer that differs from the recommended one, read from the settings themselves, with the step it is on. */
function changedAnswers(wizard) {
  const { catalog, config, bindings } = wizard;
  const before = wizard.defaults.config;
  const names = (items, ids) => ids.map((id) => items.find((item) => item.id === id)?.label ?? id).join(", ");
  const changes = [];
  if (bindings.automate !== wizard.defaults.bindings.automate) changes.push(["connections", bindings.automate ? "With automations" : "Local only: no automations for now"]);
  if (!same(config.rolesPool, before.rolesPool)) changes.push(["roles", `Roles: ${names(catalog.roles, config.rolesPool)}`]);
  if (!same(config.enabledScopes, before.enabledScopes)) changes.push(["scopes", `Kinds of work: ${names(catalog.workTypes, config.enabledScopes)}`]);
  if (config.defaultDepth !== before.defaultDepth) changes.push(["scopes", `Depth: ${config.defaultDepth}`]);
  if (config.allowSkipPerConversation !== before.allowSkipPerConversation) changes.push(["scopes", `Skipping AI-DLC in a conversation: ${config.allowSkipPerConversation ? "allowed" : "not allowed"}`]);
  for (const module of catalog.modules) {
    const { enabled } = config.modules[module.id];
    if (enabled !== before.modules[module.id].enabled) changes.push(["modules", `${module.label}: ${enabled ? "on" : "off"}`]);
  }
  changes.push(...toolChanges(wizard, before), ...mergeChanges(wizard, before));
  const { notifications } = bindings;
  if (!same(notifications, wizard.defaults.bindings.notifications)) changes.push(["identities", `Notifications: ${CHANNEL_NAMES[notifications.channel]} ${notifications.destination}`.trim()]);
  for (const [slotKey, links] of Object.entries(bindings.existing)) changes.push(["import", `Imported as ${jobName(wizard, slotKey)}: ${links.map((link) => link.name).join(", ")}`]);
  const off = Object.entries(config.automations).filter(([slotKey, job]) => job.enabled === false && !bindings.existing[slotKey]);
  if (off.length) changes.push(["automations", `Not created: ${off.map(([slotKey]) => jobName(wizard, slotKey)).join(", ")}`]);
  return changes;
}

function takeAnswers(wizard) {
  const { intake } = wizard;
  const { answers, text, readWith } = intake.ready;
  apply(wizard, answers);
  Object.assign(intake, { ready: null, read: text, readWith, notes: answers.notes, changes: changedAnswers(wizard), reviews: answers.existing });
}

function results(ctx) {
  const { wizard } = ctx;
  const { intake } = wizard;
  const box = tagged(makeNode("div", "aidlc-flow"), "aidlc-intake-results");
  if (intake.notes) box.append(tagged(makeNode("p", "compact-copy", intake.notes), "aidlc-intake-notes"));
  box.append(makeNode("strong", "", intake.changes.length ? "Filled in differently from the recommended answers" : "Nothing called for a change. The recommended answers stay."));
  const list = tagged(makeNode("ul", "aidlc-preview-list"), "aidlc-intake-changes");
  intake.changes.forEach(([step, text], index) => {
    const item = makeNode("li", "", `${text} `);
    item.append(makeButton("Check", `aidlc-intake-check-${index}`, () => ctx.openStep(step)));
    list.append(item);
  });
  box.append(list);
  if (!intake.reviews.length) return box;
  const reviews = tagged(makeNode("ul", "aidlc-preview-list"), "aidlc-intake-reviews");
  for (const { id, job, note } of intake.reviews) {
    const name = wizard.existing.find((item) => item.id === id)?.name;
    reviews.append(makeNode("li", "", `${name}: ${job ? `does the job of ${jobName(wizard, job)}` : "does none of AI-DLC's jobs"}. ${note}`));
  }
  box.append(makeNode("strong", "", "Your automations, reviewed"), reviews);
  return box;
}

export function renderIntakeStep(container, ctx) {
  const { wizard } = ctx;
  const { intake } = wizard;
  if (intake.ready) takeAnswers(wizard);
  const input = tagged(makeNode("textarea"), "aidlc-intake-text");
  input.rows = 9;
  input.maxLength = 20000;
  input.value = intake.text;
  input.disabled = Boolean(intake.running);
  input.placeholder = "For example: We are three developers. The product is live with paying customers, and tests are thin around billing. I am the tech lead and also do product. Tasks are in Jira, project PAY. I want to approve anything users see. Look at my automations and keep the reviewer I already have.";
  input.addEventListener("input", () => { intake.text = input.value; ctx.paintNext(); });
  const label = makeNode("label", "aidlc-control", "The product and its state, how you see the process, your roles in the company, and anything else (optional)");
  label.append(input);
  const picker = readerPicker(intake.reader, wizard.project.id, { disabled: Boolean(intake.running), onChange: () => ctx.paintNext() });
  container.append(label, picker, makeNode("p", "compact-copy", "This model reads your text together with your automations and fills in the next steps. The text is not saved or committed. Do not include passwords or tokens. Reading again starts over from the recommended answers."));
  if (intake.running) container.append(tagged(makeNode("p", "aidlc-suggestion-banner", "Reading your text and reviewing your automations. This can take a minute or two."), "aidlc-intake-working"));
  else if (intake.read !== null) container.append(results(ctx));
}
