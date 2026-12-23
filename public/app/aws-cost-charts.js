// Charts of AWS costs, written as SVG. The page and the reports the server writes draw with this same code, so it uses
// nothing of the browser. Everything put into the markup is escaped unless it is markup itself.

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

class Markup {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

function inner(value) {
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(inner).join("");
  return value === null || value === undefined || value === false ? "" : String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

/** A template whose values are escaped: names of services, resources and people come from outside. */
export function markup(strings, ...values) {
  return new Markup(strings.reduce((text, part, index) => text + inner(values[index - 1]) + part));
}

/** How many names of a breakdown have a colour of their own. The rest are drawn together as "Other". */
export const COLOURED = 7;
export const OTHER = "Other";

/** Dollars in full: $1,234.56, with four digits after the point under ten cents. */
export function dollars(value) {
  const size = Math.abs(value), digits = size > 0 && size < 0.1 ? 4 : 2;
  return `${value < 0 ? "-" : ""}$${size.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

const compact = (size) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(size);

/** Dollars for a tile or a label: $0.42, $128, $12.4K. */
export function shortDollars(value) {
  const size = Math.abs(value);
  if (size < 100) return dollars(value);
  return `${value < 0 ? "-" : ""}$${size < 10_000 ? Math.round(size).toLocaleString("en-US") : compact(size)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-05 as "Dec 5". */
export const dayLabel = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;

/** The days something was measured on: "since Dec 5", "on Dec 5" or "Dec 5 to Dec 9". `to` is where its last day ends, null while it goes on. */
export function daySpan(from, to) {
  const label = (at) => dayLabel(new Date(at).toISOString().slice(0, 10)), first = label(from), last = to === null ? null : label(to - 1);
  return last === null ? `since ${first}` : last === first ? `on ${first}` : `${first} to ${last}`;
}

const round = (value) => Math.round(value * 10) / 10;

/** Round amounts that cover a range, in about four steps. */
function steps(low, high) {
  const rough = (high - low || 1) / 4, power = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((size) => size >= rough);
  const first = Math.floor(low / step), last = Math.ceil(high / step - 1e-9);
  return Array.from({ length: Math.max(1, last - first) + 1 }, (_, index) => (first + index) * step);
}

/** How many digits an amount has after the point. */
const decimals = (value) => (String(Number(value.toPrecision(3))).split(".")[1] ?? "").length;

/** The amounts along an axis, all in one style and none of them rounded. */
function axisLabels(ticks) {
  const short = Math.max(...ticks.map(Math.abs)) >= 10_000, step = ticks[1] - ticks[0], digits = Number.isInteger(step) ? 0 : Math.max(2, decimals(step));
  return ticks.map((tick) => {
    const size = Math.abs(tick), amount = short ? compact(size) : size.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return `${tick < 0 ? "-" : ""}$${amount}`;
  });
}

const MARGIN = { top: 14, right: 12, bottom: 24, left: 56 };

/** The grid of a chart with its amounts, and where a value is drawn. */
function frame(width, height, low, high) {
  const ticks = steps(low, high), labels = axisLabels(ticks), bottom = height - MARGIN.bottom, left = MARGIN.left, right = width - MARGIN.right;
  const y = (value) => round(bottom - (value - ticks[0]) / (ticks[ticks.length - 1] - ticks[0]) * (bottom - MARGIN.top));
  const grid = ticks.map((tick, index) => markup`<line class="${tick === 0 ? "cost-base" : "cost-grid"}" x1="${left}" x2="${right}" y1="${y(tick)}" y2="${y(tick)}"/><text class="cost-tick" x="${left - 8}" y="${y(tick) + 4}" text-anchor="end">${labels[index]}</text>`);
  return { grid, y, left, right, top: MARGIN.top, bottom };
}

const svg = (width, height, label, content) => markup`<svg xmlns="http://www.w3.org/2000/svg" class="cost-chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}">${content}</svg>`;

/** Labels under the plot, as many as fit side by side; the last one is always there. */
function bottomLabels(labels, xs, y, room) {
  const every = Math.max(1, Math.ceil(room / Math.max(1, xs.length > 1 ? xs[1] - xs[0] : room)));
  return labels.map((label, index) => (labels.length - 1 - index) % every === 0 && markup`<text class="cost-tick" x="${xs[index]}" y="${y}" text-anchor="middle">${label}</text>`);
}

/** A bar whose data end is rounded and whose foot is square; `down` for an amount below zero. */
function bar(x, top, width, height, rounded, down) {
  const r = rounded ? Math.min(4, width / 2, height) : 0, bottom = round(top + height), right = round(x + width);
  if (down) return `M${x} ${top}H${right}V${round(bottom - r)}Q${right} ${bottom} ${round(right - r)} ${bottom}H${round(x + r)}Q${x} ${bottom} ${x} ${round(bottom - r)}Z`;
  return `M${x} ${bottom}V${round(top + r)}Q${x} ${top} ${round(x + r)} ${top}H${round(right - r)}Q${right} ${top} ${right} ${round(top + r)}V${bottom}Z`;
}

/** The surface showing between two parts of a column. */
const GAP = 2;

/** One day's parts, stacked from the baseline: what costs money upwards, what gives it back downwards. */
function stack(parts, x, width, y) {
  const sides = [parts.filter((part) => part.value > 0), parts.filter((part) => part.value < 0)];
  return sides.flatMap((side, below) => {
    let sum = 0;
    const drawn = side.map((part) => {
      const from = y(sum);
      sum += part.value;
      const to = y(sum);
      return { part, top: Math.min(from, to), height: Math.abs(to - from) };
    }).filter((item) => item.height >= 1);
    return drawn.map(({ part, top, height }, index) => {
      const end = index === drawn.length - 1, space = end || height <= GAP ? 0 : GAP;
      return markup`<path d="${bar(x, below ? top : top + space, width, height - space, end, Boolean(below))}" data-series="${part.series}"/>`;
    });
  });
}

/**
 * Daily costs as stacked columns. `days` are `{ day, open, parts: [{ series, value }] }`; the days whose bill is still
 * open are drawn lighter. Answers with the markup and where each day is, for the tooltip.
 */
export function columnChart({ days, width, height, label }) {
  const total = (day, side) => day.parts.reduce((sum, part) => sum + side(0, part.value), 0);
  const above = Math.max(...days.map((day) => total(day, Math.max)), 0.01), below = Math.min(...days.map((day) => total(day, Math.min)), 0);
  const { grid, y, left, right, top, bottom } = frame(width, height, below, above), band = (right - left) / days.length, thick = round(Math.max(1.5, Math.min(24, band * 0.72)));
  const spots = days.map((_, index) => ({ x: round(left + band * index), width: band, middle: round(left + band * (index + 0.5)) }));
  const columns = days.map((day, index) => markup`<g class="cost-column${day.open ? " open" : ""}" data-index="${index}"><rect class="cost-hit" x="${spots[index].x}" y="${top}" width="${round(band)}" height="${bottom - top}"/>${stack(day.parts, round(spots[index].middle - thick / 2), thick, y)}</g>`);
  return { svg: svg(width, height, label, [grid, columns, bottomLabels(days.map(({ day }) => dayLabel(day)), spots.map((spot) => spot.middle), height - 6, 52)]), spots };
}

const line = (points) => points.map(([x, y], index) => `${index ? "L" : "M"}${round(x)} ${round(y)}`).join("");

/**
 * How a month's cost adds up: what was spent, what is forecast with the range it can end in, and the budget. Credits and
 * refunds can take it below zero. `days` are the month's days, `{ day, usd, low, high, kind }`, the forecast ones last.
 */
export function monthChart({ days, budget, width, height, label }) {
  let total = 0, low = 0, high = 0;
  const totals = days.map((day) => { total += day.usd; low += day.low; high += day.high; return { day: day.day, kind: day.kind, total, low, high }; });
  const reached = totals.flatMap((day) => [day.total, day.low, day.high]);
  const { grid, y, left, right, top, bottom } = frame(width, height, Math.min(...reached, 0), Math.max(...reached, budget ?? 0, 0.01)), step = (right - left) / days.length;
  const spots = days.map((_, index) => ({ x: round(left + step * index), width: step, middle: round(left + step * (index + 1)) }));
  const known = totals.filter((day) => day.kind !== "forecast").length, ahead = totals.slice(known), at = (index, value) => [spots[index].middle, y(value)];
  const past = [[left, y(0)], ...totals.slice(0, known).map((day, index) => at(index, day.total))], from = past[past.length - 1];
  const range = [from, ...ahead.map((day, index) => at(known + index, day.high)), ...ahead.map((day, index) => at(known + index, day.low)).reverse()];
  return { totals, spots, svg: svg(width, height, label, [
    grid,
    ahead.length > 0 && markup`<path class="cost-range" d="${line(range)}Z"/>`,
    markup`<path class="cost-spent-area" d="${line(past)}L${from[0]} ${y(0)}Z"/>`,
    budget !== null && markup`<line class="cost-limit" x1="${left}" x2="${right}" y1="${y(budget)}" y2="${y(budget)}"/><text class="cost-limit-label" x="${left + 8}" y="${y(budget) - 7}">Budget ${shortDollars(budget)}</text>`,
    ahead.length > 0 && markup`<path class="cost-ahead" d="${line([from, ...ahead.map((day, index) => at(known + index, day.total))])}"/>`,
    markup`<path class="cost-line" d="${line(past)}"/><circle class="cost-dot" cx="${from[0]}" cy="${from[1]}" r="4.5"/>`,
    bottomLabels(days.map(({ day }) => dayLabel(day)), spots.map((spot) => spot.middle - step / 2), height - 6, 52),
    markup`<line class="cost-cross" x1="0" x2="0" y1="${top}" y2="${bottom}"/>`,
  ]) };
}

const HOUR = 3_600_000;

/** Readings that follow each other. Nothing was measured between two that are hours apart, and further apart than they usually are, so no line is drawn across. */
function readingRuns(points) {
  const gaps = points.slice(1).map((point, index) => point.at - points[index].at), usual = [...gaps].sort((left, right) => left - right)[Math.floor(gaps.length / 2)], pause = Math.max(3 * HOUR, 2.5 * usual), runs = [[points[0]]];
  gaps.forEach((gap, index) => {
    if (gap > pause) runs.push([]);
    runs[runs.length - 1].push(points[index + 1]);
  });
  return runs;
}

/** Full hours of the clock, or midnights when the time is long: as few as leave room for their labels. */
function clockMarks(from, to, most) {
  const hours = [1, 2, 3, 4, 6, 12, 24, 48].find((step) => (to - from) / (step * HOUR) <= most) ?? 96, at = new Date(from), marks = [];
  at.setHours(0, 0, 0, 0);
  for (; at.getTime() <= to; at.setHours(at.getHours() + hours)) if (at.getTime() >= from) marks.push(at.getTime());
  return marks;
}

/** The cost an hour over time, from two readings on. `points` are `{ at, value }`; `time` names a moment under the plot. */
export function rateChart({ points, width, height, label, time }) {
  const from = points[0].at, to = Math.max(points[points.length - 1].at, from + HOUR), values = points.map((point) => point.value), { grid, y, left, right, top, bottom } = frame(width, height, Math.min(...values, 0), Math.max(...values, 0.01));
  const x = (at) => round(left + (at - from) / (to - from) * (right - left)), spots = points.map(({ at }) => ({ x: x(at), width: 0, middle: x(at) }));
  const runs = readingRuns(points).map((run) => run.map((point) => [x(point.at), y(point.value)])), last = runs[runs.length - 1].slice(-1)[0];
  return { spots, svg: svg(width, height, label, [
    grid,
    runs.map((run) => run.length === 1 ? markup`<circle class="cost-dot" cx="${run[0][0]}" cy="${run[0][1]}" r="3"/>` : markup`<path class="cost-spent-area" d="${line(run)}L${run[run.length - 1][0]} ${y(0)}L${run[0][0]} ${y(0)}Z"/><path class="cost-line" d="${line(run)}"/>`),
    markup`<circle class="cost-dot" cx="${last[0]}" cy="${last[1]}" r="4.5"/>`,
    clockMarks(from, to, (right - left) / 72).map((at) => markup`<text class="cost-tick" x="${x(at)}" y="${height - 6}" text-anchor="${right - x(at) < 20 ? "end" : "middle"}">${time(at)}</text>`),
    markup`<line class="cost-cross" x1="0" x2="0" y1="${top}" y2="${bottom}"/>`,
  ]) };
}

/** A row's days in a few pixels, beside its amounts. */
export function sparkline(values, width = 88, height = 22) {
  const high = Math.max(...values, 0), low = Math.min(...values, 0), span = high - low || 1;
  const points = values.map((value, index) => [values.length > 1 ? 2 + index / (values.length - 1) * (width - 4) : width / 2, height - 2 - (value - low) / span * (height - 4)]);
  return markup`<svg xmlns="http://www.w3.org/2000/svg" class="cost-spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true"><path d="${line(points)}"/></svg>`;
}

/** The names of a chart's colours. */
export function legend(items) {
  return markup`<ul class="cost-legend">${items.map(({ name, series, open }) => markup`<li><i data-series="${series}"${open && markup` class="open"`}></i>${name}</li>`)}</ul>`;
}

/** Which colour a name has. It keeps it whatever is shown beside it; `ranked` are the names with a colour of their own. */
export function seriesOf(ranked, name) {
  const at = ranked.indexOf(name);
  return at >= 0 && at < COLOURED ? String(at + 1) : "other";
}

/** What each name of a breakdown cost on one of its days, the names without a colour of their own together. */
export function dayParts(rows, ranked, index) {
  const parts = ranked.slice(0, COLOURED).map((name, at) => ({ name, series: String(at + 1), value: rows.find((row) => row.name === name)?.days[index] ?? 0 }));
  const other = rows.filter((row) => seriesOf(ranked, row.name) === "other").reduce((sum, row) => sum + row.days[index], 0);
  return [...parts, { name: OTHER, series: "other", value: other }];
}
