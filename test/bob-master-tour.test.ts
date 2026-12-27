import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettingsSchema } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { listPlaces, readPlace, savePlace, workSchema } from "../src/bob-master/places.js";
import { keepRooms, learnRooms, wayOf, waysFrom, wayTo, type Part } from "../src/bob-master/rooms.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" }, allowAllApps: true });
const shed = "com.example.page-shed", name = "Page Shed";
const forget = () => { for (const place of listPlaces()) savePlace({ ...place, notes: [], rooms: [] }); };
const part = (role: string, label: string): Part => ({ role: "AX" + role, label });
const known = (place = shed) => Object.fromEntries((readPlace(place)?.rooms ?? []).map(({ through, holds }) => [wayOf(through), holds.map(({ label }) => label)]));

// The decision model as a script. `shows`: the presses that only open something. `sections`: the names that stand side by side as parts of the window.
const jev = ({ shows = [], sections = [], thing = "" }: { shows?: string[]; sections?: string[]; thing?: string }): AskJev => async (state, questions) => {
  const { control, names = [], command } = JSON.parse(state as string);
  const said: Record<string, string> = { press: shows.includes(control) ? "shows" : "sets", row: names.some((one: string) => sections.includes(one)) ? "sections" : "values", puts: command === thing ? "thing" : "works" };
  return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
    assert.equal(question.type, "choice");
    const choice = said[id] ?? Object.keys((question as { criteria: object }).criteria).find(answer => ["File → New", "Delete"].includes(answer)) ?? "none";
    return [id, { choice, confidence: 1, probabilities: { [choice]: 1 } }];
  }));
};

test("what a press brings into view is kept with the way there, and the next run goes on from it", async () => {
  forget();
  const work = (tried: object[]) => workSchema.parse({ place: shed, name, goal: "two columns", done: true, looks: 3, tried });
  const press = (role: string, label: string, brought: Part[]) => ({ kind: "press", role: "AX" + role, label, changed: true, brought });
  const ask = jev({ shows: ["Format", "Text", "Layout"] });
  // The page count, a file and a button that closes a box are no places to go to, and a press that adds something is no way there.
  await learnRooms([work([
    press("Button", "Format", [part("RadioButton", "Style"), part("RadioButton", "Text"), part("StaticText", "2 pages"), part("Button", "Page 12"), part("Button", "Plan.pdf"), part("Button", "Done")]),
    press("RadioButton", "Text", [part("PopUpButton", "Font")]),
    press("Button", "Add Page", [part("Button", "Colour")]),
  ])], ask);
  assert.deepEqual(known(), { "Format → Text": ["Font"], Format: ["Style", "Text"] });
  await learnRooms([work([press("RadioButton", "Layout", [part("TextField", "Columns")]), press("PopUpButton", "Font", [part("MenuItem", "Serif")])])], ask);
  assert.deepEqual(known()["Layout"], ["Columns"]);
  assert.deepEqual(known()["Format → Text → Font"], ["Serif"]);
  // A long list of choices is whatever the person has there.
  await learnRooms([work([press("PopUpButton", "Font", Array.from({ length: 20 }, (_, index) => part("MenuItem", "Letters by hand " + "abcdefghijklmnopqrst"[index])))])], ask);
  assert.deepEqual(known()["Format → Text → Font"], ["Serif"]);
  forget();
});

test("a way that was not there three times is forgotten", async () => {
  forget();
  keepRooms(shed, name, [{ through: [part("Button", "Format")], holds: [part("TextField", "Columns"), part("Button", "Bold")] }]);
  const gone = (label: string, changed = false) => learnRooms([workSchema.parse({ place: shed, name, goal: "two columns", done: false, looks: 2, tried: [{ kind: "go", role: "AXTextField", label, changed }] })], jev({}));
  await gone("Format → Columns");
  await gone("Format → Bold", true);
  await gone("Format → Columns");
  assert.deepEqual(known(), { Format: ["Columns", "Bold"] });
  await gone("Format → Columns");
  assert.deepEqual(known(), {});
});

test("what is not in view is offered by its name and the way there", () => {
  forget();
  const format = part("Button", "Format"), text = part("RadioButton", "Text"), box = part("MenuItem", "Page Shed → Settings…");
  keepRooms(shed, name, [
    { through: [format], holds: [part("RadioButton", "Style"), text] },
    { through: [format, text], holds: [part("TextField", "Columns"), part("Button", "Bold")] },
    { through: [box], holds: [part("CheckBox", "Check spelling")] },
  ]);
  const ways = (controls?: Part[], commands: string[] = [box.label, "Format → Font → Bold"]) => [...waysFrom(shed, commands, controls).keys()];
  // "Bold" is in the menus as well, and choosing it there needs no way.
  assert.deepEqual(ways([format]), ["Page Shed → Settings… → Check spelling", "Format → Style", "Format → Text", "Format → Text → Columns"]);
  // What is open is listed already, and where nothing in view leads there it cannot be reached.
  assert.deepEqual(ways([format, part("RadioButton", "Style"), text]), ["Page Shed → Settings… → Check spelling", "Format → Text → Columns"]);
  assert.deepEqual(ways([part("Button", "New")], []), []);
  // Before anybody has looked at the window only a command that the menus do not have now is left out.
  assert.deepEqual(ways(undefined, []), ["Format → Style", "Format → Text", "Format → Text → Columns", "Format → Text → Bold"]);
  assert.equal(waysFrom("com.example.other").size, 0);
  // Bob presses a tab at the end. A field and a box to tick only come into view, and so does what is done for good.
  for (const [last, press] of [[text, true], [part("TextField", "Columns"), false], [part("CheckBox", "Check spelling"), false], [part("Button", "Delete Page"), false], [part("Button", "Turn"), true]] as const) {
    assert.deepEqual(wayTo([format, last]), { parts: [format, last], press }, last.label);
  }
  assert.equal(wayTo([format, text], false).press, false);
  forget();
});

test("the planning model names such a place and gets the way there with it", async () => {
  forget();
  keepRooms(shed, name, [{ through: [part("Button", "Format"), part("RadioButton", "Text")], holds: [part("TextField", "Columns"), part("Button", "Turn")] }]);
  const plain = masterSettingsSchema.parse({ planner: settings.planner, allowAllApps: true });
  const decide = async (value: string, more: object = {}, own = plain) => {
    const asked: string[] = [], window = interactionSchema.parse({ target: shed, appName: name, goal: "Set the text in two columns", plannerKey: plannerKey(own), history: [], completed: [], goes: true, commands: ["File → New"],
      controls: [{ ...part("Button", "Format"), actions: ["press"] }], ...more });
    const decided = await decideInteraction(own, window, (async (_config: unknown, prompt: string) => { asked.push(prompt); return { kind: "command", value, irreversible: false }; }) as never);
    return { asked, decided };
  };
  const { asked, decided } = await decide("Format → Text → Columns");
  assert.match(asked[0]!, /controls of the app's other panels, tabs and pages/);
  assert.match(asked[0]!, /\nThe commands in its menus:\nFile: New\nNot in view:\nFormat: Text → Columns; Text → Turn$/);
  assert.deepEqual(decided, { kind: "command", value: "Format → Text → Columns", irreversible: false,
    way: { parts: [part("Button", "Format"), part("RadioButton", "Text"), part("TextField", "Columns")], press: false } });
  // An older app cannot go such a way, and without learning nothing of it is used.
  for (const { asked } of [await decide("File → New", { goes: undefined }), await decide("File → New", {}, { ...plain, learnFlows: false })]) assert.doesNotMatch(asked[0]!, /Not in view|other panels/);
  forget();
});

// A made-up app: a page with a panel of tabs, a settings window with sections, and a question before a page with something in it closes. `changed` is what became of the page in front.
function pageShed(documents = true, closes = true) {
  const presses: string[] = [], pages = [{ own: false, table: false, changed: [] as string[] }];
  // `ruler`: a command turns it on and gets a check mark. The person has the grid on.
  let panel = false, tab = "Style", menu = "", box = "", section = "General", asks = false, ruler = false;
  const page = () => pages.at(-1)!;
  const c = (role: string, label: string, more: object = {}) => ({ ...part(role, label), actions: ["press"], ...more });
  const tabs = () => ["Style", "Text", ...(page().table ? ["Table"] : [])];
  const held: Record<string, () => object[]> = { Style: () => [c("PopUpButton", "Border kind"), c("CheckBox", "Shadow", { state: "0" })], Text: () => [c("TextField", "Columns", { actions: ["set"] })], Table: () => [c("TextField", "Rows", { actions: ["set"] })],
    General: () => [c("CheckBox", "Check spelling", { state: "1" })], Accounts: () => [c("Button", "Add Account…")] };
  // The Mac app lists the menus first, then the other windows, then the one in front and what stands in it.
  const front = (title: string, others: string[]) => [...["File", "Insert"].map(one => ({ ...part("MenuBarItem", one), actions: ["inspectMenu"] })), ...others.map(one => ({ ...part("Window", "Another window → " + one), actions: ["raise"] })), { ...part("Window", title), actions: [] }];
  const show = () => asks ? [...front("Page", []), { ...part("StaticText", "Do you want to keep this page?"), actions: [] }, c("Button", "Delete"), c("Button", "Cancel"), c("Button", "Save")]
    : menu ? [{ ...part("Window", "Page"), actions: [] }, { ...part("Menu", "The open menu"), actions: ["escapeKey"] }, ...["Thin", "Thick"].map(one => c("MenuItem", one))]
    : box ? [...front(section, ["Page"]), ...["General", "Accounts"].map(one => c("Button", "Toolbar → " + one, { group: 7 })), ...held[section]!()]
    : [...front("Page", pages.slice(1).map(() => "Page")), c("Button", "Format"), c("Button", "Print"), c("Button", "Open"), c("Button", "Cameo"), c("Button", "Turn Page"), ...(ruler ? [c("TextField", "Ruler unit", { actions: ["set"] })] : []),
      ...(panel ? [...tabs().map(one => c("RadioButton", one, { group: 3, state: one === tab ? "1" : "0" })), ...held[tab]!()] : [])];
  const press = (label: string) => {
    presses.push(label);
    if (asks) { asks = false; if (label !== "Cancel") { pages.pop(); panel = false; } }
    else if (menu) { page().changed.push(label); menu = ""; }
    else if (label === "File → New") { pages.push({ own: true, table: false, changed: [] }); panel = false; tab = "Style"; }
    else if (label === "Page Shed → Settings…") box = "settings";
    else if (label === "Insert → Table") { page().table = true; page().changed.push("table"); }
    else if (label === "View → Show Ruler") ruler = !ruler;
    else if (box) section = label.split(" → ").at(-1)!;
    else if (label === "Format") panel = !panel;
    else if (tabs().includes(label)) tab = label;
    else if (label === "Border kind") menu = label;
    else page().changed.push(label);
  };
  const close = () => {
    presses.push("close");
    if (asks) asks = false; else if (menu) menu = ""; else if (box) { if (closes) box = ""; } else if (page().own && page().changed.length) asks = true; else if (page().own) { pages.pop(); panel = false; }
  };
  const look = () => {
    const over = Number(!!menu) + Number(!!box) + Number(asks), commands = ["Page Shed → Settings…", ...(documents ? ["File → New", "File → Save…", "Insert → Table"] : []), "File → Print…", "File → Rename…", "View → Show Ruler", "View → Show Grid"];
    const controls = show(), question = controls.findIndex(({ role }) => role === "AXStaticText");
    return { controls, commands, ticked: [...(ruler ? ["View → Show Ruler"] : []), "View → Show Grid"], ...(over ? { over } : {}), ...(page().own ? { ownWindow: true } : {}), ...(asks ? { box: { question, answers: [1, 2, 3].map(next => question + next) } } : {}) };
  };
  return { presses, pages, press, close, look };
}
type App = ReturnType<typeof pageShed>;
async function learn(app: App, ask: AskJev, more: (steps: number) => object = () => ({}), id = crypto.randomUUID()) {
  for (let steps = 0; steps < 200; steps++) {
    const look = app.look(), input = interactionSchema.parse({ target: shed, appName: name, goal: "Learn this app", plannerKey: plannerKey(settings), history: [], completed: [], learns: id, ...look, ...more(steps) });
    const { kind, value, index, reply } = await decideInteraction(settings, input, undefined, undefined, undefined, ask) as { kind: string; value?: string; index?: number; reply?: string };
    if (kind === "done") return reply!;
    if (kind === "close") app.close(); else app.press(kind === "command" ? value! : (look.controls[index!] as Part).label);
  }
  assert.fail("The tour has no end");
}
const opens = { shows: ["Format", "Open", "Cameo", "Page Shed → Settings…", "File → Rename…", "View → Show Ruler", "View → Show Grid"], sections: ["Style", "General"], thing: "Insert → Table" };

test("a command of the menus is chosen only when no box lies over the window", async () => {
  forget();
  // Two boxes, each with a menu of choices. The commands do nothing while one of them is open.
  const boxes: Record<string, string> = { "Format → Layout…": "Page width", "View → Limits…": "Unit" }, over: string[] = [];
  const press = (one: Part) => ({ ...one, actions: ["press"] });
  const app = {
    look: () => ({ commands: Object.keys(boxes), controls: over.length === 2 ? [press(part("MenuItem", "Wide"))] : [press(part(over.length ? "PopUpButton" : "Button", over.length ? boxes[over[0]!]! : "Turn"))], ...(over.length ? { over: over.length } : {}) }),
    press: (label: string) => { assert(!(label in boxes) || !over.length, label + " does nothing now"); over.push(label); },
    close: () => { over.pop(); },
  };
  await learn(app as unknown as App, jev({ shows: Object.keys(boxes) }));
  assert.deepEqual(known(), { "Format → Layout…": ["Page width"], "Format → Layout… → Page width": ["Wide"], "View → Limits…": ["Unit"], "View → Limits… → Unit": ["Wide"] });
  assert.equal(over.length, 0);
  forget();
});

test("a tour ends well where its document was the last window of the app", async () => {
  forget();
  const id = crypto.randomUUID(), look = (controls: object[], more: object = {}) => interactionSchema.parse({ target: shed, appName: name, goal: "Learn this app", plannerKey: plannerKey(settings), history: [], completed: [], learns: id, controls, ...more });
  const step = (input: ReturnType<typeof look>) => decideInteraction(settings, input, undefined, undefined, undefined, jev({}));
  assert.deepEqual(await step(look([{ ...part("Button", "Turn"), actions: ["press"] }], { ownWindow: true })), { kind: "close" });
  assert.deepEqual(await step(look([])), { kind: "done", reply: "I found no tabs, panels or menus to open in Page Shed." });
});

test("a tour goes no deeper than a way can be long, and closes a window to choose a file in at once", async () => {
  forget();
  // One button leads to the next without an end. "Home" opens a window with the person's files.
  let deep = 0, files = false;
  const press = (one: Part) => ({ ...one, actions: ["press"] }), pressed: string[] = [];
  const app = {
    look: () => ({ controls: files ? ["Recent", "Open"].map(one => press(part("Button", one))) : [press(part("Button", "Home")), ...Array.from({ length: deep + 1 }, (_, at) => press(part("Button", "Room " + "abcdefghijkl"[at])))], ...(files ? { over: 1 } : {}) }),
    press: (label: string) => { pressed.push(label); if (label === "Home") files = true; else deep = Math.max(deep, "abcdefghijkl".indexOf(label.at(-1)!) + 1); },
    close: () => { files = false; },
  };
  await learn(app as unknown as App, jev({ shows: ["Home", "Recent", ..."abcdefghijkl"].map(one => one.length > 1 ? one : "Room " + one) }));
  assert.equal(Math.max(...(readPlace(shed)?.rooms ?? []).map(({ through }) => through.length)), 5);
  assert(pressed.includes("Home") && !pressed.includes("Recent") && !known()["Home"], "In the window with the files: " + pressed);
  forget();
});

test("Bob learns an app in a page of its own, keeps what each panel holds and leaves the person's page as it was", async () => {
  forget();
  const app = pageShed(), reply = await learn(app, jev(opens));
  assert.deepEqual(known(), {
    "Format": ["Style", "Text", "Table"], "Format → Style": ["Border kind", "Shadow"], "Format → Style → Border kind": ["Thin", "Thick"], "Format → Text": ["Columns"], "Format → Table": ["Rows"],
    "Page Shed → Settings…": ["Toolbar → General", "Toolbar → Accounts"], "Page Shed → Settings… → Toolbar → General": ["Check spelling"], "Page Shed → Settings… → Toolbar → Accounts": ["Add Account…"],
    "View → Show Ruler": ["Ruler unit"],
  });
  assert.equal(reply, "I know my way around Page Shed now: 14 controls behind 9 tabs, panels, menus and boxes.");
  // The ruler is off again, and the grid was on before.
  assert.deepEqual(app.presses.filter(one => / → (?:Show|Rename)/.test(one)), ["View → Show Ruler", "View → Show Ruler"]);
  // "Open" takes what is chosen in a list, which can be a file of the person's, and "Cameo" turns the camera on.
  assert(!app.presses.some(one => ["Open", "Cameo"].includes(one)), "" + app.presses);
  // Its own page is gone, and nothing was chosen, printed or ticked anywhere.
  assert.deepEqual(app.pages, [{ own: false, table: false, changed: [] }]);
  assert.equal(app.presses.filter(one => one === "Delete").length, 1);
  assert.deepEqual(app.presses.filter(one => ["Print", "File → Print…", "Shadow", "Thin", "Thick", "Turn Page", "Save", "Add Account…"].includes(one)), []);
  // The sections of the settings are gone through while their window is open.
  assert.equal(app.presses.filter(one => one === "Page Shed → Settings…").length, 1);
  // What Bob knew of a panel before gives way to what is there now, and the rest stays.
  keepRooms(shed, name, [{ through: [part("Button", "Format")], holds: [part("Button", "Old button")] }, { through: [part("Button", "Library")], holds: [part("Button", "Shelf")] }]);
  await learn(pageShed(), jev(opens));
  assert.deepEqual([known()["Format"], known()["Library"]], [["Style", "Text", "Table"], ["Shelf"]]);
  forget();
});

test("in an app without documents Bob only opens what surely shows something", async () => {
  forget();
  const app = pageShed(false), sure = jev(opens);
  // The decision model takes "Turn Page" for one that may show something. In a page of its own Bob would try it.
  await learn(app, async (state, questions) => JSON.parse(state as string).control === "Turn Page" ? { press: { choice: "sets", confidence: 0.6, probabilities: { shows: 0.4, sets: 0.6 } } } : sure(state, questions));
  assert.deepEqual(app.pages, [{ own: false, table: false, changed: [] }]);
  assert.deepEqual([app.presses.includes("Turn Page"), app.presses.includes("File → New"), known()["Format → Text"]], [false, false, ["Columns"]]);
  forget();
});

test("once the person takes the mouse Bob closes what it opened and stops", async () => {
  forget();
  const app = pageShed();
  await learn(app, jev(opens), steps => steps > 4 ? { handsOff: true } : {});
  assert.deepEqual(app.pages, [{ own: false, table: false, changed: [] }]);
  assert.ok(app.presses.length <= 7, app.presses.join(", "));
  assert.ok(app.presses.slice(5).every(one => ["close", "Delete"].includes(one)), app.presses.join(", "));
  // What it has seen by then stays.
  assert.ok(known()["Format"]);
  forget();
});

test("a tour that fails is not begun again, and Bob still closes what it opened", async () => {
  forget();
  // The decision model gives no answer the first time that Bob asks how to answer the app.
  const app = pageShed(), id = crypto.randomUUID(), sure = jev(opens);
  let failed = 0;
  const ask: AskJev = async (state, questions) => {
    if (JSON.parse(state as string).words && !failed++) throw new Error("No answer");
    return sure(state, questions);
  };
  await assert.rejects(learn(app, ask, undefined, id), /No answer/);
  assert.equal(app.pages.length, 2, "Bob's page is still open then");
  const before = app.presses.length, reply = await learn(app, ask, () => ({ handsOff: true }), id);
  assert.deepEqual([app.presses.slice(before), app.pages], [["close", "close", "Delete"], [{ own: false, table: false, changed: [] }]]);
  assert.match(reply, /^I know my way around Page Shed now: 14 controls behind 9 tabs/);
  forget();
});

test("where a box does not close the tour ends", async () => {
  forget();
  const app = pageShed(false, false), reply = await learn(app, jev(opens));
  // Bob tries it a few times, and once more at the end.
  assert.deepEqual([app.presses.slice(app.presses.indexOf("Page Shed → Settings…") + 1).filter(one => !one.startsWith("Toolbar → ")), reply], [Array(8).fill("close"),
    "I know my way around Page Shed now: 9 controls behind 6 tabs, panels, menus and boxes."]);
  forget();
});

test("a page that Bob's command did not open is not taken for its own", async () => {
  forget();
  const app = pageShed();
  await learn(app, jev(opens), () => ({ ownWindow: undefined }));
  assert.ok(!app.presses.includes("Insert → Table"), "A table went into a page that may be the person's");
  forget();
});
