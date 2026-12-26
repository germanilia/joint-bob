import assert from "node:assert/strict";
import { test } from "node:test";
import { besideWork, masterSettingsSchema, resolveMasterRequest, type MacState, type Step } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";
import { answersLast, closedLast, windowCommands, type Screen } from "../src/bob-master/window-commands.js";

const known = new Map([["safari", "Safari"], ["notes", "Notes"], ["numbers", "Numbers"], ["microsoft excel", "Microsoft Excel"], ["excel", "Microsoft Excel"], ["paint shed", "Paint Shed"]]);
const told = (steps: Step[]) => steps.map(step => step.kind === "window" ? step.value + (step.title ? " “" + step.title + "”" : "")
  : step.kind + " " + step.target + (step.kind === "quit" && step.value ? ", its " + step.value : "")).join(", ");
const read = (words: string, front?: string, screen: Screen = {}) => {
  const found = windowCommands(words, known, { front, ...screen });
  return found && told(found.steps) + (found.rest === undefined ? "" : " | " + found.rest);
};

test("what is said about windows is read by its wording", () => {
  for (const [words, steps] of [
    ["Make the Paint Shed window just the left hand side of the display", "open Paint Shed, left"],
    ["Let's bring Notes up and make it the right half of the screen", "open Notes, right"],
    ["And you can make Safari the full width of the display.", "open Safari, fill"],
    ["Put Notes on the left and Excel on the right", "open Notes, left, open Microsoft Excel, right"],
    ["Okay, now, can you put it in full screen mode, please?", "fullscreen"],
    ["while you're doing that, I want you to move Safari to the top right corner", "open Safari, top-right"],
    ["Open up Paint Shed. And let's make it full size.", "open Paint Shed, fill"],
    ["make this window a bit bigger", "larger"],
    ["Get out of full screen", "exit-fullscreen"],
    ["Safari should take the left two thirds", "open Safari, left-two-thirds"],
    ["put my Notes window in the middle", "open Notes, center"],
    ["bring the Paint Shed up on the right hand side", "open Paint Shed, right"],
    ["maximize", "fill"],
  ] as const) assert.equal(read(words), steps, words);
});

test("the window in front goes into the Dock, and an app behind it is hidden", () => {
  assert.equal(read("All right, go ahead and minimize Paint Shed for now.", "Paint Shed"), "minimize");
  assert.equal(read("Minimize it"), "minimize");
  assert.equal(read("In fact, let's minimize Notes and let's bring Safari to being full screen.", "Safari"), "hide Notes, open Safari, fullscreen");
  assert.equal(read("minimize Safari and Paint Shed", "Safari"), "minimize, hide Paint Shed");
});

test("an app is closed by its name, also by one that was misheard, and a page is its tab", () => {
  const open = ["Safari", "Notes", "Paint Shed", "Chess"], page = { names: ["youtube"], close: [{ kind: "menu", target: "com.apple.Safari", control: "File → Close Tab" }] as Step[] };
  known.set("chess", "Chess");
  for (const [words, steps] of [
    ["Okay, now close Chess", "quit Chess, its window"],
    ["close chest", "quit Chess, its window"],
    ["Open chesss and put it on the left half", "open Chess, left"],
    ["minimize chest", "hide Chess"],
    ["put chest on the left half of the screen", "open Chess, left"],
    ["quit Chess", "quit Chess"],
    ["close the Paint Shed window", "open Paint Shed, close"],
    ["Close Safari and Notes", "quit Safari, its window, quit Notes, its window"],
    ["bring up Notes and close it", "open Notes, quit Notes, its window"],
    ["close this window, please", "close"],
    ["close YouTube", "menu com.apple.Safari"],
    ["close the YouTube tab and put Notes on the right", "menu com.apple.Safari, open Notes, right"],
  ] as const) assert.equal(read(words, "Safari", { open, page }), steps, words);
  // Words of their own, an app that is not open, all windows of an app, and things in a window.
  for (const words of ["close note", "close axel", "close the Safari windows", "close the chest", "close it", "close this tab", "close the recipe", "shut down the computer"]) {
    assert.equal(read(words, "Safari", { open, page }), undefined, words);
  }
  known.delete("chess");
});

test("other words are not about windows, and go on to be read as before", () => {
  for (const words of ["Open Safari", "open Safari and Notes", "make it bigger", "move it to the left", "put the numbers on the left", "put my notes on the right side",
    "turn it to the right", "make the text bigger", "make the picture the full width of the page", "make it the left half and paint it blue", "hide the sidebar",
    "notes on the left are wrong", "move the meeting to the right", "put a table on the left half of the page"]) {
    assert.equal(read(words), undefined, words);
  }
  // A sentence of its own is carried out, and the others go on without it.
  assert.equal(read("I want the roof to be steeper. And make Paint Shed the full width of the screen."), "open Paint Shed, fill | I want the roof to be steeper.");
  assert.equal(read("Write a poem about boats. Then make it full screen."), undefined);
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" }, allowAllApps: true });
const editor = { id: "com.apple.TextEdit", name: "TextEdit", active: true };
const noul = (answers: Record<string, number>): AskJev => async (_state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) =>
  [id, question.type === "noul" ? { noul: answers[id] ?? 0 } : { choice: "none" in question.criteria ? "none" : "think", confidence: 0.95, probabilities: {} }]));
async function ask(words: string, mac: MacState, answers: Record<string, number> = {}, plan?: () => Promise<unknown>, history: { role: "user" | "assistant"; text: string }[] = []) {
  const early: Step[] = [];
  const answer = await resolveMasterRequest(words, settings, history, { jev: noul(answers), rank: async () => undefined, plan: (plan ?? (() => assert.fail("asked the planning model"))) as never },
    undefined, undefined, [editor], editor.id, undefined, step => { early.push(step); }, [], undefined, undefined, { front: "TextEdit", named: ["Notes"], ...mac });
  return { ...answer, early };
}

test("a window command leaves the work in progress alone, and so does a remark", async () => {
  const unfinished = { request: "Fill in the travel form", app: editor.id };
  const moved = await ask("make Notes the right half of the screen", { unfinished });
  assert.deepEqual([moved.aside, told(moved.steps!)], [true, "open Notes, right"]);
  const mute = await ask("mute the sound", { unfinished });
  assert.deepEqual([mute.aside, mute.steps?.map(step => step.kind)], [true, ["volume"]]);
  assert.deepEqual(await ask("oh, that is lovely", { unfinished }, { remark: 0.8, follows: 0.8 }), { aside: true, early: [] });
  // Words for the work are added to it, and the same command without work in progress is an ordinary request.
  const added = await ask("with a window seat", { unfinished }, { remark: 0.2, follows: 0.9 });
  assert.deepEqual([added.aside, added.continuing, added.steps?.[0].target], [undefined, true, editor.id]);
  assert.equal((await ask("mute the sound", {})).aside, undefined);
});

test("the app hears how words said during another request stand to it", async () => {
  const apps = [editor, { id: "com.apple.Safari", name: "Safari", active: false, browser: true }];
  const during = async (words: string, app: string, answers: Record<string, number>, plan?: () => Promise<unknown>) => {
    const unfinished: MacState["unfinished"] = { request: "Write a story about a lighthouse", app };
    return besideWork(await ask(words, { unfinished }, answers, plan), unfinished, apps);
  };
  // Quick steps are done beside the work, a page only when the work is in no browser, and what closes the app of the work is not.
  const page = async () => ({ steps: [{ kind: "search", query: "bakery opening times" }] });
  assert.deepEqual(await during("get me the bakery opening times", editor.id, { follows: 0.1, wanted: 0.9 }, page), { leans: 0.1, wanted: true, aside: true });
  assert.deepEqual(await during("get me the bakery opening times", "com.apple.Safari", { follows: 0.1, wanted: 0.4 }, page), { leans: 0.1, wanted: false });
  const work = { request: "Write a story about a lighthouse", app: editor.id };
  assert.equal(besideWork({ steps: [{ kind: "quit", target: "TextEdit" }] }, work, apps).aside, undefined);
  assert.equal(besideWork({ steps: [{ kind: "quit", target: "Notes" }] }, work, apps).aside, true);
  assert.equal(besideWork({ steps: [{ kind: "window", target: "front", value: "close" }] }, work, apps, "TextEdit").aside, undefined);
  assert.equal(besideWork({ steps: [{ kind: "window", target: "front", value: "close" }] }, work, apps, "Safari").aside, true);
  assert.equal(besideWork({ steps: [{ kind: "open", target: "TextEdit" }, { kind: "window", target: "front", value: "close" }] }, work, apps, "Safari").aside, undefined);
  assert.equal(besideWork({ steps: [{ kind: "menu", target: "com.apple.Safari", control: "File → Close Tab" }] }, work, apps, "Safari").aside, true);
  // Work of its own takes the place of the one before it.
  const write = async () => ({ steps: [{ kind: "operate", target: editor.id, goal: "Write a poem" }] });
  assert.deepEqual(await during("put a poem on the page", editor.id, { follows: 0.1, wanted: 0.9 }, write), { leans: 0.1, wanted: true });
  assert.deepEqual(besideWork({ steps: [{ kind: "open", target: "Notes" }] }, undefined, apps), {});
});

test("a comma the recognizer writes out is no word of the request", async () => {
  const answer = await ask("Okay, go ahead and minimize TextEdit comma, and let's bring the Paint Shed up on the right hand side comma.", { named: ["Paint Shed"] });
  assert.equal(told(answer.steps!), "minimize, open Paint Shed, right");
});

test("an app made for another one does not go by the other's name", async () => {
  const mac = { systemApps: [{ id: "com.apple.Safari", name: "Safari" }], named: ["Safari", "Garden Keys for Safari"] };
  assert.equal(told((await ask("Put Safari on the right half", mac)).steps!), "open Safari, right");
  assert.equal(told((await ask("Put Garden Keys for Safari on the right half", mac)).steps!), "open Garden Keys for Safari, right");
});

test("a remark after finished work starts nothing", async () => {
  const history = [{ role: "user" as const, text: "Write a poem about boats" }, { role: "assistant" as const, text: "The poem is written." }];
  assert.deepEqual(await ask("look at that, so quick", {}, { remark: 0.9 }, undefined, history), { aside: true, early: [] });
});

test("what a request before closed is known by its answer, and one more goes with a few words", () => {
  for (const [earlier, outcome, closed] of [
    ["Close this window", "Closed the Notes window.", "window"],
    ["close Notes", "Closed one Notes window. 2 more are open.", "window"],
    ["Close this document without saving", "Worked in com.apple.Notes.\nDone in this app: press · Delete\nClosed the document without saving.", "window"],
    ["Don't save it", "Closed “Untitled 2”.", "window"],
    ["Quit Chess", "Quit Chess.", "app"],
    ["Quit Paint Shed", "Paint Shed is closed.", "app"],
    ["When does the shop close?", "The shop is closed.", undefined],
    ["Close this window", "Notes asks: Do you want to keep this new note? Delete, Cancel, Save", undefined],
    ["Close this window", "Notes has not closed the window yet. It may be asking whether to save. What should I answer?", undefined],
  ] as const) assert.equal(closedLast(earlier, outcome), closed, outcome);
  for (const words of ["And this one too", "and the next one", "the one behind it as well, please", "again", "Okay, now this window"]) {
    assert.equal(read(words, "Notes", { closed: "window" }), "close", words);
    assert.equal(read(words, "Notes", { closed: "app" }), "quit Notes", words);
    assert.equal(read(words, "Notes"), undefined, words);
  }
  for (const words of ["and this one?", "the other two as well", "bring it back", "this one is better", "another one"]) assert.equal(read(words, "Notes", { closed: "window" }), undefined, words);
});

test("a few words after a question answer it, and the menus of the app do not get them", async () => {
  const box = "Paint Shed asks: Do you want to keep this new drawing “Boats”? Delete, Cancel, Save";
  for (const words of ["No", "no, thanks", "Don't save it", "Save it.", "delete it", "Cancel", "yes please", "okay", "Keep the changes", "without saving", "leave it as it is"]) {
    assert.equal(answersLast(words, box), true, words);
  }
  for (const words of ["save it as boats", "no, open Notes instead", "thanks", "this one too", "delete the second line", "what is in it?"]) assert.equal(answersLast(words, box), false, words);
  // What was offered counts after its own question alone. A question that Bob only quotes is none.
  assert.equal(answersLast("keep both", "Finder asks: Do you want to replace it? Keep Both, Stop, Replace"), true);
  assert.equal(answersLast("replace it", box), false);
  assert.equal(answersLast("Cancel", "Paint Shed asks: There are unsaved changes. Save them first?"), true);
  for (const told of ["Closed the Notes window.", "Dana wrote: “Shall we meet on Monday?”"]) assert.equal(answersLast("yes", told), false, told);
  const history = [{ role: "user" as const, text: "Close this window" }, { role: "assistant" as const, text: "TextEdit asks: Do you want to keep this new document? Delete, Cancel, Save" }];
  const menu = ["File → Revert To → No Document", "File → Save", "Edit → Delete"];
  const plan = (words: string, last: string | undefined, mac: object = {}, told = history) => resolveMasterRequest(words, settings, told, { plan: async () => ({ reply: "asked the model" }), rank: async () => undefined }, undefined, undefined,
    [editor], last, undefined, undefined, [], undefined, menu, { front: "TextEdit", ...mac });
  for (const words of ["No", "Save", "Delete it"]) {
    const goal = "Close this window\nThe person then said: " + words;
    assert.deepEqual(await plan(words, editor.id), { request: goal, steps: [{ kind: "operate", target: editor.id, goal, answered: true }] }, words);
    // While they are still being said, more can follow.
    assert.deepEqual(await plan(words, editor.id, { rules: true }), {}, words);
  }
  // An app that quits asks about one document after the other. What was said to the one before belongs to the request as well.
  const more = [{ role: "user" as const, text: "Quit TextEdit" }, { ...history[1]! }, { role: "user" as const, text: "Don't save it" }, { ...history[1]! }], all = "Quit TextEdit\nThe person then said: Don't save it\nThe person then said: No";
  assert.equal((await plan("No", editor.id, {}, more)).request, all);
  assert.equal((await plan("No", editor.id, {}, [{ role: "user", text: "Quit TextEdit" }, { role: "assistant", text: "Done." }, ...more.slice(2)])).request, "Don't save it\nThe person then said: No");
  // With no question open, or in another app, they are the commands they name.
  assert.deepEqual((await plan("Delete it", editor.id, {}, [])).steps, [{ kind: "menu", target: editor.id, control: "Edit → Delete" }]);
  assert.deepEqual((await plan("Delete it", "org.test.Other")).steps, [{ kind: "menu", target: editor.id, control: "Edit → Delete" }]);
});

test("whether to save, said with the closing, is no command of its own", () => {
  const open = ["Safari", "Notes", "Paint Shed"];
  for (const [words, steps] of [
    ["Close this window without saving", "close"],
    ["close this window and don't save it", "close"],
    ["Close this window. Don't save it, please.", "close"],
    ["Quit Paint Shed without saving the changes", "quit Paint Shed"],
    ["Quit Paint Shed and save it", "quit Paint Shed"],
    ["please quit Notes and discard all of the changes", "quit Notes"],
    ["Close Notes, but don't keep any of my changes", "quit Notes, its window"],
    ["open Notes and quit it without saving", "open Notes, quit Notes"],
  ] as const) assert.equal(read(words, "Paint Shed", { open }), steps, words);
  // Without anything to close, saving is work in the window.
  for (const words of ["maximize this window and save it", "save it", "save this and close it as boats", "write a note without saving"]) assert.notEqual(read(words, "Paint Shed", { open })?.includes("close"), true, words);
});

test("a bare cancel with nothing to call off touches no window", async () => {
  const said = async (words: string, told: string, mac: object = {}) => (await resolveMasterRequest(words, settings, [{ role: "user", text: "Quit Chess" }, { role: "assistant", text: told }],
    { plan: async () => ({ reply: "asked the model" }), rank: async () => undefined, jev: async () => { throw new Error("asked Jev"); } }, undefined, undefined, [editor], editor.id, undefined, undefined, [], undefined, undefined, { front: "TextEdit", ...mac })).reply;
  const left = "Okay.", who = "Two people are called Dana: Dana Levi and Dana Shore. Who is it for?";
  for (const [words, told] of [["Cancel", "Chess is not open."], ["okay, stop.", "Done."], ["never mind", who], ["cancel that", who]] as const) assert.equal(await said(words, told), left, words);
  // Work that runs, a button the app offered, and what may be a wish to undo something are not for this rule.
  await assert.rejects(said("Cancel", "Done.", { unfinished: { request: "Write a note", app: editor.id } }), /asked Jev/);
  for (const [words, told] of [["Cancel", "TextEdit asks: Do you want to keep this new document? Delete, Cancel, Save"], ["Cancel", "TextEdit asks: Save it first?"], ["cancel that", "Done."], ["stop the music", "Done."]] as const) assert.notEqual(await said(words, told), left, words);
});

test("whether to save is no order once the window is gone, and an answer while the app still asks", async () => {
  const after = (words: string, outcome: string, late: number) => ask(words, {}, { late, follows: 0.9 }, undefined, [{ role: "user", text: "Close this window" }, { role: "assistant", text: outcome }]);
  assert.deepEqual(await after("Don't save it", "Closed the TextEdit window.", 0.9), { reply: "It is closed already.", early: [] });
  const goes = async (words: string, outcome: string, late: number) => (await after(words, outcome, late)).steps;
  assert.deepEqual(await goes("Don't save it", "TextEdit asks: Do you want to keep this new document? Delete, Cancel, Save", 0.9),
    [{ kind: "operate", target: editor.id, goal: "Close this window\nThe person then said: Don't save it", answered: true }]);
  assert.equal((await goes("save the next one as boats", "Closed the TextEdit window.", 0.4))?.[0]?.kind, "operate");
  // Said once more, it still has what was closed before it.
  const told = [{ role: "user" as const, text: "Close this window" }, { role: "assistant" as const, text: "Closed the TextEdit window." },
    ...["No", "Don't save it"].flatMap(text => [{ role: "user" as const, text }, { role: "assistant" as const, text: "It is closed already." }])];
  assert.deepEqual(await ask("without saving", {}, { late: 0.9, follows: 0.9 }, undefined, told), { reply: "It is closed already.", early: [] });
  assert.deepEqual((await ask("and this one too", {}, {}, undefined, told)).steps, [{ kind: "window", target: "front", value: "close" }]);
});

test("the window command in a longer request starts at once and the rest is planned", async () => {
  const answer = await ask("Add a line about the harbour. And make Notes the full width of the display.", {}, {},
    async () => ({ steps: [{ kind: "operate", target: editor.id, goal: "Add a line about the harbour." }] }));
  assert.equal(told(answer.early), "open Notes, fill");
  assert.equal(told(answer.steps!), "open Notes, fill, operate " + editor.id);
  assert.equal(answer.aside, undefined);
});

test("the planning model's window step carries the name the person said for a window that goes away", async () => {
  const planned = async (words: string) => told((await ask(words, {}, {}, async () => ({ steps: [{ kind: "operate", target: editor.id, goal: "x" }, { kind: "window", target: "front", value: "close" }] }))).steps!);
  assert.equal(await planned("get rid of the ads and close chest for good"), "operate " + editor.id + ", close “chest”");
  assert.equal(await planned("get rid of the ads and close the recipe"), "operate " + editor.id + ", close");
});
