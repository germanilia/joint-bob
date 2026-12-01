import { api } from "./api.js";
import { sendSocket, syncTurnBusy } from "./chat-controls.js";
import { openConversation } from "./control-center.js";
import { elements } from "./elements.js";
import { chooseOption, toast } from "./shell.js";
import { state } from "./state.js";

// A paused agent action, shown in its own conversation directly above the composer, like the
// browser sign-in. The socket carries the open reviews in; the person's answer goes back on it.
let card = null;
/** The open reviews the conversation's socket last sent; the card shows the first one. */
let openReviews = [];
/** Reviews already answered from this page, hidden at once until the socket drops them. */
const answered = new Set();

function visibleReviews() {
  return openReviews.filter((review) => !answered.has(review.id));
}

function syncPending() {
  const pending = visibleReviews().length > 0;
  if (state.guardianPending !== pending) {
    state.guardianPending = pending;
    syncTurnBusy();
  }
}

function unmount() {
  card?.remove();
  card = null;
}

function show(reviews) {
  openReviews = reviews;
  for (const id of answered) if (!reviews.some((review) => review.id === id)) answered.delete(id);
  syncPending();
  render();
}

function render() {
  unmount();
  const remaining = visibleReviews();
  const review = remaining[0];
  if (!review) return;
  card = document.createElement("section");
  card.className = "guardian-review";
  card.dataset.testid = "guardian-review";
  card.setAttribute("aria-label", "Guardian");
  const copy = document.createElement("div");
  copy.className = "conversation-lock-copy";
  const attention = document.createElement("span");
  attention.className = "chat-badge chat-badge-attention";
  attention.textContent = "Attention required";
  const title = document.createElement("strong");
  title.textContent = review.title;
  copy.append(attention, title);
  const subject = document.createElement("pre");
  subject.textContent = review.subject;
  subject.dataset.testid = "guardian-review-subject";
  const foot = document.createElement("div");
  foot.className = "guardian-review-foot";
  const detail = document.createElement("span");
  detail.className = "settings-hint";
  detail.dataset.testid = "guardian-review-detail";
  const waiting = remaining.length > 1 ? ` · ${remaining.length - 1} more waiting` : "";
  detail.textContent = state.conversationReadOnly ? "Only someone who can write in this conversation can answer." : `${review.detail.split("\n").join(" · ")}${waiting}`;
  const answer = (decision) => {
    if (!sendSocket({ type: "guardianDecision", reviewId: review.id, decision })) return;
    answered.add(review.id);
    syncPending();
    render();
  };
  const block = document.createElement("button");
  block.type = "button"; block.className = "ghost"; block.textContent = "Block"; block.dataset.testid = "guardian-review-block";
  block.addEventListener("click", () => answer("block"));
  const allow = document.createElement("button");
  allow.type = "button"; allow.className = "primary"; allow.textContent = "Allow once"; allow.dataset.testid = "guardian-review-allow";
  allow.addEventListener("click", () => answer("allow"));
  const always = document.createElement("button");
  always.type = "button"; always.className = "ghost"; always.textContent = "Allow always"; always.dataset.testid = "guardian-review-allow-always";
  always.title = "Remember this exact action only in this conversation and working directory";
  always.addEventListener("click", () => answer("allow-always"));
  block.disabled = allow.disabled = always.disabled = state.conversationReadOnly === true || answered.has(review.id);
  foot.append(detail, block, allow);
  if (review.alwaysKey && !review.team) foot.append(always);
  card.append(copy, subject, foot);
  elements.composer.before(card);
}

document.addEventListener("guardian-event", (event) => {
  const payload = event.detail;
  if (payload.type === "guardianReviews") show(payload.reviews || []);
  if (payload.type === "guardianWarning") toast(`Guardian warning: ${payload.message}`, 8000, 'warning');
  // A block is Guardian doing its job (a rule, or no model to ask), not an app fault: no error report.
  if (payload.type === "guardianBlocked") toast(payload.message, 8000, 'warning');
});

async function reviewBackgroundRun(target) {
  const review = await api(`/api/control-center/guardian/background-review?${new URLSearchParams(target)}`);
  const decision = await chooseOption({
    eyebrow: "Guardian · Background run", title: review.title, message: `${review.subject}\n\n${review.detail}`,
    confirmLabel: "Apply decision", options: [
      { value: "block", label: "Block" },
      { value: "allow", label: "Allow once" },
      ...(review.allowAlways ? [{ value: "allow-always", label: "Allow always", hint: "Remember this exact action only in this run and working directory" }] : []),
    ],
  });
  if (!decision) return;
  await api("/api/control-center/guardian/decide", { method: "POST", body: JSON.stringify({ ...target, decision }) });
}

// Let the person open the conversation, or answer directly when the run has no chat.
document.addEventListener("guardian-elsewhere", (event) => {
  const { projectId, conversationId, titles, backgroundReviewId } = event.detail;
  if (!projectId || !titles.length || (projectId === state.activeConversationProjectId && conversationId === (state.activeConversationId || state.activeSessionId))) return;
  toast(`Guardian is waiting for your decision: ${titles[0]}`, 12000, "warning", {
    key: `${projectId}:${conversationId}:${backgroundReviewId ?? ""}`,
    label: backgroundReviewId ? "Review request" : "Open conversation",
    run: () => (backgroundReviewId
      ? reviewBackgroundRun({ projectId, conversationId, reviewId: backgroundReviewId })
      : openConversation({ projectId, conversationId })).catch((error) => toast.error(error.message)),
  });
});

// The chat controls announce "activeConversationChanged" on every redraw, which a running turn
// causes every few seconds, not only when another conversation opens. The card goes only when the
// conversation on screen is no longer the one its review pauses; the next conversation's own
// reviews arrive with its ready message. A redraw that took the card out of the page puts it back.
document.addEventListener("activeConversationChanged", () => {
  if (!openReviews.length) return;
  if (openReviews[0].projectId !== state.activeProjectId || openReviews[0].conversationId !== (state.activeConversationId || state.activeSessionId)) {
    // The next socket's ready message will set the connection status.
    state.guardianPending = false;
    openReviews = [];
    answered.clear();
    unmount();
    return;
  }
  if (visibleReviews().length && !card?.isConnected) render();
});
