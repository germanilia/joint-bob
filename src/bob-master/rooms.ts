import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { JevQuestion } from "./driver-questions.js";
import type { AskJev } from "./driver.js";
import { mostHeld, mostRooms, mostThrough, partSchema, readPlace, savePlace, type Place, type Work } from "./places.js";

// Where the controls of an app or a website are that come into view only once something was opened: what a tab, a panel, a menu or a box holds, and what
// leads there. A planning model that is told only what is in view looks for the rest panel by panel, in every job anew.
export type Part = { role: string; label: string };
export type Room = Pick<Place["rooms"][number], "through" | "holds">;

const key = ({ role, label }: Part) => role + "|" + label;
export const samePart = (a: Part, b: Part) => key(a) === key(b);
export const wayOf = (parts: Part[]) => parts.map(({ label }) => label).join(" → ");

// What a press on it shows, by the words for the decision model. The first three only ever show something.
const openers: Record<string, string> = {
  AXPopUpButton: "a menu of choices", AXMenuButton: "a menu", AXDisclosureTriangle: "a triangle that folds a part open",
  AXRadioButton: "a tab, or one of several choices", AXTab: "a tab", AXTabButton: "a tab", AXButton: "a button", AXMenuItem: "a command of a menu", AXLink: "a link",
};
export const surely = (role: string) => ["AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle"].includes(role);
export const canOpen = (role: string) => role in openers;

// Asked by its name alone. Told as well what had come into the window, the decision model took more presses for one that shows something, and with a yes/no
// question many more.
const whatItDoes: JevQuestion = {
  type: "choice", instructions: "In `place`, an app or a website, somebody presses `control`, which is `kind`. What does that press do?",
  criteria: {
    shows: "It only opens or shows a part of `place`: a tab, a section, a page, a panel, a sidebar, a menu, a list of filters, a search or a box with settings. Nothing else happens.",
    makes: "It makes or adds something new, such as a document, a message, an event, a table, a shape, a layer, a list or an entry.",
    sets: "It chooses or changes something, such as a format, a size, a direction, an order, a filter or a mode, or turns it on or off.",
    does: "It carries something out, such as to send, delete, archive, move, save, print, play, calculate, export, order or sign out.",
    ends: "It confirms, closes or leaves what is open, or goes on to the next step.",
  },
};
// Whether a press on it may open a part of the place, and at the worst chooses something there. "Format" can be the one or the other: by its name the decision model
// takes it for a setting, and only the press tells. Of 88 made-up presses this holds for 39 of the 45 that open something, and for two that sort or turn the page.
// `onlyShows`: a press that chooses something would do so in what is the person's.
export async function mayOpen(place: string, { role, label }: Part, ask: AskJev, onlyShows = false): Promise<boolean> {
  if (surely(role)) return true;
  const { press } = await ask(JSON.stringify({ place, control: label, kind: openers[role] }), { press: whatItDoes });
  if (!press || !("choice" in press)) return false;
  const { shows = 0, makes = 0, does = 0, ends = 0 } = press.probabilities;
  return shows >= (onlyShows ? 0.55 : 0.2) && makes + does + ends < 0.4;
}

// The controls that are worth finding again: those an app has of its own, whatever stands in its window. A count, a mark or the name of a file in a label is
// different the next time, and what the box for choosing a file holds belongs to the Mac. Nobody wants to go to a button that only closes a box.
const lasting = ["AXButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXTab", "AXTabButton", "AXTextField", "AXTextArea", "AXSearchField",
  "AXComboBox", "AXSlider", "AXIncrementor", "AXDisclosureTriangle", "AXSwitch", "AXColorWell"];
const mostChoices = 15, closes = /^(?:cancel|ok|done|close|abbrechen|fertig|schließen|annuler|fermer|terminé|cancelar|cerrar|annulla|chiudi|ביטול|אישור|סיום|סגור)$/i;
const lastName = (label: string) => label.split(" → ").at(-1)!;
export function worthKeeping(controls: { role?: string; label: string }[]): Part[] {
  const own = controls.flatMap(({ role, label }) => role && lasting.includes(role) && label.length <= 80 && /\p{L}/u.test(label) && !/\d{2}|, pressed$|\.\w{2,4}$|^(?:open|save) → /.test(label) && !closes.test(lastName(label)) ? [{ role, label }] : []);
  // A long menu lists what is there, such as fonts, countries or files.
  const choices = own.filter(({ role }) => role === "AXMenuItem").length > mostChoices;
  return own.filter(({ role }, index) => !(choices && role === "AXMenuItem") && own.findIndex(other => samePart(other, own[index]!)) === index);
}

// What came into view with each press of a run, by the way there. A control that an earlier press brought is behind that one.
export function roomsIn({ tried }: Work, known: Room[] = []): Room[] {
  const ways = new Map(known.flatMap(({ through, holds }) => holds.map((hold): [string, Part[]] => [key(hold), through])));
  return tried.flatMap(({ kind, role, label, changed, brought = [] }) => {
    if (kind !== "press" || !changed || !role || !canOpen(role)) return [];
    const through = [...(ways.get(key({ role, label })) ?? []), { role, label }], holds = worthKeeping(brought);
    for (const hold of holds) ways.set(key(hold), through);
    return through.length <= mostThrough && holds.length ? [{ through, holds }] : [];
  });
}

// Adds what was found to what is known of a place. The newest stay where there is no room for all. `known`: what Bob knew before a tour, whose rooms take the place of
// those of the same panels.
export function keepRooms(place: string, name: string, found: Room[], known?: Place["rooms"]) {
  if (!found.length) return;
  const at = new Date().toISOString(), before = readPlace(place) ?? { place, name, notes: [], rooms: [] };
  const rooms = found.reduce((all, { through, holds }) => {
    const same = all.find(room => wayOf(room.through) === wayOf(through) && room.through.every((part, index) => samePart(part, through[index]!)));
    const joined = [...holds, ...(known ? [] : same?.holds ?? []).filter(hold => !holds.some(other => samePart(hold, other)))].slice(0, mostHeld);
    return [{ id: same?.id ?? randomUUID().slice(0, 8), through, holds: joined, at, missed: 0 }, ...all.filter(room => room !== same)];
  }, known ?? before.rooms);
  savePlace({ ...before, rooms: rooms.slice(0, mostRooms) });
}

// What a panel holds can go by what is selected, so one way that did not work is no reason to forget it. After an app has changed none of them work any more.
const mostMissed = 3;
function countMissed({ place, tried }: Work) {
  const missed = tried.filter(({ kind, changed }) => kind === "go" && !changed).map(({ label }) => label), kept = missed.length ? readPlace(place) : undefined;
  if (!kept) return;
  const rooms = kept.rooms.map(room => ({ ...room, missed: room.missed + missed.filter(way => room.holds.some(hold => wayOf([...room.through, hold]) === way)).length }));
  savePlace({ ...kept, rooms: rooms.filter(({ missed }) => missed < mostMissed) });
}

// Bob keeps where things were from every run, whether or not it reached its goal.
export async function learnRooms(works: Work[], ask: AskJev) {
  await Promise.all(works.map(async work => {
    countMissed(work);
    const known = readPlace(work.place)?.rooms ?? [], opening = new Set(known.flatMap(({ through }) => through.map(key)));
    const found = roomsIn(work, known), asked = found.map(({ through }) => through.at(-1)!).filter(part => !opening.has(key(part)));
    await Promise.all(asked.map(async part => { if (await mayOpen(work.name, part, ask)) opening.add(key(part)); }));
    keepRooms(work.place, work.name, found.filter(({ through }) => through.every(part => opening.has(key(part)))));
  }));
}

// The controls that are not in view and can be reached from here, by the names a planning model gets: "Format → Text → Columns". Something in view has to lead there.
// Without `controls` nobody has looked at the window yet. A command of the menus by the same name does the same.
const mostWays = 100;
export function waysFrom(place: string, commands: string[] = [], controls?: Part[]): Map<string, Part[]> {
  const here = new Set(controls?.map(key)), inView = (part: Part) => here.has(key(part)) || part.role === "AXMenuItem" && commands.includes(part.label);
  const ways = new Map<string, Part[]>(), told = new Set<string>(), inMenus = new Set(commands.map(lastName));
  for (const { through, holds } of [...(readPlace(place)?.rooms ?? [])].sort((a, b) => a.through.length - b.through.length)) {
    // What is open already is listed, and what it no longer holds is not there now.
    if (controls ? holds.filter(inView).length * 2 > holds.length || !through.some(inView) : through[0]!.role === "AXMenuItem" && !inView(through[0]!)) continue;
    for (const hold of holds) {
      const last = key(through.at(-1)!) + " " + key(hold);
      if (told.has(last) || inMenus.has(lastName(hold.label)) || ways.size >= mostWays) continue;
      told.add(last);
      ways.set(wayOf([...through, hold]), [...through, hold]);
    }
  }
  return ways;
}

// What Bob does by itself on such a way: it opens what leads there and presses what stands at its end. A field, a box to tick and what does something for good only come into view.
const pressed = ["AXButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXRadioButton", "AXTab", "AXTabButton", "AXDisclosureTriangle"];
export const forGood = /\b(?:send|post|publish|submit|reply|forward|delete|remove|erase|discard|clear|empty|reset|buy|pay|order|purchase|book|reserve|print|save|replace|share|quit|close|install|sign|log|accept|decline|confirm|ok|done|apply)\b/i;
// The Mac app goes the way by itself. `press`: it presses what stands at the end as well.
export const waySchema = z.strictObject({ parts: z.array(partSchema).min(2).max(mostThrough + 1), press: z.boolean() });
export function wayTo(parts: Part[], pressing = true): z.infer<typeof waySchema> {
  const { role, label } = parts.at(-1)!;
  return { parts: parts.map(({ role, label }) => ({ role, label })), press: pressing && pressed.includes(role) && !forGood.test(lastName(label)) };
}

// What a planning model is told about them.
export const withWays = " What the window does not show follows as well: controls of the app's other panels, tabs and pages, each with what leads there. {\"kind\":\"command\",\"value\":\"Format → Text → Columns\"}, exactly as " +
  "it stands there, goes there at once: what leads there is opened, and a button, a tab or a menu at its end is pressed. A field or a box to tick comes into view, and you fill it in next.";
