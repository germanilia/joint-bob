import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  GOAL_BLOCKED_BY, goalBlockedVerdict, latestRequest, MAX_PUSHES, nextStep, parseAgentVerdict, personSpokeSince, PUSH_PREFIX, pushesSoFar, listReviewSkips, listReviewVerdicts, recordReviewSkip, recordReviewVerdict, readReviewCheck, reasonFromAnswer, REVIEW_INSTRUCTIONS, REVIEW_QUESTION, reviewState, verdictOf, writeReviewCheck, type ReviewCheck,
} from "../src/control-center/review-check.js";

const check = (overrides: Partial<ReviewCheck> = {}): ReviewCheck => ({
  projectId: "p", conversationId: "c", accountId: "a1", verdict: "continue", reason: "Tests are left", by: "Decision model 95%", answerHash: "h1",
  pushes: 1, pushPending: true, needsYou: false, checkedAt: "2026-11-05T10:00:00Z", ...overrides,
});

test("not done is pushed on until the limit, then brought to the person; asking first and waiting for them always bring it to them", () => {
  assert.equal(nextStep("done", "push", 0), "none");
  assert.equal(nextStep("continue", "push", 0), "push");
  assert.equal(nextStep("continue", "push", MAX_PUSHES - 1), "push");
  assert.equal(nextStep("continue", "push", MAX_PUSHES), "tell", "a run of pushes stops before it loops");
  assert.equal(nextStep("continue", "ask", 0), "ask");
  assert.equal(nextStep("needs-user", "push", 0), "tell", "what only the person can give is never pushed past");
});

test("pushes count on only while each turn answers Bob's own push", () => {
  assert.equal(pushesSoFar(undefined), 0);
  assert.equal(pushesSoFar(check({ pushes: 2, pushPending: true })), 2);
  assert.equal(pushesSoFar(check({ pushes: 2, pushPending: false })), 0, "the person spoke since, so the count starts again");
});

test("the decision model reads the request, the summary and the end of the answer within its budget", () => {
  const answer = `${"x".repeat(5000)}\nShall I continue with the migration?`;
  const state = reviewState({ request: "Add the billing page", summary: "**Goal** — billing", answer }, 1500)!;
  assert.ok(state.length <= 1500);
  const parsed = JSON.parse(state) as { user_request: string; agent_last_message: string };
  assert.equal(parsed.user_request, "Add the billing page");
  assert.match(parsed.agent_last_message, /^….*Shall I continue with the migration\?$/s, "the start of the answer is cut, not the end");
  assert.equal(reviewState({ request: "r", summary: null, answer }, 100), null, "a budget too small for the answer is not used");
  assert.deepEqual(Object.keys(REVIEW_QUESTION.criteria).map(verdictOf), ["done", "continue", "needs-user"]);
});

test("both decision paths distinguish final review from a decision needed before remaining work", () => {
  for (const prompt of [JSON.stringify(REVIEW_QUESTION), REVIEW_INSTRUCTIONS]) {
    assert.match(prompt, /no further work/i);
    assert.match(prompt, /mockup/i);
    assert.match(prompt, /selection/i);
    assert.match(prompt, /standalone/i);
  }
});

test("Bob's agent's verdict is used only in the asked-for shape, and a reason is found when there is none", () => {
  assert.deepEqual(parseAgentVerdict('Here: {"verdict":"needs-user","reason":"It needs the Stripe key."}'), { verdict: "needs-user", reason: "It needs the Stripe key." });
  assert.equal(parseAgentVerdict('{"verdict":"maybe"}'), null);
  assert.equal(parseAgentVerdict("done"), null);
  assert.equal(reasonFromAnswer("I added the page.\n**Next:** wire the API.\nShould I also add tests?"), "Should I also add tests?");
  assert.equal(reasonFromAnswer("All done; tests pass."), "All done; tests pass.");
  assert.equal(reasonFromAnswer('Let me try again.\nbash: {\n  "command": "pwd"\n}'), '"command": "pwd"');
});

test("a check is kept per conversation and replaced by the next one", () => {
  const db = new DatabaseSync(":memory:");
  assert.equal(readReviewCheck(db, "p", "c"), undefined);
  writeReviewCheck(db, check());
  writeReviewCheck(db, check({ verdict: "needs-user", needsYou: true, pushPending: false, answerHash: "h2" }));
  assert.deepEqual(readReviewCheck(db, "p", "c"), check({ verdict: "needs-user", needsYou: true, pushPending: false, answerHash: "h2" }));
});

test("the answer is judged against what the person asked last, not the conversation's first message or Bob's own push", () => {
  const messages = [
    { role: "user", text: "Make sure the code is from main and pull it" },
    { role: "assistant", text: "Done: on main and up to date." },
    { role: "user", text: "Now add the control center" },
    { role: "assistant", text: "Built and released." },
    { role: "user", text: `${PUSH_PREFIX} (tests are left). Keep going until it is done.` },
    { role: "assistant", text: "The tests pass now." },
  ];
  assert.equal(latestRequest(messages), "Now add the control center");
  assert.equal(latestRequest(messages.slice(0, 2)), "Make sure the code is from main and pull it");
  assert.equal(latestRequest([{ role: "user", text: `${PUSH_PREFIX}.` }]), `${PUSH_PREFIX}.`, "only Bob's push: it is what there is");
  assert.equal(latestRequest([{ role: "user", text: "[Joint Bob scheduled task]\nRun the nightly check" }]), "Run the nightly check", "scheduled prompt marker is stripped");
  assert.equal(latestRequest([]), "");
});

test("an answer that ends with BOB_GOAL_BLOCKED waits for the person without asking a model, and says so", () => {
  assert.deepEqual(goalBlockedVerdict("Two questions for you.\n\nBOB_GOAL_BLOCKED: Need answers to Q1 and Q2"), { verdict: "needs-user", reason: "Need answers to Q1 and Q2", by: GOAL_BLOCKED_BY });
  // Only the last line counts: a quoted protocol line earlier, or a finished goal, is for the models to judge.
  assert.equal(goalBlockedVerdict("BOB_GOAL_BLOCKED: old\nThen I carried on and finished."), null);
  assert.equal(goalBlockedVerdict("Done.\nBOB_GOAL_COMPLETE"), null);
});

test("a stand-back ends when the person writes again, but not for Bob's own pushes or untimed messages", () => {
  const since = "2026-12-11T16:59:49.214Z";
  const before = { role: "user", text: "go on", timestamp: "2026-12-11T16:00:00.000Z" };
  assert.equal(personSpokeSince([before, { role: "assistant", text: "ok", timestamp: "2026-12-11T20:00:00.000Z" }], since), false);
  assert.equal(personSpokeSince([before, { role: "user", text: `${PUSH_PREFIX} (x). Keep going`, timestamp: "2026-12-11T20:00:00.000Z" }], since), false);
  assert.equal(personSpokeSince([before, { role: "user", text: "go implement it" }], since), false);
  assert.equal(personSpokeSince([before, { role: "user", text: "go implement it", timestamp: "2026-12-11T18:04:08.000Z" }], since), true);
});

test("every skip is kept with its reason, oldest first, per conversation, and the oldest are dropped past the limit", () => {
  const db = new DatabaseSync(":memory:");
  recordReviewSkip(db, "p", "c", { reason: "a wait", at: "2026-12-11T10:00:00.000Z" });
  recordReviewSkip(db, "p", "c", { reason: "you stepped in", at: "2026-12-11T09:00:00.000Z" });
  recordReviewSkip(db, "p", "other", { reason: "elsewhere", at: "2026-12-11T11:00:00.000Z" });
  assert.deepEqual(listReviewSkips(db, "p", "c").map((skip) => skip.reason), ["you stepped in", "a wait"]);
  for (let index = 0; index < 120; index++) recordReviewSkip(db, "p", "many", { reason: `r${index}`, at: new Date(Date.UTC(2026, 11, 11, 0, 0, index)).toISOString() });
  const kept = listReviewSkips(db, "p", "many");
  assert.equal(kept.length, 100);
  assert.equal(kept.at(-1)!.reason, "r119");
});

test("every verdict is kept, not only the newest, oldest first and per conversation", () => {
  const db = new DatabaseSync(":memory:");
  recordReviewVerdict(db, "p", "c", { verdict: "continue", reason: "tests left", by: "Decision model 95%", pushes: 1, at: "2026-12-11T10:00:00.000Z" });
  recordReviewVerdict(db, "p", "c", { verdict: "done", reason: "finished", by: "Decision model 97%", pushes: 1, at: "2026-12-11T11:00:00.000Z" });
  recordReviewVerdict(db, "p", "other", { verdict: "done", reason: "x", by: "y", pushes: 0, at: "2026-12-11T12:00:00.000Z" });
  assert.deepEqual(listReviewVerdicts(db, "p", "c").map((record) => `${record.verdict}:${record.by}`), ["continue:Decision model 95%", "done:Decision model 97%"]);
});
