import assert from "node:assert/strict";
import test from "node:test";
import { NUDGE_QUESTION, NUDGE_REPLY, nudgeState, shouldNudge, type NudgeModel } from "../src/auto-respond-nudge.js";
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

test("an agent that stopped after announcing its next step is nudged when the decision model is sure", async () => {
  const sure = model("continue");
  assert.equal(await shouldNudge(stalled, "Deploying to production.", sure), true);
  const state = JSON.parse(sure.states[0]);
  assert.equal(state.user_request, "Fix the login defect");
  assert.equal(state.stop_conditions, "Deploying to production.");
  assert.match(state.agent_last_message, /Now let me inspect/);
});

test("anything else is left to the responder", async () => {
  assert.equal(await shouldNudge(stalled, "", model("other")), false);
  assert.equal(await shouldNudge(stalled, "", model("continue", 0.6)), false);
  assert.equal(await shouldNudge(stalled, "", model(null)), false);
});

test("the answer to a nudge and a runtime event are never nudged, without asking the model", async () => {
  const asked = model("continue");
  const afterNudge = turns(["user", "Fix it"], ["assistant", "Let me look."], ["user", NUDGE_REPLY], ["assistant", "Now let me run the tests."]);
  assert.equal(await shouldNudge(afterNudge, "", asked), false);
  assert.equal(await shouldNudge(turns(["user", "Fix it"], ["assistant", "Waiting."], ["runtime", "The check finished"]), "", asked), false);
  assert.equal(asked.states.length, 0);
});

test("a long answer keeps its end within the decision model's budget", () => {
  const long = turns(["user", "Fix it"], ["assistant", `${"x".repeat(5000)} Now let me open the file.`]);
  const state = nudgeState(long, "", 1000)!;
  assert.ok(state.length <= 1000);
  assert.match(JSON.parse(state).agent_last_message, /^….*Now let me open the file\.$/);
  assert.equal(nudgeState(long, "", 100), null);
});
