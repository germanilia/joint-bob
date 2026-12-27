// Reports about a project's AWS costs: the ones that were made, one made now, and the ones that are made and sent by a
// schedule.
import { dayLabel, dollars } from "./aws-cost-charts.js";
import { askablePanel, itemTools, named } from "./aws-costs-bob.js";
import { accountsField, channelsField, createEditList, localTimezone, scheduleField } from "./aws-costs-fields.js";
import { accountWords, ago, ahead, channelWords, createPager, el, nothing, periodName, PERIODS, refill, scheduleWords } from "./aws-costs-format.js";
import { field, input, select } from "./automation-trigger.js";
import { makeButton, makeTwoStepButton } from "./relay-ui.js";

const SECTIONS = [["summary", "Summary by the AI"], ["forecast", "Forecast"], ["trend", "Cost a day"], ["services", "Services"], ["regions", "Regions"], ["accounts", "Accounts"], ["anomalies", "Anomalies"], ["changes", "What changed"], ["resources", "Most expensive resources"], ["idle", "Looks unused"], ["alerts", "Alerts"]];
const FIRST_SECTIONS = ["summary", "forecast", "trend", "services", "anomalies", "changes", "resources", "idle"];

/** What a report is about: its name, its period, its accounts and its parts. */
function contentFields(ctx, testid, content) {
  const name = input("text", { maxLength: 120, dir: "auto", value: content.name }), period = select(PERIODS), about = accountsField(ctx, testid, content.accounts);
  const parts = SECTIONS.map(([value, label]) => ({ value, box: input("checkbox"), label }));
  period.value = content.period;
  for (const { value, box } of parts) Object.assign(box, { checked: content.sections.includes(value) }).dataset.testid = `${testid}-section-${value}`;
  return {
    elements: [el("div", { className: "atab-grid" }, field("Name", name, `${testid}-name`), field("Period", period, `${testid}-period`)), about.element, el("fieldset", { className: "aws-fieldset aws-sections" }, el("legend", {}, "What it has"), parts.map(({ box, label }) => el("label", {}, box, label)))],
    read() {
      const sections = parts.filter(({ box }) => box.checked).map(({ value }) => value);
      if (!name.value.trim()) throw new Error("Give the report a name");
      if (!sections.length) throw new Error("Choose at least one part");
      return { name: name.value.trim(), accounts: about.read(), period: period.value, sections };
    },
  };
}

function planEditor(ctx, plan) {
  const content = contentFields(ctx, "aws-plan", plan), schedule = scheduleField(ctx, "aws-plan-schedule"), channels = channelsField(ctx, "aws-plan");
  schedule.fill(plan.schedule);
  channels.fill(plan.channels);
  return {
    element: el("div", { className: "atab-stack" }, ...content.elements, el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "When"), schedule.element), el("fieldset", { className: "aws-fieldset" }, el("legend", {}, "Where to"), channels.element)),
    read: () => ({ ...content.read(), schedule: schedule.read(), channels: channels.read() }),
  };
}

const firstPlan = () => ({
  id: crypto.randomUUID(), name: "Weekly AWS costs", accounts: [], period: "last-7-days", sections: FIRST_SECTIONS, enabled: true, channels: { inApp: true, push: true, ntfy: null, telegram: null },
  schedule: { frequency: "weekly", hour: 9, minute: 0, weekday: 1, timezone: localTimezone() },
});

/** A report made now. It joins the list when it is ready, which can take the AI a few minutes. */
function makeNow(ctx) {
  const content = contentFields(ctx, "aws-report", { name: "AWS costs", accounts: [], period: "last-30-days", sections: FIRST_SECTIONS }), problem = el("p", { className: "aws-error", attrs: { role: "alert" } }), state = el("p", { className: "aws-note", attrs: { role: "status" }, testid: "aws-report-state" });
  const make = makeButton("Make the report", "aws-report-make", async () => {
    let wanted;
    try { wanted = content.read(); } catch (error) { problem.textContent = error.message; return; }
    problem.textContent = "";
    await ctx.ask("create-report", { content: wanted });
  }, "primary compact");
  return {
    element: el("div", { className: "atab-stack" }, ...content.elements, problem, el("div", { className: "aws-actions" }, make, state)),
    update({ working, runs }) {
      make.disabled = working.report !== null;
      state.textContent = working.report !== null ? `Making “${working.report}”…` : runs.reports.asked?.error ? `The last one could not be made: ${runs.reports.asked.error}` : "";
    },
  };
}

function reportRow(ctx, report) {
  const { id, name, from, to, at, by, total } = report;
  const address = (format, download) => `/api/aws-costs/reports/${id}?${new URLSearchParams({ ...ctx.address(), format, ...(download ? { download: "1" } : {}) })}`;
  // As a download, an answer that is no file (the machine is off, the report was deleted) does not take the place of the app.
  const file = { download: "" };
  const open = (label, testid, href, properties) => el("a", { className: "ghost compact aws-button", testid, href, ...properties }, label);
  return el("li", { testid: "aws-report" },
    el("div", { className: "aws-cell-head" }, el("div", { className: "aws-list-text" }, el("strong", { dir: "auto" }, name), el("small", {}, `${from === to ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}`} · ${dollars(total)} · made ${ago(at)}${by === "schedule" ? " by its schedule" : ""}`)), itemTools(ctx, { title: named("report", name), accounts: [], about: () => report })),
    el("div", { className: "aws-actions" }, open("Open", "aws-report-open", address("html"), { target: "_blank", rel: "noopener" }), open("Download", "aws-report-download", address("html", true), file), open("CSV", "aws-report-csv", address("csv", true), file),
      ctx.canChange() && makeTwoStepButton({ label: "Delete", armedLabel: "Delete it?", testid: "aws-report-delete", onConfirm: () => ctx.ask("delete-report", { id }) })));
}

export function createReports(ctx) {
  const list = el("ul", { className: "aws-list aws-reports", testid: "aws-reports" }), none = nothing("No report was made yet."), pager = createPager(10, "aws-reports-pager", (items) => refill(list, items.map((report) => reportRow(ctx, report))));
  const now = makeNow(ctx), making = askablePanel(ctx, "Make a report now", { title: "a report that can be made now", about: () => ({ it_can_have: SECTIONS.map(([, label]) => label), and_be_about: PERIODS.map(([, label]) => label) }) }, now.element);
  const plans = createEditList({
    testid: "aws-plans", adds: [["Add a scheduled report", "aws-plans-add", firstPlan]], empty: "No report is made by a schedule.",
    describe(plan) {
      const run = ctx.costs().runs.reports[plan.id], next = ctx.costs().next.reports[plan.id];
      return { lines: [`${scheduleWords(plan.schedule)}, about ${periodName(plan.period).toLowerCase()}${plan.accounts.length ? ` in ${accountWords(plan.accounts)}` : ""}.`, [plan.channels && `Sent ${channelWords(plan.channels)}.`, plan.enabled && next && `Next ${ahead(next)}.`].filter(Boolean).join(" ")], problem: run?.error && `The last one: ${run.error}` };
    },
    createEditor: (plan) => planEditor(ctx, plan), tools: (plan) => itemTools(ctx, { title: named("scheduled report", plan.name), accounts: plan.accounts, about: () => ({ ...plan, last_time: ctx.costs().runs.reports[plan.id] }) }), save: (edit) => ctx.save(({ reports: planned }) => ({ reports: edit(planned) })),
  });
  return {
    element: el("div", { className: "aws-view aws-columns" }, askablePanel(ctx, "Reports", { title: "the reports that were made", about: () => ctx.costs().reports }, list, none, pager.element),
      el("div", { className: "aws-view" }, making, askablePanel(ctx, "Made by a schedule", { title: "the reports that are made by a schedule", about: () => ctx.costs().settings.reports }, plans.element))),
    tools: [], show() {},
    update() {
      const costs = ctx.costs();
      making.hidden = !ctx.canChange();
      now.update(costs);
      plans.update(costs.settings.reports, ctx.canChange());
      none.hidden = costs.reports.length > 0;
      pager.update(costs.reports);
    },
  };
}
