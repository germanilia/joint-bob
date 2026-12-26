// Jev drives the standard Mac actions: it decides one step at a time, and Bob carries a step out only when Jev is sure.
// Anything else goes to the language model, together with what has been done so far.
import type { Step } from "./core.js";
import { actions, commandQuestions, followQuestions, longestRun, lookUpQuestion, numbersIn, panes, partQuestions, placeQuestions, refusals, sightQuestions, sameCommandQuestion, sites, stepQuestions, thresholds, valueQuestions, wholeCommandQuestion } from "./driver-questions.js";
import type { Action, App, Box, Family, JevAnswer, JevQuestion, Options, Routine, RoutineSlot, SightQuestion, SlotValue } from "./driver-questions.js";
import { titled } from "./window-commands.js";

export type AskJev = (state: unknown, questions: Record<string, JevQuestion>) => Promise<Record<string, JevAnswer>>;

export interface Drive {
  steps: Step[];
  // The same steps in words, for the language model that takes over.
  done: string[];
  finished: boolean;
  // The app Bob works in after the steps.
  app: string;
  reply?: string;
  // The next step uses the app's own window.
  inside?: boolean;
  // The person wants Bob to do something in the place the steps led to.
  act?: boolean;
  // Jev's view of the rules' reading that the whole request is work inside one app.
  within?: boolean;
  // A page of a website is in front, and the request is carried out on that website.
  onPage?: boolean;
  // That page is of no use for the request, which needs another website or a search of the web first.
  away?: boolean;
  // What the person wants written is a new email, or a text of its own, which goes into a document of its own.
  writes?: "email" | "text";
  // The routines that may be what the person asks for, by their ids. Without an answer of Jev there are none to tell.
  known?: string[];
  // Why Jev stopped, for the flow view.
  why?: string;
  // A step took words from the request: what to search for, play or type.
  worded?: boolean;
}

interface Choice { value: unknown; confidence: number; probabilities: Record<string, number>; values: Record<string, unknown> }
type Reading = Record<string, Choice | number>;
type Verdict = { steps: Step[]; did: string; app: string; worded?: boolean; last?: boolean } | { finished: true } | { reply: string } | { why: string; inside?: boolean; act?: boolean; within?: boolean };

type Browser = "safari" | "chrome" | "firefox" | "edge" | "brave";
// The browsers Bob can open a page in, by the name of their app.
export const browsers: Record<string, Browser> = {
  safari: "safari", "google chrome": "chrome", firefox: "firefox", "microsoft edge": "edge", "brave browser": "brave",
};

// Each answer in a form code can use: what the chosen option stands for (undefined for `none`) and how sure Jev was.
function readings(questions: Record<string, JevQuestion>, lists: Record<string, Options>, answers: Record<string, JevAnswer>): Reading {
  const read: Reading = {};
  for (const id of Object.keys(questions)) {
    const answer = answers[id];
    if ("noul" in answer) { read[id] = answer.noul; continue; }
    const values = lists[id]?.values ?? {};
    read[id] = { value: id in lists ? values[answer.choice] : answer.choice, confidence: answer.confidence,
      probabilities: answer.probabilities, values };
  }
  return read;
}

const choice = (read: Reading, id: string) => read[id] as Choice;
const within = (words: string, phrase: string) => (" " + phrase.toLowerCase() + " ").includes(" " + words.toLowerCase() + " ");

// The words a step needs. Jev spreads its choice over runs of the same words, and a run inside a longer one ("dogs"
// in "videos about dogs") is the same thing with less of it. The answer is the shortest run that Jev gave a real
// chance itself and that, with the runs inside it, holds most of the choice: no word of the thing is cut off and none
// is added. Taking Jev's first choice searched for "chocolate cake" when the person asked for a recipe for it.
// A run as long as the longest one Bob offers may be the end of something longer, so it is not an answer.
function words(reading: Choice): string | undefined {
  const runs = Object.entries(reading.probabilities).flatMap(([option, chance]) => {
    const run = reading.values[option] as string | undefined;
    return run === undefined ? [] : [{ run, chance, length: run.split(" ").length }];
  });
  const held = (whole: string) => runs.reduce((sum, part) => sum + (within(part.run, whole) ? part.chance : 0), 0);
  const taken = runs.filter(({ run, chance }) => chance >= thresholds.share && held(run) >= thresholds.words)
    .sort((a, b) => a.length - b.length || b.chance - a.chance)[0];
  return taken && taken.length < longestRun ? taken.run : undefined;
}

function sure<Value>(reading: Choice): Value | undefined {
  return reading.value !== undefined && reading.confidence >= thresholds.slot ? reading.value as Value : undefined;
}

function slotValue(slot: RoutineSlot, reading: Choice): SlotValue | undefined {
  if (slot.kind === "text") return words(reading);
  const picked = sure<SlotValue>(reading);
  if (picked !== undefined || slot.otherwise === undefined) return picked;
  // "The request does not say" and the value that then applies are the same answer, so their chances count together.
  let chance = 0;
  for (const [option, probability] of Object.entries(reading.probabilities)) {
    if (option === "none" || reading.values[option] === slot.otherwise) chance += probability;
  }
  return chance >= thresholds.slot ? slot.otherwise : undefined;
}

const fill = (template: string, values: Record<string, string>) => template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name]);

// The site the person named, when the app Jev picked only shares a word with it: "google maps" is not the Maps app.
function namedSite(request: string, app: App): string | undefined {
  return Object.keys(sites).find(site => within(site, request.replace(/[^\p{L}\p{N}]+/gu, " ")) && site !== app.name && within(app.name, site));
}

function webStep(target: string, app: string): Step {
  const browser = browsers[app.toLowerCase()];
  return browser ? { kind: "browser", target, browser } : { kind: "browser", target };
}

// "Videos about dolphins" is a search for dolphins on YouTube, unless the person names another place.
export const mediaPrefix = /^videos? (?:that are )?(?:about|of|on|related to) /i;

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// The words of a search on a website Bob knows: "google pasta recipes" searches for the recipes, and "search for Google
// stock price" for all three words.
function searched(site: string, said: string, request: string) {
  const [words, all] = [said.toLowerCase(), request.toLowerCase()];
  const bare = words.startsWith(site.toLowerCase() + " ") && all.startsWith(words) ? said.slice(site.length + 1) : said;
  return site === "YouTube" ? bare.replace(mediaPrefix, "") : bare;
}

// The website Bob has a search address for, by the name the person gives it.
export const searchedSite = (name: string) => Object.keys(sites).find(site => site.toLowerCase() === name && sites[site].search);

// The page of that search. Spaces become "+", the way Bob's rules write a search address, so the same search is the
// same page.
export function searchPage(site: string, said: string, request: string): string | undefined {
  return sites[site].search?.replace("{{query}}", new URLSearchParams({ q: searched(site, said, request) }).toString().slice(2));
}

function searchSteps(site: string, said: string, request: string, app: string): Verdict {
  const page = searchPage(site, said, request), search = actions.find(action => action.id === "web.search")!;
  if (!page) return { why: "Bob has no search address for " + site };
  return { steps: [webStep(page, app)], did: fill(search.did, { site, query: searched(site, said, request) }),
    app: browsers[app.toLowerCase()] ? app : "the web browser", worded: true };
}

// The planning model knows the address. It is no work in the page or the app in front, also when the request names the
// browser that is in front.
const unknownSite: Verdict = { why: "The website is not one Bob knows by name", within: false };

// One search shows all the person asks for. It goes to the website they name, to the one for videos or for places when
// Jev is sure they look for those, and else to the web. Where Jev is not sure of the words, or thinks of a website Bob
// does not know, the web is searched for the person's own sentence. Sure of such a website, as in "read me the headlines
// of the BBC", Jev leaves it to the planning model: 12 of 14 made-up requests that name one, and none of 22 that do not.
function lookUpSteps(read: Reading, request: string, app: string): Verdict {
  const offered = sure<string>(choice(read, "site")), said = words(choice(read, "query"));
  if (offered === "other") return unknownSite;
  const fits = offered !== undefined && (sites[offered].unasked || letters(request).includes(letters(offered)));
  // A map finds a place by its name, and not by a whole question.
  if (said && fits && letters(said) !== letters(request)) return searchSteps(offered, said, request, app);
  // "Compare the prices on Amazon and on YouTube" is no search of the web.
  if (Object.keys(sites).some(site => site !== "Google" && within(site, request))) return { why: "Jev is not sure which website" };
  const query = said && choice(read, "site").value !== "other" ? said : request;
  return searchSteps(mediaPrefix.test(query) ? "YouTube" : "Google", query, request, app);
}

function actionSteps(action: Action, read: Reading, request: string, app: string): Verdict {
  const [group, name] = action.id.split(".");
  const did = (values: Record<string, string>) => fill(action.did, { window: app, ...values });
  if (group === "window") {
    if (!app) return { why: "No app is in front, so there is no window to act on" };
    return { steps: [titled({ kind: "window", target: "front", value: name as Extract<Step, { kind: "window" }>["value"] }, request)], did: did({}), app };
  }
  if (group === "volume") {
    if (name !== "set") return { steps: [{ kind: "volume", target: "output", value: name }], did: did({}), app };
    const [percent, ...others] = numbersIn(request);
    if (percent === undefined || others.length || percent > 100 || !Number.isInteger(percent)) return { why: "The request gives no single volume level" };
    return { steps: [{ kind: "volume", target: "output", value: String(percent) }], did: did({ percent: String(percent) }), app };
  }
  if (group === "media") return { steps: [{ kind: "media", target: "playback", value: name as Extract<Step, { kind: "media" }>["value"] }], did: did({}), app };
  if (group === "app") {
    const picked = sure<App>(choice(read, "app"));
    if (!picked) return { why: "Jev is not sure which app" };
    const site = name === "open" ? namedSite(request, picked) : undefined;
    if (site) return { steps: [webStep(sites[site].home, app)], did: "Opened the website " + site + " in the browser", app: browsers[app.toLowerCase()] ? app : "the web browser" };
    return { steps: [{ kind: name as "open" | "quit" | "hide", target: picked.name }], did: did({ app: picked.name }), app: name === "open" ? picked.name : "" };
  }
  if (group === "settings") {
    const pane = sure<string>(choice(read, "pane"));
    if (!pane) return { why: "Jev is not sure which settings page" };
    return { steps: [{ kind: "settings", target: panes[pane], value: pane }], did: did({ pane }), app: "System Settings" };
  }
  if (group === "folder") {
    const folder = sure<Extract<Step, { kind: "folder" }>["target"]>(choice(read, "folder"));
    if (!folder) return { why: "Jev is not sure which folder" };
    return { steps: [{ kind: "folder", target: folder }], did: did({ folder }), app: "Finder" };
  }
  // Jev also offers the website that fits best, such as a shop for something to buy. Only one the person said counts.
  // A search that names none is a web search, and one for videos goes to YouTube. When Jev offers a shop and more is to
  // be done with what is found, such as putting it in the basket, the planning model picks the website.
  const offered = choice(read, "site").value as string | undefined;
  const named = offered === "other" || (offered !== undefined && letters(request).includes(letters(offered)));
  const said = name === "search" ? words(choice(read, "query")) : undefined;
  const anywhere = said && (offered === undefined || offered === "Google" || letters(request).endsWith(letters(said)));
  const site = named ? sure<string>(choice(read, "site")) : anywhere ? mediaPrefix.test(said) ? "YouTube" : "Google" : undefined;
  if (!site) return { why: named ? "Jev is not sure which website" : name === "search" && !said ? "Jev is not sure what to search for" : "The person named no website" };
  if (site === "other") return unknownSite;
  if (name === "open") return { steps: [webStep(sites[site].home, app)], did: did({ site }), app: browsers[app.toLowerCase()] ? app : "the web browser" };
  return said ? searchSteps(site, said, request, app) : { why: "Jev is not sure what to search for" };
}

// A family with one action needs no pick: the family already says which.
function standardSteps(family: Family, read: Reading, request: string, app: string): Verdict {
  const members = actions.filter(action => action.family === family);
  const picked = members.length > 1 ? choice(read, "pick." + family) : { value: members[0], confidence: 1 };
  if (!picked.value) return { why: "No standard action fits" };
  // Both decisions have to be right: what the step is about, and which action it is.
  if (choice(read, "family").confidence * picked.confidence < thresholds.action) return { why: "Jev is not sure which action" };
  return actionSteps(picked.value as Action, read, request, app);
}

// A routine goes first when Jev picks it, says on its own that it fits, and every value it needs is clear.
function routineSteps(read: Reading, request: string, app: string): Verdict | undefined {
  const picked = choice(read, "routine"), routine = picked.value as Routine | undefined;
  if (!routine || picked.confidence < thresholds.pick || (read["fits." + routine.id] as number) < thresholds.fits) return;
  const values: Record<string, SlotValue> = {};
  for (const [name, slot] of Object.entries(routine.slots)) {
    if (slot.kind === "number") {
      // How many is optional: "the top results" names no number. With several numbers, which one is not Jev's call.
      const [count, ...others] = numbersIn(request);
      if (others.length) return;
      if (count !== undefined) values[name] = count;
      continue;
    }
    const value = slotValue(slot, choice(read, "flow." + routine.id + "." + name));
    // No other step does what a routine for the whole request does, so the language model reads the words.
    if (value === undefined) return routine.last ? { why: "Jev is not sure of the words for: " + routine.say } : undefined;
    values[name] = value;
  }
  const plan = routine.plan(values, app);
  if (plan.reply) return { reply: plan.reply };
  if (!plan.steps) return;
  const filled = Object.entries(values).map(([name, value]) => name + " = " + (typeof value === "object" ? value.name : value)).join(", ");
  return { steps: plan.steps, did: "Ran the saved routine: " + routine.say + " (" + filled + ")", app: plan.working ?? app,
    worded: Object.values(routine.slots).some(slot => slot.kind === "text"), last: routine.last };
}

function decide(read: Reading, request: string, done: string[], app: string): Verdict {
  if (done.length && (read.finished as number) >= thresholds.finished) return { finished: true };
  const routine = routineSteps(read, request, app);
  if (routine) return routine;
  // One search shows all the person asks for, so nothing is left to do after it. To "take me to the BBC website" it
  // would only lead the way.
  if (!done.length && (read.lookUp as number) >= thresholds.lookUp && !/\b(?:web ?site|home ?page)$/i.test(request)) {
    const search = lookUpSteps(read, request, app);
    if ("steps" in search) return { ...search, last: true };
  }
  const about = choice(read, "family"), family = about.value as Family;
  // Once the steps led somewhere, whether the person wants Bob to act there or to carry on themselves.
  const act = done.length ? (choice(read, "next").probabilities.act ?? 0) >= thresholds.act : undefined;
  if (family === "think") return { why: "Jev says this takes thinking", act };
  if (family === "finished") return { why: "Jev is not sure anything is left to do" };
  if (family === "inside") {
    if (about.confidence < (done.length ? thresholds.inside : thresholds.front)) return { why: "Jev is not sure what the next step is about" };
    return act === false ? { finished: true } : { why: "The next step is inside " + app, inside: true, act };
  }
  const refusal = refusals[family];
  if (refusal) return about.confidence >= thresholds.refuse ? { reply: refusal } : { why: "Jev is not sure what the next step is about" };
  return standardSteps(family, read, request, app);
}

// Jev places the request on the website in front, whichever of the options it read first.
function onWebsite(answers: Record<string, JevAnswer>) {
  const chance = (answer: JevAnswer) => "probabilities" in answer ? answer.probabilities.website ?? 0 : 0;
  return Math.min(chance(answers.forward), chance(answers.backward)) >= thresholds.page;
}

// Decides step after step without waiting for the Mac: each standard step is taken to succeed. `emit` gets every step
// as soon as it is decided, so Bob can start on it while Jev looks at what comes next.
// `browser` is the browser the request names: a page opens there, whichever browser is in front. `site` is the website
// of the page in front, when Bob can read that page: a request Jev places on that website is work in the page.
export async function drive(input: { request: string; words: string; app: string; apps: App[]; routines: Routine[]; within?: string; browser?: Browser; site?: string },
  ask: AskJev, emit: (step: Step) => void = () => {}): Promise<Drive> {
  const steps: Step[] = [], done: string[] = [];
  let app = input.app, within: boolean | undefined, away: boolean | undefined, writes: Drive["writes"], known: string[] | undefined, worded = false;
  const stopped = (rest: Partial<Drive>): Drive => ({ steps, done, finished: false, app, within, away, writes, known, worded, ...rest });
  while (done.length < thresholds.maxSteps) {
    const { state, questions, lists } = stepQuestions({ ...input, done, app });
    // Before any step led elsewhere, the page of the website is what is in front.
    const place = input.site && !done.length ? placeQuestions(input.words, input.site) : undefined;
    let answers: Record<string, JevAnswer>, placed: Record<string, JevAnswer> | undefined;
    // Jev is a service on the network. When it does not answer, the language model takes over. When only the placing
    // gets no answer, the request is not taken to be for the website and the steps stand.
    try { [answers, placed] = await Promise.all([ask(state, questions), place && ask(place.state, place.questions).catch(() => undefined)]); }
    catch (error) { return stopped({ why: "Jev did not answer: " + (error instanceof Error ? error.message : String(error)) }); }
    const read = readings(questions, lists, answers);
    if ("within" in read) within = (read.within as number) >= thresholds.within;
    if ("ownText" in read) writes = (read.newMail as number) >= thresholds.newMail ? "email" : (read.ownText as number) >= thresholds.ownText ? "text" : undefined;
    known ??= input.routines.map(routine => routine.id).filter(id => (read["fits." + id] as number) >= thresholds.known);
    if (placed && onWebsite(placed)) return stopped({ why: "The request is for the website in front", onPage: true });
    // "Go to my bank in Safari" happens in Safari and not in the page that is in front there.
    if (placed) away = (placed.away as { noul: number }).noul >= thresholds.away;
    if (away) within = false;
    const verdict = decide(read, input.words, done, app);
    if ("finished" in verdict) return stopped({ finished: true });
    if ("reply" in verdict) return stopped({ finished: true, reply: verdict.reply });
    if ("why" in verdict) return stopped(verdict);
    if (done.at(-1) === verdict.did) return stopped({ why: "Jev picked the step that was just taken" });
    for (const step of verdict.steps) {
      const placed = step.kind === "browser" && input.browser ? { ...step, browser: input.browser } : step;
      steps.push(placed);
      emit(placed);
    }
    done.push(verdict.did);
    app = verdict.app;
    worded ||= verdict.worded === true;
    if (verdict.last) return stopped({ finished: true });
  }
  return stopped({ why: "The request takes more steps than Jev may decide" });
}

// The words an action takes from the request, when the wording of the request named the action. `values` holds the
// ones Jev is sure of, `fits` whether the action is what the person asks for, `more` whether they ask for more, and
// `elsewhere` whether they would look for it in another place than the one in front.
export async function saidValues(request: string, action: string, asks: Record<string, string>, heard: Record<string, string>, ask: AskJev, front = false) {
  const { state, questions, lists } = valueQuestions(request, action, asks, heard, front);
  const read = readings(questions, lists, await ask(state, questions));
  const values: Record<string, string> = {};
  for (const name of Object.keys(asks)) {
    const said = words(choice(read, "value." + name));
    if (said !== undefined) values[name] = said;
  }
  const here = (order: string) => choice(read, order).probabilities.here ?? 0;
  return { fits: (read.fits as number) >= thresholds.fits, more: (read.more as number) >= thresholds.more, values,
    elsewhere: front && Math.min(here("forward"), here("backward")) < thresholds.here };
}

// In the middle of a sentence: whether the person has finished saying `said` and gone on to a further instruction,
// so Bob can start on `said` while they speak. `next` holds the words that followed it.
export async function goneOn(said: string, next: string, ask: AskJev): Promise<boolean> {
  const { state, questions } = partQuestions(said, next);
  const { further } = await ask(state, questions);
  return (further as { noul: number }).noul >= thresholds.further;
}

// Whether one search of the web shows all the person asks for: "how do I get wine out of a carpet" is no question
// about the app in front, and "how do I add a column" is.
export async function looksUp(request: string, app: string, ask: AskJev): Promise<boolean> {
  const { lookUp } = await ask({ request, done: [], app }, { lookUp: lookUpQuestion });
  return (lookUp as { noul: number }).noul >= thresholds.lookUp;
}

// The command in the menus of the app in front that the request is about, whether it opens a box, and whether choosing it is all there is to do or, with a
// box, the right beginning. Undefined when Jev is not sure of the command.
export async function menuCommandFor(request: string, app: string, commands: string[], ask: AskJev, before?: { request: string; outcome: string }) {
  const { state, questions, parts } = commandQuestions(request, app, commands, before);
  const answers = await ask(state, questions) as Record<string, { choice: string; probabilities: Record<string, number> }>;
  const [found, other] = parts.flatMap((part, index) => {
    const { choice, probabilities } = answers["part" + index];
    return choice !== "none" && probabilities[choice] >= thresholds.command ? [{ command: part[Number(choice.slice(1))], sure: probabilities[choice] }] : [];
  });
  if (!found || other) return undefined;
  const { command, sure } = found, opensBox = /(?:…|\.\.\.)$/.test(command);
  const same = before?.outcome.startsWith("Chose " + command.split(" → ").at(-1) + " in ") === true;
  // What is left to do goes into the box, and one that is of no use is left with Cancel.
  if (opensBox && !same && sure >= thresholds.opensBox) return { command, opensBox, fits: true };
  const { fits } = await ask({ ...state, command }, { fits: same ? sameCommandQuestion : wholeCommandQuestion });
  return { command, opensBox, fits: (fits as { noul: number }).noul >= (same ? thresholds.sameCommand : thresholds.wholeCommand) };
}

// Whether what the person says now leans on the request before it in the same conversation, whether it can be carried out on
// the page that request opened, whether that request was a question that has its answer, and whether the words ask for nothing at all.
// Once that request closed something, `late` says that the words only answer whether to save it.
export async function leansOn(earlier: string, outcome: string, words: string, ask: AskJev, least = thresholds.follows, closed = false): Promise<{ leans: boolean; shown: boolean; over: boolean; remark: boolean; late: boolean }> {
  // What Bob did can be long, and what it asked at the end is what the words answer.
  const { state, questions } = followQuestions(earlier, outcome.length > 600 ? outcome.slice(0, 200) + "…" + outcome.slice(-500) : outcome, words, closed);
  const answers = await ask(state, questions) as Record<"follows" | "shown" | "over" | "remark" | "late", { noul: number }>;
  return { leans: answers.follows.noul >= least, shown: answers.shown.noul >= thresholds.shown, over: answers.over.noul >= thresholds.over, remark: answers.remark.noul >= thresholds.remark,
    late: closed && answers.late.noul >= thresholds.late };
}

// Jev's answers about a picture. `ask` gets the questions and the name the picture goes by in them.
export type AskSight = (state: unknown, questions: Record<string, SightQuestion>, picture: string) =>
  Promise<{ visible: { noul: number }; where: { box: Box } }>;
// The first look's place, the part of the whole picture the close-up shows, and the whole picture's size in pixels.
export interface FirstLook { box: Box; cut: Box; width: number; height: number }

// Where a control the person asked for is in a picture of the window, as shares of the whole picture. The first look
// takes the whole window. The second takes a close-up around the first look's place, and counts only when it lands
// near that place: on its own, one look lands on a neighbouring control too often to click on.
export async function locate(wanted: string, picture: string, ask: AskSight, first?: FirstLook): Promise<{ seen: boolean; box: Box }> {
  const { state, questions } = sightQuestions(wanted, picture);
  const { visible, where } = await ask(state, questions, picture);
  const seen = visible.noul >= thresholds.seen;
  if (!first) return { seen, box: where.box };
  const { cut, width, height } = first;
  const across = cut.right - cut.left, down = cut.bottom - cut.top;
  const box = { left: cut.left + where.box.left * across, right: cut.left + where.box.right * across,
    top: cut.top + where.box.top * down, bottom: cut.top + where.box.bottom * down };
  const apart = Math.hypot((box.left + box.right - first.box.left - first.box.right) / 2 * width,
    (box.top + box.bottom - first.box.top - first.box.bottom) / 2 * height);
  return { seen: seen && apart <= thresholds.agree * Math.max(width, height), box };
}

// Two routines every Mac has. The others come from the flows Bob already knows.
export function standardRoutines(): Routine[] {
  const window = (value: "left" | "right" | "fullscreen"): Step => ({ kind: "window", target: "front", value });
  return [
    { id: "side-by-side", say: "Put two apps next to each other, one on the left half of the screen and the other on the right half",
      slots: {
        left: { kind: "app", say: "Which app goes on the left? When the person gives no sides, the app they name first." },
        right: { kind: "app", say: "Which app goes on the right? When the person gives no sides, the app they name second." },
      },
      plan: ({ left, right }) => ({ working: (right as App).name, steps: [
        { kind: "open", target: (left as App).name }, window("left"), { kind: "open", target: (right as App).name }, window("right")] }) },
    { id: "present", say: "Get ready to present or share the screen: open an app, make it full screen and mute the sound",
      slots: { app: { kind: "app", say: "Which app will the person present from?" } },
      plan: ({ app }) => ({ working: (app as App).name, steps: [
        { kind: "open", target: (app as App).name }, window("fullscreen"), { kind: "volume", target: "output", value: "mute" }] }) },
  ];
}
