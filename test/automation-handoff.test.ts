import assert from "node:assert/strict";
import test from "node:test";
import { buildHandoffContext, stripHandoffEnvelope } from "../src/handoff-context.js";
import { scheduledPromptText } from "../src/scheduled-prompt.js";

const recent = Array.from({ length: 40 }, (_, i) => ({ id: String(i), role: "tool", text: "long log".repeat(100) + i }));
const user = (text: string) => ({ id: "request", role: "user", text });
const original = scheduledPromptText("Review 09:00 to 09:00.\n---\n" + "details ".repeat(1100) + "Check delivery before retrying.");

test("an interrupted automation keeps its original instructions and latest progress through handoff", () => {
  for (const task of [original, "Worktree details\n\n[Joint Bob webhook: PR]\n\n" + original]) {
    const handoff = buildHandoffContext([user(task), ...recent]);
    assert.ok(handoff.includes(task));
    assert.ok(handoff.includes(recent.at(-1)!.text));
    assert.equal(stripHandoffEnvelope(handoff + "Continue."), "Continue.");
    assert.equal(buildHandoffContext([user(task)]).split(task).length, 2);
  }
});

test("a later user turn supersedes the automation and ordinary chats stay bounded", () => {
  assert.ok(!buildHandoffContext([user(original), user("New topic"), ...recent]).includes("Check delivery"));
  assert.ok(!buildHandoffContext([user("private old chat"), ...recent]).includes("private old chat"));
  assert.ok(!buildHandoffContext([user("hello"), { ...user(original), role: "tool" }, ...recent]).includes("Check delivery"));
});

test("a second interruption still carries the original job, including a payload with a quoted handoff", () => {
  const retry = user("A service restart interrupted this turn. Continue the unfinished work from the transcript. Do not repeat actions whose outcome is uncertain.");
  const task = original + buildHandoffContext([user("Quoted text")]);
  const context = buildHandoffContext([user(task), ...recent, retry, ...recent]);
  assert.ok(context.includes(task));
  assert.equal(stripHandoffEnvelope(context + "Continue once."), "Continue once.");
});
