// Bob's review check, shown under the answer it judged: the verdict, why, and how it was decided (the agent's
// BOB_GOAL_BLOCKED line, the decision model with its confidence and the threshold, or Bob's agent and its model after
// the decision model was not sure). Each time Bob passed over a turn without judging it, a note under that answer says why (kept on disk).
// Data: GET /api/control-center/bob/review-check; read again when the transcript renders and on controlCenterChanged.

import { api } from "./api.js";
import { elements } from "./elements.js";
import { state } from "./state.js";

const VERDICTS = { done: "done · ready for review", continue: "not done, told to go on", "needs-user": "needs you" };

let generation = 0;

/** Every answer in the transcript with the time it was written. */
function answers() {
  return [...elements.messages.querySelectorAll(".message.assistant")]
    .map((bubble) => ({ bubble, at: Date.parse(bubble.querySelector(".message-time")?.dateTime ?? "") }))
    .filter((answer) => Number.isFinite(answer.at));
}

function line(label, text) {
  const row = document.createElement("div");
  const name = document.createElement("b");
  name.textContent = `${label}: `;
  row.append(name, document.createTextNode(text));
  return row;
}

function noteElement(summaryText) {
  const note = document.createElement("details");
  note.className = "review-check-note";
  note.dataset.testid = "review-check-note";
  note.style.cssText = "margin-top:6px;font-size:12px;opacity:.8";
  const summary = document.createElement("summary");
  summary.style.cursor = "pointer";
  summary.textContent = summaryText;
  note.append(summary);
  return note;
}

function checkNote(check) {
  const note = noteElement(`Bob's check: ${VERDICTS[check.verdict] ?? check.verdict}`);
  note.append(line("Why", check.reason || "no reason given"), line("Decided by", check.by), line("At", new Date(check.at).toLocaleString()));
  if (check.pushes) note.append(line("Pushes in a row", String(check.pushes)));
  return note;
}

function skipNote(skips) {
  const note = noteElement("Bob did not check this answer");
  for (const skip of skips) note.append(line(new Date(skip.at).toLocaleString(), skip.reason));
  return note;
}

/** Puts each verdict and skip under the answer it followed: the last answer written before it. */
function addNotes({ checks, skips }, all) {
  const during = (items, answer, next) => items.filter((item) => Date.parse(item.at) >= answer.at && (!next || Date.parse(item.at) < next.at));
  all.forEach((answer, index) => {
    const next = all[index + 1];
    for (const check of during(checks, answer, next)) answer.bubble.append(checkNote(check));
    const own = during(skips, answer, next);
    if (own.length) answer.bubble.append(skipNote(own));
  });
}

/** Reads Bob's check of the open conversation and shows it under its newest answer. */
export async function refreshReviewCheckNote() {
  const projectId = state.activeConversationProjectId ?? state.activeProjectId;
  const conversationId = state.activeConversationId;
  const mine = ++generation;
  elements.messages.querySelectorAll(".review-check-note").forEach((node) => node.remove());
  if (!projectId || !conversationId) return;
  const query = new URLSearchParams({ projectId, conversationId });
  const result = await api(`/api/control-center/bob/review-check?${query}`).catch((error) => {
    console.warn("Could not read Bob's review check", error);
    return null;
  });
  // Another conversation opened, or a newer read started, while this one was on its way.
  if (!result || mine !== generation || state.activeConversationId !== conversationId) return;
  addNotes({ checks: result.checks ?? [], skips: result.skips ?? [] }, answers());
}

document.addEventListener("chat-transcript-rendered", () => { void refreshReviewCheckNote(); });
window.addEventListener("control-center-changed", () => { void refreshReviewCheckNote(); });
