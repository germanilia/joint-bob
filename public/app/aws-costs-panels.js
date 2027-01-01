// The panels of the AWS costs overview. Each makes its parts once and fills them again whenever the costs are read, so what
// the person opened, chose or typed stays. `ctx` is what the page shares: `ask(action, params)` sends a command and says so
// when it fails, `open(tab, place)` goes to another view, `canChange()` whether this person may change anything.
import { dayLabel, daySpan, dollars, legend, monthChart, rateChart, seriesOf } from "./aws-cost-charts.js";
import { stepNamed } from "./aws-costs-advice.js";
import { alertSubject, analysisWords, anomalySubject, itemTools, named, nextSteps, rulesFacts, suspicionSubject } from "./aws-costs-bob.js";
import { createChart, dailySource } from "./aws-costs-chart.js";
import { accountName, ago, ahead, anHour, anomalyWords, changeWords, count, counting, createPager, drawn, el, everyWords, HOURS_PER_MONTH, lasting, moment, nothing, periodName, refill, resourceWords, roughly, scheduleWords, SERVICE_NAMES, serviceOf, sinceWords, sourceName, stateIcon, timestamp, whichAccount } from "./aws-costs-format.js";
import { killButton } from "./aws-costs-kill.js";
import { createEvents } from "./aws-costs-tune.js";
import { segmented } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

const CHART_HEIGHT = 230;
/** The rows of a panel that lists what costs most. */
const ROWS = 8;
const HOUR = 3_600_000;

const link = (label, testid, onClick) => makeButton(label, testid, onClick, "aws-link");
const figure = (name, value, note) => el("div", {}, el("dt", {}, name), el("dd", {}, value, note && el("small", {}, note)));

// ---- this month ----

function budgetPart({ forecast: { budget, spent, budgetReachedOn }, settings: { monthlyBudgetUsd } }, ctx) {
  if (budget === null && monthlyBudgetUsd !== null) return [el("p", { className: "aws-note" }, `The budget of ${roughly(monthlyBudgetUsd)} is for all accounts together.`)];
  if (budget === null) return ctx.canChange() ? [link("Set a monthly budget", "aws-set-budget", () => ctx.open("settings", "budget"))] : [];
  // Credits can be more than what was spent.
  const state = spent >= budget ? "critical" : budgetReachedOn ? "warning" : "good", amount = roughly(budget), share = Math.max(0, spent / budget * 100);
  const words = state === "critical" ? `Over the ${amount} budget` : state === "warning" ? `Heading over the ${amount} budget, on ${dayLabel(budgetReachedOn)}` : `Within the ${amount} budget`;
  return [
    el("div", { className: "aws-meter", attrs: { role: "meter", "data-state": state, "aria-label": "Spent of the monthly budget", "aria-valuemin": 0, "aria-valuemax": budget, "aria-valuenow": Math.min(Math.max(0, spent), budget) } }, el("span", { style: `width: ${Math.min(100, share)}%` })),
    el("p", { className: "aws-state", testid: "aws-budget-state" }, stateIcon(state), `${words}. ${Math.round(share)}% is spent.`),
  ];
}

/** The accounts that are shown, and how many of them have their bill read. */
const shownAccounts = ({ accounts, picked }) => accounts.filter(({ id }) => picked.includes(id));
const billedAmong = (costs) => shownAccounts(costs).filter(({ billed }) => billed).length;
/** What the amounts are that no bill has. */
const notBilled = (costs) => ["Calculated from what runs and is used", "Calculated, or not billed yet", "Measured, not billed yet"][billedAmong(costs) ? billedAmong(costs) < shownAccounts(costs).length ? 1 : 2 : 0];

/** Where the days to come are from. `waits`: a bill is read, but there is no forecast yet. */
const FORECAST_NOTES = {
  aws: "The days to come are AWS's own forecast.", week: "The days to come are taken to be like the last week.", mixed: "The days to come are AWS's own forecast where there is one, and like the last week or like now where there is none.",
  waits: "It is the current rate, because there is no forecast yet.", rate: "It is what everything costs now, until the end of the month.",
};
const NEXT_MONTH = { aws: "AWS's forecast", week: "if it is like the last week", mixed: "AWS's forecast, and the last week" };

const monthFigures = (costs, { forecast: { spent, estimated, atCurrentRate, lastMonth, nextMonth, source }, live } = costs) => [
  figure("Spent so far", dollars(spent), estimated >= 0.005 && (estimated > spent - 0.005 ? notBilled(costs).toLowerCase() : `${dollars(estimated)} of it ${notBilled(costs).toLowerCase()}`)),
  live && figure("Right now", anHour(live.hourly), `${dollars(live.hourly * 24)} a day`),
  figure("If it goes on like now", roughly(atCurrentRate), "at the end of the month"),
  lastMonth && figure("Last month", roughly(lastMonth.usd), `${roughly(lastMonth.toSameDay)} by the same day`),
  nextMonth && figure("Next month", roughly(nextMonth.usd), NEXT_MONTH[source]),
].filter(Boolean);

function monthSource({ days, budget }, estimated) {
  const states = { billed: "Billed", estimated, forecast: "Forecast" };
  let totals = [];
  return {
    draw(width) {
      const chart = monthChart({ days, budget, width, height: CHART_HEIGHT, label: "How this month adds up" });
      ({ totals } = chart);
      return chart;
    },
    tip: (index) => ({
      title: dayLabel(days[index].day), note: states[days[index].kind],
      rows: days[index].kind === "forecast"
        ? [{ name: "by then", value: dollars(totals[index].total) }, { name: "at least", value: dollars(totals[index].low) }, { name: "at most", value: dollars(totals[index].high) }]
        : [{ name: "so far", value: dollars(totals[index].total) }, { name: "that day", value: dollars(days[index].usd) }],
    }),
    table: () => ({ heads: ["Day", "Cost", "Adds up to", "State"], rows: totals.map((sum, index) => [dayLabel(sum.day), dollars(days[index].usd), dollars(sum.total), states[sum.kind]]) }),
  };
}

function month(ctx) {
  const total = el("p", { className: "aws-hero", testid: "aws-forecast-total" }), range = el("p", { className: "aws-note" }), budget = el("div", { className: "aws-budget" }), figures = el("dl", { className: "aws-figures" });
  const chart = createChart("How this month adds up", "aws-month-chart");
  return {
    body: [el("div", { className: "aws-month" }, el("div", {}, total, range, budget, figures), chart.element)], actions: [chart.toggle],
    update(costs) {
      const { forecast, live } = costs, name = new Date(`${forecast.month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
      chart.element.hidden = chart.toggle.hidden = figures.hidden = range.hidden = !live;
      if (!live) { total.textContent = "Not read yet"; refill(budget, []); return; }
      total.textContent = roughly(forecast.total);
      range.textContent = `Forecast for ${name}${forecast.high - forecast.low >= 1 ? `, between ${roughly(forecast.low)} and ${roughly(forecast.high)}` : ""}. ${FORECAST_NOTES[forecast.source === "rate" && billedAmong(costs) ? "waits" : forecast.source]}`;
      refill(budget, budgetPart(costs, ctx));
      refill(figures, monthFigures(costs));
      chart.update(monthSource(forecast, notBilled(costs)));
    },
  };
}

// ---- the accounts ----

/** How an account is doing: a state for the icon, and its words. */
function accountState(account) {
  const { enabled, check, working, sources } = account;
  if (check?.error) return ["critical", "It could not be read ", counting("ago", check.at), `: ${check.error}`];
  if (!enabled) return ["info", check ? `Paused. Read ${ago(check.at)}.` : "Paused."];
  if (!check) return ["info", working ? "Being read for the first time…" : "Not read yet."];
  const failed = Object.keys(sources).filter((source) => sources[source].error).map((source) => sourceName(account, source));
  return [failed.length ? "warning" : "good", "Read ", counting("ago", check.at), failed.length ? `, without ${failed.join(", ")}.` : "."];
}

/** How often an account is read, in a few words. */
const pace = ({ scanSeconds, schedule }) => scanSeconds === null ? scheduleWords(schedule) : everyWords(scanSeconds);

function watched(ctx) {
  const change = link("Add or change accounts", "aws-change-accounts", () => ctx.open("settings", "accounts"));
  const rows = el("tbody"), table = el("div", { className: "aws-scroll" }, el("table", { className: "aws-table", testid: "aws-accounts" }, el("thead", {}, el("tr", {}, ["Account", "An hour", "This month", "Forecast"].map((head, index) => el("th", { className: index ? "number" : "", scope: "col" }, head)))), rows));
  function row(account, settings, picked, several) {
    const tools = itemTools(ctx, { title: named(`${SERVICE_NAMES[serviceOf(account)]} account`, account.name), accounts: [account.id], about: () => account });
    const { id, name, hourly, spent, forecast } = account, [state, ...words] = accountState(account), isOnly = picked.length === 1 && picked[0] === id;
    const title = several ? el("button", { type: "button", className: "aws-link", testid: "aws-account-only", title: isOnly ? "Show all accounts" : "Show only this account", onclick: () => ctx.pick(isOnly ? [] : [id]), attrs: { "aria-pressed": String(isOnly) } }, name) : el("strong", {}, name);
    return el("tr", { className: picked.includes(id) ? "" : "aws-not-shown", testid: "aws-account-row", attrs: { "data-account": id } }, el("td", {}, el("div", { className: "aws-cell-head" }, title, tools), el("small", { className: "aws-account-state" }, stateIcon(state), el("span", {}, words)), el("small", {}, [whichAccount(account), pace(settings)].filter(Boolean).join(" · ")), killButton(ctx, id, "aws-link danger")),
      ...[hourly, hourly === null ? null : spent, hourly === null ? null : forecast].map((usd, index) => el("td", { className: "number" }, usd === null ? "" : index === 2 ? roughly(usd) : dollars(usd))));
  }
  return { body: [table, change], actions: [], update({ accounts, picked, settings }) {
    change.hidden = !ctx.canChange();
    refill(rows, accounts.map((account) => row(account, settings.accounts.find(({ id }) => id === account.id), picked, accounts.length > 1)));
  } };
}

// ---- cost over time ----

/** "$1,234 in the last 30 days, +12% against the 30 days before". */
export function totalWords({ total, previousTotal, days }, period) {
  const change = changeWords(total, previousTotal), before = days.length === 1 ? "the day before" : `the ${days.length} days before`;
  return [el("strong", {}, dollars(total)), ` ${periodName(period).toLowerCase()}`, change && `, ${change === "same" ? "the same as" : change === "new" ? "nothing in" : `${change} against`} ${before}`];
}

function daily() {
  const words = el("p", { className: "aws-note", testid: "aws-period-total" }), names = el("div"), chart = createChart("Cost a day by service", "aws-daily-chart");
  return {
    body: [words, chart.element, names], actions: [chart.toggle],
    update({ services, ranked, period, live }) {
      chart.element.hidden = chart.toggle.hidden = names.hidden = !live;
      if (!live) { words.textContent = "Not read yet."; return; }
      const source = dailySource(services, ranked, CHART_HEIGHT);
      words.replaceChildren(...totalWords(services, period).filter(Boolean));
      names.replaceChildren(drawn(legend(source.names)));
      chart.update(source);
    },
  };
}

function rateParts({ running, metered, steady }) {
  const parts = [["running now", running], ["used in the last hour", metered], ["usual use", steady]].filter(([, usd]) => usd >= 0.00005);
  return parts.length === 1 ? parts[0][0] : parts.map(([name, usd]) => `${name} ${anHour(usd)}`).join(", ");
}

const rateRow = (rate) => el("li", {}, el("span", {}, rate.service, el("small", {}, rateParts(rate))), el("b", {}, anHour(rate.hourly)));

/** A mark under the line of the cost an hour: a day where it begins, and the time in between. */
const mark = (at) => new Date(at).getHours() ? new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function rateSource(points) {
  return {
    draw: (width) => rateChart({ points, width, height: 170, label: "Cost an hour", time: mark }),
    tip: (index) => ({ title: moment(points[index].at), rows: [{ name: "an hour", value: dollars(points[index].value) }] }),
    table: () => ({ heads: ["Time", "An hour"], rows: points.map(({ at, value }) => [moment(at), dollars(value)]).reverse() }),
  };
}

function liveRate() {
  let costs = null;
  const rate = el("p", { className: "aws-big", testid: "aws-live-rate" }), read = el("p", { className: "aws-note" }), chart = createChart("Cost an hour", "aws-live-chart"), waiting = nothing("The line appears after a few readings."), rates = el("ul", { className: "aws-rates" });
  const span = segmented("aws-live-span", [["24", "24 hours"], ["168", "7 days"]], () => drawLine());
  function drawLine() {
    const hours = Number(span.value()), points = costs.samples.filter(({ at }) => at >= Date.now() - hours * HOUR).map(({ at, hourly }) => ({ at, value: hourly })), enough = points.length > 1;
    chart.element.hidden = !enough;
    waiting.hidden = enough;
    if (enough) chart.update(rateSource(points));
  }
  return {
    body: [el("div", { className: "aws-rate-head" }, el("div", {}, rate, read), span.element), chart.element, waiting, rates], actions: [chart.toggle],
    update(next) {
      costs = next;
      const { live } = costs;
      rate.textContent = live ? `${dollars(live.hourly)} an hour` : "Not read yet";
      read.textContent = live ? `${dollars(live.hourly * 24)} a day, ${dollars(live.hourly * HOURS_PER_MONTH)} a month. Read ${ago(live.at)}.` : "";
      drawLine();
      refill(rates, live ? [...live.services].sort((left, right) => right.hourly - left.hourly).slice(0, ROWS).map(rateRow) : []);
    },
  };
}

// ---- what costs it ----

/** The names of one dimension that cost most, with bars that all start at the same edge. A service has the colour it has in the chart of the days. */
function ranked(key, dimension, many) {
  return (ctx) => {
    const list = el("ol", { className: "aws-ranked", testid: `aws-ranked-${key}` }), more = link("", `aws-all-${key}`, () => ctx.open("breakdown", { dimension }));
    return {
      body: [list, more], actions: [],
      update(costs) {
        const { rows } = costs[key], most = Math.max(...rows.map((row) => row.usd), 0.01), coloured = key === "services";
        refill(list, !rows.length ? [el("li", {}, nothing(costs.live ? "Nothing cost anything in this period." : "Not read yet."))] : rows.slice(0, ROWS).map((row) => el("li", {}, el("button", { type: "button", onclick: () => ctx.open("breakdown", { dimension, name: row.name }) },
          el("span", { className: "aws-ranked-name" }, row.name), el("b", {}, dollars(row.usd)), el("small", {}, changeWords(row.usd, row.previous)),
          el("span", { className: "aws-bar", style: `width: ${Math.max(0.5, row.usd / most * 100)}%`, attrs: coloured ? { "data-series": seriesOf(costs.ranked, row.name) } : {} })))));
        more.textContent = rows.length > ROWS ? `All ${rows.length} ${many}` : "What they are made of";
        more.hidden = !rows.length;
      },
    };
  };
}

function resourceRow(ctx, resource) {
  const { name, running, startedAt, hourly, idle, ...rest } = resource, tools = itemTools(ctx, { title: named("resource", name), accounts: [resource.account], about: () => resource });
  const since = running && startedAt ? sinceWords(startedAt) : running ? "" : "not running";
  return el("tr", { testid: "aws-resource" },
    el("td", {}, el("div", { className: "aws-cell-head" }, el("strong", {}, name), tools), el("small", {}, resourceWords(rest)), idle && el("small", { className: "aws-idle" }, stateIcon("warning"), idle)),
    el("td", { className: "aws-since" }, since), el("td", { className: "number" }, hourly === null ? "not known" : dollars(hourly)), el("td", { className: "number" }, hourly === null ? "" : roughly(hourly * HOURS_PER_MONTH)));
}

/** Resources as a table a page at a time; `pick` chooses which. */
function resourceTable(testid, pick, words, empty) {
  return (ctx) => {
    const note = el("p", { className: "aws-note" }), rows = el("tbody"), none = nothing(empty), pager = createPager(10, `${testid}-pager`, (items) => refill(rows, items.map((resource) => resourceRow(ctx, resource))));
    const table = el("div", { className: "aws-scroll" }, el("table", { className: "aws-table", testid }, el("thead", {}, el("tr", {}, ["Resource", "Since", "An hour", "A month"].map((head, index) => el("th", { className: ["", "aws-since", "number", "number"][index], scope: "col" }, head)))), rows));
    return {
      body: [note, table, none, pager.element], actions: [],
      update({ live }) {
        const items = live ? pick(live) : [];
        note.textContent = items.length ? words(items, live) : "";
        table.hidden = !items.length;
        none.hidden = items.length > 0;
        none.textContent = live ? empty : "Not read yet.";
        pager.update(items);
      },
    };
  };
}

const monthly = (items) => roughly(items.reduce((sum, item) => sum + (item.hourly ?? 0), 0) * HOURS_PER_MONTH);
const resources = resourceTable("aws-resources", (live) => live.resources, (items, { resourceCount }) => `${count(resourceCount, "resource")} that AWS bills by the hour${resourceCount > items.length ? `; the ${items.length} that cost most are listed` : ""}.`, "Nothing that costs by the hour runs.");
const idle = resourceTable("aws-idle", (live) => live.idle, (items) => `${count(items.length, "resource")} nobody seems to use, ${monthly(items)} a month together.`, "Nothing looks unused.");

// ---- what happened ----

/** Words that a person or the AI wrote, in the direction of their own language. */
const written = (tag, text, properties = {}) => el(tag, { dir: "auto", ...properties }, text);

/** One thing that happened: its sign, what it is, when and how much, the details, and what can be done about it. */
export const eventItem = (state, title, [when, ...facts], text, tools, extra = []) => el("li", { className: "aws-event" }, stateIcon(state), el("div", {}, written("strong", title), el("small", {}, el("time", {}, when), facts.filter(Boolean).map((fact) => ` · ${fact}`)), text && written("p", text), ...extra), tools);

const CONFIRMED = { daily: "The bill confirmed it.", aws: "AWS found it too." };
/** A machine with an earlier version says of a jump, whose id begins with “live”, what it would cost in a day. */
export function anomalyItem(ctx, anomaly) {
  const { id, account, from, to, impact, per, causes, explanation, confirmed } = anomaly, subject = anomalySubject(ctx.costs(), anomaly), going = to === null, when = per === "day" ? daySpan(from, to) : going ? `since ${timestamp(from)}` : timestamp(from, to);
  return eventItem(going ? "serious" : "info", anomalyWords(anomaly), [going ? `going on ${when}` : when, `${dollars(impact)} more ${id.startsWith("live|") ? "a day" : "than usual"}`, anomaly.service && anomaly.region, accountName(account)],
    [explanation ?? causes.join("; "), confirmed && CONFIRMED[confirmed.by]].filter(Boolean).join(" "), itemTools(ctx, subject), nextSteps(ctx, subject));
}

const SUSPICION_STATES = { low: "info", medium: "warning", high: "critical" };
/** What looked suspicious, in short: what the AI makes of it, or else why it is told. */
export function suspicionItem(ctx, suspicion, whole = [suspicion.explanation ?? suspicion.text]) {
  const { account, severity, title, at, last, day, from, region, service } = suspicion, subject = suspicionSubject(ctx.costs(), suspicion);
  return eventItem(SUSPICION_STATES[severity], title, [day ? dayLabel(day) : timestamp(at, last), !title.includes(service) && service, !title.includes(region) && region, from && !title.includes(from) && `from ${from}`, accountName(account)], "", itemTools(ctx, subject), [...whole.filter(Boolean).map((part) => typeof part === "string" ? written("p", part) : part), ...nextSteps(ctx, subject)]);
}

/** Unusual costs and what looked suspicious, in one list: what still goes on, then the latest. */
export const allFound = ({ anomalies, suspicions }) => [...anomalies.map((anomaly) => ({ anomaly, at: anomaly.to ?? Infinity, from: anomaly.from })), ...suspicions.map((suspicion) => ({ suspicion, at: suspicion.last, from: suspicion.at }))]
  .sort((left, right) => left.at === right.at ? right.from - left.from : right.at - left.at);

const CHANGED = { started: "started", stopped: "stopped", changed: "changed size" };
/** `dismiss` is false in the record of everything that happened. */
export function changeItem(ctx, change, dismiss = true) {
  const { account, what, resource, before, after, actor, at, group } = change, title = `${resource.name} ${group ? "scaled by itself" : CHANGED[what]}`, more = after - before, unknown = before === null || after === null;
  return eventItem(what === "started" ? "warning" : "info", title, [timestamp(at), unknown ? "price not known" : `${more < 0 ? "−" : "+"}${anHour(Math.abs(more))}`, resourceWords({ ...resource, account }), actor && `by ${actor}`], "", itemTools(ctx, { title: named("change", title), dismiss: dismiss && { what: "change", account, id: change.id, title }, accounts: [account], about: () => change }));
}

/** Longer than this after it happened, an alert was not raised because it happened but because somebody looked. */
const RAISED_AT_ONCE_MS = 10 * 60_000;
const toldWords = (at, happenedAt) => at - happenedAt < RAISED_AT_ONCE_MS ? `told ${lasting(at - happenedAt)} after it happened` : `told on ${moment(at)}`;
export function alertItem(ctx, alert, extra = []) {
  const { account, title, text, at, happenedAt, resolvedAt, rule } = alert, subject = alertSubject(ctx.costs(), alert), { explanation } = subject.thing ?? {};
  return eventItem(resolvedAt === null ? "warning" : "info", title, [resolvedAt === null ? `since ${timestamp(at)}` : timestamp(happenedAt ?? at), happenedAt && toldWords(at, happenedAt), rule, accountName(account)],
    text, itemTools(ctx, subject), [explanation && !text.includes(explanation) && written("p", `The AI: ${explanation}`), ...nextSteps(ctx, subject), ...extra]);
}

/** A list of things that happened, a few at a time. */
function happened(testid, pick, draw, empty, more) {
  return (ctx) => {
    const none = nothing(empty), events = createEvents(ctx, { testid, size: 5, draw });
    return {
      body: [events.list, none, events.pager, more && link(more.label, `${testid}-more`, () => ctx.open(more.tab))].filter(Boolean), actions: [],
      update(costs) {
        const items = pick(costs);
        none.textContent = costs.live ? empty : "Not read yet.";
        none.hidden = items.length > 0;
        events.update(items);
      },
    };
  };
}

// ---- the AI ----

/** When it happened, as the AI has it from the data, or else when the AI wrote about it. */
const findingTime = (at, analysed) => /^\d{4}-\d\d-\d\d$/.test(at ?? "") ? dayLabel(at) : Date.parse(at ?? "") ? timestamp(Date.parse(at)) : `Found ${timestamp(analysed)}`;

function findingItem(ctx, finding, analysed) {
  const { title, detail, severity, monthlyUsd, action } = finding, subject = { title: named("finding", title), dismiss: { what: "finding", account: null, id: `${analysed.id}/${title}`, title }, accounts: [], about: () => finding, tune: analysisWords(title), steps: action ? [stepNamed("Do this")] : [] };
  return eventItem(severity, title, [findingTime(finding.at, analysed.at), typeof monthlyUsd === "number" && Math.abs(monthlyUsd) >= 1 && `${roughly(Math.abs(monthlyUsd))} a month`], detail, itemTools(ctx, subject), [action && written("p", action, { className: "aws-action" }), ...nextSteps(ctx, subject)]);
}

function notAnalysed({ settings, runs, working, live }) {
  if (working.analysis !== null) return "The AI is reading the costs…";
  if (!settings.analysis.enabled) return "The AI analysis is switched off.";
  if (runs.analysis?.error) return `The AI could not analyse the costs: ${runs.analysis.error}`;
  return live ? "Nothing was analysed yet." : "The first analysis follows the first reading.";
}

const lastAnalysis = ({ analyses }) => analyses.find((item) => item.reason !== "question") ?? null;

function analysisParts(ctx, costs) {
  const { settings, runs, next } = costs, last = lastAnalysis(costs);
  if (!last) return [nothing(notAnalysed(costs))];
  const { headline, summary, findings } = last.answer;
  return [
    written("p", headline, { className: "aws-headline", testid: "aws-analysis-headline" }), written("p", summary), el("ul", { className: "aws-events" }, findings.map((finding) => findingItem(ctx, finding, last))),
    el("p", { className: "aws-note" }, `Written ${moment(last.at)} by ${last.model}.${settings.analysis.enabled ? ` Next ${ahead(next.analysis)}.` : ""}${runs.analysis?.error ? ` The last try failed: ${runs.analysis.error}` : ""}`),
  ];
}

const answerItem = (ctx, { id, question, text, error, at }) => el("li", { className: "aws-event", testid: "aws-answer" }, el("div", {}, written("strong", question), el("small", {}, moment(at)), written("p", error ? `It could not be answered: ${error}` : text)),
  itemTools(ctx, { title: named("answer to", question), accounts: [], about: () => ({ question, answer: text }), dismiss: { what: "answer", account: null, id, title: question } }));

function analysis(ctx) {
  const last = el("div", { className: "aws-analysis" }), answers = el("ul", { className: "aws-answers" }), question = el("input", { type: "text", dir: "auto", maxLength: 1000, required: true, minLength: 3, placeholder: "Why did yesterday cost more?", testid: "aws-question", attrs: { "aria-label": "Ask about these costs" } });
  const again = makeButton("Analyse now", "aws-analyse", () => ctx.ask("analyse")), send = el("button", { type: "submit", className: "ghost compact", testid: "aws-ask" }, "Ask");
  const form = el("form", { className: "aws-ask", async onsubmit(event) {
    event.preventDefault();
    if (await ctx.ask("ask", { question: question.value, accounts: ctx.picked() })) question.value = "";
  } }, question, send);
  return {
    body: [last, form, answers], actions: [again],
    update(costs) {
      const { working, analyses } = costs, answered = analyses.filter((item) => item.reason === "question").slice(0, 3);
      refill(last, analysisParts(ctx, costs));
      again.disabled = working.analysis !== null;
      again.textContent = working.analysis === null ? "Analyse now" : "Analysing…";
      again.hidden = form.hidden = !ctx.canChange();
      send.disabled = working.question !== null;
      refill(answers, [...(working.question ? [el("li", { className: "aws-busy" }, written("strong", working.question), el("p", {}, "Looking for the answer…"))] : []), ...answered.map((item) => answerItem(ctx, item))]);
    },
  };
}

// ---- what Bob is told about a panel ----

/** So many rows of a list. */
const TOLD = 40;
/** The names that cost most, with their days or without. */
const daysOf = ({ rows, ...whole }) => ({ ...whole, rows: rows.slice(0, 15).map(({ details, ...row }) => row) });
const namesOf = ({ rows, days, ...whole }) => ({ ...whole, rows: rows.slice(0, 20).map(({ days: each, details, ...row }) => row) });
/** One reading an hour is enough to see where the cost an hour went. */
const hourlyOf = ({ live, samples }) => live && { at: live.at, hourly: live.hourly, services: live.services, hours_before: samples.filter(({ at }, index) => !index || Math.floor(at / HOUR) !== Math.floor(samples[index - 1].at / HOUR)) };
export const alertsFacts = (costs) => ({ raised: costs.alerts.slice(0, 20), alerts_that_are_set_up: rulesFacts(costs) });

/** Every panel a project can put on its page, and what of it Bob gets to know. */
export const PANELS = {
  month: { title: "This month", make: month, about: ({ forecast }) => forecast }, watched: { title: "Accounts", make: watched, about: ({ accounts }) => accounts },
  daily: { title: "Cost a day", make: daily, about: ({ services }) => daysOf(services) }, live: { title: "Right now", make: liveRate, about: hourlyOf },
  services: { title: "Services", make: ranked("services", "usage", "services"), about: ({ services }) => namesOf(services) }, regions: { title: "Regions", make: ranked("regions", "region", "regions"), about: ({ regions }) => namesOf(regions) },
  accounts: { title: "Cost by account", make: ranked("byAccount", "account", "accounts"), about: ({ byAccount }) => namesOf(byAccount) },
  resources: { title: "Running resources", make: resources, about: ({ live }) => live && live.resources.slice(0, TOLD) }, idle: { title: "Looks unused", make: idle, about: ({ live }) => live && live.idle.slice(0, TOLD) },
  anomalies: { title: "Anomalies", about: (costs) => allFound(costs).slice(0, 20), make: happened("aws-anomalies", allFound, (ctx, { anomaly, suspicion }) => anomaly ? anomalyItem(ctx, anomaly) : suspicionItem(ctx, suspicion), "Nothing unusual was found.", { label: "All anomalies", tab: "anomalies" }) },
  activity: { title: "Latest changes", about: ({ changes }) => changes, make: happened("aws-changes", ({ changes }) => changes, (ctx, change) => changeItem(ctx, change), "No resource started, stopped or changed size in the last week.", { label: "All activity", tab: "activity" }) },
  analysis: { title: "Analysis", make: analysis, about: lastAnalysis, tune: analysisWords() }, alerts: { title: "Alerts", about: alertsFacts, make: happened("aws-last-alerts", ({ alerts }) => alerts.slice(0, 20), (ctx, alert) => alertItem(ctx, alert), "No alert was raised.", { label: "All alerts", tab: "alerts" }) },
};
