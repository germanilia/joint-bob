import { api } from "./api.js";
import { openAutoRespond } from "./auto-respond.js";
import { registerCardAction, registerCardDecorator } from "./control-cards.js";
import { closeConversationPopup, openConversation, refreshControlCenter } from "./control-center.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

/**
 * "Take control": the person works in a conversation themselves, and Bob and auto respond leave it alone until they give
 * it back. Opening a conversation over the board takes control and closing it gives it back. The server keeps the lease for
 * a minute at a time, so this renews it while they stay in the conversation and lets it lapse when they leave or close the
 * page. "Keep Bob out" keeps the lease for good, so closing leaves Bob out until the person lets him back in.
 */
const RENEW_MS = 20_000;
const banner = document.querySelector("#controlLeaseBanner");
const giveBackButton = document.querySelector("#controlLeaseGiveBack");
const popupProject = document.querySelector("#controlPopupProject");
const popupMode = document.querySelector("#controlPopupMode");
const popupTake = document.querySelector("#controlPopupTake");
const popupClose = document.querySelector("#controlPopupClose");
const popupKeepOut = document.querySelector("#controlPopupKeepOut");
const popupKeepOutBox = popupKeepOut.querySelector("input");

let held = null;
/** Bob is kept out of the held conversation for good, not only while it is open here. */
let keptOut = false;
let timer = null;
/** The card whose conversation is open over the board. */
let popupCard = null;
let systemControlTarget = null;

document.addEventListener("conversation-chat-reconnected", () => {
  if (!systemControlTarget || state.activeConversationProjectId !== systemControlTarget.projectId || state.activeConversationId !== systemControlTarget.conversationId) return;
  systemControlTarget = null;
  if (state.conversationReadOnly) { toast.error(state.conversationReadOnlyReason || "This conversation is read-only"); return; }
  void openAutoRespond({ system: true }).catch((error) => toast.error(error.message));
});

registerCardAction({
  id: "system-control", label: "Let Bob control", title: "Give Bob instructions and optional iteration and time limits",
  order: 6, more: true, icon: "user", visible: (card) => card.controlledBy !== "someone-else",
  run: async (card) => {
    await giveBack(card);
    systemControlTarget = { projectId: card.projectId, conversationId: card.conversationId };
    try { await openConversation(card); }
    catch (error) { systemControlTarget = null; throw error; }
  },
});

const sameConversation = (a, b) => Boolean(a && b) && a.projectId === b.projectId && a.conversationId === b.conversationId;

/** Watching shows the conversation without its message box; taking control brings the box back. */
function renderPopup() {
  const mine = sameConversation(held, popupCard);
  document.body.classList.toggle("control-held", Boolean(held));
  popupProject.textContent = popupCard?.projectName ?? "";
  popupMode.textContent = !mine ? "Watching · Bob keeps driving this agent"
    : keptOut ? "You're in it · Bob stays out, even after you close this" : "You're in it · Bob stays out until you give it back or close this";
  popupTake.hidden = mine || popupCard?.controlledBy === "someone-else";
  popupKeepOut.hidden = !mine;
  popupKeepOutBox.checked = mine && keptOut;
}

function activeConversation() {
  const session = state.sessions.find((candidate) => state.activeSessionId ? candidate.id === state.activeSessionId : candidate.path === state.activeSessionPath);
  return session ? { projectId: state.activeProjectId, conversationId: session.conversationId ?? session.id } : null;
}

const send = (action, target, options) => api("/api/control-center/lease", { ...options, method: "POST", body: JSON.stringify({ ...target, action }) });

/** Stops holding here. A conversation Bob is kept out of stays held on the server; only giving it back lets him in. */
async function release({ keepOut = false } = {}) {
  const target = held;
  const stays = keepOut && keptOut;
  held = null;
  keptOut = false;
  clearInterval(timer);
  banner.hidden = true;
  renderPopup();
  if (target && !stays) await send("release", target);
}

async function renew() {
  const current = activeConversation();
  if (!held) return;
  if (!current || current.projectId !== held.projectId || current.conversationId !== held.conversationId) { await release({ keepOut: true }); return; }
  // A renewal is housekeeping: one the node did not answer (a relay's 5xx while it is frozen or restarting) is
  // logged, and the next renewal asks again well before the minute-long lease lapses. Server refusals still alert.
  await send("take", held, { background: true });
}

/** Takes control of a conversation and opens it over the board with its message box. */
export async function takeControl(card) {
  const target = { projectId: card.projectId, conversationId: card.conversationId };
  if (!sameConversation(held, target)) {
    if (held) await release({ keepOut: true });
    keptOut = (await send("take", target)).keptOut;
    held = target;
    clearInterval(timer);
    timer = setInterval(() => renew().catch((error) => console.warn("Could not renew control of the conversation", error)), RENEW_MS);
  }
  if (!sameConversation(popupCard, target) || !document.body.classList.contains("control-popup")) await openConversation(card);
  banner.hidden = false;
  renderPopup();
}

/** Gives a conversation back to Bob: the one held here, or one the person holds from another page. */
async function giveBack(card) {
  const target = card ? { projectId: card.projectId, conversationId: card.conversationId } : held;
  if (sameConversation(held, target)) await release();
  else if (target) await send("release", target);
  void refreshControlCenter().catch(() => undefined);
}

giveBackButton.addEventListener("click", () => giveBack(null).catch((error) => toast.error(error.message)));
popupTake.addEventListener("click", () => takeControl(popupCard).catch((error) => toast.error(error.message)));
popupClose.addEventListener("click", closeConversationPopup);
popupKeepOutBox.addEventListener("change", () => {
  const on = popupKeepOutBox.checked;
  send(on ? "keep-out" : "let-in", held).then(() => { keptOut = on; renderPopup(); void refreshControlCenter().catch(() => undefined); })
    .catch((error) => { renderPopup(); toast.error(error.message); });
});
// Opening a conversation over the board puts the person in control of it, unless someone else is, or they are handing it to Bob.
window.addEventListener("control-popup-opened", (event) => {
  popupCard = event.detail;
  renderPopup();
  // The Chat tab of Bob's list only shows the conversation (`inline`); the person takes control with its button.
  if (popupCard.controlledBy === "someone-else" || popupCard.inline || sameConversation(systemControlTarget, popupCard)) return;
  void takeControl(popupCard).catch((error) => toast.error(error.message));
});
// Closing the conversation hands it back to Bob, unless the person keeps him out of it.
window.addEventListener("control-popup-closed", () => {
  popupCard = null;
  systemControlTarget = null;
  if (!held) return;
  if (keptOut) { void release({ keepOut: true }).then(() => refreshControlCenter()).catch((error) => toast.error(error.message)); return; }
  void giveBack(null).catch((error) => toast.error(error.message));
});

registerCardAction({
  id: "take-control", label: "✋ Take control", title: "Work in this conversation yourself; Bob and auto respond stay out until you give it back",
  // A finished card has Review instead: taking control is in the conversation, once it is open.
  order: 5, visible: (card) => card.controlledBy === null && card.column !== "review", run: takeControl,
});
registerCardAction({
  id: "give-back", label: "Give back to Bob", title: "Let Bob and auto respond answer for this agent again",
  order: 5, visible: (card) => card.controlledBy === "you", run: (card) => giveBack(card),
});
// The card's own ribbon says when the person is in it; this says when someone else is.
registerCardDecorator((element, card) => {
  if (card.controlledBy !== "someone-else") return;
  const badge = document.createElement("span");
  badge.className = "control-badge control";
  badge.textContent = "someone else is in control";
  element.querySelector(".control-card-top")?.insertBefore(badge, element.querySelector(".control-spacer"));
});
