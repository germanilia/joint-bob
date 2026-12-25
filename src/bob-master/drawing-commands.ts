// What the person says about drawings on their screen, read by rule: "draw a sailing boat on my desktop", "circle the total", "erase
// the sun". No model is asked, so it starts at once, also while Bob works on something else.
import type { Step } from "./core.js";

type DrawingStep = Extract<Step, { kind: "draw" | "erase" }>;
// What is on the screen: the parts drawn there by name, and whether the last request was about them.
export interface Drawn { parts: string[]; last: boolean }

const screen = "(?:(?:whole|entire|mac|computer) )?(?:screen|desktop|wallpaper|display|monitor|desktop background|background)\\b";
const onScreen = "(?:on|onto|over|across|in|from|off) (?:(?:my|the|this|your) )?" + screen;
const whole = (pattern: string) => new RegExp("^(?:" + pattern + ")$", "i");
const has = (pattern: string) => new RegExp("\\b" + pattern + "\\b", "i");
const placed = has(onScreen);

// "Draw up a contract", "draw the curtains", "draw a conclusion": nothing for a pen. "Draw a chart from these numbers" is for a sheet.
const noPen = /^(?:up|out|on|upon|from|down|near|closer|back|attention|money|cash|blood|breath|water|inspiration|lots|straws|a (?:conclusion|distinction|comparison|parallel|bath|blank|salary|card|name|winner|crowd)|conclusions|parallels|(?:the |my )?(?:curtains?|blinds?|shades?))\b/i;
const fromNumbers = /^(?:an? |the |some )?(?:\w+ ){0,2}(?:chart|graph|plot|histogram|table)\b/i;
// A place inside a document is for the app that shows it.
const inDocument = /\b(?:in|into|to) (?:the|this|that|my|a|an) (?:new )?(?:document|doc|slides?|presentation|deck|sheet|spreadsheet|table|note|e-?mail|cell|file|project|layer|board|canvas)\b/i;

const marks = "(?:circles?|rings?|box(?:es)?|rectangles?|squares?|frames?|borders?|arrows?|lines?|outlines?|ovals?|(?:check ?)?marks?|cross(?:es)?|x)";
const beside = "(?:around|round|through|under|underneath|beneath|below|above|over|next to|beside|between|at|to|towards?|from|pointing (?:at|to))";
// Something that is to be seen there already is meant, so the model needs a picture of the screen.
const seen = [has(marks + " " + beside + " (?:the|this|that|these|those|my|your|each|every|all|both)\\b(?! " + screen + ")"),
  has("(?:the|that|this|my) [^,.]+? (?:in|on|of|from) (?:my|the|this|that) (?:wallpaper|background|picture|photo|image|page|website|window)")];
const marking = whole("(?:outline|trace|circle|encircle|underline|highlight|mark|cross out|point (?:to|at)|label) .+");
// These words are for the pen even without "on my screen".
const circling = whole("(?:circle|encircle) (?:the|this|that|these|those|my|your|each|every|all|both|where) .+");
const making = whole("(?:paint|make|create|do|put)(?: me| us)? (?:an?|the|some|another|this)(?: [\\w'-]+){0,3} (?<what>drawing|sketch|doodle|painting|picture|illustration|cartoon|smiley|face|heart|star)\\b.*");

const everything = whole("|everything|all|all of (?:it|that|them|this)|(?:the |my |your |that |this |all (?:the |my |your )?)?(?:(?:whole|entire|last) )?"
  + "(?:drawings?|pictures?|sketch(?:es)?|doodles?|paintings?|artwork|art|outlines?|lines|marks|screen|desktop|display)");
const pronoun = whole("|that|it|this|them|those|everything|all|all of (?:it|that|them|this)");
const erasing = /^(?:(?<verb>erase|rub out|wipe|clear|clean|remove|delete|hide|get rid of|take (?:away|down|off))(?: (?:off|away|up|out|down))?(?: (?<what>.+?))?(?: (?:off|away|up|out|down))?|(?:take|get) (?<taken>.+?) (?:off|away|down|out)(?: (?:(?:of|from) )?(?:the|my) (?:screen|desktop))?)$/i;

// A further instruction, which is no part of the drawing before it.
const another = /^(?:open|launch|start|close(?! to\b)|quit|exit|hide|minimi[sz]e|maximi[sz]e|bring|switch|go|navigate|visit|search|google|find|play|pause|resume|stop|turn|mute|unmute|send|reply|e-?mail|read|check|tell|answer|call|save|remind|schedule|scroll|click|press|type|copy|paste|summari[sz]e|translate|what|who|when|why|how)\b/i;
const pen = /^(?:erase|draw|sketch|doodle|scribble|outline|trace|circle|encircle)\b/i;

// One word for a thing and for several of them: "the sails" are the left sail and the right sail.
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ")
  .filter(word => word && !/^(?:the|my|your|that|this|those|these|all|both|and|of|an?)$/.test(word)).map(word => word.length > 3 ? word.replace(/(?<=[^s])s$/, "") : word);
// Which one of several, and not what: "left", "main", "two".
const which = /^(?:left|right|top|bottom|upper|lower|front|back|big|small|large|first|second|new|main|base|background|detail|line|one|two|three|four|five|\d+)$/;
// What a part belongs to: "car" for the "car left wheel".
const thing = (part: string) => words(part).find(word => !which.test(word));
/** What a drawing shows, in the words of its parts: "boat, hull, sail" for "boat hull" and "boat left sail". */
export const shows = (parts: string[]) => [...new Set(parts.flatMap(words).filter(word => !which.test(word)))].slice(0, 20).join(", ");

const drawStep = (value: string, target: "screen" | "picture" = "screen"): DrawingStep => ({ kind: "draw", target, value });
// "On my desktop" only says where, and Bob draws there anyway. While the person speaks, the last word can be in pieces: "on my deskt".
function without(place: string) {
  const [, rest, last = ""] = /^(.+?) on(?:to)?(?: (?:my|the|this|your)(?: (?:whole|entire|mac|computer))?(?: ([a-z]+))?)?$/i.exec(place) ?? [];
  return rest && ["screen", "desktop", "wallpaper", "display", "monitor"].some(word => word.startsWith(last.toLowerCase())) ? rest : place;
}

function erased(clause: string, drawn: Drawn): DrawingStep | undefined {
  const groups = erasing.exec(clause)?.groups;
  if (!groups || !drawn.parts.length) return;
  const verb = groups.verb ?? "take", what = (groups.what ?? groups.taken ?? "").replace(new RegExp("(?:^| )" + onScreen + "$", "i"), "");
  // "Remove that" can be about anything on the screen, unless the drawing came last. "Erase that" is about the drawing.
  const sure = drawn.last || /^(?:erase|rub out|wipe)$/i.test(verb);
  if (pronoun.test(what) ? sure : everything.test(what)) return { kind: "erase", target: "screen" };
  if (!sure || pronoun.test(what)) return;
  const options = [...new Set(what.split(/,? and |, /i).flatMap(one => {
    const asked = words(one);
    return drawn.parts.filter(part => asked.length > 0 && asked.every(word => words(part).includes(word)));
  }))];
  if (options.length) return { kind: "erase", target: "screen", options };
  return drawn.last && /^(?:erase|rub out|wipe)$/i.test(verb) ? drawStep(clause) : undefined;
}

function drawing(clause: string, apps: string[]): DrawingStep | undefined {
  const onIt = placed.test(clause);
  if (inDocument.test(clause) || apps.some(app => has("(?:in|into|with|using) (?:the |my )?" + app.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(clause))) return;
  if (marking.test(clause)) return onIt || circling.test(clause) ? drawStep(clause, "picture") : undefined;
  const what = /^(?:draw|sketch|doodle|scribble)(?: (?:me|us|for me))? (.+)$/i.exec(clause)?.[1], made = making.exec(clause)?.groups?.what;
  const asks = what ? !noPen.test(what) && (onIt || !fromNumbers.test(what))
    : made ? onIt || /^(?:drawing|sketch|doodle|painting)$/i.test(made) || /^paint /i.test(clause)
    : onIt && /^write (?!.*\b(?:notes?|files?|documents?|lists?|letter|e-?mails?)\b).+/i.test(clause);
  if (!asks) return;
  return seen.some(pattern => pattern.test(clause)) ? drawStep(clause, "picture") : drawStep(without(clause));
}

// More about the drawing that is there: "make it bigger", "add a tree next to it", "color the sun red".
function changed(clause: string, drawn: Drawn): DrawingStep | undefined {
  if (!drawn.last || !drawn.parts.length || !/^(?:make|color|colour|paint|fill|move|shift|turn(?!.* (?:up|down|on|off)$)|rotate|change|replace|add|give|put|enlarge|shrink)\b/i.test(clause)) return;
  const things = [...new Set(drawn.parts.flatMap(part => thing(part) ?? []))];
  return has("(?:it|them|its|(?:the|that|this) (?:drawing|picture|sketch|doodle|painting|outline))").test(clause)
    || things.some(one => has("(?:the|its|his|her|every|each|both|all) (?:\\w+ )?" + one + "(?:e?s)?").test(clause)) ? drawStep(clause) : undefined;
}

/** What `text` says about drawings, or nothing when it says nothing about them: their steps, and what else the person asks for, before and
 * after them. `apps` are the names of the apps this Mac has, and `other` tells a command that is none for the pen. */
export function drawingCommand(text: string, drawn: Drawn, apps: string[], other: (clause: string) => boolean): { steps: Step[]; before?: string; after?: string } | undefined {
  const begins = (clause: string) => another.test(clause) || pen.test(clause) || other(clause);
  // A clause goes on until a further instruction begins: "draw a cat and a dog", "draw a cat and open Notes".
  const pieces = text.replace(/[\s.,!?]+$/, "").split(/(,? (?:and then|and|then) |[,.;!?] )/i), clauses = [pieces[0]];
  for (let at = 1; at < pieces.length; at += 2) {
    const next = pieces[at + 1].replace(/^(?:(?:now|so|okay|ok|please|just|also)[, ]+)+/i, "");
    if (begins(next)) clauses.push(next);
    else clauses[clauses.length - 1] += pieces[at] + pieces[at + 1];
  }
  const read = clauses.map(clause => ({ clause, step: other(clause) ? undefined : erased(clause, drawn) ?? drawing(clause, apps) ?? changed(clause, drawn) }));
  const first = read.findIndex(part => part.step), last = read.length - 1 - [...read].reverse().findIndex(part => part.step);
  // Something else in between is for a model to read.
  if (first < 0 || read.slice(first, last + 1).some(part => !part.step)) return;
  const steps: DrawingStep[] = [];
  for (const { step } of read.slice(first, last + 1)) {
    const before = steps.at(-1);
    // One drawing in several sentences is one for the model as well.
    if (before?.kind === "draw" && step!.kind === "draw" && before.target === step!.target) before.value += " and " + step!.value;
    else steps.push({ ...step! });
  }
  // "That looks nice, now erase it": the words before it ask for nothing.
  const rest = (some: typeof read) => some.map(part => part.clause).filter(begins).join(" and ") || undefined;
  return { steps, before: rest(read.slice(0, first)), after: rest(read.slice(last + 1)) };
}
