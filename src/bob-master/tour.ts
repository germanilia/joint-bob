import type { JevQuestion } from "./driver-questions.js";
import type { AskJev } from "./driver.js";
import type { Interaction } from "./interaction.js";
import { mostThrough, readPlace } from "./places.js";
import { canOpen, forGood, keepRooms, mayOpen, samePart, wayOf, worthKeeping, type Part, type Room } from "./rooms.js";
import { whichAnswer } from "./sight.js";

// Bob learns an app when the person asks for it: it opens one panel, tab, box and menu after the other, keeps what each of them holds (`rooms.ts`) and closes it
// again. It presses only what the decision model says opens something, and no planning model is asked. Where the app has documents Bob does it in a new, empty one
// of its own, and puts a table, a shape and the like into that: many panels show a thing's settings only while one is selected.

// How long that takes at most, how many presses, and how many things Bob puts into its document.
const mostTime = 100_000, mostPresses = 150, mostThings = 6;

type Control = Interaction["controls"][number];
// `settles`: the window that comes up is the one the tour goes on in.
type Decision = { kind: "press"; index: number; irreversible: false; answered?: true; settles?: true } | { kind: "command"; value: string; irreversible: false; settles?: true } | { kind: "close" } | { kind: "done"; reply: string };
interface Stop { through: Part[]; turn: number }

const tabs = ["AXRadioButton", "AXTab", "AXTabButton"];
const isOn = (tab?: Control) => !!tab && tabs.includes(tab.role) && ["1", "selected"].includes(tab.state ?? "");
// The sections of a settings window are often buttons of its toolbar, and the window goes by the name of the one that shows. The other windows of the app offer to be raised.
const titleOf = (controls: Control[]) => controls.find(({ role, actions }) => role === "AXWindow" && !actions.includes("raise"))?.label;
const shows = (one: Control, controls: Control[]) => isOn(one) || one.role === "AXButton" && one.group !== undefined && one.label.split(" → ").at(-1) === titleOf(controls);
const partOf = ({ role, label }: Part): Part => ({ role, label });
const counted = (count: number, one: string, more: string) => count + " " + (count === 1 ? one : more);
// A command that opens a box ends in dots. These lead away from the app, to the person's accounts, or to boxes that hold none of the app's own controls.
const inBox = /(?:…|\.\.\.)$/, leadsAway = /\b(?:open|import|export|insert|choose|about|tabs?|finder|rename|customi[sz]e|accounts?|organi[sz]ations?|versions?)\b/i;
// Such a button takes a file or a template that is chosen beside it. In the start window of PowerPoint "Open" went for one of the person's files.
const takesFile = ({ role, label }: Part) => role === "AXButton" && /^(?:open|create|choose)(?:…|\.\.\.)?$/i.test(label);
// PowerPoint's "Cameo" puts the picture of the camera into a slide, and the menus of many apps ask an iPhone for a photo.
const usesDevice = /\b(?:cameo|camera|webcam|microphone|mic|dictat\w*|record\w*|scan\w*|iphone|ipad)\b/i;
const beginsWith = (through: Part[], start: Part[]) => start.every((part, index) => through[index] && samePart(part, through[index]!));
// Panels and tabs come first, then the boxes that commands open, and the menus of choices last: most of those tell by their name what they hold.
const turnOf = ({ role }: Part) => ["AXPopUpButton", "AXMenuButton"].includes(role) ? 3 : 0;

const emptyDocument = (commands: string[]): JevQuestion => ({
  type: "choice", instructions: "Somebody wants to try out the app `app` in a new, empty document that nobody else sees and that can be closed again without a trace. Which command of its menus makes one?",
  criteria: { ...Object.fromEntries(commands.map(command => [command, "It makes a new, empty document, drawing, table or project of the kind `app` is for: " + command])),
    none: "None does: each makes something else, such as an event, a message, a contact, a folder, a tab, a game or a window of what is there already, or `app` has no documents." },
});
// Asked about all that stand side by side. By its name alone the decision model took "Dark" and "Small" for tabs, and in the settings of an app a press on one of them
// changes how the person has it. Of 70 made-up groups 21 of the 25 of tabs got 0.6 or more, none of the 28 of values, and one of 17 toolbars.
const inARow: JevQuestion = {
  type: "choice", instructions: "In the window of an app the buttons `names` stand side by side. What are they?",
  criteria: {
    sections: "Names of parts of the window. Each one shows other controls or other content, such as General and Accounts, or Style, Text and Arrange.",
    actions: "Things to do. Each one does something at once, such as New, Delete, Share, Undo or Play.",
    values: "The values one setting can have, such as sizes, colours, directions, orders, times or yes and no. Choosing one changes how something is or what the app does.",
  },
};
// Of 64 made-up commands this found all 26 that put in such a thing at 0.6, and none of the others. A yes/no question missed seven or took five too many.
const putsIn: JevQuestion = {
  type: "choice", instructions: "Somebody has an empty document open in the app `app` and chooses `command` in its menus. What does that do?",
  criteria: {
    thing: "It puts a thing into the document that can be moved, sized or formatted by itself, such as a table, a shape, a text box, a line, a chart, a note, a layer or a solid.",
    sign: "It puts in a sign, a break, a number, a date, a remark, a row, a page or what was copied before.",
    asks: "It opens a box, a panel or a list, or asks for a file.",
    works: "It changes, arranges, shows, plays or removes what is there, or does something else.",
  },
};

async function chosen(ask: AskJev, state: object, question: JevQuestion, least = 0.5) {
  const { which } = await ask(JSON.stringify(state), { which: question });
  return which && "choice" in which && which.choice !== "none" && which.probabilities[which.choice]! >= least ? which.choice : undefined;
}

async function* through(first: Interaction, ask: AskJev): AsyncGenerator<Decision, Decision, Interaction> {
  const place = first.site ?? first.target, name = first.site ?? first.appName ?? first.target, until = Date.now() + mostTime;
  // `shown`: the panels the tour has put on with a command such as "Show Inspector". They go away again at its end. `panels`: the ways to what can hold something
  // else once another thing is selected.
  const rooms: Room[] = [], seen = new Set<string>(), todo: Stop[] = [], shown: string[] = [], panels: Stop[] = [], known = readPlace(place)?.rooms ?? [];
  // `stuck`: something came up that does not close.
  let now = first, presses = 0, made = false, stuck = false;

  const over = () => now.over ?? 0;
  const left = () => !stuck && Date.now() < until && presses < mostPresses && !now.handsOff;
  const at = (part: Part) => now.controls.findIndex(one => samePart(one, part) && one.actions.includes("press"));
  const command = (part: Part) => part.role === "AXMenuItem" && !!now.commands?.includes(part.label);
  const reachable = (part: Part) => command(part) || at(part) >= 0;
  // The tabs that stand beside one, with it.
  const rowOf = (one: Part) => {
    const group = now.controls.find(other => samePart(one, other))?.group;
    return now.controls.filter(other => samePart(one, other) || group !== undefined && other.group === group);
  };
  const holdsOf = (path: Part[]) => rooms.find(room => wayOf(room.through) === wayOf(path))?.holds ?? [];
  const listed = (part: Part, among = now.controls) => among.find(one => samePart(one, part));
  const isOpen = (path: Part[]) => holdsOf(path).filter(hold => listed(hold)).length * 2 > holdsOf(path).length;
  // The way on from a panel through the tabs that are open in it.
  const openIn = (path: Part[]): Part[] => {
    const tab = holdsOf(path).find(hold => isOn(listed(hold)));
    return tab && !path.includes(tab) ? openIn([...path, tab]) : path;
  };
  // In a document of Bob's own a wrong press changes that document. Elsewhere, and in a box of settings, it would change something of the person's.
  const opensPart = async (one: Control, from: Part[]) => {
    const boxed = from.some(({ role, label }) => role === "AXMenuItem" && inBox.test(label)), free = now.ownWindow && !boxed, button = one.role === "AXButton";
    if (!tabs.includes(one.role) && !(boxed && button && one.group !== undefined)) return await mayOpen(name, one, ask, !free);
    const { row } = await ask(JSON.stringify({ names: rowOf(one).map(({ label }) => label.split(" → ").at(-1)!) }), { row: inARow });
    return !!row && "choice" in row && (row.probabilities.sections ?? 0) >= (free ? 0.4 : button ? 0.7 : 0.6);
  };
  // Which of these open something: they are on the list then. The tab that is open comes after the others, since nothing new comes up with it before.
  const plan = async (controls: Control[], from: Part[]) => {
    if (from.length >= mostThrough) return;
    const some = controls.filter(one => canOpen(one.role) && one.role !== "AXMenuItem" && one.actions.includes("press") && !forGood.test(one.label) && !takesFile(one) &&
      (tabs.includes(one.role) || !usesDevice.test(one.label)) && !seen.has(wayOf([...from, one])));
    for (const one of some) seen.add(wayOf([...from, one]));
    const opens = await Promise.all(some.map(one => opensPart(one, from).catch(() => false)));
    const found = some.flatMap((one, index) => opens[index] ? [{ stop: { through: [...from, partOf(one)], turn: turnOf(one) }, on: shows(one, now.controls) }] : []);
    todo.push(...[...found.filter(({ on }) => !on), ...found.filter(({ on }) => on)].map(({ stop }) => stop));
  };
  // What comes into view without a way there needs none. What is known behind a part further on is there, also where that part was open already.
  const keep = (path: Part[], controls: Control[]) => {
    if (!path.length) return;
    const further = rooms.filter(({ through }) => through.length > path.length && beginsWith(through, path)).flatMap(({ holds }) => holds);
    const holds = worthKeeping(controls).filter(hold => ![...path, ...further].some(part => samePart(part, hold))), found = rooms.find(room => wayOf(room.through) === wayOf(path));
    if (found) found.holds = [...found.holds, ...holds.filter(hold => !found.holds.some(other => samePart(hold, other)))];
    else if (holds.length) rooms.push({ through: path, holds });
    // What a part that folds open brings is behind that part, also where it was open before.
    for (const room of rooms) if (room.through.length < path.length && beginsWith(path, room.through)) room.holds = room.holds.filter(hold => !holds.some(other => samePart(hold, other)));
    keepRooms(place, name, rooms, known);
  };
  // What went away with another tab was behind the tab that was open, and so is all that was found behind it.
  const moveBehind = (tab: Part, around: Room, gone: Control[]) => {
    const { through } = around, behind = [...through, partOf(tab)];
    around.holds = around.holds.filter(hold => !gone.some(one => samePart(one, hold)));
    for (const one of [...rooms, ...todo, ...panels]) {
      const next = one.through[through.length];
      if (!next || !beginsWith(one.through, through) || !gone.some(other => samePart(other, next))) continue;
      one.through = [...behind, ...one.through.slice(through.length)];
      seen.add(wayOf(one.through));
    }
    keep(behind, gone);
  };
  // Down to what lay over the window before.
  async function* close(under = 0): AsyncGenerator<Decision, void, Interaction> {
    for (let tries = 0; over() > under && tries < 4; tries++) now = yield { kind: "close" };
    stuck = over() > under;
  }
  // Opens one part, with what leads there, and keeps what came into view with it.
  async function* visit({ through: path }: Stop): AsyncGenerator<Decision, void, Interaction> {
    for (const walked: number[] = []; left();) {
      const depth = path.map(reachable).lastIndexOf(true);
      // What an open panel does not hold now needs another thing selected. A button can close a panel, and opens it with the next press: after that it does not lead on.
      if (depth < 0 ? !now.over : depth < path.length - 1 && isOpen(path.slice(0, depth + 1)) || walked.filter(at => at === depth).length > 1) return;
      walked.push(depth);
      if (depth < 0) {
        yield* close();
        continue;
      }
      const part = path[depth]!;
      // The commands of the menus do nothing while a box hangs in the window.
      if (command(part)) yield* close();
      if (stuck) return;
      const before = now.controls, under = over();
      presses++;
      now = yield command(part) ? { kind: "command", value: part.label, irreversible: false } : { kind: "press", index: at(part), irreversible: false };
      if (depth < path.length - 1) {
        // What is not in there now is not looked for once more, for each of the parts found there before.
        const start = path.slice(0, depth + 1), gone = (stop: Stop) => stop.through.length > depth + 1 && beginsWith(stop.through, start) && !reachable(stop.through[depth + 1]!);
        if (over() > under) for (const stop of todo.filter(gone)) todo.splice(todo.indexOf(stop), 1);
        continue;
      }
      const row = listed(part) ? rowOf(part) : [], fresh = now.controls.filter(one => !row.includes(one) && !listed(one, before));
      // A window to choose a file or a template in holds what is the person's, and nothing of how the app works.
      if (over() > under && fresh.some(takesFile)) return yield* close(under);
      if (turnOf(part) === 0 && !now.over && !panels.some(panel => wayOf(panel.through) === wayOf(path)) && (fresh.length || before.some(one => !listed(one)))) panels.push({ through: path, turn: 0 });
      const around = rooms.find(room => wayOf(room.through) === wayOf(path.slice(0, -1))), was = before.find(one => shows(one, before) && row.some(other => samePart(one, other)));
      if (around && was) moveBehind(was, around, before.filter(one => one.group !== was.group && !listed(one) && around.holds.some(hold => samePart(one, hold))));
      keep(path, fresh);
      await plan(fresh, path);
      if (over() > under) {
        for (let inside: Stop | undefined; left() && (inside = todo.find(stop => stop.turn === 0 && beginsWith(stop.through, path)));) {
          todo.splice(todo.indexOf(inside), 1);
          yield* visit(inside);
        }
        yield* close(under);
      } else if (/ → Show /.test(part.label)) shown.push(part.label);
      return;
    }
  }
  async function* visitAll(): AsyncGenerator<Decision, void, Interaction> {
    while (todo.length && left()) {
      const next = todo.reduce((best, stop) => stop.turn < best.turn ? stop : best);
      todo.splice(todo.indexOf(next), 1);
      yield* visit(next);
    }
  }

  async function* explore(): AsyncGenerator<Decision, void, Interaction> {
    const commands = (first.commands ?? []).filter(one => !usesDevice.test(one)), makers = commands.filter(one => /\b(?:new|create|add)\b|neu|nouve|nuev|nuov|חדש/i.test(one)).slice(0, 40);
    if (makers.length && commands.some(one => /\bsave\b|sichern|speichern|enregistrer|guardar|salva|שמ/i.test(one))) {
      const maker = await chosen(ask, { app: name }, emptyDocument(makers));
      if (maker) {
        now = yield { kind: "command", value: maker, irreversible: false, settles: true };
        made = now.ownWindow === true;
        if (!made) yield* close();
      }
    }
    await plan(now.controls, []);
    const boxes = commands.filter(one => (inBox.test(one) || one.includes(" → Show ") && !first.ticked?.includes(one)) && !forGood.test(one) && !leadsAway.test(one)).slice(0, 60);
    const opens = await Promise.all(boxes.map(label => mayOpen(name, { role: "AXMenuItem", label }, ask).catch(() => false)));
    todo.push(...boxes.flatMap((label, index) => opens[index] ? [{ through: [{ role: "AXMenuItem", label }], turn: 1 }] : []));
    if (made) {
      // The panels first, so that Bob knows them when it puts something in.
      for (let stop: Stop | undefined; left() && (stop = todo.find(({ turn }) => turn === 0));) {
        todo.splice(todo.indexOf(stop), 1);
        yield* visit(stop);
      }
      const things = commands.filter(one => !inBox.test(one) && !makers.includes(one) && !forGood.test(one)).slice(0, 150);
      const puts = await Promise.all(things.map(command => ask(JSON.stringify({ app: name, command }), { puts: putsIn }).then(({ puts }) => puts && "choice" in puts ? puts.probabilities.thing ?? 0 : 0, () => 0)));
      const best = things.map((one, index) => ({ one, sure: puts[index]! })).filter(({ sure }) => sure >= 0.6).sort((a, b) => b.sure - a.sure).slice(0, mostThings);
      for (const { one } of best) {
        if (left()) yield* close();
        if (!left() || !now.ownWindow) break;
        const before = now.controls;
        presses++;
        now = yield { kind: "command", value: one, irreversible: false };
        if (now.over) { yield* close(); continue; }
        // The thing itself is listed too, such as the field of a text box. A tab that came up with it stands beside the others of its panel, and the rest is behind the
        // one that is open.
        const fresh = now.controls.filter(control => control.role !== "AXTextArea" && !listed(control, before)), another = fresh.filter(({ role }) => tabs.includes(role));
        const panel = rooms.find(({ holds }) => holds.some(hold => tabs.includes(hold.role) && listed(hold)))?.through ?? [];
        keep(panel, another);
        await plan(another, panel);
        const open = openIn(panel), rest = fresh.filter(one => !another.includes(one));
        keep(open, rest);
        await plan(rest, open);
        todo.push(...panels);
        yield* visitAll();
      }
    }
    yield* visitAll();
  }

  if (left()) yield* explore();
  yield* close();
  // What a command such as "Show Ruler" put on goes away with "Hide Ruler", or with the same command once more where that has a check mark now.
  for (const command of shown) {
    const back = now.ticked?.includes(command) ? command : command.replace(" → Show ", " → Hide ");
    if (now.commands?.includes(back)) now = yield { kind: "command", value: back, irreversible: false };
  }
  if (now.ownWindow) {
    now = yield { kind: "close" };
    const answers = now.box?.answers.map(index => now.controls[index]!.label) ?? [];
    const asks = answers.length ? now.controls[now.box!.question]!.label : "", answer = asks && await chosen(ask, { told: name + " asks: " + asks + " " + answers.join(", "), words: "No, throw it away", asks }, whichAnswer(answers), 0.7);
    if (answer) now = yield { kind: "press", index: now.box!.answers[answers.indexOf(answer)]!, irreversible: false, answered: true };
  }
  const all = readPlace(place)?.rooms ?? [], holds = new Set(all.flatMap(({ through: path, holds }) => holds.map(hold => wayOf([path.at(-1)!, hold]))));
  return { kind: "done", reply: holds.size ? "I know my way around " + name + " now: " + counted(holds.size, "control", "controls") + " behind " +
    counted(all.length, "tab, panel, menu or box", "tabs, panels, menus and boxes") + "." : "I found no tabs, panels or menus to open in " + name + "." };
}

const tours = new Map<string, AsyncGenerator<Decision, Decision, Interaction>>();
// What to do next on the tour that the Mac app calls `learns`. After a failure the app asks once more, with its hands off: a tour that begins there only closes what is open.
export async function tourStep(input: Interaction, ask: AskJev): Promise<Decision> {
  const id = input.learns!, known = tours.get(id), tour = known ?? through(input, ask);
  tours.delete(id);
  const { value, done } = await (known ? tour.next(input) : tour.next(undefined as never));
  if (!done) tours.set(id, tour);
  return value;
}
