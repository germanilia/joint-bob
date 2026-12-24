// Bob's hands on the page: he clicks, types, chooses, scrolls, reads, and submits across every accessible part
// of Joint Bob. Built-in or learned flow steps execute directly; novel or partial flows continue via the fast
// UI operator (src/server/control-center-app.ts). Dangerous or unsure steps pause here until the user says yes.
// Never sees, logs, or fills passwords, secrets, or admin-only controls for non-admin accounts.
import { api } from "./api.js";
import { currentScreen } from "./current-screen.js";
import { isNodeAdmin } from "./node-admin.js";
import { appPlaces } from "./spotlight.js";

const MAX_ROUNDS = 16;
const MAX_CONTROLS = 400;
const TEXT_LIMIT = 5_500;
const STANDARD_CONTROLS = "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=switch], [role=menuitem], [role=menuitemradio], [role=option], [role=checkbox], [role=radio], [role=combobox], [role=listbox], [role=link], [contenteditable=true]";
const APP_ITEMS = ".session-item, .project-item, .control-card, .control-row, .inbox-row, .workspace-item, .memory-row, [data-action], [tabindex='0']";
const CONTROLS = `${STANDARD_CONTROLS}, ${APP_ITEMS}`;
const SECRET = /password|passcode|secret|token|api.?key|credential|one-time|otp/i;
/** Bob's own window and what only decorates the page are not part of what he works on. */
const OWN = "#controlChat, #openControlCenterButton, .toast, .xterm, [aria-hidden=true]";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (text, limit) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

/** Waits until DOM mutations settle for ~120ms (capped at 500ms) instead of sleeping blindly. */
function waitForSettle(minMs = 70, quietMs = 120, maxMs = 500) {
  return new Promise((resolve) => {
    let settled = false;
    let quietTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      resolve();
    };
    const bump = () => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietMs);
    };
    const observer = new MutationObserver(bump);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open", "class", "aria-selected", "aria-checked", "disabled"] });
    const maxTimer = setTimeout(finish, maxMs);
    setTimeout(bump, minMs);
  });
}

/** The topmost dialog that covers the page, else the page: only that can be used now. */
const surface = () => [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body;

function kindOf(node) {
  const role = node.getAttribute("role");
  if (node.matches("select")) return "choice";
  if (role === "switch" || role === "checkbox" || role === "radio" || node.matches("input[type=checkbox], input[type=radio]")) return "switch";
  if (role === "tab") return "tab";
  if (node.matches("input:not([type=button], [type=submit]), textarea, [contenteditable=true]")) return "text";
  if (node.matches("a, [role=link]")) return "link";
  if (node.matches("button, summary, [role=button], [role=menuitem], [role=menuitemradio], [role=option], [role=combobox], [role=listbox]")) return "button";
  return "item";
}

/** A label's own words: one that holds its list or box would name every option too. */
function ownWords(label) {
  const copy = label.cloneNode(true);
  for (const field of copy.querySelectorAll("select, textarea, input, button")) field.remove();
  return plain(copy.textContent, 160);
}

function labelOf(node) {
  const named = node.getAttribute("aria-label") || (node.labels?.[0] && ownWords(node.labels[0]));
  const heading = node.matches(APP_ITEMS) ? node.querySelector("h1, h2, h3, h4, b, strong, .title, .session-title, .project-name")?.textContent : "";
  return plain(named || heading || node.innerText || node.title || node.placeholder || node.dataset?.testid || node.id, 160);
}

function sectionOf(node) {
  for (let box = node.parentElement; box && box !== document.body; box = box.parentElement) {
    const heading = box.querySelector(":scope > :is(legend, h1, h2, h3, h4, header, summary)");
    if (heading && !heading.contains(node)) return plain(heading.textContent, 120);
  }
  return "";
}

function valueOf(node, kind) {
  if (kind === "choice") return plain(node.selectedOptions?.[0]?.textContent, 120);
  if (kind === "switch") return (node.checked ?? node.getAttribute("aria-checked") === "true") ? "on" : "off";
  if (kind === "tab") return node.getAttribute("aria-selected") === "true" ? "open" : "closed";
  if (kind === "text") return plain(node.value ?? node.textContent, 200);
  return node.getAttribute("aria-pressed") === "true" ? "pressed" : undefined;
}

const isScrollable = (node) => node.scrollHeight > node.clientHeight + 24 && /(auto|scroll)/.test(getComputedStyle(node).overflowY);

function usable(node) {
  if (node.disabled || node.closest(OWN)) return false;
  if (!isNodeAdmin() && node.closest("[data-admin-only]")) return false;
  if (node.matches("input[type=password], input[type=file], input[type=hidden]")) return false;
  if (SECRET.test(`${node.autocomplete ?? ""} ${node.matches("input, textarea") ? `${node.name ?? ""} ${labelOf(node)}` : ""}`)) return false;
  const checkNode = node.matches("input[type=checkbox], input[type=radio]") ? node.closest("label") ?? node : node;
  if (!checkNode.checkVisibility({ visibilityProperty: true })) return false;
  // Avoid listing wrapper items that have no readable label of their own.
  if (kindOf(node) === "item" && !labelOf(node)) return false;
  return true;
}

function readScreen() {
  const root = surface();
  const seenNodes = new Set();
  const nodes = [];
  for (const node of root.querySelectorAll(CONTROLS)) {
    if (seenNodes.has(node) || !usable(node)) continue;
    seenNodes.add(node);
    nodes.push(node);
  }
  const inView = (node) => {
    const box = node.getBoundingClientRect();
    return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
  };
  const visible = nodes.filter(inView);
  const offscreen = nodes.filter((node) => !inView(node));
  const shown = nodes.length > MAX_CONTROLS ? [...visible, ...offscreen].slice(0, MAX_CONTROLS) : [...visible, ...offscreen];
  const byId = new Map(shown.map((node, index) => [`c${index + 1}`, node]));
  const controls = [...byId].map(([id, node]) => {
    const kind = kindOf(node), value = valueOf(node, kind);
    return {
      id,
      kind,
      label: labelOf(node),
      section: sectionOf(node),
      ...(value !== undefined ? { value } : {}),
      ...(kind === "choice" ? { options: [...node.options].slice(0, 40).map((option) => plain(option.textContent, 120)) } : {}),
      ...(isScrollable(node) ? { scrollable: true } : {}),
    };
  });
  const scrollHint = offscreen.length > 0
    ? `${offscreen.length} controls are off-screen; use scroll (with optional find) to reach items further down or up.`
    : undefined;
  const text = [...root.children].filter((node) => !node.matches(OWN) && node.checkVisibility()).map((node) => node.innerText).join("\n");
  return { byId, controls, scrollHint, text: text.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").slice(0, TEXT_LIMIT) };
}

function setValue(node, value) {
  if (node.isContentEditable) node.textContent = value;
  else node.value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
}

function findScrollContainer(target) {
  if (target && isScrollable(target)) return target;
  const root = surface();
  const candidates = [...root.querySelectorAll("*")].filter((node) => !node.closest(OWN) && node.checkVisibility() && isScrollable(node));
  candidates.sort((a, b) => (b.clientHeight * b.clientWidth) - (a.clientHeight * a.clientWidth));
  return candidates[0] ?? document.scrollingElement ?? document.documentElement;
}

async function performScroll(step, byId) {
  const container = findScrollContainer(step.control ? byId.get(step.control) : null);
  const delta = Math.max(240, Math.round(container.clientHeight * 0.8));
  const wanted = step.find?.trim().toLowerCase();
  const maxPages = wanted ? 8 : 1;
  for (let page = 0; page < maxPages; page += 1) {
    if (wanted) {
      const hit = [...container.querySelectorAll(CONTROLS)].find((node) => usable(node) && labelOf(node).toLowerCase().includes(wanted));
      if (hit) {
        hit.scrollIntoView({ block: "center", behavior: "instant" });
        return `Scrolled to “${step.find}”`;
      }
    }
    const before = container.scrollTop;
    if (step.direction === "top") container.scrollTop = 0;
    else if (step.direction === "bottom") container.scrollTop = container.scrollHeight;
    else container.scrollTop += step.direction === "up" ? -delta : delta;
    await wait(90);
    if (container.scrollTop === before) break;
  }
  return wanted ? `Scrolled ${step.direction} looking for “${step.find}”` : `Scrolled ${step.direction}`;
}

/** Where Bob is pressing, so the person can follow him. */
async function point(node) {
  node.scrollIntoView({ block: "nearest", behavior: "instant" });
  node.classList.add("bob-touch");
  await wait(120);
  setTimeout(() => node.classList.remove("bob-touch"), 420);
}

/** What puts the last job's changes back, newest first. Kept in this page only. */
let putBack = [];
/** The job that waits for a yes, or null. */
let job = null;
let stopped = false;

async function perform(step, byId, work) {
  if (step.do === "open") {
    const target = appPlaces().find((place) => place.title === step.place);
    if (!target) return false;
    await target.action();
    work.done.push(`Opened “${step.place}”`);
    work.recorded.push({ do: "open", place: step.place });
    return true;
  }
  if (step.do === "scroll") {
    const note = await performScroll(step, byId);
    work.done.push(note);
    work.recorded.push({ do: "scroll", direction: step.direction, ...(step.find ? { find: step.find } : {}) });
    return true;
  }
  if (step.do === "key") {
    const target = document.activeElement && !document.activeElement.closest(OWN) ? document.activeElement : surface();
    target.dispatchEvent(new KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
    target.dispatchEvent(new KeyboardEvent("keyup", { key: step.key, bubbles: true, cancelable: true }));
    if (step.key === "Enter" && target instanceof HTMLElement && target.form) target.form.requestSubmit();
    work.done.push(`Pressed ${step.key}`);
    work.recorded.push({ do: "key", key: step.key });
    return true;
  }
  const node = byId.get(step.control);
  if (!node || !node.isConnected || !usable(node)) return false;
  const name = labelOf(node);
  const section = sectionOf(node);
  await point(node);
  if (step.do === "type") {
    const before = node.isContentEditable ? node.textContent : node.value;
    const nextText = step.append ? `${before ?? ""}${step.text}` : step.text;
    node.focus();
    setValue(node, nextText);
    work.putBack.unshift(() => setValue(node, before));
    if (step.submit) {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      if (node.form) node.form.requestSubmit();
    }
    work.done.push(`Typed “${plain(step.text, 120)}” in “${name}”${step.submit ? " and submitted" : ""}`);
    work.recorded.push({ do: "type", label: name, text: step.text, ...(step.submit ? { submit: true } : {}), ...(section ? { section } : {}) });
  } else if (step.do === "choose") {
    const before = node.value;
    const matched = [...(node.options ?? [])].find((option) => plain(option.textContent, 120).toLowerCase() === step.option.toLowerCase());
    if (!matched) return false;
    setValue(node, matched.value);
    work.putBack.unshift(() => setValue(node, before));
    work.done.push(`Set “${name}” to “${step.option}”`);
    work.recorded.push({ do: "choose", label: name, option: step.option, ...(section ? { section } : {}) });
  } else {
    const isSwitch = kindOf(node) === "switch" && node.type !== "radio";
    node.click();
    if (isSwitch) work.putBack.unshift(() => node.click());
    work.done.push(`Pressed “${name}”`);
    work.recorded.push({ do: "press", label: name, ...(section ? { section } : {}) });
  }
  return true;
}

/** Matches a recorded/built-in flow step by label+section onto the live screen and executes it directly. */
async function runFlowSteps(flowSteps, work) {
  for (const flowStep of flowSteps) {
    if (stopped) return "stopped";
    if (flowStep.do === "open" || flowStep.do === "scroll" || flowStep.do === "key") {
      const seen = readScreen();
      if (!(await perform(flowStep, seen.byId, work))) return "fallback";
      announce();
      await waitForSettle();
      continue;
    }
    const seen = readScreen();
    const match = seen.controls.find((c) =>
      c.label.toLowerCase() === flowStep.label.toLowerCase()
      && (!flowStep.section || c.section.toLowerCase() === flowStep.section.toLowerCase()),
    ) ?? seen.controls.find((c) => c.label.toLowerCase().includes(flowStep.label.toLowerCase()));
    if (!match) return "fallback";
    const step = flowStep.do === "type"
      ? { do: "type", control: match.id, text: flowStep.text, submit: flowStep.submit }
      : flowStep.do === "choose"
        ? { do: "choose", control: match.id, option: flowStep.option }
        : { do: "press", control: match.id };
    if (!(await perform(step, seen.byId, work))) return "fallback";
    announce();
    await waitForSettle();
  }
  return "done";
}

const announce = () => window.dispatchEvent(new CustomEvent("bob-hands-changed"));

/** What Bob is doing on the screen, for his window: the last thing he did, and the question he waits on. */
export function handsNow() {
  return job && { last: job.done.at(-1) ?? "Looking at the screen", question: job.waiting?.ask ?? null };
}

async function carryOn() {
  const work = job;
  if (work.flowSteps?.length) {
    const steps = work.flowSteps;
    work.flowSteps = null;
    const outcome = await runFlowSteps(steps, work);
    if (outcome === "stopped") return finish("Stopped.");
    if (outcome === "done") return finish(work.done.at(-1) ?? "Done.");
  }
  for (; work.rounds < MAX_ROUNDS; work.rounds += 1) {
    await waitForSettle();
    if (stopped) return finish("Stopped.");
    const seen = readScreen();
    const answer = await api("/api/control-center/bob/app-step", { method: "POST", body: JSON.stringify({
      goal: work.goal,
      screen: currentScreen().text,
      text: seen.text,
      places: appPlaces().map((place) => place.title).slice(0, 240),
      controls: seen.controls,
      ...(seen.scrollHint ? { scrollHint: seen.scrollHint } : {}),
      done: work.done.slice(-60),
      ...(work.recorded.length ? { recorded: work.recorded.slice(-30) } : {}),
      undoable: work.putBack.length > 0,
    }) });
    if (stopped) return finish("Stopped.");
    if (answer.finished) return finish(answer.reply.text, answer.reply);
    const beforeSurface = surface();
    for (const step of answer.steps) {
      if (step.ask) {
        work.waiting = { ask: step.ask, step, byId: seen.byId };
        announce();
        return { text: step.ask, asks: true };
      }
      if (await perform(step, seen.byId, work) === false) break;
      announce();
      // If a modal opened/closed or page navigation occurred, re-read the new screen immediately.
      if (surface() !== beforeSurface || step.do === "open") break;
      await wait(90);
    }
  }
  return finish("I stopped, because this took more steps than it should. Look at the screen and tell me what is missing.");
}

function finish(text, reply = null) {
  putBack = job.putBack;
  job = null;
  stopped = false;
  announce();
  return { text, reply, asks: false };
}

async function guarded(run) {
  try { return await run(); } catch (error) { finish(""); throw error; }
}

/** Works toward the goal. Resolves when it is done, or with `asks` when a step waits for answerHands(). */
export function workOnScreen(goal, options = {}) {
  job = { goal, done: [], recorded: [], putBack: [], rounds: 0, waiting: null, flowSteps: options.flowSteps ?? null, flowName: options.flowName ?? null };
  announce();
  return guarded(carryOn);
}

/** The person's yes or no to the step that waits. */
export function answerHands(yes) {
  const { step, byId } = job.waiting;
  job.waiting = null;
  if (!yes) return Promise.resolve(finish("Okay, I left it as it is."));
  announce();
  return guarded(async () => { await perform(step, byId, job); return carryOn(); });
}

export function stopHands() {
  if (!job) return;
  if (job.waiting) { job.waiting = null; finish(""); } else stopped = true;
}

/** Puts back the values Bob changed in his last job on this page. False when the page no longer has them. */
export function undoHands() {
  const changes = (job?.putBack ?? putBack).splice(0);
  for (const undo of changes) undo();
  return changes.length > 0;
}
