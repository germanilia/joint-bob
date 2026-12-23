// A chart in its place on the AWS costs page: drawn at the width it has, read with the pointer or the arrow keys, and
// shown as a table for whoever prefers the numbers.
import { columnChart, dayLabel, dayParts, dollars } from "./aws-cost-charts.js";
import { drawn, el } from "./aws-costs-format.js";
import { makeButton } from "./relay-ui.js";

const TIP_GAP = 14;

/** What the chart says about one place on it. `rows` are `{ series, name, value }`; the values come first, as they are what is looked for. */
function tipNodes({ title, rows, note }) {
  return [
    el("strong", {}, title),
    ...rows.map(({ series, name, value }) => el("span", { className: "aws-tip-row" }, series && el("i", { attrs: { "data-series": series } }), el("b", {}, value), el("span", {}, name))),
    note && el("small", {}, note),
  ].filter(Boolean);
}

function tableNode({ heads, rows }, label) {
  return el("table", { className: "aws-table" }, el("caption", { className: "sr-only" }, label),
    el("thead", {}, el("tr", {}, heads.map((head, index) => el("th", { className: index ? "number" : "", scope: "col" }, head)))),
    el("tbody", {}, rows.map((cells) => el("tr", {}, cells.map((cell, index) => el("td", { className: index ? "number" : "" }, cell))))));
}

/**
 * `source` for `update` is `{ draw(width) → { svg, spots }, tip(index) → { title, rows, note }, table() → { heads, rows } }`.
 * `toggle` is the button that swaps the chart for its table.
 */
export function createChart(label, testid) {
  const plot = el("div", { className: "aws-plot", tabIndex: 0, testid, attrs: { role: "group", "aria-label": `${label}. Arrow keys read it point by point.` } });
  const tip = el("div", { className: "aws-tip", hidden: true, attrs: { "aria-live": "polite" } }), figures = el("div", { className: "aws-chart-table", hidden: true, tabIndex: 0, attrs: { role: "region", "aria-label": `${label}, as a table` } });
  const element = el("div", { className: "aws-chart" }, plot, tip, figures);
  let source = null, spots = [], shown = -1, width = 0;

  const hide = () => {
    if (shown < 0) return;
    shown = -1;
    tip.hidden = true;
    plot.querySelector(".cost-column.shown")?.classList.remove("shown");
    plot.querySelector(".cost-cross")?.style.removeProperty("visibility");
  };

  function show(index) {
    if (index === shown) return;
    hide();
    shown = index;
    const { middle } = spots[index], cross = plot.querySelector(".cost-cross");
    plot.querySelector(`.cost-column[data-index="${index}"]`)?.classList.add("shown");
    if (cross) {
      cross.setAttribute("x1", middle);
      cross.setAttribute("x2", middle);
      cross.style.visibility = "visible";
    }
    tip.replaceChildren(...tipNodes(source.tip(index)));
    tip.hidden = false;
    const right = middle + TIP_GAP + tip.offsetWidth <= width;
    tip.style.left = `${Math.max(0, right ? middle + TIP_GAP : middle - TIP_GAP - tip.offsetWidth)}px`;
  }

  const nearest = (event) => {
    const x = event.clientX - plot.getBoundingClientRect().left;
    show(spots.reduce((best, spot, index) => Math.abs(spot.middle - x) < Math.abs(spots[best].middle - x) ? index : best, 0));
  };

  const KEYS = { ArrowLeft: () => shown - 1, ArrowRight: () => shown + 1, Home: () => 0, End: () => spots.length - 1 };
  plot.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && shown >= 0) hide();
    else if (KEYS[event.key]) show(Math.max(0, Math.min(spots.length - 1, KEYS[event.key]())));
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  plot.addEventListener("focus", () => { if (source && plot.matches(":focus-visible")) show(spots.length - 1); });
  plot.addEventListener("blur", hide);
  plot.addEventListener("pointermove", (event) => { if (source) nearest(event); });
  plot.addEventListener("pointerdown", (event) => { if (source) nearest(event); });
  // A finger that lifts leaves too; what it pointed at stays to be read until something else is touched.
  plot.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hide(); });

  function redraw() {
    if (!source || !width) return;
    const reading = shown;
    hide();
    const chart = source.draw(width);
    ({ spots } = chart);
    plot.replaceChildren(drawn(chart.svg));
    if (reading >= 0 && reading < spots.length) show(reading);
  }
  new ResizeObserver(([entry]) => {
    const next = Math.round(entry.contentRect.width);
    if (next === width || !next) return;
    width = next;
    // Drawing right here would change what is being measured.
    requestAnimationFrame(redraw);
  }).observe(plot);

  const toggle = makeButton("Table", `${testid}-table`, () => {
    figures.hidden = !figures.hidden;
    plot.hidden = !figures.hidden;
    toggle.setAttribute("aria-pressed", String(plot.hidden));
    fillTable();
  });
  toggle.setAttribute("aria-pressed", "false");
  const fillTable = () => { if (!figures.hidden) figures.replaceChildren(tableNode(source.table(), label)); };

  return {
    element, toggle,
    update(next) {
      source = next;
      redraw();
      fillTable();
    },
  };
}

const CENT = 0.005;

/** What a chart shows of the costs a day of a breakdown, with the names for its legend. Names too small to have a colour are drawn together. */
export function dailySource({ rows, days, incompleteFrom }, ranked, height) {
  const parts = days.map((_, index) => dayParts(rows, ranked, index)), open = (index) => days[index] >= incompleteFrom;
  const total = (index) => parts[index].reduce((sum, part) => sum + part.value, 0), used = parts[0].map((_, at) => at).filter((at) => parts.some((day) => Math.abs(day[at].value) >= CENT));
  const measured = days.some((_, index) => open(index)) ? [{ name: "Faded: measured, not billed yet", series: "other", open: true }] : [];
  return {
    names: [...used.map((at) => parts[0][at]), ...measured],
    draw: (width) => columnChart({ width, height, label: "Cost a day", days: days.map((day, index) => ({ day, open: open(index), parts: parts[index] })) }),
    tip: (index) => ({
      title: `${dayLabel(days[index])}: ${dollars(total(index))}`, note: open(index) && "Measured, not billed yet",
      rows: parts[index].filter((part) => Math.abs(part.value) >= CENT).sort((left, right) => right.value - left.value).map((part) => ({ ...part, value: dollars(part.value) })),
    }),
    table: () => ({ heads: ["Day", "Total", ...used.map((at) => parts[0][at].name)], rows: days.map((day, index) => [dayLabel(day), dollars(total(index)), ...used.map((at) => dollars(parts[index][at].value))]).reverse() }),
  };
}
