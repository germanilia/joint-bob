// What the AWS bill of a project is made of: one dimension at a time, day by day, and what is below each of its names.
import { dollars, legend, seriesOf, sparkline } from "./aws-cost-charts.js";
import { headTools, itemTools, named } from "./aws-costs-bob.js";
import { createChart, dailySource } from "./aws-costs-chart.js";
import { changeWords, createPager, drawn, el, nothing, refill } from "./aws-costs-format.js";
import { totalWords } from "./aws-costs-panels.js";
import { segmented } from "./automation-trigger.js";

const CHART_HEIGHT = 230;
const PAGE = 15;
/** What is below a name can be hundreds of usage types; the rest are one line. */
const PARTS = 30;

const percent = (share) => `${share > 0 && share < 0.01 ? "<1" : Math.round(share * 100)}%`;
const quantity = ({ quantity: used, unit }) => used ? `${used.toLocaleString("en-US", { maximumFractionDigits: used < 10 ? 2 : 0 })} ${unit}` : "";

function partRows({ details, usd }) {
  const shown = details.slice(0, PARTS), rest = details.slice(PARTS), left = rest.reduce((sum, part) => sum + part.usd, 0);
  const row = (name, used, cost, previous) => el("tr", { className: "aws-part" }, el("td", {}, name), el("td", {}, used), el("td", { className: "number" }, dollars(cost)), el("td", { className: "number" }, usd ? percent(cost / usd) : ""), el("td", { className: "number" }, changeWords(cost, previous)));
  return [...shown.map((part) => row(part.name, quantity(part), part.usd, part.previous)), ...(rest.length ? [row(`${rest.length} more`, "", left, null)] : [])];
}

/** What Bob is told about one name, and about all of them: those that cost most, each with its largest parts. */
const nameFacts = ({ days, details, ...row }) => ({ ...row, made_of: details.slice(0, 8) });
const facts = ({ rows, days, ...whole }) => ({ ...whole, rows: rows.slice(0, 20).map(nameFacts) });

export function createBreakdown(ctx) {
  let dimension = "usage", answer = null, asked = 0, choices = null, offered = "";
  /** The names whose parts are open. */
  const open = new Set();
  const words = el("p", { className: "aws-note", testid: "aws-breakdown-total" }), names = el("div"), chart = createChart("Cost a day", "aws-breakdown-chart"), dimensions = el("div");
  const heads = el("tr"), rows = el("tbody"), pager = createPager(PAGE, "aws-breakdown-pager", (items) => refill(rows, items.flatMap(nameRows))), empty = nothing("Nothing cost anything in this period.");
  const table = el("div", { className: "aws-scroll" }, el("table", { className: "aws-table aws-breakdown", testid: "aws-breakdown" }, el("thead", {}, heads), rows));
  const element = el("div", { className: "aws-view" }, el("section", { className: "aws-panel full" }, el("header", {}, el("h3", {}, "Cost a day"), el("div", { className: "aws-panel-tools" }, chart.toggle, headTools(ctx, { title: "what the costs are made of", accounts: [], about: () => answer && facts(answer) }))), words, chart.element, names),
    el("section", { className: "aws-panel full" }, table, empty, pager.element));

  /** A name's days in a few pixels. Today is not over, so it would look like a fall. */
  function trend({ days }) {
    const whole = answer.days.at(-1) === new Date().toISOString().slice(0, 10) ? days.slice(0, -1) : days;
    return whole.length > 1 && drawn(sparkline(whole));
  }

  /** Bob's button beside a name. He gets its days too. */
  function nameTools(row) {
    const kind = dimension.startsWith("tag:") ? `tag ${dimension.slice(4)}` : choices.headOf(dimension).toLowerCase();
    return itemTools(ctx, { title: named(kind, row.name), accounts: [], about: () => ({ ...nameFacts(row), usd_a_day: Object.fromEntries(answer.days.map((day, index) => [day, row.days[index]])) }) });
  }

  function nameRows(row) {
    const isOpen = open.has(row.name), toggle = el("button", { type: "button", className: "aws-open", attrs: { "aria-expanded": isOpen }, onclick: () => { if (!open.delete(row.name)) open.add(row.name); pager.update(answer.rows); } },
      el("i", { attrs: { "data-series": seriesOf(answer.ranked, row.name) } }), row.name);
    return [el("tr", { testid: "aws-breakdown-row" }, el("td", {}, el("div", { className: "aws-cell-head" }, toggle, nameTools(row))), el("td", {}, trend(row)), el("td", { className: "number" }, dollars(row.usd)), el("td", { className: "number" }, percent(row.share)), el("td", { className: "number" }, changeWords(row.usd, row.previous))),
      ...(isOpen ? partRows(row) : [])];
  }

  function draw() {
    const { rows: found, ranked } = answer, source = dailySource(answer, ranked, CHART_HEIGHT);
    words.replaceChildren(...totalWords(answer, ctx.period()).filter(Boolean));
    chart.update(source);
    names.replaceChildren(drawn(legend(source.names)));
    heads.replaceChildren(...[choices.headOf(dimension), "Day by day", "Cost", "Share", "Change"].map((head, index) => el("th", { className: index > 1 ? "number" : "", scope: "col" }, head)));
    table.hidden = !found.length;
    empty.hidden = found.length > 0;
    pager.update(found);
  }

  /** The dimensions follow the tags chosen in the settings. */
  function offer() {
    const tags = ctx.costs().settings.breakdownTags, list = [["usage", "Services", "Service"], ["region", "Regions", "Region"], ["account", "Accounts", "Account"], ...tags.map((tag) => [`tag:${tag}`, `Tag: ${tag}`, `Tag: ${tag}`])];
    if (JSON.stringify(list) === offered) return;
    offered = JSON.stringify(list);
    if (!list.some(([value]) => value === dimension)) dimension = "usage";
    const control = segmented("aws-dimension", list, (value) => { dimension = value; pager.first(); void load(); });
    choices = { set: control.set, headOf: (value) => list.find(([id]) => id === value)[2] };
    control.set(dimension);
    dimensions.replaceChildren(control.element);
  }

  async function load() {
    const mine = ++asked;
    element.classList.add("aws-reading");
    const next = await ctx.ask("breakdown", { accounts: ctx.picked(), period: ctx.period(), dimension });
    if (mine !== asked) return;
    element.classList.remove("aws-reading");
    if (!next) return;
    answer = next;
    draw();
  }

  return {
    element, tools: [dimensions], usesPeriod: true,
    /** `place` is what another view points at: a dimension, and a name whose parts are wanted. */
    show(place) {
      offer();
      if (!place) return;
      dimension = place.dimension;
      choices.set(dimension);
      pager.first();
      open.clear();
      if (place.name) open.add(place.name);
    },
    update() {
      offer();
      void load();
    },
  };
}
