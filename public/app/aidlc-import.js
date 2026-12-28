// The AI-DLC wizard's "Your automations" step: brings automations the project already has into the process, so
// AI-DLC does not create a second one for the same job. Importing only points at them; nothing in them changes.
import { makeButton, makeNode } from "./relay-ui.js";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** From here on the decision model's match is imported without asking; below it the person decides. */
const SURE = 0.7;
export const tagged = (node, testid) => { node.dataset.testid = testid; return node; };
const plural = (count, unit) => count === 1 ? unit : `${count} ${unit}s`;
export const clock = (schedule) => `${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`;

export function scheduleText(schedule) {
  if (schedule.frequency === "minutely") return `Every ${plural(schedule.intervalMinutes, "minute")}`;
  if (schedule.frequency === "hourly") return `Every ${plural(schedule.intervalHours, "hour")}`;
  if (schedule.frequency === "daily") return `Every day at ${[clock(schedule), ...(schedule.additionalTimes ?? [])].join(", ")} (${schedule.timezone})`;
  if (schedule.frequency === "weekly") return `Every ${WEEKDAYS[schedule.weekday]} at ${clock(schedule)} (${schedule.timezone})`;
  return "On its own schedule";
}

export const startText = (automation) => automation.trigger === "schedule" ? scheduleText(automation.schedule) : "When its webhook is called";

/** Creates the project's settings for one job the first time something about it changes. */
export function changeJob(wizard, slotKey, changes) {
  const { automations } = wizard.config;
  automations[slotKey] = { enabled: true, ...automations[slotKey], ...changes };
}

const jobsOf = (wizard) => wizard.catalog.modules.flatMap((module) => module.jobs);
export const jobName = (wizard, slotKey) => jobsOf(wizard).find((job) => job.slotKey === slotKey).name.replace("AI-DLC ", "");
export const linksOf = (wizard, slotKey) => wizard.bindings.existing[slotKey] ?? [];
const jobsDoneBy = (wizard, id) => Object.entries(wizard.bindings.existing).filter(([, links]) => links.some((link) => link.id === id)).map(([slotKey]) => slotKey);

/** An imported job needs its kind of work on. Switching that on must not make AI-DLC add the other jobs in it. */
export function keepImportedOn(wizard, modules = wizard.catalog.modules) {
  for (const module of modules) {
    if (wizard.config.modules[module.id].enabled || !module.jobs.some((job) => linksOf(wizard, job.slotKey).length)) continue;
    wizard.config.modules[module.id].enabled = true;
    for (const { slotKey } of module.jobs) if (!linksOf(wizard, slotKey).length) changeJob(wizard, slotKey, { enabled: false });
  }
}

export function importAs(wizard, item, slotKey) {
  const links = linksOf(wizard, slotKey);
  if (!links.some((link) => link.id === item.id)) wizard.bindings.existing[slotKey] = [...links, { id: item.id, nodeId: item.nodeId, name: item.name }];
  changeJob(wizard, slotKey, { enabled: true });
  keepImportedOn(wizard, wizard.catalog.modules.filter((module) => module.jobs.some((job) => job.slotKey === slotKey)));
}

/** The job is nobody's afterwards when it was the last one: AI-DLC starts it only when the person says so. */
export function removeImport(wizard, id, slotKey) {
  const links = linksOf(wizard, slotKey).filter((link) => link.id !== id);
  if (links.length) { wizard.bindings.existing[slotKey] = links; return; }
  delete wizard.bindings.existing[slotKey];
  changeJob(wizard, slotKey, { enabled: false });
}

/** Imports what clearly does one of the jobs already, unless AI-DLC runs that job or the person switched it off. */
export function preselectExisting(wizard) {
  const found = wizard.existing.filter(({ enabled, suggestedSlot: slot, confidence }) => slot && enabled && (confidence === null || confidence >= SURE)
    && !linksOf(wizard, slot).length && wizard.config.automations[slot]?.enabled !== false && !wizard.managed.some((managed) => managed.slotKey === slot));
  for (const item of found) {
    importAs(wizard, item, item.suggestedSlot);
    wizard.preselected.add(item.id);
  }
}

/** Handing over works only when the automation that builds tasks waits for the same label. */
export function pickupWarning(ctx, slotKey, item) {
  const { connections, labels } = ctx.wizard.config;
  const wanted = connections.tasks.pickup.by === "label" ? labels.aiTask : connections.tasks.pickup.value;
  if (slotKey !== "core.issue_implementer" || !wanted || item.instructions.toLowerCase().includes(wanted.toLowerCase())) return null;
  const note = tagged(makeNode("div", "aidlc-warning", `Its instructions do not mention “${wanted}”, which AI-DLC gives a task to hand it over. If it waits for something else, set that in Tools & accounts. `), `aidlc-pickup-warning-${item.id}`);
  note.append(makeButton("Open Tools & accounts", `aidlc-pickup-warning-open-${item.id}`, () => ctx.openStep("connections")));
  return note;
}

function verdict(wizard, item) {
  if (item.review !== undefined) return `From your intake review: ${item.suggestedSlot ? `does the job of ${jobName(wizard, item.suggestedSlot)}` : "does none of AI-DLC's jobs"}. ${item.review}`;
  if (!item.suggestedSlot) return item.confidence === null ? "Its name fits none of AI-DLC's jobs." : "It does something AI-DLC has no job for.";
  const job = jobName(wizard, item.suggestedSlot);
  if (item.confidence === null) return `Its name fits ${job}.`;
  return `${item.confidence >= SURE ? "Does the same job as" : "Might do the same job as"} ${job} (${Math.round(item.confidence * 100)}% sure).`;
}

function importCard(ctx, item) {
  const { wizard } = ctx;
  const jobs = jobsDoneBy(wizard, item.id);
  const card = tagged(makeNode("div", `aidlc-option-card aidlc-automation-card${jobs.length ? " selected" : ""}`), `aidlc-import-${item.id}`);
  const head = makeNode("div", "aidlc-option-head");
  head.append(makeNode("strong", "", item.name), makeNode("span", "aidlc-badge", jobs.length ? `Imported${item.enabled ? "" : " · off now"}` : item.enabled ? "Separate" : "Separate · off now"));
  const select = tagged(makeNode("select"), `aidlc-import-as-${item.id}`);
  select.ariaLabel = `Part ${item.name} has in the process`;
  select.append(new Option("Keep it separate from the process", ""), ...jobsOf(wizard).map((job) => new Option(`Import as: ${jobName(wizard, job.slotKey)}`, job.slotKey)));
  select.value = jobs[0] ?? "";
  select.addEventListener("change", () => {
    for (const slotKey of jobs) removeImport(wizard, item.id, slotKey);
    if (select.value) importAs(wizard, item, select.value);
    wizard.preselected.delete(item.id);
    ctx.rerender();
  });
  card.append(head, makeNode("div", "compact-copy", `${startText(item)} · on ${item.nodeName}`), tagged(makeNode("div", "aidlc-example", verdict(wizard, item)), `aidlc-import-verdict-${item.id}`), select);
  if (jobs.length > 1) card.append(makeNode("div", "aidlc-example", `It does ${jobs.map((slotKey) => jobName(wizard, slotKey)).join(" and ")}.`));
  const warning = jobs.map((slotKey) => pickupWarning(ctx, slotKey, item)).find(Boolean);
  if (warning) card.append(warning);
  const details = makeNode("details");
  details.append(makeNode("summary", "", "What it is told to do"), makeNode("pre", "aidlc-import-text", item.instructions || item.description || "No instructions."));
  card.append(details);
  return card;
}

/** The jobs none of the person's automations does, in the kinds of work that are on. */
function missingJobs(ctx, count) {
  const { wizard } = ctx;
  const open = wizard.catalog.modules.filter((module) => wizard.config.modules[module.id].enabled).flatMap((module) => module.jobs).filter((job) => !linksOf(wizard, job.slotKey).length);
  if (!open.length || !count) return [];
  const isOn = (job) => wizard.config.automations[job.slotKey]?.enabled !== false;
  const on = open.filter(isOn).length;
  const select = tagged(makeNode("select"), "aidlc-missing-jobs");
  if (on && on < open.length) select.append(new Option("Some of them (see Automations)", "some"));
  select.append(new Option("AI-DLC creates them", "aidlc"), new Option("Leave them off, use only my automations", "off"));
  select.value = !on ? "off" : on < open.length ? "some" : "aidlc";
  select.addEventListener("change", () => {
    for (const job of open) changeJob(wizard, job.slotKey, { enabled: select.value === "aidlc" });
    ctx.rerender();
  });
  const label = makeNode("label", "aidlc-control", `Jobs none of yours does: ${open.map((job) => jobName(wizard, job.slotKey)).join(", ")}`);
  label.append(select);
  return [label];
}

export async function renderImportStep(container, ctx) {
  const { wizard } = ctx;
  const list = tagged(makeNode("div", "aidlc-flow", "Reading your automations and comparing what they do with AI-DLC's jobs…"), "aidlc-import-list");
  container.append(list);
  await wizard.existingReady;
  if (!list.isConnected) return;
  const { existing } = wizard;
  const imported = existing.filter((item) => jobsDoneBy(wizard, item.id).length);
  const rest = existing.filter((item) => !imported.includes(item));
  list.replaceChildren(tagged(makeNode("p", "compact-copy", existing.length
    ? `${imported.length} of your ${plural(existing.length, "automation")} ${imported.length === 1 ? "is" : "are"} imported. An imported automation does its job in the process, so AI-DLC creates none for it. It keeps its own instructions, trigger and accounts.`
    : "This project has no automations of its own yet, so there is nothing to import."), "aidlc-import-summary"));
  if (wizard.existingErrors.length) list.append(makeNode("p", "aidlc-warning", `Some automations could not be read. ${wizard.existingErrors.join(" ")}`));
  if (wizard.comparedByName) list.append(tagged(makeNode("p", "aidlc-warning", "Compared by name only, because the decision model did not answer. Check it in Settings → System AI, then reopen this wizard."), "aidlc-import-by-name"));
  list.append(...missingJobs(ctx, existing.length), ...[...imported, ...rest.filter((item) => item.suggestedSlot), ...rest.filter((item) => !item.suggestedSlot)].map((item) => importCard(ctx, item)));
}
