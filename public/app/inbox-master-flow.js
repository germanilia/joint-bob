// How one request went: what Bob heard, how it read the request, what it did and where it waited.
// Times count from the moment the request was sent, so hearing it comes before zero.
// Speech Bob did not act on has no request: its times count from the first thing Bob missed.

export function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const stageNames = { heard: "Heard", route: "Understood", step: "Acted", wait: "Waited for you", reply: "Answered", status: "Status lines" };
const stageNouns = { heard: "hearing", route: "understanding", step: "acting", wait: "waiting for you", reply: "the answer", status: "a status line" };
const rowNames = { heard: "Heard", status: "Status", route: "Understood", step: "Step", ask: "Asked you", pause: "Paused", reply: "Reply" };

function stageOf(event) {
  return event.kind === "ask" || event.kind === "pause" ? "wait" : event.kind;
}

function seconds(ms) {
  return (ms / 1000).toFixed(1) + " s";
}

function offset(ms) {
  const length = seconds(Math.abs(ms));
  return (length === "0.0 s" ? "" : ms < 0 ? "−" : "+") + length;
}

// What each stage took. A stage that did not happen has no entry.
function stageTimes(trace) {
  const of = stage => trace.filter(event => stageOf(event) === stage);
  const total = events => events.reduce((sum, event) => sum + (event.ms ?? 0), 0);
  const times = {};
  // Hearing runs from the first words to the moment the request was sent.
  const firstWords = trace.findLast(event => event.kind === "heard" && event.text === "First words" && event.at <= 0);
  if (firstWords) times.heard = -firstWords.at;
  else if (of("heard").length) times.heard = 0;
  if (of("route").length) times.route = total(of("route"));
  // A step also counts the time it waited for the person and for each decision inside a window. Take those out.
  const steps = of("step");
  const inside = [...of("wait"), ...of("route")].filter(part => steps.some(step => part.at >= step.at && part.at <= step.at + (step.ms ?? 0)));
  if (steps.length) times.step = Math.max(0, total(steps) - total(inside));
  if (of("wait").length) times.wait = total(of("wait"));
  if (of("reply").length) times.reply = 0;
  if (of("status").length) times.status = 0;
  return times;
}

// One line that says where a request stopped, or what Bob missed on the way to it.
function breakLine(turn) {
  const trace = turn.trace;
  const failed = trace.find(event => event.failed && event.at >= 0) ?? trace.findLast(event => event.failed);
  const cause = failed ?? (turn.status === "interrupted" ? trace.findLast(event => event.kind === "heard" && event.at >= 0) : undefined);
  if (!cause) return;
  const lead = turn.status === "failed" ? "Broke at " : turn.status === "interrupted" ? "Stopped at " : "Missed at ";
  const detail = cause.detail ? " — " + cause.detail.split("\n")[0] : "";
  const alike = trace.filter(event => event.failed && event.text === cause.text).length - 1;
  return element("p", "master-flow-broke", lead + stageNouns[stageOf(cause)] + ": " + cause.text + detail
    + (alike > 0 ? " (and " + alike + " more like it)" : ""));
}

// The bar places every timed event between the first words and the end of the request.
function timeBar(turn, times, choose) {
  const timed = turn.trace.filter(event => event.ms !== undefined && event.kind !== "status");
  const start = Math.min(0, -(times.heard ?? 0));
  const end = Math.max(turn.durationMs, ...timed.map(event => event.at + event.ms), 1);
  const share = ms => (ms / (end - start)) * 100;
  const bar = element("div", "master-flow-bar");
  bar.setAttribute("aria-hidden", "true");
  function segment(stage, at, ms, label, failed) {
    const mark = element("span", failed ? "failed" : "");
    mark.dataset.stage = stage;
    mark.style.left = "calc(" + share(at - start) + "% + 1px)";
    mark.style.width = "calc(" + share(ms) + "% - 2px)";
    mark.title = stageNames[stage] + " · " + seconds(ms) + " · " + label;
    mark.addEventListener("click", () => choose(stage));
    bar.append(mark);
  }
  if (times.heard) segment("heard", start, times.heard, "from the first words until the request was sent");
  // Waiting for the person happens inside a step, so it is drawn last, on top.
  for (const event of [...timed.filter(event => stageOf(event) !== "wait"), ...timed.filter(event => stageOf(event) === "wait")]) {
    segment(stageOf(event), event.at, event.ms, event.text, event.failed);
  }
  const axis = element("div", "master-flow-axis");
  const sent = element("span", "", "sent");
  sent.style.left = share(-start) + "%";
  const last = element("span", "", offset(end));
  last.style.right = "0";
  axis.append(...(start < 0 ? [element("span", "", offset(start))] : []), sent, last);
  return [bar, axis];
}

function eventRow(event) {
  const row = element("li", "master-flow-event" + (event.failed ? " failed" : ""));
  row.dataset.stage = stageOf(event);
  const line = element(event.detail ? "summary" : "div", "master-flow-line");
  line.append(element("time", "", offset(event.at)), element("b", "", (event.failed ? "✕ " : "") + rowNames[event.kind]),
    element("span", "", event.text), element("i", "", event.ms === undefined ? "" : seconds(event.ms)));
  if (!event.detail) {
    row.append(line);
    return row;
  }
  const more = element("details", "");
  more.append(line, element("p", "", event.detail));
  row.append(more);
  return row;
}

// The flow of one stored turn. Older turns carry no trace and get no view.
export function flowView(turn) {
  if (!turn.trace?.length) return;
  const view = element("section", "master-flow");
  view.setAttribute("aria-label", "How this request went");
  const times = stageTimes(turn.trace);
  const list = element("ol", "master-flow-events");
  list.append(...turn.trace.map(eventRow));
  const stages = element("div", "master-flow-stages");
  let chosen;
  // Status lines repeat what the panel showed. They stay out of the way until asked for.
  function choose(stage) {
    chosen = chosen === stage ? undefined : stage;
    for (const button of stages.children) button.setAttribute("aria-pressed", String(button.dataset.stage === chosen));
    for (const row of list.children) row.hidden = chosen ? row.dataset.stage !== chosen : row.dataset.stage === "status";
  }
  for (const stage of Object.keys(stageNames).filter(stage => times[stage] !== undefined)) {
    const failed = turn.trace.some(event => event.failed && stageOf(event) === stage);
    const button = element("button", failed ? "failed" : "", (failed ? "✕ " : "") + stageNames[stage] + (times[stage] ? " " + seconds(times[stage]) : ""));
    button.type = "button";
    button.dataset.stage = stage;
    button.addEventListener("click", () => choose(stage));
    stages.append(button);
  }
  choose(undefined);
  const broke = breakLine(turn);
  // Nothing was sent or timed for speech Bob did not act on.
  view.append(...(broke ? [broke] : []), stages, ...(turn.status === "ignored" ? [] : timeBar(turn, times, choose)), list);
  return view;
}

// What a whole call looked like: how its requests ended and how long reading them took.
export function callSummary(turns) {
  const count = status => turns.filter(turn => turn.status === status).length;
  const parts = [turns.length + (turns.length === 1 ? " turn" : " turns")];
  for (const [status, label] of [["completed", "done"], ["failed", "failed"], ["interrupted", "interrupted"], ["ignored", "not acted on"]]) {
    if (count(status)) parts.push(count(status) + " " + label);
  }
  // A reading that failed or was stopped says nothing about how long reading takes.
  const read = turns.flatMap(turn => (turn.trace ?? []).filter(event => event.kind === "route" && event.ms !== undefined && !event.failed));
  const average = events => seconds(events.reduce((sum, event) => sum + event.ms, 0) / events.length);
  const reader = event => /\bJev\b/.test(event.text) ? "Jev" : /\bmodel\b/i.test(event.text) ? "the model" : "built-in rules";
  for (const who of ["built-in rules", "Jev", "the model"]) {
    const events = read.filter(event => reader(event) === who);
    if (events.length) parts.push(events.length + " read by " + who + " in " + average(events) + " on average");
  }
  return parts.join(" · ");
}
