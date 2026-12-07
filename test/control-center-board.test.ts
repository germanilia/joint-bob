import assert from "node:assert/strict";
import test from "node:test";
import { buildBoard, type BoardProject } from "../src/control-center/board.js";
import type { SessionSummary } from "../src/types.js";

function session(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
  return { path: `/p/${overrides.id}`, harnessId: "claude", agentId: "claude", agentLabel: "Claude", title: overrides.id, ...overrides } as SessionSummary;
}

const sources = {
  summaryOf: (projectId: string, conversationId: string) => (conversationId === "c-run" ? `summary of ${projectId}` : null),
  autoRespondActive: (_projectId: string, conversationId: string) => conversationId === "c-run",
  startedByBob: (_projectId: string, sessionId: string) => sessionId === "s-run",
  pendingReviews: () => [],
  autoRespondStop: () => null,
  controlledBy: (_projectId: string, conversationId: string) => conversationId === "c-run" ? "you" as const : null,
  reviewCheck: () => null,
  activityOf: (_projectId: string, conversationId: string) => conversationId === "c-run" ? "Bash · npm test" : "not running, never asked",
  snoozeOf: () => null,
};

test("a finished turn with background tasks left waits for review, not under Running", () => {
  const cards = buildBoard([{ projectId: "p1", projectName: "Joint Bob", sessions: [
    session({ id: "answered", running: true, backgroundRunning: true, turnRunning: false, reviewState: "needs_review", updatedAt: "2026-11-05T10:00:00Z" }),
    session({ id: "watched", running: true, backgroundRunning: true, turnRunning: false, reviewState: "reviewed", updatedAt: "2026-11-05T09:00:00Z" }),
  ] }], sources);
  const byId = Object.fromEntries(cards.map((card) => [card.sessionId, card]));
  assert.equal(byId.answered.column, "review");
  assert.equal(byId.answered.backgroundRunning, true, "its background tasks still show on the card");
  assert.equal(byId.watched.column, "running", "once reviewed, its background tasks keep it in sight");
});

test("marking done removes a finished conversation even while background tasks remain", () => {
  for (const reviewState of ["needs_review", "reviewed"] as const) {
    const finished = session({ id: "finished", running: true, backgroundRunning: true, turnRunning: false, reviewState });
    const project = { projectId: "p1", projectName: "Joint Bob", sessions: [finished] };
    assert.equal(buildBoard([project], sources).length, 1, "background tasks keep it visible before marking done");
    finished.doneAt = "2026-11-05T10:01:00Z";
    assert.deepEqual(buildBoard([project], sources), [], "marking done must hide it despite leftover background tasks");
    finished.turnRunning = true;
    assert.equal(buildBoard([project], sources).length, 1, "an agent working again brings the conversation back");
  }
});

test("the board lists running conversations and ones waiting for review, newest first", () => {
  const projects: BoardProject[] = [
    { projectId: "p1", projectName: "Joint Bob", sessions: [
      session({ id: "idle", running: false, reviewState: "reviewed" }),
      session({ id: "s-run", conversationId: "c-run", running: true, turnRunning: true, updatedAt: "2026-11-05T10:00:00Z", agentModel: "opus" }),
      session({ id: "s-review", running: false, reviewState: "needs_review", updatedAt: "2026-11-05T09:00:00Z" }),
      session({ id: "s-done", running: false, reviewState: "needs_review", doneAt: "2026-11-05T09:30:00Z" }),
    ] },
    { projectId: "p2", projectName: "DAK Live", sessions: [
      session({ id: "bg", running: true, backgroundRunning: true, updatedAt: "2026-11-05T11:00:00Z" }),
    ] },
  ];
  const cards = buildBoard(projects, sources);
  assert.deepEqual(cards.map((card) => card.sessionId), ["bg", "s-run", "s-review"], "one marked done has left the board");
  const [background, running, review] = cards;
  assert.equal(background.column, "running");
  assert.equal(background.backgroundRunning, true);
  assert.equal(background.turnRunning, false);
  assert.equal(running.conversationId, "c-run");
  assert.equal(running.summary, "summary of p1");
  assert.equal(running.autoRespondActive, true);
  assert.equal(running.agentModel, "opus");
  assert.equal(running.activity, "Bash · npm test", "a running card says what the turn is doing now");
  assert.equal(review.activity, null, "a finished one has nothing running");
  assert.equal(running.startedBy, "bob");
  assert.equal(running.controlledBy, "you");
  assert.equal(review.controlledBy, null);
  assert.equal(review.startedBy, "you");
  assert.equal(review.column, "review");
  assert.equal(review.summary, null);
  assert.equal(review.projectName, "Joint Bob");
});

test("an unstarted queued prompt needs attention, not review, even after opening it", () => {
  for (const reviewState of ["needs_review", "reviewed"] as const) {
    const [card] = buildBoard([{ projectId: "p", projectName: "Project", sessions: [
      session({ id: "blocked", running: false, reviewState, pendingPromptCount: 1, promptStartError: "Sign in again" }),
    ] }], sources);
    assert.equal(card.column, "needs-you");
    assert.equal(card.summary, "Sign in again");
  }
});

test("a queued prompt without an error is not presented as finished", () => {
  const [card] = buildBoard([{ projectId: "p", projectName: "Project", sessions: [
    session({ id: "queued", running: false, reviewState: "needs_review", pendingPromptCount: 1 }),
  ] }], sources);
  assert.equal(card.column, "needs-you");
  assert.equal(card.summary, "Message queued; waiting to start.");
});

test("an empty board is an empty list", () => {
  assert.deepEqual(buildBoard([], sources), []);
});

test("a conversation waiting for the person's OK, or whose auto respond stopped on them, goes to Needs you", () => {
  const review = { id: "r1", title: "Pi wants to run a command", subject: "aws ecs update-service", detail: "production or destructive · 98%", expiresAt: "2026-11-05T10:10:00Z" };
  const projects: BoardProject[] = [{ projectId: "p", projectName: "Julian", sessions: [
    session({ id: "asks", conversationId: "c-asks", running: true, turnRunning: true }),
    session({ id: "closed-asks", conversationId: "c-closed-asks", doneAt: "2026-11-05T09:30:00Z" }),
    session({ id: "stopped", conversationId: "c-stopped", running: false, reviewState: "needs_review" }),
    session({ id: "old", conversationId: "c-old", running: false, reviewState: "reviewed" }),
    session({ id: "plain", conversationId: "c-plain", running: false, reviewState: "needs_review" }),
  ] }];
  const cards = buildBoard(projects, {
    ...sources,
    pendingReviews: (_p, conversationId) => ["c-asks", "c-closed-asks"].includes(conversationId) ? [review] : [],
    activityOf: () => "Running a tool",
    autoRespondStop: (_p, conversationId) => conversationId === "c-stopped" || conversationId === "c-old" ? { kind: "stop-instruction", reason: "A plan waits for approval" } : null,
  });
  const byId = Object.fromEntries(cards.map((card) => [card.sessionId, card]));
  assert.equal(byId.asks.column, "needs-you");
  assert.equal(byId.asks.activity, null, "a paused review does not show as running a tool");
  assert.deepEqual(byId.asks.pendingReviews, [review]);
  assert.equal(byId["closed-asks"].column, "needs-you", "an earlier Done state cannot hide a pending Guardian review");
  assert.equal(byId.stopped.column, "needs-you");
  assert.equal(byId.stopped.autoRespondStop?.reason, "A plan waits for approval");
  assert.equal(byId.old, undefined, "a conversation the person already reviewed is not brought back");
  assert.equal(byId.plain.column, "review");
});

test("a conversation Bob checked and found not done for the person goes to Needs you; one he found done stays ready for review", () => {
  const check = (needsYou: boolean, verdict: "done" | "continue" | "needs-user") => ({ verdict, reason: "It asks which plan to use", by: "Decision model 94%", pushes: 0, pushPending: false, needsYou, checkedAt: "2026-11-05T10:00:30.000Z" });
  const projects: BoardProject[] = [{ projectId: "p", projectName: "Julian", sessions: [
    session({ id: "waits", conversationId: "c-waits", running: false, reviewState: "needs_review" }),
    session({ id: "done", conversationId: "c-done", running: false, reviewState: "needs_review" }),
    session({ id: "pushed", conversationId: "c-pushed", running: true, turnRunning: true }),
  ] }];
  const cards = buildBoard(projects, {
    ...sources,
    reviewCheck: (_p, conversationId) => conversationId === "c-waits" ? check(true, "needs-user") : conversationId === "c-done" ? check(false, "done") : { ...check(true, "continue"), pushPending: true },
  });
  const byId = Object.fromEntries(cards.map((card) => [card.sessionId, card]));
  assert.equal(byId.waits.column, "needs-you");
  assert.equal(byId.waits.reviewCheck?.reason, "It asks which plan to use");
  assert.equal(byId.done.column, "review");
  assert.equal(byId.pushed.column, "running", "a conversation Bob pushed on is running again");
});

test("a conversation that waits for the person stays under Needs you after they look at it, until they answer it", () => {
  const check = { verdict: "needs-user" as const, reason: "Which country list?", by: "Decision model 97%", pushes: 0, pushPending: false, needsYou: true, checkedAt: "2026-11-05T10:00:30.000Z" };
  const projects: BoardProject[] = [{ projectId: "p", projectName: "DAK", sessions: [
    session({ id: "looked", conversationId: "c-looked", running: false, reviewState: "reviewed", updatedAt: "2026-11-05T10:00:00.000Z" }),
    session({ id: "answered", conversationId: "c-answered", running: false, reviewState: "reviewed", updatedAt: "2026-11-05T10:05:00.000Z" }),
    session({ id: "closed", conversationId: "c-closed", running: false, reviewState: "reviewed", updatedAt: "2026-11-05T10:00:00.000Z", doneAt: "2026-11-05T10:01:00.000Z" }),
  ] }];
  const cards = buildBoard(projects, { ...sources, reviewCheck: () => check });
  const byId = Object.fromEntries(cards.map((card) => [card.sessionId, card]));
  assert.equal(byId.looked?.column, "needs-you", "looking at it is not answering it");
  assert.equal(byId.answered, undefined, "answered after Bob's check, and looked at since: it has left the board");
  assert.equal(byId.closed, undefined, "marked done: it has left the board");
});

// The Inbox files these in their automation's folder, out of To review; an assistant's chat is with a person and stays.
test("a run says which schedule or webhook started it; an assistant's chat does not", () => {
  const finished = { reviewState: "needs_review" as const, updatedAt: "2026-12-07T10:00:00.000Z" };
  const cards = buildBoard([{ projectId: "p", projectName: "P", sessions: [
    session({ id: "s-cron", conversationId: "c-cron", cronTaskId: "nightly", ...finished }),
    session({ id: "s-hook", conversationId: "c-hook", webhookHistory: { webhookId: "errors", hidden: false, updatedAt: finished.updatedAt }, ...finished }),
    session({ id: "s-chat", conversationId: "c-chat", webhookHistory: { webhookId: "telegram", hidden: false, updatedAt: finished.updatedAt, assistant: true }, ...finished }),
    session({ id: "s-mine", conversationId: "c-mine", ...finished }),
  ] }], sources);
  assert.deepEqual(Object.fromEntries(cards.map((card) => [card.conversationId, card.automation])), {
    "c-cron": { kind: "schedule", id: "nightly" },
    "c-hook": { kind: "webhook", id: "errors" },
    "c-chat": null,
    "c-mine": null,
  });
});
