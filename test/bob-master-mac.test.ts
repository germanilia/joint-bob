import { masterHistory, masterSessions } from "../src/bob-master/history.js";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { masterSettings, masterSettingsSchema, saveMasterSettings } from "../src/bob-master/core.js";
import { resolveDataDirectory } from "../src/data-directory.js";

type Snapshot = {
  goal: string;
  site?: string;
  controls: { index: number; role?: string; label: string; actions: string[]; state?: string; more?: string; named?: string[] }[];
  completed: { kind: string; label?: string; changed?: boolean; newLabel?: string; problem?: string; offered?: string[]; appeared?: string[]; gone?: string[] }[];
  before?: string[];
  menus?: string[];
};

// What the planning model is told: JSON, and for a window its controls after that, one a line.
function told(prompt: string) {
  const lines = prompt.split("\n").slice(0, -1), start = lines.findIndex(line => line.startsWith("The controls of the window follow"));
  if (start < 0) return JSON.parse(lines.at(-1)!);
  const menus = lines.indexOf("The commands in its menus:"), end = menus < 0 ? lines.length : menus;
  let section = "";
  const controls = lines.slice(start + 1, end).map(line => {
    const [index, role, name, does, state, more] = line.split("|"), label = name!.startsWith("→ ") ? section + " " + name : name!;
    section = label.slice(0, Math.max(0, label.lastIndexOf(" → ")));
    const named = /act\((.*)\)/.exec(does ?? "")?.[1]!.split(", ");
    return { index: Number(index), role: "AX" + role, label, actions: (does ?? "").replace(/act\(.*\)/, "act").split(" "), state: state || undefined, more, named };
  });
  return { ...JSON.parse(lines[start - 1]!), controls, menus: lines.slice(end + 1) };
}

// The moves in a window that only its picture shows, by the place of each part of it.
function moves({ goal, completed }: { goal: string; completed: { moves: string; changed: boolean }[] }, prompt: string) {
  const click = (what: string, x: number, y: number) => ({ do: "click", what, x, y, value: "" }), last = completed.at(-1);
  const act = (...moves: object[]) => ({ kind: "act", moves }), done = { kind: "done", reply: "Verified" };
  if (goal.includes("cut the board")) {
    if (!completed.length) return act({ do: "fill", what: "the depth", x: 200, y: 375, value: "0.2" }, { do: "keys", what: "enter it", value: "return" }, click("Cut the board", 750, 375));
    if (completed.length === 1) {
      assert.deepEqual([last!.changed, last!.moves], [true, "fill the depth at 200, 375 with “0.2”; keys return (enter it); click Cut the board at 750, 375"]);
      return act(click("Cut the board", 750, 375));
    }
    // It has turned grey, so the second click did nothing, and the model gets its place enlarged.
    assert.equal(last!.changed, false);
    assert.match(prompt, /The second picture shows its place, enlarged/);
    return done;
  }
  if (goal.includes("turn the board")) return completed.length ? done : act({ do: "keys", what: "add a shape", value: "shift+a" }, { do: "drag", what: "the board", x: 200, y: 768, toX: 600, toY: 768, value: "" });
  if (goal.includes("round the edges")) {
    if (!completed.length) return act(click("Edges", 450, 375), click("Cut the board", 750, 375));
    // The list lies over the second place now, so that click was left out, and the model hears of it.
    if (completed.length === 1) {
      assert.deepEqual([last!.moves, last!.problem], ["click Edges at 450, 375", "The window looked different there by then, so this was not done: Cut the board."]);
      // What the click brought up is told, and nothing that was there before.
      assert.deepEqual(last!.appeared, ["Round", "Straight"]);
    }
    return completed.length === 1 ? act(click("Round", 750, 330)) : done;
  }
  if (goal.includes("tidy the board")) {
    // The window's words come along, read on the Mac, each after the middle of its place.
    const texts = JSON.parse(prompt.slice(prompt.indexOf("\n{") + 1).split("\n")[0]).texts as string[], [, x, y] = /^(\d+),(\d+) Delete$/.exec(texts.find(text => text.endsWith(" Delete"))!)!;
    assert.ok(texts.some(text => text.endsWith(" Cut the board")), texts.join("; "));
    return act(click("the tidy button", Number(x), Number(y)));
  }
  assert.ok(goal.includes("throw the board away"));
  return act({ ...click("the board", 300, 768), irreversible: true });
}

// What the decision model says of the page that is learned in the scenario "tour": what a press shows, what stands side by side, what a command puts into the page,
// which one makes a new page, how to answer the app's question about it, and whether the page has its two columns.
function judged({ state, questions }: { state: string; questions: Record<string, { type: string; instructions: string; criteria: object }> }) {
  const said: Record<string, string> = { press: /"control":"(?:Format|File → Page Setup…|.*(?:Show \w+|Settings…|Passwords…|Release Notes…))"/.test(state) ? "shows" : "sets", row: state.includes('"Style"') ? "sections" : "values",
    puts: state.includes("Insert → Table") ? "thing" : "sign" };
  return Object.fromEntries(Object.entries(questions).map(([name, { type, instructions, criteria }]) => {
    if (type !== "choice") return [name, { noul: Number(instructions.startsWith("Has everything `goal` asks for been done?") && JSON.parse(state).completed.some((done: { label: string }) => done.label === "Two")) }];
    const choice = said[name] ?? Object.keys(criteria).find(answer => /^File → New Page$|Delete$/.test(answer)) ?? "none";
    return [name, { choice, confidence: 1, probabilities: { [choice]: 1 } }];
  }));
}

// Only the model is scripted. It must find each target in the latest real AX snapshot.
// Whether the letter that was opened has come up as a whole.
const pierLetter = (controls: Snapshot["controls"]) => controls.some(c => c.label === "The pier is done");

function choose({ goal, site, controls, completed, before, menus }: Snapshot) {
  const named = (kind: string, label: string) => ({ kind, label, index: controls.find(c => c.label === label && c.actions.includes(kind))?.index ?? -1 });
  if (goal.includes("from the menus")) {
    // The menus of the app, down to those inside them, without a look into any.
    assert.match(menus!.join("\n"), /^Shapes: Square; More → Dot 1; .*; More → Star…$/m);
    if (goal.includes("a star")) return completed.length ? { kind: "done", reply: "Verified" } : { kind: "command", value: "Shapes → More → Star…" };
    if (!completed.length) return { kind: "command", value: "Shapes: Square" };
    assert.match(completed[0].problem!, /greyed out/);
    return { kind: "blocked", reply: "Nothing is selected to draw a square around." };
  }
  if (goal.includes("in two columns")) {
    if (completed.length) return completed.length > 1 ? { kind: "done", reply: "Verified" } : named("press", "Two");
    // Nothing of it is in view, and the tour showed where it is.
    assert(!controls.some(c => c.label === "Columns"), "The panel is open already");
    const far = menus!.slice(menus!.indexOf("Not in view:") + 1), ways = far.flatMap(line => { const [name, ...rest] = line.split(": "); return rest.join(": ").split("; ").map(way => name + " → " + way); });
    for (const way of ["Format → Text", "Format → Text → Columns", "Format → Text → Indent", "Format → Style → Border kind → Thin", "Format → Table → Rows", "File → Page Setup… → Paper size → A5", "View → Show Ruler → Ruler unit"]) assert(ways.includes(way), way + " is not offered: " + ways);
    assert(!ways.some(way => /Border kind$/.test(way) && !way.includes("Style") || /Cancel|OK/.test(way)), "Offered as well: " + ways);
    return { kind: "command", value: "Format → Text → Columns" };
  }
  if (goal.includes("pack the marked parcels")) {
    if (!completed.length) return { kind: "command", value: "Parcels → Pack Together" };
    assert(controls.some(c => c.label === "Packed [5, 29]"), "Not packed: " + JSON.stringify(completed));
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("to the guest list")) {
    // Everything the form needs is in one list, so it is decided at once.
    if (controls.some(c => ["Dana Levi, vegetarian", "Dana Katz, vegetarian"].includes(c.label))) return { kind: "done", reply: "Verified" };
    if (!completed.length) return { ...named("set", "First name"), value: "Dana", then: [{ ...named("set", "Last name"), value: "Levi" }, named("press", "Vegetarian"), named("press", "Add guest")] };
    // The person took over after the first action. The rest was left for a new look, and Bob is told why.
    if (goal.includes("interrupted")) {
      assert.deepEqual(completed.map(c => c.kind), ["set"]);
      assert.match(before!.at(-1)!, /^The person took over in this window/);
      return { ...named("press", "Vegetarian"), then: [named("press", "Add guest")] };
    }
    // The box took another name while the names were typed. The rest was left for a new look.
    assert.ok(goal.includes("changed"), "A row of actions stopped");
    assert.deepEqual(completed.map(c => c.kind), ["set", "set"]);
    return { ...named("press", "Eats no meat"), then: [named("press", "Add guest")] };
  }
  if (goal.includes("quit and drop the plans")) {
    if (!completed.length) return named("press", controls.find(c => /(?:^|→ )Delete$/.test(c.label))!.label);
    assert(controls.some(c => c.label.endsWith("Do you want to keep “Plan of the month”?")), "The question about the next plan had not come up");
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("drop the plan")) {
    if (!completed.length) return named("press", controls.find(c => /(?:^|→ )Delete$/.test(c.label))!.label);
    assert.equal(completed[0].closedWindow, "Plan of the week");
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("find the parcels")) {
    if (!completed.length) return named("press", "Find");
    assert(!controls.some(c => c.label === "Looking…"), "The window that closed is still listed");
    assert.equal(completed[0].closedWindow, "Find parcels");
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("the letter about the pier")) {
    if (!completed.length) return named("press", "Letter about the pier");
    if (!pierLetter(controls)) return { kind: "blocked", reply: "The letter is empty" };
    assert.deepEqual([completed[0]!.appeared, completed[0]!.gone], [["The pier is done", "Letter about the pier, open"], ["Letter about the pier", "Find letters"]]);
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("open the gate")) return completed.length ? { kind: "blocked", reply: "The work went on" } : named("press", "Open the gate");
  if (goal.includes("open the harbour plan")) {
    if (!completed.length) return named("press", "Harbour plan");
    assert.deepEqual(completed.map(({ label, changed }) => [label, changed]), [["Harbour plan", true]]);
    assert.match(before?.[0] ?? "", /“Harbour plan” there brought up/);
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("the parcel form")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    // Each part goes by the text beside or above it, and the button by its tooltip. The one that asks for a password stays out.
    for (const [role, label] of [["AXTextField", "Street"], ["AXTextField", "Town"], ["AXPopUpButton", "Size"], ["AXCheckBox", "Gift wrap"]]) {
      assert(controls.some(c => c.role === role && c.label === label), "No " + role + " by the name of " + label);
    }
    assert(!controls.some(c => c.role === "AXTextField" && c.label === "Password"));
    assert(!controls.some(c => c.label === "Door code"), "A field that fails to say whether it holds a password was listed");
    return { ...named("set", "Street"), value: "Canal 5", then: [{ ...named("set", "Town"), value: "Delft" }, named("press", "Gift wrap"), named("press", "Add parcel")] };
  }
  if (goal.includes("turn the lamps dark")) {
    if (controls.some(c => c.label === "The lamps are dark")) return { kind: "done", reply: "Verified" };
    assert(!controls.some(c => ["Lamps page", "Sidebar"].includes(c.label) || c.role === "AXSearchField"), "The list of pages was read: " + controls.map(c => c.label));
    return named("press", "Dark");
  }
  if (goal.includes("the note Harbour plans")) {
    if (controls.some(c => c.label === "Three boats")) return { kind: "done", reply: "Verified" };
    const notes = controls.filter(c => c.role === "AXRow");
    assert.deepEqual(notes.map(c => [c.label, c.actions, c.state, c.more]),
      [["Harbour plans", ["select"], undefined, "1 · Monday"], ["Shopping", ["select"], undefined, "2 · Friday"]]);
    assert(!controls.some(c => c.label === "Monday"), "The rest of a row takes a line of its own");
    return named("select", "Harbour plans");
  }
  if (goal.includes("the file Crew names")) {
    if (controls.some(c => c.label === "Opened Crew names")) return { kind: "done", reply: "Verified" };
    const files = controls.filter(c => c.role === "AXRow");
    assert.deepEqual(files.map(c => [c.label, c.actions]), [["Anchor list", ["press", "select"]], ["Crew names", ["press", "select"]]]);
    return named("press", "Crew names");
  }
  if (goal.includes("the file Anchor list")) {
    if (controls.some(c => c.label === "Opened Anchor list")) return { kind: "done", reply: "Verified" };
    const files = controls.filter(c => c.role === "AXRow");
    assert.deepEqual(files.map(c => [c.label, c.actions]), [["Anchor list", ["press"]], ["Crew names", ["press"]]]);
    return named("press", "Anchor list");
  }
  if (goal.includes("the attached file")) {
    const [plan, photo] = ["Harbour plan.docx, 30 KB", "Crew photo.png, 2 MB"], files = controls.filter(c => c.role === "AXRow"), marked = files.find(c => c.label === plan)!.state === "selected";
    if (goal.includes("mark") ? marked : controls.some(c => c.label === "Opened " + photo)) return { kind: "done", reply: "Verified" };
    assert.deepEqual(files.map(c => [c.label, c.actions]), [[plan, marked ? ["press"] : ["press", "select"]], [photo, ["press", "select"]]]);
    assert(controls.some(c => c.role === "AXStaticText" && c.label === "Attached files"), "The heading is no entry");
    return goal.includes("mark") ? named("select", plan) : named("press", photo);
  }
  if (goal.includes("what the list says")) return completed.length ? { kind: "done", reply: "Verified" } : { kind: "collect" };
  if (goal.includes("the folder Sent") || goal.includes("the message from Dana")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    assert.equal(controls.filter(c => c.role === "AXSearchField").length, 1, "The search field that holds itself");
    assert(!controls.some(c => c.role === "AXCell"), "A cell takes a line beside its row");
    const rows = controls.filter(c => c.role === "AXRow");
    if (goal.includes("Sent")) {
      assert.deepEqual(rows.map(c => [c.label, c.more]), [["Inbox", "Inbox, 1 unread"], ["Sent", "Sent, 2 unread"], ["Trash", "Trash, 3 unread"]]);
      return named("select", "Sent");
    }
    assert.deepEqual(rows.map(c => [c.label.length, c.actions]), [[320, ["press", "select"]], [320, ["press", "select"]]]);
    return named("press", rows.find(c => c.label.startsWith("Unread, Dana Levi, Rope and sails, "))!.label);
  }
  if (goal.includes("sort the stones")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    const stones = controls.filter(c => c.role === "AXRow");
    assert(stones.length < 10 && stones[0].label === "Stone 1", stones.length + " rows of a long list, the first is " + stones[0]?.label);
    assert.match(controls.at(-1)!.label, /^Not all entries/);
    return named("press", "Sort stones");
  }
  if (goal.includes("mark Stone 250")) {
    if (completed.length > 1) return { kind: "done", reply: "Verified" };
    return completed.length ? named("select", "Stone 250") : { ...named("scrollDown", "Scroll area of stones"), value: "stone 250" };
  }
  if (goal.includes("take care of the stones")) return completed.length ? { kind: "done", reply: "Verified" } : named("press", controls.find(c => /^(Sort|Delete|Buy) stones$/.test(c.label))!.label);
  if (goal.includes("the first shell")) {
    if (controls.some(c => c.label === "Blue shell, 12 euros")) return { kind: "done", reply: "Verified" };
    assert.deepEqual(completed, [], "The page before was taken for what the press led to");
    return named("press", "Blue shell");
  }
  if (goal.includes("read review 390")) {
    if (controls.some(c => c.label === "Reading review 390")) return { kind: "done", reply: "Verified" };
    if (completed.length) return named("press", "Review 390");
    assert(controls.some(c => c.label === "Review 40") && !controls.some(c => c.label === "Review 390"));
    return { ...named("scrollDown", "More of this page, further down"), value: "Review 390" };
  }
  if (goal.includes("Keel in the sidebar")) {
    if (!completed.length) return { ...named("scrollUp", "Scroll area"), value: "Keel" };
    assert.match(completed.at(-1)!.problem!, /^“Keel” did not show up/);
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("Oars in the sidebar")) {
    if (controls.some(c => c.label === "Now in Oars")) return { kind: "done", reply: "Verified" };
    assert.match(controls.at(-1)!.label, /^Not all entries/);
    if (controls.some(c => c.label === "Oars")) return named("select", "Oars");
    const area = controls.find(c => c.role === "AXScrollArea" && c.actions.includes("scrollDown"));
    return { kind: "scrollDown", index: area!.index };
  }
  if (goal.includes("look into the menu Shapes")) {
    if (completed.length > 1) return { kind: "done", reply: "Verified" };
    if (!completed.length) return { kind: "inspectMenu", label: "Shapes" };
    assert(controls.some(c => c.label === "Colours" && c.actions.includes("inspectMenu")), "The other menus are gone");
    return named("press", "Shapes → Show Grid");
  }
  if (goal.includes("the shopping notes")) {
    // The magnifier in the field is no control of its own: it does what "confirm" does.
    assert.deepEqual(controls.filter(c => c.role === "AXButton" && /search/i.test(c.label)), []);
    if (completed.length) return { kind: "done", reply: "Verified" };
    const field = named("set", "Search");
    return { ...field, value: "Shop", then: [{ kind: "confirm", label: "Search", index: field.index }] };
  }
  // Once the name is in, the one who came up for it is chosen, and that is all.
  if (goal.includes("to the quay")) assert.fail("The planner was asked about an email that has everybody it is for");
  if (goal.includes("from the bakery")) {
    if (completed.length > 1) return { kind: "done", reply: "Verified" };
    const { offered } = completed[0];
    if (goal.includes("Zoe")) {
      assert.deepEqual(offered, []);
      return { kind: "done", reply: "Verified" };
    }
    assert.deepEqual(offered, ["Dana Levi, dana@boats.example", "Dana Katz, dana@bakery.example"]);
    return named("press", "Dana Katz, dana@bakery.example");
  }
  if (goal.includes("to the launch")) {
    const said = goal.split("\nThe person then said: ")[1];
    if (said === "and nobody else") {
      assert.deepEqual(completed, [], "What was done in one window was told of another");
      return { kind: "done", reply: "Verified" };
    }
    assert.deepEqual([completed[0]!.kind, completed[0]!.label, completed[0]!.offered], ["set", "Guests", ["Dana Levi, dana@boats.example", "Dana Katz, dana@bakery.example"]]);
    if (!said) return { kind: "blocked", reply: "Which Dana?" };
    return completed.length > 1 ? { kind: "done", reply: "Verified" } : named("press", "Dana Levi, dana@boats.example");
  }
  if (goal.includes("about the boats")) {
    // All of the text once more, with a line added to it: that takes the place of the old one, where it is still as Bob wrote it.
    const text = (value: string) => ({ ...named("add", "Unlabeled text area"), kind: "set", value });
    if (goal.includes("a raft")) return text("Two boats sail on Monday.\nBring a hat.\nA raft comes too.");
    if (completed.length === 2) return text("Two boats sail on Monday.\nBring a hat.");
    if (completed.length === 3) return { ...named("set", "Subject"), value: "Boats and hats" };
    assert.deepEqual(completed.map(({ label }) => label), ["Subject", "Unlabeled text area", "Unlabeled text area", "Subject"]);
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("find out what is new")) {
    if (controls.some(c => c.label === "Looking…")) return { kind: "wait" };
    // This model takes no notice of what it is told.
    return { kind: "press", index: controls.find(c => c.label === "Look again")!.index };
  }
  if (goal.includes("pick a colour")) {
    if (!completed.length) return { ...named("set", "Colour"), value: "Teal" };
    if (completed.length > 1) return { kind: "done", reply: "Verified" };
    assert.equal(completed[0].changed, false);
    assert.match(completed[0].problem!, /did not take the keyboard focus/);
    return { ...named("set", "Colour code"), value: "Teal" };
  }
  if (goal.includes("scroll the unnamed list")) {
    const area = controls.find(c => c.role === "AXScrollArea" && c.label.startsWith("Scroll area") && c.actions.includes("scrollDown"));
    return completed.length ? { kind: "done", reply: "Verified" }
      : area ? { kind: goal.includes("back") ? "scrollUp" : "scrollDown", index: area.index } : { kind: "blocked", reply: "No scroll area" };
  }
  if (goal.includes("leave after ten") || goal.includes("leave as late as it goes")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    const sliders = controls.filter(c => c.role === "AXSlider"), [dial, volume] = sliders;
    assert.deepEqual(sliders.map(c => c.label), ["Earliest departure", "Volume"]);
    assert.deepEqual([dial.more, volume.more], ["0 to 24", "0 to 100"]);
    if (goal.includes("late")) return { ...named("increment", dial.label), value: "30" };
    assert.deepEqual([dial.state, volume.state], ["6", "30"]);
    return { ...named("increment", dial.label), value: "10:00", then: [{ ...named("decrement", volume.label), value: "12" }] };
  }
  if (goal.includes("stop the clock")) return completed.length ? { kind: "done", reply: "Verified" } : named("press", "Stop");
  if (goal.includes("extend the message")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field?.actions.includes("add")) return { kind: "blocked", reply: "Missing composer" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "add", index: field.index, value: " World" };
  }
  if (goal.includes("write two lines")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field?.actions.includes("add")) return { kind: "blocked", reply: "Missing editor" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "add", index: field.index, value: "First line\nSecond line" };
  }
  if (goal.includes("the log of the trip")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field?.actions.includes("add")) return { kind: "blocked", reply: "Missing editor" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "add", index: field.index, value: Array(6).fill("Wind from the west, two sails up.").join(" ") };
  }
  if (goal.includes("change the tag")) {
    const field = controls.find(c => c.label === "Tag" && c.actions.includes("set"));
    if (!field) return { kind: "blocked", reply: "Missing tag field" };
    return completed.length ? { kind: "done", reply: "Verified" } : { kind: "set", index: field.index, value: "Amber" };
  }
  for (const wood of ["Cedar", "Walnut"]) {
    if (goal.includes(wood + " rooms")) return completed.length ? { kind: "done", reply: "Verified" } : { ...named("set", "Search"), value: wood };
  }
  if (goal.includes("the suggestion Maple Street")) {
    if (completed.length) return completed[0].changed ? { kind: "done", reply: "Verified" } : { kind: "blocked", reply: "The entry took no click" };
    return named("press", "Maple Street");
  }
  if (goal.includes("open the palette")) {
    if (controls.some(c => c.label === "Palette open")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "Palette" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No palette button or it did not open" };
  }
  if (goal.includes("type a message")) {
    const field = controls.find(c => c.label === "Unlabeled text area");
    if (!field) return { kind: "blocked", reply: "Missing composer" };
    if (!completed.length) return { kind: "set", index: field.index, value: "Hello" };
    assert(!field.actions.includes("set"));
    assert(field.actions.includes("returnKey"));
    return { kind: "done", reply: "Verified" };
  }
  if (goal.includes("a short poem about the tide")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    const page = named("set", "Unlabeled text area");
    assert(!controls[page.index].more, "The page still holds another text");
    return { ...page, value: "The tide" };
  }
  if (goal.includes("open a slow editor")) {
    const trigger = controls.find(c => c.label === "Compose here");
    if (!completed.length && trigger) return { kind: "press", index: trigger.index };
    const body = controls.find(c => c.label === "Unlabeled text area" && c.actions.includes("add"));
    if (!body) return { kind: "blocked", reply: "No editor yet" };
    return completed.length === 1 ? { kind: "add", index: body.index, value: "Verified text" } : { kind: "done", reply: "Verified" };
  }
  if (goal.includes("start a draft")) {
    if (controls.some(c => c.label === "Draft opened")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "New draft" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No draft button or no draft" };
  }
  if (goal.includes("the week after this one")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    // Two controls by one name are told apart by their places, however each is written. Of the days that are switched off a few say enough.
    assert.deepEqual(controls.filter(c => /^next week/i.test(c.label)).map(c => c.label.split(" · ").length), [2, 2]);
    assert(controls.filter(c => c.state === "disabled").length <= 8, "Every day that is switched off takes a line");
    return named("press", controls.find(c => /^Next week · .*left/.test(c.label))!.label);
  }
  if (goal.includes("the meeting Crew lunch")) {
    if (controls.some(c => c.label === "In Crew lunch, Harbour")) return { kind: "done", reply: "Verified" };
    const meetings = controls.filter(c => c.named);
    assert.deepEqual(meetings.map(c => [c.label, c.named]), ["Crew lunch, Harbour", "Sail repair"].map(name => [name, ["Open event", "Delete event"]]));
    return { ...named("act", "Crew lunch, Harbour"), value: "Open event" };
  }
  if (goal.includes("accept the Sail repair")) {
    if (controls.some(c => c.label === "Answered")) return { kind: "done", reply: "Verified" };
    if (!completed.length) return named("showMenu", "Sail repair");
    // With a menu open nothing else is listed, and an entry with a menu of its own gives way to what is in there.
    assert.deepEqual(controls.map(c => [c.role, c.label]).slice(1), [["AXMenu", "The open menu"], ["AXMenuItem", "Print…"],
      ["AXMenuItem", "Accept → With a Note…"], ["AXMenuItem", "Accept → Without a Note"], ["AXMenuItem", "Decline → Without a Note"]]);
    return named("press", "Accept → Without a Note");
  }
  if (goal.includes("delete the Sail repair")) return { ...named("act", "Sail repair"), value: "Delete event" };
  if (goal.includes("start a report")) {
    if (controls.some(c => c.label === "Report ready")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "New report" && c.actions.includes("press"));
    if (completed.length) return { kind: "wait" };
    return button ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No report button" };
  }
  if (goal.includes("fill in the remark")) {
    if (completed.length) return { kind: "done", reply: "Verified" };
    // The field lies behind more controls than the list holds. It is offered, and the list has not grown for it.
    assert.equal(controls.length, 200);
    const field = controls.find(c => c.label === "Unlabeled text area" && c.actions.includes("set"));
    return field ? { kind: "set", index: field.index, value: "Late" } : { kind: "blocked", reply: "No field to type in" };
  }
  if (goal.includes("to the basket")) {
    // The model is told the website of the page, and the page's own button is one it can press.
    assert.equal(site, "unfamiliar.example");
    const more = goal.includes("one more");
    if (!more && controls.some(c => c.label === "In the basket: 1")) return { kind: "done", reply: "Verified" };
    const button = controls.find(c => c.label === "Add to basket" && c.actions.includes("press"));
    return button && !completed.length ? { kind: "press", index: button.index } : { kind: "blocked", reply: "No basket button or nothing added" };
  }
  if (goal.includes("Gilman")) {
    // Bob reads the page of a browser: its text follows the browser's own controls. A frame inside the page is left
    // out, and what a field holds is not its name.
    const text = controls.findIndex(c => c.label === "Orchids"), own = controls.findIndex(c => ["Gilman", "Active profile"].includes(c.label));
    assert(own >= 0 && text > own, "The page's text must follow the browser's own controls");
    assert(!controls.some(c => /Embedded text|private field/.test(c.label)));
    const profile = controls.find(c => c.label === "Gilman");
    if (profile) return { kind: "press", index: profile.index };
    if (controls.some(c => c.label === "Active profile")) {
      assert.equal(completed.at(-1)?.newLabel, "Active profile");
      return { kind: "done", reply: "Verified" };
    }
    return { kind: "blocked", reply: "No native profile" };
  }
  if (goal.includes("refresh")) {
    if (controls.some(c => c.label === "Work updated")) return { kind: "done", reply: "Verified" };
    const target = controls.find(c => c.label.includes("Work") && c.label.includes("Refresh"));
    if (target && !completed.length) return { kind: "press", index: target.index };
    return { kind: "blocked", reply: "No matching refresh target or result" };
  }
  if (goal.includes("test the filter") && completed.length === 2) {
    const iris = controls.find(c => c.label === "Iris");
    assert.ok(iris);
    return { kind: "report", outcome: "fail", expected: "Fern", actual: "Iris", evidence: [iris.index] };
  }
  const toggle = goal.includes("enable");
  const filter = goal.includes("filter");
  const done = controls.some(c => toggle ? c.label.startsWith("Compact") && c.state === "1"
    : c.label === (filter ? "Iris" : "Saved"));
  if (done && !goal.includes("test the filter")) return { kind: "done", reply: "Verified" };
  const set = !toggle && !completed.length;
  const kind = set ? "set" : "press";
  const item = controls.find(c => c.actions.includes(kind) && (toggle ? c.label.startsWith("Compact")
    : c.label === (set ? filter ? "Prefix" : "Draft" : filter ? "Filter" : "Save draft")));
  if (!item) return { kind: "blocked", reply: JSON.stringify(controls).slice(0, 1500) };
  return { kind, index: item.index, value: set ? goal.split(" ").at(-1) : undefined };
}

// The workbooks that the browser scenario wrote, and what it kept in Bob's history.
async function checkWorkbooks(stdout: string) {
  const unzip = promisify(execFile);
  const path = (kind: string) => {
    const name = new RegExp("^" + kind + ": (Bob Links [A-F0-9]+\\.xlsx)$", "m").exec(stdout)?.[1];
    assert.ok(name);
    return join(resolveDataDirectory(), name);
  };
  const sheet = async (kind: string, part = "xl/worksheets/sheet1.xml") => (await unzip("/usr/bin/unzip", ["-p", path(kind), part])).stdout;
  assert.match(await sheet("Dates"), /Uploaded.*New film.*53m ago.*Older film.*2mo ago/s);
  assert.match(await sheet("Counts"), /Views.*Sea.*1\.2M.*Forest.*810K/s);
  await unzip("/usr/bin/unzip", ["-t", path("Workbook")]);
  const rows = await sheet("Workbook");
  assert.equal(rows.match(/<row /g)?.length, 11);
  assert.equal(rows.match(/<hyperlink /g)?.length, 10);
  assert.match(rows, /Result 1</);
  assert.match(rows, /Result 10/);
  assert.doesNotMatch(rows, /Result 11|<f>/);
  assert.match(await sheet("Workbook", "xl/worksheets/_rels/sheet1.xml.rels"), /https:\/\/site.example\/item\/10"/);
  const session = masterSessions(Number.MAX_SAFE_INTEGER).find(s => s.request === "Find ten links");
  assert.ok(session);
  assert.equal(masterHistory(session.sessionId)[0].result, "Ten rows");
}

// What the window test goes through, in groups that run side by side. In the last one Bob learns an app, which takes a decision model and a folder of its own for what he learns.
const groups = [
  ["copies", "stream", "form", "flows", "commands", "row", "names", "list", "several", "ways", "clock", "sliders", "week"],
  ["keys", "people", "calendar", "painted", "dictation", "editor", "press", "busy", "field", "after", "sections", "settings", "page", "browser"],
  ["tour"],
];
// How many actions were done at each question to the model. Four actions take one decision and a look at the result. A control that changed takes one more.
const decisions: Record<string, Record<string, number[]>> = {
  row: { "the guest list as written": [0, 4], "the guest list as changed": [0, 2, 4], "the guest list as interrupted": [0, 1, 3] },
  ways: { "pick a colour": [0, 1, 2] },
  several: { "pack the marked parcels": [0, 1, 0, 1] },
  commands: { "a star from the menus": [0, 1, 0, 1], "a square from the menus": [0, 1] },
  list: { "the note Harbour plans": [0, 1], "the file Crew names": [0, 1], "the file Anchor list": [0, 1], "the shopping notes": [0, 2], "the folder Sent": [0, 1], "the message from Dana": [0, 1],
    "what the list says": [0, 1, 0, 1], "sort the stones": [0, 1], "mark Stone 250": [0, 1, 2], "take care of the stones": [0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1], "Keel in the sidebar": [0, 1],
    "Oars in the sidebar": [0, 1, 2, 3], "mark the attached file": [0, 1], "open the attached file": [0, 1] },
  flows: { "look into the menu Shapes": [0, 1, 2] },
  clock: { "stop the clock": [0, 1] },
  sliders: { "leave after ten": [0, 2] },
  week: { "accept the Sail repair": [0, 1, 2] },
  after: { "the letter about the pier": [0, 1, 1], "open the gate": [0], "open the harbour plan": [0, 1] },
  tour: { "in two columns": [0, 1, 2] },
};

// The test answers the accessibility calls itself: its window is never seen and takes no key from the person at the Mac. JOINT_BOB_TEST_SCREEN=1 sends them
// through macOS instead, with a window that comes forward and keeps the keyboard. JOINT_BOB_TEST_SCENARIOS=row,ways goes through only those.
const onScreen = process.env.JOINT_BOB_TEST_SCREEN === "1", chosen = process.env.JOINT_BOB_TEST_SCENARIOS?.split(",");

test("Mac AX workflows on a newly named app with the real CLI, saved route and revalidation",
  { skip: process.platform !== "darwin" }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "master-app-"));
    const contents = join(dir, "Workflow.app", "Contents");
    const binary = join(contents, "MacOS", "Workflow");
    const original = masterSettings();
    const calls: Snapshot[] = [];
    let unanswered = 0;
    const server = createServer(async (req, res) => {
      const body = JSON.parse(await text(req));
      if (body.questions) {
        // Once it gives no answer to what the app asks about Bob's page.
        if (body.state.includes('"words"') && !unanswered++) { res.statusCode = 503; res.end(); return; }
        res.end(JSON.stringify({ answers: judged(body) }));
        return;
      }
      if (body.messages[0].content.includes("Bring up Notes followed by Calendar")) {
        res.setHeader("Content-Type", "application/x-ndjson");
        res.write(JSON.stringify({ message: { content: '{"step":{"kind":"open","target":"Notes"}}\n' } }) + "\n");
        const marker = join(resolveDataDirectory(), "early.txt");
        for (let i = 0; i < 200 && !existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(existsSync(marker), "The Mac must receive the first action before the model finishes");
        res.end(JSON.stringify({ message: { content: '{"step":{"kind":"open","target":"Calendar"}}\n{"done":true}' } }) + "\n");
        return;
      }
      const prompt = body.messages[0].content;
      if (prompt.startsWith("Work on `goal` in the app of the picture")) {
        const painted = JSON.parse(prompt.split("\n").find((line: string) => line.startsWith("{"))!);
        calls.push(painted);
        res.end(JSON.stringify({ message: { content: JSON.stringify(moves(painted, prompt)) } }));
        return;
      }
      const snapshot = told(prompt);
      if (prompt.includes("Describe the job.")) {
        assert.ok(snapshot.request.includes("Blue"));
        const learned = { say: "Save a draft", values: { draft: { said: "Blue", ask: "What text should be saved?" } } };
        res.end(JSON.stringify({ message: { content: JSON.stringify(learned) } }));
        return;
      }
      if (snapshot.desktopApps) {
        const draft = snapshot.flows.find((flow: { id: string }) => flow.id.startsWith("learned-"));
        const step = snapshot.request.includes("Gold") ? { kind: "flow", id: draft.id, values: { draft: "Gold" } }
          : { kind: "operate", target: snapshot.desktopApps[0].id, goal: snapshot.request };
        res.end(JSON.stringify({ message: { content: JSON.stringify({ steps: [step] }) } }));
        return;
      }
      if (snapshot.links && snapshot.count === 2) {
        assert.match(snapshot.request, /sea and sky/);
        assert.deepEqual(snapshot.links.map((item: { title: string }) => item.title), ["Forest", "Sea", "Clouds"]);
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices: [2, 1] }) } }));
        return;
      }
      if (snapshot.links && snapshot.count === undefined && snapshot.request.includes("no matches")) {
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices: [] }) } }));
        return;
      }
      if (snapshot.links) {
        assert.equal(snapshot.count, 10);
        assert.equal(snapshot.page, undefined);
        assert.doesNotMatch(JSON.stringify(snapshot), /https?:/);
        assert.deepEqual(snapshot.links[1], { index: 1, title: "Result 1" });
        const linkIndices = snapshot.links.filter((link: { title: string }) => link.title.startsWith("Result "))
          .map((link: { index: number }) => link.index).reverse();
        res.end(JSON.stringify({ message: { content: JSON.stringify({ linkIndices }) } }));
        return;
      }
      if (snapshot.page) {
        assert.deepEqual(snapshot.linkTitles, ["Orchid guide"]);
        assert.doesNotMatch(JSON.stringify(snapshot), /https?:/);
        res.end(JSON.stringify({ message: { content: JSON.stringify({ reply: snapshot.page.join(", "), linkIndices: [0] }) } }));
        return;
      }
      calls.push(snapshot);
      // A model takes its time, and a count in the window goes on.
      if (snapshot.goal.includes("while ships come in")) await delay(60);
      if (snapshot.goal.includes("the letter about the pier") && snapshot.completed.length && !pierLetter(snapshot.controls)) await delay(3_000);
      res.end(JSON.stringify({ message: { content: JSON.stringify(choose(snapshot)) } }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const endpoint = "http://127.0.0.1:" + address.port, planner = { provider: "ollama", model: "fixture", endpoint }, learning = join(dir, "learning");
      saveMasterSettings(masterSettingsSchema.parse({ planner }));
      const learns = promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", 'import { masterSettingsSchema, saveMasterSettings } from "./src/bob-master/core.ts"; saveMasterSettings(masterSettingsSchema.parse(' +
        JSON.stringify({ planner, decision: { provider: "jev" } }) + "));"], { env: { ...process.env, JOINT_BOB_DATA_DIR: learning } });
      await mkdir(join(contents, "MacOS"), { recursive: true });
      await writeFile(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>
        <key>CFBundleExecutable</key><string>Workflow</string>
        <key>CFBundleName</key><string>Workflow</string>
        <key>CFBundleIdentifier</key><string>org.fixture.workflow-${process.pid}</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        </dict></plist>`);
      const files = ["Desktop", "Scroll", "BrowserTab", "BrowserPage", "LinkWorkbook", "Bridge", "Learning", "Interaction", "Tour", "Visual", "Moves", "Sight", "Drawing", "Dictation", "MacActions", "MacControls", "MacSettings", "Voice"];
      await promisify(execFile)("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", "-o", binary,
        ...files.map(f => "scripts/bob-master/" + f + ".swift"), "test/bob-master-mac.swift", ...(onScreen ? [] : ["test/bob-master-mac-in-process.swift", "-D", "IN_PROCESS"])]);
      // A group takes about eighty seconds, and longer on a Mac that is doing other work. Only one window at a time can have the keyboard.
      const go = async (scenarios: string[]) => (await promisify(execFile)(binary, [process.execPath, resolve("src/bob-master/cli.ts"), scenarios.includes("tour") ? learning : resolveDataDirectory(), ...scenarios],
        { timeout: 400_000, env: { ...process.env, JOINT_BOB_TYPESAFE_ENDPOINT: endpoint, TYPESAFE_API_KEY: "test", NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import tsx"].filter(Boolean).join(" ") } })
        .catch(error => { throw new Error(error.stdout + error.stderr + error.message + (error.killed ? " (fixture timed out)" : "")); })).stdout;
      await learns;
      const all = groups.flat(), going = groups.map(group => group.filter(scenario => !chosen || chosen.includes(scenario))).filter(group => group.length);
      for (const scenario of chosen ?? []) assert.ok(all.includes(scenario), "There is no scenario " + scenario);
      let stdout = "";
      if (onScreen) for (const group of going) stdout += await go(group);
      else stdout = (await Promise.all(going.map(go))).join("");
      for (const scenario of chosen ?? all) {
        assert.match(stdout, new RegExp("^Verified " + scenario + " in ", "m"));
        for (const [words, done] of Object.entries(decisions[scenario] ?? {})) assert.deepEqual(calls.filter(c => c.goal.includes(words)).map(c => c.completed.length), done, scenario + ": " + words);
      }
      if ((chosen ?? all).includes("form")) assert.deepEqual(calls.filter(c => c.goal.endsWith("Green")).map(c => c.completed.length), [2]);
      if ((chosen ?? all).includes("ways")) {
        const circle = calls.filter(c => c.goal.includes("find out what is new") && c.completed.length && !c.controls.some(control => control.label === "Looking…"));
        assert.deepEqual(circle.map(c => c.before?.filter(line => line.startsWith("“Look again” was used in this very window before")).length ?? 0), [0, 1, 2]);
      }
      if ((chosen ?? all).includes("browser")) await checkWorkbooks(stdout);
    } finally {
      saveMasterSettings(original);
      server.close();
      await once(server, "close");
      await rm(dir, { recursive: true });
    }
  });
