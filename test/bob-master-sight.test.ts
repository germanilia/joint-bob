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
// The decision model where a test asks it nothing, and the second look at a finished window.
const unsure = async () => undefined;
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
  // What came into the window with the last moves is told too. Without it the button beside the result was pressed again.
  const sliced = planner({ kind: "done", reply: "It is sliced." });
  await decideInteraction(settings, shed({ completed: [{ kind: "moves", label: "click Slice at 835, 63", changed: true, appeared: ["Slicing Result", "Total time: 1h18m"] }] }), sliced.plan as never);
  assert.deepEqual(JSON.parse(sliced.asked[0].prompt.split("\n").at(-1)!).completed, [{ moves: "click Slice at 835, 63", changed: true, appeared: ["Slicing Result", "Total time: 1h18m"] }]);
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
    // The menus that an app draws inside its window are clicked there.
    [{ do: "menu", what: "export", value: "Export → As picture" }, /the menu bar has no menu “export”/],
  ] as const) {
    const { asked, plan } = planner({ kind: "act", moves: [move] }, { kind: "act", moves: [press] });
    assert.deepEqual(await movesBySight(shed(), today, prompt => plan(undefined, prompt), unsure, unsure), { kind: "moves", moves: [press] });
    assert.equal(asked.length, 2);
    assert.match(asked[1].prompt, reason);
  }
  // With a third one like it Bob asks the person.
  const stuck = planner({ kind: "act", moves: [] });
  assert.equal((await movesBySight(shed(), today, prompt => stuck.plan(undefined, prompt), unsure, unsure)).kind, "blocked");
  assert.equal(stuck.asked.length, 3);
  assert.match((await movesBySight(shed(), today, prompt => planner({ kind: "done", reply: "" }).plan(undefined, prompt), unsure, unsure) as { reply: string }).reply, /What should I do/);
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

// One round of work by sight: the moves or the end, and what the model was told when an answer was refused. `shows` is what a second look sees.
async function round({ shows, ...input }: { goal?: string; shows?: string }, judge: (question: { instructions: string }, evidence: string, yes: number) => boolean | undefined, ...answers: object[]) {
  const { asked, plan } = planner(...answers), judged: string[] = [], looked: string[] = [];
  const answer = await movesBySight(shed(input), "Friday, 25 December 2026", prompt => plan(undefined, prompt), async prompt => { looked.push(prompt); return shows && { seen: shows, answered: true, reply: "No" }; },
    async (question, evidence, yes) => { judged.push(evidence); return judge(question, evidence, yes); }, input.goal?.endsWith("?"));
  return { answer: answer as { kind: string; reply?: string; moves?: { do: string; what: string; value?: string; keys?: string[]; x?: number; y?: number; says?: string }[] },
    refused: asked.slice(1).map(({ prompt }) => prompt.split("was refused: ").at(-1)!.replace(" Answer again.", "")), judged, looked, prompts: asked.map(({ prompt }) => prompt) };
}

test("a click is refused where the text it names stands elsewhere, or where it did nothing before", async () => {
  const texts = [["General", 494, 528], ["2D Animation", 501, 545], ["Send", 903, 938]], click = (what: string, x: number, y: number) => ({ kind: "act", moves: [{ do: "click", what, x, y, value: "" }] });
  // The model read the entry and aimed at the line below it.
  const aimed = await round({ texts }, unsure as never, click("General template", 494, 545), click("General template", 494, 528));
  assert.deepEqual([aimed.answer.moves![0]!.y, aimed.refused], [528, ["at 494, 545 is “2D Animation”, while “General” is at 494, 528."]]);
  // A box without a Cancel: pressed four times over where nothing is.
  const lost = { kind: "moves", label: "click Cancel button at 344, 356", changed: false };
  const again = await round({ texts, completed: [lost] }, unsure as never, click("Cancel button", 346, 355), click("Red close button", 24, 23));
  assert.deepEqual([again.answer.moves![0]!.what, again.refused], ["Red close button", ["a click at 346, 355 did nothing before, and no text in the picture says “Cancel button”. Choose another way."]]);
  // A button that is there gets a second click, since a busy app loses one, and no third.
  const sent = { kind: "moves", label: "click Send at 903, 938", changed: false };
  assert.deepEqual((await round({ texts, completed: [sent] }, unsure as never, click("Send", 903, 938))).refused, []);
  assert.match((await round({ texts, completed: [sent, sent] }, unsure as never, click("Send", 903, 938), click("Red close button", 24, 23))).refused[0]!, /did nothing before\. Choose another way/);
});

test("the model's word that the work is done counts only where its own look at the window does not speak against it", async () => {
  const done = { kind: "done", reply: "The boat is built.", seen: "An empty view with a grid." }, stands = { kind: "done", reply: "The boat is built.", seen: "A boat with a mast." };
  const empty = (_: unknown, evidence: string) => evidence.includes("empty"), completed = [{ kind: "moves", label: "keys shift+a", changed: true }];
  const looked = await round({ goal: "Build a boat", completed }, empty, done, stands);
  assert.deepEqual([looked.answer, looked.refused], [{ kind: "done", reply: "The boat is built." }, ["the picture does not show that it is done: An empty view with a grid."]]);
  assert.deepEqual(JSON.parse(looked.judged[0]!), { goal: "Build a boat", seen: "An empty view with a grid." });
  // On its first look nothing was done yet, which the model hears too.
  assert.match((await round({ goal: "Build a boat" }, empty, done, stands)).refused[0]!, /^nothing was done yet, and the picture does not show/);
  // Bob says what it sees when the model keeps to its word.
  assert.deepEqual((await round({ goal: "Build a boat", completed }, empty, done)).answer, { kind: "blocked", reply: "I do not see the result in the window: An empty view with a grid. What should I do?" });
  // A decision model that does not answer holds nothing up.
  assert.deepEqual((await round({ goal: "Build a boat", completed }, () => undefined, done)).answer, { kind: "done", reply: "The boat is built." });
  // The button that says what was asked for did it, though no picture shows that, and it is not told as if it had been so before.
  const restored = { kind: "done", reply: "The project is already restored.", seen: "An empty view with a grid." }, goal = "Slice the boat\nThe person then said: Restore the unsaved project";
  const by = (label: string, changed = true) => round({ goal, completed: [{ kind: "moves", label, changed }] }, empty, restored);
  const button = await by("click Restore button at 818, 875");
  assert.deepEqual([button.answer, button.judged], [{ kind: "done", reply: "The project is restored." }, []]);
  assert.equal((await by("click Restore button at 818, 875", false)).answer!.kind, "blocked");
  assert.equal((await by("click File at 45, 11")).answer!.kind, "blocked");
});

test("after a longer row of moves a second look, told nothing of the work, has to find the result", async () => {
  const done = { kind: "done", reply: "The boat is built.", seen: "A boat with a mast." }, cones = "Three grey cones. No boat is there.", goal = "Open the shed\nThe person then said: Build a boat";
  const row = (label: string) => [{ kind: "moves", label, changed: true }], long = row("click Add at 1, 2; type “hull”; click Add at 1, 2; type “sail”");
  const against = (_: unknown, evidence: string) => evidence.includes("cones");
  const wrong = await round({ goal, completed: long, shows: cones }, against, done);
  assert.deepEqual([wrong.answer, wrong.refused[0]], [{ kind: "blocked", reply: "I do not see the result in the window: " + cones + " What should I do?" }, "the picture does not show that it is done: " + cones]);
  // It hears the last wish alone, and neither what was done nor what the model made of it.
  assert.match(wrong.looked[0]!, /asks whether this is so in it now: "Build a boat"/);
  assert.doesNotMatch(wrong.looked[0]!, /shed|hull|mast/);
  assert.deepEqual(JSON.parse(wrong.judged[1]!), { goal: "Build a boat", seen: cones });
  // The result is there, or no answer came in time.
  for (const shows of ["A grey boat with a sail.", undefined]) assert.deepEqual((await round({ goal, completed: long, shows }, against, done)).answer, { kind: "done", reply: "The boat is built." });
  // A press of a button stays quick, and a question is answered. In an app with recipes one move is a long row of keys.
  assert.deepEqual((await round({ goal, completed: row("click Slice at 835, 63"), shows: cones }, against, done)).looked, []);
  assert.deepEqual((await round({ goal: "Is the boat built?", completed: long, shows: cones }, against, done)).looked, []);
  assert.equal((await round({ goal, completed: row("mast: add-object shape=cube"), shows: cones, target: "org.blenderfoundation.blender" }, against, done)).answer.kind, "blocked");
  // It gets the picture and the form for what a window shows. When that fails the first answer stands.
  const { asked, plan } = planner(done), broken = async (...args: Parameters<typeof plan>) => { const answer = await plan(...args); if (args[6] === "readWindow") throw new Error("no answer"); return answer; };
  assert.equal((await decideInteraction(settings, shed({ goal, completed: long }), broken as never)).kind, "done");
  assert.deepEqual(asked.map(({ schema, image }) => [schema, image]), [["moves", "aGk="], ["readWindow", "aGk="]]);
});

test("a view that was to be turned a bit is not turned for ever", async () => {
  const turn = (what: string) => ({ kind: "act", moves: [{ do: "drag", what, x: 600, y: 500, toX: 500, toY: 500, value: "" }] }), goal = "Turn the boat a bit", moved = "A grey boat seen from its left side.", still = "The boat stands on the left. It is not on the right.";
  const rows = (...labels: string[]) => labels.map(label => ({ kind: "moves", label, changed: true })), twice = rows("drag the view at 600, 500", "drag the view at 600, 550");
  const missing = (_: unknown, evidence: string) => evidence.includes("not on the right");
  assert.deepEqual((await round({ goal, completed: twice, shows: moved }, missing, turn("the view"))).answer, { kind: "done", reply: "Done so far. Say “more” to go on." });
  // Other apps turn it with a key. A row of keys is work of another kind.
  const key = (value: string) => ({ kind: "act", moves: [{ do: "keys", what: "Turn left", x: 600, y: 500, value }] }), keyed = rows("keys pad4 (Turn left)", "keys pad4 pad4 pad4 (Turn further left)");
  assert.deepEqual((await round({ goal, completed: keyed, shows: moved }, missing, key("pad6 pad6"))).answer, { kind: "done", reply: "Done so far. Say “more” to go on." });
  assert.deepEqual((await round({ goal, completed: keyed, shows: moved }, missing, key("g x 1 return"))).looked, []);
  assert.deepEqual((await round({ goal, completed: rows("keys g x 1 return (Push it)", "keys pad4 (Turn left)"), shows: moved }, missing, key("pad4"))).looked, []);
  // Something is still missing, no answer came, or it was moved once so far: the work goes on.
  for (const [completed, shows] of [[twice, still], [twice, undefined], [twice.slice(1), moved], [rows("click Turn at 1, 2", "drag the view at 600, 500"), moved]] as const) {
    assert.equal((await round({ goal, completed, shows }, missing, turn("the view"))).answer.kind, "moves");
  }
  // So does one in which the next move is another one.
  assert.deepEqual((await round({ goal, completed: twice, shows: moved }, missing, { kind: "act", moves: [press] })).looked, []);
});

test("on its first look the model has to say twice that an order is carried out already", async () => {
  const there = { kind: "done", reply: "Already in the Prepare tab.", seen: "A boat in the Prepare tab." }, click = { kind: "act", moves: [{ do: "click", what: "Prepare", x: 75, y: 37, value: "" }] };
  const goal = "Go to the Prepare tab";
  assert.equal((await round({ goal }, unsure as never, there, click)).answer.kind, "moves");
  assert.deepEqual((await round({ goal }, unsure as never, there, there)).answer, { kind: "done", reply: there.reply });
  // A question is answered at once, and so is work that was done.
  assert.deepEqual((await round({ goal: "Is this the Prepare tab?" }, unsure as never, there, click)).refused, []);
  assert.equal((await round({ goal, completed: [{ kind: "moves", label: "click Prepare at 75, 37", changed: true }] }, unsure as never, there, click)).answer.kind, "done");
});

test("a question of the app's own goes to the person, unless their words answer it or the window does not ask it", async () => {
  const texts = [["Layer height exceeds the limit. Adjust to the set range?", 400, 420], ["Adjust", 600, 640], ["Ignore", 700, 640]];
  const act = { kind: "act", asks: "Layer height exceeds the limit. Adjust to the set range? Adjust, Ignore", moves: [{ do: "click", what: "Adjust", x: 600, y: 640, value: "" }] };
  const passed = await round({ goal: "Set the layer height to 0.2", texts }, () => false, act);
  assert.deepEqual([passed.answer, JSON.parse(passed.judged[0]!)], [{ kind: "blocked", reply: act.asks }, { request: "Set the layer height to 0.2", asks: act.asks, answer: "Adjust" }]);
  assert.equal((await round({ goal: "Set the layer height and adjust it to the range", texts }, () => true, act)).answer.kind, "moves");
  // Their words are the answer, so Bob does not ask whether to press the button that the model marks as final. Nor does it get to answer for them.
  const close = { kind: "act", asks: "The drawing has unsaved changes. Save it first? Yes, No", moves: [{ do: "click", what: "No", x: 700, y: 640, value: "", irreversible: true }] };
  const goal = "Close the drawing\nThe person then said: No", told = "It may be asking whether to save. What should I answer?";
  const said = await round({ goal, history: [{ role: "user", text: "Close the drawing" }, { role: "assistant", text: told }] }, () => true, close);
  assert.deepEqual([said.answer, said.judged.map(state => JSON.parse(state))], [{ kind: "moves", moves: [{ ...close.moves[0], irreversible: false, answered: true }] }, [{ told, words: "No", asks: close.asks, answer: "No" }]]);
  // Asked to close it without saving, the model still wanted to know. It is told that the words say so.
  const without = await round({ goal: "Close the drawing without saving" }, () => true, { ...close, kind: "blocked", reply: "Save it first?" }, close);
  assert.deepEqual([without.answer.kind, without.refused], ["moves", ["`goal` itself says how to answer what the app asks. Give it that answer."]]);
  // Bob asked nothing before these words. They are no answer by themselves, and where they only make it likely the mark stays.
  const spoken = await round({ goal, asked: { question: "", after: 0 } }, (_question, _evidence, yes) => yes < 0.6, close);
  assert.deepEqual([spoken.answer, spoken.judged.map(state => JSON.parse(state).told)], [{ kind: "moves", moves: close.moves }, [undefined, undefined]]);
  assert.deepEqual((await round({ goal: "Close the drawing" }, () => false, { ...close, kind: "blocked", reply: "Do not save it, as the goal is to close." })).answer, { kind: "blocked", reply: close.asks });
  // That answer was pressed. What the app asks about the next drawing is for them once more, unless they spoke of all of them.
  const second = { ...close, asks: "The second drawing has unsaved changes. Save it first? Yes, No" }, asksNext = { goal, history: [{ role: "user", text: "Close the drawing" }, { role: "assistant", text: close.asks }],
    completed: [{ kind: "moves", label: "click No button at 700, 640", changed: true }] };
  const saidOf = (all: boolean) => (question: { instructions: string }, evidence: string) => question.instructions.includes("settles the same question for others") ? all : "words" in JSON.parse(evidence);
  assert.deepEqual((await round(asksNext, saidOf(false), second)).answer, { kind: "blocked", reply: second.asks });
  // The same where the buttons had not been read out.
  assert.deepEqual((await round({ ...asksNext, history: [{ role: "assistant", text: "Paint Shed asks: Save the drawing first?" }] }, saidOf(false), second)).answer, { kind: "blocked", reply: second.asks });
  assert.deepEqual((await round(asksNext, saidOf(true), second)).answer, { kind: "moves", moves: [{ ...close.moves[0], irreversible: false, answered: true }] });
  // From the conversation the model knew of a box that had closed meanwhile.
  const gone = await round({ goal: "Is it ready to print?", texts: [["Prepare", 74, 37], ["Slice plate", 884, 36]] }, () => false,
    { kind: "blocked", asks: "Restore the unsaved project? Restore, Cancel", reply: "Shall I restore the project?" }, { kind: "done", reply: "It has not been sliced yet." });
  assert.deepEqual([gone.answer, gone.refused], [{ kind: "done", reply: "It has not been sliced yet." }, ["no text in the picture asks “Restore the unsaved project? Restore, Cancel”. `asks` is \"\" while the app asks nothing."]]);
});

test("the model closes nothing that the person did not ask to have closed", async () => {
  const shuts = (value: string, what = "keys") => ({ kind: "act", moves: [{ do: what, what: "Close window", value }] }), done = { kind: "done", reply: "Nothing to do." }, asked = { goal: "Cancel", completed: [{ kind: "moves", label: "click Boats at 1, 2", changed: true }] };
  const judge = (says: boolean | undefined) => (question: { instructions: string }) => question.instructions.includes("anything to be closed") ? says : undefined;
  for (const move of [shuts("cmd+w"), shuts("cmd+q"), shuts("File → Close", "menu")]) assert.deepEqual((await round(asked, judge(false), move, done)).refused, ["`goal` asks for nothing to be closed."], JSON.stringify(move));
  // Asked for, or with no clear answer of Jev, it does. Other keys and commands are never asked about.
  for (const says of [true, undefined]) assert.equal((await round(asked, judge(says), shuts("cmd+w"), done)).answer.kind, "moves");
  for (const move of [shuts("cmd+shift+n"), shuts("File → New", "menu")]) assert.equal((await round(asked, judge(false), move, done)).answer.kind, "moves", JSON.stringify(move));
});

test("a press the person names is made at that text with no answer of the model, and ends the work once the window changed", async () => {
  const texts = [["Adjust to the set range?", 538, 400], ["Ignore", 927, 875], ["Adjust", 826, 888]], click = { do: "click", what: "Adjust", x: 826, y: 888, value: "" };
  const after = { completed: [{ kind: "moves", label: "click Adjust at 826, 888", changed: true }], texts: [["Slice", 835, 63]] };
  const { asked, plan } = planner({ seen: "A boat", kind: "act", moves: [press], reply: "" }), decide = (more: object) => decideInteraction(settings, shed(more), plan as never, undefined, unsure);
  assert.deepEqual(await decide({ goal: "Press Adjust", texts }), { kind: "moves", moves: [click] });
  assert.deepEqual(await decide({ goal: "Press Adjust", ...after }), { kind: "done", reply: "Pressed “Adjust”." });
  assert.equal(asked.length, 0);
  // Two of that name are for the model, and so is what is left to do once the app's question is answered.
  const answered = "Slice the boat\nThe person then said: press Adjust";
  assert.deepEqual(await decide({ goal: "Press Adjust", texts: [...texts, ["Adjust", 100, 100]] }), { kind: "moves", moves: [press] });
  assert.deepEqual(await decide({ goal: answered, texts }), { kind: "moves", moves: [click] });
  assert.deepEqual(await decide({ goal: answered, ...after }), { kind: "moves", moves: [press] });
  assert.equal(asked.length, 2);
});

test("a number is confirmed with Return where nothing follows it", async () => {
  const row = async (...moves: object[]) => (await round({}, unsure as never, { kind: "act", moves })).answer.moves!.map(({ do: what, value }) => what + " " + value);
  const height = { do: "fill", what: "Layer height", x: 173, y: 462, value: "0.2" }, width = { ...height, what: "Width", y: 500, value: "20 mm" };
  assert.deepEqual(await row(height), ["fill 0.2", "keys return"]);
  // In a box with several numbers only after the last one, and not before its button. A text can be a message.
  assert.deepEqual(await row(height, width), ["fill 0.2", "fill 20 mm", "keys return"]);
  assert.deepEqual(await row(height, { do: "click", what: "OK", x: 500, y: 600, value: "" }), ["fill 0.2", "click "]);
  assert.deepEqual(await row({ ...height, value: "See you at 5" }), ["fill See you at 5"]);
});

test("a number the app changed after the person's answer stays, and Bob says what it is now", async () => {
  const height = { do: "fill", what: "Layer height", x: 172, y: 461, value: "0.2" };
  const went = (more: object = {}) => ({ goal: "Set the layer height to 0.2\nThe person then said: Press Adjust", texts: [["Layer height", 44, 461], ["0.14", 158, 462]],
    asked: { question: "Layer height exceeds the limit. Adjust to the set range automatically? Adjust, Ignore", after: 1 },
    completed: [{ kind: "moves", label: "fill Layer height at 172, 461 with “0.2”; keys return (enter it)", changed: true }, { kind: "moves", label: "click Adjust at 826, 888", changed: true }], ...more });
  const done = { kind: "done", seen: "A cube on the plate.", reply: "The layer height is now set to 0.2.", moves: [] };
  const slice = { do: "click", what: "Slice plate", x: 885, y: 36, value: "" }, enter = { do: "keys", what: "enter it", value: "return" };
  // Its own look says that the goal is not reached, and rightly so: the person's answer is what counts.
  const { answer, prompts } = await round(went(), () => true, done);
  assert.match(prompts[0]!, /"asked":"Layer height exceeds the limit[^]*The part of `goal` that sets 0\.2 is over: [^]* it is 0\.14 now\./);
  assert.deepEqual(answer, { kind: "done", reply: "The layer height is now set to 0.14." });
  assert.deepEqual((await round(went(), unsure as never, { kind: "act", moves: [height, enter, slice] })).answer.moves!.map(({ what }) => what), ["Slice plate"]);
  const once = await round(went(), unsure as never, { kind: "act", moves: [height, enter] }, { kind: "act", moves: [slice] });
  assert.deepEqual([once.refused.length, once.answer.moves!.map(({ what }) => what)], [1, ["Slice plate"]]);
  // A dot that was not read is no other number, and somebody who merely spoke in the middle of the work has answered nothing.
  assert.equal((await round(went({ texts: [["02", 158, 462]] }), unsure as never, done)).answer.reply, "The layer height is now set to 0.2.");
  assert.equal((await round(went({ asked: { question: "", after: 1 } }), unsure as never, { kind: "act", moves: [height] })).answer.kind, "moves");
});

test("of several things the person said the last one counts, and a number that is there is not entered again", async () => {
  const height = { do: "fill", what: "Layer height", x: 172, y: 461, value: "0.12" }, goal = "Set the layer height to 0.2\nThe person then said: Set the layer height to 0.12";
  const entered = { goal, texts: [["Layer height", 44, 461], ["0.12", 158, 462]], completed: [{ kind: "moves", label: "fill Layer height at 172, 461 with “0.12”; keys return (enter it)", changed: true }] };
  const checks: string[] = [], done = { kind: "done", seen: "The layer height is 0.12.", reply: "The layer height is 0.12.", moves: [] };
  const { answer, prompts, refused } = await round(entered, ({ instructions }) => { checks.push(instructions); return false; }, { kind: "act", moves: [height] }, done);
  assert.match(prompts[0]!, /the last one counts most/);
  assert.deepEqual([refused, answer.kind], [["at 172, 461 shows 0.12 already."].map(end => "the field " + end), "done"]);
  assert.match(checks[0]!, /replaces what stands above it/);
  // Where the field shows another number the same one goes in once more, and a goal of one sentence needs no such words.
  assert.equal((await round({ ...entered, texts: [["0.14", 158, 462]] }, unsure as never, { kind: "act", moves: [height] })).refused.length, 0);
  const plain = await round({ goal: "Set the layer height to 0.12" }, unsure as never, { kind: "act", moves: [height] });
  assert.doesNotMatch(plain.prompts[0]!, /the last one counts most/);
});

test("a number put in by select all goes in as a fill, with the key that selects on a Mac", async () => {
  const { answer } = await round({}, unsure as never, { kind: "act", moves: [{ do: "keys", what: "Layer height", x: 166, y: 462, value: "ctrl+a 0.2 return" }] });
  const row = [["fill", "0.2", undefined], ["keys", "return", ["return"]]];
  assert.deepEqual(answer.moves!.map(move => [move.do, move.value, move.keys]), row);
  // The same as a row of moves, with select all said as a mere "a": the field then held "a0.2".
  const field = { do: "click", what: "Layer height", x: 172, y: 462, value: "" }, all = { do: "keys", what: "select text", x: 172, y: 462, value: "a" };
  const inRow = async (...moves: object[]) => (await round({}, unsure as never, { kind: "act", moves })).answer.moves!.map(move => [move.do, move.value, move.keys]);
  assert.deepEqual(await inRow(field, all, { do: "keys", what: "type 0.2", value: "0.2 return" }), row);
  assert.deepEqual(await inRow(field, { ...all, value: "ctrl+a" }, { do: "keys", what: "type", value: "0.2" }, { do: "keys", what: "enter", value: "return" }), row);
  assert.deepEqual(await inRow(field, { ...all, value: "cmd+a" }, { do: "type", what: "the name", value: "Harbour" }), [["fill", "Harbour", undefined]]);
  // A key of the app's own that is called "a" stays a key.
  assert.deepEqual(await inRow({ ...field, what: "The boat" }, { do: "keys", what: "open the add menu", value: "a" }, { do: "keys", what: "third entry", value: "3" }),
    [["click", "", undefined], ["keys", "a", ["a"]], ["keys", "3", ["3"]]]);
});

test("a recipe of an app turns into its keys, with the values the model gave", async () => {
  const target = "org.blenderfoundation.blender", make = (value: string, what = "Mast") => ({ do: "recipe", what, value, x: 400, y: 500 });
  const cook = async (value: string, more: object = {}, what?: string) => round({ target, ...more }, unsure as never, { kind: "act", moves: [make(value, what)] }, { kind: "act", moves: [press] });
  const mast = (await cook("add-object shape=cylinder width=0.2 depth=0.2 height=3 z=1.5")).answer.moves!;
  assert.deepEqual([mast[0]!.do, mast[0]!.keys, mast[0]!.x], ["keys", ["shift+a"], 400]);
  assert(mast.some(move => move.do === "type" && move.value === "cylinder") && mast.some(move => move.do === "type" && move.value === "Mast"));
  // The list of what was done holds the recipe and not its keys. Its name may be missing where the values tell which one it is.
  assert.deepEqual(mast.map(move => move.says).filter(Boolean), ["Mast: add-object shape=cylinder width=0.2 depth=0.2 height=3 z=1.5"]);
  assert.deepEqual((await cook("shape=cylinder width=0.2 depth=0.2 height=3 z=1.5")).answer.moves, mast);
  // Without its shape the first entry of the menu would be taken, and the same part is not made twice.
  assert.match((await cook("add-object width=0.2 depth=0.2 height=3")).refused[0]!, /needs a value “shape”/);
  assert.match((await cook("add-object shape=cube colour=red")).refused[0]!, /has no value “colour”/);
  // Its own name is not the name of a thing: what stood under the place beside it would be changed.
  assert.match((await cook("change-object back=0.5", {}, "change-object")).refused[0]!, /is the recipe: `what` has to be the name/);
  assert.match((await cook("shape=cylinder width=0.2 depth=0.2 height=3 z=1.5", { completed: [{ kind: "moves", label: mast.at(-1)!.says, changed: true }] })).refused[0]!, /was done already/);
  // What else is in such an answer still counts: told that one part had been moved, the model left the other behind.
  const both = { kind: "act", moves: [make("change-object back=0.5", "Hull"), make("change-object back=0.5", "Mast")] };
  const rest = await round({ target, completed: [{ kind: "moves", label: "Hull: change-object back=0.5", changed: true }], texts: [["Hull", 930, 60], ["Mast", 930, 80]] }, unsure as never, both);
  assert.deepEqual([rest.answer.moves!.map(({ what }) => what), rest.refused], [["Mast", "Mast"], []]);
  // The same in the words of the list of what was done, copied whole into the recipe.
  const copied = await round({ target, completed: [{ kind: "moves", label: "Hull: change-object back=0.5", changed: true }], texts: [["Hull", 930, 60], ["Mast", 930, 80]] }, unsure as never,
    { kind: "act", moves: [make("Hull: change-object back=0.5", "Hull"), make("Mast: change-object back=0.5", "Mast")] });
  assert.deepEqual(copied.answer.moves!.map(({ what, says }) => says || what), ["Mast", "Mast: change-object back=0.5"]);
  // A part is picked by its name in the list, which stands somewhere else than the part itself.
  const moved = (await cook("change-object back=0.5", { texts: [["Mast", 930, 80]] })).answer.moves!;
  assert.deepEqual([moved[0]!.do, moved[0]!.x, moved[0]!.y], ["click", 930, 80]);
});
