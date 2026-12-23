// Bob's hands on the page: he presses, types and chooses in the app as the person would, one screen at a time. The page lists
// what it shows now, the server answers with the next steps (src/server/control-center-app.ts), and each step is shown as it is
// done. A step that deletes, sends or gives access stops here until the person says yes. Never sees or fills a password.
import { api } from "./api.js";
import { currentScreen } from "./current-screen.js";
import { appPlaces } from "./spotlight.js";

const MAX_ROUNDS = 14;
const MAX_CONTROLS = 250;
const SETTLE_MS = 450;
const TEXT_LIMIT = 5000;
const CONTROLS = "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=switch], [role=menuitem], [role=menuitemradio], [role=option], [contenteditable=true]";
const SECRET = /password|passcode|secret|token|api.?key|credential|one-time/i;
/** Bob's own window and what only decorates the page are not part of what he works on. */
const OWN = "#controlChat, #openControlCenterButton, .toast, .xterm, [aria-hidden=true]";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (text, limit) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

/** The topmost dialog that covers the page, else the page: only that can be used now. */
const surface = () => [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body;

function kindOf(node) {
  const role = node.getAttribute("role");
  if (node.matches("select")) return "choice";
  if (role === "switch" || node.matches("input[type=checkbox], input[type=radio]")) return "switch";
  if (role === "tab") return "tab";
  if (node.matches("input:not([type=button], [type=submit]), textarea, [contenteditable=true]")) return "text";
  return node.matches("a") ? "link" : "button";
}

/** A label's own words: one that holds its list or box would name every option too. */
function ownWords(label) {
  const copy = label.cloneNode(true);
  for (const field of copy.querySelectorAll("select, textarea, input, button")) field.remove();
  return plain(copy.textContent, 160);
}

function labelOf(node) {
  const named = node.getAttribute("aria-label") || (node.labels?.[0] && ownWords(node.labels[0]));
  return plain(named || node.innerText || node.title || node.placeholder || node.id, 160);
}

function sectionOf(node) {
  for (let box = node.parentElement; box && box !== document.body; box = box.parentElement) {
    const heading = box.querySelector(":scope > :is(legend, h1, h2, h3, h4, header, summary)");
    if (heading && !heading.contains(node)) return plain(heading.textContent, 120);
  }
  return "";
}

function valueOf(node, kind) {
  if (kind === "choice") return plain(node.selectedOptions[0]?.textContent, 120);
  if (kind === "switch") return (node.checked ?? node.getAttribute("aria-checked") === "true") ? "on" : "off";
  if (kind === "tab") return node.getAttribute("aria-selected") === "true" ? "open" : "closed";
  if (kind === "text") return plain(node.value ?? node.textContent, 200);
  return node.getAttribute("aria-pressed") === "true" ? "pressed" : undefined;
}

const usable = (node) => !node.disabled && !node.closest(OWN) && !node.matches("input[type=password], input[type=file], input[type=hidden]")
  && !SECRET.test(`${node.autocomplete ?? ""} ${node.matches("input, textarea") ? `${node.name ?? ""} ${labelOf(node)}` : ""}`)
  // A styled checkbox is often drawn by its label, with the box itself hidden.
  && (node.matches("input[type=checkbox], input[type=radio]") ? node.closest("label") ?? node : node).checkVisibility({ visibilityProperty: true });

function readScreen() {
  const root = surface();
  const nodes = [...root.querySelectorAll(CONTROLS)].filter(usable);
  // What is in view comes first when there is more than Bob can be told.
  const inView = (node) => { const box = node.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight; };
  const shown = nodes.length > MAX_CONTROLS ? [...nodes.filter(inView), ...nodes.filter((node) => !inView(node))].slice(0, MAX_CONTROLS) : nodes;
  const byId = new Map(shown.map((node, index) => [`c${index + 1}`, node]));
  const controls = [...byId].map(([id, node]) => {
    const kind = kindOf(node), value = valueOf(node, kind);
    return { id, kind, label: labelOf(node), section: sectionOf(node), ...(value !== undefined ? { value } : {}), ...(kind === "choice" ? { options: [...node.options].slice(0, 40).map((option) => plain(option.textContent, 120)) } : {}) };
  });
  const text = [...root.children].filter((node) => !node.matches(OWN) && node.checkVisibility()).map((node) => node.innerText).join("\n");
  return { byId, controls, text: text.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").slice(0, TEXT_LIMIT) };
}

function setValue(node, value) {
  if (node.isContentEditable) node.textContent = value;
  else node.value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Where Bob is pressing, so the person can follow him. */
async function point(node) {
  node.scrollIntoView({ block: "nearest", behavior: "instant" });
  node.classList.add("bob-touch");
  await wait(260);
  setTimeout(() => node.classList.remove("bob-touch"), 500);
}

/** What puts the last job's changes back, newest first. Kept in this page only. */
let putBack = [];
/** The job that waits for a yes, or null. */
let job = null;
let stopped = false;

async function perform(step, byId, work) {
  if (step.do === "open") {
    await appPlaces().find((place) => place.title === step.place).action();
    work.done.push(`Opened “${step.place}”`);
    return;
  }
  const node = byId.get(step.control);
  // The page changed under the plan: the next round reads it again.
  if (!node.isConnected || !usable(node)) return false;
  const name = labelOf(node);
  await point(node);
  if (step.do === "type") {
    const before = node.value ?? node.textContent;
    setValue(node, step.text);
    work.putBack.unshift(() => setValue(node, before));
    work.done.push(`Typed “${plain(step.text, 120)}” in “${name}”`);
  } else if (step.do === "choose") {
    const before = node.value;
    setValue(node, [...node.options].find((option) => plain(option.textContent, 120) === step.option).value);
    work.putBack.unshift(() => setValue(node, before));
    work.done.push(`Set “${name}” to “${step.option}”`);
  } else {
    const isSwitch = kindOf(node) === "switch" && node.type !== "radio";
    node.click();
    if (isSwitch) work.putBack.unshift(() => node.click());
    work.done.push(`Pressed “${name}”`);
  }
}

const announce = () => window.dispatchEvent(new CustomEvent("bob-hands-changed"));

/** What Bob is doing on the screen, for his window: the last thing he did, and the question he waits on. */
export function handsNow() {
  return job && { last: job.done.at(-1) ?? "Looking at the screen", question: job.waiting?.ask ?? null };
}

async function carryOn() {
  const work = job;
  for (; work.rounds < MAX_ROUNDS; work.rounds += 1) {
    await wait(SETTLE_MS);
    if (stopped) return finish("Stopped.");
    const seen = readScreen();
    const answer = await api("/api/control-center/bob/app-step", { method: "POST", body: JSON.stringify({
      goal: work.goal, screen: currentScreen().text, text: seen.text, places: appPlaces().map((place) => place.title).slice(0, 200), controls: seen.controls, done: work.done.slice(-60), undoable: work.putBack.length > 0,
    }) });
    if (stopped) return finish("Stopped.");
    if (answer.finished) return finish(answer.reply.text, answer.reply);
    for (const step of answer.steps) {
      if (step.ask) {
        work.waiting = { ask: step.ask, step, byId: seen.byId };
        announce();
        return { text: step.ask, asks: true };
      }
      if (await perform(step, seen.byId, work) === false) break;
      announce();
      await wait(180);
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
export function workOnScreen(goal) {
  job = { goal, done: [], putBack: [], rounds: 0, waiting: null };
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
  // Bob's answer can show a moment before the job that made it ends.
  const changes = (job?.putBack ?? putBack).splice(0);
  for (const undo of changes) undo();
  return changes.length > 0;
}
