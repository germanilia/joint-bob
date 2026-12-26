// What the person says about windows is read by rule. No model is asked, so it starts at once, also while Bob works on
// something else: "make the Blender window just the left side of the display", "minimize Keynote and let's bring Numbers
// to being full screen".
import type { Step } from "./core.js";

type Place = NonNullable<Extract<Step, { kind: "window" }>["value"]>;

const side = "(?:[- ]?hand)?(?: (?:side|half|part|edge))?", ofScreen = "(?: (?:of|on) (?:the |my )?(?:screen|display|desktop|monitor))?";
const words = (pattern: string) => new RegExp("^(?:" + pattern + ")" + ofScreen + "$");
const places: [RegExp, Place][] = [
  [words("(?:top|upper)[- ]left(?: (?:corner|quarter))?|left (?:top|upper) corner"), "top-left"],
  [words("(?:top|upper)[- ]right(?: (?:corner|quarter))?|right (?:top|upper) corner"), "top-right"],
  [words("(?:bottom|lower)[- ]left(?: (?:corner|quarter))?|left (?:bottom|lower) corner"), "bottom-left"],
  [words("(?:bottom|lower)[- ]right(?: (?:corner|quarter))?|right (?:bottom|lower) corner"), "bottom-right"],
  [words("(?:left|first) third"), "left-third"],
  [words("(?:middle|center|centre) third"), "middle-third"],
  [words("(?:right|last) third"), "right-third"],
  [words("left two[- ]thirds"), "left-two-thirds"],
  [words("right two[- ]thirds"), "right-two-thirds"],
  [words("left" + side), "left"],
  [words("right" + side), "right"],
  [words("(?:top|upper)(?: (?:half|part|side))?"), "top"],
  [words("(?:bottom|lower)(?: (?:half|part|side))?"), "bottom"],
  [words("cent(?:er|re)|middle"), "center"],
  [/^full[- ]?screen(?: mode)?$/, "fullscreen"],
  [words("(?:full|whole|entire|maximum) (?:width|size|screen|display|desktop|monitor|window|thing)|maximi[sz]ed|as (?:big|large|wide) as (?:possible|it (?:gets|goes|can be))"), "fill"],
  [/^(?:fill|cover|take up|use)(?: up)? (?:the |my )?(?:whole |entire |full )?(?:screen|display|desktop|monitor)$/, "fill"],
];
const sizes: [RegExp, Place][] = [
  [/^(?:(?:a (?:little|bit|little bit)|somewhat|much) )?(?:bigger|larger|wider)$/, "larger"],
  [/^(?:(?:a (?:little|bit|little bit)|somewhat|much) )?(?:smaller|narrower)$/, "smaller"],
];
// What stands between the window and its place: "… to be just the left side".
const between = /^(?:just|only|now|should|to|be|being|become|is|in|into|on|onto|at|over|up|down|back|open|take|takes|taking|use|using|go|going|cover|covering|occupy|fill|filling|the|a|my|its|so|that|it|it's) /;
// "It" can be anything in a window: "move it to the left". These words are said of a window alone.
const ofWindows = /\b(?:full|whole|entire|maximum|maximi[sz]ed|half|third|thirds|quarter|corner|hand|screen|display|desktop|monitor|window|big|large|wide)\b/;

const opener = new RegExp("^(?:(?:and|then|so|now|okay|ok|all right|alright|right|also|actually|in fact|just|please|hey|well|yes|yeah|great|nice|perfect|cool|meanwhile|next"
  + "|while (?:you(?:'re| are)|it(?:'s| is)) (?:doing|working on|at|busy with) (?:that|this|it)|while you do (?:that|this|it)|while you work"
  + "|(?:let's|let us|you can|can you|could you|would you|will you|you should|i(?: would|'d) like you to|i (?:want|need) you to)(?: (?:just|also|now|please))?|go ahead(?: and)?)(?:[, ]+|$))+");
const closer = /(?:,? (?:please|for now|for me|right now|now|again|as well|too|thanks|thank you|instead|a bit|real quick))+$/;

const placing = "(?:make|put|move|snap|place|bring|set|have|get|pull|let|send|shift|stretch|resize|dock|pin|open|launch|start|show(?: me)?|keep|fit|drag|take|slide|position|arrange|expand|switch|give"
  + "|i (?:want|need|would like)|i'd like)(?: (?:up|over|out|to))? ";
const pronoun = "(?:the|this|that|my) (?:(?:current|front|active|whole) )?window|this one|it|this|that";

type Parsed = { steps: Step[]; app?: string };
// What is on the screen: the app in front, the apps that are open, and the website a browser shows there, by the names people use for
// it, with the steps that close its tab. `closed` is what the request before took off the screen.
export interface Screen { front?: string; open?: string[]; page?: { names: string[]; close: Step[] }; closed?: "window" | "app" }
// The apps by every name people use for them, and the words a recognizer wrote in place of such a name.
interface Names extends Screen { known: Map<string, string>; heard: Map<string, string> }

const windowStep = (value: Place): Step => ({ kind: "window", target: "front", value });

function placeIn(rest: string, sized: boolean): Place | undefined {
  for (let left = rest; ;) {
    const found = [...places, ...(sized ? sizes : [])].find(([pattern]) => pattern.test(left));
    if (found) return found[1];
    const shorter = left.replace(between, "");
    if (shorter === left) return;
    left = shorter;
  }
}

// How many letters have to change to make one word of the other.
function apart(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (const [i, letter] of [...a].entries()) {
    const next = [i + 1];
    for (let at = 1; at <= b.length; at++) next.push(Math.min(row[at - 1] + (letter === b[at - 1] ? 0 : 1), row[at] + 1, next[at - 1] + 1));
    row = next;
  }
  return row[b.length];
}

// A recognizer writes a short name the way it sounds: "close chest" for Chess. Such words name the one open app that comes close:
// it begins with the same letter, and one letter in four is another. "Note" and "page" are words of their own.
const plural = (word: string) => word.endsWith("s") ? undefined : word + "s";
function misheard(request: string, known: Map<string, string>, open: string[]) {
  const said = request.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" "), heard = new Map<string, string>();
  const names = [...known].filter(([, app]) => open.includes(app));
  for (const length of new Set(names.map(([name]) => name.split(" ").length))) {
    for (let at = 0; at + length <= said.length; at++) {
      const words = said.slice(at, at + length).join(" ");
      const near = new Set(names.filter(([name]) => name[0] === words[0] && name !== plural(words) && words !== plural(name) && apart(words, name) <= name.length / 4).map(([, app]) => app));
      if (!known.has(words) && near.size === 1) heard.set(words, [...near][0]);
    }
  }
  return heard;
}

const bare = (said: string) => said.toLowerCase().replace(/[‘’]/g, "'").replace(/[\s.,!?;:]+$/, "").trim().replace(opener, "").replace(closer, "");

// Whether words only answer the question that ended the answer before: a yes or a no, or one of the answers that were offered after it. "TextEdit asks: Do you
// want to keep this new document? Delete, Cancel, Save". The menus of the app hold such words too: "no" chose "Revert To → No Document", and "delete it" Edit → Delete.
const spoken = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const yesOrNo = new Set(spoken("yes yeah yep yup sure ok okay no nope nah not don never keep save saving discard drop throw leave cancel"));
const besideThem = new Set(spoken("t s it that this them the one do please thanks thank you just then so well as is mind all away open without changes document file bob"));
// The answers offered after the question that ended `told`: "" where it named none, and undefined where nothing was asked.
const offeredIn = (told: string) => /\?\s*([^?\n“”"]{0,80})$/.exec(told.trim())?.[1];
// "TextEdit asks: …" is what the person hears where a window that Bob closes, or an app that quits, asks something first.
export const appAsks = (told: string) => /(?:^|\n)[^\n]+ asks: [^\n]*$/.test(told);
export function answersLast(words: string, told: string) {
  const offered = offeredIn(told), said = spoken(words);
  if (offered === undefined || said.length > 8) return false;
  const answers = new Set([...yesOrNo, ...spoken(offered)]);
  return said.some(word => answers.has(word)) && said.every(word => answers.has(word) || besideThem.has(word));
}

// Whether words only call off what is not there to be called off: nothing runs, and the person was asked nothing, or by Bob who they mean. Passed on to the window in
// front, "cancel" closed it. "Cancel that" can also mean to undo what was done.
export function dropsNothing(words: string, told: string) {
  const offered = offeredIn(told), said = bare(words);
  return !appAsks(told) && !offered && /^(?:cancel|stop|abort)$/.test(said) || !appAsks(told) && offered === "" && /^(?:cancel|stop|leave) (?:it|that)$/.test(said);
}

// What the request before closed, by the last line of its answer: "Closed the Notes window.", "Quit Chess.", "Chess is closed."
export function closedLast(earlier: string, outcome: string): Screen["closed"] {
  const last = outcome.trim().split("\n").at(-1)!;
  if (/^Closed (?:“|(?:the|one|your|this|all|both) )/.test(last)) return "window";
  return /^Quit /.test(last) || / is closed\.$/.test(last) && /(?:^|\b(?:and|then|now|please) )(?:close|shut|quit|exit)\b/i.test(earlier) ? "app" : undefined;
}
// "And this one too" after that takes one more off the screen. The planning model closed two, or quit the whole app.
const onceMore = /^(?:(?:this|that|the (?:next|other|second))(?: (?:one|window|app))?|(?:the )?(?:one|window) (?:behind|under|underneath|below|after)(?: (?:it|that|this))?|(?:once|one) more(?: time)?|again)$/;

// One command: "bring Numbers to the right half". `before` is the command before it, whose app "it" then means.
function command(said: string, screen: Names, before?: Parsed): Parsed | undefined {
  const { known: apps, heard, front } = screen;
  const clause = bare(said);
  if (!clause) return before ?? { steps: [] };
  const names = [...apps.keys(), ...heard.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // "The numbers" are those in a table, and "the Numbers window" is one of the app. "The calculator" is always the app.
  const app = "(?:(?<the>(?:my|the|your) )?(?<app>" + (names.join("|") || "(?!)") + ")(?:'s)?(?<window> (?:windows?|app|application))?)";
  const object = "(?:" + app + "|(?<it>" + pronoun + "))";
  const read = (pattern: string) => {
    const groups = new RegExp("^(?:" + pattern + ")$").exec(clause)?.groups;
    return groups?.the && !groups.window && (groups.app!.endsWith("s") || heard.has(groups.app!)) ? undefined : groups;
  };
  const named = (groups: Record<string, string | undefined>) => groups.app === undefined ? undefined : apps.get(groups.app) ?? heard.get(groups.app);
  // A window is placed once its app is in front.
  const placed = (name: string | undefined, value: Place): Parsed => ({ app: name ?? before?.app,
    steps: [...(name && name !== before?.app ? [{ kind: "open", target: name } as const] : []), windowStep(value)] });

  const put = read(placing + object + " (?<rest>.+)") ?? read(app + " (?<rest>.+)");
  const known = put?.app !== undefined || put?.it?.endsWith("window") === true || before !== undefined;
  const place = put && (known || ofWindows.test(put.rest!)) ? placeIn(put.rest!, put.it === undefined || put.it.endsWith("window")) : undefined;
  if (place) return placed(named(put!), place);
  if (put && /^(?:(?:down|in|into|to) )*(?:the )?dock$/.test(put.rest!)) return away(named(put), front, before);

  const whole = read("(?:maximi[sz]e|enlarge)(?: " + object + ")?");
  if (whole) return placed(named(whole), "fill");
  const leave = read("(?:exit|leave|get out of|end) full[- ]?screen(?: mode)?(?: (?:in|on|for|of) " + object + ")?");
  if (leave) return placed(named(leave), "exit-fullscreen");
  const small = read("(?:minimi[sz]e|put away)(?: " + object + ")?");
  if (small) return away(named(small), front, before);
  const hidden = read("hide " + app);
  if (hidden) return { steps: [{ kind: "hide", target: named(hidden)! }] };
  const page = /^(?:close|shut|exit)(?: (?:down|out of))? (?:the |my )?(.+?)(?: (?:tab|page|web ?site|site))?$/.exec(clause)?.[1];
  if (page && screen.page?.names.includes(page)) return { steps: screen.page.close };
  const shut = read("(?<verb>close|shut|quit|exit)(?: (?:down|out of|up|off))? " + object + "(?: (?:down|up|off|completely))?");
  if (shut) return gone(shut, named(shut), front, before);
  const shown = read("(?:open|launch|start|bring|pull|get|show|switch to|go to|put)(?: (?:up|back|over|out))*(?: me)? " + app + "(?: (?:up|back|forward|over|out))*");
  if (shown) return { app: named(shown)!, steps: [{ kind: "open", target: named(shown)! }] };
}

// The window in front goes into the Dock. An app behind it is hidden: to put its window into the Dock it would have to come
// forward first.
function away(name: string | undefined, front: string | undefined, before?: Parsed): Parsed {
  const app = name ?? before?.app;
  return app === undefined || (before?.app ?? front) === app ? { steps: [windowStep("minimize")] } : { steps: [{ kind: "hide", target: app }] };
}

// "Close Chess" is about the app: of several windows it closes the one in front, and with the last one the app goes. "Close the Chess
// window" is about that window alone. "Close it" can be anything in the window in front, unless a command before it named an app.
function gone(said: Record<string, string | undefined>, name: string | undefined, front: string | undefined, before?: Parsed): Parsed | undefined {
  const app = name ?? before?.app, what = said.window ?? said.it ?? "";
  if (what.endsWith("windows")) return;
  if (what.endsWith("window")) return { steps: [...(name && name !== (before?.app ?? front) ? [{ kind: "open", target: name } as const] : []), windowStep("close")] };
  if (app) return { steps: [{ kind: "quit", target: app, ...(/close|shut/.test(said.verb!) ? { value: "window" as const } : {}) }] };
}

// What the person calls the window they close or put away, when it is a name: "chest" in "now close chest". With an article, as in "the
// recipe" or "this tab", it is something in the window in front.
function windowName(request: string): string | undefined {
  const said = /(?:^|[\s,.;!?])(?:close|shut|quit|exit|minimi[sz]e)(?: (?:down|out of|up|off))? ([^,.;!?]+)/i.exec(request)?.[1].split(/ (?:and|then|but|so|for|in|on|before|after|when|while|if|because) /i)[0].replace(closer, "");
  return said && !/^(?:the|this|that|these|those|my|your|our|its?|them|both|all|every\w*|each|an?|any\w*|other|another|one|some\w*|what\w*|windows?|tabs?|pages?|apps?|documents?|files?|down|up)\b/i.test(said)
    ? said.slice(0, 160) : undefined;
}

// A step that takes the window in front away carries the name the person said, and the Mac looks whether that window has it.
export function titled(step: Extract<Step, { kind: "window" }>, request: string): Step {
  const title = step.value === "close" || step.value === "minimize" ? windowName(request) : undefined;
  return title ? { ...step, title } : step;
}

// The commands of one sentence, or nothing when it asks for anything else as well.
function sentenceCommands(sentence: string, screen: Names): Step[] | undefined {
  const steps: Step[] = [];
  let before: Parsed | undefined, verb = "";
  for (const clause of sentence.replace(/\bgo ahead and /gi, "").split(/,? (?:and then|and|then) |, /i)) {
    // "Close Notes and Numbers" says the word for both once.
    const parsed = command(clause, screen, before) ?? (verb ? command(verb + " " + clause, screen, before) : undefined);
    if (!parsed) return;
    verb = /\b(?:close|shut|quit|exit|hide|minimi[sz]e)\b/i.exec(clause)?.[0] ?? verb;
    if (parsed !== before) steps.push(...parsed.steps);
    if (parsed.app) before = parsed;
  }
  // Opening an app is no matter of windows, and other rules read it.
  return steps.some(step => step.kind !== "open") ? steps : undefined;
}

export const closes = (step: Step) => step.kind === "quit" || step.kind === "window" && step.value === "close";
// Whether to save, said with the closing: "and don't save it". What the app asks before it closes is answered from the whole request.
const orSaves = new RegExp("[,.;]?\\s+(?:(?:and|but|just|please|then) )*(?:without (?:saving|keeping)|(?:don['’]?t|do not) (?:save|keep)|discard|save)"
  + "(?: (?:it|this|that|them|anything|(?:(?:any|all) of )?(?:(?:the|my|its|any|all) )*(?:changes|documents?|files?|work|edits)))?(?:,? please)?[.!]*$", "i");

// The steps for what `request` says about windows, and the sentences that ask for something else. A sentence that says "it"
// belongs to the one before. `known` are the apps by every name people use for them.
export function windowCommands(request: string, known: Map<string, string>, screen: Screen = {}): { steps: Step[]; rest?: string } | undefined {
  if (screen.closed && !/[?？؟]/.test(request) && onceMore.test(bare(request))) {
    return { steps: [screen.closed === "app" && screen.front ? { kind: "quit", target: screen.front } : windowStep("close")] };
  }
  const saves = orSaves.exec(request), shuts = saves && windowCommands(request.slice(0, saves.index), known, screen);
  if (shuts && shuts.rest === undefined && shuts.steps.some(closes)) return shuts;
  const names = { ...screen, known, heard: misheard(request, known, screen.open ?? []) };
  const whole = sentenceCommands(request.replace(/(?<=[.!?])\s+/g, " and "), names);
  if (whole) return { steps: whole };
  const steps: Step[] = [], rest: string[] = [];
  for (const sentence of request.split(/(?<=[.!?])\s+/)) {
    const found = /\b(?:it|this|that)\b/i.test(sentence) && !/\bwhile\b/i.test(sentence) ? undefined : sentenceCommands(sentence, names);
    if (found) steps.push(...found);
    else rest.push(sentence);
  }
  return steps.length ? { steps, rest: rest.join(" ") } : undefined;
}
