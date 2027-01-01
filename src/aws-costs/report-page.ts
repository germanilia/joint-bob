// A report as a page that stands on its own (to open, print or send on), as a table for a spreadsheet, and as the few
// lines a notification has room for.
import { readFileSync } from "node:fs";
import { COLOURED, columnChart, dayLabel, dayParts, daySpan, dollars, legend, markup, monthChart, OTHER, seriesOf, shortDollars, type Markup } from "../../public/app/aws-cost-charts.js";
import type { Severity } from "./config.js";
import type { Breakdown } from "./costs.js";
import { addDays, daysBetween } from "./days.js";
import { sum } from "./numbers.js";
import { HOURS_PER_MONTH } from "./prices.js";
import type { Report } from "./report.js";
import { describeAnomaly } from "./rules.js";

const WIDTH = 860;
const time = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const days = ({ from, to }: Pick<Report, "from" | "to">): string => from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;
const length = ({ from, to }: Report): number => daysBetween(from, addDays(to, 1)).length;

/** Days on which more came back than was spent have no percentage to compare with. */
const comparable = (previous: number | null): previous is number => previous !== null && previous > -0.005;

/** "12% more than the 7 days before ($110.20)". */
function compared(report: Report): string {
  const { total, previousTotal } = report, count = length(report), before = count === 1 ? "the day before" : `the ${count} days before`;
  if (!comparable(previousTotal)) return "";
  if (previousTotal < 0.005) return `nothing in ${before}`;
  const change = Math.round((total - previousTotal) / previousTotal * 100);
  return change === 0 ? `the same as ${before}` : `${Math.abs(change)}% ${change > 0 ? "more" : "less"} than ${before} (${dollars(previousTotal)})`;
}

function budgetLine({ forecast }: Report): string {
  if (forecast.budget === null) return "";
  if (forecast.budgetReachedOn) return `over the ${dollars(forecast.budget)} budget, reached on ${dayLabel(forecast.budgetReachedOn)}`;
  return `within the ${dollars(forecast.budget)} budget`;
}

/** What a notification says about a report. */
export function reportText(report: Report): string {
  const { total, forecast, services, analysis } = report, against = compared(report), budget = budgetLine(report);
  return [
    `${days(report)}: ${dollars(total)}${against ? `, ${against}` : ""}.`,
    `This month is heading for ${dollars(forecast.total)}${budget ? `, ${budget}` : ""}.`,
    ...(services.rows.length ? [`Most: ${services.rows.slice(0, 3).map((row) => `${row.name} ${dollars(row.usd)}`).join(", ")}.`] : []),
    ...(analysis ? [analysis.answer.headline] : []),
  ].join("\n");
}

const section = (title: string, body: unknown): Markup => markup`<section><h2>${title}</h2>${body}</section>`;
const none = (text: string): Markup => markup`<p class="quiet">${text}</p>`;
const table = (heads: string[], rows: Markup[]): Markup => markup`<table><thead><tr>${heads.map((head, index) => markup`<th${index > 0 && markup` class="number"`}>${head}</th>`)}</tr></thead><tbody>${rows}</tbody></table>`;

function change(usd: number, previous: number | null): string {
  if (!comparable(previous)) return "";
  if (previous < 0.005) return "new";
  const percent = Math.round((usd - previous) / previous * 100);
  return `${percent > 0 ? "+" : ""}${percent}%`;
}

const ROWS = 25;

/** The rows that matter, one for all the others, and the total. */
function breakdownTable(head: string, { rows, total, previousTotal }: Breakdown): Markup {
  const most = Math.max(...rows.map((row) => row.usd), 0.01), rest = rows.slice(ROWS), more = (read: (row: Breakdown["rows"][number]) => number) => sum(rest.map(read));
  const line = (name: unknown, usd: number, previous: number | null, attribute: unknown = "") =>
    markup`<tr${attribute}><td>${name}</td><td class="number">${dollars(usd)}</td><td class="number">${total ? Math.round(usd / total * 100) : 0}%</td><td class="number">${change(usd, previous)}</td></tr>`;
  return table([head, "Cost", "Share", "Change"], [
    ...rows.slice(0, ROWS).map((row) => line(markup`<div class="bar" style="width:${Math.max(0, row.usd / most * 100).toFixed(1)}%"></div>${row.name}`, row.usd, row.previous)),
    ...(rest.length ? [line(`${rest.length} more`, more((row) => row.usd), previousTotal === null ? null : more((row) => row.previous ?? 0))] : []),
    line("Total", total, previousTotal, markup` class="total"`)]);
}

function trend({ services, ranked }: Report): Markup {
  const parts = services.days.map((_, index) => dayParts(services.rows, ranked, index)), shown = new Set(parts.flatMap((day) => day.filter((part) => Math.abs(part.value) >= 0.005).map((part) => part.series)));
  const { svg } = columnChart({ width: WIDTH, height: 260, label: "Cost a day by service", days: services.days.map((day, index) => ({ day, open: day >= services.incompleteFrom, parts: parts[index] })) });
  const names = [...ranked.slice(0, COLOURED), OTHER].map((name) => ({ name, series: seriesOf(ranked, name) })).filter((item) => shown.has(item.series));
  return markup`${svg}${legend([...names, ...(services.days.some((day) => day >= services.incompleteFrom) ? [{ name: "Faded: measured, not billed yet", series: "other", open: true }] : [])])}`;
}

const FORECAST_SOURCES: Record<Report["forecast"]["source"], string> = {
  aws: "AWS's own forecast", week: "what the last seven days cost", rate: "the current cost an hour, because AWS has no forecast yet", mixed: "what is known about each of the accounts",
};

function forecastPart(report: Report): Markup {
  const { forecast } = report, { svg } = monthChart({ width: WIDTH, height: 260, days: forecast.days, budget: forecast.budget, label: "How this month adds up" }), budget = budgetLine(report);
  return markup`<p>${dollars(forecast.spent)} so far. The month is heading for <strong>${dollars(forecast.total)}</strong>, between ${dollars(forecast.low)} and ${dollars(forecast.high)}${budget && `, ${budget}`}. This is from ${FORECAST_SOURCES[forecast.source]}. At the current rate it would be ${dollars(forecast.atCurrentRate)}.</p>${svg}`;
}

function summary({ analysis, analysisError }: Report): Markup {
  if (!analysis) return none(analysisError ? `The AI could not write a summary: ${analysisError}` : "The AI analysis is switched off for this project.");
  const { headline, summary: text, findings } = analysis.answer;
  return markup`<p class="lead" dir="auto">${headline}</p><p dir="auto">${text}</p><ul class="findings">${findings.map((item) => markup`<li class="${item.severity}" dir="auto"><strong>${item.title}</strong>${typeof item.monthlyUsd === "number" && markup` <span class="quiet">${shortDollars(Math.abs(item.monthlyUsd))} a month</span>`}<br>${item.detail}${item.action && markup`<br><em>${item.action}</em>`}</li>`)}</ul>`;
}

/** In which account something is, for a report about several. */
const accountOf = ({ names }: Report, { account }: { account?: string }): string | undefined => account && names?.[account];

const SEVERITY_WORDS: Record<Severity, string> = { low: "minor", medium: "worth a look", high: "serious" };

const SECTIONS: Record<Report["sections"][number], { title: string; body(report: Report): unknown }> = {
  summary: { title: "Summary", body: summary },
  forecast: { title: "Forecast", body: forecastPart },
  trend: { title: "Cost a day", body: trend },
  services: { title: "Services", body: (report) => breakdownTable("Service", report.services) },
  regions: { title: "Regions", body: (report) => breakdownTable("Region", report.regions!) },
  accounts: { title: "Accounts", body: (report) => breakdownTable("Account", report.accounts!) },
  anomalies: { title: "Anomalies", body: (report) => { const { anomalies, suspicions } = report; return [
    suspicions.length > 0 && markup`<ul>${suspicions.map((item) => markup`<li><strong>${item.title}</strong> <span class="quiet">${[SEVERITY_WORDS[item.severity], item.day ? dayLabel(item.day) : time(item.at), item.region, item.from && `from ${item.from}`, accountOf(report, item)].filter(Boolean).join(", ")}</span><div dir="auto">${item.explanation ?? item.text}</div></li>`)}</ul>`,
    anomalies.length > 0 && markup`<ul>${anomalies.map((item) => markup`<li><strong>${describeAnomaly(item)}</strong> <span class="quiet">${item.per === "day" ? daySpan(item.from, item.to) : item.to === null ? `since ${time(item.from)}` : `${time(item.from)} to ${time(item.to)}`}${accountOf(report, item) && `, ${accountOf(report, item)}`}</span><div dir="auto">${item.explanation ?? item.causes.join("; ")}</div></li>`)}</ul>`,
    !anomalies.length && !suspicions.length && none("Nothing unusual was found.")]; } },
  changes: { title: "What changed", body: (report) => report.changes.length ? table(["Change", "Before", "After"], report.changes.map((item) => markup`<tr><td>${item.resource.name} ${item.group ? "scaled by itself" : item.what} <span class="quiet">${item.resource.detail}, ${item.resource.region}, ${time(item.at)}${item.actor && `, by ${item.actor}`}${accountOf(report, item) && `, ${accountOf(report, item)}`}</span></td><td class="number">${item.group ? "" : rate(item.before)}</td><td class="number">${item.group ? "" : rate(item.after)}</td></tr>`)) : none("No resource started, stopped or changed size.") },
  resources: { title: "Most expensive resources now", body: (report) => resourceTable(report, report.resources, "Nothing that costs by the hour runs.") },
  idle: { title: "Looks unused", body: (report) => resourceTable(report, report.idle, "Nothing looks unused.") },
  alerts: { title: "Alerts", body: ({ alerts }) => alerts.length ? markup`<ul>${alerts.map((item) => markup`<li dir="auto"><strong>${item.title}</strong> <span class="quiet">${time(item.at)}</span><br>${item.text}</li>`)}</ul>` : none("No alert was raised.") },
};

const rate = (hourly: number | null): string => hourly === null ? "not known" : `${dollars(hourly)}/h`;

function resourceTable(report: Report, resources: Report["resources"], empty: string): Markup {
  if (!resources.length) return none(empty);
  return table(["Resource", "An hour", "A month"], resources.map((item) => markup`<tr><td>${item.name} <span class="quiet">${[item.detail, item.region, item.idle, accountOf(report, item)].filter(Boolean).join(", ")}</span></td><td class="number">${item.hourly === null ? "not known" : dollars(item.hourly)}</td><td class="number">${item.hourly === null ? "" : dollars(item.hourly * HOURS_PER_MONTH)}</td></tr>`));
}

const STYLE = `
:root { --surface: #ffffff; --text: #2b241c; --muted: #6e6457; --line: rgba(43, 36, 28, 0.12); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--surface); color: var(--text); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: ${WIDTH + 40}px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { margin: 0; font-size: 26px; line-height: 1.2; }
h2 { margin: 36px 0 10px; font-size: 18px; }
p { margin: 0 0 10px; }
.quiet { color: var(--muted); font-size: 13px; }
.lead { font-size: 17px; font-weight: 600; }
.figures { display: flex; flex-wrap: wrap; gap: 12px 40px; margin: 22px 0 0; }
.figures dt { color: var(--muted); font-size: 13px; }
.figures dd { margin: 0; font-size: 26px; font-weight: 600; }
.figures dd small { display: block; color: var(--muted); font-size: 13px; font-weight: 400; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 7px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { color: var(--muted); font-size: 13px; font-weight: 500; }
.number { width: 1%; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.bar { height: 6px; margin-bottom: 4px; border-radius: 0 3px 3px 0; background: var(--cost-1); }
.total td { font-weight: 600; }
ul:not(.cost-legend) { margin: 0; padding-left: 20px; }
li { margin-bottom: 8px; }
section { break-inside: avoid-page; }
@media print { main { padding: 0; max-width: none; } * { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
`;

let chartStyle: string | undefined;

/** The report as one file that needs nothing else. */
export function reportHtml(report: Report): string {
  chartStyle ??= readFileSync(new URL("../../public/aws-cost-charts.css", import.meta.url), "utf8");
  const { name, project, account, at, total, open, forecast, sections } = report, against = compared(report), budget = budgetLine(report);
  const page = markup`<body><main><h1 dir="auto">${name}</h1><p class="quiet">${project}${account && `, ${report.names ? "accounts" : account.startsWith("org-") ? "OpenAI organization" : "AWS account"} ${account}`}. ${days(report)}. Made ${time(at)}. Days are UTC, amounts are US dollars${report.calculated && ", calculated from what ran and was used at list prices, not billed"}.</p>
<dl class="figures"><div><dt>${days(report)}</dt><dd>${dollars(total)}<small>${against}</small></dd></div><div><dt>Forecast for this month</dt><dd>${dollars(forecast.total)}<small>${budget}</small></dd></div>${open > 0.005 && markup`<div><dt>Measured, not billed yet</dt><dd>${dollars(open)}</dd></div>`}</dl>
${sections.map((id) => section(SECTIONS[id].title, SECTIONS[id].body(report)))}</main></body>`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${markup`<title>${name}: ${project}</title>`}<style>${chartStyle}${STYLE}</style></head>${page}</html>\n`;
}

/** A cell of a spreadsheet file. A name that begins like a formula is kept from being one. */
function cell(value: string | number): string {
  if (typeof value === "number") return String(Number(value.toFixed(6)));
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** What each service cost on each day. */
export function reportCsv({ services, calculated }: Report): string {
  const rows = services.rows.flatMap((row) => services.days.map((day, index) => [day, row.name, row.days[index], calculated ? "calculated" : day >= services.incompleteFrom ? "measured" : "billed"]).filter(([, , usd]) => usd !== 0));
  return [["Day", "Service", "Cost (USD)", "State"], ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
