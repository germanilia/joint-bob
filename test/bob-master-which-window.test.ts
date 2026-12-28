import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettingsSchema } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { canBeElsewhere, otherWindow } from "../src/bob-master/which-window.js";

const target = "com.example.mail";
const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev", model: "fixture" }, allowAllApps: false, allowedApps: [target] });
// A small window with reminders in front of the one with the mail.
const look = (more: object = {}) => interactionSchema.parse({ target, goal: "Which email came last?", appName: "Garden Mail", plannerKey: plannerKey(settings), completed: [], history: [], controls: [
  { role: "AXMenuBarItem", label: "File", actions: ["inspectMenu"] }, { role: "AXWindow", label: "2 Reminders", actions: [] }, { role: "AXWindow", label: "Another window → Inbox", actions: ["raise"], more: "Search · Mira, The new ropes" }, { role: "AXWindow", label: "Another window → Settings", actions: ["raise"] },
  { role: "AXRow", label: "Water  the plants", actions: ["press"] }, { role: "AXButton", label: "Snooze", actions: ["press"] }], ...more });
const says = (shares: Record<string, number>, seen: unknown[] = []): AskJev => async (state, questions) => {
  if (!("which" in questions) || !Object.keys((questions.which as { criteria: object }).criteria).includes("front")) return Object.fromEntries(Object.keys(questions).map(id => [id, { noul: 0 }]));
  seen.push({ state: JSON.parse(state as string), criteria: (questions.which as { criteria: Record<string, string> }).criteria });
  return { which: { choice: "front", confidence: 0.6, probabilities: shares } };
};

test("a request can be about another window of the app than the one in front", async () => {
  const seen: { state: Record<string, unknown>; criteria: Record<string, string> }[] = [];
  assert.equal(await otherWindow(look(), says({ front: 0.6, "window 1": 0.3, "window 2": 0.1 }, seen)), 2);
  assert.equal(await otherWindow(look(), says({ front: 0.1, "window 1": 0.2, "window 2": 0.7 })), 3);
  assert.equal(await otherWindow(look(), says({ front: 0.8, "window 1": 0.18, "window 2": 0.02 })), undefined);
  // The model reads what each of the windows holds, and their titles.
  assert.deepEqual(seen[0]!.state, { goal: "Which email came last?", app: "Garden Mail", front: ["Water the plants", "Snooze"], others: { "window 1": "Search · Mira, The new ropes", "window 2": "" } });
  assert.match(seen[0]!.criteria.front!, /“2 Reminders”/);
  assert.match(seen[0]!.criteria["window 1"]!, /“Inbox”/);
});

test("what is said after a job is asked about by its own words", async () => {
  const seen: { state: Record<string, unknown>; criteria: Record<string, string> }[] = [], request = "Search my email for the invoices of October and put them into one email to robin@boats.example", before = "Worked in com.example.mail.\nDone with these 9: “Boat Yard, Invoice 104” and 8 more.";
  const history = [{ role: "user", text: request }, { role: "assistant", text: before }], instructions: string[] = [];
  const ask: AskJev = async (state, questions) => { instructions.push((questions.which as { instructions: string }).instructions); return says({ front: 0.9, "window 1": 0.1 }, seen)(state, questions); };
  await otherWindow(look({ goal: request + "\nThe person then said: Copy Dana on it", history }), ask);
  assert.deepEqual([seen[0]!.state.goal, seen[0]!.state.earlier, seen[0]!.state.before], ["Copy Dana on it", request, before]);
  assert.match(instructions[0]!, /`earlier`/);
  // A request that does not lean on the one before it stands for itself, and words said in the middle of the work are one request with it.
  for (const more of [{ goal: request, history }, { goal: request + "\nThe person then said: And quickly please" }]) await otherWindow(look(more), ask);
  assert.deepEqual(seen.slice(1).map(({ state }) => [state.goal, "earlier" in state]), [[request, false], [request + "\nThe person then said: And quickly please", false]]);
  assert.ok(instructions.slice(1).every(text => !text.includes("`earlier`")));
});

test("only the first look at a window in front of others is asked about", () => {
  assert.equal(canBeElsewhere(look()), true);
  for (const more of [{ completed: [{ kind: "press", label: "Snooze", changed: true }] }, { before: ["Opened Garden Mail."] }, { mail: true }, { asked: { question: "Which one?", after: 0 } }, { box: { question: 4, answers: [4, 5] } },
    { controls: look().controls.filter(({ label }) => !label.startsWith("Another window")) }]) assert.equal(canBeElsewhere(look(more)), false, JSON.stringify(more).slice(0, 60));
});

test("the other window comes to the front at once, and what was decided about this one is dropped", async () => {
  let stopped = false;
  const slowly = async (_: unknown, __: string, signal?: AbortSignal) => new Promise((_, refuse) => signal!.addEventListener("abort", () => { stopped = true; refuse(new Error("stopped")); }));
  assert.deepEqual(await decideInteraction(settings, look(), slowly as never, undefined, async () => false, says({ front: 0.2, "window 1": 0.7, "window 2": 0.1 })), { kind: "raise", index: 2, irreversible: false });
  assert.equal(stopped, true);
  // The one in front is right, or there is no answer: the decision stands.
  const press = async () => { await new Promise(done => setTimeout(done, 30)); return { kind: "press", index: 5, label: "Snooze" }; };
  for (const ask of [says({ front: 0.9, "window 1": 0.05, "window 2": 0.05 }), async () => { throw new Error("no answer"); }] as AskJev[]) {
    assert.equal((await decideInteraction(settings, look({ goal: "Snooze the plants" }), press, undefined, async () => false, ask)).kind, "press");
  }
});
