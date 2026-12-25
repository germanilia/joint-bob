import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettingsSchema } from "../src/bob-master/core.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { keysOf, movesBySight } from "../src/bob-master/sight.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, allowAllApps: true });
const menus = [{ role: "AXMenuBarItem", label: "File", actions: ["inspectMenu"] }, { role: "AXWindow", label: "Untitled", actions: [] }];
const shed = (more: object = {}) => interactionSchema.parse({ target: "com.example.slice-shed", appName: "Slice Shed", goal: "Slice the boat", plannerKey: plannerKey(settings),
  history: [], completed: [], controls: menus, moves: true, image: "aGk=", ...more });
const press = { do: "click", what: "Slice", x: 835, y: 63, value: "", irreversible: false };
// Gives the answers one after the other and keeps what was asked, with the pictures and the form.
function planner(...answers: object[]) {
  const asked: { prompt: string; image: unknown; schema: unknown }[] = [];
  const plan = async (_config: unknown, prompt: string, _signal?: unknown, _stream?: unknown, _step?: unknown, image?: unknown, schema?: unknown) => {
    asked.push({ prompt, image, schema });
    return answers[Math.min(asked.length, answers.length) - 1];
  };
  return { asked, plan };
}

test("keys go by the names people and models use, and a number is pressed digit by digit", () => {
  assert.deepEqual(keysOf("cmd+shift+S"), { keys: ["cmd+shift+s"] });
  assert.deepEqual(keysOf("s z 2.5 enter"), { keys: ["s", "z", "2", "period", "5", "return"] });
  assert.deepEqual(keysOf("g x -12 return"), { keys: ["g", "x", "minus", "1", "2", "return"] });
  assert.deepEqual(keysOf("Command+Option+Esc ArrowLeft numpad7 num_1 backspace"), { keys: ["cmd+opt+escape", "left", "pad7", "pad1", "delete"] });
  assert.deepEqual(keysOf("cmd++ cmd+-"), { keys: ["cmd+shift+equal", "cmd+minus"] });
  assert.deepEqual(keysOf("press the button"), { unknown: "press" });
});

test("a window that lists nothing is worked in by its picture at once, with several moves at a time", async () => {
  const add = { do: "keys", what: "Add menu", value: "shift+a", x: 400, y: 500, irreversible: false };
  const { asked, plan } = planner({ seen: "A cube", kind: "act", moves: [add, press], reply: "" });
  assert.deepEqual(await decideInteraction(settings, shed(), plan as never), { kind: "moves", moves: [{ ...add, keys: ["shift+a"] }, press] });
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].schema, asked[0].image], ["moves", "aGk="]);
  // It hears the goal, what was done and the names of the menus, which are not in the picture.
  assert.deepEqual(JSON.parse(asked[0].prompt.split("\n").at(-1)!).menus, ["File"]);
  // The words of the window, read on the Mac, come with their places: a small picture blurs them.
  const read = planner({ kind: "act", moves: [press] });
  await decideInteraction(settings, shed({ texts: [["Slice plate", 835, 63], ["Total: 9.36 g", 569, 171]] }), read.plan as never);
  assert.deepEqual(JSON.parse(read.asked[0].prompt.split("\n").at(-1)!).texts, ["835,63 Slice plate", "569,171 Total: 9.36 g"]);
  // So is one whose app draws nearly all of it, though a few parts are listed.
  const few = planner({ kind: "act", moves: [press] });
  await decideInteraction(settings, shed({ bySight: true, controls: [...menus, { role: "AXButton", label: "Add one filament", actions: ["press"] }] }), few.plan as never);
  assert.deepEqual(few.asked.map(({ schema }) => schema), ["moves"]);
  // The end of the work, and an app that is still at it.
  assert.deepEqual(await decideInteraction(settings, shed(), planner({ kind: "done", reply: "It is sliced." }).plan as never), { kind: "done", reply: "It is sliced." });
  assert.deepEqual(await decideInteraction(settings, shed(), planner({ kind: "wait" }).plan as never), { kind: "wait" });
});

test("a control that only the picture shows leads to work by sight, and an app without it stays as it was", async () => {
  const listed = [...menus, { role: "AXButton", label: "Save", actions: ["press"] }], controls = { controls: listed };
  const answers = [{ kind: "press", index: 7, label: "Slice", irreversible: false }, { kind: "act", moves: [press] }];
  const { asked, plan } = planner(...answers);
  assert.deepEqual(await decideInteraction(settings, shed(controls), plan as never), { kind: "moves", moves: [press] });
  assert.deepEqual(asked.map(({ schema }) => schema), ["interact", "moves"]);
  // An app that knows no moves gets none, and neither does a planner that sees no picture.
  for (const input of [shed({ ...controls, moves: undefined }), shed({ ...controls, image: undefined })]) {
    const old = planner(answers[0]);
    assert.notEqual((await decideInteraction(settings, input, old.plan as never)).kind, "moves");
    assert(!old.asked.some(({ schema }) => schema === "moves"));
  }
});

test("what cannot be taken back goes alone, right after a look at the window", async () => {
  const pick = { do: "click", what: "Mast in the list", x: 900, y: 200, value: "", irreversible: false };
  const remove = { do: "keys", what: "Delete the mast", value: "x", x: 500, y: 500, irreversible: true };
  const work = async (...moves: object[]) => (await decideInteraction(settings, shed({ goal: "Delete the mast" }), planner({ kind: "act", moves }).plan as never) as { moves: { what: string }[] }).moves.map(({ what }) => what);
  // The click may have missed, so the model sees what is selected before it deletes.
  assert.deepEqual(await work(pick, remove, press), ["Mast in the list"]);
  assert.deepEqual(await work(remove, press), ["Delete the mast"]);
  assert.deepEqual(await work(pick, press), ["Mast in the list", "Slice"]);
});

test("moves that cannot be carried out are asked for once more with the reason", async () => {
  const today = "Friday, 25 December 2026";
  for (const [move, reason] of [
    [{ do: "click", what: "Slice", value: "" }, /“Slice” names no place/], [{ do: "drag", what: "the boat", x: 1, y: 2, value: "" }, /has no end/],
    [{ do: "scroll", what: "the list", x: 1, y: 2, value: "a bit" }, /up, down, left or right/], [{ do: "keys", what: "save", value: "" }, /has no `value`/],
    [{ do: "fill", what: "the height", x: 1, y: 2, value: " " }, /has no `value`/], [{ do: "keys", what: "save", value: "ctrl+whatever" }, /“ctrl\+whatever” is no key/],
  ] as const) {
    const { asked, plan } = planner({ kind: "act", moves: [move] }, { kind: "act", moves: [press] });
    assert.deepEqual(await movesBySight(shed(), today, prompt => plan(undefined, prompt)), { kind: "moves", moves: [press] });
    assert.equal(asked.length, 2);
    assert.match(asked[1].prompt, reason);
  }
  // With a second one like it Bob asks the person.
  const stuck = planner({ kind: "act", moves: [] });
  assert.equal((await movesBySight(shed(), today, prompt => stuck.plan(undefined, prompt))).kind, "blocked");
  assert.equal(stuck.asked.length, 2);
  assert.match((await movesBySight(shed(), today, prompt => planner({ kind: "done", reply: "" }).plan(undefined, prompt)) as { reply: string }).reply, /What should I do/);
});

test("after a click that changed nothing the model sees its place enlarged", async () => {
  const completed = [{ kind: "moves", label: "click Slice at 838, 60", changed: false }], detail = { image: "aG8=", part: [700, 0, 950, 125] };
  const { asked, plan } = planner({ kind: "done", reply: "It is sliced already." });
  assert.deepEqual(await decideInteraction(settings, shed({ completed, detail }), plan as never), { kind: "done", reply: "It is sliced already." });
  assert.deepEqual(asked[0].image, ["aGk=", "aG8="]);
  // It hears which part that is: without it, it took places from the enlarged picture.
  assert.match(asked[0].prompt, /the part of the first one from x 700 to 950 and from y 0 to 125\. Places count in the first one\./);
  // An app that is busy loses a click, so the same one may come once more.
  const again = planner({ kind: "act", moves: [press] });
  assert.deepEqual(await decideInteraction(settings, shed({ completed, detail }), again.plan as never), { kind: "moves", moves: [press] });
  assert.equal(again.asked.length, 1);
});
