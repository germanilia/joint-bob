// Desktop Home: the middle of the Inbox place when no conversation is open, or when the brand (Home) is pressed.
// One centred column that scrolls: a greeting by time of day with one plain line, a box to ask Bob, Needs you as cards
// (agent, title, project, the question) with Answer and Snooze, and quiet Push it on, Done and Open; Running, a summary
// of the other places, and Ready to review. Each group shows its first six and "Show all" opens it as one long list
// (workspace.js). The cards' actions are the control center's own: taking
// control to answer (control-lease.js), Push it on (`POST /api/control-center/cards/push`), Done with the closing
// question (control-center.js `markDone`) and opening the conversation. The phone's Home uses `waitingCard` too.
// Spec: docs/superpowers/specs/2026-11-10-ui-redo-paper-design.md; mock: mocks/ui-redo "Desktop · Home". Styles: home.css.

import { api } from "./api.js";
import { briefStatus, cardActionList, questionOf } from "./control-cards.js";
import { decideReview, markDone, openConversation, pushOn } from "./control-center.js";
import { takeControl } from "./control-lease.js";
import { chooseSnooze } from "./control-snooze.js";
import { closeCustomizePopover, homeViewStateKey, initHomeSections, isActivityVisible, syncHomeSections, updateActivitySummary } from "./home-sections.js";
import { renderMarkdown } from "../markdown.js";
import { openNeedDetail } from "./needs-detail.js";
import { elements } from "./elements.js";
import { agentTile, menuIcon } from "./icons.js";
import { currentMobileView, setMobileView } from "./layout.js";
import { toast } from "./shell.js";
import { state } from "./state.js";
import { openGroupPage, useNeedCards } from "./workspace.js";
import { openBobChat } from "./spotlight.js";
import { onPageWake, pageActive } from "./paced.js";

const byId = (id) => document.getElementById(id);
const body = document.body;
const desktop = matchMedia("(min-width: 701px)");
const home = byId("homePage");
const closeButton = byId("homeCloseButton");

let cards = [];
let loaded = false;
/** Inbox pressed while a conversation is open: Home shows over it until a conversation is opened. */
let requested = false;
let shownFor = "";
let spentToday = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- what a card says ---------- */

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
function clock(value) {
  if (!value) return "";
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString() ? timeFormat.format(date) : dayFormat.format(date);
}

/** How long ago it last moved, as the Running list says it: "4 min", "2 h", "3 d". */
export function sinceLabel(value, now = Date.now()) {
  if (!value) return "";
  const minutes = Math.max(0, Math.round((now - Date.parse(value)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}

/** "now", or how long ago in words a line can end with. */
function agoLabel(value) {
  const since = sinceLabel(value);
  return !since || since === "now" ? since : `${since} ago`;
}

function liveLine(card) {
  return card.activity || briefStatus(card.summary) || (card.column === "running" ? "Working…" : "Finished. Open it to review.");
}

/* ---------- a waiting card: Answer, Push it on, Done, Open ---------- */

/** Answering is working in it as the person: control is taken (Bob and auto respond stay out) and the message box is ready. */
async function answer(card) {
  if (card.controlledBy === null) await takeControl(card);
  else await openConversation(card);
  requested = false;
  sync();
  requestAnimationFrame(() => elements.messageInput?.focus({ preventScroll: true }));
}

/**
 * One conversation that waits for the person, as a card. `compact` is the phone's. Push it on first asks what to tell it,
 * in a box on the card (it can stay empty), as Bob's chat does.
 */
export function waitingCard(card, { compact = false } = {}) {
  const root = element("article", `ws-wait${compact ? " compact" : ""}`);
  root.dataset.testid = "home-card";
  root.dataset.key = `${card.projectId}:${card.conversationId}`;
  const [review] = card.pendingReviews ?? [];
  const top = element("div", "ws-wait-top");
  const copy = element("div", "ws-wait-copy");
  const title = element("b", "ws-wait-title", card.title || "Conversation");
  const where = element("span", "ws-wait-where");
  const when = element("time", "", agoLabel(card.updatedAt));
  if (card.updatedAt) { when.dateTime = card.updatedAt; when.title = clock(card.updatedAt); }
  where.append(element("span", "ws-wait-project", card.projectName), when);
  copy.append(title, where);
  top.append(agentTile(card.harnessId, "need", card.agentLabel), copy);
  if (review) top.append(element("span", "chat-badge chat-badge-attention", "Attention required"));
  const question = element("p", "ws-wait-question", questionOf(card));
  question.title = question.textContent;
  // While a mouse is on the card, this replaces the question with the board's latest summary (home.css); it scrolls when long.
  const summary = element("div", "ws-wait-summary markdown");
  if (card.summary) { renderMarkdown(summary, card.summary); root.classList.add("has-summary"); }
  const actions = element("div", "ws-wait-actions");
  const run = (button, work) => {
    button.disabled = true;
    Promise.resolve().then(work).catch((error) => toast.error(error.message)).finally(() => { if (button.isConnected) button.disabled = false; });
  };
  const button = (label, className, testid, work) => {
    const node = element("button", className);
    node.type = "button";
    node.setAttribute("aria-label", label);
    const icon = menuIcon({ Answer: "chat", "Push it on": "play", Snooze: "clock", Done: "check", Open: "transfer", "Allow once": "check", Block: "close" }[label]);
    icon.classList.add("ws-wait-action-icon");
    node.append(icon, element("span", "ws-wait-action-label", label));
    node.dataset.testid = testid;
    node.addEventListener("click", (event) => { event.stopPropagation(); run(node, work); });
    return node;
  };
  const quiet = element("span", "ws-wait-quiet");
  const open = button("Open", "ghost compact ws-wait-open", "home-card-open", () => { requested = false; return openConversation(card); });
  const arrow = chevron();
  arrow.classList.add("ws-wait-open-chevron");
  open.append(arrow);
  if (card.teamAlert) {
    // It is answered in its team, and there is no conversation to read or write to: the card, like its button, opens the team.
    quiet.append(open);
    actions.append(element("span", "ws-home-spacer"), quiet);
    root.append(top, question, summary, actions);
    root.title = "Open the team";
    root.dataset.tap = "";
    root.addEventListener("click", (event) => { if (!event.target.closest("a")) open.click(); });
    return root;
  }
  if (review) {
    // A risky step held by Guardian is answered with its own two buttons.
    actions.append(
      button("Allow once", "primary compact", "home-card-allow", () => decideReview(card, review, "allow")),
      button("Block", "compact soft", "home-card-block", () => decideReview(card, review, "block")),
    );
  } else {
    const answerButton = button("Answer", "primary compact", "home-card-answer", () => answer(card));
    answerButton.title = card.controlledBy === "someone-else" ? "Open it; someone else is in control" : "Open it with you in control, ready to answer";
    const push = button("Push it on", "compact soft", "home-card-push", () => openPushBox(root, card, push));
    push.title = "Tell it to go on, with a word of instructions if you like";
    actions.append(answerButton);
    quiet.append(push);
  }
  const snooze = button("Snooze", "compact soft", "home-card-snooze", () => chooseSnooze(card, snooze));
  snooze.title = "Put it aside for now: it leaves Needs you until the time you choose or something new happens";
  actions.append(snooze);
  const done = button("Done", "compact ghost", "home-card-done", () => markDone(card));
  done.title = card.turnRunning ? "Stop it and close it: it leaves Home, and you can open it again from its project" : "Close it: it leaves Home, and you can open it again from its project";
  quiet.append(done, open);
  actions.append(element("span", "ws-home-spacer"), quiet);
  root.append(top, question, summary, actions);
  // Looking at a card changes nothing; tapping it (not its buttons) shows what exactly it needs, over Home.
  root.tabIndex = 0;
  root.title = "Tap to see what it needs";
  // Touch taps reach only controls (focus-ui.js); the card is one, so a tap on its words opens the sheet.
  root.dataset.tap = "";
  const showDetail = () => openNeedDetail(card, {
    ask: questionOf(card),
    open: () => { requested = false; return openConversation(card); },
    onChange: () => { shownFor = ""; window.dispatchEvent(new CustomEvent("control-center-changed")); },
  });
  root.addEventListener("click", (event) => { if (!event.target.closest("button, a, textarea, form")) showDetail(); });
  root.addEventListener("keydown", (event) => { if (event.target === root && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); showDetail(); } });
  return root;
}

/* ---------- the phone's Needs you deck ---------- */

/** The card the deck shows (kept across redraws, so a refresh does not take the reader back to the first). */
let deckKey = "";

/**
 * Every needs-you card as one swipeable row: scroll-snap, one card nearly the width with the next peeking, "2 of 4", arrow
 * buttons and arrow keys, and a mouse can drag it. Moving through it does nothing to a card (nothing is marked seen).
 */
export function needDeck(items) {
  const deck = element("div", "ws-deck");
  deck.dataset.testid = "needs-deck";
  deck.setAttribute("role", "group");
  deck.setAttribute("aria-roledescription", "carousel");
  deck.setAttribute("aria-label", "What needs you");
  const track = element("div", "ws-deck-track");
  track.dataset.testid = "needs-deck-track";
  track.tabIndex = 0;
  track.setAttribute("aria-label", "Cards that need you; use the arrow keys to move between them");
  for (const [index, card] of items.entries()) {
    const slide = element("div", "ws-deck-slide");
    slide.dataset.index = String(index);
    slide.dataset.key = `${card.projectId}:${card.conversationId}`;
    slide.setAttribute("role", "group");
    slide.setAttribute("aria-label", `${index + 1} of ${items.length}`);
    slide.append(waitingCard(card, { compact: true }));
    track.append(slide);
  }
  const bar = element("div", "ws-deck-bar");
  const previous = element("button", "ghost ws-deck-step", "‹");
  const next = element("button", "ghost ws-deck-step", "›");
  for (const [node, label, testid] of [[previous, "Previous card", "needs-deck-previous"], [next, "Next card", "needs-deck-next"]]) { node.type = "button"; node.setAttribute("aria-label", label); node.title = label; node.dataset.testid = testid; }
  const position = element("span", "ws-deck-position");
  position.dataset.testid = "needs-deck-position";
  position.setAttribute("aria-live", "polite");
  bar.append(previous, position, next);
  deck.append(track, bar);

  const slides = () => [...track.children];
  const indexNow = () => {
    const all = slides();
    if (!all.length) return 0;
    const step = all.length > 1 ? all[1].offsetLeft - all[0].offsetLeft : track.clientWidth;
    return Math.max(0, Math.min(all.length - 1, Math.round(track.scrollLeft / (step || 1))));
  };
  const show = () => {
    const at = indexNow();
    position.textContent = `${at + 1} of ${items.length}`;
    previous.disabled = at === 0;
    next.disabled = at >= items.length - 1;
    const key = slides()[at]?.dataset.key;
    if (key) deckKey = key;
  };
  const go = (to, behavior = "smooth") => {
    const target = slides()[Math.max(0, Math.min(items.length - 1, to))];
    if (target) track.scrollTo({ left: target.offsetLeft - slides()[0].offsetLeft, behavior });
  };
  let frame = 0;
  track.addEventListener("scroll", () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(show); }, { passive: true });
  previous.addEventListener("click", () => go(indexNow() - 1));
  next.addEventListener("click", () => go(indexNow() + 1));
  track.addEventListener("keydown", (event) => {
    if (event.target !== track) return;
    if (event.key === "ArrowRight") { event.preventDefault(); go(indexNow() + 1); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); go(indexNow() - 1); }
    else if (event.key === "Home") { event.preventDefault(); go(0); }
    else if (event.key === "End") { event.preventDefault(); go(items.length - 1); }
  });
  // A mouse drags the row like a finger does (touch scrolls it natively). A drag is not a tap: the click after it is dropped.
  let drag = null;
  track.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || event.target.closest("button, textarea, a")) return;
    drag = { x: event.clientX, left: track.scrollLeft, moved: false };
  });
  track.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const delta = event.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 6) return;
    if (!drag.moved) { drag.moved = true; track.classList.add("dragging"); track.setPointerCapture(event.pointerId); }
    track.scrollLeft = drag.left - delta;
  });
  const release = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    track.classList.remove("dragging");
    if (moved) {
      go(indexNow());
      track.addEventListener("click", (event) => event.stopPropagation(), { capture: true, once: true });
    }
  };
  track.addEventListener("pointerup", release);
  track.addEventListener("pointercancel", release);
  // Redrawn while the reader is on the third card: it stays on that card.
  requestAnimationFrame(() => {
    const at = Math.max(0, items.findIndex((card) => `${card.projectId}:${card.conversationId}` === deckKey));
    if (at > 0) go(at, "instant");
    show();
  });
  return deck;
}

function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "m9 18 6-6-6-6");
  svg.append(path);
  return svg;
}

/** The instructions box Push it on opens on its card: Enter pushes, Shift+Enter is a new line, Esc closes it. */
function openPushBox(root, card, pushButton) {
  if (root.querySelector(".ws-wait-push")) { root.querySelector(".ws-wait-push textarea").focus(); return; }
  const form = element("form", "ws-wait-push");
  form.dataset.testid = "home-card-push-box";
  const box = element("textarea");
  box.rows = 2;
  box.placeholder = `Anything to tell “${card.title}” as it goes on? Leave it empty to just push it on.`;
  box.setAttribute("aria-label", "Instructions for Push it on");
  const send = element("button", "primary compact", "Push it on");
  send.type = "submit";
  send.dataset.testid = "home-card-push-send";
  const cancel = element("button", "ghost compact", "Cancel");
  cancel.type = "button";
  // Closing lets Home and the phone's groups draw what changed meanwhile.
  const close = () => {
    form.remove(); root.classList.remove("pushing"); pushButton.hidden = false;
    shownFor = ""; schedule();
    window.dispatchEvent(new CustomEvent("control-center-changed"));
  };
  cancel.addEventListener("click", close);
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    send.disabled = true;
    pushOn(card, box.value.trim())
      .then(() => { toast(`Told “${card.title}” to go on`); close(); })
      .catch((error) => { toast.error(error.message); send.disabled = false; });
  });
  const row = element("div", "ws-wait-actions");
  row.append(send, cancel);
  form.append(box, row);
  pushButton.hidden = true;
  root.classList.add("pushing");
  root.querySelector(".ws-wait-question").after(form);
  box.focus();
}

/* ---------- Running and Ready to review ---------- */

function listRow(card) {
  const row = element("div", `ws-home-row ${card.column === "running" ? "run" : "rev"}`);
  row.dataset.testid = "home-row";
  row.dataset.key = `${card.projectId}:${card.conversationId}`;
  const main = element("button", "ws-home-row-main");
  main.type = "button";
  main.title = `${card.title} · ${card.projectName}`;
  const copy = element("span", "ws-home-row-copy");
  copy.append(element("b", "", card.title || "Conversation"), element("small", "", [card.projectName, liveLine(card)].filter(Boolean).join(" · ")));
  main.append(agentTile(card.harnessId, card.column === "running" ? "run" : "rev", card.agentLabel), copy);
  main.addEventListener("click", () => { requested = false; openConversation(card).catch((error) => toast.error(error.message)); });
  row.append(main);
  if (card.column === "running") {
    const time = element("time", "", sinceLabel(card.updatedAt));
    if (card.updatedAt) time.dateTime = card.updatedAt;
    time.title = "Since it last moved";
    row.append(time);
  } else {
    // Reviewing is the board card's own action: opening it marks it reviewed.
    const review = cardActionList(card).find((action) => action.id === "review");
    const button = element("button", "compact soft", "Review");
    button.type = "button";
    button.dataset.testid = "home-row-review";
    button.addEventListener("click", () => {
      requested = false;
      Promise.resolve(review ? review.run(card) : openConversation(card)).catch((error) => toast.error(error.message));
    });
    row.append(button);
  }
  return row;
}

/* ---------- drawing and fitting ---------- */

const inColumn = (column) => cards.filter((card) => card.column === column);

function greetingWord(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

function money(value) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: value >= 100 ? 0 : 2 }).format(value);
}

function renderHead() {
  const raw = (state.username || "").trim();
  const name = raw ? raw[0].toUpperCase() + raw.slice(1) : "";
  byId("homeGreeting").textContent = name ? `${greetingWord()}, ${name}` : greetingWord();
  const line = byId("homeCounts");
  if (!loaded) { line.textContent = ""; return; }
  const need = inColumn("needs-you").length;
  const running = inColumn("running").length;
  const review = inColumn("review").length;
  const parts = [
    need ? `${need} conversation${need === 1 ? " needs" : "s need"} you.` : "Nothing needs you.",
    running ? `${running} agent${running === 1 ? " is" : "s are"} working.` : "No agent is working.",
  ];
  if (review) parts.push(`${review} to review.`);
  if (spentToday !== null) parts.push(`${money(spentToday)} spent today.`);
  line.textContent = parts.join(" ");
}

/** Home shows the first of each group; the rest are one press away on the group's own page. */
const SHOWN = 6;

function renderShowAll(section, total) {
  const all = section.querySelector(".ws-home-all");
  all.hidden = total <= SHOWN;
  all.textContent = `Show all ${total}`;
}

function renderNeed() {
  const host = byId("homeNeedCards");
  const need = inColumn("needs-you");
  byId("homeNeedCount").textContent = loaded ? String(need.length) : "…";
  renderShowAll(host.closest("section"), need.length);
  if (!need.length) {
    host.replaceChildren(element("p", "ws-empty", loaded ? "Nothing waits for you." : "Loading…"));
    return;
  }
  host.replaceChildren(...need.slice(0, SHOWN).map((card) => waitingCard(card)));
}

function renderList(column, hostId, countId, empty) {
  const host = byId(hostId);
  const items = inColumn(column);
  const section = host.closest("section");
  byId(countId).textContent = loaded ? String(items.length) : "…";
  renderShowAll(section, items.length);
  // Nothing to review is not news: the group is there only when it has something.
  section.hidden = column === "review" && !items.length;
  if (items.length) host.replaceChildren(...items.slice(0, SHOWN).map(listRow));
  else host.replaceChildren(element("p", "ws-empty", loaded ? empty : "Loading…"));
}

function render() {
  if (home.hidden) return;
  // Words being written for Push it on are not drawn away; closing the box draws Home again.
  if (home.querySelector(".ws-wait.pushing")) { shownFor = ""; return; }
  renderHead();
  updateActivitySummary(cards, loaded);
  if (isActivityVisible()) {
    renderNeed();
    renderList("running", "homeRunList", "homeRunCount", "Nothing is running.");
    renderList("review", "homeReviewList", "homeReviewCount", "Nothing to review.");
  }
}

/* ---------- when Home is the middle ---------- */

const activeKey = () => `${state.activeConversationProjectId || state.activeProjectId || ""}:${state.activeSessionId || state.activeSessionPath || ""}`;
let lastActive = activeKey();

/** The person pressed Inbox: its list stays beside an empty middle until a conversation is opened. */
let listChosen = false;

function wanted() {
  if (!desktop.matches || body.classList.contains("focus-ui") || !body.classList.contains("ws-column-inbox")) return false;
  if (body.classList.contains("ws-page-open")) return false;
  const view = currentMobileView();
  if (view === "control") return false;
  const opening = view === "chat" && elements.messages.querySelector(".empty-state.opening");
  return requested || (!listChosen && !(opening || state.activeSessionId || state.activeSessionPath));
}

let clockTickOnly = false;

function sync() {
  const clockOnly = clockTickOnly;
  clockTickOnly = false;
  const key = activeKey();
  // Another conversation opened: it takes the middle.
  if (key !== lastActive) { lastActive = key; if (state.activeSessionId || state.activeSessionPath) requested = false; }
  const show = wanted();
  const homeChanged = body.classList.contains("ws-home") !== show;
  if (homeChanged) body.classList.toggle("ws-home", show);
  if (home.hidden === show) home.hidden = !show;
  if (homeChanged) window.dispatchEvent(new CustomEvent("workspace-places-changed"));
  closeButton.hidden = !(show && requested && (state.activeSessionId || state.activeSessionPath));
  if (show) {
    const drawing = JSON.stringify([
      cards.map((card) => [card.projectId, card.conversationId, card.column, card.title, card.updatedAt, card.activity, card.controlledBy, questionOf(card)]),
      loaded, spentToday, state.username, homeViewStateKey(),
    ]);
    if (drawing !== shownFor) {
      shownFor = drawing;
      render();
    }
    if (!clockOnly || homeChanged) syncHomeSections({ visible: true });
    // Read when signed in, then every few minutes while the page is actively viewed (a day without prices stays without the spend).
    if (state.authenticated && pageActive() && (!spentReadAt || Date.now() - spentReadAt > SPENT_REFRESH_MS)) void readSpent();
  } else {
    shownFor = "";
    syncHomeSections({ visible: false });
  }
}

let queued = false;
function schedule() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; sync(); });
}

/* ---------- today's spend ---------- */

const SPENT_REFRESH_MS = 5 * 60_000;
let spentReadAt = 0;
let readingSpent = false;
async function readSpent() {
  if (readingSpent) return;
  readingSpent = true;
  spentReadAt = Date.now();
  try {
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const parameters = new URLSearchParams({ sections: "summary", pageSize: "1", refresh: "false", from: day, to: day, utcOffset: String(-today.getTimezoneOffset()), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    const data = await api(`/api/usage?${parameters}`, { signal: AbortSignal.timeout(20_000) });
    const cost = data?.summary?.apiCostUsd;
    spentToday = typeof cost === "number" ? cost : null;
  } catch {
    // The line goes without the spend; Costs has the details.
  } finally {
    readingSpent = false;
    schedule();
  }
}

/* ---------- wiring ---------- */

window.addEventListener("workspace-cards", (event) => { cards = event.detail.cards ?? []; loaded = true; schedule(); });
for (const name of ["app-view-changed", "workspace-column-changed", "project-selected", "running-refreshed"]) window.addEventListener(name, schedule);
document.addEventListener("activeConversationChanged", schedule);
window.addEventListener("conversation-opening", () => { requested = false; schedule(); });
desktop.addEventListener("change", schedule);
new MutationObserver(schedule).observe(body, { attributes: true, attributeFilter: ["class"] });
new ResizeObserver(schedule).observe(home);

// The brand (the mark and "Joint Bob") and the Home button above Inbox both open Home, also over an open
// conversation, from Projects, or from Bob's page (only the person leaves it, and pressing Home is the person
// leaving). Inbox keeps bringing the open conversation back, as it always has (workspace.js).
let openingHome = false;
function openHome() {
  requested = true;
  listChosen = false;
  if (currentMobileView() === "control") setMobileView(state.activeSessionId || state.activeSessionPath ? "chat" : "sessions");
  if (!body.classList.contains("ws-column-inbox") || body.classList.contains("ws-page-open")) {
    openingHome = true;
    byId("workspaceInboxButton").click();
    openingHome = false;
  }
  schedule();
}
// The box under the greeting is Bob's: Enter opens his chat with the words in it, ready to send.
byId("homeAsk").addEventListener("submit", (event) => {
  event.preventDefault();
  const box = byId("homeAskInput");
  openBobChat(box.value.trim());
  box.value = "";
});

byId("workspaceHomeButton").addEventListener("click", () => {
  // The Teams page is a page of its own with no places: its home button is the way back to the app.
  if (body.classList.contains("teams-view")) location.assign("/");
  else openHome();
});
byId("workspaceNavHomeButton")?.addEventListener("click", openHome);
window.addEventListener("workspace-place", (event) => {
  if (event.detail?.place === "home") openHome();
});
byId("workspaceInboxButton").addEventListener("click", () => {
  // Not pressed by Home itself: Inbox is the open conversation again.
  if (!openingHome) { requested = false; listChosen = true; }
  schedule();
});
// Home shown over a conversation closes back to it: the close button, or Esc outside fields and dialogs.
function closeHome() {
  requested = false;
  schedule();
}
closeButton.addEventListener("click", closeHome);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (closeCustomizePopover()) { event.preventDefault(); return; }
  if (closeButton.hidden) return;
  if (document.querySelector("dialog[open]") || event.target.closest?.("input, textarea, select")) return;
  closeHome();
});
// A row of the left column (or the group page) opens its conversation, even the one Home was shown over.
document.addEventListener("click", (event) => {
  if (event.target.closest?.(".ws-row") && requested) { requested = false; schedule(); }
}, true);

for (const all of home.querySelectorAll(".ws-home-all[data-group]")) all.addEventListener("click", () => openGroupPage(all.dataset.group));
initHomeSections({
  onSelectionChange: () => {
    shownFor = "";
    schedule();
  },
});
// The greeting follows the time of day, the Running times the clock; network sections are not re-fetched on clock ticks.
setInterval(() => {
  if (!pageActive()) return;
  clockTickOnly = true;
  shownFor = "";
  schedule();
}, 60_000);
onPageWake(() => {
  shownFor = "";
  schedule();
});
schedule();
// The phone's Home shows the same cards under its greeting.
useNeedCards((items) => needDeck(items));
