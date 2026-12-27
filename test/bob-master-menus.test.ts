import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettingsSchema, resolveMasterRequest, type Step } from "../src/bob-master/core.js";
import { menuCommandFor, type AskJev } from "../src/bob-master/driver.js";
import { sameCommandQuestion, wholeCommandQuestion } from "../src/bob-master/driver-questions.js";
import { savePlace } from "../src/bob-master/places.js";
import { keepRooms } from "../src/bob-master/rooms.js";

// Jev as a script. `picks` is the command it takes from the menus and `sure` its share, `fits` what it says about that command alone. `other` holds the
// answers to the questions the planner asks beside it, and an action is finished after its first step.
interface Script { picks?: string; sure?: number; fits?: number; other?: Record<string, string | number> }
function jev({ picks, sure = 0.95, fits = 0.9, other = {} }: Script) {
  const asked: { state: Record<string, unknown>; ids: string[]; second?: "whole" | "same" }[] = [];
  const ask: AskJev = async (state, questions) => {
    const ids = Object.keys(questions), question = questions.fits, second = question === wholeCommandQuestion ? "whole" as const : question === sameCommandQuestion ? "same" as const : undefined;
    asked.push({ state: state as Record<string, unknown>, ids, second });
    if (second) return { fits: { noul: fits } };
    const done = (state as { done?: string[] }).done ?? [];
    return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const want = id.startsWith("part") ? picks : id === "finished" && done.length ? 0.95 : done.length ? undefined : other[id];
      if (question.type === "noul") return [id, { noul: Number(want ?? 0) }];
      const choice = want === undefined ? "none" in question.criteria ? "none" : "think"
        : Object.keys(question.criteria).find(option => option === want || question.criteria[option] === want || question.criteria[option]!.startsWith(want + ": "));
      assert.ok(choice ?? id.startsWith("part"), id + ": no option for " + want);
      const share = id.startsWith("part") && choice ? sure : 0.95;
      return [id, { choice: choice ?? "none", confidence: share, probabilities: { [choice ?? "none"]: share } }];
    }));
  };
  return { ask, asked, inMenus: () => asked.filter(call => call.ids[0]!.startsWith("part")) };
}

const menu = ["Page Shed → Hide Page Shed", "Page Shed → Hide Others", "File → New", "File → Stitch…", "File → Stitch Folder…", "File → Export → PDF…", "Edit → Undo", "Format → Font → Bold", "Format → Font → Bigger",
  "Card → Assign To…", "Card → Archive Card", "Clip → Mute Clip", "View → Ruler"];

test("one command of an app's menus is picked for a whole request, and looked at once more alone", async () => {
  const pick = async (script: Script, commands = menu, before?: { request: string; outcome: string }) => {
    const { ask, asked } = jev(script);
    return { found: await menuCommandFor("make this bigger", "Page Shed", commands, ask, before), asked };
  };
  const bigger = await pick({ picks: "Format → Font → Bigger" });
  assert.deepEqual(bigger.found, { command: "Format → Font → Bigger", opensBox: false, fits: true });
  assert.deepEqual(bigger.asked.map(call => call.ids), [["part0"], ["fits"]]);
  assert.deepEqual(bigger.asked[1]!.state, { app: "Page Shed", request: "make this bigger", command: "Format → Font → Bigger" });
  // Something else is needed first, such as selecting the word the person named.
  assert.equal((await pick({ picks: "Format → Font → Bigger", fits: 0.4 })).found?.fits, false);
  // Not sure, and none of them: nothing more is asked.
  for (const script of [{ picks: "Format → Font → Bigger", sure: 0.55 }, {}]) {
    const { found, asked } = await pick(script);
    assert.deepEqual([found, asked.length], [undefined, 1]);
  }
  // A command with a box is a beginning by itself. One Jev is less sure of gets the second look too.
  const box = await pick({ picks: "Card → Assign To…", fits: 0.1 });
  assert.deepEqual([box.found, box.asked.length], [{ command: "Card → Assign To…", opensBox: true, fits: true }, 1]);
  assert.equal((await pick({ picks: "Card → Assign To…", sure: 0.8, fits: 0.1 })).found?.fits, false);
  // Right after the very same command only a wish for more of it counts.
  const again = { request: "make it bigger", outcome: "Chose Bigger in Page Shed." };
  const more = await pick({ picks: "Format → Font → Bigger", fits: 0.8 }, menu, again);
  assert.deepEqual([more.found?.fits, more.asked[1]!.second, more.asked[0]!.state.before], [true, "same", again]);
  assert.equal((await pick({ picks: "Format → Font → Bigger", fits: 0.6 }, menu, again)).found?.fits, false);
  assert.equal((await pick({ picks: "Edit → Undo", fits: 0.6 }, menu, again)).asked[1]!.second, "whole");
});

test("a long list of commands goes to Jev in parts, in one call", async () => {
  const long = Array.from({ length: 300 }, (_, index) => "Tools → Tool " + index);
  const { ask, asked } = jev({ picks: "Tools → Tool 280" });
  assert.equal((await menuCommandFor("use tool 280", "Page Shed", long, ask))?.command, "Tools → Tool 280");
  assert.deepEqual(asked[0]!.ids, ["part0", "part1"]);
  // Jev takes 255 options for a question. A command in each part is no choice.
  const both = jev({});
  assert.equal(await menuCommandFor("use a tool", "Page Shed", long, async (state, questions) => {
    for (const question of Object.values(questions)) assert.ok(question.type === "noul" || Object.keys(question.criteria).length <= 255);
    await both.ask(state, questions);
    return { part0: { choice: "c3", confidence: 0.9, probabilities: { c3: 0.9 } }, part1: { choice: "c3", confidence: 0.9, probabilities: { c3: 0.9 } } };
  }), undefined);
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" } });
const shed = { id: "com.example.page-shed", name: "Page Shed", active: true }, notes = { id: "com.apple.Notes", name: "Notes", active: false };
const safari = { id: "com.apple.Safari", name: "Safari", active: false, browser: true };
type History = { role: "user" | "assistant"; text: string }[];
type Before = { history?: History; lastApp?: string; memory?: Parameters<typeof resolveMasterRequest>[10]; goes?: boolean };
async function plan(text: string, script: Script, { history = [], lastApp, memory = [], goes }: Before = {}, front = shed, own = settings) {
  const { ask, asked, inMenus } = jev(script), early: Step[] = [], route: string[] = [];
  const apps = [shed, notes, safari].map(app => app.id === front.id ? { ...front, active: true } : { ...app, active: false });
  const result = await resolveMasterRequest(text, own, history, { rank: async () => undefined, jev: ask, plan: async () => ({ reply: "the planning model" }) }, undefined, undefined,
    apps, lastApp, undefined, step => early.push(step), memory, name => route.push(name), menu, { front: front.name, browser: safari.id, have: apps, open: apps, goes });
  return { ...result, early, route: route.at(-1), asked, inMenus };
}
const work = (goal: string) => ({ kind: "operate", target: shed.id, goal }), choose = (control: string) => ({ kind: "menu", target: shed.id, control });

test("a request in an app nobody told Bob about runs the command of its menus", async () => {
  const bigger = await plan("I would like this to be larger", { picks: "Format → Font → Bigger" });
  assert.deepEqual(bigger.steps, [choose("Format → Font → Bigger")]);
  // The command can be switched off right now, and then the work goes on in the window.
  assert.deepEqual(bigger.fallback, work("I would like this to be larger"));
  assert.equal(bigger.route, "A command in the menus of Page Shed, chosen by Jev");
  // What a box asks for is entered there.
  assert.deepEqual((await plan("this one is for Lena", { picks: "Card → Assign To…" })).steps, [choose("Card → Assign To…"), work("this one is for Lena")]);
  // Work in the window, when no command does all of it.
  assert.equal((await plan("turn the second word into capitals", {})).reply, "the planning model");
});

test("a request for something behind a panel that Bob knows goes there at once", async () => {
  const format = { role: "AXButton", label: "Format" }, text = { role: "AXRadioButton", label: "Text" }, columns = { role: "AXTextField", label: "Columns" }, left = { role: "AXButton", label: "Align Left" };
  keepRooms(shed.id, shed.name, [{ through: [format, text], holds: [columns, left] }]);
  const go = (parts: object[], press: boolean) => ({ ...choose(parts.map(part => (part as typeof left).label).join(" → ")), way: { parts, press } });
  // A button at its end is all of it. Should it not be there this time, the work goes on in the window.
  const aligned = await plan("line this up on the left", { picks: "Format → Text → Align Left" }, { goes: true });
  assert.deepEqual([aligned.steps, aligned.fallback], [[go([format, text, left], true)], work("line this up on the left")]);
  assert.equal(aligned.route, "A place in Page Shed that Bob knows, chosen by Jev");
  // A field comes into view, and what goes into it follows. So does the rest of a request that the button is only a part of.
  assert.deepEqual((await plan("two columns for this", { picks: "Format → Text → Columns" }, { goes: true })).steps, [go([format, text, columns], false), work("two columns for this")]);
  assert.deepEqual((await plan("the second line goes to the left", { picks: "Format → Text → Align Left", fits: 0.2 }, { goes: true })).steps, [go([format, text, left], true), work("the second line goes to the left")]);
  // An app that cannot go such a way is not told of it.
  assert.equal((await plan("line this up on the left", { picks: "Format → Text → Align Left" })).reply, "the planning model");
  savePlace({ place: shed.id, name: shed.name, notes: [], rooms: [] });
});

test("Bob goes on a tour of an app that the person names or has in front", async () => {
  const tour = [{ kind: "learn", target: shed.id }];
  for (const said of ["Learn this app.", "Please learn how this app works", "Learn how to use Page Shed", "Get to know the Page Shed app"]) assert.deepEqual((await plan(said, {})).steps, tour, said);
  // By its name also an app that is not in front.
  assert.deepEqual((await plan("Learn Page Shed", {}, {}, { ...safari, active: true })).steps, tour);
  assert.match((await plan("Learn this website", {}, {}, { ...safari, active: true })).reply!, /while I work on it/);
  assert.match((await plan("Learn this app", {}, {}, { ...shed, name: "Keychain Access" })).reply!, /keeps your passwords/);
  assert.match((await plan("Learn this app", {}, {}, shed, { ...settings, learnFlows: false })).reply!, /^Learning is off/);
  for (const said of ["Learn Spanish", "Learn this", "Learn to draw a page shed", "What did you learn about this app"]) assert.equal((await plan(said, {})).reply, "the planning model", said);
});

test("a command of the app in front goes before a standard action, which waits for it", async () => {
  const mute = { family: "sound", "pick.sound": "Mute the sound" };
  const clip = await plan("silence this clip", { picks: "Clip → Mute Clip", other: mute });
  assert.deepEqual([clip.steps, clip.early], [[choose("Clip → Mute Clip")], []]);
  // With no such command the action starts as soon as that is known.
  const mac = await plan("silence please", { other: mute });
  assert.deepEqual([mac.steps, mac.early], [[{ kind: "volume", target: "output", value: "mute" }], [{ kind: "volume", target: "output", value: "mute" }]]);
});

test("a command that needs something selected first is work in the window, also where a flow for any app would choose it", async () => {
  const bold = { routine: "Make the selected text bold", "fits.app-any-app-bold": 0.9 };
  const word = await plan("could the word harbour be bold", { picks: "Format → Font → Bold", fits: 0.2, other: bold });
  assert.deepEqual([word.steps, word.early], [[work("could the word harbour be bold")], []]);
  const selected = await plan("could you put this in bold letters", { picks: "Format → Font → Bold", other: bold });
  assert.deepEqual([selected.steps, selected.early], [[choose("Format → Font → Bold")], []]);
});

test("the menus are left alone where the words are for something else", async () => {
  const picks = "Clip → Mute Clip";
  // The Mac by name, another app, a browser with its page, and an app that no command was listed for.
  for (const words of ["silence the Mac for me", "silence this in Notes"]) assert.equal((await plan(words, { picks })).inMenus().length, 0, words);
  assert.equal((await plan("silence this clip", { picks }, {}, safari)).inMenus().length, 0);
  assert.equal((await plan("silence this clip", { picks })).inMenus().length, 1);
});

test("words after a menu command go on from it, and praise repeats nothing", async () => {
  const after = (outcome: string, request = "make this bold") => ({ history: [{ role: "user" as const, text: request }, { role: "assistant" as const, text: outcome }], lastApp: shed.id });
  const chose = after("Chose Bold in Page Shed.");
  const bigger = await plan("and a bit larger", { picks: "Format → Font → Bigger", other: { follows: 0.95 } }, chose);
  assert.deepEqual(bigger.steps, [choose("Format → Font → Bigger")]);
  assert.deepEqual(bigger.inMenus()[0]!.state.before, { request: "make this bold", outcome: "Chose Bold in Page Shed." });
  // Should the command be switched off, the work in the window knows what it leans on.
  assert.match(bigger.fallback!.goal!, /^make this bold\nThe person then said: (?:and )?a bit larger$/);
  // "Good": the same command again only when they ask for it.
  assert.notDeepEqual((await plan("lovely", { picks: "Format → Font → Bold", fits: 0.4, other: { follows: 0.8 } }, chose)).steps, [choose("Format → Font → Bold")]);
  assert.deepEqual((await plan("and once more", { picks: "Format → Font → Bold", fits: 0.9, other: { follows: 0.8 } }, chose)).steps, [choose("Format → Font → Bold")]);
  // After work in the window "it" is what that work was about, and nothing says that it is still selected.
  const worked = await plan("and a bit larger", { picks: "Format → Font → Bigger", other: { follows: 0.95 } }, after("The title says The end now.", "add a title that says The end"));
  assert.deepEqual(worked.steps?.map(step => step.kind), ["operate"]);
});

test("a flow Bob learned in that app is asked about before its menus", async () => {
  const learned = { name: "larger", description: "Make the title larger", steps: [{ kind: "operate" as const, target: shed.id, goal: "make the title larger" }] };
  const script = { picks: "Format → Font → Bigger" }, words = "I would like this to be larger";
  assert.deepEqual((await plan(words, script, { memory: [learned] as never })).steps, [choose("Format → Font → Bigger")]);
  // Jev says the learned one may be what is asked for, and the planning model decides.
  assert.equal((await plan(words, { ...script, other: { "fits.learned-0": 0.6 } }, { memory: [learned] as never })).reply, "the planning model");
});

test("one word names a command only where no other command begins with it", async () => {
  const ruled = (text: string) => resolveMasterRequest(text, { ...settings, decision: { provider: "local", model: "" } }, [], { rank: async () => undefined, plan: async () => ({ reply: "the planning model" }) },
    undefined, undefined, [shed], undefined, undefined, undefined, [], undefined, menu);
  assert.deepEqual((await ruled("Archive it")).steps, [choose("Card → Archive Card")]);
  // "Hide Others" is shorter than "Hide Page Shed", and the person meant what Bob had shown.
  assert.notDeepEqual((await ruled("Hide it again")).steps, [choose("Page Shed → Hide Others")]);
  // A command whose whole name is that word still counts.
  assert.deepEqual((await ruled("Stitch")).steps, [choose("File → Stitch…")]);
});
