// Built-in flows, one knowledge topic per app: what a person may ask for in the app, and the menu command, shortcut,
// app link or page that does it. A request that names a flow runs at once, with no model, and Jev picks among the
// flows for other wordings. The topics are files of Bob's memory format in scripts/bob-master/flows/apps.
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { cleanTopic, listTopics, rankTopics, searchTopics } from "../control-center/memory-store.js";
import type { Step } from "./core.js";
import { folders, panes, windowValues, type Routine, type RoutineSlot } from "./driver-questions.js";

export const appFlowRoot = fileURLToPath(new URL("../../scripts/bob-master/flows/apps/", import.meta.url));

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const bundle = z.string().max(150).regex(/^[a-z\d-]+(?:\.[a-z\d-]+)+$/i);
const spoken = z.string().regex(/^[a-z0-9][a-z0-9 .&+-]{0,39}$/);
const menuPaths = z.array(z.string().trim().min(1).max(320)).min(1).max(8);
// Keys go with Command or Control, so they are a command wherever the keyboard focus is and never text. There is no
// Return and no Delete among them: a flow sends nothing and removes nothing.
export const chord = z.string().regex(/^(?:(?:cmd|ctrl|opt|shift)\+)+(?:[a-z0-9]|f[1-9]|f1[0-2]|space|tab|escape|left|right|up|down|comma|period|slash|backslash|minus|equal|semicolon|quote|leftbracket|rightbracket|grave)$/)
  .refine(keys => /(?:^|\+)(?:cmd|ctrl)\+/.test(keys), "A shortcut needs Command or Control");
// The apps that take a link of their own. Anything else opens as a page in the browser.
export const linkSchemes = ["spotify", "zoommtg", "msteams", "maps", "dict"] as const;
const template = z.string().min(1).max(600);
const flowStep = z.union([
  // The first path the app has, or else the shortcut. `else` is what Bob says when the app has neither right now,
  // such as "Nothing is playing"; without it Bob goes on in the app's window.
  z.strictObject({ menu: menuPaths, keys: chord.optional(), stay: z.literal(true).optional(), else: z.string().trim().min(3).max(160).optional() }),
  z.strictObject({ keys: chord }),
  // Text for the field that `via` puts the keyboard focus in: a search field, a quick switcher. `names` says that the
  // text names a folder, for a box that closes once the app has found it. When it stays open, Bob looks the folder up on
  // the Mac and gives the box its path. When there is none either, he goes on in the app's window. It can also name the
  // file that gets this name: when the app asks about the name, that is answered in the window. `everywhere`: the app can
  // search the folder in front alone, so Bob looks at the window then and makes it look everywhere the person means.
  z.strictObject({ type: template, via: z.union([chord, menuPaths]), submit: z.literal(true).optional(), names: z.enum(["folder", "file"]).optional(),
    searchField: z.string().trim().min(1).max(160).optional(), everywhere: z.literal(true).optional() }),
  z.strictObject({ link: template }),
  z.strictObject({ page: template }),
  z.strictObject({ open: z.literal(true) }),
  z.strictObject({ bob: template }),
  z.strictObject({ view: z.enum(["home", "control-center", "new-conversation", "running-conversations", "bob-master-settings"]) }),
  z.strictObject({ media: z.enum(["play", "pause", "toggle", "next", "previous"]) }),
  z.strictObject({ volume: z.enum(["up", "down", "mute", "unmute", "{{level}}"]) }),
  z.strictObject({ window: z.enum(windowValues) }),
  z.strictObject({ folder: z.enum(folders) }),
  z.strictObject({ settings: z.string().refine(name => name in panes, "No such page of System Settings") }),
  // The rest of the request is work in the app's window or the web page, from where the steps before it led.
  z.strictObject({ work: z.literal(true) }),
]);
// How an app's calendar gets to a day, a week or a month: its own commands, each as the paths it may have. `show` brings the
// calendar up in an app that has other views.
export const calendarCommands = z.strictObject({ show: menuPaths.optional(), today: menuPaths, next: menuPaths, previous: menuPaths,
  day: menuPaths, week: menuPaths, month: menuPaths });
const flowSchema = z.strictObject({
  id: slug,
  // What the flow does, in the words Jev and the workflow library read.
  say: z.string().trim().min(3).max(160),
  // How people ask for it: words, (one|of these), [left out|or not] and {a value}.
  phrases: z.array(z.string().trim().min(1).max(240)).min(1).max(16),
  // What Jev is asked for each value.
  ask: z.record(z.string(), z.string().trim().min(1).max(200)).optional(),
  steps: z.array(flowStep).min(1).max(6),
  // With the app in front and not named, a phrase counts when it has nothing to fill in. `true` lets the phrases with
  // a value count too. `false` makes every phrase wait for the app's name: the words stay with the Mac's own flow,
  // as "volume up" does.
  front: z.boolean().optional(),
  // Offered whichever app is in front, when this Mac has the app. A phrase with words to fill in is then Jev's to pick.
  anywhere: z.literal(true).optional(),
});
// What people do in an app again and again, as a row of keys and texts with values in it: "s x {{width/2}} return" takes half of `width`, and
// {{what}} is the thing it is for, which `click` picks by its name. A step whose value was not given is left out.
const recipeSchema = z.strictObject({
  id: slug,
  say: z.string().trim().min(3).max(300),
  values: z.record(z.string().regex(/^[a-z]+$/), z.string().trim().min(1).max(160)),
  steps: z.array(z.union([z.strictObject({ keys: template }), z.strictObject({ type: template }), z.strictObject({ click: z.literal("what") })])).min(1).max(24),
});
export type Recipe = z.output<typeof recipeSchema>;
export const flowTopicSchema = z.strictObject({
  app: z.string().trim().min(1).max(60),
  // "app" flows belong to one app or website, "front" flows to whichever app is in front, "mac" flows to no app.
  scope: z.enum(["app", "front", "mac"]).default("app"),
  ids: z.array(bundle).max(6).default([]),
  // What people call the app, besides its name.
  names: z.array(spoken).max(8).default([]),
  // The app's own name is an everyday word, such as Word, Music or Notes. A request then has to say where it belongs,
  // "in Word" or "open Word and", for the name to count: "play some music" names no app.
  everyday: z.literal(true).optional(),
  // The websites the app lives on. Its pages open only there.
  sites: z.array(z.string().regex(/^[a-z0-9.-]{3,80}$/)).max(8).default([]),
  // A specialist search and other topics offering it. The words nominate a candidate, Jev checks the intent.
  search: z.strictObject({
    terms: z.array(spoken).min(1), action: z.string().trim().min(1).max(200), alternatives: z.array(slug),
    // The page that reads a whole search from one sentence, and such a sentence with every part the site knows.
    sentence: z.strictObject({ page: template, example: z.string().trim().min(1).max(200) }).optional(),
  }).optional(),
  // A calendar: its commands, or the address of its page for a {{view}} and a date.
  calendar: z.union([calendarCommands, z.strictObject({ page: template })]).optional(),
  // How people who know the app well work in it, for an app that Bob works in by sight (`sight.ts`).
  hints: z.string().trim().min(1).max(3_000).optional(),
  recipes: z.array(recipeSchema).max(6).optional(),
  flows: z.array(flowSchema).min(1).max(120),
});
export type Flow = z.output<typeof flowSchema>;
export type FlowTopic = z.output<typeof flowTopicSchema> & { name: string; description: string };

export function loadAppFlows(root = appFlowRoot): FlowTopic[] {
  return listTopics(root).map(({ name, description, body }) => ({ ...flowTopicSchema.parse(JSON.parse(body)), name, description }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

type Kind = "words" | "digits";
// `needs`: for each part of the phrase that cannot be left out, the words one of which the request has to hold.
interface Phrase { pattern: RegExp; slots: Record<string, Kind>; needs: string[][] }

const lower = (text: string) => text.trim().toLowerCase();
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (text: string) => text.trim().replace(/[.!?]+$/, "").replace(/[,;]\s*|:\s+/g, " ").replace(/\s+/g, " ").replace(/[’‘]/g, "'");
const article = "(?: (?:the|a|an|my|this|that))?";
// A word as the phrases and the request share it: any case, with or without its apostrophe.
const heard = (word: string) => word.toLowerCase().replace(/'/g, "");
const heardIn = (text: string) => new Set(text.split(" ").map(heard));

// A phrase as a pattern over the words said. Each part brings the space before it, so a part left out leaves none.
// The pattern is made when a request first holds the words the phrase needs: a Mac has thousands of phrases, and a
// request is checked against a handful.
export function compilePhrase(phrase: string): Phrase {
  const tokens = phrase.match(/\{[a-z]+(?::digits)?\}|[()[\]|]|[^\s()[\]|{}]+/g) ?? [];
  const slots: Record<string, Kind> = {};
  const needs: string[][] = [];
  let at = 0, depth = 0;
  // `first`: the words this run of parts can begin with, when it always begins with a word.
  const sequence = (): { source: string; first?: string[] } => {
    let source = "", first: string[] | undefined, begun = false;
    while (at < tokens.length && !["|", ")", "]"].includes(tokens[at])) {
      const token = tokens[at++];
      const slot = /^\{([a-z]+)(?::(digits))?\}$/.exec(token);
      let starts: string[] | undefined;
      if (token === "(" || token === "[") {
        depth++;
        const options = [sequence()];
        while (tokens[at] === "|") { at++; options.push(sequence()); }
        if (tokens[at++] !== (token === "(" ? ")" : "]")) throw new Error("Unbalanced phrase: " + phrase);
        depth--;
        source += "(?:" + options.map(option => option.source).join("|") + ")" + (token === "[" ? "?" : "");
        if (token === "(" && options.every(option => option.first)) starts = options.flatMap(option => option.first!);
      } else if (slot) {
        if (slot[1] in slots) throw new Error("A value named twice: " + phrase);
        slots[slot[1]] = slot[2] ? "digits" : "words";
        source += " (?<" + slot[1] + ">" + (slot[2] ? "\\d[\\d -]*" : ".+?") + ")";
      } else {
        // "Show me the downloads folder" asks for what "show the downloads folder" does.
        source += article + " " + literal(token).replace(/'/g, "'?") + (token === "show" ? "(?: me)?" : "");
        starts = [heard(token)];
      }
      if (starts && depth === 0) needs.push(starts);
      if (!begun) first = starts;
      begun = true;
    }
    return { source, first };
  };
  const { source } = sequence();
  if (at !== tokens.length) throw new Error("Unbalanced phrase: " + phrase);
  let pattern: RegExp | undefined;
  return { get pattern() { return pattern ??= new RegExp("^" + source + "(?: (?:please|now|for me))?$", "iu"); }, slots, needs };
}

// What the Mac knows when the request arrives.
export interface FlowContext {
  // The installed apps: the one in front (active), the one Bob worked in last, the named ones, and the ones the
  // library has flows for.
  apps: { id: string; name: string; active: boolean }[];
  // The app in front, by name, also when Bob does not work inside it.
  front?: string;
  lastApp?: string;
  // The website of the page in front.
  site?: string;
  // The web app whose page is in front in a browser, by name, when it has no website of its own: Joint Bob.
  page?: string;
  // The browser the request names, for a page a flow opens.
  browser?: Extract<Step, { kind: "browser" }>["browser"];
  // The browser Bob works in, by its identifier, for work in a page a flow opened.
  works?: string;
  // System Settings by its identifier, when Bob can work on its pages.
  settings?: string;
  // The commands in the menus of the app in front, as paths, when the Mac has listed them.
  menu?: string[];
  // Bob has the models to look at a window after a flow and to press what is left there.
  looks?: boolean;
  // For a request about a calendar: the first day of the week, 1 for Sunday, the calendar the person uses, by name, and the apps
  // that are open, by identifier.
  calendar?: { weekStart: number; own?: string; open: string[] };
  permits(id: string): boolean;
}

export interface FlowMatch {
  // The app and what the flow does, for the flow view.
  name: string;
  steps: Step[];
  // Work in the app's own window, for a Mac whose app lacks what the flow uses.
  fallback?: Extract<Step, { kind: "operate" }>;
  // The app the steps end in, by name.
  app: string;
  // It does the same in whichever app is in front, such as Cut or Undo.
  anyApp?: true;
  // The words the steps took from the request, by its wording alone. A model that reads the request gets what the
  // flow does in `action` and the question for each value in `asks`, and `with` gives the flow with the words it read.
  // `front` says that nothing but the app in front places the request there.
  said?: { action: string; asks: Record<string, string>; values: Record<string, string>; front: boolean; with(values: Record<string, string>): FlowMatch | undefined };
}

// `site`: a page of the topic's website is in front, in a browser.
interface Place { id?: string; name?: string; front: boolean; last: boolean; site: boolean }

const namesOf = (topic: FlowTopic) => [...new Set([lower(topic.app), ...topic.names])].sort((a, b) => b.length - a.length);

// Where the topic's app is on this Mac. A "front" topic stands for whichever app is in front.
function placeOf(topic: FlowTopic, context: FlowContext): Place {
  if (topic.scope === "front") {
    const active = context.apps.find(app => app.active);
    return { id: active?.id, name: active?.name, front: active !== undefined, last: false, site: false };
  }
  const names = namesOf(topic);
  const installed = context.apps.find(app => topic.ids.includes(app.id) || names.includes(lower(app.name)));
  const onSite = (context.site !== undefined && topic.sites.some(site => context.site === site || context.site!.endsWith("." + site)))
    || (context.page !== undefined && names.includes(lower(context.page)));
  const front = installed?.active === true || (context.front !== undefined && names.includes(lower(context.front))) || onSite;
  return { id: installed?.id, name: installed?.name, front, last: installed !== undefined && installed.id === context.lastApp,
    site: onSite && installed?.active !== true };
}

// The request without the words that name the app. In `where` the words say which app the request is for: "in
// Excel, …", "… on Spotify", "open Zoom and …", "search YouTube for …". In `label` the name only stands with it:
// "Slack, all unread", "open my Spotify settings". An everyday word labels nothing, and neither does a name after a
// word such as "for" or "about", where it is what the request is about.
function withoutApp(text: string, topic: FlowTopic): { where: string[]; label: string[] } {
  const app = (names: string[]) => "(?:(?:the|my) )?(?:" + names.map(literal).join("|") + ")(?: (?:desktop )?app(?:lication)?)?";
  const rest = (form: string) => new RegExp(form, "i").exec(text)?.slice(1).join(" ") ?? [];
  const any = app(namesOf(topic)), place = "(?:in|on|inside|within|using|with|from|at|through|via)";
  const where = [rest("^" + place + " " + any + " (.+)$"), rest("^(.+?) " + place + " " + any + "$"),
    rest("^(?:open|launch|start|go to|switch to|bring up|use) " + any + " (?:and then|and|then|to) (.+)$"),
    rest("^(search|check|browse|ask) " + any + " (.+)$")].flat();
  const labels = topic.everyday ? topic.names : namesOf(topic);
  if (!labels.length) return { where, label: [] };
  const about = "(?<!(?:^| )(?:for|about|of|to|with|from|by|like|than|and|or|named|called))";
  return { where, label: [rest("^" + app(labels) + " (.+)$"), rest("^(.+?)" + about + " " + app(labels) + " (.+)$")].flat() };
}

// The topics whose app the words name. A name inside a longer one that is also there does not count: "Google Maps"
// is not Google.
function namedIn(text: string, all: FlowTopic[]): Set<FlowTopic> {
  const words = " " + lower(text) + " ";
  const found = all.flatMap(topic => {
    const name = topic.scope === "app" ? namesOf(topic).find(name => words.includes(" " + name + " ")) : undefined;
    return name ? [{ topic, name }] : [];
  });
  return new Set(found.filter(({ topic, name }) => !found.some(other => other.topic !== topic && other.name !== name
    && (" " + other.name + " ").includes(" " + name + " "))).map(({ topic }) => topic));
}

// "… in Chrome" says where a page opens. It is no part of what is asked of the website.
const browsers = "(?:(?:my|the) )?(?:google chrome|chrome|safari|firefox|edge|brave|(?:default |web )?browser)";
const inBrowser = new RegExp("^(?:in|on|using) " + browsers + ",? |,? (?:in|on|using|with) " + browsers + "$", "i"), browserName = new RegExp("^" + browsers + "$", "i");

// A menu path as the Mac compares it: no invisible marks, no ellipsis, plain apostrophes, any case.
const titled = (path: string) => path.split(" → ").map(part => part.replace(/\p{Cf}/gu, "").trim().replace(/\s*(?:…|\.\.\.)$/, "")
  .replace(/[’‘]/g, "'").toLowerCase()).join(" → ");

// What any app may have is offered only where the app in front has it: "new tab" means nothing in a calculator.
// The Mac lists that app's menus once the rules found nothing else to do, and a flow counts when one of its
// commands is among them. A shortcut every app shares needs no menu.
function offeredIn(topic: FlowTopic, flow: Flow, context: FlowContext) {
  if (topic.scope !== "front") return true;
  const listed = new Set((context.menu ?? []).map(titled));
  const commands = (step: Flow["steps"][number]) => "menu" in step ? step.menu : "type" in step && typeof step.via !== "string" ? step.via : undefined;
  return flow.steps.every(step => commands(step)?.some(path => listed.has(titled(path))) ?? true);
}

// A value that holds a further instruction is not one value: "jazz and then turn it up", or a second sentence. A
// word that only points back, such as "that", is none either: the rules that know the conversation read it.
const pointsBack = /^(?:it|that|this|these|those|them|there|here|the same(?: thing)?|something|anything)$/i;
const further = /[\n]|[.!?] |\b(?:and then|then|afterwards)\b| and (?:open|launch|start|show|search|go|switch|close|quit|turn|set|make|put|send|write|type|play|pause|create|add|find)\b/i;

// `spoken` holds the words of the request, which the words of `text` are among.
function valuesOf(flow: Flow, phrase: Phrase, text: string, spoken: Set<string>): Record<string, string> | undefined {
  if (!phrase.needs.every(words => words.some(word => spoken.has(word)))) return;
  const found = phrase.pattern.exec(" " + text);
  if (!found) return;
  const values: Record<string, string> = {};
  for (const [name, kind] of Object.entries(phrase.slots)) {
    const said = found.groups?.[name]?.trim();
    // A value in a part of the phrase that was left out.
    if (said === undefined) continue;
    const value = kind === "digits" ? said.replace(/\D/g, "") : said;
    if (!value || value.length > 300 || further.test(value) || pointsBack.test(value)) return;
    // Words that go into a field, a link or an address are few and one thing. More of them, or two things joined,
    // may hold a further instruction, such as "and save the first ten in Excel", which is Jev's to read.
    if (kind === "words" && (value.split(" ").length > 5 || / and /i.test(value)) && JSON.stringify(flow.steps).includes("{{" + name + "}}")) return;
    values[name] = value;
  }
  return values;
}

// How people ask for a flow, as text to search in. The name of a value is no word of the request: "{input}" holds "put".
const wording = (flow: Flow) => flow.phrases.join("\n").replace(/\{[a-z:]+\}/g, " ");

// A switch goes two ways, and many apps give both ways one shortcut or one command. Asked one way, as in "mute me" or
// "hide the sidebar", Bob takes only a command the app titles for that way. A shortcut pressed when the switch is
// there already would turn it back: "mute me" must never unmute. Each kind of switch: the words that put something
// on, and the words that put it off.
export type Way = "on" | "off";
const switches: [string[], string[]][] = [
  [["on"], ["off"]],
  [["show", "unhide", "open", "expand"], ["hide", "close", "collapse"]],
  [["unmute", "undeafen"], ["mute", "deafen"]],
  [["start", "enable", "resume", "play"], ["stop", "disable", "pause"]],
  [["enter"], ["exit", "leave"]],
  [["pin", "lock", "freeze", "follow", "archive", "flag", "star", "block", "raise", "up"],
    ["unpin", "unlock", "unfreeze", "unfollow", "unarchive", "unflag", "unstar", "unblock", "lower", "down"]],
];
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);

// The words of each way that a flow's phrases hold, for every kind of switch they hold both ways of.
const turning = new WeakMap<Flow, [string[], string[]][]>();
function switchesOf(flow: Flow): [string[], string[]][] {
  let held = turning.get(flow);
  if (!held) {
    const words = wordsOf(wording(flow));
    held = switches.map(([on, off]): [string[], string[]] => [on.filter(word => words.has(word)), off.filter(word => words.has(word))])
      .filter(([on, off]) => on.length > 0 && off.length > 0);
    turning.set(flow, held);
  }
  return held;
}

// Words that turn any switch, whatever its own words are: "turn on lyrics", "see history", "no shuffling".
const general: [string[], string[]] = [["on", "start", "enable", "show", "see"],
  ["off", "stop", "disable", "hide", "remove", "clear", "cancel", "kill", "no", "without", "undo", "rid", "quit", "minimize", "shrink", "silence"]];

// Which way some words turn the flow's switch: "mute me" is off, "toggle the mic" and "sidebar" are neither. The
// flow's own words count, and the general ones. Two words for off can undo each other, as in "turn off mute", and
// so can one for each way: "unclear" leaves those to work in the window.
export function wayAsked(flow: Flow, text: string): Way | "unclear" | undefined {
  const held = switchesOf(flow), own = new Set(held.flat(2)), words = wordsOf(text);
  if (!held.length || words.has("toggle")) return undefined;
  const kinds: [string[], string[]][] = [...held, [general[0].filter(word => !own.has(word)), general[1].filter(word => !own.has(word))]];
  const said = kinds.map(([on, off]) => [on.some(word => words.has(word)), off.some(word => words.has(word))]).filter(([on, off]) => on !== off);
  if (said.length < 2) return said.length ? (said[0][0] ? "on" : "off") : undefined;
  return said.every(([on]) => on) ? "on" : "unclear";
}

// Whether a menu command can be used for a switch asked one way: its title says that way, as "Hide Sidebar" says
// off, or it ends in an ellipsis and so only opens a dialog. "Shuffle" says neither and is not used.
export function titledFor(flow: Flow, path: string, way: Way | "unclear"): boolean {
  const title = path.split(" → ").at(-1)!.trim();
  return /(?:…|\.\.\.)$/.test(title) || (way !== "unclear" && wayAsked(flow, title) === way);
}

// Whether a step's commands tell the two ways apart: they are titled for each way, as "Show Sidebar" and "Hide
// Sidebar" are. One title that names a way, such as "Always Show Bookmarks Bar", can be a command that switches back.
const apart = (flow: Flow, paths: string[]) => (["on", "off"] as const).every(way => paths.some(path => titledFor(flow, path, way)));

const fill = (text: string, values: Record<string, string>, encode: (value: string) => string = value => value) =>
  text.replace(/\{\{([a-z]+)\}\}/g, (_, name: string) => encode(values[name] ?? ""));

// "Play it" over a film that is being cut is for that film, and the key on the keyboard would start the music. So the app in front plays with a command
// of its own where its menus have one, unless the words name the music.
const players: Record<string, RegExp> = { play: /^(?:play|play ?(?:\/|or) ?pause|start playback)$/i, pause: /^(?:pause|play ?(?:\/|or) ?pause|stop playback)$/i };
function ownPlayer(wanted: string, request: string, context: FlowContext): Step | undefined {
  const front = context.apps.find(app => app.active), name = players[wanted];
  if (!name || !front || !context.permits(front.id) || /\b(?:music|songs?|tracks?|albums?|podcasts?|radio)\b/i.test(request)) return undefined;
  const control = context.menu?.find(path => name.test(path.split(" → ").at(-1)!));
  return control ? { kind: "menu", target: front.id, control } : undefined;
}

// The flow's steps for this Mac, with the values put in. Nothing when the Mac lacks the app a step needs.
function build(topic: FlowTopic, flow: Flow, values: Record<string, string>, place: Place, context: FlowContext, request: string,
  way?: Way | "unclear"): FlowMatch | undefined {
  const steps: Step[] = [];
  // A website has no app of its own: work on it is work in the browser's page.
  const site = topic.scope === "app" && !topic.ids.length;
  const target = site ? undefined : place.id;
  let inApp = false;
  for (const given of flow.steps) {
    // A switch asked one way, in an app that has no command titled for that way: a shortcut alone, or a command
    // that says neither. That is work in the app's window, where Bob sees how the switch stands, and it ends the flow.
    const blind = way !== undefined && ("menu" in given
      ? !(apart(flow, given.menu) && given.menu.some(path => titledFor(flow, path, way))) : "keys" in given);
    const step = blind ? { work: true as const } : given;
    if ("page" in step) {
      // After the "?" a space is written "+", as in the addresses Bob's own search rules make.
      const address = step.page.replace(/\{\{([a-z]+)\}\}/g, (_, name: string, at: number) => {
        const value = encodeURIComponent(values[name] ?? "");
        return step.page.lastIndexOf("?", at) < 0 ? value : value.replace(/%20/g, "+");
      });
      if (address.length > 1000) return;
      steps.push(context.browser ? { kind: "browser", target: address, browser: context.browser } : { kind: "browser", target: address });
    } else if ("bob" in step) steps.push({ kind: "bob", target: "navigate", value: fill(step.bob, values) });
    else if ("view" in step) steps.push({ kind: "bob", target: step.view });
    else if ("media" in step) steps.push(ownPlayer(step.media, request, context) ?? { kind: "media", target: "playback", value: step.media });
    else if ("window" in step) steps.push({ kind: "window", target: "front", value: step.window });
    else if ("folder" in step) steps.push({ kind: "folder", target: step.folder });
    else if ("settings" in step) steps.push({ kind: "settings", target: panes[step.settings], value: step.settings });
    else if ("volume" in step) {
      const level = step.volume === "{{level}}" ? values.level : step.volume;
      if (step.volume === "{{level}}" && !(/^\d{1,3}$/.test(level ?? "") && Number(level) <= 100)) return;
      steps.push({ kind: "volume", target: "output", value: level });
    } else if ("work" in step && topic.scope === "mac") {
      // What the Mac itself is asked, Bob looks up or changes on that page of System Settings.
      if (!context.settings) return;
      steps.push({ kind: "operate", target: context.settings, goal: request });
    } else if ("work" in step && site) {
      if (!context.works || !context.permits(context.works)) return;
      steps.push({ kind: "operate", target: context.works, goal: request });
    } else {
      // Everything else happens in the app itself.
      if (!target || !place.name || !context.permits(target)) return;
      inApp = true;
      if ("open" in step) steps.push({ kind: "open", target: place.name });
      else if ("work" in step) steps.push({ kind: "operate", target, goal: request });
      else if ("link" in step) steps.push({ kind: "link", target, value: fill(step.link, values, encodeURIComponent) });
      else if ("type" in step) {
        const [first, ...others] = typeof step.via === "string" ? [step.via] : step.via;
        steps.push({ kind: "type", target, value: fill(step.type, values), control: first, ...(others.length ? { options: others } : {}),
          ...(step.searchField ? { searchField: step.searchField } : {}), ...(step.submit ? { submit: true } : {}),
          ...(step.names ? { names: step.names } : {}) });
        if (step.everywhere && context.looks) steps.push({ kind: "operate", target, goal: request, everywhere: true });
      } else if ("menu" in step) {
        // A switch asked one way: only the commands titled for it, and neither the shortcut nor the words for a
        // command that is missing, which may be missing because the switch is that way already.
        const paths = (way ? step.menu.filter(path => titledFor(flow, path, way)) : step.menu).map(path => fill(path, values, value => value.replaceAll("→", "")));
        steps.push({ kind: "menu", target, control: paths[0], ...(paths.length > 1 ? { options: paths.slice(1) } : {}),
          ...(step.keys && !way ? { value: step.keys } : {}), ...(step.stay ? { stay: true } : {}), ...(step.else && !way ? { ifMissing: step.else } : {}) });
      } else steps.push({ kind: "keys", target, value: step.keys });
    }
    if (blind) break;
  }
  const app = place.name ?? topic.app;
  return { name: (topic.scope === "app" ? topic.app + " · " : "") + flow.say, steps, app, ...(topic.scope === "front" ? { anyApp: true } : {}),
    ...(inApp && target ? { fallback: { kind: "operate" as const, target, goal: request } } : {}) };
}

// What a flow does and what is asked for each of its values, in the words Jev reads.
const doing = (topic: FlowTopic, flow: Flow) => (topic.scope === "app" ? "In " + topic.app + ": " : "") + flow.say;
const asking = (flow: Flow, name: string) => flow.ask?.[name] ?? "Which words from `request` are the " + name + ", complete and with no extra words?";

// The match together with the words its steps took from the request. Digits are read by code and stay as they are.
function worded(match: FlowMatch, topic: FlowTopic, flow: Flow, phrase: Phrase, values: Record<string, string>, front: boolean,
  again: (values: Record<string, string>) => FlowMatch | undefined): FlowMatch {
  const steps = JSON.stringify(flow.steps);
  const names = Object.keys(values).filter(name => phrase.slots[name] === "words" && steps.includes("{{" + name + "}}"));
  if (!names.length) return match;
  return { ...match, said: { action: doing(topic, flow), front, asks: Object.fromEntries(names.map(name => [name, asking(flow, name)])),
    values: Object.fromEntries(names.map(name => [name, values[name]])), with: read => again({ ...values, ...read }) } };
}

let shipped: FlowTopic[] | undefined;
const library = (topics?: FlowTopic[]) => topics ?? (shipped ??= loadAppFlows());
// How to work in an app by sight, as far as its topic tells.
export function knowHow(app: string) {
  const topic = library().find(({ ids }) => ids.includes(app));
  return { hints: topic?.hints, recipes: topic?.recipes ?? [] };
}
// Reads the library while the process waits for its request.
export const prepareAppFlows = () => { library(); };

// A flow's phrases as patterns, made when a request first needs them.
const compiled = new WeakMap<Flow, Phrase[]>();
function phrasesOf(flow: Flow): Phrase[] {
  let phrases = compiled.get(flow);
  if (!phrases) compiled.set(flow, phrases = flow.phrases.map(phrase => compilePhrase(phrase)));
  return phrases;
}

const quick = (text: string) => text.length <= 200 && !text.includes("\n");
// What is asked of a website, without the browser its page opens in.
const asked = (topic: FlowTopic, text: string) => topic.sites.length ? text.replace(inBrowser, "") : text;

// The flow a request names, with no model. A flow counts when the request names its app, or when its app is in front
// and the phrase holds no words that could be meant for something else. Words to fill in are the weakest claim on a
// request: with a music app in front, "play pause" is the Mac's key and no search for "pause". The website of the page
// in front comes before its browser: "history" on a video site is what was watched there. The app Bob worked in
// last, when it is no longer in front, is Jev's to weigh: "go back" is then for the app the person looks at.
export function matchFlow(request: string, context: FlowContext, topics?: FlowTopic[]): FlowMatch | undefined {
  const text = plain(request);
  if (!quick(text)) return;
  const all = library(topics), spoken = heardIn(text);
  const rests = new Map([...namedIn(text, all)].map(topic => [topic, withoutApp(asked(topic, text), topic)]));
  // A request that says which app it is for is for no other: "play it on YouTube" with Spotify in front. "The Wikipedia page about ferries in Chrome"
  // is for the website all the same.
  const opensIn = inBrowser.test(text) && [...rests.keys()].some(topic => topic.sites.length > 0);
  const placed = [...rests].some(([topic, rest]) => rest.where.length > 0 && !(opensIn && browserName.test(topic.app)));
  let best: { rank: number; match: FlowMatch; topic: FlowTopic } | undefined, tied = false;
  for (const topic of all) {
    const said = asked(topic, text);
    const place = placeOf(topic, context);
    const rest = rests.get(topic);
    const named = rest ? (placed ? rest.where : rest.label) : [];
    const inPlay = topic.scope !== "app" || rest !== undefined || place.front;
    for (const flow of topic.flows) {
      if ((!inPlay && !flow.anywhere) || !offeredIn(topic, flow, context)) continue;
      let found: { rank: number; values: Record<string, string>; said: string; phrase: Phrase } | undefined;
      for (const phrase of phrasesOf(flow)) {
        const kinds = Object.values(phrase.slots);
        const candidates: [number, string][] = named.map(rest => [0, rest]);
        if (!placed && place.front && flow.front !== false && (!kinds.length || flow.front)) {
          candidates.push([topic.scope === "front" ? 4 : kinds.includes("words") ? 5 : place.site ? 1 : 2, said]);
        }
        else if (!placed && (topic.scope === "mac" || (flow.anywhere && !kinds.includes("words")))) candidates.push([3, said]);
        for (const [rank, candidate] of candidates) {
          if (found && found.rank <= rank) continue;
          const values = valuesOf(flow, phrase, candidate, spoken);
          if (values) found = { rank, values, said: candidate, phrase };
        }
      }
      if (!found || (best && best.rank < found.rank)) continue;
      const way = wayAsked(flow, found.said);
      const made = (values: Record<string, string>) => build(topic, flow, values, place, context, request, way);
      const match = made(found.values);
      if (!match) continue;
      // The first flow of a topic wins there. Two topics that fit equally well leave the choice to Jev.
      if (best && best.rank === found.rank) { tied ||= best.topic !== topic; continue; }
      best = { rank: found.rank, match: worded(match, topic, flow, found.phrase, found.values, found.rank === 5 && !place.site, made), topic };
      tied = false;
    }
  }
  return tied ? undefined : best?.match;
}

// The flow for a request that is known to be for one app, the way Jev or the rules placed it: every phrase counts. Without an app it is for the
// app or the page in front.
export function placedFlow(request: string, app: string | undefined, context: FlowContext, topics?: FlowTopic[]): FlowMatch | undefined {
  const text = plain(request);
  if (!quick(text)) return;
  const spoken = heardIn(text);
  for (const topic of library(topics)) {
    if (topic.scope !== "app") continue;
    const place = placeOf(topic, context);
    if (app === undefined ? !place.front : place.id !== app) continue;
    const rest = withoutApp(text, topic);
    for (const candidate of [...rest.where, ...rest.label, text]) {
      for (const flow of topic.flows) {
        for (const phrase of phrasesOf(flow)) {
          const values = valuesOf(flow, phrase, candidate, spoken);
          const made = (values: Record<string, string>) => build(topic, flow, values, place, context, request, wayAsked(flow, candidate));
          const match = values && made(values);
          if (match) return worded(match, topic, flow, phrase, values, false, made);
        }
      }
    }
  }
}

// The flows closest to the request, as routines Jev can pick: the ones of the apps the request names, of the app in
// front and of the app Bob worked in last, and the ones an app offers from anywhere. The Mac's own flows are not
// among them: Jev decides those as its standard actions. `used` hears which one Jev's answer filled in.
export function appRoutines(request: string, context: FlowContext, used: (match: FlowMatch) => void, topics?: FlowTopic[], limit = 8): Routine[] {
  const text = plain(request);
  // An everyday word names its app only where the request says so: "stop the music" is not for the Music app.
  const named = new Set([...namedIn(text, library(topics))].filter(topic => {
    const rest = withoutApp(asked(topic, text), topic);
    return !topic.everyday || rest.where.length + rest.label.length > 0;
  }));
  const entries = library(topics).flatMap(topic => {
    if (topic.scope === "mac") return [];
    const place = placeOf(topic, context);
    // How close the app is to the request: named in it, in front, worked in last, or neither.
    const near = named.has(topic) ? 0 : place.front ? 1 : place.last ? 2 : 3;
    // A flow that waits for the app's name is offered once the request names the app.
    return topic.flows.filter(flow => (near < 3 || flow.anywhere) && (near === 0 || flow.front !== false) && offeredIn(topic, flow, context))
      // Command-W closes whichever document is in front. Keep exact commands in matchFlow and placedFlow,
      // but a model matching by similarity must find the requested window before closing it.
      .filter(flow => !flow.steps.some(step => "keys" in step && step.keys === "cmd+w"))
      .map(flow => ({ topic, flow, place, near }));
  });
  const same = new Set<string>();
  const ranked = rankTopics(entries.map((entry, index) => ({ ...cleanTopic("flow-" + index, {
    description: entry.flow.say, body: wording(entry.flow) }), entry })), text)
    .filter(found => found.score > 0).sort((a, b) => b.score - a.score || a.topic.entry.near - b.topic.entry.near)
    // Two flows of an app that carry out the same steps are one choice: between them Jev would be unsure of either.
    .filter(({ topic: { entry } }) => {
      const steps = entry.topic.name + JSON.stringify(entry.flow.steps);
      if (same.has(steps)) return false;
      same.add(steps);
      return true;
    }).slice(0, limit);
  return ranked.map(({ topic: { entry: { topic, flow, place } } }) => {
    // Jev fills the values every wording of the flow has.
    const wordings = phrasesOf(flow).map(phrase => Object.keys(phrase.slots));
    // A phrase can describe work to do in the window. Only fields used by a step need a value up front.
    const steps = JSON.stringify(flow.steps);
    const needed = wordings[0].filter(name => steps.includes("{{" + name + "}}") && wordings.every(slots => slots.includes(name)));
    const kinds = Object.assign({}, ...phrasesOf(flow).map(phrase => phrase.slots)) as Record<string, Kind>;
    // For a switch a command or a shortcut turns, Jev also says which way the person asked, in the flow's own words
    // for each way.
    const held = flow.steps.some(step => "menu" in step || "keys" in step) ? switchesOf(flow) : [];
    const like = (side: 0 | 1) => "The way these words mean: " + held.flatMap(kind => kind[side]).join(", ");
    const turn: Record<string, RoutineSlot> = held.length ? { way: { kind: "choice", otherwise: "either", values: { on: like(0), off: like(1) },
      say: "It switches something either way. Which way does the person ask for?" } } : {};
    return {
      id: "app-" + topic.name + "-" + flow.id,
      say: doing(topic, flow),
      slots: { ...Object.fromEntries(needed.map(name => [name, { kind: "text" as const, say: asking(flow, name) }])), ...turn },
      plan: values => {
        const said: Record<string, string> = {};
        for (const name of needed) {
          const value = kinds[name] === "digits" ? String(values[name]).replace(/\D/g, "") : String(values[name]);
          if (!value) return {};
          said[name] = value;
        }
        const match = build(topic, flow, said, place, context, request, values.way === "on" || values.way === "off" ? values.way : undefined);
        if (!match) return {};
        used(match);
        return { steps: match.steps, working: match.app };
      },
    };
  });
}

function searchProviders(words: Set<string>) {
  const matches = library().filter(topic => topic.search?.terms.some(term => words.has(term)));
  if (matches.length !== 1) return;
  const topic = matches[0];
  const alternatives = topic.search!.alternatives.map(name => {
    const other = library().find(item => item.name === name);
    if (!other?.sites.length) throw new Error("Unknown search site: " + name);
    return other;
  });
  return [topic, ...alternatives];
}

// Find the appropriate form even when the person has not named a site. Only a page from a
// shipped topic can open. The complete task always follows it into the browser.
export function searchSite(request: string, context: FlowContext) {
  const text = plain(request).replace(inBrowser, "");
  const words = wordsOf(text);
  const sites = searchProviders(words);
  if (!sites) return;
  const topic = sites[0], search = topic.search!;
  const named = [...namedIn(text, library())].filter(item => item.sites.length);
  if (named.length > 1 || named.some(item => !sites.includes(item))) return;
  const current = sites.find(item => placeOf(item, context).site);
  const selected = named[0] ?? current ?? topic;
  const home = siteHome(lower(selected.app));
  if (!home) return;
  const flow = selected.flows.find(item => item.ask && item.steps.some(step => "work" in step)
    && phrasesOf(item).some(phrase => phrase.needs.every(group => group.some(word => words.has(word)))));
  const sentence = selected.search?.sentence;
  return {
    home, current: selected === current, action: "On " + selected.app + ", " + search.action, asks: flow?.ask ?? {},
    ...(sentence ? { sentence: { example: sentence.example, page: (words: string) => sentence.page.replace("{{input}}", encodeURIComponent(words)) } } : {}),
    page(values: Record<string, string>) {
      if (!flow || !Object.keys(flow.ask!).every(name => values[name])) return home;
      const step = build(selected, flow, values, placeOf(selected, context), context, request)?.steps[0];
      return step?.kind === "browser" ? step.target : home;
    },
  };
}

// A switch carries only the user's task to a known site. Untrusted page text supplies no addresses.
export function otherSite(request: string, change: string, context: FlowContext) {
  const sites = searchProviders(wordsOf(request));
  if (!sites) return;
  const named = /^(?:use|try|switch to|go to|open|search (?:on|with)) (?:the )?(.+?)(?: instead)?$/i.exec(plain(change));
  const another = /\b(?:try|use|switch to|go to|(?:search|look|check)(?: on| in| at)?) (?:a |the )?(?:another|different|other) (?:web ?site|site)\b/i.exec(change);
  const current = sites.find(site => placeOf(site, context).site);
  const switchOnly = another && /^(?:$|[,.!?]| (?:if|please|instead|because|for (?:this|that|it|the same))\b)/i.test(change.slice(another.index + another[0].length));
  const next = switchOnly && !/\b(?:not|don['’]t|never|avoid)\b/i.test(change.slice(0, another.index)) && current
    ? sites.find(item => item !== current)
    : named && sites.find(item => namesOf(item).includes(lower(named[1])));
  if (!next) return;
  const address = siteHome(lower(next.app));
  if (address) return { address, current: next === current };
}

// Use the declared home page, or just the origin of a site flow. Never interpolate unfinished speech.
export function siteHome(name: string): string | undefined {
  const topics = library().filter(topic => topic.sites.length && namesOf(topic).includes(name));
  if (topics.length !== 1) return;
  const topic = topics[0];
  const home = topic.flows.find(flow => flow.id === "home")?.steps[0];
  for (const step of [home, ...topic.flows.flatMap(flow => flow.steps)]) {
    if (!step || !("page" in step)) continue;
    const url = URL.parse(step.page);
    if (url?.protocol !== "https:" || !topic.sites.includes(url.hostname.replace(/^www\./, ""))) continue;
    return step === home && !step.page.includes("{{") ? url.href : url.origin + "/";
  }
}

// The name of a website Bob knows, by its address: "etsy.com" is Etsy. Several can share an address, such as Google and its maps, and then it is the
// one the address is called after.
export function siteOf(address: string): string | undefined {
  const host = address.replace(/^www\./, ""), topics = library().filter(topic => topic.sites.includes(host));
  const topic = topics.length === 1 ? topics[0] : topics.find(({ app }) => lower(app) === host.split(".")[0]);
  return topic && lower(topic.app);
}

// The website in front by the names people use for it, and how its tab is closed: "close YouTube" is about that tab alone.
export function pageInFront(context: FlowContext) {
  const names = library().filter(topic => topic.sites.length && placeOf(topic, context).site).flatMap(namesOf);
  const close = names.length ? matchFlow("close this tab", context) : undefined;
  return close && { names, close: close.steps };
}

// The search of a website whose topic has one: its name, and the page that shows the results for some words. Where the search is work in the page,
// as in Trello, there is no such page.
export function siteSearch(name: string, context: FlowContext, request: string) {
  const topics = library().filter(topic => topic.sites.length && namesOf(topic).includes(name));
  const [topic] = topics, flow = topics.length === 1 ? topic.flows.find(({ id, steps: [first] }) => id === "search" && "page" in first && first.page.includes("{{")) : undefined;
  return flow && { app: topic.app, page(input: string) {
    const step = build(topic, flow, { input }, placeOf(topic, context), context, request)?.steps[0];
    return step?.kind === "browser" ? step.target : undefined;
  } };
}

// The calendar a request is about: the one it names, the one in front, the person's own, one that is open, or the Mac's.
export function calendarOf(request: string, context: FlowContext, topics?: FlowTopic[]) {
  const words = " " + lower(plain(request)) + " ", { own = "", open = [] } = context.calendar ?? {};
  const found = library(topics).flatMap(topic => {
    const place = placeOf(topic, context), names = namesOf(topic);
    if (!topic.calendar || !place.id && !topic.sites.length) return [];
    // "In the calendar" names no app, though one is called so.
    const named = names.some(name => !(topic.everyday && name === lower(topic.app)) && words.includes(" " + name + " "));
    const rank = [named, place.front, names.includes(lower(own)), place.id !== undefined && open.includes(place.id), place.id !== undefined].indexOf(true);
    return rank < 0 ? [] : [{ app: topic.app, id: place.id, names, near: named || place.front, commands: topic.calendar, rank }];
  });
  return found.sort((a, b) => a.rank - b.rank)[0];
}

// The websites the words name, in that order. None when they name one by an everyday word.
export function namedWebsites(request: string): string[] {
  const text = plain(request).replace(inBrowser, ""), words = " " + lower(text) + " ";
  const named = [...namedIn(text, library())].filter(topic => topic.sites.length)
    .map(topic => ({ topic, at: words.indexOf(" " + namesOf(topic).find(name => words.includes(" " + name + " ")) + " ") }));
  return named.some(({ topic }) => topic.everyday) ? [] : named.sort((a, b) => a.at - b.at).map(({ topic }) => lower(topic.app));
}

// What people call the apps of the library, by identifier: "zoom" is zoom.us.
export function appAliases(topics?: FlowTopic[]): Record<string, string[]> {
  const aliases: Record<string, string[]> = {};
  for (const topic of library(topics)) for (const id of topic.ids) aliases[id] = namesOf(topic);
  return aliases;
}

// The installed apps of the library that the request names, by any of the names people use for them.
export function namedApps(request: string, have: FlowContext["apps"], topics?: FlowTopic[]) {
  const named = [...namedIn(plain(request), library(topics))];
  return have.filter(app => named.some(topic => topic.ids.includes(app.id)));
}

// The built-in flows for the workflow library in Settings: one line that names the apps, or the flows a search finds.
export function builtInFlows(query = "", topics?: FlowTopic[]) {
  const all = library(topics);
  const source = "Built in";
  if (!query.trim()) {
    const count = all.reduce((sum, topic) => sum + topic.flows.length, 0);
    return [{ title: "Search for an app to see what Bob does there: " + all.map(topic => topic.app).join(", "), tags: ["app", count + "-flows"], source }];
  }
  const entries = all.flatMap(topic => topic.flows.map(flow => ({ topic, flow })));
  return searchTopics(entries.map((entry, index) => ({ ...cleanTopic("flow-" + index, {
    description: entry.topic.app + " · " + entry.flow.say, body: wording(entry.flow) }), entry })), query)
    .slice(0, 60).map(({ description, entry }) => ({ title: description, tags: ["app", entry.topic.name], source }));
}
