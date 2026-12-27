import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveDataDirectory } from "../src/data-directory.js";
import { masterSettingsSchema, masterStepsSchema } from "../src/bob-master/core.js";
import { learnFlow } from "../src/bob-master/flows.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { forgetLearned, learnedPlaces } from "../src/bob-master/learned.js";
import { commandIn, menuLines } from "../src/bob-master/menus.js";
import { learnPlace, learnPlaces, listPlaces, notesFor, placesRoot, readPlace, savePlace, unfit, workSchema, type Work } from "../src/bob-master/places.js";
import { keepRooms } from "../src/bob-master/rooms.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, allowAllApps: true });
const shed = "com.example.paint-shed", at = "2026-12-01T10:00:00.000Z";
const note = (id: string, text: string) => ({ id, text, at });
const forget = () => { for (const place of listPlaces()) savePlace({ ...place, notes: [] }); };
type Plan = NonNullable<Parameters<typeof learnPlace>[3]>;
// The planning model as a script: it gives `answer` and keeps what it was asked.
function model(answer: unknown) {
  const asked: string[] = [];
  return { asked, plan: (async (_config, prompt) => { asked.push(prompt); return answer; }) as Plan };
}
const unasked = (async () => assert.fail("the planning model was asked")) as Plan;
const told = (prompt: string) => JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));

// Bob looked for the theme in the wrong menu first. The page it had open is the person's, and so is the name it typed.
const said = "In Paint Shed, make the theme dark and call the page Harbour for Dana";
const work = (more: object = {}): Work => workSchema.parse({ place: shed, name: "Paint Shed", goal: said, done: true, looks: 5, tried: [
  { kind: "press", role: "AXMenuItem", label: "View → Colours", changed: false, problem: "It is greyed out." },
  { kind: "press", role: "AXMenuItem", label: "Paint Shed → Settings…", changed: true, brought: [{ role: "AXButton", label: "Look" }, { role: "AXButton", label: "Sync" }] },
  { kind: "press", role: "AXButton", label: "Look", changed: true, brought: [{ role: "AXPopUpButton", label: "Theme" }, { role: "AXLink", label: "The long letter Dana Levi wrote about the harbour" }] },
  { kind: "select", role: "AXRow", label: "Letter to Dana Levi", changed: true },
  { kind: "set", role: "AXTextField", label: "Title", typed: "Harbour", changed: true },
], ...more });

test("what Bob finds out about a place stays on this Mac, encrypted, one file for each place", () => {
  forget();
  assert.ok(placesRoot.startsWith(resolveDataDirectory()));
  assert.ok(!placesRoot.startsWith(fileURLToPath(new URL("..", import.meta.url))));
  savePlace({ place: shed, name: "Paint Shed", notes: [note("a", "The theme is in Settings under Look.")] });
  savePlace({ place: "www.Boats.example", name: "boats.example", notes: [note("b", "Return does nothing in the search field: press Look.")] });
  assert.deepEqual(listPlaces().map(({ place, name }) => [place, name]), [["boats.example", "boats.example"], [shed, "Paint Shed"]]);
  // A website is one place with and without "www".
  assert.equal(readPlace("boats.example")!.notes[0].id, "b");
  for (const file of readdirSync(placesRoot)) {
    assert.match(file, /^[\da-f]{32}\.enc$/);
    assert.doesNotMatch(readFileSync(join(placesRoot, file), "utf8"), /theme|Settings|Return|boats|paint/i);
  }
  // A place Bob knows nothing of any more leaves no file.
  forget();
  assert.deepEqual([listPlaces(), readPlace(shed), notesFor(shed, "Make it dark")], [[], undefined, []]);
});

test("the planning model notes what a run showed, and hears nothing of what was typed or listed there", async () => {
  forget();
  const { asked, plan } = model({ notes: [{ text: "The theme is in Settings under Look, not in the View menu.", by: [0, 2] }], gone: [] });
  assert.deepEqual(await learnPlace(work(), said, settings, plan), { noted: ["The theme is in Settings under Look, not in the View menu."], refused: [] });
  assert.equal(asked.length, 1);
  assert.deepEqual(told(asked[0]).did, [
    { number: 0, press: "View → Colours", failed: "It is greyed out." },
    { number: 1, press: "Paint Shed → Settings…", brought: ["Look", "Sync"] },
    // A long link is a result or somebody's text, and the entry of a list is the person's.
    { number: 2, press: "Look", brought: ["Theme"] },
    { number: 3, select: "an entry of the window" },
    { number: 4, set: "Title" },
  ]);
  assert.deepEqual(readPlace(shed)!.notes.map(({ text }) => text), ["The theme is in Settings under Look, not in the View menu."]);
  // The next run hears what is known. What it shows to be wrong goes, and the same in other words is not noted twice.
  const [{ id }] = readPlace(shed)!.notes, second = model({ notes: [{ text: "In Settings, Look holds the theme.", by: [2] }, { text: "Look, in Settings, holds the theme.", by: [2] }, { text: "Sync is a page of its own.", by: [1] }], gone: [id] });
  await learnPlace(work(), said, settings, second.plan);
  assert.deepEqual(told(second.asked[0]).known, [{ id, text: "The theme is in Settings under Look, not in the View menu." }]);
  assert.deepEqual(readPlace(shed)!.notes.map(({ text }) => text), ["In Settings, Look holds the theme.", "Sync is a page of its own."]);
  // In a window that Bob only sees, the moves are told without their places and without what they typed.
  const moves = [{ kind: "moves", label: "click Quality tab at 340, 210; fill Layer height at 500, 300 with “0.12”; type “For Dana”; keys return (enter it)", changed: true, brought: [{ label: "Unsaved changes" }] },
    { kind: "moves", label: "click Save at 20, 30", changed: false }];
  const seen = model({ notes: [{ text: "The layer height is in the Quality tab.", by: [0] }, { text: "Type For Dana in the box.", by: [0] }] });
  assert.deepEqual((await learnPlace(work({ tried: moves }), "Set the layer height", settings, seen.plan)).noted, ["The layer height is in the Quality tab."]);
  assert.deepEqual(told(seen.asked[0]).did[0], { number: 0, moves: "click Quality tab; fill Layer height (a value); type (a text); keys return (enter it)", brought: ["Unsaved changes"] });
  forget();
});

test("a run that went straight to its goal teaches nothing, and no model is asked", async () => {
  forget();
  const straight = work({ looks: 2, tried: [{ kind: "press", role: "AXButton", label: "New Page", changed: true }] });
  assert.deepEqual(await learnPlace(straight, said, settings, unasked), { noted: [], refused: [] });
  assert.deepEqual(await learnPlace(work({ tried: [] }), said, settings, unasked), { noted: [], refused: [] });
  assert.deepEqual(await learnPlace(work(), said, masterSettingsSchema.parse({}), unasked), { noted: [], refused: [] });
  // One that failed in few steps shows what does not work.
  const failed = model({ notes: [{ text: "New Page needs an open book first.", by: [0] }] });
  assert.deepEqual((await learnPlace(work({ looks: 1, done: false, tried: [{ kind: "press", role: "AXButton", label: "New Page", changed: false }] }), said, settings, failed.plan)).noted, ["New Page needs an open book first."]);
  forget();
});

test("a note holds nothing of the person and names what Bob used", () => {
  const run = work(), reason = (text: string, by = [2]) => unfit({ text, by }, run, "Do it like the one for Robin at 9");
  for (const good of ["The theme is in Settings under Look.", "Look holds the theme, and Sync does not.", "Settings has no PDF export in Look."]) assert.equal(reason(good), undefined, good);
  assert.match(reason("The page is opened with a double click.")!, /names nothing Bob used/);
  assert.match(reason("The theme is in Settings under Look.", [9])!, /names nothing Bob used/);
  assert.match(reason("Look has the page Harbour on top.")!, /typed/);
  for (const theirs of ["Look shows what Dana wrote.", "Look is where Robin is.", "Look opens at 9."]) assert.match(reason(theirs)!, /is a word of the request/, theirs);
});

test("a name that a window showed is found by its meaning, and a note without an answer is not kept", async () => {
  forget();
  const withJev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), asked: string[] = [];
  // The row of a chat can be a button like the app's own.
  const chats = work({ tried: [{ kind: "press", role: "AXButton", label: "Dana Levi", changed: true }, { kind: "press", role: "AXButton", label: "Look", changed: true }] });
  const notes = [{ text: "Press Dana Levi to open the chat.", by: [0] }, { text: "Look holds the theme.", by: [1] }, { text: "Look is beside the chat list.", by: [1] }];
  const judge = (async (_config, _question, evidence) => { const { place, note } = JSON.parse(evidence); asked.push(place); return note.includes("Dana") ? false : note.includes("beside") ? undefined : true; }) as Parameters<typeof learnPlace>[5];
  const { noted, refused } = await learnPlace(chats, "Write to Dana", withJev, model({ notes }).plan, undefined, judge);
  assert.deepEqual([noted, refused.length, asked], [["Look holds the theme."], 2, Array(6).fill("Paint Shed")]);
  assert.match(refused[0]!, /something of one person/);
  forget();
});

test("a note about how things stood at one moment is not kept", async () => {
  forget();
  const withJev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const notes = [{ text: "Look is greyed out.", by: [2] }, { text: "Look is greyed out until a page is open.", by: [2] }];
  const judge = (async (_config, question, evidence) => !/on any other day/.test(question.toString() + JSON.stringify(question)) || JSON.parse(evidence).note.includes("until")) as Parameters<typeof learnPlace>[5];
  const { noted, refused } = await learnPlace(work(), said, withJev, model({ notes }).plan, undefined, judge);
  assert.deepEqual([noted, refused], [["Look is greyed out until a page is open."], ["Look is greyed out. (It was so at that moment only.)"]]);
  forget();
});

test("a place keeps its newest forty notes, and a decision gets the twelve closest to the goal", async () => {
  forget();
  const many = Array.from({ length: 40 }, (_, n) => note("n" + n, "The tool number " + n + " is in the drawer called " + "abcdefghijklmnopqrstuvwxyz"[n % 26] + n + "."));
  savePlace({ place: shed, name: "Paint Shed", notes: [...many.slice(0, 39), note("theme", "The theme is in Settings under Look.")] });
  const given = notesFor(shed, "Make the theme dark");
  assert.equal(given.length, 12);
  assert.equal(given[0], "The theme is in Settings under Look.");
  await learnPlace(work(), said, settings, model({ notes: [{ text: "Sync is in Settings beside Look.", by: [1] }] }).plan);
  const kept = readPlace(shed)!.notes;
  assert.deepEqual([kept.length, kept[0].text, kept.some(({ id }) => id === "theme")], [40, "Sync is in Settings beside Look.", false]);
  forget();
});

test("the person reads what Bob noted, and a place that could not be noted says why", async () => {
  forget();
  const other = work({ place: "boats.example", name: "boats.example" });
  const plan = (async (_config, prompt) => {
    if (told(prompt).place === "boats.example") throw new Error("The model is busy.");
    return { notes: [{ text: "The theme is in Settings under Look.", by: [2] }, { text: "Sync is in Settings beside Look.", by: [1] }] };
  }) as Plan;
  assert.equal(await learnPlaces([work(), other], said, settings, plan),
    "Learned about Paint Shed: The theme is in Settings under Look. Sync is in Settings beside Look. Could not note how boats.example works: The model is busy.");
  assert.equal(await learnPlaces([work()], said, settings, model({ notes: [] }).plan), undefined);
  forget();
});

const window = (more: object = {}) => interactionSchema.parse({ target: shed, appName: "Paint Shed", goal: "Make the theme dark", plannerKey: plannerKey(settings), history: [], completed: [],
  controls: [{ role: "AXMenuBarItem", label: "File", actions: ["inspectMenu"] }, { role: "AXButton", label: "New Page", actions: ["press"] }], ...more });

test("a decision in an app or on a website comes with what Bob noted there", async () => {
  forget();
  savePlace({ place: shed, name: "Paint Shed", notes: [note("a", "The theme is in Settings under Look.")] });
  savePlace({ place: "boats.example", name: "boats.example", notes: [note("b", "Return does nothing in the search field: press Look.")] });
  const press = { kind: "press", index: 1, label: "New Page", irreversible: false };
  const ask = async (more: object, answer: object = press) => {
    const { asked, plan } = model(answer);
    await decideInteraction(settings, window(more), plan);
    return asked[0];
  };
  const inApp = await ask({});
  assert.match(inApp, /`notes` is what Bob found out here on earlier jobs/);
  assert.match(inApp, /"notes":\["The theme is in Settings under Look\."\]/);
  // On a page the notes are the website's, and a place without any is not told about them.
  assert.match(await ask({ target: "com.apple.Safari", site: "www.boats.example" }), /"notes":\["Return does nothing in the search field: press Look\."\]/);
  assert.doesNotMatch(await ask({ target: "com.example.other" }), /`notes`|"notes"/);
  // Without learning they are not used.
  const off = model(press);
  await decideInteraction({ ...settings, learnFlows: false }, window(), off.plan);
  assert.doesNotMatch(off.asked[0]!, /`notes`|"notes"/);
  // So does work in a window that Bob only sees.
  const seen = await ask({ moves: true, bySight: true, image: "aGk=" }, { kind: "act", moves: [{ do: "click", what: "Look", x: 10, y: 10 }] });
  assert.deepEqual(told(seen).notes, ["The theme is in Settings under Look."]);
  forget();
});

test("what Bob learned is listed by app and website, and goes one by one or with its whole place", async () => {
  forget();
  savePlace({ place: "Com.example.paint-shed", name: "Paint Shed", notes: [note("a", "The theme is in Settings under Look."), note("b", "Sync is in Settings beside Look.")] });
  // A job is kept with the app or the website it went through.
  const learn = async (request: string, task: object, answer: object) => assert.ok((await learnFlow(request, masterStepsSchema.parse([{ kind: "operate", goal: request, ...task }]), settings, model(answer).plan)).learned);
  const press = (label: string) => ({ kind: "press", role: "AXButton", label }), named = { said: "Harbour", ask: "Which words name it?" };
  const typed = (label: string) => ({ kind: "set", role: "AXTextField", label, value: "Harbour" });
  await learn("Start a page called Harbour", { target: shed, route: [press("New Page"), typed("Title")] }, { say: "Start a page with a name", values: { name: named } });
  await learn("Look for Harbour on boats.example", { target: "com.apple.Safari", site: "www.boats.example", route: [typed("Search"), press("Go")] }, { say: "Look for a boat", values: { boat: named } });
  const [boats, paint] = learnedPlaces();
  assert.deepEqual([boats!.place, boats!.name, boats!.notes, boats!.flows.map(({ text }) => text)], ["boats.example", "boats.example", [], ["Look for a boat with <boat>"]]);
  assert.deepEqual([paint!.place, paint!.name, paint!.notes.map(({ id }) => id), paint!.flows.map(({ text }) => text)], [shed, "Paint Shed", ["a", "b"], ["Start a page with a name with <name>"]]);
  forgetLearned(shed, "a");
  assert.deepEqual(learnedPlaces()[1]!.notes.map(({ id }) => id), ["b"]);
  forgetLearned(shed, paint!.flows[0]!.id);
  assert.deepEqual([learnedPlaces()[1]!.flows, learnedPlaces()[0]!.flows.length], [[], 1]);
  // Where its controls are stands beside them, panel by panel.
  const format = { role: "AXButton", label: "Format" }, text = { role: "AXRadioButton", label: "Text" };
  keepRooms(shed, "Paint Shed", [{ through: [format, text], holds: [{ role: "AXTextField", label: "Columns" }, { role: "AXButton", label: "Bold" }] }, { through: [format], holds: [text] }]);
  const rooms = learnedPlaces()[1]!.rooms;
  assert.deepEqual(rooms.map(({ text }) => text), ["Format → Text: Columns, Bold", "Format: Text"]);
  forgetLearned(shed, rooms[0]!.id);
  assert.deepEqual([learnedPlaces()[1]!.rooms.map(({ text }) => text), learnedPlaces()[1]!.notes.length], [["Format: Text"], 1]);
  for (const place of [shed, "boats.example"]) forgetLearned(place);
  assert.deepEqual(learnedPlaces(), []);
});

test("every command of the menus is one line for its menu, and goes by its path or by a name of its own", () => {
  const commands = ["File → New", "File → Export → PDF…", "Note → Export As…", "Format → Font → Bold", "View → Zoom In", "Window → Zoom"];
  assert.deepEqual(menuLines(commands), ["File: New; Export → PDF…", "Note: Export As…", "Format: Font → Bold", "View: Zoom In", "Window: Zoom"]);
  for (const name of ["Note → Export As…", "Note: Export As...", "note > export as", "Export As…"]) assert.equal(commandIn(name, commands), "Note → Export As…", name);
  assert.equal(commandIn("Bold", commands), "Format → Font → Bold");
  for (const name of ["Export", "File → Export", "Note → Bold"]) assert.equal(commandIn(name, commands), undefined, name);
  assert.equal(commandIn("Save", ["File → Save", "Page → Save"]), undefined);
  // The name of a command can say what is marked, and that changes. One that says something else is another command.
  const marked = ["File → New Folder", "File → New Folder with “Plan.pdf”", "File → Compress", "File → Compress 5 Items", "View → Show Sidebar", "Window → “Plan.pdf”"];
  for (const [name, command] of [["File → New Folder with Selection", marked[1]], ["New Folder with Selection (3 Items)", marked[1]], ["File → New Folder", marked[0]], ["File → Compress", marked[2]], ["Compress 2 Items", marked[3]],
    ["View → Hide Sidebar", undefined], ["Window → Selection", undefined], ["Compress with Robin's tool", undefined]] as const) assert.equal(commandIn(name, marked), command, name);
  // Where not all have room, a command of a menu itself goes before those of the menus inside it.
  const large = Array.from({ length: 400 }, (_, n) => "Insert → Shapes → Shape number " + n).concat("Insert → Table");
  assert.ok(menuLines(large)[0].length < 6_100 && menuLines(large)[0].endsWith("Table"));
});

test("a command of the menus is chosen at once, and one the app does not have is refused", async () => {
  const commands = ["File → New", "File → Print…", "Paint Shed → Settings…"];
  const { asked, plan } = model({ kind: "command", value: "Paint Shed: Settings…" });
  assert.deepEqual(await decideInteraction(settings, window({ commands }), plan), { kind: "command", value: "Paint Shed → Settings…" });
  assert.match(asked[0], /\{"kind":"command","value":"File → Print…"\} carries one out at once/);
  assert.match(asked[0], /\nThe commands in its menus:\nFile: New; Print…\nPaint Shed: Settings…$/);
  assert.doesNotMatch((await (async () => { const { asked, plan } = model({ kind: "press", index: 1, irreversible: false }); await decideInteraction(settings, window(), plan); return asked; })())[0], /"kind":"command"/);
  // Made up, it is refused with the reason, and so is one that was just tried and did nothing.
  const answers = [{ kind: "command", value: "View → Theme" }, { kind: "command", value: "File → Print…" }, { kind: "command", value: "Paint Shed → Settings…" }], prompts: string[] = [];
  const tried = window({ commands, completed: [{ kind: "press", label: "File → Print…", changed: false, problem: "It is greyed out." }] });
  assert.deepEqual(await decideInteraction(settings, tried, (async (_config, prompt) => { prompts.push(prompt); return answers[prompts.length - 1]; }) as Plan), { kind: "command", value: "Paint Shed → Settings…" });
  assert.match(prompts[1], /was refused: no command of the menus goes by “View → Theme”/);
  assert.match(prompts[2], /was refused: that command was just chosen and did not work/);
});
