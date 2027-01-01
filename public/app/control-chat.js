import { harnessOption } from "../harness-metadata.js";
import { renderMarkdown } from "../markdown.js";
import { api } from "./api.js";
import { appearanceContext, applyAppearance } from "./appearance.js";
import { attachmentsFromFiles, renderAttachmentChips, showAttachmentError } from "./attachments.js";
import { elements } from "./elements.js";
import { focusProject, newConversation, openConversation, projectColor, refreshControlCenter, saveControlCenter } from "./control-center.js";
import { takeControl } from "./control-lease.js";
import { answerHands, handsNow, stopHands, undoHands, workOnScreen } from "./bob-hands.js";
import { initBobSettingsUi } from "./bob-settings-ui.js";
import { bobSubject } from "./bob-subject.js";
import { initBobVoice } from "./bob-voice.js";
import { currentScreen } from "./current-screen.js";
import { selectProject } from "./project-selection.js";
import { placeNamed } from "./spotlight.js";
import { vanish } from "./control-vanish.js";
import { fillModelOptions, fillThinkingOptions, selectedModel } from "./git-reviewer-options.js";
import { state } from "./state.js";
import { formatDate, toast } from "./shell.js";

const MIN_WIDTH = 300;
const MAX_WIDTH = 820;

const IMPORTANCE_LABELS = { "needs-ok": "Needs OK", urgent: "Urgent", "needs-you": "Needs you", report: "Report", done: "Done", fyi: "FYI" };

let settings = null;
let messages = [];
const filter = { project: "", importance: "" };
let settingsLoaded = false;
let catalog = { harnesses: [], models: [] };
/** Files and images picked, pasted or dropped for the next message, read as the conversation composer reads them. */
let attachments = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function applyLayout() {
  const { chatRight, chatWidth } = state.controlCenter;
  elements.controlCenterMain.classList.toggle("chat-left", !chatRight);
  elements.controlChat.style.setProperty("--control-chat-width", `${chatWidth}px`);
}

const DECIDED_BY_BOB = /^(Decision model|No decision model|The decision model)/;

/** The parts of Joint Bob that answer what the person typed (or pressed): their lines belong to the chat, not to the background updates. */
const ANSWERING_SOURCES = new Set(["Organize", "Display", "Display agent", "Automations", "Dashboards", "Team", "Move jobs", "UI operator"]);

/** Who wrote a message: you, Bob answering you, or the part of Joint Bob its line names first (Review check, Guardian, Auto respond…). */
function sourceOf(message) {
  if (message.role === "user") return { label: "You", detail: null };
  if (!message.via || DECIDED_BY_BOB.test(message.via)) return { label: "Bob", detail: message.via };
  const [label, ...rest] = message.via.split(" · ");
  return { label, detail: rest.join(" · ") || null };
}

/** The phone has no room beside the chat for a column of updates (control-phone.js): its Bob page is one timeline. */
const phoneChat = matchMedia("(max-width: 1023px)");
phoneChat.addEventListener("change", () => { drawnMessages = ""; renderMessages(); });

/**
 * Whether a message is part of the conversation with Bob: what the person wrote and every answer to it. The rest are background
 * updates, beside the chat on a wide screen; on the phone they are messages from Bob in the timeline, with their buttons.
 */
function inChat(message) {
  if (phoneChat.matches || message.role === "user") return true;
  const { label } = sourceOf(message);
  return label === "Bob" || ANSWERING_SOURCES.has(label) || label.startsWith("You chose ");
}

/** The conversation a message is about: its Open button names it; once the buttons are used, the title it starts with. */
function conversationOf(message) {
  const open = message.actions?.find((action) => action.data?.open)?.data.open;
  const quoted = message.text.match(/^"([^"\n]+)"/)?.[1];
  if (!open && !quoted) return null;
  return { open, title: open?.title ?? quoted ?? "the conversation" };
}

/**
 * Where each conversation on the board stands now, by project and conversation. The board is read again whenever anything
 * changes (and every few seconds while an agent runs), so a message about a conversation shows what it does now, with no
 * reading of its own.
 */
let boardNow = new Map();
const NOW_WORDS = { running: "Running now", "needs-you": "Waits for you", review: "Done · ready for review" };

/** The board column of the conversation an open message is about; null once the message is cleared, or off the board. */
function nowOf(message, about) {
  if (message.resolvedAt || !about?.open) return null;
  return boardNow.get(`${about.open.projectId}:${about.open.conversationId}`) ?? null;
}

function renderNow(column) {
  const now = element("span", `control-entry-now ${column}`);
  now.dataset.testid = "control-chat-now";
  now.dataset.column = column;
  now.title = "Where this conversation stands now, as on the board";
  now.append(element("span", `control-pulse ${column}`), element("span", "", NOW_WORDS[column] ?? column));
  return now;
}

/** What a source means, in words, for the line under a conversation's name. */
const SOURCE_WORDS = {
  "Review check": "Bob checked it when it stopped",
  Guardian: "Guardian holds a risky step for your OK",
  "Auto respond ended": "Auto respond stopped",
  Organize: "Bob",
};

/**
 * Opens the conversation a message is about. One that waits for the person (a question, a step to allow) opens with them in
 * control, ready to answer, as its card on the board does; anything else opens to read.
 */
function openFrom(message, open) {
  if (message.importance === "needs-you" || message.importance === "needs-ok") return takeControl({ ...open, projectName: message.projectName });
  return openConversation(open);
}

/** The message without the conversation's name it starts with: the card already shows it on top. */
function withoutTitle(text, title) {
  const prefix = `"${title}"`;
  if (!text.startsWith(prefix)) return text;
  const rest = text.slice(prefix.length).replace(/^:?\s*/, "");
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

function importanceLabel(message) {
  return element("span", `control-label importance ${message.importance}`, IMPORTANCE_LABELS[message.importance] ?? message.importance);
}

function timeOf(message) {
  const time = element("time", "control-time", formatDate(message.createdAt));
  time.dateTime = message.createdAt;
  return time;
}

function renderBody(message, text) {
  const body = element("div", `control-msg ${message.role === "user" ? "user" : "bob"}`);
  // Bob's agent answers in Markdown. What the person typed, and system notices that quote commands, stay as written.
  if (message.role === "bob") { body.classList.add("markdown"); renderMarkdown(body, text); }
  else body.textContent = text;
  return body;
}

/** The quick reply being written: to which message, and what is typed so far, so drawing the chat again keeps it. */
let replying = null;

function openReply(message) {
  replying = { id: message.id, text: "", focus: true, push: null };
  renderMessages();
}

/** Push it on asks first what to tell the agent as it goes on, in the same box under the message; it can stay empty. */
const PUSH = "review.push";
function openPush(message, action) {
  replying = { id: message.id, text: "", focus: true, push: action };
  renderMessages();
}

function closeReply() {
  replying = null;
  renderMessages();
}

/**
 * What the person can do with any message of Bob's besides its own buttons: reply (into the conversation it is about, or to
 * Bob), close that conversation, or clear the message. A Guardian step is answered only with its own buttons.
 */
function itemControls(message, about) {
  const control = (label, title, run, testid = `control-item-${label.toLowerCase()}`) => {
    const button = element("button", "control-action quiet", label);
    button.type = "button";
    button.title = title;
    button.dataset.testid = testid;
    button.addEventListener("click", () => run(button));
    return button;
  };
  const conversation = about?.open ? about : null;
  // About a conversation it is answering that conversation, as on Home's cards; otherwise a reply to Bob.
  const controls = [control(conversation ? "Answer" : "Reply", conversation ? `Answer “${conversation.title}” in the conversation, as you` : "Answer Bob about this", () => openReply(message), "control-item-reply")];
  if (conversation && message.importance !== "report" && !message.actions.some((action) => action.id === "conversation.done")) {
    controls.push(control("Done", "Close this conversation, as marking it done in its project does, and clear the message", () => settle(message, conversation, "done")));
  }
  controls.push(control("Dismiss", "Clear it from the chat; it stays under ✓ Cleared", () => settle(message, conversation, "dismiss")));
  return controls;
}

function renderActions(message, about) {
  // While a press is carried out, the item says so in place of its buttons.
  if (busy.has(message.id)) return renderBusy(busy.get(message.id));
  const settleable = message.role !== "user" && !message.resolvedAt && !message.actions.some((action) => action.id.startsWith("guardian."));
  if (!message.actions.length && !settleable) return null;
  const actions = element("div", "control-actions");
  for (const action of message.actions) {
    // While its box is open, Push it on is pressed from the box, so the row does not show it twice.
    if (action.id === PUSH && replying?.id === message.id && replying.push) continue;
    const button = element("button", `control-action ${action.style ?? ""}`, action.label);
    button.type = "button";
    // Open goes to the end of the row, as on Home's cards.
    if (action.id === "open") button.dataset.open = "";
    button.addEventListener("click", () => (action.id === PUSH ? openPush(message, action) : runAction(message, action)));
    actions.append(button);
  }
  if (settleable) {
    // Answer leads the row, as on Home's cards: Answer, Push it on, Done … Open.
    const [answer, ...rest] = itemControls(message, about);
    if (about?.open) actions.prepend(answer); else actions.append(answer);
    actions.append(...rest);
  }
  return actions;
}

/** The quick reply box under a message: Enter sends, Shift+Enter starts a new line, Esc closes it. */
function renderReply(message, about) {
  const pushing = replying.push;
  const form = element("form", "control-reply");
  form.dataset.testid = pushing ? "control-chat-push" : "control-chat-reply";
  const box = element("textarea");
  box.rows = 2;
  box.value = replying.text;
  box.placeholder = pushing
    ? `Anything to tell ${about?.title ? `“${about.title}”` : "it"} as it goes on? Leave it empty to just push it on.`
    : about?.open ? `Reply to “${about.title}”. It goes into the conversation, as you.` : "Reply to Bob about this";
  box.addEventListener("input", () => { replying.text = box.value; });
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    else if (event.key === "Escape") { event.preventDefault(); closeReply(); }
  });
  const send = element("button", "control-action primary", pushing ? pushing.label : "Send");
  send.type = "submit";
  const cancel = element("button", "control-action", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", closeReply);
  const row = element("div", "control-actions");
  row.append(send, cancel);
  form.append(box, row);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = box.value.trim();
    if (pushing) void runAction(message, pushing, text);
    else if (text) void sendReply(message, about, text);
  });
  return form;
}

/** Buttons, the cleared line and the quick reply, in that order, under a message. */
function appendControls(wrap, message, about) {
  const actions = renderActions(message, about);
  if (actions) wrap.append(actions);
  if (message.resolvedAt) wrap.append(renderCleared(message));
  if (replying?.id === message.id) wrap.append(renderReply(message, about));
}

function entry(message, className) {
  const wrap = element("div", `control-entry ${message.role}${className ? ` ${className}` : ""}`);
  wrap.dataset.testid = "control-chat-entry";
  wrap.dataset.id = message.id;
  wrap.dataset.importance = message.importance;
  wrap.dataset.project = message.projectId ?? "";
  return wrap;
}

/** In the cleared view, when an item was cleared and why, in place of its buttons. */
function renderCleared(message) {
  const line = element("div", "control-cleared", `✓ Cleared ${formatDate(message.resolvedAt)} · ${message.resolution}`);
  line.dataset.testid = "control-chat-cleared";
  return line;
}

/** The few words shown as an item leaves: the button pressed, or why Bob found it settled. */
const settledWord = (message) => message.resolution.match(/^You chose “(.+)”\.$/)?.[1] ?? message.resolution;

/**
 * A message about one conversation is a card in its project's color. On top, the project and the conversation's name (click it
 * to open the conversation); under them, how much it matters, who raised it and when; then what it says and its buttons.
 */
function renderConversationNotice(message, about) {
  const wrap = entry(message, "about");
  // In its project's color, as on the board; what belongs to no project is slate.
  wrap.dataset.color = message.projectId ? projectColor(message.projectId) : "slate";
  const source = element("div", "control-entry-source");
  const name = element(about.open ? "button" : "span", "control-entry-conversation", about.title);
  name.dataset.testid = "control-chat-about";
  if (about.open) {
    name.type = "button";
    name.title = "Open this conversation";
    name.addEventListener("click", () => { openFrom(message, about.open).catch((error) => toast.error(error.message)); });
  }
  source.append(element("span", "control-entry-project", message.projectName ?? "General"), name);
  const { label, detail } = sourceOf(message);
  const raised = element("div", "control-entry-event");
  raised.append(importanceLabel(message), element("span", "control-entry-raised", SOURCE_WORDS[label] ?? label), timeOf(message));
  const now = nowOf(message, about);
  if (now) raised.append(renderNow(now));
  wrap.append(source, raised, renderBody(message, withoutTitle(message.text, about.title)));
  appendControls(wrap, message, about);
  if (detail) wrap.append(element("div", "control-via", detail));
  return wrap;
}

/** Any other message reads as chat: who wrote it, its project, how much it matters and when, over what it says. */
function renderChatMessage(message) {
  const wrap = entry(message, "");
  const head = element("div", "control-entry-head");
  const { label, detail } = sourceOf(message);
  head.append(element("b", "control-source", label), element("span", "control-label project", message.projectName ?? "General"), importanceLabel(message), timeOf(message));
  wrap.append(head, renderBody(message, message.text));
  // How it was decided goes under the message, small: the head already says where it came from.
  if (detail) wrap.append(element("div", "control-via", detail));
  appendControls(wrap, message, null);
  return wrap;
}

function renderMessage(message) {
  const about = message.role === "user" ? null : conversationOf(message);
  return about ? renderConversationNotice(message, about) : renderChatMessage(message);
}

/**
 * What was sent and not answered yet, and what could not be sent. They are kept here, not in the timeline, so reading the
 * timeline again (which happens as soon as the server saves the message) does not take them away.
 */
const pending = new Map();
/** What the server says Bob is answering: after a reload this page's own `pending` is empty, but he still works. */
let working = [];
let workingTimer = null;
const WORKING_POLL_MS = 3000;
let sendError = null;
let pendingTicker = null;

const elapsed = (since) => {
  const seconds = Math.floor((Date.now() - since) / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * Items whose press is being carried out, with what is being done and since when. Their buttons and box give way at once to a
 * line that says so, until the answer comes; a press that fails brings them back, with what was typed.
 */
const busy = new Map();

function renderBusy({ words, since }) {
  const line = element("div", "control-busy");
  line.dataset.testid = "control-chat-busy";
  line.setAttribute("role", "status");
  const time = element("span", "control-pending-time", elapsed(since));
  time.dataset.since = String(since);
  line.append(element("span", "control-spinner"), element("span", "", `${words}…`), time);
  return line;
}

/** What Bob is doing on the screen, with a way to stop him, or the step he waits on with its two buttons. */
function renderHands({ last, question }) {
  const wrap = element("div", "control-entry bob bob-hands");
  wrap.dataset.testid = "bob-hands";
  const row = element("div", "control-actions");
  const press = (label, testid, className, run) => {
    const button = element("button", `control-action ${className}`, label);
    button.type = "button";
    button.dataset.testid = testid;
    button.addEventListener("click", run);
    row.append(button);
  };
  if (question) {
    wrap.append(element("div", "control-msg bob", question));
    press("Yes, do it", "bob-hands-yes", "primary", () => void settleHands(true));
    press("No", "bob-hands-no", "", () => void settleHands(false));
  } else {
    const line = element("div", "control-busy");
    line.setAttribute("role", "status");
    line.append(element("span", "control-spinner"), element("span", "", last));
    wrap.append(line);
    press("Stop", "bob-hands-stop", "", stopHands);
  }
  wrap.append(row);
  return wrap;
}
window.addEventListener("bob-hands-changed", () => renderMessages());

/** What the hands ended with goes into the chat (the server kept it already); resolves with the words. */
async function handsResult(working) {
  try {
    const { text, reply } = await working;
    if (reply && matchesFilter(reply) && !messages.some((shown) => shown.id === reply.id)) messages.push(reply);
    renderMessages();
    return text;
  } catch (error) {
    sendError = error.message;
    renderMessages();
    return error.message;
  }
}
const settleHands = (yes) => handsResult(answerHands(yes));

/** Runs a press on an item, showing at once that it is being done. */
async function whileBusy(message, words, run) {
  const typed = replying?.id === message.id ? replying : null;
  if (typed) replying = null;
  busy.set(message.id, { words, since: Date.now() });
  renderMessages();
  try {
    await run();
  } catch (error) {
    if (typed) replying = { ...typed, focus: true };
    toast.error(error.message);
  } finally {
    busy.delete(message.id);
    renderMessages();
  }
}

/** Bob's acknowledgement: he has the message and is working on it, for how long so far. What a button `ordered` always becomes a conversation, which can take a minute to open. */
function renderPending({ text, startedAt, ordered }) {
  const wrap = element("div", "control-entry bob control-pending");
  wrap.dataset.testid = "control-chat-pending";
  const line = element("div", "control-msg bob");
  line.append(element("span", "control-pulse running"), element("span", "", ordered ? `Opening a conversation: ${text.split("\n")[0]}` : `Got it. Working on “${text.length > 80 ? `${text.slice(0, 77)}…` : text}”`));
  const time = element("span", "control-pending-time", elapsed(startedAt));
  time.dataset.since = String(startedAt);
  line.append(time);
  wrap.append(line);
  return wrap;
}

function tickPending() {
  for (const time of elements.controlChat.querySelectorAll(".control-pending-time")) time.textContent = elapsed(Number(time.dataset.since));
}

// The chat is drawn again only when what it shows changed: it is read again whenever anything changes, and drawing it anew
// would take the focus and the scroll away from a reply being written.
let drawnMessages = "";
// The place being read stays when an item is cleared or one arrives. The chat goes to its end for another filter, for
// something sent, or when it was at the end already.
let drawnView = "";
let drawnPending = 0;

function renderEmptyWelcome() {
  const box = element("div", "bob-empty-welcome");
  box.dataset.testid = "bob-empty-welcome";
  const openBtn = element("button", "ghost compact", "Open setup guide");
  openBtn.type = "button";
  openBtn.dataset.testid = "bob-empty-open-onboarding";
  openBtn.addEventListener("click", () => {
    if (document.body.classList.contains("bob-floating")) {
      document.querySelector('[data-testid="control-chat-fold"]')?.click();
    }
    void import("./onboarding.js").then(({ openOnboarding }) => openOnboarding({ force: true })).catch((error) => toast.error(error.message));
  });
  box.append(
    element("strong", "", "Hi, I'm Bob"),
    element("p", "", "Ask me anything about Joint Bob, check on your running agents, or give me a task across your projects. You can also reopen the Setup guide anytime here."),
    openBtn,
  );
  return box;
}

function renderMessages() {
  const visible = messages.filter(matchesFilter);
  const drawing = JSON.stringify([visible, [...pending.keys()], working.map((work) => work.id), [...busy.keys()], sendError, handsNow(), replying?.id ?? null, replying?.push?.id ?? null, filter.importance]);
  if (drawing === drawnMessages) return;
  drawnMessages = drawing;
  const list = elements.controlChatMessages;
  const view = JSON.stringify(filter);
  const follow = view !== drawnView || pending.size + working.length > drawnPending || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const top = list.scrollTop;
  drawnView = view;
  drawnPending = pending.size + working.length;
  const writing = Boolean(document.activeElement?.closest?.(".control-reply"));
  // A message sent from this page shows its own working line; the server's list covers the ones this page did not send (after a reload, or from another window).
  const waitingOn = pending.size ? [...pending.values()] : working;
  const extra = [...waitingOn.map(renderPending), ...(handsNow() ? [renderHands(handsNow())] : []), ...(sendError ? [element("div", "control-msg error", sendError)] : [])];
  const updates = document.getElementById("controlChatUpdates");
  const updateTop = updates.scrollTop;
  const background = visible.filter((message) => !inChat(message));
  updates.replaceChildren(...background.map(renderMessage));
  updates.scrollTop = updateTop;
  document.getElementById("controlChatUpdateCount").textContent = `(${background.length})`;
  const shown = visible.filter(inChat).map(renderMessage);
  const empty = !visible.length && filter.importance === "cleared"
    ? [element("p", "control-empty", "Nothing was cleared yet.")]
    : !shown.length && !extra.length && filter.importance !== "cleared"
      ? [renderEmptyWelcome()]
      : [];
  list.replaceChildren(...shown, ...empty, ...extra);
  list.scrollTop = follow ? list.scrollHeight : top;
  const box = elements.controlChat.querySelector(".control-reply textarea");
  if (box) {
    if (writing || replying.focus) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); replying.focus = false; }
    box.closest(".control-entry").scrollIntoView({ block: "nearest" });
  }
  clearInterval(pendingTicker);
  pendingTicker = waitingOn.length || busy.size ? setInterval(tickPending, 1000) : null;
}

/** Whether the chat shows a message: a cleared item only in the cleared view, which shows nothing else. */
function matchesFilter(message) {
  if (filter.importance === "cleared") return Boolean(message.resolvedAt);
  if (message.resolvedAt) return false;
  if (filter.project === "general" && message.projectId) return false;
  if (filter.project && filter.project !== "general" && message.projectId !== filter.project) return false;
  const levels = { important: ["needs-ok", "urgent", "needs-you"], reports: ["report", "done"], fyi: ["fyi"] }[filter.importance];
  return !levels || levels.includes(message.importance);
}

const entryOf = (id) => elements.controlChat.querySelector(`.control-entry[data-id="${CSS.escape(id)}"]`);

/**
 * Puts where each message's conversation stands now in step with the board, in place: the chat is not drawn again for it, so
 * an item on its way out, a reply being written and the scroll are left alone.
 */
function updateNow() {
  for (const message of messages) {
    const entry = message.role === "user" || message.resolvedAt ? null : entryOf(message.id);
    const about = entry && conversationOf(message);
    if (!about) continue;
    const column = nowOf(message, about);
    const shown = entry.querySelector('[data-testid="control-chat-now"]');
    if ((shown?.dataset.column ?? null) === column) continue;
    if (!column) shown.remove();
    else if (shown) shown.replaceWith(renderNow(column));
    else entry.querySelector(".control-entry-event")?.append(renderNow(column));
  }
}

function renderPendingNotifications(waiting) {
  if (!elements.controlChatPendingBar) return;
  const count = Number(waiting) || 0;
  elements.controlChatPendingBar.hidden = count <= 0;
  if (count > 0 && elements.controlChatPendingText) {
    elements.controlChatPendingText.textContent = `${count} pending notification${count === 1 ? "" : "s"}`;
  }
}

/** Items on screen that were cleared since leave with their animation (all together), then the chat is drawn again. */
async function readMessages() {
  const query = new URLSearchParams();
  if (filter.project) query.set("project", filter.project);
  if (filter.importance === "cleared") query.set("cleared", "1");
  else if (filter.importance) query.set("importance", filter.importance);
  const read = await api(`/api/control-center/bob/messages?${query}`);
  const next = read.messages;
  working = read.working ?? [];
  renderPendingNotifications(read.waiting);
  // While Bob works on a message this page did not send, the page asks again until he is done (an error leaves no message to announce it).
  clearTimeout(workingTimer);
  if (working.length && !pending.size) workingTimer = setTimeout(() => void loadMessages().catch(() => undefined), WORKING_POLL_MS);
  const leaving = filter.importance === "cleared" ? [] : next.filter((message) => message.resolvedAt && entryOf(message.id));
  await Promise.all(leaving.map((message) => vanish(entryOf(message.id), settledWord(message), { collapse: true })));
  messages = next;
  renderMessages();
}

// One reading at a time, so an animation is not cut short by the next drawing. Asks that come while one runs share one more
// reading after it, so a busy server cannot pile them up and a change of filter is never stuck behind them.
let reading = null;
let readAgain = false;
function loadMessages() {
  if (reading) { readAgain = true; return reading; }
  reading = (async () => {
    do {
      readAgain = false;
      await readMessages();
    } while (readAgain);
  })().finally(() => { reading = null; });
  return reading;
}

async function runAction(message, action, note = "") {
  // Opening a conversation, undoing a display change and the New conversation form happen in the page; every other button is
  // answered by the server.
  if (action.data?.open) { openFrom(message, action.data.open).catch((error) => toast.error(error.message)); return; }
  if (action.id === "team.open" && action.data?.teamId) { window.dispatchEvent(new CustomEvent("open-team-workspace", { detail: { teamId: action.data.teamId, requestId: action.data.requestId ?? null } })); return; }
  if (action.data?.appearance) { applyAppearance(action.data.appearance); toast("Display settings put back"); return; }
  if (action.id === "app.undo") { toast(undoHands() ? "Put back as it was" : "That can only be put back in the window where it was done, before it is reloaded"); return; }
  if (action.id === "bob.open-settings") { void openSettingsAt("models", action.data?.role).catch((error) => toast.error(error.message)); return; }
  if (action.data?.create) { newConversation(action.data.create.content).catch((error) => toast.error(error.message)); return; }
  // A secret an assistant's setup asks for is entered in its own box, never through the chat.
  if (action.data?.secretRequest) { window.dispatchEvent(new CustomEvent("control-secret-request", { detail: { messageId: message.id, request: action.data.secretRequest } })); return; }
  const words = action.id === PUSH ? (note ? "Telling it to go on, with your instructions" : "Telling it to go on") : `Working on “${action.label}”`;
  let said = "";
  await whileBusy(message, words, async () => {
    const result = await api("/api/control-center/bob/action", { method: "POST", body: JSON.stringify({ messageId: message.id, actionId: action.id, ...note ? { note } : {} }) });
    // A button runs once: the server took the pressed message's buttons away, and so does the page.
    Object.assign(message, result.pressed);
    said = result.messages?.[0]?.text ?? "";
    if (result.messages?.length) messages.push(...result.messages.filter((added) => matchesFilter(added) && !messages.some((shown) => shown.id === added.id)));
    // Features whose button also changes the page (open a tab, see a card off the board) listen for the one that ran.
    window.dispatchEvent(new CustomEvent("control-bob-action", { detail: { actionId: action.id, label: action.label, data: action.data } }));
    void refreshControlCenter().catch(() => undefined);
    // A settled item leaves, while the board changes beside it.
    if (message.resolvedAt && entryOf(message.id)) await vanish(entryOf(message.id), settledWord(message), { collapse: true });
  });
  return said;
}

const YES = /^(?:yes|yeah|yep|sure|ok|okay|do it|go ahead|confirm|please do|כן)(?:[\s,]+(?:please|do it|go ahead|bob))*[\s.!]*$/i;
const NO = /^(?:no|nope|cancel|never ?mind|don'?t|don'?t do it|leave it|stop|לא|עזוב)(?:[\s,]+(?:thanks|thank you|bob))*[\s.!]*$/i;
const UNDO = /^(?:please\s+)?(?:undo|undo (?:that|it|this)|take (?:that|it) back|put it back|revert (?:that|it)|בטל)(?:[\s,]+please)?[\s.!]*$/i;
/** The buttons a plain "yes" presses: the ones that wait for the person to agree to one thing. */
const AGREE = new Set(["organize.run", "operate.run", "team.run", "automations.create", "automations.change", "automations.delete", "bob.start-task.0"]);
const UNDOABLE = new Set(["organize.undo", "operate.undo", "display.undo", "app.undo"]);

/**
 * "Yes", "no" and "undo" answer what Bob last said, as its buttons do, typed or spoken. "Open Costs" opens the page at once.
 * Resolves with what to say, or null when the words are for Bob himself.
 */
async function quickAnswer(text) {
  if (handsNow()?.question && (YES.test(text) || NO.test(text))) return settleHands(YES.test(text));
  const said = messages.filter((message) => inChat(message) && message.role === "bob" && !message.resolvedAt);
  const last = messages.filter(inChat).at(-1);
  const waiting = last?.role === "bob" && !last.resolvedAt && last.actions.find((action) => AGREE.has(action.id)) ? last : null;
  if (waiting && YES.test(text)) return runAction(waiting, waiting.actions.find((action) => AGREE.has(action.id)));
  if (waiting && NO.test(text)) return runAction(waiting, waiting.actions.find((action) => action.id.endsWith(".cancel")));
  const undoable = UNDO.test(text) && said.slice(-6).reverse().find((message) => message.actions.some((action) => UNDOABLE.has(action.id)));
  if (undoable) return (await runAction(undoable, undoable.actions.find((action) => UNDOABLE.has(action.id)))) || "Put back.";
  const place = placeNamed(text);
  if (!place) return null;
  await place.action();
  return place.title;
}

/** Dismiss clears a message; Done also closes the conversation it is about. */
async function settle(message, conversation, how) {
  await whileBusy(message, how === "done" ? "Closing it" : "Dismissing it", async () => {
    const result = await api("/api/control-center/bob/item", { method: "POST", body: JSON.stringify({ messageId: message.id, how }) });
    Object.assign(message, result.pressed);
    if (how === "done") {
      void refreshControlCenter().catch(() => undefined);
    }
    if (entryOf(message.id)) await vanish(entryOf(message.id), how === "done" ? "Done" : "Dismissed", { collapse: true });
  });
}

/**
 * Sends a quick reply. About a conversation, it goes into that conversation as the person, and the message is cleared. About
 * anything else, it is a message to Bob that says what it answers, and the message is marked answered.
 */
async function sendReply(message, about, text) {
  await whileBusy(message, about?.open ? `Sending your reply to “${about.title}”` : "Sending your reply", async () => {
    if (about?.open) {
      Object.assign(message, (await api("/api/control-center/bob/reply", { method: "POST", body: JSON.stringify({ messageId: message.id, text }) })).pressed);
      toast(`Sent to “${about.title}”`);
    } else {
      Object.assign(message, (await api("/api/control-center/bob/item", { method: "POST", body: JSON.stringify({ messageId: message.id, how: "answered" }) })).pressed);
    }
    if (message.resolvedAt && entryOf(message.id)) await vanish(entryOf(message.id), "Replied", { collapse: true });
    if (!about?.open) {
      const asked = message.text.split("\n")[0].trim(), about = answeredAbout.get(message.id) ?? null;
      void send(about ? text : `About “${asked.length > 120 ? `${asked.slice(0, 117)}…` : asked}”: ${text}`, [], false, false, about);
    }
  });
}

function renderChatAttachments() {
  renderAttachmentChips(elements.controlChatAttachments, attachments, (id) => {
    attachments = attachments.filter((attachment) => attachment.id !== id);
    renderChatAttachments();
  });
}

async function addChatAttachments(files) {
  if (!files.length) return;
  try {
    attachments = await attachmentsFromFiles(files, () => attachments);
    renderChatAttachments();
  } catch (error) {
    showAttachmentError(error);
  } finally {
    elements.controlChatFiles.value = "";
  }
}

const ofKind = (list, kind) => list.filter((attachment) => attachment.kind === kind).map(({ name, mimeType, data }) => ({ name, mimeType, data }));

/** Bob's answers about an item of a page, by their id, with that item: a reply to one is about it too. */
const answeredAbout = new Map();

/** Resolves with what Bob answered, for the voice conversation to say; empty when it failed. `about` is the item of a page the person asks about (bob-subject.js), or null, and `ordered` says that a button beside it wrote the message. */
async function send(text, sent, answerOnly, spoken = false, about = answerOnly ? null : bobSubject(), ordered = false) {
  const projectId = about?.projectId ?? (elements.controlChatProject.value || undefined);
  elements.controlChatSend.disabled = true;
  document.body.classList.add("bob-answering"); // he stays in view when his answer opens another page (bob-page.js)
  const key = crypto.randomUUID();
  pending.set(key, { text, startedAt: Date.now(), ordered });
  sendError = null;
  renderMessages();
  const files = sent.length ? { images: ofKind(sent, "image"), files: ofKind(sent, "file") } : {};
  try {
    const quick = !answerOnly && !ordered && !sent.length ? await quickAnswer(text) : null;
    if (quick !== null) return quick;
    // The display settings go along, so Bob's display agent can change them in this page.
    const result = await api("/api/control-center/bob/message", { method: "POST", body: JSON.stringify({ message: text, ...files, appearance: appearanceContext(), screen: currentScreen().text, ...(projectId ? { projectId } : {}), ...(answerOnly ? { answerOnly: true } : {}), ...(spoken ? { spoken: true } : {}), ...(about ? { about: { title: about.title, data: about.data, secretAccountIds: about.secretAccountIds, tune: about.tune ? about.tune.label : null, ...(ordered ? { work: true } : {}) } } : {}) }) });
    if (about) answeredAbout.set(result.reply.id, about);
    if (result.appearance) applyAppearance(result.appearance);
    // The timeline may already hold the person's message: it was read again while Bob worked.
    for (const message of [result.user, result.reply]) if (matchesFilter(message) && !messages.some((shown) => shown.id === message.id)) messages.push(message);
    if (result.action === "started") void refreshControlCenter().catch(() => undefined);
    if (result.screen) {
      // The message is answered: what follows on the screen has its own line.
      pending.delete(key);
      return await onScreen(result.screen, result.reply.text, about);
    }
    return result.reply.text;
  } catch (error) {
    // The app says in plain words what it refused. Behind a proxy that did not wait for it, what became of the message is not known.
    sendError = error.status >= 400 && error.status !== 504 ? error.cause.message : error.message;
    // Nothing reached Bob, so what was sent comes back to the box unless the person already wrote something new.
    if (!elements.controlChatInput.value) elements.controlChatInput.value = text;
    if (!attachments.length) { attachments = sent; renderChatAttachments(); }
    return spoken ? error.message : "";
  } finally {
    pending.delete(key);
    renderMessages();
    // The server's list was read while Bob still worked on this one.
    if (working.length) void loadMessages().catch(() => undefined);
    elements.controlChatSend.disabled = false;
    document.body.classList.remove("bob-answering");
  }
}

/** What a message asked to see or to have done in the app, done in this page. */
async function onScreen(work, said, about) {
  if (work.tune) { await about.tune.run(work.tune); return said; }
  if (work.goal) return handsResult(workOnScreen(work.goal, { flowSteps: work.flowSteps, flowName: work.flowName }));
  if (work.open.conversationId) await openConversation(work.open);
  else { await selectProject(work.open.projectId); window.dispatchEvent(new CustomEvent("workspace-place", { detail: { place: "project" } })); }
  return said;
}

initBobVoice({ answer: (words) => send(words, [], false, true) });

// ── Settings ───────────────────────────────────────────────────────────────────────────────────────────

function renderMonitoring() {
  const on = settings?.monitoring !== false;
  elements.controlChatMonitor.textContent = on ? "Monitoring" : "Paused";
  elements.controlChatMonitor.classList.toggle("paused", !on);
  elements.controlChatPaused.hidden = on;
  elements.controlChatState.textContent = on ? "Acts as you in every project" : "Paused";
  window.dispatchEvent(new CustomEvent("control-bob-settings", { detail: settings }));
}

function fillSettingsForm() {
  const harness = catalog.harnesses.find((candidate) => candidate.id === settings.harnessId);
  elements.controlBobHarness.value = harness ? harness.id : "";
  if (harness) fillModelOptions(harness, catalog.models, elements.controlBobModel, elements.controlBobThinking, settings);
  elements.controlBobModel.parentElement.hidden = !harness;
  elements.controlBobThinking.parentElement.hidden = !harness;
  elements.controlBobClassifier.value = settings.classifier;
  elements.controlBobThreshold.value = String(Math.round(settings.threshold * 100));
  elements.controlBobAutoRespond.value = settings.autoRespond;
  elements.controlBobReviewCheck.value = settings.reviewCheck;
  elements.controlBobAsk.checked = settings.askBeforeSaving;
  elements.controlBobSystemControl.checked = settings.systemControl;
  if (document.activeElement !== elements.controlBobSystemInstructions) elements.controlBobSystemInstructions.value = settings.systemInstructions;
}

async function saveSettings(change) {
  try {
    settings = await api("/api/control-center/bob/settings", { method: "PUT", body: JSON.stringify(change) });
    renderMonitoring();
  } catch (error) {
    toast.error(error.message);
  }
}

const GUARD_TEXT = {
  on: "🔒 Guardian checks for severe damage and credential disclosure.",
  "guardian-off": "Guardian is off on this machine.",
  "rule-missing": "Guardian is on, but the severe-action rule is missing.",
  "rule-off": "The severe-action rule is off or does not stop risky actions.",
};

async function showGuard() {
  const { status, coveredBy, uncovered } = await api("/api/control-center/guardian");
  elements.controlBobGuardText.textContent = status !== 'on' && uncovered.length
    ? `No production rule covers: ${uncovered.join(', ')}. Check the project's cluster policy.${coveredBy.length ? ` Other projects are protected by ${coveredBy.join(', ')}.` : ''}`
    : GUARD_TEXT[status];
  elements.controlBobGuardButton.hidden = status === "on";
}

elements.controlBobGuardButton.addEventListener("click", () => {
  api("/api/control-center/guardian/protect", { method: "POST", body: "{}" }).then(showGuard).catch((error) => toast.error(error.message));
});

const bobSettingsUi = initBobSettingsUi({
  container: document.getElementById("bobModelsMount"),
  memoryMount: document.getElementById("bobMemoryFlowsMount"),
});

function selectSettingsSection(tabName) {
  for (const tab of elements.controlChatSettings.querySelectorAll("[data-bob-tab]")) {
    const active = tab.dataset.bobTab === tabName;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const pane of elements.controlChatSettings.querySelectorAll("[data-bob-pane]")) {
    pane.hidden = pane.dataset.bobPane !== tabName;
  }
  if (tabName === "models") void bobSettingsUi.renderModels().catch((error) => toast.error(error.message));
  if (tabName === "memory") void bobSettingsUi.renderMemoryAndFlows();
}

for (const tab of elements.controlChatSettings.querySelectorAll("[data-bob-tab]")) {
  tab.addEventListener("click", () => selectSettingsSection(tab.dataset.bobTab));
}

async function openSettingsAt(tabName = "models", highlightRole = null) {
  const alreadyOpenOnTab = !elements.controlChatSettings.hidden && !highlightRole
    && elements.controlChatSettings.querySelector(`[data-bob-tab="${tabName}"]`)?.classList.contains("active");
  if (alreadyOpenOnTab) { elements.controlChatSettings.hidden = true; return; }
  if (elements.controlChatSettings.hidden) await openSettings();
  selectSettingsSection(tabName);
  if (highlightRole) {
    await bobSettingsUi.renderModels();
    bobSettingsUi.highlightRole(highlightRole);
  }
}

window.addEventListener("bob-open-settings", (event) => {
  const { tab = "models", role = null } = event.detail ?? {};
  void openSettingsAt(tab, role).catch((error) => toast.error(error.message));
});

async function openSettings() {
  showGuard().catch((error) => toast.error(error.message));
  if (!settingsLoaded) {
    const [harnessBody, modelBody] = await Promise.all([api("/api/harnesses"), api("/api/models")]);
    catalog = { harnesses: harnessBody.harnesses.filter((harness) => harness.runtimeConfigured), models: modelBody.models };
    elements.controlBobHarness.replaceChildren(new Option("The node's usual helper agent", ""), ...catalog.harnesses.map(harnessOption));
    settingsLoaded = true;
  }
  fillSettingsForm();
  elements.controlChatSettings.hidden = !elements.controlChatSettings.hidden;
  if (!elements.controlChatSettings.hidden) {
    void bobSettingsUi.renderModels().catch((error) => toast.error(error.message));
    // Rows other modules add to the panel (Telegram) read their own state when it opens.
    window.dispatchEvent(new CustomEvent("control-settings-opened"));
  }
}

function chosenAgent() {
  const harness = catalog.harnesses.find((candidate) => candidate.id === elements.controlBobHarness.value);
  if (!harness) return { harnessId: "", provider: "", modelId: "", thinkingLevel: "" };
  const { provider, modelId } = selectedModel(elements.controlBobModel);
  return { harnessId: harness.id, provider, modelId, thinkingLevel: elements.controlBobThinking.value };
}

elements.controlChatSettingsButton.addEventListener("click", () => { void openSettings().catch((error) => toast.error(error.message)); });
elements.controlBobHarness.addEventListener("change", () => {
  const harness = catalog.harnesses.find((candidate) => candidate.id === elements.controlBobHarness.value);
  elements.controlBobModel.parentElement.hidden = !harness;
  elements.controlBobThinking.parentElement.hidden = !harness;
  if (harness) fillModelOptions(harness, catalog.models, elements.controlBobModel, elements.controlBobThinking);
  void saveSettings(chosenAgent());
});
elements.controlBobModel.addEventListener("change", () => {
  const harness = catalog.harnesses.find((candidate) => candidate.id === elements.controlBobHarness.value);
  fillThinkingOptions(harness, catalog.models, elements.controlBobModel, elements.controlBobThinking, elements.controlBobThinking.value);
  void saveSettings(chosenAgent());
});
elements.controlBobThinking.addEventListener("change", () => { void saveSettings(chosenAgent()); });
elements.controlBobClassifier.addEventListener("change", () => { void saveSettings({ classifier: elements.controlBobClassifier.value }); });
elements.controlBobAutoRespond.addEventListener("change", () => { void saveSettings({ autoRespond: elements.controlBobAutoRespond.value }); });
elements.controlBobReviewCheck.addEventListener("change", () => { void saveSettings({ reviewCheck: elements.controlBobReviewCheck.value }); });
elements.controlBobAsk.addEventListener("change", () => { void saveSettings({ askBeforeSaving: elements.controlBobAsk.checked }); });
elements.controlBobSystemControl.addEventListener("change", () => { void saveSettings({ systemControl: elements.controlBobSystemControl.checked }); });
elements.controlBobSystemInstructions.addEventListener("change", () => { void saveSettings({ systemInstructions: elements.controlBobSystemInstructions.value.trim() }); });
elements.controlBobThreshold.addEventListener("change", () => {
  const percent = Number(elements.controlBobThreshold.value);
  if (Number.isFinite(percent) && percent >= 0 && percent <= 100) void saveSettings({ threshold: percent / 100 });
});
elements.controlChatMonitor.addEventListener("click", () => { void saveSettings({ monitoring: settings?.monitoring === false }); });
elements.controlChatRestore.addEventListener("click", () => { void saveSettings({ monitoring: true }); });

// ── Filters and sending ──────────────────────────────────────────────────────────────────────────────────

// Choosing a project here focuses the whole control center on it: the board shows only its cards, and new messages go to it.
let boardFocus = "";
function switchChatProject(projectId, { syncBoard = false } = {}) {
  const project = projectId || "";
  if (filter.project === project && elements.controlChatProject.value === project) return;
  filter.project = project;
  elements.controlChatProject.value = project;
  elements.controlChatFilterProject.value = project;
  if (syncBoard) {
    boardFocus = project;
    focusProject(project || null);
  }
  messages = [];
  sendError = null;
  drawnMessages = "";
  renderMessages();
  void loadMessages().catch((error) => toast.error(error.message));
}

elements.controlChatFilterProject.addEventListener("change", () => {
  filter.project = elements.controlChatFilterProject.value;
  const project = filter.project === "general" ? "" : filter.project;
  boardFocus = project;
  elements.controlChatProject.value = project;
  focusProject(project || null);
  messages = [];
  sendError = null;
  drawnMessages = "";
  renderMessages();
  void loadMessages().catch((error) => toast.error(error.message));
});
// Switching the project dropdown in Bob's composer clears the current view and loads that project's chat history.
elements.controlChatProject.addEventListener("change", () => {
  switchChatProject(elements.controlChatProject.value, { syncBoard: document.body.classList.contains("view-control") });
});
/** The project whose Control panel is open. It lies over the project that the app is on. */
let pageProject = null;
// Moving between projects in the app switches Bob's floating chat to that project's own conversation history.
function followProject() {
  if (!document.body.classList.contains("view-control")) switchChatProject(pageProject ?? state.activeProjectId);
}
window.addEventListener("project-selected", followProject);
window.addEventListener("aws-costs-page", ({ detail }) => { pageProject = detail; followProject(); });
// An item of a page belongs to a project, whichever one the chat was about.
window.addEventListener("bob-subject-chosen", ({ detail }) => switchChatProject(detail.projectId));
// What a button beside an item says is to be done. What the person says about it afterwards can be anything again.
window.addEventListener("bob-order", ({ detail: { order, about } }) => void send(order, [], false, false, about, true));
elements.controlChatClear?.addEventListener("click", () => {
  void (async () => {
    const projectId = elements.controlChatProject.value || null;
    await api("/api/control-center/bob/clear", { method: "POST", body: JSON.stringify({ projectId }) });
    messages = [];
    sendError = null;
    drawnMessages = "";
    renderMessages();
    toast(projectId ? "Cleared chat for this project" : "Cleared chat");
  })().catch((error) => toast.error(error.message));
});
elements.controlChatDismissPending?.addEventListener("click", () => {
  elements.controlChatDismissPending.disabled = true;
  void (async () => {
    const { dismissed, waiting } = await api("/api/control-center/bob/dismiss-pending", { method: "POST", body: JSON.stringify({ projectId: null }) });
    renderPendingNotifications(waiting);
    window.dispatchEvent(new CustomEvent("control-center-changed"));
    await loadMessages();
    toast(dismissed ? `Cleared ${dismissed} pending notification${dismissed === 1 ? "" : "s"}` : "No pending notifications to clear");
  })().catch((error) => toast.error(error.message)).finally(() => {
    elements.controlChatDismissPending.disabled = false;
  });
});
for (const chip of elements.controlChatFilters.querySelectorAll("[data-importance]")) {
  chip.addEventListener("click", () => {
    filter.importance = chip.dataset.importance;
    for (const other of elements.controlChatFilters.querySelectorAll("[data-importance]")) other.classList.toggle("active", other === chip);
    void loadMessages().catch((error) => toast.error(error.message));
  });
}

elements.controlChatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = elements.controlChatInput.value.trim();
  if (!text) {
    if (attachments.length) toast("Say what Bob should do with what you attached.");
    return;
  }
  elements.controlChatInput.value = "";
  const sent = attachments;
  attachments = [];
  renderChatAttachments();
  // Text that came from outside (a webhook's payload) may only be answered, never acted on.
  const answerOnly = elements.controlChatForm.dataset.answerOnly === "1";
  delete elements.controlChatForm.dataset.answerOnly;
  void send(text, sent, answerOnly);
});
elements.controlChatAttach.addEventListener("click", () => elements.controlChatFiles.click());
elements.controlChatFiles.addEventListener("change", (event) => { void addChatAttachments(event.target.files ?? []); });
// A pasted screenshot is attached; pasted text stays text.
elements.controlChatInput.addEventListener("paste", (event) => {
  const images = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
  if (!images.length) return;
  if (!event.clipboardData.getData("text/plain")) event.preventDefault();
  void addChatAttachments(images);
});
elements.controlChatForm.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  elements.controlChatForm.classList.add("dragging");
});
elements.controlChatForm.addEventListener("dragleave", (event) => {
  if (!elements.controlChatForm.contains(event.relatedTarget)) elements.controlChatForm.classList.remove("dragging");
});
elements.controlChatForm.addEventListener("drop", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  elements.controlChatForm.classList.remove("dragging");
  void addChatAttachments(event.dataTransfer.files);
});
elements.controlChatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    elements.controlChatForm.requestSubmit();
  }
});

// The project lists follow the board's, or the app's until a board was drawn, so a person can pick or filter by project. They
// are filled again only when the projects changed: the board is drawn every few seconds while agents run, and refilling a list
// closes it on a phone.
let listedProjects = "";
function listProjects(projects) {
  const listed = JSON.stringify(projects.map((project) => [project.id, project.name, project.color]));
  if (listed === listedProjects) return;
  listedProjects = listed;
  const choose = (select, first, wanted) => {
    select.replaceChildren(...first, ...projects.map((project) => new Option(project.name, project.id)));
    select.value = wanted;
  };
  choose(elements.controlChatProject, [new Option("Auto", "")], filter.project === "general" ? "" : filter.project);
  choose(elements.controlChatFilterProject, [new Option("All projects", ""), new Option("General", "general")], filter.project);
  // A project's color is known once its projects are listed, or changed in its settings: the messages take it.
  drawnMessages = "";
  renderMessages();
}
window.addEventListener("control-center-rendered", (event) => {
  boardNow = new Map(event.detail.cards.map((card) => [`${card.projectId}:${card.conversationId}`, card.column]));
  listProjects(event.detail.projects);
  updateNow();
  applyLayout();
  // Only sync from the Control Center board's project chips when actually on the Control Center page.
  if (!document.body.classList.contains("view-control")) return;
  const focus = event.detail.focus.length === 1 ? event.detail.focus[0] : "";
  if (focus === boardFocus) return;
  boardFocus = focus;
  if (filter.project === "general" && !focus) return;
  filter.project = focus;
  elements.controlChatFilterProject.value = focus;
  elements.controlChatProject.value = focus;
  messages = [];
  drawnMessages = "";
  renderMessages();
  void loadMessages().catch((error) => toast.error(error.message));
});

// A new message from Bob (a question for you, a report) appears while the chat is open.
window.addEventListener("control-center-changed", () => {
  if (document.body.matches(".view-control, .bob-floating")) void loadMessages().catch((error) => console.warn("Could not refresh Bob's chat", error));
});

for (const opened of ["control-center-activated", "bob-chat-opened"]) window.addEventListener(opened, () => {
  void (async () => {
    const here = pageProject ?? state.activeProjectId;
    if (opened === "bob-chat-opened") listProjects(state.projects);
    if (opened === "bob-chat-opened" && here && filter.project !== here) {
      filter.project = here;
      elements.controlChatProject.value = here;
      elements.controlChatFilterProject.value = here;
      messages = [];
      drawnMessages = "";
      renderMessages();
    }
    settings = await api("/api/control-center/bob/settings");
    renderMonitoring();
    await loadMessages();
  })().catch((error) => toast.error(error.message));
});

elements.controlChatSide.addEventListener("click", () => {
  state.controlCenter.chatRight = !state.controlCenter.chatRight;
  applyLayout();
  saveControlCenter();
});

elements.controlChatResize.addEventListener("mousedown", (event) => {
  event.preventDefault();
  elements.controlChatResize.classList.add("dragging");
  const bounds = elements.controlCenterMain.getBoundingClientRect();
  const move = (moveEvent) => {
    const fromEdge = state.controlCenter.chatRight ? bounds.right - moveEvent.clientX : moveEvent.clientX - bounds.left;
    state.controlCenter.chatWidth = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, fromEdge)));
    applyLayout();
  };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    elements.controlChatResize.classList.remove("dragging");
    saveControlCenter();
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
});

applyLayout();
