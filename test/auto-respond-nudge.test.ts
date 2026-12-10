import assert from "node:assert/strict";
import test from "node:test";
import { decisionModelJudge, NUDGE_QUESTION, NUDGE_REPLY, nudgeState, parseSmallModelAnswer, shouldNudge, smallestModel, smallModelPrompt, type NudgeJudge, type NudgeModel } from "../src/auto-respond-nudge.js";
import type { AutoRespondTurn } from "../src/conversation-auto-respond.js";

const turns = (...entries: Array<[AutoRespondTurn["role"], string]>): AutoRespondTurn[] => entries.map(([role, text]) => ({ role, text }));
const stalled = turns(["user", "Fix the login defect"], ["assistant", "No existing PR. Now let me inspect the code at the root of the defect."]);

function model(choice: string | null, confidence = 0.95): NudgeModel & { states: string[] } {
  const states: string[] = [];
  return {
    states, stateCharacters: 120_000,
    ask: async (state, questions) => {
      states.push(state);
      assert.deepEqual(questions, { nudge: NUDGE_QUESTION });
      return choice === null ? null : { nudge: { choice, confidence } };
    },
  };
}

function recording(verdict: Awaited<ReturnType<NudgeJudge>>): NudgeJudge & { calls: number } {
  const judge = Object.assign(async () => { judge.calls += 1; return verdict; }, { calls: 0 });
  return judge;
}

test("an agent that stopped after announcing its next step is nudged when the decision model is sure", async () => {
  const sure = model("continue");
  assert.deepEqual(await shouldNudge(stalled, "Deploying to production.", [decisionModelJudge(sure)]), { nudge: true, by: "decision model" });
  const state = JSON.parse(sure.states[0]);
  assert.equal(state.user_request, "Fix the login defect");
  assert.equal(state.stop_conditions, "Deploying to production.");
  assert.match(state.agent_last_message, /Now let me inspect/);
});

test("a decision model that answers anything else, or is unsure, leaves it to the responder without asking the small model", async () => {
  for (const decision of [model("other"), model("continue", 0.6)]) {
    const small = recording({ nudge: true, by: "haiku" });
    assert.deepEqual(await shouldNudge(stalled, "", [decisionModelJudge(decision), small]), { nudge: false, by: "decision model" });
    assert.equal(small.calls, 0);
  }
});

test("the smallest model judges when the decision model gives no answer or is missing", async () => {
  const small = recording({ nudge: true, by: "haiku" });
  assert.deepEqual(await shouldNudge(stalled, "", [decisionModelJudge(model(null)), small]), { nudge: true, by: "haiku" });
  assert.deepEqual(await shouldNudge(stalled, "", [small]), { nudge: true, by: "haiku" });
  assert.equal(await shouldNudge(stalled, "", [recording(null)]), null);
});

test("the answer to a nudge and a runtime event are never nudged, without asking any judge", async () => {
  const judge = recording({ nudge: true, by: "haiku" });
  const afterNudge = turns(["user", "Fix it"], ["assistant", "Let me look."], ["user", NUDGE_REPLY], ["assistant", "Now let me run the tests."]);
  assert.equal(await shouldNudge(afterNudge, "", [judge]), null);
  assert.equal(await shouldNudge(turns(["user", "Fix it"], ["assistant", "Waiting."], ["runtime", "The check finished"]), "", [judge]), null);
  assert.equal(judge.calls, 0);
});

test("the smallest model is picked by family name", () => {
  assert.equal(smallestModel(["default", "opus", "sonnet", "haiku"]), "haiku");
  assert.equal(smallestModel(["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]), "gemini-2.5-flash-lite");
  assert.equal(smallestModel(["gpt-5", "gpt-5-mini", "gpt-5-nano"]), "gpt-5-nano");
  assert.equal(smallestModel(["default", "opus"]), null);
});

test("the small model's one-word answer is read strictly", () => {
  assert.equal(parseSmallModelAnswer("CONTINUE"), "continue");
  assert.equal(parseSmallModelAnswer(" other.\n"), "other");
  assert.equal(parseSmallModelAnswer("I think CONTINUE"), null);
  assert.match(smallModelPrompt({ request: "Fix it", stopInstructions: "", answer: "Now let me look." }), /exactly one word, CONTINUE or OTHER[\s\S]*Now let me look/);
});

test("a long answer keeps its end within the decision model's budget", () => {
  const input = { request: "Fix it", stopInstructions: "", answer: `${"x".repeat(5000)} Now let me open the file.` };
  const state = nudgeState(input, 1000)!;
  assert.ok(state.length <= 1000);
  assert.match(JSON.parse(state).agent_last_message, /^….*Now let me open the file\.$/);
  assert.equal(nudgeState(input, 100), null);
});
