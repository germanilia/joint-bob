// What a person sees between doing something and the machine's answer, on every screen at once. Each screen saves
// its own way: it sends the change, often reads its whole list again, and only then draws the result. On a busy
// machine that took seconds (sharing a profile about six, deleting a secret account two round trips), and nothing
// on screen moved meanwhile, so the click looked lost. Here, for any change sent through api.js:
// - after SHOW_AFTER_MS without an answer a thin bar runs along the top of the page, and the control that started it
//   is marked busy (data-action-busy; it takes no second click) until the change and the reads that follow it have answered;
// - a confirmed Delete or Remove takes the row it was asked from off the screen at once. The row comes back if the
//   change is refused, if no change follows the confirmation, or if the screen still shows it once all is answered.

const SHOW_AFTER_MS = 120;
/** Reads started this soon after a change ended belong to it: the list a screen reads again after saving. */
const FOLLOW_UP_MS = 400;
/** A control clicked this recently is the one that started a change. */
const CONTROL_MS = 1_500;
/** A confirmation is about the row last touched this recently: its menu was opened, then the action chosen. */
const ITEM_MS = 10_000;
/** A confirmed removal waits this long for its change to be sent. */
const REMOVAL_SEND_MS = 3_000;
/** A row still on screen this long after its removal and the reads after it were answered stays: it comes back. */
const REMOVAL_SETTLE_MS = 1_500;
const ITEM_SELECTOR = "li, tr, article, [role=listitem], [role=row], [class*=row], [class*=card], [class*=item]";
const CONTROL_SELECTOR = "button, [role=button], [role=menuitem], [role=switch], a[href], input[type=checkbox], input[type=radio], select";
const LIST_SELECTOR = "ul, ol, tbody, [role=list], [role=grid], [role=rowgroup]";

let lastControl = null;
/** The last click or key press, anywhere: a change sent long after any is the app's own, not a person's. */
let lastActivationAt = -Infinity;
let lastItem = null;
let openerOfConfirm = null;
let removal = null;
let running = 0;
let followUntil = 0;
let showTimer = null;
let hideTimer = null;
let bar = null;
const waitingControls = new Set();
const busyControls = new Set();

/**
 * The row or card of a list that `element` sits in: one of several elements of a kind, one that names what it is
 * (a data-…-id), or an entry of a real list.
 */
export function listItemOf(element) {
  for (let node = element?.closest?.(ITEM_SELECTOR); node && node !== document.body; node = node.parentElement?.closest(ITEM_SELECTOR)) {
    if (node.matches(CONTROL_SELECTOR)) continue;
    const parent = node.parentElement;
    if (!parent) return null;
    const kind = node.classList[0];
    const alike = [...parent.children].some((child) => child !== node && child.tagName === node.tagName && (!kind || child.classList.contains(kind)));
    if (alike || parent.matches(LIST_SELECTOR) || Object.keys(node.dataset).some((key) => key.endsWith("Id"))) return node;
  }
  return null;
}

function noteActivation(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const now = performance.now();
  lastActivationAt = now;
  const control = target.closest(CONTROL_SELECTOR);
  lastControl = control ? { element: control, at: now } : null;
  // The confirmation's own buttons keep the row it is about.
  if (target.closest("#confirmDialog")) return;
  const item = listItemOf(target);
  // A menu keeps the row that opened it: one shown apart from its row (a popover at the page's end), or whose own
  // entries look like a list.
  if (target.closest("[role=menu], [popover]") && (!item || item.closest("[role=menu], [popover]"))) return;
  lastItem = item ? { element: item, at: now } : null;
}
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", noteActivation, true);
  document.addEventListener("click", noteActivation, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") noteActivation(event); }, true);
}

function progressBar() {
  if (bar) return bar;
  bar = document.createElement("div");
  bar.className = "action-progress";
  bar.dataset.testid = "action-progress";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-label", "Working…");
  // In the top layer, so it shows over Settings and other open dialogs too; without popovers, over the page.
  if (supportsPopover) bar.popover = "manual";
  else bar.hidden = true;
  document.body.append(bar);
  return bar;
}
const supportsPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
const isShown = () => Boolean(bar) && (supportsPopover ? bar.matches(":popover-open") : !bar.hidden);
function reveal(element) {
  if (!supportsPopover) { element.hidden = false; return; }
  // Shown again, so it is above a dialog that opened since.
  if (element.matches(":popover-open")) element.hidePopover();
  element.showPopover();
}
function conceal() {
  if (!isShown()) return;
  if (supportsPopover) bar.hidePopover();
  else bar.hidden = true;
}
function show() {
  showTimer = null;
  reveal(progressBar());
  for (const control of waitingControls) {
    // A screen that marks its own control busy ends that itself, maybe after its request: it is left alone.
    if (!control.isConnected || control.closest("dialog:not([open])") || control.hasAttribute("aria-busy")) continue;
    control.dataset.actionBusy = "true";
    control.classList.add("action-busy");
    busyControls.add(control);
  }
  waitingControls.clear();
}
function settle() {
  hideTimer = null;
  if (running) return;
  clearTimeout(showTimer); showTimer = null;
  conceal();
  for (const control of busyControls) { delete control.dataset.actionBusy; control.classList.remove("action-busy"); }
  busyControls.clear();
  waitingControls.clear();
  if (removal?.sent && !removal.failed) {
    const ended = removal;
    ended.timer = setTimeout(() => { if (removal === ended) restoreRemoval(); }, REMOVAL_SETTLE_MS);
  }
}

function restoreRemoval() {
  if (!removal) return;
  clearTimeout(removal.timer);
  removal.element.classList.remove("action-removing");
  removal = null;
}

/** The control that started a change: the one just clicked, or for a change confirmed in the dialog, the one that asked. */
function startingControl() {
  if (!lastControl || performance.now() - lastControl.at > CONTROL_MS) return null;
  return lastControl.element.closest("#confirmDialog") ? openerOfConfirm : lastControl.element;
}

const squeeze = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();
/**
 * What a confirmation names as the thing it removes: what it quotes, or else all that follows its verb ("Delete
 * Work account?" names "Work account").
 */
export function namesOfRemoval(title = "", message = "") {
  const names = [];
  for (const match of `${title}\n${message}`.matchAll(/[“"‘]([^”"’\n]{2,120})[”"’]/g)) names.push(match[1]);
  // A quoted name is the whole name; otherwise all that follows the verb, never a word of it ("Delete 3
  // conversations?" must not match a toolbar that says "conversations").
  if (!names.length) names.push(title.replace(/^\s*(delete|remove)\s+(the\s+)?/i, "").replace(/\s+from joint bob\s*\?*\s*$/i, "").replace(/\?+\s*$/, ""));
  return [...new Set(names.map(squeeze))].filter((name) => name.length >= 2);
}

/**
 * confirmAction calls this as it opens. The returned function is called with the answer: a confirmed removal takes
 * the row the confirmation is about off the screen until its change is answered.
 */
export function confirmationOpened() {
  const now = performance.now();
  openerOfConfirm = lastControl && now - lastControl.at < CONTROL_MS ? lastControl.element : null;
  const item = lastItem && now - lastItem.at < ITEM_MS && lastItem.element.isConnected ? lastItem.element : null;
  // Only a confirmation a click opened is known to be about that click's row: a key may act on something else.
  const opener = openerOfConfirm;
  return (accepted, { removes, title = "", message = "" }) => {
    if (!accepted || !removes || !opener || !item?.isConnected) return;
    // Only the row that shows what is removed: a toolbar, a form row or a bulk delete of many leaves the screen as it is.
    const shown = squeeze(item.textContent ?? "");
    if (!namesOfRemoval(title, message).some((name) => shown.includes(name))) return;
    restoreRemoval();
    item.classList.add("action-removing");
    const pending = { element: item, sent: false, failed: false, timer: null };
    pending.timer = setTimeout(() => { if (removal === pending && !pending.sent) restoreRemoval(); }, REMOVAL_SEND_MS);
    removal = pending;
  };
}

/**
 * api.js calls this for each request: changes, and reads while a change runs or right after it. The returned
 * function is called with whether the request was answered with success.
 */
export function requestStarted({ write, background = false }) {
  if (background || typeof document === "undefined") return () => {};
  if (write ? performance.now() - lastActivationAt > CONTROL_MS : !(running || performance.now() < followUntil)) return () => {};
  running += 1;
  clearTimeout(hideTimer); hideTimer = null;
  let forRemoval = null;
  if (write) {
    const control = startingControl();
    if (control) waitingControls.add(control);
    if (removal && !removal.sent) { removal.sent = true; clearTimeout(removal.timer); }
    forRemoval = removal;
  }
  if (isShown()) show();
  else if (!showTimer) showTimer = setTimeout(show, SHOW_AFTER_MS);
  let ended = false;
  return (ok) => {
    if (ended) return;
    ended = true;
    running -= 1;
    if (write) followUntil = performance.now() + FOLLOW_UP_MS;
    if (forRemoval && !ok && removal === forRemoval) { forRemoval.failed = true; restoreRemoval(); }
    if (!running) { clearTimeout(hideTimer); hideTimer = setTimeout(settle, FOLLOW_UP_MS); }
  };
}
