import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { masterSettingsSchema, resolveMasterRequest, type MacState, type Step } from "../src/bob-master/core.js";
import { draw, drawSchema, partSchema, type Part } from "../src/bob-master/drawing.js";
import { drawingCommand, type Drawn } from "../src/bob-master/drawing-commands.js";
import type { AskJev } from "../src/bob-master/driver.js";
import { LineOutput } from "../src/bob-master/output.js";
import { openNodeDatabase } from "../src/node-database.js";
import { resolveDataDirectory } from "../src/data-directory.js";

const apps = ["notes", "safari", "freeform", "chess"];
const other = (clause: string) => /^(?:put|make|move) (?:notes|safari|chess)\b/i.test(clause);
const read = (words: string, parts: string[] = [], last = parts.length > 0) => {
  const found = drawingCommand(words, { parts, last }, apps, other);
  return found && [found.before && found.before + " <", ...found.steps.map(told), found.after && "> " + found.after].filter(Boolean).join(" ");
};
const told = (step: Step) => step.kind === "draw" ? (step.target === "picture" ? "seen: " : "") + step.value
  : step.kind === "erase" ? "erase" + (step.options ? " [" + step.options.join(", ") + "]" : "") : step.kind + " " + step.target;

test("what is to be drawn on the screen is read by its wording", () => {
  for (const [words, steps] of [
    ["draw me a funny picture in bright colors on my desktop", "draw me a funny picture in bright colors"],
    ["Sketch a house with a red roof and two trees.", "Sketch a house with a red roof and two trees"],
    ["draw a cat, a dog, and a house", "draw a cat, a dog, and a house"],
    ["write happy birthday on my screen", "write happy birthday"],
    // Where to draw is no part of what to draw, also with its last word in pieces.
    ["draw a kite on my deskt", "draw a kite"], ["draw a kite on the", "draw a kite"], ["draw a kite on my dog", "draw a kite on my dog"],
    ["draw a kite in the corner of my screen", "draw a kite in the corner of my screen"],
    ["make me a drawing of a rocket", "make me a drawing of a rocket"],
    // A further instruction is none of the drawing.
    ["draw a cat and open Notes", "draw a cat > open Notes"],
    ["open Notes and draw a cat", "open Notes < draw a cat"],
    ["Draw a cat. Now put Safari on the left half.", "draw a cat > put Safari on the left half"],
    // What it goes around is on the screen already, so the model needs to see it.
    ["circle the save button", "seen: circle the save button"],
    ["outline the bridge on my wallpaper", "seen: outline the bridge on my wallpaper"],
    ["draw an arrow to the print button", "seen: draw an arrow to the print button"],
    ["draw a border around my screen", "draw a border around my screen"],
  ]) assert.equal(read(words)?.toLowerCase(), steps.toLowerCase(), words);
  for (const words of ["draw up a contract", "draw the curtains", "draw a conclusion from this", "draw a chart from these numbers", "draw a circle in Freeform", "draw a house in this slide",
    "outline the second chapter", "highlight the first row", "show me a picture of the harbour", "write a poem", "write a note on my desktop", "put the file on my desktop", "circle back to Naomi",
    "erase that", "remove that", "make it bigger"]) assert.equal(read(words), undefined, words);
});

test("a drawing on the screen is erased and changed by its words", () => {
  const parts = ["sun", "boat hull", "boat left sail", "boat right sail", "car left wheel", "title"];
  for (const [words, steps] of [
    ["erase that", "erase"], ["Take the drawing off my screen.", "erase"], ["clear my desktop", "erase"], ["that's great, now erase it", "erase"],
    ["erase the sails", "erase [boat left sail, boat right sail]"], ["remove the title and the sun", "erase [title, sun]"], ["get rid of the boat", "erase [boat hull, boat left sail, boat right sail]"],
    ["erase that and draw a dog", "erase draw a dog"], ["erase that and open Chess", "erase > open Chess"], ["erase the moon", "erase the moon"],
    ["make it bigger", "make it bigger"], ["color the car red", "color the car red"], ["give the boat a flag", "give the boat a flag"],
  ]) assert.equal(read(words, parts), steps, words);
  for (const words of ["turn it down", "put Safari on the left half", "add a reminder for tomorrow", "make the window bigger", "delete the last email", "add a tree"]) assert.equal(read(words, parts), undefined, words);
  // After something else only words that plainly mean the drawing are about it.
  for (const [words, steps] of [["erase that", "erase"], ["erase the drawing", "erase"], ["remove that", undefined], ["make it bigger", undefined], ["remove the title", undefined]] as const) {
    assert.equal(read(words, parts, false), steps, words);
  }
});

test("a line counts as soon as it is complete, and a broken one is left out", () => {
  const lines: unknown[] = [], output = new LineOutput(line => lines.push(line));
  output.read('```json\n{"name":"sun"');
  assert.deepEqual(lines, []);
  output.read('```json\n{"name":"sun"},\n{"name":\n12\n{"name":"sea"}');
  assert.deepEqual(lines, [{ name: "sun" }]);
  assert.equal(output.finish('```json\n{"name":"sun"},\n{"name":\n12\n{"name":"sea"}'), 2);
  assert.deepEqual(lines, [{ name: "sun" }, { name: "sea" }]);
  assert.throws(() => new LineOutput(() => {}).finish("I cannot draw."), /complete line/);
});

// Stands in for the text models beside a realtime planner: each entry answers one question, with lines, with an error status or, when it is
// null, not at all. Questions without an entry get no answer either.
async function drawn(input: object, answers: (string[] | number | null)[]) {
  const { saveSecretAccount } = await import("../src/secrets.js");
  const account = await saveSecretAccount({ label: "Drawing key", provider: "google-ai", variables: [{ name: "GEMINI_API_KEY", kind: "value", value: "fixture-key" }] });
  const parts: Part[] = [], asked: { url: string; body: any; key: unknown; stop: AbortSignal }[] = [], fetched = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), body: JSON.parse(String(init!.body)), key: new Headers(init!.headers).get("authorization"), stop: init!.signal! });
    const answer = answers.shift() ?? await new Promise<never>((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
    if (typeof answer === "number") return new Response("", { status: answer });
    const frames = answer.map(line => "data: " + JSON.stringify({ choices: [{ delta: { content: line + "\n" } }] }) + "\n\n").join("") + "data: [DONE]\n\n";
    return new Response(frames, { headers: { "Content-Type": "text/event-stream" } });
  };
  let error: Error | undefined;
  try {
    await draw({ provider: "google-realtime", model: "gemini-4-live", secretAccountId: account.id }, drawSchema.parse({ op: "draw", ratio: 0.6, parts: [], ...input }), part => { parts.push(part); });
  } catch (failure) { error = failure as Error; } finally { globalThis.fetch = fetched; }
  return { parts, asked, error };
}

const sun = { name: "sun", color: "#ffee33", width: 4, fill: "#ffcc00", d: "M 10 10 Q 20 0 30 10 Z" };
const title = { name: "title", color: "#ffffff", text: "Hello", x: 500, y: 500, size: 40 };

test("a drawing comes part by part from the first text model beside the realtime one to begin it", async () => {
  const database = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  database.exec("CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, workspace_id TEXT); CREATE TABLE IF NOT EXISTS project_aliases (alias_id TEXT PRIMARY KEY, project_id TEXT);");
  database.close();
  const plain = await drawn({ text: "draw a sun", parts: [title] }, [429, [JSON.stringify(sun), JSON.stringify({ name: "moon", color: "blue", d: "M 1 1" }), JSON.stringify({ name: "title", gone: true })]]);
  assert.deepEqual(plain.parts, [sun, { name: "title", gone: true }]);
  assert.deepEqual(plain.asked.map(one => [new URL(one.url).pathname, one.key]), Array(2).fill(["/v1beta/openai/chat/completions", "Bearer fixture-key"]));
  assert.ok(plain.asked[0].body.stream && plain.asked[0].body.messages[0].content.includes('1000 wide and 600 high') && plain.asked[0].body.messages[0].content.includes(JSON.stringify(title)));
  // Where both keep silent another one is asked, and what it begins stops the others.
  const late = await drawn({ text: "draw a sun" }, [null, null, [JSON.stringify(sun)], [JSON.stringify(title)]]);
  assert.deepEqual([late.parts, late.asked.map(one => one.stop.aborted), late.asked[0].body.model === late.asked[1].body.model], [[sun], [true, true, false], false]);
  // Two that begin at the same moment draw it once, and an answer without a part that can be drawn is an error.
  assert.deepEqual((await drawn({ text: "draw a sun" }, [[JSON.stringify(sun)], [JSON.stringify(title)]])).parts, [sun]);
  assert.equal((await drawn({ text: "draw a sun" }, [["{\"name\":\"moon\"}"]])).error?.message, "The model drew nothing. Say it again in other words.");
  assert.match((await drawn({ text: "draw a sun" }, [429, 503, 503, 503])).error!.message, /HTTP 429/);
});

test("a shape without an outline and a round one drawn as an arc are parts too", () => {
  const drawn = (d: string) => (partSchema.parse({ name: "face", color: "#ffee33", width: 0, fill: "#ffee33", d }) as { d: string }).d;
  assert.equal(drawn("M 10 10 L 20 20 Z"), "M 10 10 L 20 20 Z");
  // Two half circles around 500, 210, each as two quarters.
  assert.equal(drawn("M 350 210 A 150 150 0 1 0 650 210 A 150 150 0 1 0 350 210 Z"),
    "M 350 210 C 350.0 292.8 417.2 360.0 500.0 360.0 C 582.8 360.0 650.0 292.8 650.0 210.0 C 650.0 127.2 582.8 60.0 500.0 60.0 C 417.2 60.0 350.0 127.2 350.0 210.0 Z");
  // One that is too small for its ends grows, and one from a place to itself is none.
  assert.equal(drawn("M 10 60 A 10 10 0 0 1 110 60"), "M 10 60 C 10.0 32.4 32.4 10.0 60.0 10.0 C 87.6 10.0 110.0 32.4 110.0 60.0");
  assert.equal(drawn("M 5 5 A 10 10 0 0 1 5 5"), "M 5 5 L 5 5");
});

test("a line around something in a picture follows its points, measured on the screen's own shape", async () => {
  const mark = { name: "bridge", color: "#ff3355", width: 5, points: [[500, 100], [400, 200], [500, 300]] };
  const seen = await drawn({ text: "outline the bridge", image: "cGljdHVyZQ==" }, [[JSON.stringify(mark), JSON.stringify({ ...mark, name: "ring", closed: true }), JSON.stringify(title)]]);
  assert.deepEqual(seen.parts, [
    { name: "bridge", color: "#ff3355", width: 5, d: "M 100.0 300.0 Q 200.0 240.0 250.0 270.0 L 300.0 300.0" },
    { name: "ring", color: "#ff3355", width: 5, d: "M 200.0 300.0 Q 100.0 300.0 150.0 270.0 Q 200.0 240.0 250.0 270.0 Q 300.0 300.0 200.0 300.0 Z" },
    { ...title, y: 300 },
  ]);
  assert.equal(seen.asked[0].body.messages[0].content[1].image_url.url, "data:image/jpeg;base64,cGljdHVyZQ==");
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" }, allowAllApps: true });
const editor = { id: "com.apple.TextEdit", name: "TextEdit", active: true };
async function ask(words: string, state: Drawn | undefined, given: { answers?: Record<string, number>; plan?: () => Promise<unknown>; mac?: MacState; told?: (state: any) => void } = {}) {
  const jev: AskJev = async (jevState, questions) => {
    given.told?.(jevState);
    return Object.fromEntries(Object.entries(questions).map(([id, question]) =>
      [id, question.type === "noul" ? { noul: given.answers?.[id] ?? 0 } : { choice: "none" in question.criteria ? "none" : "think", confidence: 0.95, probabilities: {} }]));
  };
  const history = state?.last ? [{ role: "user" as const, text: "Make it bigger" }, { role: "assistant" as const, text: "Drawing it on the screen." }] : [];
  const answer = await resolveMasterRequest(words, settings, history, { jev, rank: async () => undefined, plan: (given.plan ?? (() => assert.fail("asked the planning model"))) as never },
    undefined, undefined, [editor], editor.id, undefined, undefined, [], undefined, undefined, { front: "TextEdit", named: ["Chess"], drawn: state, ...given.mac });
  return { aside: answer.aside, steps: answer.steps?.map(told).join(", "), reply: answer.reply };
}

test("a drawing needs no model to begin, and what comes with it is done as usual", async () => {
  const none = { parts: [], last: false };
  assert.deepEqual(await ask("Draw me a sailing boat on my desktop.", none), { aside: true, steps: "Draw me a sailing boat", reply: undefined });
  assert.equal((await ask("draw me a boat and open Chess", none)).steps, "draw me a boat, open Chess");
  assert.equal((await ask("mute the sound and draw a boat", none)).steps, "volume output, draw a boat");
  assert.deepEqual(await ask("Erase that.", { parts: ["boat hull"], last: true }), { aside: true, steps: "erase", reply: undefined });
});

test("words after a drawing are about it when they lean on it, and a command by its name is not", async () => {
  const boat = { parts: ["boat hull", "boat left sail", "sun", "sun ray 1"], last: true };
  // Jev hears what the drawing shows. Next to the last request alone, "make it bigger", a tree was one of its own.
  let earlier: unknown;
  assert.equal((await ask("add a tree", boat, { answers: { follows: 0.65 }, told: state => { earlier ??= state.earlier; } })).steps, "add a tree");
  assert.equal(earlier, "Draw on my screen: boat, hull, sail, sun, ray");
  assert.equal((await ask("open Chess", boat, { answers: { follows: 0.9 } })).steps, "open Chess");
  const plan = async () => ({ reply: "It is sunny." });
  assert.equal((await ask("tell me the weather", boat, { answers: { follows: 0.1 }, plan })).reply, "It is sunny.");
});

test("the planning model may draw only on a Mac that can, and takes no drawing away", async () => {
  const plan = (step: object) => async () => ({ steps: [step] });
  const picture = { kind: "draw", target: "screen", value: "a dragon" };
  assert.equal((await ask("I would love to have a dragon up here", { parts: [], last: false }, { plan: plan(picture) })).steps, "a dragon");
  assert.equal((await ask("I would love to have a dragon up here", { parts: [], last: false }, { plan: plan({ ...picture, goal: "Draw a dragon" }) })).steps, "a dragon");
  await assert.rejects(ask("I would love to have a dragon up here", undefined, { plan: plan(picture) }), /supported action|step/i);
  await assert.rejects(ask("I would love this to be gone", { parts: ["sun"], last: false }, { plan: plan({ kind: "erase", target: "screen" }) }), /supported action|step/i);
  await assert.rejects(ask("Erase that", { parts: [], last: false }, { plan: plan({ ...picture, value: "erase" }) }), /There is no drawing on your screen/);
});
