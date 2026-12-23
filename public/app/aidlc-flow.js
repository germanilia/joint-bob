// The AI-DLC wizard's Automations step: how work moves through the project, who does each job (AI-DLC, an
// automation the project already has, or nobody) and what starts it. `ctx` is what the wizard shares:
// { wizard, codeHost(), taskTracker(), loadPreview(), rerender(), showConnections(connections, leftovers) }.
import { api } from "./api.js";
import { makeButton, makeNode, makeTwoStepButton } from "./relay-ui.js";
import { secretAccounts } from "./secrets.js";
import { toast } from "./shell.js";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FREQUENCIES = [["minutely", "Every few minutes"], ["hourly", "Every few hours"], ["daily", "Every day"], ["weekly", "Every week"]];
const TIME = "([01][0-9]|2[0-3]):[0-5][0-9]";
const clock = (schedule) => `${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`;
const plural = (count, unit) => count === 1 ? unit : `${count} ${unit}s`;
const tagged = (node, testid) => { node.dataset.testid = testid; return node; };

/** What makes the AI start a task, as the end of "when a task …". */
export function pickupText(config) {
  const { by, value } = config.connections.tasks.pickup;
  if (by === "status") return `is moved to “${value || "…"}”`;
  if (by === "assignee") return `is assigned to “${value || "…"}”`;
  return `has the label “${config.labels.aiTask}”`;
}

export function scheduleText(schedule) {
  if (schedule.frequency === "minutely") return `Every ${plural(schedule.intervalMinutes, "minute")}`;
  if (schedule.frequency === "hourly") return `Every ${plural(schedule.intervalHours, "hour")}`;
  if (schedule.frequency === "daily") return `Every day at ${[clock(schedule), ...(schedule.additionalTimes ?? [])].join(", ")} (${schedule.timezone})`;
  if (schedule.frequency === "weekly") return `Every ${WEEKDAYS[schedule.weekday]} at ${clock(schedule)} (${schedule.timezone})`;
  return "On its own schedule";
}

const startText = (automation) => automation.trigger === "schedule" ? scheduleText(automation.schedule) : "When its webhook is called";
const settingsOf = (ctx, slotKey) => ctx.wizard.config.automations[slotKey];
const managedOf = (ctx, slotKey) => ctx.wizard.managed.find((item) => item.slotKey === slotKey);
const linkOf = (ctx, slotKey) => ctx.wizard.bindings.existing[slotKey];
const moduleOn = (ctx, automation) => ctx.wizard.config.modules[automation.moduleId].enabled;

/** "aidlc", "existing" or "nobody". */
function doneBy(ctx, automation) {
  if (!moduleOn(ctx, automation)) return "nobody";
  if (linkOf(ctx, automation.slotKey)) return "existing";
  return settingsOf(ctx, automation.slotKey)?.enabled === false ? "nobody" : "aidlc";
}

/** Creates the project's settings for one automation the first time something about it changes. */
function change(ctx, slotKey, changes) {
  const { automations } = ctx.wizard.config;
  automations[slotKey] = { enabled: true, ...automations[slotKey], ...changes };
}

const linkTo = (item) => ({ id: item.id, nodeId: item.nodeId, name: item.name });

/**
 * Jobs one of the project's automations seems to do already are left to it, unless the person decided otherwise
 * before. Nothing AI-DLC adds then runs next to it.
 */
export function preselectExisting(wizard) {
  for (const item of wizard.existing) {
    const slot = item.suggestedSlot;
    if (!slot || !item.enabled || wizard.bindings.existing[slot] || wizard.config.automations[slot]?.enabled === false) continue;
    if (wizard.managed.some((managed) => managed.slotKey === slot)) continue;
    wizard.bindings.existing[slot] = linkTo(item);
    wizard.preselected.add(slot);
  }
}

// ── What starts it ──────────────────────────────────────────────────────────────────────────────────

function numberInput(value, max, label, testid, onChange) {
  const input = tagged(makeNode("input"), testid);
  Object.assign(input, { type: "number", min: "1", max: String(max), value: String(value), required: true, ariaLabel: label });
  input.addEventListener("change", () => { if (input.reportValidity()) onChange(Number(input.value)); });
  return input;
}

function timesInput(value, many, label, testid, onChange) {
  const input = tagged(makeNode("input"), testid);
  Object.assign(input, { value, required: true, pattern: many ? `${TIME}(, *${TIME})*` : TIME, title: many ? "Times such as 08:00, 15:00" : "A time such as 08:00", ariaLabel: label });
  input.addEventListener("change", () => { if (input.reportValidity()) onChange([...new Set(input.value.split(",").map((time) => time.trim()))]); });
  return input;
}

function selectInput(options, value, label, testid, onChange) {
  const select = tagged(makeNode("select"), testid);
  select.append(...options.map(([id, text]) => new Option(text, id)));
  select.value = value;
  select.ariaLabel = label;
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

function scheduleRow(ctx, automation) {
  const { slotKey } = automation;
  const schedule = settingsOf(ctx, slotKey)?.schedule ?? automation.schedule;
  const save = (next) => { change(ctx, slotKey, { schedule: next }); ctx.rerender(); };
  const base = { hour: schedule.hour, minute: schedule.minute, weekday: schedule.weekday, timezone: schedule.timezone };
  const starts = { minutely: { intervalMinutes: 30 }, hourly: { intervalHours: 1 }, daily: {}, weekly: {} };
  const known = FREQUENCIES.some(([id]) => id === schedule.frequency);
  const row = makeNode("div", "aidlc-automation-schedule");
  row.append(selectInput(known ? FREQUENCIES : [[schedule.frequency, "Its own schedule"], ...FREQUENCIES], schedule.frequency, `How often ${automation.name} runs`, `aidlc-automation-frequency-${slotKey}`,
    (frequency) => save({ frequency, ...base, ...starts[frequency] })));
  const testid = `aidlc-automation-schedule-${slotKey}`;
  if (schedule.frequency === "minutely") row.append("every", numberInput(schedule.intervalMinutes, 1440, `Minutes between runs of ${automation.name}`, testid, (intervalMinutes) => save({ ...schedule, intervalMinutes })), "minutes");
  if (schedule.frequency === "hourly") row.append("every", numberInput(schedule.intervalHours, 168, `Hours between runs of ${automation.name}`, testid, (intervalHours) => save({ ...schedule, intervalHours })), "hours");
  if (schedule.frequency === "weekly") row.append("on", selectInput(WEEKDAYS.map((day, index) => [String(index), day]), String(schedule.weekday), `Day ${automation.name} runs`, `aidlc-automation-weekday-${slotKey}`, (weekday) => save({ ...schedule, weekday: Number(weekday) })));
  if (schedule.frequency === "daily" || schedule.frequency === "weekly") {
    const daily = schedule.frequency === "daily";
    const zones = [...new Set([schedule.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"])];
    row.append("at", timesInput([clock(schedule), ...(schedule.additionalTimes ?? [])].join(", "), daily, `Times ${automation.name} runs`, testid, ([first, ...others]) => {
      const [hour, minute] = first.split(":").map(Number);
      const { additionalTimes: _previous, ...rest } = schedule;
      save({ ...rest, hour, minute, ...(others.length ? { additionalTimes: others } : {}) });
    }), selectInput(zones.map((zone) => [zone, zone]), schedule.timezone, `Timezone of ${automation.name}`, `aidlc-automation-timezone-${slotKey}`, (timezone) => save({ ...schedule, timezone })));
  }
  return row;
}

function connectionLine(ctx, automation) {
  const line = tagged(makeNode("div", "aidlc-connection-line"), `aidlc-automation-connect-${automation.slotKey}`);
  const managed = managedOf(ctx, automation.slotKey);
  const places = automation.connect.join("; ");
  if (managed?.webhook.trigger !== "webhook") {
    line.append(ctx.wizard.connect && ctx.canConnect() ? `When you save, Joint Bob creates the webhook. What it cannot create, you add in: ${places}.` : `When you save, you get an address to add in: ${places}.`);
    return line;
  }
  line.append(managed.connectedTo.length ? `Connected: Joint Bob created the webhook in ${managed.connectedTo.join(" and ")}. ` : `Joint Bob did not create a webhook for it. If you added its address yourself, it works and you can leave it. Otherwise add it in: ${places}. `);
  if (ctx.canConnect()) {
    line.append(makeTwoStepButton({
      label: managed.connectedTo.length ? "Connect again…" : "Create the webhook for me…", armedLabel: "Make a new address? The old one stops working", testid: `aidlc-automation-connect-button-${automation.slotKey}`,
      onConfirm: async () => {
        try {
          const result = await api(`/api/projects/${encodeURIComponent(ctx.wizard.project.id)}/aidlc/automations/${automation.slotKey}/connect`, { method: "POST", body: "{}" });
          ctx.wizard.managed = result.managedAutomations;
          ctx.showConnections([result.connection], result.leftovers);
          ctx.rerender();
        } catch (error) { toast.error(error.message); }
      },
    }));
  }
  return line;
}

// ── One job ─────────────────────────────────────────────────────────────────────────────────────────

/** The full instructions, editable; only a text that differs from the built-in one is saved. */
function promptEditor(ctx, automation) {
  const details = tagged(makeNode("details"), `aidlc-automation-edit-${automation.slotKey}`);
  // A redraw keeps the texts the person opened.
  details.open = ctx.wizard.openSlots.has(automation.slotKey);
  details.addEventListener("toggle", () => { ctx.wizard.openSlots[details.open ? "add" : "delete"](automation.slotKey); });
  const summary = makeNode("summary");
  const wrap = makeNode("div", "aidlc-flow-edit");
  const label = makeNode("label", "", "Instructions the agent follows");
  const text = tagged(makeNode("textarea"), `aidlc-automation-prompt-${automation.slotKey}`);
  text.rows = 10;
  text.maxLength = 20000;
  text.value = settingsOf(ctx, automation.slotKey)?.prompt ?? automation.instructions;
  label.append(text);
  const note = makeNode("p", "muted compact-copy");
  const reset = makeButton("Reset to built-in", `aidlc-automation-reset-${automation.slotKey}`, () => { text.value = automation.instructions; save(); });
  const paint = (own) => {
    reset.hidden = !own;
    summary.textContent = own ? "Instructions (your own text)" : "Instructions";
    note.textContent = own ? "Your own text. Later changes to tools, triggers, merge rules or labels do not update it." : "Built-in text. It follows your tools, trigger, merge rules and labels.";
  };
  const save = () => {
    const own = text.value.trim() && text.value.trim() !== automation.instructions.trim();
    change(ctx, automation.slotKey, { prompt: own ? text.value.trim() : undefined });
    paint(own);
  };
  text.addEventListener("input", save);
  paint(Boolean(settingsOf(ctx, automation.slotKey)?.prompt));
  const labels = automation.secretAccountIds.map((id) => secretAccounts.find((account) => account.id === id)?.label ?? id);
  wrap.append(label, note, reset, makeNode("div", "aidlc-example", labels.length ? `Signs in with: ${labels.join(", ")}` : "No account chosen. Choose one in Accounts & notifications."));
  if (automation.notifies) wrap.append(makeNode("div", "aidlc-example", "Where its messages go is set in Accounts & notifications. That is added when it runs and stays out of the repository."));
  details.append(summary, wrap);
  return details;
}

function statusText(ctx, automation, by) {
  const managed = managedOf(ctx, automation.slotKey);
  if (by === "existing") return managed ? "Yours · AI-DLC's is removed when you save" : "Yours";
  if (by === "nobody") return managed ? "Removed when you save" : "Off";
  if (!managed) return "Created when you save";
  return managed.webhook.enabled ? "Running" : "Paused in Automations";
}

function doneBySelect(ctx, automation, by) {
  const { slotKey } = automation;
  const link = linkOf(ctx, slotKey);
  const options = ctx.wizard.existing.map((item) => [item.id, `My automation: ${item.name}${item.enabled ? "" : " (off)"} · ${item.nodeName}`]);
  if (link && !ctx.wizard.existing.some((item) => item.id === link.id)) options.push([link.id, `My automation: ${link.name} (not found)`]);
  const select = selectInput([["aidlc", "AI-DLC creates and runs it"], ...options, ["nobody", "Nobody, leave it off"]], by === "existing" ? link.id : by, `Who does ${automation.name}`, `aidlc-automation-by-${slotKey}`, (value) => {
    ctx.wizard.preselected.delete(slotKey);
    delete ctx.wizard.bindings.existing[slotKey];
    const item = ctx.wizard.existing.find((candidate) => candidate.id === value);
    if (item) ctx.wizard.bindings.existing[slotKey] = linkTo(item);
    change(ctx, slotKey, { enabled: value !== "nobody" });
    ctx.rerender();
  });
  const label = makeNode("label", "aidlc-control", "Done by");
  label.append(select);
  return label;
}

function existingDetails(ctx, automation) {
  const link = linkOf(ctx, automation.slotKey);
  const item = ctx.wizard.existing.find((candidate) => candidate.id === link.id);
  if (!item) return makeNode("p", "aidlc-warning", `“${link.name}” was not found. It may be deleted, or its machine is away. Until you choose again, nobody does this job.`);
  const found = ctx.wizard.preselected.has(automation.slotKey) ? "Found in this project and chosen for you, because its name fits. " : "";
  return makeNode("p", "compact-copy", `${found}Starts: ${startText(item)}. AI-DLC only points at it and never changes or deletes it.${item.enabled ? "" : " It is off now."}`);
}

function ownDetails(ctx, automation) {
  const { slotKey } = automation;
  const nodes = [];
  const twin = ctx.wizard.existing.find((item) => item.suggestedSlot === slotKey && item.enabled);
  if (twin) nodes.push(tagged(makeNode("p", "aidlc-warning", `You already have “${twin.name}”, which looks like the same job. Both would run. Choose it under “Done by” unless you want both.`), `aidlc-automation-twin-${slotKey}`));
  const starts = makeNode("label", "aidlc-control", "Starts");
  starts.append(selectInput([["webhook", "At once, when it happens (webhook)"], ["schedule", "On a schedule: it looks for work"]], automation.trigger, `What starts ${automation.name}`, `aidlc-automation-trigger-${slotKey}`, (trigger) => {
    change(ctx, slotKey, { trigger: trigger === automation.builtInTrigger ? undefined : trigger });
    ctx.rerender();
  }));
  nodes.push(starts, automation.trigger === "schedule" ? scheduleRow(ctx, automation) : connectionLine(ctx, automation), promptEditor(ctx, automation));
  return nodes;
}

function jobRow(ctx, automation) {
  const by = doneBy(ctx, automation);
  const card = tagged(makeNode("div", `aidlc-option-card aidlc-automation-card${by === "nobody" ? "" : " selected"}`), `aidlc-automation-${automation.slotKey}`);
  const head = makeNode("div", "aidlc-option-head");
  head.append(makeNode("strong", "", automation.name.replace("AI-DLC ", "")), tagged(makeNode("span", "aidlc-badge", statusText(ctx, automation, by)), `aidlc-automation-status-${automation.slotKey}`));
  card.append(head, makeNode("div", "", automation.description), doneBySelect(ctx, automation, by));
  if (by === "existing") card.append(existingDetails(ctx, automation));
  if (by === "aidlc") card.append(...ownDetails(ctx, automation));

  const schedule = settingsOf(ctx, automation.slotKey)?.schedule ?? automation.schedule;
  const linked = by === "existing" && ctx.wizard.existing.find((item) => item.id === linkOf(ctx, automation.slotKey).id);
  const when = by === "existing" ? (linked ? startText(linked) : "Unknown")
    : automation.trigger === "webhook" ? automation.when
      : automation.builtInTrigger === "schedule" ? scheduleText(schedule) : `${scheduleText(schedule)} it checks for this: ${automation.when[0].toLowerCase()}${automation.when.slice(1)}`;
  const box = (title, text) => { const node = makeNode("div", "aidlc-flow-end"); node.append(makeNode("strong", "", title), text); return node; };
  const arrow = () => { const node = makeNode("span", "aidlc-flow-arrow", "→"); node.ariaHidden = "true"; return node; };
  const row = makeNode("div", `aidlc-flow-row${by === "nobody" ? " off" : ""}`);
  row.append(box("When", when), arrow(), card, arrow(), box("Then", automation.then));
  return row;
}

function lane(ctx, module, automations) {
  const on = ctx.wizard.config.modules[module.id].enabled;
  const section = makeNode("section", `aidlc-flow-lane${on ? "" : " off"}`);
  const head = makeNode("label", "aidlc-option-title");
  const input = tagged(makeNode("input"), `aidlc-lane-${module.id}`);
  input.type = "checkbox";
  input.checked = on;
  input.addEventListener("change", () => { ctx.wizard.config.modules[module.id].enabled = input.checked; ctx.rerender(); });
  head.append(input, module.label);
  section.append(head, makeNode("p", "muted compact-copy", module.summary));
  if (on) section.append(...automations.map((automation) => jobRow(ctx, automation)));
  return section;
}

// ── The whole picture ───────────────────────────────────────────────────────────────────────────────

function overview(ctx, automations) {
  const { config } = ctx.wizard;
  const host = ctx.codeHost();
  const who = (slotKey) => {
    const automation = automations.find((item) => item.slotKey === slotKey);
    const by = doneBy(ctx, automation);
    return by === "existing" ? `Your automation “${linkOf(ctx, slotKey).name}”` : by === "aidlc" ? "AI-DLC" : "You (no automation)";
  };
  const autoMerge = host.hasMergeGate && config.mergePolicy.autoMergeCategories.length && doneBy(ctx, automations.find((item) => item.slotKey === "core.pr_reviewer")) === "aidlc";
  const steps = [
    ["Plan", "You", "In a conversation managed with AI-DLC. At the end you choose Hand off."],
    ["Task", "The agent you planned with", `Creates a ${ctx.taskTracker().item} with the plan. A task starts when it ${pickupText(config)}.`],
    ["Build", who("core.issue_implementer"), `Writes and tests the code, then opens a ${host.change}.`],
    ["Review", who("core.pr_reviewer"), "Reads the change, runs tests, approves it or asks for fixes."],
    ["Merge", autoMerge ? "GitHub for small safe changes, you for the rest" : "You", autoMerge ? "Your rules are in Merge classification." : `You merge the ${host.change}.`],
  ];
  const list = tagged(makeNode("ol", "aidlc-overview"), "aidlc-overview");
  list.append(...steps.map(([title, person, text]) => {
    const item = makeNode("li");
    item.append(makeNode("strong", "", title), makeNode("span", "aidlc-overview-who", person), makeNode("span", "", text));
    return item;
  }));
  return list;
}

function otherAutomations(ctx, automations) {
  const linked = new Set(Object.values(ctx.wizard.bindings.existing).map((link) => link.id));
  const others = ctx.wizard.existing.filter((item) => !linked.has(item.id));
  const section = tagged(makeNode("section", "aidlc-flow-lane"), "aidlc-other-automations");
  section.append(makeNode("strong", "", `Other automations in this project (${others.length})`),
    makeNode("p", "muted compact-copy", others.length ? "They keep running as they are. AI-DLC never changes them. If one does a job above, choose it there under “Done by”." : "None besides the ones above."));
  const list = makeNode("ul", "aidlc-preview-list");
  list.append(...others.map((item) => makeNode("li", "", `${item.name}: ${startText(item)} · on ${item.nodeName}${item.enabled ? "" : " · off"}`)));
  section.append(list);
  return section;
}

export async function renderAutomationsStep(container, ctx) {
  let map = container.querySelector(":scope > .aidlc-flow");
  if (!map) {
    map = tagged(makeNode("div", "aidlc-flow", "Loading automations…"), "aidlc-automations-list");
    container.replaceChildren(map);
  }
  const { wizard } = ctx;
  const drawing = wizard.drawing = {};
  const { automations, missing } = await ctx.loadPreview();
  // A later change is already being drawn, or the person moved to another step.
  if (wizard.drawing !== drawing || !map.isConnected) return;
  const focused = map.contains(document.activeElement) ? document.activeElement.dataset.testid : null;
  map.replaceChildren(overview(ctx, automations));
  if (missing) map.prepend(ctx.unfinishedNote(missing));
  if (wizard.existingErrors.length) map.append(tagged(makeNode("p", "aidlc-warning", `Some automations of this project could not be read, so check for duplicates before you save. ${wizard.existingErrors.join(" ")}`), "aidlc-existing-errors"));
  if (ctx.canConnect()) {
    const label = makeNode("label", "checkbox-row");
    const input = tagged(makeNode("input"), "aidlc-connect-checkbox");
    input.type = "checkbox";
    input.checked = wizard.connect;
    input.addEventListener("change", () => { wizard.connect = input.checked; ctx.rerender(); });
    label.append(input, "Create the webhooks for me when I save");
    map.append(label);
  }
  map.append(...wizard.catalog.modules.map((module) => lane(ctx, module, automations.filter((item) => item.moduleId === module.id))), otherAutomations(ctx, automations));
  if (focused) map.querySelector(`[data-testid="${focused}"]`)?.focus();
}

/** What a save connected, and each address the person still has to add. The addresses are shown this once. */
export function connectionResults(connections, leftovers, failed) {
  const nodes = [
    ...failed.map(({ name, error }) => makeNode("p", "aidlc-warning", `${name} was not changed: ${error.replace(/\.$/, "")}. Save again to finish it.`)),
    ...leftovers.map((text) => makeNode("p", "aidlc-warning", text)),
  ];
  for (const connection of connections) {
    const box = tagged(makeNode("div", "aidlc-connection"), `aidlc-connection-${connection.slotKey}`);
    box.append(makeNode("strong", "", connection.name));
    for (const place of connection.places) box.append(makeNode("span", "", place.connected ? `✓ Connected: ${place.place}` : `Add the address yourself in: ${place.place}.${place.problem ? ` ${place.problem}.` : ""}`));
    if (connection.address) {
      const row = makeNode("div", "aidlc-automation-schedule");
      const address = tagged(makeNode("input", "aidlc-address"), `aidlc-address-${connection.slotKey}`);
      address.readOnly = true;
      address.value = connection.address;
      address.ariaLabel = `Address of ${connection.name}`;
      row.append(address, makeButton("Copy", `aidlc-address-copy-${connection.slotKey}`, () => navigator.clipboard.writeText(connection.address).then(() => toast("Address copied"), () => { address.select(); toast("Press copy on your keyboard"); })));
      box.append(row, makeNode("span", "aidlc-example", "Copy it now: it is shown only once. Anyone who has it can start this automation."));
    }
    nodes.push(box);
  }
  return nodes;
}
