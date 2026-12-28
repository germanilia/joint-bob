import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { beginsInstruction, masterSettingsSchema, onlyReads, resolveMasterRequest, speechDestination, type Step } from "../src/bob-master/core.js";
import { drive, goneOn, standardRoutines, type AskJev } from "../src/bob-master/driver.js";
import { longestRun, numbersIn, panes, spans, theirPanes, thresholds, linksQuestion, wholeQuestion } from "../src/bob-master/driver-questions.js";

// Jev as a script: for each call, the option wanted per question, by its id or by the words Jev reads.
// A question the script leaves out gets "none", and a yes/no gets 0, but a plan counts as whole and links as what the person wants. Bob asks for the words of a named action
// alongside its other questions, so a turn that holds `fits` or a value answers the first call that asks all it
// holds, whenever that call comes. A call for words that no turn answers gets "none" and 0 like any other.
function jev(...turns: Record<string, string | number | [string, number]>[]): AskJev & { calls: number } {
  const words = (turn: (typeof turns)[number]) => Object.keys(turn).some(id => id === "fits" || id === "more" || id.startsWith("value."));
  const reading = turns.filter(words), deciding = turns.filter(turn => !words(turn));
  const ask = (async (_state, questions) => {
    ask.calls++;
    const asked = reading.findIndex(turn => Object.keys(turn).every(id => id in questions));
    const wanted = ("more" in questions ? asked < 0 ? undefined : reading.splice(asked, 1)[0] : deciding.shift()) ?? {};
    return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const want = wanted[id];
      if (question.type === "noul") return [id, { noul: Number(want ?? (question === wholeQuestion || question === linksQuestion ? 1 : 0)) }];
      const [words, confidence] = Array.isArray(want) ? want : [want, 0.95];
      const choice = words === undefined ? "none" in question.criteria ? "none" : "think"
        : Object.keys(question.criteria).find(option => option === words || question.criteria[option] === words || question.criteria[option]!.startsWith(words + ": "));
      assert.ok(choice, id + ": no option for " + words);
      return [id, { choice, confidence, probabilities: { [choice]: confidence } }];
    }));
  }) as AskJev & { calls: number };
  ask.calls = 0;
  return ask;
}

const left = "Make the current window take the left half of the screen";
const apps = [{ name: "Notes" }, { name: "Maps" }, { name: "Google Chrome", id: "com.google.Chrome", browser: true }];
const run = (request: string, ask: AskJev, app = "", emit?: (step: Step) => void) =>
  drive({ request, words: request, app, apps, routines: standardRoutines() }, ask, emit);

test("Jev decides one standard step at a time and each starts as soon as it is decided", async () => {
  const emitted: Step[] = [];
  const ask = jev({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Notes" },
    { family: "window", "pick.window": left }, { finished: 0.95 });
  const result = await run("open notes and snap it to the left", ask, "Finder", step => {
    // The step reaches the Mac before Jev is asked about the next one.
    assert.equal(ask.calls, emitted.length + 1);
    emitted.push(step);
  });
  assert.deepEqual(result.steps, [{ kind: "open", target: "Notes" }, { kind: "window", target: "front", value: "left" }]);
  assert.deepEqual(result.steps, emitted);
  assert.deepEqual(result.done, ["Opened the app Notes", "Made the Notes window take the left half of the screen"]);
  assert.equal(result.finished, true);
  assert.equal(result.app, "Notes");
});

test("a step Jev is not sure of is left to the language model, with what was done before it", async () => {
  const unsure = await run("do something with the window", jev({ family: ["window", 0.6], "pick.window": [left, 0.6] }), "Notes");
  assert.deepEqual(unsure.steps, []);
  assert.equal(unsure.finished, false);
  assert.match(unsure.why!, /not sure which action/);
  const thinking = await run("open notes and write a poem", jev({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Notes" },
    { family: "think" }));
  assert.deepEqual(thinking.steps, [{ kind: "open", target: "Notes" }]);
  assert.equal(thinking.finished, false);
  const inside = await run("press the bold button", jev({ family: "inside" }), "Notes");
  assert.equal(inside.inside, true);
  assert.deepEqual(inside.steps, []);
  // Without an app in front there is no window to move.
  assert.match((await run("make it bigger", jev({ family: "window", "pick.window": left }))).why!, /No app is in front/);
});

test("the values a step needs come from closed lists and from the words of the request", async () => {
  const one = async (request: string, turn: Record<string, string | number | [string, number]>, app = "") =>
    (await run(request, jev(turn, { finished: 0.95 }), app)).steps;
  assert.deepEqual(await one("show me the wifi settings", { family: "settings", pane: "Wi-Fi" }),
    [{ kind: "settings", target: panes["Wi-Fi"], value: "Wi-Fi" }]);
  assert.deepEqual(await one("open my downloads", { family: "folder", folder: "Downloads" }), [{ kind: "folder", target: "Downloads" }]);
  assert.deepEqual(await one("set the volume to forty percent", { family: "sound", "pick.sound": "Set the sound volume to a given level" }),
    [{ kind: "volume", target: "output", value: "40" }]);
  assert.deepEqual(await one("mute", { family: "sound", "pick.sound": "Mute the sound" }), [{ kind: "volume", target: "output", value: "mute" }]);
  assert.deepEqual(await one("quit notes", { family: "app", "pick.app": "Quit an app completely", app: "Notes" }), [{ kind: "quit", target: "Notes" }]);
  // A window that goes away by a name carries that name, and the Mac looks whether the one in front has it.
  const closing = { family: "window", "pick.window": "Close the current window" };
  assert.deepEqual(await one("okay, close chest please", closing, "Notes"), [{ kind: "window", target: "front", value: "close", title: "chest" }]);
  assert.deepEqual(await one("close the recipe", closing, "Notes"), [{ kind: "window", target: "front", value: "close" }]);
  // Two numbers: which one is the level is not Jev's call.
  assert.deepEqual(await one("set the volume to 40 or 50", { family: "sound", "pick.sound": "Set the sound volume to a given level" }), []);
  assert.deepEqual(await one("set the volume", { family: "sound", "pick.sound": "Set the sound volume to a given level" }), []);
  const search = "Search a website or the web for something";
  assert.deepEqual(await one("look up pasta recipes on youtube", { family: "web", "pick.web": search, site: "YouTube", query: "pasta recipes" }),
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=pasta+recipes" }]);
  // The browser Bob is working in is the one that gets the page. A search with no site is a web search.
  assert.deepEqual(await one("google pasta recipes", { family: "web", "pick.web": search, query: "google pasta recipes" }, "Google Chrome"),
    [{ kind: "browser", target: "https://www.google.com/search?q=pasta+recipes", browser: "chrome" }]);
  assert.deepEqual(await one("search for Google stock price", { family: "web", "pick.web": search, query: "Google stock price" }),
    [{ kind: "browser", target: "https://www.google.com/search?q=Google+stock+price" }]);
  // A website counts only when the person said its name, in one word or two. Jev also offers the one that fits
  // best, such as a shop for something to buy: that request goes on to the planning model.
  assert.deepEqual(await one("search you tube for pasta recipes", { family: "web", "pick.web": search, site: "YouTube", query: "pasta recipes" }),
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=pasta+recipes" }]);
  assert.deepEqual(await one("search for a graphics card and put it in my basket", { family: "web", "pick.web": search, site: "Amazon", query: "a graphics card" }), []);
  // A plain search that names no site needs no model to choose one: videos are on YouTube, and all else is on the web.
  assert.deepEqual(await one("search for a graphics card", { family: "web", "pick.web": search, site: "Amazon", query: "a graphics card" }),
    [{ kind: "browser", target: "https://www.google.com/search?q=a+graphics+card" }]);
  for (const site of ["YouTube", "none"]) {
    assert.deepEqual(await one("search for videos about dogs", { family: "web", "pick.web": search, site, query: "videos about dogs" }),
      [{ kind: "browser", target: "https://www.youtube.com/results?search_query=dogs" }]);
  }
  // "Google Maps" is the website, not the Maps app.
  assert.deepEqual(await one("open google maps", { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Maps" }),
    [{ kind: "browser", target: "https://www.google.com/maps" }]);
  assert.deepEqual(await one("search for something", { family: "web", "pick.web": search, query: ["something", 0.3] }), []);
});

test("one search that shows all the person asks for is the whole plan", async () => {
  const found = async (request: string, turn: Parameters<typeof jev>[0]) => {
    const ask = jev(turn), result = await run(request, ask);
    if (result.steps.length) assert.deepEqual([result.finished, result.steps.length, ask.calls], [true, 1, 1], request);
    return result.steps[0]?.target;
  };
  const web = "https://www.google.com/search?q=", video = "https://www.youtube.com/results?search_query=", map = "https://www.google.com/maps/search/";
  for (const [request, turn, page] of [
    ["show me pictures of otters", { site: "Google", query: "pictures of otters" }, web + "pictures+of+otters"],
    ["let me see a heron catch a fish", { site: "YouTube", query: "heron catch a fish" }, video + "heron+catch+a+fish"],
    ["I want to see videos about origami", { query: "videos about origami" }, video + "origami"],
    ["where is the nearest bakery", { site: "Google Maps", query: "nearest bakery" }, map + "nearest+bakery"],
    // A map finds a place by its name, and not by a whole question.
    ["where is the nearest bakery", { site: "Google Maps", query: "where is the nearest bakery" }, web + "where+is+the+nearest+bakery"],
    // Where Jev is not sure of the words, or thinks of a website Bob does not know, the sentence itself is looked up.
    ["how many euros is fifty dollars", {}, web + "how+many+euros+is+fifty+dollars"],
    ["how tall is the Eiffel Tower", { site: ["A website that is not in this list", 0.4], query: "Eiffel Tower" }, web + "how+tall+is+the+Eiffel+Tower"],
    // No look-up: a website Bob does not know or other known ones are named, the website itself is asked for, or Jev is not sure.
    ["read me the headlines of the BBC", { site: "A website that is not in this list", query: "headlines of the BBC" }, undefined],
    ["compare the kettles on Amazon and eBay", {}, undefined],
    ["take me to the BBC website", { query: "BBC website" }, undefined],
    ["show me pictures of otters", { lookUp: 0.5, query: "pictures of otters" }, undefined],
  ] as const) assert.equal(await found(request, { lookUp: 0.9, ...turn }), page, request);
  // After a first step the question is not asked: what is left is no longer one search.
  const asked: string[][] = [], ask = jev({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Notes" }, { finished: 0.95 });
  await run("open notes", async (state, questions) => { asked.push(Object.keys(questions)); return ask(state, questions); });
  assert.deepEqual(asked.map(ids => ids.includes("lookUp")), [true, false]);
});

test("a question about the world is looked up, and one about the Mac is shown on the screen", async () => {
  const ask = async (text: string, lookUp: number, mac: object = {}) => (await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ lookUp }, { lookUp }) },
    undefined, undefined, desktop, undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", ...mac })).steps;
  assert.deepEqual(await ask("How do I get wine out of a carpet", 0.9), [{ kind: "browser", target: "https://www.google.com/search?q=How+do+I+get+wine+out+of+a+carpet" }]);
  assert.deepEqual((await ask("How do I add a table", 0.1))?.map(step => [step.kind, step.target]), [["guide", "com.apple.Notes"]]);
  // The rules alone cannot tell the two apart.
  assert.equal(await ask("How do I get wine out of a carpet", 0.9, { rules: true }), undefined);
});

test("a shorter and a longer run of the same words count as one answer", async () => {
  // What Bob searches the web for when Jev spreads its choice of the words over these runs of the request.
  const searched = async (request: string, chances: Record<string, number>) => {
    const ask: AskJev = async (_state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      if (question.type === "noul") return [id, { noul: id === "lookUp" ? 0 : 0.95 }];
      const option = (words: string) => Object.keys(question.criteria).find(key => question.criteria[key] === words)!;
      if (id === "family") return [id, { choice: "web", confidence: 0.95, probabilities: { web: 0.95 } }];
      if (id === "pick.web") return [id, { choice: option("Search a website or the web for something"), confidence: 0.95, probabilities: {} }];
      if (id !== "query") return [id, { choice: "none", confidence: 0.95, probabilities: { none: 0.95 } }];
      const [first] = Object.keys(chances);
      return [id, { choice: option(first), confidence: chances[first],
        probabilities: Object.fromEntries(Object.entries(chances).map(([words, chance]) => [option(words), chance])) }];
    }));
    const [step] = (await run(request, ask)).steps;
    return step && new URL((step as { target: string }).target).searchParams.get("q");
  };
  // A run inside a longer one is the same thing with less of it: together they are one answer, the complete one.
  assert.equal(await searched("search for facts about dogs", { "facts about dogs": 0.4, dogs: 0.35, search: 0.25 }), "facts about dogs");
  // Jev's first choice alone is not the answer: measured, it cut "a recipe for chocolate cake" down to the cake.
  assert.equal(await searched("search for a recipe for chocolate cake",
    { "chocolate cake": 0.45, "a recipe for chocolate cake": 0.42, "recipe for chocolate cake": 0.12 }), "a recipe for chocolate cake");
  // A short run that holds the choice by itself is the answer, and the polite words around it stay out.
  assert.equal(await searched("search for red shoes for me", { "red shoes": 0.8, "red shoes for me": 0.15 }), "red shoes");
  // A choice spread too thin is no answer: the planning model reads the request.
  assert.equal(await searched("search for the trailer of the new dune movie",
    { "trailer of the new dune movie": 0.38, "the trailer of the new dune movie": 0.19, "new dune movie": 0.1 }), undefined);
  // Neither is the longest run Bob offers, which may be the end of something longer: here it lost "flights from".
  const long = "tel aviv to rome in the first week of may";
  assert.equal(long.split(" ").length, longestRun);
  assert.equal(await searched("search for flights from " + long, { [long]: 0.61, "tel aviv to rome in the first week": 0.2 }), undefined);
});

test("what Bob does not offer is refused at once, and a silent Jev hands over", async () => {
  const refused = await run("lock my screen", jev({ family: "system" }));
  assert.match(refused.reply!, /can't lock/);
  assert.equal(refused.finished, true);
  assert.equal((await run("lock my screen maybe", jev({ family: ["system", 0.5] }))).finished, false);
  const silent = await run("mute", async () => { throw new Error("fetch failed"); });
  assert.deepEqual([silent.steps, silent.finished], [[], false]);
  assert.match(silent.why!, /Jev did not answer: fetch failed/);
  // Jev naming the step it just took would repeat it for ever.
  const again = await run("louder", jev({ family: "sound", "pick.sound": "Make the sound louder" }, { family: "sound", "pick.sound": "Make the sound louder" }));
  assert.deepEqual(again.steps, [{ kind: "volume", target: "output", value: "up" }]);
  assert.equal(again.finished, false);
});

test("a routine runs when Jev picks it, says it fits and every value is clear", async () => {
  const side = "Put two apps next to each other, one on the left half of the screen and the other on the right half";
  const picked = { routine: side, "fits.side-by-side": 0.9, "flow.side-by-side.left": "Notes", "flow.side-by-side.right": "Maps" };
  const result = await run("notes and maps side by side", jev(picked, { finished: 0.9 }));
  assert.deepEqual(result.steps, [{ kind: "open", target: "Notes" }, { kind: "window", target: "front", value: "left" },
    { kind: "open", target: "Maps" }, { kind: "window", target: "front", value: "right" }]);
  assert.equal(result.app, "Maps");
  for (const doubt of [{ "fits.side-by-side": 0.4 }, { "flow.side-by-side.right": ["Maps", 0.3] as [string, number] }, { routine: [side, 0.5] as [string, number] }]) {
    assert.deepEqual((await run("notes and maps side by side", jev({ ...picked, ...doubt }))).steps, []);
  }
});

test("a choice the request does not have to make falls back to its usual value", async () => {
  const routine = { id: "fetch", say: "Fetch results", slots: { order: { kind: "choice" as const, say: "Which ones?", otherwise: "shown",
    values: { shown: "As shown", newest: "The newest" } } }, plan: ({ order }: Record<string, unknown>) => ({ steps: [{ kind: "folder" as const, target: order === "shown" ? "Downloads" as const : "Documents" as const }] }) };
  const order = (probabilities: Record<string, number>): AskJev => async (_state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
    if (question.type === "noul") return [id, { noul: id === "lookUp" ? 0 : 0.9 }];
    const option = (words: string) => Object.keys(question.criteria).find(key => question.criteria[key] === words) ?? words;
    if (id === "routine") return [id, { choice: option("Fetch results"), confidence: 0.9, probabilities: {} }];
    if (id !== "flow.fetch.order") return [id, { choice: "none", confidence: 0.9, probabilities: { none: 0.9 } }];
    const [[top, chance]] = Object.entries(probabilities).sort((a, b) => b[1] - a[1]);
    return [id, { choice: option(top), confidence: chance, probabilities: Object.fromEntries(Object.entries(probabilities).map(([words, value]) => [option(words), value])) }];
  }));
  const fetch = async (probabilities: Record<string, number>) =>
    (await drive({ request: "fetch them", words: "fetch them", app: "", apps, routines: [routine] }, order(probabilities))).steps.map(step => step.target);
  // "As shown" and "does not say" together are sure enough.
  assert.deepEqual(await fetch({ "As shown": 0.5, none: 0.25, "The newest": 0.25 }), ["Downloads"]);
  assert.deepEqual(await fetch({ none: 0.9, "As shown": 0.1 }), ["Downloads"]);
  assert.deepEqual(await fetch({ "The newest": 0.9, none: 0.1 }), ["Documents"]);
  // Torn between the usual value and another one: the routine does not run.
  assert.deepEqual(await fetch({ "The newest": 0.5, "As shown": 0.5 }), []);
});

test("numbers and word runs are read in code", () => {
  assert.deepEqual(numbersIn("put the top 10 in Excel"), [10]);
  assert.deepEqual(numbersIn("turn it up to twenty five"), [25]);
  assert.deepEqual(numbersIn("half volume"), [50]);
  assert.deepEqual(numbersIn("one of the windows"), []);
  assert.deepEqual(numbersIn("between 5 and 12"), [5, 12]);
  assert.deepEqual(spans("Search for, dogs!"), ["Search", "Search for", "Search for dogs", "for", "for dogs", "dogs"]);
  // A word keeps the signs that belong to it. Only the punctuation of the sentence around it goes.
  assert.deepEqual(spans("“$100” — (.NET), C#… rock & roll."), ["$100", "$100 .NET", "$100 .NET C#", "$100 .NET C# rock", "$100 .NET C# rock &", "$100 .NET C# rock & roll",
    ".NET", ".NET C#", ".NET C# rock", ".NET C# rock &", ".NET C# rock & roll", "C#", "C# rock", "C# rock &", "C# rock & roll", "rock", "rock &", "rock & roll", "&", "& roll", "roll"]);
  assert.ok(spans("search youtube for C++ tutorials").includes("C++ tutorials"));
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" } });
const desktop = [
  { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false },
  { id: "com.google.Chrome", name: "Google Chrome", active: false, browser: true },
  { id: "com.apple.Notes", name: "Notes", active: true },
];
const noModel = { rank: async () => undefined, plan: async () => assert.fail("the planning model was asked") };
type Services = NonNullable<Parameters<typeof resolveMasterRequest>[3]>;
function resolve(text: string, services: Services, options: { ahead?: boolean; onStep?: (step: Step) => void; route?: string[]; named?: string[] } = {}) {
  return resolveMasterRequest(text, settings, [], services, undefined, undefined, desktop, undefined, undefined, options.onStep, [],
    name => options.route?.push(name), undefined, { front: "Notes", systemApps: [{ name: "Calculator", id: "com.apple.calculator" }, { name: "System Settings" }], ahead: options.ahead, named: options.named });
}

test("a dictated search into a spreadsheet is one routine, however it was worded", async () => {
  const collect = "Search a website for something and put the results into a spreadsheet";
  const ask = jev({ routine: collect, "fits.collect": 0.9, "flow.collect.site": "YouTube", "flow.collect.input": "videos about dogs",
    "flow.collect.app": "Microsoft Excel", "flow.collect.order": "The first ones, in the order the page shows them" }, { finished: 0.95 });
  const route: string[] = [], fits: unknown[] = [];
  const result = await resolve("I want you to open my Chrome brows and I want you to search YouTube for videos about dogs and they want you to Put the top 10 in Excel.",
    { ...noModel, jev: (state, questions) => { fits.push(questions["fits.collect"]); return ask(state, questions); } }, { route });
  // A table of facts, such as the population of five cities, is no table of links.
  assert.match(JSON.stringify(fits[0]), /facts or figures in the spreadsheet/);
  const [page, table] = result.steps!;
  assert.deepEqual(page, { kind: "browser", target: "https://www.youtube.com/results?search_query=dogs", browser: "chrome" });
  assert.deepEqual({ ...table, goal: "" }, { kind: "exportLinks", target: "com.microsoft.Excel", goal: "", limit: 10, pageOrder: true });
  assert.equal(result.steps!.length, 2);
  assert.equal(route.at(-1), "Standard actions, chosen by Jev");
});

test("the built-in rules still answer first, without asking Jev", async () => {
  const ask = jev();
  assert.deepEqual((await resolve("open Notes", { ...noModel, jev: ask })).steps, [{ kind: "open", target: "Notes" }]);
  assert.deepEqual((await resolve("scroll down", { ...noModel, jev: ask })).steps, [{ kind: "scroll", target: "com.apple.Notes", value: "down" }]);
  assert.equal(ask.calls, 0);
});

test("Jev's steps start early, and what follows an opened app is work inside it", async () => {
  const early: Step[] = [];
  const open = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Microsoft Excel" };
  const result = await resolve("get excel up and make the first row bold", { ...noModel, jev: jev(open, { family: "think", next: "act" }) }, { onStep: step => early.push(step) });
  assert.deepEqual(result.steps, [{ kind: "open", target: "Microsoft Excel" },
    { kind: "operate", target: "com.microsoft.Excel", goal: "get excel up and make the first row bold" }]);
  assert.deepEqual(early, [{ kind: "open", target: "Microsoft Excel" }]);
});

test("work already in a flow is done once without handing it back to the person", async () => {
  const goal = "On Google Flights I need nonstop flights from Tel Aviv to Rome in February";
  const ask = jev({ routine: "In Google Flights: Look up flights from one place to another",
    "fits.app-google-flights-from-to": 0.95, "flow.app-google-flights-from-to.from": "Tel Aviv", "flow.app-google-flights-from-to.to": "Rome" },
    { family: "inside", next: "act" });
  const result = await resolveMasterRequest(goal, settings, [], { ...noModel, jev: ask }, undefined, undefined,
    [], undefined, undefined, undefined, [], undefined, undefined, { browser: "com.apple.Safari" });
  assert.deepEqual(result.steps, [
    { kind: "browser", target: "https://www.google.com/travel/flights?q=Flights%20from%20Tel+Aviv%20to%20Rome" },
    { kind: "operate", target: "com.apple.Safari", goal },
  ]);
  assert.equal(result.reply, undefined);
});

test("work that begins on a website Bob knows is done there, and no app opens before that is clear", async () => {
  const early: Step[] = [];
  const plan = (text: string, ask: AskJev) => resolveMasterRequest(text, settings, [], { ...noModel, jev: ask }, undefined, undefined, [], undefined, undefined, step => { early.push(step); }, [],
    undefined, undefined, { browser: "com.apple.Safari", systemApps: [{ name: "Mail", id: "com.apple.mail" }] });
  const mail = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Mail" };
  const goal = "in Gmail, reply to the last email from Dana that I agree";
  assert.deepEqual((await plan(goal, jev(mail, { family: "inside", next: "act" }))).steps,
    [{ kind: "browser", target: "https://mail.google.com/" }, { kind: "operate", target: "com.apple.Safari", goal }]);
  assert.deepEqual(early, []);
  // A search there opens its results at once.
  const vases = "in Etsy find blue vases and open the cheapest";
  assert.deepEqual((await plan(vases, jev({ family: "think" }, { fits: 0.95, more: 0.95, "value.query": "blue vases" }))).steps,
    [{ kind: "browser", target: "https://www.etsy.com/search?q=blue+vases" }, { kind: "operate", target: "com.apple.Safari", goal: vases }]);
});

test("in the place Jev led to, Bob goes on only when the person wants it to act there", async () => {
  const open = (app: string) => ({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app });
  const ask = (text: string, ...turns: Parameters<typeof jev>) => resolve(text, { ...noModel, jev: jev(...turns) });
  // An app that comes with macOS and that Jev opened: Bob may work inside it.
  assert.deepEqual((await ask("what is fifteen percent of eighty", open("Calculator"), { family: "inside", next: "act" })).steps,
    [{ kind: "open", target: "Calculator" }, { kind: "operate", target: "com.apple.calculator", goal: "what is fifteen percent of eighty" }]);
  // A folder opens in Finder. It always runs and is none of the apps macOS comes with, and Bob goes on in its window.
  const sort = "open my downloads folder and sort it by size";
  const sorted = await resolveMasterRequest(sort, settings, [], { ...noModel, jev: jev({ family: "folder", folder: "Downloads" }, { family: "inside", next: "act" }) },
    undefined, undefined, desktop, undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", open: [{ id: "com.apple.finder", name: "Finder", active: false }] });
  assert.deepEqual(sorted.steps, [{ kind: "folder", target: "Downloads" }, { kind: "operate", target: "com.apple.finder", goal: sort }]);
  // The person carries on there themselves.
  assert.deepEqual(await ask("I have some sums to do", open("Calculator"), { family: "inside", next: "self" }), { steps: [{ kind: "open", target: "Calculator" }] });
  // System Settings is not Bob's to work in: it says so.
  assert.deepEqual(await ask("my headphones need pairing", { family: "settings", pane: "Bluetooth" }, { family: "inside", next: "act" }),
    { steps: [{ kind: "settings", target: panes.Bluetooth, value: "Bluetooth" }], reply: "The rest is inside System Settings, and that part is yours." });
  // What is left after a web page goes to the planning model. When it adds nothing, the rest is the person's.
  const search = { family: "web", "pick.web": "Search a website or the web for something", site: "YouTube", query: "dog videos" };
  const page = await resolve("dog videos on youtube, the funniest one in chrome",
    { rank: async () => undefined, plan: async () => ({ steps: [] }), jev: jev(search, { family: "inside", next: "act" }) });
  assert.deepEqual(page, { steps: [{ kind: "browser", target: "https://www.youtube.com/results?search_query=dog+videos", browser: "chrome" }],
    reply: "The rest is inside the web page, and that part is yours." });
  // Nothing done yet and Jev places the whole request in the app in front: Bob works there without asking the planning model.
  assert.deepEqual((await ask("make the heading stand out", { family: "inside", within: 0.9 })).steps,
    [{ kind: "operate", target: "com.apple.Notes", goal: "make the heading stand out" }]);
});

test("an older recipient workflow keeps the rest of a calendar invitation", async () => {
  const calendar = { id: "com.apple.iCal", name: "Calendar", active: true };
  const mail = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false };
  const request = "In Calendar find the jazz event and draft an invitation with its time in Outlook to bob-test@example.com";
  const route = [{ kind: "set" as const, role: "AXTextField", label: "Recipient" }];
  const memory = [{ name: "Start an email", aliases: [], steps: [
    { kind: "operate" as const, target: mail.id, goal: "Start a new email to {{input}}", value: "{{input}}", route },
  ] }];
  const result = await resolveMasterRequest(request, settings, [], {
    rank: async () => undefined, jev: jev({ family: "think" }),
    plan: async () => ({ steps: [{ kind: "operate", target: calendar.id, goal: "Find the event" },
      { kind: "flow", id: "learned-0", values: { input: "bob-test@example.com" } }] }),
  }, undefined, undefined, [calendar, mail], undefined, undefined, undefined, memory, undefined, undefined, { front: "Calendar" });
  assert.deepEqual(result.steps, [
    { kind: "operate", target: calendar.id, goal: request },
    { kind: "operate", target: mail.id, goal: request, value: "bob-test@example.com", route },
  ]);
});

test("the planning model also works in apps that are open, and orders a request that goes on in another app", async () => {
  const notes = { id: "com.apple.Notes", name: "Notes", active: true };
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false };
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const safari = { id: "com.apple.Safari", name: "Safari", active: false, browser: true };
  const contexts: { desktopApps: { id: string }[]; allowedApps: string[] }[] = [];
  // As the Mac app sends them: the app in front, and beside it the apps that are only open.
  const ask = (text: string, turn: Parameters<typeof jev>[0], steps: object[], open = [outlook, safari]) => resolveMasterRequest(text, settings, [],
    { rank: async () => undefined, jev: jev(turn), plan: async (_config: unknown, prompt: string) => { contexts.push(JSON.parse(prompt.split("\n").at(-1)!)); return { steps }; } },
    undefined, undefined, [notes], undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", open });
  // "An email" names no app. The model is told the open mail app and may work in it. An open browser is left out.
  const mail = "write an email to dana saying the build passed";
  assert.deepEqual((await ask(mail, { family: "think" }, [{ kind: "operate", target: outlook.id, goal: "x" }])).steps, [{ kind: "operate", target: outlook.id, goal: mail }]);
  assert.deepEqual(contexts[0].desktopApps.map(app => app.id), [notes.id, outlook.id]);
  assert.deepEqual(contexts[0].allowedApps, [notes.id, outlook.id]);
  // An app that is neither open nor named stays out of reach.
  await assert.rejects(ask(mail, { family: "think" }, [{ kind: "operate", target: outlook.id, goal: "x" }], []), /installed, supported app/);
  // Jev places the next step in the app in front and says the request does not end there: the model orders both apps.
  const said = "copy what is written here into a new email";
  const both = await ask(said, { family: "inside", within: 0.2 }, [{ kind: "operate", target: notes.id, goal: "x" }, { kind: "operate", target: outlook.id, goal: "y" }]);
  assert.deepEqual(both.steps, [{ kind: "operate", target: notes.id, goal: said }, { kind: "operate", target: outlook.id, goal: said }]);
  // Results that go to a kind of app the request does not name are the model's to place, and a page it names twice opens once.
  const search = "search youtube for dogs and put the top ten in a spreadsheet";
  const collect = { kind: "collect", site: "youtube", query: "dogs", app: excel.id, order: "shown", count: 10 };
  const table = await ask(search, { family: "think" }, [{ kind: "search", site: "youtube", query: "dogs" }, collect], [excel]);
  assert.deepEqual(table.steps!.map(step => step.kind), ["browser", "exportLinks"]);
  assert.equal(table.steps![1].target, excel.id);
  // A site's front page that the model opens before the page it wants there is left out.
  const twice = await ask("go to youtube and search youtube for dogs", { family: "think" },
    [{ kind: "site", address: "https://www.youtube.com/" }, { kind: "search", site: "youtube", query: "dogs" }]);
  assert.deepEqual(twice.steps!.map(step => step.target), ["https://www.youtube.com/results?search_query=dogs"]);
  // Work in one window that the model gives twice in a row is done once.
  const once = await ask(mail, { family: "think" }, [{ kind: "operate", target: outlook.id, goal: "x" }, { kind: "operate", target: outlook.id, goal: "y" }]);
  assert.deepEqual(once.steps, [{ kind: "operate", target: outlook.id, goal: mail }]);
  // Links that go into a web page are kept for it: the model names the browser, then the page and the work in it.
  const intoPage = (steps: object[]) => resolveMasterRequest("search youtube for dogs and put the top five links into a new page on notion", settings, [],
    { rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => ({ steps }) },
    undefined, undefined, [notes, safari], undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", browser: safari.id, open: [] });
  const kept = { kind: "collect", site: "youtube", query: "dogs", app: safari.id, order: "shown", count: 5 };
  const inNotion = await intoPage([kept, { kind: "site", address: "https://www.notion.so/" }, { kind: "operate", target: safari.id, goal: "x" }]);
  assert.deepEqual(inNotion.steps!.map(step => [step.kind, step.target]), [["browser", "https://www.youtube.com/results?search_query=dogs"],
    ["exportLinks", safari.id], ["browser", "https://www.notion.so/"], ["operate", safari.id]]);
  // Kept links with no work in a page after them would go nowhere.
  await assert.rejects(intoPage([kept]), /could not turn that request/);
  // With no such app open, Bob asks for a name and the model is not asked.
  const asked = contexts.length;
  assert.match((await ask(search, { family: "think" }, [], [])).reply!, /^Name one installed app/);
  assert.equal(contexts.length, asked);
  // Words that could mean several apps are the model's to place as well: "a new mail" is no app here.
  const mailApp = { id: "com.apple.mail", name: "Mail", active: false };
  const shown = { kind: "browser", browser: "safari", target: "https://www.youtube.com/results?search_query=dogs" } as const;
  const places = await resolveMasterRequest("put the top five of them into a new mail in Outlook", settings, [],
    { rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => ({ steps: [{ kind: "collect", app: outlook.id, order: "shown", count: 5 }] }) },
    undefined, shown, [outlook, mailApp], undefined, undefined, undefined, [], undefined, undefined, { front: "Safari", open: [excel] });
  assert.deepEqual(places.steps!.map(step => [step.kind, step.target]), [["exportLinks", outlook.id]]);
});

test("a request that names no installed app is not opened as one", async () => {
  // The rules read "open the wifi page" as an app called "wifi page".
  const page = await resolve("open the wifi page", { ...noModel, jev: jev({ family: "settings", pane: "Wi-Fi" }, { finished: 0.9 }) });
  assert.deepEqual(page.steps, [{ kind: "settings", target: panes["Wi-Fi"], value: "Wi-Fi" }]);
  // An app this Mac has opens by its name, also one Bob does not work inside. Without such an app the name is most
  // often a website, and the planning model knows its address.
  assert.deepEqual((await resolve("open Ghostty", { ...noModel, jev: jev() }, { named: ["Ghostty"] })).steps, [{ kind: "open", target: "Ghostty" }]);
  assert.deepEqual((await resolve("open Ghostty", { rank: async () => undefined, jev: jev({ family: "think" }),
    plan: async () => ({ steps: [{ kind: "site", address: "https://ghostty.org/" }] }) })).steps, [{ kind: "browser", target: "https://ghostty.org/" }]);
  // The rules alone, asked ahead of the full request, leave such a name for it. An app this Mac has opens at once.
  const rules = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "local" } });
  const probe = (text: string) => resolveMasterRequest(text, rules, [], noModel, undefined, undefined, desktop, undefined, undefined, undefined, [],
    undefined, undefined, { front: "Notes", rules: true });
  assert.equal((await probe("open the wifi page")).steps, undefined);
  assert.deepEqual((await probe("open Notes")).steps, [{ kind: "open", target: "Notes" }]);
  // The usual words for a page of System Settings are a built-in flow, which answers the rules' question too.
  assert.deepEqual((await probe("open wifi settings")).steps, [{ kind: "settings", target: panes["Wi-Fi"], value: "Wi-Fi" }]);
  // "Google Calendar" is the site, not a search for "calendar".
  assert.deepEqual((await resolve("google calendar in the browser", { ...noModel, jev: jev() })).steps, [{ kind: "browser", target: "https://calendar.google.com/" }]);
});

test("a website Bob has a topic for opens by its name, unless this Mac has an app of that name", async () => {
  const opened = async (text: string, named: string[] = []) => (await resolve(text, { ...noModel, jev: jev() }, { named })).steps;
  const etsy = { kind: "browser", target: "https://www.etsy.com/" };
  for (const text of ["Open Etsy", "Go to Etsy.", "Visit Etsy", "Take me to Etsy please", "Open the Etsy website"]) assert.deepEqual(await opened(text), [etsy], text);
  for (const text of ["Open Etsy", "Go to Etsy"]) assert.deepEqual(await opened(text, ["Etsy"]), [{ kind: "open", target: "Etsy" }], text);
  // A browser or the word "website" says which of the two is meant.
  assert.deepEqual(await opened("Open the Etsy website", ["Etsy"]), [etsy]);
  assert.deepEqual(await opened("Open Etsy in Chrome", ["Etsy", "Google Chrome"]), [{ ...etsy, browser: "chrome" }]);
  // Several places in one request, each with a word of its own or in one list.
  const notes = { kind: "open", target: "Notes" }, youtube = { kind: "browser", target: "https://www.youtube.com/" }, calculator = { kind: "open", target: "Calculator" };
  assert.deepEqual(await opened("Open Notes and go to Etsy"), [notes, etsy]);
  for (const text of ["Open Notes, YouTube and Calculator", "Open Notes, open YouTube and open Calculator", "Open the Notes app, YouTube, and Calculator"]) {
    assert.deepEqual(await opened(text), [notes, youtube, calculator], text);
  }
  assert.deepEqual(await opened("Open Etsy and YouTube in Chrome"), [{ ...etsy, browser: "chrome" }, { ...youtube, browser: "chrome" }]);
  // The recognizer writes "in Chrome" as "and Chrome". After an app alone the browser is one more app to open.
  for (const text of ["Open Etsy and Chrome", "Open Chrome and Etsy"]) assert.deepEqual(await opened(text), [{ ...etsy, browser: "chrome" }], text);
  assert.deepEqual(await opened("Open Notes and Chrome"), [notes, { kind: "open", target: "Google Chrome" }]);
  // A search after an app is one inside that app, and a name nobody knows leaves the list to the models.
  await assert.rejects(opened("Open Notes and search for milk"), /the planning model was asked/);
  await assert.rejects(opened("Open Notes and Bananarama"), /the planning model was asked/);
});

test("a search that names no website is Jev's to place while an app that is no browser is in front", async () => {
  const stays = "search for my shopping list";
  // Notes is in front. Jev places the search inside it and says all of it happens there: the search of Notes' own
  // built-in flows runs, with the words Jev reads for it. An app without such a flow gets work in its window.
  const typed = async (...turns: Parameters<typeof jev>) => ((await resolve(stays, { ...noModel, jev: jev(...turns) })).steps as { kind: string; target: string; value?: string }[])
    .map(({ kind, target, value }) => ({ kind, target, value }));
  const inside = { family: "inside", within: 0.9 };
  assert.deepEqual(await typed(inside, { fits: 0.9, "value.input": "my shopping list" }), [{ kind: "type", target: "com.apple.Notes", value: "my shopping list" }]);
  // The wording took "my shopping list". Jev reads the words itself, and they are the ones typed.
  assert.deepEqual(await typed(inside, { fits: 0.9, "value.input": "shopping list" }), [{ kind: "type", target: "com.apple.Notes", value: "shopping list" }]);
  // Jev does not read the request as that search: Bob works in the window with the whole request.
  assert.deepEqual(await typed(inside, { fits: 0.2 }), [{ kind: "operate", target: "com.apple.Notes", value: undefined }]);
  const tidy = "tidy up what is written here";
  assert.deepEqual((await resolve(tidy, { ...noModel, jev: jev({ family: "inside", within: 0.9 }) })).steps, [{ kind: "operate", target: "com.apple.Notes", goal: tidy }]);
  // Jev reads a web search: the page the rules open too, started as soon as Jev has said so.
  const early: Step[] = [];
  const search = { family: "web", "pick.web": "Search a website or the web for something", query: "cheap flights to Rome" };
  const page = [{ kind: "browser", target: "https://www.google.com/search?q=cheap+flights+to+Rome" }];
  assert.deepEqual((await resolve("search for cheap flights to Rome", { ...noModel, jev: jev(search, { finished: 0.95 }) }, { onStep: step => early.push(step) })).steps, page);
  assert.deepEqual(early, page);
  // The rules read one search, so Jev's search is the whole plan also when Jev is not sure nothing is left.
  assert.deepEqual((await resolve("search for cheap flights to Rome", { ...noModel, jev: jev(search, { family: "think" }) })).steps, page);
  // Jev picks the flow that goes to the search field of Notes. It takes no words, so it is not the search the person
  // asked for: the planning model is told what was done and adds what is left.
  let told: string[] | undefined;
  const field = await resolve(stays, { rank: async () => undefined,
    plan: async (_config: unknown, prompt: string) => {
      told = JSON.parse(prompt.split("\n").at(-1)!).done;
      return { steps: [{ kind: "operate", target: "com.apple.Notes", goal: "anything" }] };
    },
    jev: jev({ routine: "In Notes: Go to the search field for notes", "fits.app-notes-search-box": 0.9 }, { family: "think" }) });
  assert.deepEqual(field.steps!.map(step => step.kind), ["menu", "operate"]);
  assert.deepEqual(field.steps!.at(-1), { kind: "operate", target: "com.apple.Notes", goal: stays });
  assert.equal(told?.length, 1);
  // Jev is not sure, or says the request does not stay in the app: the planning model reads the request, and the
  // words the rules took for the search are not searched for by themselves. With no planning model the rule stands.
  const foxes = [{ kind: "browser", target: "https://www.google.com/search?q=foxes" }];
  const jevOnly = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "jev" } });
  for (const turn of [{ family: ["inside", 0.5] as [string, number] }, { family: "inside", within: 0.2 }, { family: "think" }]) {
    let asked = 0;
    const model = { rank: async () => undefined, plan: async () => { asked++; return { steps: [{ kind: "search", site: "google", query: "foxes" }] }; } };
    assert.deepEqual((await resolve("search for red foxes", { ...model, jev: jev(turn) })).steps, foxes);
    assert.equal(asked, 1);
    assert.deepEqual((await resolveMasterRequest("search for foxes", jevOnly, [], { ...noModel, jev: jev(turn) }, undefined, undefined, desktop, undefined,
      undefined, undefined, [], undefined, undefined, { front: "Notes" })).steps, foxes);
  }
  // A named website places the search, and Jev reads its words: one call, before anything opens.
  const words = jev({ fits: 0.9, "value.query": "foxes" });
  assert.deepEqual((await resolve("search for foxes for me on youtube", { ...noModel, jev: words })).steps,
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=foxes" }]);
  assert.equal(words.calls, 1);
  // A search that names a browser is not for the app in front: Jev reads its words before the page opens.
  const inChrome = jev({ fits: 0.9, "value.query": "red shoes" });
  assert.deepEqual((await resolve("search for red shoes for me in chrome", { ...noModel, jev: inChrome })).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=red+shoes", browser: "chrome" }]);
  assert.equal(inChrome.calls, 1);
  // Asked while the person may still be speaking, the rules alone leave it for Jev, and work inside the app for the full request.
  const probe = (decision: "local" | "jev", mac: { rules?: boolean; ahead?: boolean }, ask?: AskJev) => resolveMasterRequest(stays,
    masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: decision } }), [], { ...noModel, jev: ask }, undefined, undefined, desktop,
    undefined, undefined, () => assert.fail("a step started early"), [], undefined, undefined, { front: "Notes", ...mac });
  assert.equal((await probe("local", { rules: true })).steps, undefined);
  assert.equal((await probe("jev", { ahead: true }, jev({ family: "inside", within: 0.9 }))).steps, undefined);
  // The same when Jev is sure of the words a web search would take: Jev placed the search in the app in front.
  assert.equal((await probe("jev", { ahead: true }, jev({ family: "inside", within: 0.9 }, { fits: 0.9, "value.query": "my shopping list" }))).steps, undefined);
  // Jev is asked and is not sure: the search waits for the full request, where the planning model reads it.
  assert.equal((await probe("jev", { ahead: true }, jev({ family: "think" }))).steps, undefined);
});

test("the browser a request names is none of the words Jev may search for", async () => {
  const web = { family: "web", "pick.web": "Search a website or the web for something" };
  for (const [text, words, chrome] of [["Find me a recipe for lentil soup in Chrome", "recipe for lentil soup", false],
    ["Find out how to block ads in Chrome", "how to block ads in Chrome", true]] as const) {
    const scripted = jev({ ...web, query: words }, { finished: 0.95 }), offered: string[] = [];
    const asked: AskJev = (state, questions) => {
      const { query } = questions;
      if (query?.type === "choice") offered.push(...Object.values(query.criteria));
      return scripted(state, questions);
    };
    const { steps } = await resolve(text, { ...noModel, jev: asked }, { named: ["Google Chrome"] });
    assert.deepEqual(steps, [{ kind: "browser", target: "https://www.google.com/search?q=" + words.replaceAll(" ", "+"), browser: "chrome" }]);
    assert.equal(offered.some(option => option.includes("Chrome")), chrome, text);
  }
});

test("the wording of a request names an action, and Jev reads the words the action takes", async () => {
  const youtube = (query: string) => [{ kind: "browser", target: "https://www.youtube.com/results?search_query=" + query }];
  const jevOnly = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "jev" } });
  const rules = masterSettingsSchema.parse({ planner: { provider: "local" } });
  type Mac = NonNullable<Parameters<typeof resolveMasterRequest>[13]>;
  const ask = async (text: string, config: typeof settings, services: Services, mac: Mac = {}) => {
    const route: string[] = [];
    const result = await resolveMasterRequest(text, config, [], services, undefined, undefined, desktop, undefined, undefined, undefined, [],
      name => route.push(name), undefined, { front: "Notes", ...mac });
    return { steps: result.steps, route };
  };
  const planned = (answer: unknown) => {
    const model = { asked: 0, rank: async () => undefined, plan: async () => { model.asked++; return answer; } };
    return model;
  };
  // The words that follow "search for" are not all the thing to search for. Jev says which are.
  const polite = "search youtube for dog videos for me please";
  const read = await ask(polite, settings, { ...noModel, jev: jev({ fits: 0.9, "value.query": "dog videos" }) });
  assert.deepEqual(read.steps, youtube("dog+videos"));
  assert.equal(read.route.at(-2), "The words of the request, read by Jev");
  // Jev counts the "google" of "google red pandas" as one of the words. It says where to search.
  assert.deepEqual((await ask("google red pandas", settings, { ...noModel, jev: jev({ fits: 0.9, "value.query": "google red pandas" }) })).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=red+pandas" }]);
  // In these it is a part of what the person looks for.
  assert.deepEqual((await ask("search for Google stock price", settings, { ...noModel, jev: jev({ fits: 0.9, "value.query": "Google stock price" }) })).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=Google+stock+price" }]);
  assert.deepEqual((await ask("search youtube for YouTube Premium price", settings, { ...noModel, jev: jev({ fits: 0.9, "value.query": "YouTube Premium price" }) })).steps, youtube("YouTube+Premium+price"));
  // A browser named at the end is where the page opens, whichever one is in front, and no word to search for. In a
  // question it can be what the question is about, so Jev reads that with the browser in it.
  const safari = { front: "Safari", browser: "com.apple.Safari" };
  for (const [text, given, words] of [["search youtube for dog videos in Chrome", "search youtube for dog videos", "dog videos"],
    ["search youtube for how to block ads in Chrome", "search youtube for how to block ads in Chrome", "how to block ads in Chrome"]]) {
    const reads = jev({ fits: 0.9, "value.query": words }), seen: string[] = [];
    const named = await ask(text, settings, { ...noModel, jev: (state, questions) => { seen.push((state as { request: string }).request); return reads(state, questions); } }, safari);
    assert.deepEqual(named.steps, youtube(words.replaceAll(" ", "+")).map(step => ({ ...step, browser: "chrome" })), text);
    assert.deepEqual(seen, [given]);
  }
  // The request asks for more than the search, or for something else: it is read as a whole, by Jev and then by the
  // planning model, and the words the wording took are not searched for by themselves.
  const whole = [{ kind: "search", site: "youtube", query: "dog videos" }];
  for (const [turn, note] of [[{ fits: 0.9, more: 0.9, "value.query": "dog videos" }, /^Jev reads more in the request than: Search YouTube/],
    [{ fits: 0.2, "value.query": "dog videos" }, /^Jev reads the request as something other than: Search YouTube/],
    [{ fits: 0.9 }, /^Jev is not sure of the words for: Search YouTube/]] as const) {
    const model = planned({ steps: whole });
    const passed = await ask(polite, settings, { ...model, jev: jev(turn, { family: "think" }) });
    assert.deepEqual(passed.steps, youtube("dog+videos"));
    assert.equal(model.asked, 1);
    assert.ok(passed.route.some(name => note.test(name)), passed.route.join(" | "));
  }
  // With no planning model to read the request, words Jev is not sure of stay as the wording took them: all that
  // follows "for", less the polite word the rules know.
  assert.deepEqual((await ask(polite, jevOnly, { ...noModel, jev: jev({ fits: 0.9 }) })).steps, youtube("dog+videos+for+me"));
  // Jev does not answer: the request is read as a whole.
  const silent = planned({ steps: whole });
  const unanswered = await ask(polite, settings, { ...silent, jev: async () => { throw new Error("offline"); } });
  assert.deepEqual(unanswered.steps, youtube("dog+videos"));
  assert.ok(unanswered.route.includes("Jev did not answer about the words: offline"));
  // Without Jev the wording stands, as it did before.
  assert.deepEqual((await ask(polite, rules, noModel)).steps, youtube("dog+videos+for+me"));
  // An app's own flow takes its words the same way: the wording names the flow, Jev reads what it searches for.
  const notes = "search notes for my shopping list please";
  const typed = (value: string) => [{ kind: "type", target: "com.apple.Notes", value }];
  const flow = async (...turns: Parameters<typeof jev>) => ((await ask(notes, settings, { ...planned({ reply: "Which note?" }), jev: jev(...turns) })).steps ?? [])
    .map(step => ({ kind: step.kind, target: step.target, value: "value" in step ? step.value : undefined }));
  assert.deepEqual(await flow({ fits: 0.9, "value.input": "shopping list" }), typed("shopping list"));
  assert.deepEqual(await flow({ fits: 0.2 }, { family: "think" }), []);
  // Asked by the rules alone before the request is read in full, nothing that takes words is answered: the words may
  // not be complete. A part the person has gone on from is, and its words are read like those of a whole request.
  const unasked = jev();
  assert.equal((await ask(polite, rules, { ...noModel, jev: unasked }, { rules: true })).steps, undefined);
  assert.equal((await ask(notes, rules, { ...noModel, jev: unasked }, { rules: true })).steps, undefined);
  assert.equal(unasked.calls, 0);
  const search = { family: "web", "pick.web": "Search a website or the web for something", site: "YouTube", query: "dog" };
  const part = await ask("search youtube for dog", jevOnly, { ...noModel, jev: jev({ fits: 0.9, "value.query": "dog" }) }, { ahead: true });
  assert.deepEqual(part.steps, youtube("dog"));
  // A search inside a longer plan takes its words from the wording too. Jev carries the request out a step at a time
  // and reads the words. Where Jev is not sure the wording stands. Asked alone, the rules leave it to Jev.
  const two = "search youtube for dog videos for me and then open notes";
  const open = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Notes" };
  const driven = await ask(two, settings, { ...noModel, jev: jev({ ...search, query: "dog videos" }, open, { finished: 0.95 }) });
  assert.deepEqual(driven.steps, [...youtube("dog+videos"), { kind: "open", target: "Notes" }]);
  assert.equal(driven.route.at(-1), "Standard actions, chosen by Jev");
  const worded = [...youtube("dog+videos+for+me"), { kind: "open", target: "Notes" }];
  assert.deepEqual((await ask(two, settings, { ...noModel, jev: jev({ family: "think" }) })).steps, worded);
  assert.deepEqual((await ask(two, rules, noModel)).steps, worded);
  assert.equal((await ask(two, rules, { ...noModel, jev: unasked }, { rules: true })).steps, undefined);
  assert.equal(unasked.calls, 0);
  // Where the plan of the wording begins with the steps Jev was sure of, it stands for the rest.
  const chrome = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Google Chrome" };
  assert.deepEqual((await ask("Open my Chrome browser and go to YouTube and look for dogs", settings, { ...noModel, jev: jev(chrome, { family: "think" }) })).steps,
    [{ kind: "open", target: "Google Chrome" }, { ...youtube("dogs")[0], browser: "chrome" }]);
  // Asked while the person still speaks, Jev answers the same way, so Bob can begin.
  assert.deepEqual((await ask(two, jevOnly, { ...noModel, jev: jev({ family: "think" }) }, { ahead: true })).steps, worded);
  assert.deepEqual((await ask("open notes", jevOnly, { ...noModel, jev: jev() }, { ahead: true })).steps, [{ kind: "open", target: "Notes" }]);
  // The recognizer can cut a word off in its middle. An app this Mac does not have waits for the full request.
  assert.equal((await ask("open n", jevOnly, { ...noModel, jev: jev() }, { ahead: true })).steps, undefined);
  assert.equal((await ask("open n", settings, { ...noModel, jev: jev() }, { early: true })).steps, undefined);
  assert.deepEqual((await ask("open notes", settings, { ...noModel, jev: jev() }, { early: true })).steps, [{ kind: "open", target: "Notes" }]);
  assert.deepEqual((await ask("open zorblax", jevOnly, { ...noModel, jev: jev() })).steps, [{ kind: "open", target: "zorblax" }]);
});

test("“the” before an app's name can mean a part of the app in front, and Jev says which", async () => {
  const words = "show me the calculator", app = [{ kind: "open", target: "Calculator" }];
  assert.deepEqual((await resolve(words, { ...noModel, jev: jev({ family: "inside", within: 0.9 }) })).steps, [{ kind: "operate", target: "com.apple.Notes", goal: words }]);
  // Where Jev is not sure, it is the app.
  assert.deepEqual((await resolve(words, { ...noModel, jev: jev({ family: "think" }) })).steps, app);
  // Said without it, the name is the app's, and nobody has to ask.
  const unasked = jev();
  assert.deepEqual((await resolve("show me Calculator", { ...noModel, jev: unasked })).steps, app);
  assert.equal(unasked.calls, 0);
});

test("the planning model gets what Jev did and adds only what is left", async () => {
  const early: Step[] = [];
  const window = { family: "window", "pick.window": left };
  let context: { done?: string[] } = {};
  const plan = async (_config: unknown, prompt: string) => {
    context = JSON.parse(prompt.split("\n").at(-1)!);
    return { steps: [{ kind: "settings", target: "Displays" }, { kind: "operate", target: "com.apple.Notes", goal: "anything" }] };
  };
  const result = await resolve("put this on the left, show the display settings and tidy my note",
    { rank: async () => undefined, plan, jev: jev(window, { family: "think" }) }, { onStep: step => early.push(step) });
  assert.deepEqual(context.done, ["Made the Notes window take the left half of the screen"]);
  assert.deepEqual(result.steps, [{ kind: "window", target: "front", value: "left" },
    { kind: "settings", target: panes.Displays, value: "Displays" },
    { kind: "operate", target: "com.apple.Notes", goal: "put this on the left, show the display settings and tidy my note" }]);
  assert.deepEqual(early, [{ kind: "window", target: "front", value: "left" }]);
  // Nothing left for the model: Jev's steps are the plan.
  const nothing = await resolve("put this on the left somehow", { rank: async () => undefined, plan: async () => ({ steps: [] }), jev: jev(window, { family: "think" }) });
  assert.deepEqual(nothing.steps, [{ kind: "window", target: "front", value: "left" }]);
  // Work inside an app gets the whole request wherever it stands in the plan, and one request can work in several apps.
  const said = "copy my note into a new sheet in excel and then put this on the left";
  const chain = await resolve(said, { rank: async () => undefined, jev: jev({ family: "think" }),
    plan: async () => ({ steps: [{ kind: "operate", target: "com.apple.Notes", goal: "x" }, { kind: "operate", target: "com.microsoft.Excel", goal: "y" },
      { kind: "window", target: "front", value: "left" }] }) });
  assert.deepEqual(chain.steps, [{ kind: "operate", target: "com.apple.Notes", goal: said }, { kind: "operate", target: "com.microsoft.Excel", goal: said },
    { kind: "window", target: "front", value: "left" }]);
});

test("the planning model hears of the other apps of this Mac and may work in them", async () => {
  const clock = { id: "com.apple.clock", name: "Clock" }, mail = { id: "com.apple.mail", name: "Mail" };
  const prompts: string[] = [];
  const ask = async (text: string, answer: unknown, config = settings) => (await resolveMasterRequest(text, config, [],
    { rank: async () => undefined, jev: jev({ family: "think" }), plan: async (_config: unknown, prompt: string) => { prompts.push(prompt); return answer; } },
    undefined, undefined, desktop, undefined, undefined, undefined, [], undefined, undefined,
    { front: "Notes", have: [clock, mail, { id: "com.apple.Notes", name: "Notes" }, { id: "com.apple.Safari", name: "Safari" }] })).steps;
  const timer = "Start a timer for ten minutes";
  const steps = [{ kind: "open", target: "Clock" }, { kind: "operate", target: clock.id, goal: timer }];
  assert.deepEqual(await ask(timer, { steps }), steps);
  // The apps it is told of anyway, and browsers, are not among them.
  assert.deepEqual(JSON.parse(prompts[0].split("\n").at(-1)!).otherApps, { Clock: clock.id, Mail: mail.id });
  // The links of a search can go into one of them too.
  const links = await ask("Find ten kites on YouTube and mail me the links", { steps: [{ kind: "collect", site: "youtube", query: "kites", count: 10, order: "shown", app: mail.id }] });
  assert.deepEqual(links!.map(step => [step.kind, step.target]), [["browser", "https://www.youtube.com/results?search_query=kites"], ["exportLinks", mail.id]]);
  // A search may join the words of the request with small ones of its own.
  assert.deepEqual(await ask("Compare fifty dollars to euros for my trip", { steps: [{ kind: "search", site: "google", query: "fifty dollars in euros" }] }),
    [{ kind: "browser", target: "https://www.google.com/search?q=fifty+dollars+in+euros" }]);
  // With access to some apps only, no other is told or worked in.
  const some = masterSettingsSchema.parse({ ...settings, allowAllApps: false, allowedApps: ["com.apple.Notes"] });
  await assert.rejects(ask(timer, { steps }, some), /must be enabled/);
  assert.equal(JSON.parse(prompts.at(-1)!.split("\n").at(-1)!).otherApps, undefined);
});

test("a right step counts when it names its app or its browser once more, or comes without the list around it", async () => {
  const chrome = "com.google.Chrome", letter = "Open Excel and write a short letter about a picnic";
  let asked = 0;
  const ask = async (text: string, ...answers: unknown[]) => {
    asked = 0;
    return (await resolveMasterRequest(text, settings, [], { rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => answers[asked++] },
      undefined, undefined, desktop, undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", browser: chrome })).steps;
  };
  const excel = "com.microsoft.Excel";
  assert.deepEqual(await ask(letter, { steps: [{ kind: "open", target: "Microsoft Excel", app: excel }, { kind: "operate", app: excel, goal: "write a letter" }] }),
    [{ kind: "open", target: "Microsoft Excel" }, { kind: "operate", target: excel, goal: letter }]);
  assert.equal(asked, 1);
  // The app to open by its bundle ID, in either field.
  for (const open of [{ kind: "open", app: excel }, { kind: "open", target: excel }, { kind: "open", goal: "Open Microsoft Excel" }]) {
    assert.deepEqual((await ask(letter, { steps: [open, { kind: "operate", app: excel, goal: "write a letter" }] }))?.[0], { kind: "open", target: "Microsoft Excel" });
    assert.equal(asked, 1);
  }
  const kettle = "Buy a red kettle on Amazon";
  assert.deepEqual(await ask(kettle, { steps: [{ kind: "browser", target: "https://www.amazon.com/", browser: chrome }, { kind: "operate", target: chrome, goal: "red kettle" }] }),
    [{ kind: "browser", target: "https://www.amazon.com/" }, { kind: "operate", target: chrome, goal: kettle }]);
  assert.equal(asked, 1);
  // The browser the person names stays the one the page opens in.
  assert.deepEqual((await ask("Order a red kettle on Amazon in Safari", { steps: [{ kind: "browser", target: "https://www.amazon.com/" }] })),
    [{ kind: "browser", target: "https://www.amazon.com/", browser: "safari" }]);
  assert.deepEqual(await ask("Do my letter", { kind: "operate", target: "com.apple.Notes", goal: "letter" }), [{ kind: "operate", target: "com.apple.Notes", goal: "Do my letter" }]);
  assert.equal(asked, 1);
  // A field that says more than where the step happens is no slip: the plan is asked for once more.
  const search = { kind: "search", site: "google", query: "red kettle" };
  assert.deepEqual(await ask("Look for a red kettle and note it", { steps: [{ ...search, app: "com.apple.Notes" }] }, { steps: [search] }),
    [{ kind: "browser", target: "https://www.google.com/search?q=red+kettle" }]);
  assert.equal(asked, 2);
});

test("the result of a calculation is no link of a page", async () => {
  const text = "Open the calculator, multiply twelve by thirty seven and write the result into a note";
  const steps = [{ kind: "operate", target: "com.apple.calculator", goal: text }, { kind: "operate", target: "com.apple.Notes", goal: text }];
  const calculator = { id: "com.apple.calculator", name: "Calculator", active: false };
  const plan = (request: string) => resolveMasterRequest(request, settings, [], { rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => ({ steps }) },
    undefined, undefined, [...desktop, calculator], undefined, undefined, undefined, [], undefined, undefined, { front: "Notes" });
  assert.deepEqual((await plan(text)).steps, steps);
  // Two apps and links: Bob asks where they go.
  assert.equal((await plan("Search for kites with the calculator open and write the results into a note in Notes or Calculator")).reply, "Which app should receive the links?");
});

test("the planning model names a search into a spreadsheet by its parts", async () => {
  const collect = { kind: "collect", site: "youtube", query: "cooking shows", app: "com.microsoft.Excel", order: "newest", count: 5 };
  const services = (step: object) => ({ rank: async () => undefined, plan: async () => ({ steps: [step] }), jev: jev({ family: "think" }) });
  const result = await resolve("I would love the five newest cooking shows from youtube as rows in excel", services(collect));
  assert.deepEqual(result.steps!.map(step => step.kind), ["browser", "exportLinks"]);
  assert.deepEqual({ ...result.steps![1], goal: "" }, { kind: "exportLinks", target: "com.microsoft.Excel", goal: "", limit: 5, rankByDate: true });
  // The search Jev already opened is not opened a second time for the spreadsheet.
  const searched = { family: "web", "pick.web": "Search a website or the web for something", site: "YouTube", query: "cooking shows" };
  const after = await resolve("cooking shows on youtube please and then the five newest as rows in excel",
    { ...services(collect), jev: jev(searched, { family: "inside", next: "act" }) });
  assert.deepEqual(after.steps!.map(step => step.kind), ["browser", "exportLinks"]);
  // Words the person did not say, an app that is no spreadsheet target and a made-up table are refused.
  for (const bad of [{ ...collect, query: "something else" }, { ...collect, app: "com.google.Chrome" },
    { kind: "exportLinks", target: "com.microsoft.Excel", goal: "x" }, { kind: "settings", target: "Nowhere" }]) {
    await assert.rejects(resolve("I would love the five newest cooking shows from youtube as rows in excel", services(bad)), /could not turn that request/);
  }
});

test("a plan Bob cannot carry out is asked for once more, with what was wrong with it", async () => {
  const said = "I would love some cooking shows from youtube", search = { kind: "search", site: "youtube", query: "cooking shows" };
  const planner = (...answers: object[]) => {
    const prompts: string[] = [];
    return { prompts, services: { rank: async () => undefined, jev: jev({ family: "think" }), plan: async (_config: unknown, prompt: string) => {
      prompts.push(prompt);
      return answers[prompts.length - 1];
    } } };
  };
  const made = planner({ steps: [{ ...search, query: "the best chefs" }] }, { steps: [search] });
  const route: string[] = [];
  const result = await resolve(said, made.services, { route });
  assert.deepEqual(result.steps!.map(step => step.kind), ["browser"]);
  assert.doesNotMatch(made.prompts[0], /was refused/);
  assert.match(made.prompts[1], /Your last plan .*the best chefs.* was refused: the query of a search has to hold words of the request\./);
  assert.equal(JSON.parse(made.prompts[1].split("\n").at(-1)!).request, said);
  assert.ok(route.includes("Asked for another plan: the query of a search has to hold words of the request."));
  // The second plan has the last word, and a question is not asked about again.
  const stubborn = planner({ steps: [{ kind: "press", target: "x", control: "y" }] }, { steps: [{ kind: "press", target: "x", control: "y" }] });
  await assert.rejects(resolve(said, stubborn.services), /could not turn that request/);
  assert.equal(stubborn.prompts.length, 2);
  // The model hears which of its steps has no form.
  const formless = planner({ steps: [search, { kind: "open" }] }, { steps: [search] });
  assert.deepEqual((await resolve(said, formless.services)).steps!.map(step => step.kind), ["browser"]);
  assert.match(formless.prompts[1], /was refused: its step \{"kind":"open"\} is not one of the forms described above\./);
  const question = planner({ reply: "Which shows?" });
  assert.equal((await resolve(said, question.services)).reply, "Which shows?");
  // The model can make up an app that this Mac does not have.
  const unknown = { steps: [{ kind: "operate", target: "com.example.unknown", goal: said }] }, corrected = planner(unknown, { steps: [search] });
  assert.deepEqual((await resolve(said, corrected.services)).steps!.map(step => step.kind), ["browser"]);
  assert.match(corrected.prompts[1], /was refused: the app of an operate step has to be a bundle ID of desktopApps, allowedApps or otherApps/);
  const elsewhere = planner(unknown, unknown);
  await assert.rejects(resolve(said, elsewhere.services), /installed, supported app/);
  assert.equal(elsewhere.prompts.length, 2);
});

test("a reply alone is asked about once where the person wants something done", async () => {
  const text = "Translate good morning into Japanese and write it into TextEdit", notes = { kind: "operate", target: "com.apple.Notes", goal: "Write it" };
  const ask = async (doing: number, ...answers: object[]) => {
    const prompts: string[] = [], given = [...answers];
    const result = await resolve(text, { rank: async () => undefined, jev: jev({ family: "think" }, { sure: doing }),
      plan: async (_config: unknown, prompt: string) => { prompts.push(prompt); return given.length > 1 ? given.shift() : given[0]; } } as Services);
    return { result, asked: prompts.length, prompts };
  };
  const reply = { reply: "おはよう" };
  const worked = await ask(0.95, reply, { steps: [notes] });
  assert.deepEqual([worked.result.steps?.map(step => step.kind), worked.asked], [["operate"], 2]);
  assert.match(worked.prompts[1], /only a reply, and the person wants something done/);
  // The same reply again stands: Bob has to ask something first, or cannot do it. An answer to a question needs no second look.
  assert.deepEqual(await ask(0.95, reply).then(({ result, asked }) => [result.reply, asked]), [reply.reply, 2]);
  assert.deepEqual(await ask(0.05, reply).then(({ result, asked }) => [result.reply, asked]), [reply.reply, 1]);
  // A second answer Bob cannot use leaves the first one standing.
  assert.deepEqual(await ask(0.95, reply, { steps: [{ kind: "press", target: "x", control: "y" }] }).then(({ result, asked }) => [result.reply, asked]), [reply.reply, 2]);
});

test("whether the person wants something done is asked of the words said now, not of the request before them", async () => {
  const said = "what does that one mean", states: unknown[] = [], scripted = jev({ follows: 0.9 }, { family: "think" }, { sure: 0.05 });
  const history = [{ role: "user" as const, text: "search youtube for sourdough starter" }, { role: "assistant" as const, text: "Opened a search on YouTube for “sourdough starter”." }];
  const result = await resolveMasterRequest(said, settings, history, { rank: async () => undefined, plan: async () => ({ reply: "Flour and water, left to rise." }),
    jev: (state, questions) => { if ("sure" in questions) states.push(state); return scripted(state, questions); } }, undefined, undefined, desktop, undefined, undefined, undefined, [],
    undefined, undefined, { front: "Notes" });
  assert.equal(result.reply, "Flour and water, left to rise.");
  assert.deepEqual(states, [{ request: said }]);
});

test("a plan goes on from the page Jev has just opened, in the browser the person named", async () => {
  const chrome = "com.google.Chrome", prompts: string[] = [];
  const browsers = [{ id: chrome, name: "Google Chrome", active: true, browser: true }, { id: "com.apple.Safari", name: "Safari", active: false, browser: true }];
  const { steps } = await resolveMasterRequest("Show me YouTube in Safari, then look for a pasta video that is not too long", settings, [], { rank: async () => undefined,
    jev: jev({ family: "web", "pick.web": "Open a website in the browser", site: "YouTube" }, { away: 0.95 }, { family: "think" }),
    plan: async (_config: unknown, prompt: string) => { prompts.push(prompt); return { steps: [{ kind: "search", site: "youtube", query: "pasta video" }] }; } },
    undefined, undefined, browsers, undefined, undefined, undefined, [], undefined, undefined, { front: "Google Chrome", browser: chrome, site: "www.shop.example.org" });
  assert.deepEqual(steps, [{ kind: "browser", target: "https://www.youtube.com/", browser: "safari" }, { kind: "browser", target: "https://www.youtube.com/results?search_query=pasta+video", browser: "safari" }]);
  assert.deepEqual([prompts.length, /No page that is open now is of use/.test(prompts[0])], [1, false]);
});

test("links are no answer where the person wants something the page says", async () => {
  const said = "Find the nearest pharmacy that is open now and save its address in a note", query = "nearest pharmacy open now";
  const page = { kind: "browser", target: "https://www.google.com/search?q=nearest+pharmacy+open+now" }, note = { kind: "operate", target: "com.apple.Notes", goal: said };
  const search = { kind: "search", site: "google", query }, collect = { kind: "collect", site: "google", query, app: "com.apple.Notes", order: "shown", count: 1 };
  const ask = async (links: number, ...answers: object[]) => {
    const prompts: string[] = [], result = await resolve(said, { rank: async () => undefined, jev: jev({ family: "think" }, { sure: links }),
      plan: async (_config: unknown, prompt: string) => { prompts.push(prompt); return answers[prompts.length - 1]; } });
    return { kinds: result.steps!.map(step => step.kind), prompts };
  };
  const read = await ask(0.06, { steps: [collect] }, { steps: [search, note] });
  assert.deepEqual([read.kinds, read.prompts.length], [["browser", "operate"], 2]);
  assert.match(read.prompts[1], /was refused: a collect only takes links with their titles, and the person wants something the page says/);
  assert.deepEqual(await ask(0.9, { steps: [collect] }).then(({ kinds, prompts }) => [kinds, prompts.length]), [["browser", "exportLinks"], 1]);
});

test("the planning model may word a search better than the person did", async () => {
  const page = async (said: string, search: object) => (await resolve(said, { rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => ({ steps: [{ kind: "search", ...search }] }) })).steps;
  const web = (query: string) => [{ kind: "browser", target: "https://www.google.com/search?q=" + query }];
  assert.deepEqual(await page("Find out when the Prado opens and tell me", { site: "google", query: "Prado opening hours" }), web("Prado+opening+hours"));
  assert.deepEqual(await page("Please check for my dogs what a vet asks", { site: "google", query: "dog checkup price" }), web("dog+checkup+price"));
  // A search that names no website is one of the web.
  assert.deepEqual(await page("Check who won the last chess olympiad", { query: "winner of the last chess olympiad" }), web("winner+of+the+last+chess+olympiad"));
  // A word can be short and say what it is all about.
  assert.deepEqual(await page("Find out what AI is and tell me", { site: "google", query: "AI meaning" }), web("AI+meaning"));
  await assert.rejects(page("Go and see what is new", { site: "google", query: "google maps" }), /could not turn that request/);
  // None of it is about what the person said, small words aside.
  for (const query of ["the best chefs", "how to fix it"]) {
    await assert.rejects(page("Find out when the Prado opens and tell me", { site: "google", query }), /could not turn that request/);
  }
});

test("a plan that ends with a page or an app and leaves out the rest is asked for once more", async () => {
  const said = "Find a recipe for lentil soup and write the first steps into a new note", search = { kind: "search", site: "google", query: "lentil soup" };
  const rest = { kind: "operate", target: "com.apple.Notes", goal: said }, page = { kind: "browser", target: "https://www.google.com/search?q=lentil+soup" };
  const planned = async (ask: AskJev | ((state: any, questions: any) => Promise<any>), ...answers: object[]) => {
    const prompts: string[] = [];
    const result = await resolve(said, { rank: async () => undefined, jev: ask as AskJev, plan: async (_config: unknown, prompt: string) => {
      prompts.push(prompt);
      return answers[prompts.length - 1];
    } });
    return { prompts, steps: result.steps };
  };
  // Jev reads the request and the steps, and says that something is left out. The second plan has the last word.
  const states: unknown[] = [], doubts = jev({ family: "think" }, { sure: 0.1 });
  const early = await planned(async (state, questions) => { if ("sure" in questions) states.push(state); return doubts(state, questions); }, { steps: [search] }, { steps: [search, rest] });
  assert.deepEqual(early.steps, [page, rest]);
  assert.deepEqual(states, [{ request: said, steps: [page] }]);
  assert.match(early.prompts[1], /Your last plan .*lentil soup.* was refused: it ends with a page or an app and leaves out the rest of the request\. Add the steps/);
  const opens = { kind: "open", target: "Notes" };
  assert.deepEqual((await planned(jev({ family: "think" }, { sure: 0.1 }), { steps: [search, opens] }, { steps: [search, opens] })).steps, [page, opens]);
  // The first plan is better than none when the second one is of no use.
  assert.deepEqual((await planned(jev({ family: "think" }, { sure: 0.1 }), { steps: [search] }, { steps: [{ kind: "press", target: "x", control: "y" }] })).steps, [page]);
  // Jev is not sure of it, or does not answer: the plan stands. Work in a window is given the whole request, so nobody asks.
  assert.equal((await planned(jev({ family: "think" }, { sure: 0.3 }), { steps: [search] })).prompts.length, 1);
  const outage = await planned(async (state, questions) => { if ("sure" in questions) throw new Error("offline"); return jev({ family: "think" })(state, questions); }, { steps: [search] });
  assert.deepEqual([outage.steps, outage.prompts.length], [[page], 1]);
  assert.equal((await planned(jev({ family: "think" }, { sure: 0 }), { steps: [search, rest] })).prompts.length, 1);
});

test("a page is read before the work that needs it, also when the plan leaves that out", async () => {
  const said = "What's the phone number of the Lindner hotel, put it into a new contact", browser = "com.apple.Safari";
  const contacts = { id: "com.apple.AddressBook", name: "Contacts" }, reads = { kind: "operate", target: browser, goal: said }, fills = { kind: "operate", target: contacts.id, goal: said };
  const search = (query: string) => ({ kind: "search", site: "google", query }), page = (words: string) => ({ kind: "browser", target: "https://www.google.com/search?q=" + words });
  const opens = { kind: "open", target: "Contacts" }, states: any[] = [];
  const planned = async (steps: object[], sure: number, mac: object = { browser }) => {
    states.length = 0;
    const script = jev({ family: "think" }, { sure }, { sure });
    return (await resolveMasterRequest(said, settings, [], { rank: async () => undefined, plan: async () => ({ steps }),
      jev: async (state, questions) => { if ("sure" in questions) states.push(state); return script(state, questions); } }, undefined, undefined, desktop,
      undefined, undefined, undefined, [], undefined, undefined, { front: "Notes", systemApps: [contacts], have: [contacts], ...mac })).steps;
  };
  assert.deepEqual(await planned([search("Lindner hotel phone number"), opens, fills], 0.9), [page("Lindner+hotel+phone+number"), reads, opens, fills]);
  assert.deepEqual(states, [{ request: said, page: page("Lindner+hotel+phone+number").target, next: "work in " + contacts.id }]);
  // Two searches in a row are each read. Nobody asks about a page the plan reads itself.
  assert.deepEqual(await planned([search("Lindner hotel phone number"), search("Lindner hotel"), reads], 0.9), [page("Lindner+hotel+phone+number"), reads, page("Lindner+hotel"), reads]);
  assert.equal(states.length, 1);
  await planned([search("Lindner hotel phone number"), reads, opens, fills], 0.9);
  assert.equal(states.length, 0);
  // The page is for the person alone, or Bob has no browser to read it in.
  for (const [sure, mac] of [[0.5, { browser }], [0.9, {}]] as const) {
    assert.deepEqual(await planned([search("Lindner hotel phone number"), opens, fills], sure, mac), [page("Lindner+hotel+phone+number"), opens, fills]);
  }
});

test("what a request asks for besides a setting of the Mac is still done", async () => {
  const pane = { family: "settings", pane: "Focus" }, inside = { family: "inside", next: "act" }, calls: any[] = [];
  const theirs = "The rest is inside System Settings, and that part is yours.";
  const ask = async (text: string, script: AskJev, answer?: object) => {
    calls.length = 0;
    const told: string[][] = [];
    const result = await resolve(text, { rank: async () => undefined, jev: async (state, questions) => { if ("sure" in questions) calls.push(state); return script(state, questions); },
      plan: async (_config: unknown, prompt: string) => { told.push(JSON.parse(prompt.split("\n").at(-1)!).done); return answer ?? assert.fail("the planning model was asked"); } });
    return { steps: result.steps, reply: result.reply, told };
  };
  const focus = { kind: "settings", target: panes.Focus, value: "Focus" }, both = "Turn on do not disturb and start a ten minute timer";
  const clock = { kind: "operate", target: "com.apple.Notes", goal: both };
  assert.deepEqual(await ask(both, jev(pane, inside, { sure: 0.9 }), { steps: [clock] }),
    { steps: [focus, clock], reply: theirs, told: [["Opened the Focus page of System Settings", "The person does what is left in System Settings themselves"]] });
  assert.deepEqual(calls, [{ request: both, place: "the Focus page of System Settings" }]);
  // Nothing but the setting, or Jev does not say.
  const alone = "Turn on do not disturb", silent = jev(pane, inside);
  assert.deepEqual(await ask(alone, jev(pane, inside, { sure: 0.3 })), { steps: [focus], reply: theirs, told: [] });
  assert.deepEqual(await ask(alone, async (state, questions) => { if ("sure" in questions) throw new Error("offline"); return silent(state, questions); }), { steps: [focus], reply: theirs, told: [] });
});

// The Mac gives System Settings an identifier when Bob can work there.
const settingsId = "com.apple.systempreferences";
async function inSettings(text: string, turns: Parameters<typeof jev>, more: { front?: string; plan?: Services["plan"]; onStep?: (step: Step) => void } = {}) {
  const { front = "Notes", plan = noModel.plan, onStep } = more, apps = front === "Notes" ? desktop : [{ id: settingsId, name: front, active: true }];
  const { steps, reply } = await resolveMasterRequest(text, { ...settings, allowAllApps: true }, [], { rank: async () => undefined, plan, jev: jev(...turns) }, undefined, undefined, apps,
    undefined, undefined, onStep, [], undefined, undefined, { front, systemApps: [{ name: "System Settings", id: settingsId }, { name: "Maps", id: "com.apple.Maps" }] });
  return { steps, reply };
}
const paged = (page: string) => ({ kind: "settings" as const, target: panes[page]!, value: page });
const worked = (goal: string) => ({ kind: "operate" as const, target: settingsId, goal });
const theirs = "The rest is inside System Settings, and that part is yours.";

test("Bob changes a setting on its page, and leaves the pages about passwords, privacy and users to the person", async () => {
  const inside = { family: "inside", next: "act" }, text = "my headphones need pairing";
  assert.deepEqual(await inSettings(text, [{ family: "settings", pane: "Bluetooth" }, inside]), { steps: [paged("Bluetooth"), worked(text)], reply: undefined });
  // Jev sees nothing left to do once the page is open. Whether the person wants something changed there is asked by itself.
  for (const [sure, steps] of [[0.9, [paged("Sound"), worked("a higher alert sound")]], [0.3, [paged("Sound")]]] as const) {
    assert.deepEqual(await inSettings("a higher alert sound", [{ family: "settings", pane: "Sound" }, { finished: 0.95 }, { sure }]), { steps, reply: undefined });
  }
  const shut = [{ family: "settings", pane: "Privacy & Security" }, inside, { sure: 0.1 }];
  assert.deepEqual(await inSettings("let Chess listen to me", shut), { steps: [paged("Privacy & Security")], reply: theirs });
  assert.deepEqual(await inSettings("let Chess listen to me", [shut[0], { finished: 0.95 }, { sure: 0.9 }]), { steps: [paged("Privacy & Security")], reply: theirs });
  // The usual switches and questions need no model.
  for (const [said, page] of [["Turn on dark mode", "Appearance"], ["switch the Mac back to light mode", "Appearance"], ["turn Bluetooth off", "Bluetooth"], ["Enable Night Shift", "Displays"],
    ["How much memory does this Mac have?", "About this Mac"], ["Which macOS version do I have?", "About this Mac"], ["How much free space is left on my disk?", "Storage"]] as const) {
    assert.deepEqual(await inSettings(said, []), { steps: [paged(page), worked(said.replace("?", ""))], reply: undefined }, said);
  }
  assert.deepEqual(await inSettings("open the display settings", []), { steps: [paged("Displays")], reply: undefined });
});

test("in System Settings Jev says which page the words are about, and else they are about the one in front", async () => {
  const here = { family: "inside", within: 0.97 }, front = "System Settings";
  assert.deepEqual(await inSettings("make the arrow bigger", [here, { sure: "Accessibility" }, { sure: 0.9 }], { front }), { steps: [paged("Accessibility"), worked("make the arrow bigger")], reply: undefined });
  assert.deepEqual(await inSettings("take me to the keys", [here, { sure: "Keyboard" }, { sure: 0.1 }], { front }), { steps: [paged("Keyboard")], reply: undefined });
  assert.deepEqual(await inSettings("put that one lower", [here, { sure: "none" }], { front }), { steps: [worked("put that one lower")], reply: undefined });
});

test("a plan of the model gets the page and the work in System Settings it leaves out", async () => {
  const think = { family: "think" }, goal = "Make everything on the screen a little warmer", asked = (...steps: object[]) => async () => ({ steps });
  const displays = { kind: "settings", target: "Displays" }, work = { kind: "operate", target: settingsId, goal };
  const whole = { steps: [paged("Displays"), worked(goal)], reply: undefined };
  assert.deepEqual(await inSettings(goal, [think], { plan: asked(displays, work) }), whole);
  assert.deepEqual(await inSettings(goal, [think], { plan: asked(displays, { ...work, target: "System Settings" }) }), whole);
  assert.deepEqual(await inSettings(goal, [think, { sure: 0.9 }], { plan: asked(displays) }), whole);
  assert.deepEqual(await inSettings(goal, [think, { sure: "Displays" }, { sure: 0.9 }], { plan: asked(work) }), whole);
  // On a page that stays with the person Bob does nothing, whatever the model plans.
  assert.deepEqual(await inSettings(goal, [think], { plan: asked({ kind: "settings", target: "Network" }, work) }), { steps: [paged("Network")], reply: theirs });
  // Neither the plan nor Jev says which page it is.
  await assert.rejects(inSettings(goal, [think, { sure: "none" }, { sure: "none" }], { plan: asked(work) }), /Name the page of System Settings/);
});

test("what follows a page of System Settings starts once the work there is planned", async () => {
  const early: Step[] = [], maps = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Maps" };
  const text = "a warmer screen, and Maps";
  const made = await inSettings(text, [{ family: "settings", pane: "Displays" }, maps, { finished: 0.95 }, { sure: 0.9 }], { onStep: step => early.push(step) });
  assert.deepEqual(made.steps, [paged("Displays"), worked(text), { kind: "open", target: "Maps" }]);
  assert.deepEqual(early, [paged("Displays")]);
});

test("the Mac and the helper agree on the pages Bob works on", () => {
  const swift = readFileSync(new URL("../scripts/bob-master/MacSettings.swift", import.meta.url), "utf8");
  const open = /static let open: Set<String> = \[([^\]]*)\]/.exec(swift)![1]!.match(/[A-Za-z0-9.-]+(?=")/g)!;
  assert.deepEqual([...open].sort(), [...new Set(Object.entries(panes).filter(([name]) => !theirPanes.has(name)).map(([, id]) => id.split("?")[0]!))].sort());
  for (const name of theirPanes) assert.ok(panes[name], name);
});

test("what the rules can read at the end of a request is a job of its own", async () => {
  const asked: string[] = [], script = jev({ family: "think" });
  const plan = async (_config: unknown, prompt: string) => {
    asked.push(JSON.parse(prompt.split("\n").at(-1)!).request);
    return { steps: [{ kind: "operate", target: "com.apple.Notes", goal: "Write it" }] };
  };
  const text = "Write a list of three rivers here and then open the display settings", written = "Write a list of three rivers here";
  const made = await inSettings(text, [{ family: "think" }], { plan });
  assert.deepEqual(made.steps, [{ kind: "operate", target: "com.apple.Notes", goal: written }, paged("Displays")]);
  assert.deepEqual(asked, [written]);
  // The rules know both, and no model is asked.
  assert.deepEqual((await inSettings("Turn on dark mode and show me the downloads folder", [])).steps, [paged("Appearance"), worked("Turn on dark mode"), { kind: "folder", target: "Downloads" }]);
  // The window is placed beside other work. With a job of its own after it, the whole is no longer something done beside it.
  const beside = async (request: string) => {
    const { steps, aside } = await resolveMasterRequest(request, settings, [], noModel, undefined, undefined, desktop, undefined, undefined, undefined, [], undefined, undefined, { front: "Notes" });
    return { steps, aside };
  };
  const placed = { kind: "window", target: "front", value: "left" } as const;
  assert.deepEqual(await beside("Put this window on the left"), { steps: [placed], aside: true });
  assert.deepEqual(await beside("Put this window on the left and go to the downloads folder"), { steps: [placed, { kind: "folder", target: "Downloads" }], aside: undefined });
  // Words that point back need what was said before them, and so does an app nobody has.
  for (const end of ["open the first one", "open it", "go to the next page", "open the red one from there"]) {
    asked.length = 0;
    await inSettings(written + " and " + end, [{ family: "think" }], { plan });
    assert.deepEqual(asked, [written + " and " + end]);
  }
  // Asked ahead of the full request, the rules leave a beginning they cannot read.
  assert.equal(script.calls, 0);
  const ahead = await resolveMasterRequest(text, { ...settings, planner: { provider: "local" }, decision: { provider: "local" } }, [], noModel, undefined, undefined, desktop, undefined, undefined, undefined, [],
    undefined, undefined, { front: "Notes", systemApps: [{ name: "System Settings", id: settingsId }], rules: true });
  assert.equal(ahead.steps, undefined);
});

test("one thing on several websites is searched on each of them, with no plan of the model", async () => {
  const look = (names: string) => "Look for the same thing on " + names + ", and compare or tell what each of them shows";
  const picked = (names: string, more: object = {}) => jev({ routine: look(names), "fits.every-site": 0.9, "flow.every-site.input": "wool blanket", ...more });
  const pages = { amazon: "https://www.amazon.com/s?k=wool+blanket", etsy: "https://www.etsy.com/search?q=wool+blanket", walmart: "https://www.walmart.com/search?q=wool+blanket" };
  const ask = async (text: string, script: AskJev, answer?: object) => {
    const asked: Record<string, any> = {}, early: Step[] = [], safari = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
    let plans = 0;
    const result = await resolveMasterRequest(text, settings, [], { rank: async () => undefined, plan: async () => { plans++; return answer ?? assert.fail("the planning model was asked"); },
      jev: async (state, questions) => { Object.assign(asked, questions); return script(state, questions); } }, undefined, undefined, [...desktop, safari], undefined, undefined,
      step => early.push(step), [], undefined, undefined, { front: "Safari", browser: safari.id });
    return { steps: result.steps, asked, early, plans };
  };
  const work = (goal: string) => ({ kind: "operate", target: "com.apple.Safari", goal }), browse = (target: string) => ({ kind: "browser", target });
  // The first page opens while the person may still be speaking. Bob only reads each page, and answers on the last.
  const two = "Compare the price of a wool blanket on Amazon and Etsy", both = await ask(two, picked("Amazon and on Etsy")), read = "Take the text of this page along.";
  assert.deepEqual(both.steps, [browse(pages.amazon), work(read), browse(pages.etsy), work(two)]);
  assert.ok(onlyReads(read));
  assert.deepEqual(both.early, [browse(pages.amazon)]);
  const three = "I need a wool blanket, compare what Walmart, Amazon and Etsy want for it";
  assert.deepEqual((await ask(three, picked("Walmart and on Amazon and on Etsy"))).steps?.filter(step => step.kind === "browser"), [pages.walmart, pages.amazon, pages.etsy].map(browse));
  // The names of the shops are no part of the words to search for, and Jev is told what more a person can want there.
  const words = Object.values(both.asked["flow.every-site.input"].criteria) as string[];
  assert.ok(words.includes("wool blanket") && !words.some(run => /amazon|etsy/i.test(run)), words.join(" | "));
  assert.match(both.asked["fits.every-site"].criteria.false, /writing it down.*putting one of them into the cart/);
  // More is asked for, or the words are not clear: the planning model reads the request.
  for (const doubt of [{ "fits.every-site": 0.2 }, { "flow.every-site.input": ["wool blanket", 0.3] }]) {
    assert.equal((await ask(two, picked("Amazon and on Etsy", doubt), { steps: [work(two)] })).plans, 1);
  }
  // One website, work in an app, or a search of the web for their names is no such request.
  for (const other of ["Show me a wool blanket on Etsy", "Use Numbers to compare a wool blanket on Amazon and Etsy", "Google Amazon versus Etsy prices"]) {
    assert.ok(!("fits.every-site" in (await ask(other, jev({ family: "think" }), { steps: [work(other)] })).asked), other);
  }
  // A clock is an app and a thing to buy. Jev says which is meant.
  const clock = await ask("Compare the price of a wooden clock on Etsy and Amazon", picked("Etsy and on Amazon", { "flow.every-site.input": "wooden clock" }));
  assert.deepEqual(clock.steps?.filter(step => step.kind === "browser"), ["https://www.etsy.com/search?q=wooden+clock", "https://www.amazon.com/s?k=wooden+clock"].map(browse));
});

test("the planning model takes the links of a page that is already open, with no search of its own", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true };
  const said = "yes I asked you to take the top links from the youtube you just found and put them into a new email for dana";
  const found = { kind: "browser" as const, target: "https://www.youtube.com/results?search_query=canal+boats", browser: "safari" as const };
  const contexts: { page?: string }[] = [], prompts: string[] = [];
  type Told = Parameters<typeof resolveMasterRequest>[2];
  const ask = (step: object, opened?: typeof found, history: Told = [], site?: string, text = said) => resolveMasterRequest(text, settings, history,
    { rank: async () => undefined, jev: jev({ family: "think" }),
      plan: async (_config: unknown, prompt: string) => { prompts.push(prompt); contexts.push(JSON.parse(prompt.split("\n").at(-1)!)); return { steps: [step] }; } },
    undefined, opened, [outlook], undefined, undefined, undefined, [], undefined, undefined, { front: "Microsoft Outlook", open: [], site });
  // The Mac app knows the page Bob opened last: its links go into the app, and no page is searched or opened again.
  const fromPage = { kind: "collect", app: outlook.id, order: "shown" };
  assert.deepEqual((await ask(fromPage, found)).steps, [{ kind: "exportLinks", target: outlook.id, goal: said }]);
  assert.equal(contexts.at(-1)!.page, "www.youtube.com");
  // A number of links keeps the order of that page, and the view counts are read when the person wants them listed.
  assert.deepEqual((await ask({ ...fromPage, count: 10 }, found)).steps, [{ kind: "exportLinks", target: outlook.id, goal: said, limit: 10, pageOrder: true }]);
  assert.deepEqual((await ask({ ...fromPage, count: 10, counts: true }, found)).steps,
    [{ kind: "exportLinks", target: outlook.id, goal: said, limit: 10, includeViews: true }]);
  // The most viewed videos of that search are the same search again, ranked, and then its links.
  const ranked = await ask({ ...fromPage, order: "viewed", count: 5 }, found, [], undefined, "put the five most viewed videos of that search into a new email");
  assert.deepEqual(ranked.steps!.map(step => step.kind), ["browser", "exportLinks"]);
  assert.equal(new URL(ranked.steps![0].target).searchParams.get("search_query"), "canal boats");
  // The page is also known from the conversation, where the person asked for it, and from the website in front.
  const earlier: Told = [{ role: "user", text: "search youtube for canal boats" }, { role: "assistant", text: "Opened a search on YouTube." }];
  assert.deepEqual((await ask(fromPage, undefined, earlier)).steps, [{ kind: "exportLinks", target: outlook.id, goal: said }]);
  assert.deepEqual((await ask(fromPage, undefined, [], "example.org")).steps, [{ kind: "exportLinks", target: outlook.id, goal: said }]);
  assert.equal(contexts.at(-1)!.page, "example.org");
  // "This page" is the page the person has in front, whatever Bob opened before it. It needs a website in front.
  const inFront = { ...fromPage, from: "front" };
  assert.deepEqual((await ask(inFront, found, [], "example.org")).steps, [{ kind: "exportLinks", target: outlook.id, goal: said, inFront: true }]);
  assert.match(prompts.at(-1)!, /"from":"front"/);
  // The model hears of that choice only when there are two pages to choose from.
  await assert.rejects(ask(inFront, found), /Open or search a page with Bob first/);
  assert.doesNotMatch(prompts.at(-2)!, /"from":"front"/);
  assert.match(prompts.at(-1)!, /was refused: no web page is in front, so leave "from" out/);
  await ask(fromPage, found, [], "www.youtube.com");
  assert.doesNotMatch(prompts.at(-1)!, /"from":"front"/);
  await ask(fromPage, undefined, [], "example.org");
  assert.doesNotMatch(prompts.at(-1)!, /"from":"front"/);
  await assert.rejects(ask({ ...inFront, site: "youtube", query: "youtube" }, found, [], "example.org"), /could not turn that request/);
  // With no page open there is nothing to take links from, and half a search is no search.
  await assert.rejects(ask(fromPage), /Open or search a page with Bob first/);
  assert.equal(contexts.at(-1)!.page, undefined);
  await assert.rejects(ask({ ...fromPage, site: "youtube" }, found), /could not turn that request/);
  // The model at times writes its plan as text inside a reply. Bob reads the plan there, and refuses a broken one.
  const written = (reply: string) => resolveMasterRequest(said, settings, [], { rank: async () => undefined, jev: jev({ family: "think" }),
    plan: async () => ({ reply }) }, undefined, found, [outlook], undefined, undefined, undefined, [], undefined, undefined, { front: "Microsoft Outlook", open: [] });
  assert.deepEqual((await written(JSON.stringify({ steps: [fromPage] }))).steps, [{ kind: "exportLinks", target: outlook.id, goal: said }]);
  await assert.rejects(written('{"steps":[{"kind":'), /could not turn that request/);
  assert.equal((await written("Which page do you mean?")).reply, "Which page do you mean?");
});

test("a probe during speech takes only a whole plan from Jev and starts nothing", async () => {
  const window = { family: "window", "pick.window": left };
  const local = { rank: async () => undefined, plan: async () => assert.fail("the planning model was asked") };
  const probe = masterSettingsSchema.parse({ decision: { provider: "jev" } });
  const ask = (ahead: Services["jev"]) => resolveMasterRequest("shove this over to the left", probe, [], { ...local, jev: ahead }, undefined, undefined, desktop,
    undefined, undefined, () => assert.fail("a step started early"), [], undefined, undefined, { front: "Notes", ahead: true });
  assert.deepEqual((await ask(jev(window, { finished: 0.95 }))).steps, [{ kind: "window", target: "front", value: "left" }]);
  const unfinished = await ask(jev(window, { family: "think" }));
  assert.equal(unfinished.steps, undefined);
  assert.ok(unfinished.reply);
});

test("in the middle of a sentence a part is finished once Jev says the words after it begin a further action", async () => {
  const states: unknown[] = [];
  const sure = (further: number): AskJev => async (state, questions) => {
    states.push(state);
    assert.deepEqual(Object.keys(questions), ["further"]);
    return { further: { noul: further } };
  };
  assert.equal(await goneOn("open chrome", "and search youtube", sure(thresholds.further)), true);
  assert.equal(await goneOn("search youtube for cats", "and dogs", sure(thresholds.further - 0.01)), false);
  assert.deepEqual(states, [{ said: "open chrome", next: "and search youtube" }, { said: "search youtube for cats", next: "and dogs" }]);
});

test("a request Jev cannot start on goes the way it went before", async () => {
  const route: string[] = [];
  const result = await resolve("make the first row bold in excel", { ...noModel, jev: jev({ family: "inside", within: 0.9 }) }, { route });
  assert.deepEqual(result.steps, [{ kind: "operate", target: "com.microsoft.Excel", goal: "make the first row bold in excel" }]);
  assert.deepEqual(route, ["Jev passed it on: The next step is inside Notes", "Work inside Microsoft Excel"]);
  // The rules read "… in excel" as work inside Excel. When Jev says it is more than that, the planning model decides.
  const wider = await resolve("check the weather and write a summary of it in excel", { rank: async () => undefined, jev: jev({ family: "think", within: 0.1 }),
    plan: async () => ({ reply: "Which site?" }) });
  assert.equal(wider.reply, "Which site?");
  const planned = await resolve("what is the capital of France", { rank: async () => undefined, plan: async () => ({ reply: "Paris." }),
    jev: async () => { throw new Error("offline"); } });
  assert.equal(planned.reply, "Paris.");
});

test("a search flow can hand the links of the page it opens to another app", async () => {
  const goal = "On AliExpress find cables then put the top three links in an unsent draft in Outlook";
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false };
  const plan = (steps: object[], page?: { kind: "browser"; target: string }) => resolveMasterRequest(goal, settings, [], {
    rank: async () => undefined, jev: jev({ family: "think" }), plan: async () => ({ steps }),
  }, undefined, page, [outlook], undefined, undefined, undefined, [], undefined, undefined, { browser: "com.apple.Safari" });
  const links = { kind: "collect", app: outlook.id, order: "shown", count: 3 };
  await assert.rejects(plan([links]), /Open or search a page/);
  await assert.rejects(plan([links], { kind: "browser", target: "default" }), /Open or search a page/);
  const result = await plan([{ kind: "flow", id: "app-aliexpress-search", values: { input: "cables" } }, links]);
  assert.deepEqual(result.steps, [
    { kind: "browser", target: "https://www.aliexpress.com/wholesale?SearchText=cables" },
    { kind: "exportLinks", target: outlook.id, limit: 3, goal },
  ]);
});

test("Bob works inside a web page, in the browser the Mac names", async () => {
  const chrome = "com.google.Chrome";
  const notes = { id: "com.apple.Notes", name: "Notes", active: true };
  const behind = { id: chrome, name: "Google Chrome", active: false, browser: true };
  const page = [{ ...behind, active: true }];
  const readable = { front: "Google Chrome", browser: chrome };
  const contexts: { browser?: string; done?: string[] }[] = [];
  // `steps` is what the planning model answers. Without it the model must not be asked.
  const ask = (text: string, steps: object[] | undefined, turns: Parameters<typeof jev> = [{ family: "think" }],
    apps: typeof desktop = [notes, behind], mac: { front: string; browser?: string } = { front: "Notes", browser: chrome }) =>
    resolveMasterRequest(text, settings, [], { rank: async () => undefined, jev: jev(...turns),
      plan: async (_config: unknown, prompt: string) => {
        if (!steps) assert.fail("the planning model was asked");
        contexts.push(JSON.parse(prompt.split("\n").at(-1)!));
        return { steps };
      } }, undefined, undefined, apps, undefined, undefined, undefined, [], undefined, undefined, mac);
  // The model names a site the person said and the work in its page. The address is checked here, the model is told
  // which browser Bob reads, and the work gets the whole request.
  const inPage = { kind: "operate", target: chrome, goal: "anything" };
  const said = "find me a flight to rome on sky scanner next friday";
  const flight = await ask(said, [{ kind: "site", address: "https://www.skyscanner.net/" }, inPage]);
  assert.deepEqual(flight.steps, [{ kind: "browser", target: "https://www.skyscanner.net/" }, { kind: "operate", target: chrome, goal: said }]);
  assert.equal(contexts.at(-1)!.browser, chrome);
  // A name said in two words, and an address that ends in two labels no one site owns.
  const cart = await ask("open ali express and put a phone case in my cart", [{ kind: "site", address: "https://www.aliexpress.com/" }, inPage]);
  assert.equal(cart.steps![0].target, "https://www.aliexpress.com/");
  // Words can stand in the address by their first letters.
  for (const [text, address] of [["Open the New York Times website", "https://www.nytimes.com/"], ["Take me to the site of the Wall Street Journal", "https://www.wsj.com/"]]) {
    assert.deepEqual((await ask(text, [{ kind: "site", address }])).steps, [{ kind: "browser", target: address }], text);
  }
  const groceries = await ask("order milk and eggs from shufersal", [{ kind: "site", address: "https://www.shufersal.co.il/" }, inPage]);
  assert.equal(groceries.steps![0].target, "https://www.shufersal.co.il/");
  // Only the front page of a site the person named: no other site, no inner page, no port, no sign-in and no plain http.
  for (const address of ["https://www.kayak.com/", "https://www.skyscanner.net/flights", "http://www.skyscanner.net/", "https://www.skyscanner.net:8443/",
    "https://me@www.skyscanner.net/", "https://sky.net/", "https://deals.skyscanner.net/", "skyscanner"]) {
    await assert.rejects(ask("find me a flight to rome on skyscanner", [{ kind: "site", address }]), /could not turn that request/);
  }
  // A part of a site with a name of its own counts when the person said that name as well.
  const outage = await ask("open the acme status page and find the last outage", [{ kind: "site", address: "https://status.acme.com/" }, inPage]);
  assert.equal(outage.steps![0].target, "https://status.acme.com/");
  // Without a browser Bob can read there is no work inside a page.
  await assert.rejects(ask("find me a flight to rome on skyscanner", [inPage], undefined, [notes], { front: "Notes" }), /installed, supported app/);
  // Jev places the whole request in the page in front: Bob works there and the planning model is not asked.
  const basket = "add two cartons of milk to the basket";
  assert.deepEqual((await ask(basket, undefined, [{ family: "inside", within: 0.9 }], page, readable)).steps, [{ kind: "operate", target: chrome, goal: basket }]);
  // Jev opened a page and placed what is left inside it. The model adds nothing, so the rest is work in that page.
  const videos = { family: "web", "pick.web": "Search a website or the web for something", site: "YouTube", query: "dog videos" };
  const funniest = "dog videos on youtube, play the funniest one in chrome";
  assert.deepEqual((await ask(funniest, [], [videos, { family: "inside", next: "act" }])).steps,
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=dog+videos", browser: "chrome" }, { kind: "operate", target: chrome, goal: funniest }]);
  assert.deepEqual(contexts.at(-1)!.done, ["Searched YouTube for “dog videos”"]);
});

test("with a web page in front, Jev says whether a request is for that website", async () => {
  const chrome = "com.google.Chrome";
  const notes = { id: "com.apple.Notes", name: "Notes", active: true };
  const behind = { id: chrome, name: "Google Chrome", active: false, browser: true };
  const page = [{ ...behind, active: true }];
  const web = (query: string) => ({ family: "web", "pick.web": "Search a website or the web for something", query });
  // The website is asked about in a call of its own, at the same time as the first step.
  const onSite = { forward: "website", backward: "website" }, elsewhere = {};
  type Mac = { front: string; browser?: string; site?: string; rules?: boolean; ahead?: boolean };
  const states: { website?: string }[] = [];
  // `steps` is what the planning model answers. Without it the model must not be asked.
  const ask = (text: string, turns: Parameters<typeof jev>, apps: typeof desktop, mac: Mac, steps?: object[], lastApp?: string, config = settings) => {
    const scripted = jev(...turns);
    const asked: AskJev = (state, questions) => { states.push(state as { website?: string }); return scripted(state, questions); };
    return resolveMasterRequest(text, config, [], { rank: async () => undefined, jev: asked,
      plan: async () => steps ? { steps } : assert.fail("the planning model was asked") },
      undefined, undefined, apps, lastApp, undefined, undefined, [], undefined, undefined, mac).then(result => ({ steps: result.steps, calls: scripted.calls }));
  };
  const shop = { front: "Google Chrome", browser: chrome, site: "www.shop.example.org" };
  const inPage = (goal: string) => [{ kind: "operate", target: chrome, goal }];
  const cases = "search for phone cases";
  const found = [{ kind: "browser", target: "https://www.google.com/search?q=phone+cases" }], byJev = [{ ...found[0], browser: "chrome" }];
  // Jev is told the website and places the search there: Bob works in that page, and no web search opens. The words
  // of the search are asked for at the same time, in a call of their own, and are left unused.
  assert.deepEqual(await ask(cases, [web("phone cases"), onSite], page, shop), { steps: inPage(cases), calls: 3 });
  assert.deepEqual(states.filter(state => state.website !== undefined), [{ request: cases, website: "shop.example.org" }]);
  // The step questions are asked as they are without a page: the website would colour their answers.
  assert.equal(states.length, 3);
  // The same after Bob worked in that browser, and for a request the rules misread as an app to open.
  assert.deepEqual((await ask(cases, [web("phone cases"), onSite], page, shop, undefined, chrome)).steps, inPage(cases));
  // The generic app decision is insufficient when the site decision excludes the current shop.
  const unrelated = "find a quiet hotel near the airport";
  assert.deepEqual((await ask(unrelated, [{ family: "inside", within: 0.95 }, elsewhere], page, shop,
    [{ kind: "search", site: "google", query: "quiet hotel near the airport" }], chrome)).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=quiet+hotel+near+the+airport" }]);
  const third = "open third result here";
  assert.deepEqual((await ask(third, [{ family: "think" }, onSite], page, shop)).steps, inPage(third));
  // Jev does not place it on the website: the search opens on the web, as before.
  assert.deepEqual((await ask(cases, [web("phone cases"), elsewhere, { finished: 0.95 }], page, shop)).steps, byJev);
  // The placing gets no answer while the step does: the request is not taken to be for the website.
  const stepsOnly = jev(web("phone cases"), { finished: 0.95 });
  const unplaced: AskJev = (state, questions) => "website" in (state as object) ? Promise.reject(new Error("timed out")) : stepsOnly(state, questions);
  const alone = await resolveMasterRequest(cases, settings, [], { rank: async () => undefined, jev: unplaced,
    plan: async () => assert.fail("the planning model was asked") },
    undefined, undefined, page, undefined, undefined, undefined, [], undefined, undefined, shop);
  assert.deepEqual(alone.steps, byJev);
  // Jev leans toward the option it reads first, so one order of the options alone is not enough.
  assert.deepEqual((await ask(cases, [web("phone cases"), { forward: "website", backward: "web" }, { finished: 0.95 }], page, shop)).steps, byJev);
  // Jev is not sure of anything: the planning model reads the request.
  assert.deepEqual((await ask(cases, [{ family: "think" }], page, shop, [{ kind: "search", site: "google", query: "phone cases" }])).steps, found);
  // A search that names its website, the web or a browser is that search. Jev is asked once, for its words.
  const dogs = [{ fits: 0.9, "value.query": "dog videos" }];
  assert.deepEqual(await ask("search youtube for dog videos", dogs, page, shop),
    { steps: [{ kind: "browser", target: "https://www.youtube.com/results?search_query=dog+videos" }], calls: 1 });
  assert.deepEqual(await ask("search for dog videos on the web", dogs, page, shop),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=dog+videos" }], calls: 1 });
  assert.deepEqual(await ask("search for dog videos in chrome", dogs, page, shop),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=dog+videos", browser: "chrome" }], calls: 1 });
  // A website Bob does not know by name is no work in the page in front, also when the request names the browser in
  // front and Jev says that all of it happens there. The planning model knows the address.
  const unknown = { family: "web", "pick.web": "Open a website in the browser", site: "A website that is not in this list", within: 0.95 };
  const gazette = { kind: "browser", target: "https://www.harbourgazette.example/", browser: "chrome" };
  for (const mac of [shop, { ...shop, site: undefined }]) {
    assert.deepEqual((await ask("open the harbour gazette in chrome", [unknown, elsewhere], page, mac, [{ kind: "site", address: gazette.target }])).steps, [gazette]);
  }
  // Naming the browser in front does not place a request in its page: Jev is asked about it without that name. What is
  // for the website is work there, and so is what is for the browser itself. Where the page in front is of no use, the
  // planning model says which one to open, although all of it happens in Chrome.
  const inChrome = { family: "inside", within: 0.95 }, away = { away: 0.95 };
  assert.deepEqual((await ask("put the first one in my cart in chrome", [inChrome, onSite], page, shop)).steps, inPage("put the first one in my cart in chrome"));
  assert.deepEqual(states.at(-1), { request: "put the first one in my cart", website: "shop.example.org" });
  assert.deepEqual((await ask("clear my history in chrome", [inChrome, elsewhere], page, shop)).steps, inPage("clear my history in chrome"));
  const bank = { kind: "search", site: "google", query: "my bank" }, there = { kind: "operate", target: chrome, goal: "anything" };
  const banks = { kind: "browser", target: "https://www.google.com/search?q=my+bank", browser: "chrome" };
  assert.deepEqual((await ask("go to my bank in chrome", [inChrome, away], page, shop, [bank])).steps, [banks]);
  assert.deepEqual((await ask("go to my bank in chrome", [inChrome, away], page, shop, [bank, there])).steps, [banks, ...inPage("go to my bank in chrome")]);
  // A plan that begins in that page, or only brings the browser forward, would be typed into a website it is not for.
  for (const steps of [[there], [there, bank], [{ kind: "browser", target: "default" }]]) {
    await assert.rejects(ask("go to my bank in chrome", [inChrome, away], page, shop, steps), /could not turn that request/);
  }
  // A browser whose page Bob cannot read: Jev is not told any website. A search of many words may hold a further
  // instruction, so the rules do not answer it alone: Jev searches for the thing itself and places the rest in the
  // page that opens.
  const goesOn = "search for milk and add it to the basket";
  const unread = { front: "Google Chrome", browser: chrome };
  const milk = { kind: "browser", target: "https://www.google.com/search?q=milk", browser: "chrome" };
  assert.deepEqual((await ask(goesOn, [web("milk"), { family: "inside", next: "act" }], page, unread, [])).steps,
    [milk, { kind: "operate", target: chrome, goal: goesOn }]);
  assert.ok(states.slice(-2).every(state => state.website === undefined));
  // Jev is not sure: the planning model reads the request, and a search of all its words never opens.
  assert.deepEqual((await ask(goesOn, [{ family: "think" }], page, unread, [{ kind: "operate", target: chrome, goal: "anything" }])).steps,
    [{ kind: "operate", target: chrome, goal: goesOn }]);
  // A search of a few words is the rules' to name and Jev's to read. Where no model can read it, the rules' words stand.
  assert.deepEqual(await ask("search for milk chocolate", [{ fits: 0.9, "value.query": "milk chocolate" }], page, unread),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=milk+chocolate" }], calls: 1 });
  const rulesOnly = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "local" } });
  assert.deepEqual(await ask(goesOn, [], page, unread, undefined, undefined, rulesOnly),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=milk+and+add+it+to+the+basket" }], calls: 0 });
  // Asked while the person may still be speaking, the rules leave a long search to the full request.
  assert.equal((await ask(goesOn, [], page, { ...unread, rules: true }, undefined, undefined, rulesOnly)).steps, undefined);
  assert.equal((await ask("add it to the basket", [{ family: "inside", within: 0.9 }], page, { front: "Google Chrome", browser: chrome })).calls, 1);
  // Without a planning model Bob cannot work in a page, so the search opens on the web.
  const jevOnly = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "jev" } });
  assert.deepEqual((await ask(cases, [web("phone cases"), onSite], page, shop, undefined, undefined, jevOnly)).steps, found);
  // While the person may still be speaking: the rules alone decide nothing, and a search Jev places on the website
  // waits for the full request. One that Jev sends to the web can start.
  const noModel = masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: "local" } });
  assert.equal((await ask(cases, [], page, { ...shop, rules: true }, undefined, undefined, noModel)).steps, undefined);
  assert.equal((await ask(cases, [web("phone cases"), onSite], page, { ...shop, ahead: true }, undefined, undefined, jevOnly)).steps, undefined);
  const sure = { fits: 0.9, "value.query": "phone cases" };
  assert.equal((await ask(cases, [web("phone cases"), onSite, sure], page, { ...shop, ahead: true }, undefined, undefined, jevOnly)).steps, undefined);
  // Not placed there, the search opens for the words Jev read.
  assert.deepEqual((await ask("search for phone cases for me", [{ family: "think" }, elsewhere, sure], page, { ...shop, ahead: true }, undefined, undefined, jevOnly)).steps, found);
  assert.deepEqual((await ask(cases, [web("phone cases"), elsewhere, { finished: 0.95 }], page, { ...shop, ahead: true }, undefined, undefined, jevOnly)).steps, byJev);
  // "Open the third result" reads like an app to open. Jev says it is work in what is in front, and that stands.
  const result = "open the third result";
  assert.deepEqual((await ask(result, [{ family: "inside", within: 0.9 }, elsewhere], page, shop)).steps, inPage(result));
  // Another app is in front. Jev searches for the thing itself and places the rest in the page that opens.
  const cart = "search for a phone case and add the first one to my cart";
  const one = { kind: "browser", target: "https://www.google.com/search?q=a+phone+case" };
  const after = [web("a phone case"), { family: "inside", next: "act" }] as Parameters<typeof jev>;
  assert.deepEqual((await ask(cart, after, [notes, behind], { front: "Notes", browser: chrome }, [])).steps, [one, { kind: "operate", target: chrome, goal: cart }]);
  // Without a browser to work in, the planning model has nothing to add and the search is all Bob does.
  assert.deepEqual((await ask(cart, after, [notes, behind], { front: "Notes" }, [])).steps, [one]);
});

test("an app or a flow that only goes somewhere is followed by the rest of the request", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true }, usual = [{ key: "email-app", value: "Microsoft Outlook" }];
  const mail = { kind: "menu", target: outlook.id, control: "View → Go To → Mail", value: "cmd+1" }, opens = { steps: [{ kind: "open", target: outlook.name }] };
  // Bob learned something there before, so the planning model is asked as well where Jev places the request in the app.
  const learned = [{ name: "Look for the mail of a day", aliases: [], steps: [{ kind: "operate" as const, target: outlook.id, goal: "look for the mail of a day" }] }];
  // `whole` is how sure Jev is that the steps do all of it, and `family` where he places the request.
  const ask = async (request: string, whole: number, family: string, ...plans: object[]) => {
    const others = jev({}, { family, within: 0.9 });
    const { steps } = await resolveMasterRequest(request, { ...settings, allowAllApps: true }, [], { rank: async () => undefined, plan: async () => plans.shift() ?? assert.fail("asked for one plan more"),
      jev: (async (state, questions) => questions.sure === wholeQuestion ? { sure: { noul: whole } } : { ...await others(state, questions), ...("fits.learned-0" in questions ? { "fits.learned-0": { noul: 0.6 } } : {}) }) as AskJev },
      undefined, undefined, [outlook], outlook.id, undefined, undefined, learned, undefined, undefined, { front: outlook.name, preferences: usual });
    assert.equal(plans.length, 0, request);
    return steps;
  };
  const words = "Search my email for the invoices of May and put them into one email to Robin Ashe", work = { kind: "operate", target: outlook.id, goal: words };
  // Asked for all of it, the model named the app alone, which opens at the mail, and Bob stopped there.
  assert.deepEqual(await ask(words, 0.05, "think", opens, { steps: [work] }), [work]);
  assert.deepEqual(await ask(words, 0.05, "inside", opens), [mail, work]);
  // Where that is all the person asked for, it is all Bob does.
  const back = "I was reading my email before, so bring it back";
  for (const family of ["think", "inside"]) assert.deepEqual(await ask(back, 0.9, family, opens), [mail], family);
});

test("words that lean on the request before them carry it on, and are no command of their own", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true };
  const earlier = [{ role: "user" as const, text: "send an email to dana" },
    { role: "assistant" as const, text: "Worked in Microsoft Outlook.\nPressed New Mail\nStopped: Nobody called dana is listed." }];
  const started: Step[] = [], contexts: { request: string; history: object[] }[] = [];
  // `steps` is what the planning model answers. Without it the model must not be asked.
  const ask = (text: string, asked: AskJev, lastApp?: string, steps?: object[], history = earlier) =>
    resolveMasterRequest(text, settings, history, { rank: async () => undefined, jev: asked,
      plan: async (_config: unknown, prompt: string) => {
        if (!steps) assert.fail("the planning model was asked");
        contexts.push(JSON.parse(prompt.split("\n").at(-1)!));
        return { steps };
      } }, undefined, undefined, [outlook], lastApp, undefined, step => started.push(step), [], undefined, undefined, { front: "Microsoft Outlook" });
  // Jev is asked two things at once: whether the words lean on the request before, and what they are read alone.
  const search = { family: "web", "pick.web": "Search a website or the web for something", query: "dana" };
  const again = "try searching just for dana";
  const inOutlook = (goal: string) => [{ kind: "operate", target: outlook.id, goal }];
  // Read alone the words are a web search. They correct the recipient, so no search starts and they go back into
  // the app the earlier request was worked in, as one request with it.
  const whole = "send an email to dana\nThe person then said: try searching just for dana";
  const leaning = jev({ follows: 0.9 }, search, { finished: 0.95 });
  assert.deepEqual(await ask(again, leaning, outlook.id), { request: whole, steps: inOutlook(whole) });
  assert.deepEqual(started, []);
  // The earlier request was worked in another place: the planning model reads the two as one, with the conversation.
  const planned = await ask(again, jev({ follows: 0.9 }, search, { finished: 0.95 }), undefined, inOutlook("anything"));
  assert.deepEqual(planned, { request: whole, steps: inOutlook(whole) });
  assert.deepEqual([contexts.at(-1)!.request, contexts.at(-1)!.history], [whole, earlier]);
  assert.deepEqual(started, []);
  // So are words that name another app for it, whatever follows the name.
  const notes = { id: "com.apple.Notes", name: "Notes", active: false };
  for (const words of ["put it in Notes", "put it in Notes instead", "write it in my Notes app as well"]) {
    const moved = await resolveMasterRequest(words, settings, earlier, { rank: async () => undefined, jev: jev({ follows: 0.9 }, { family: "think" }), plan: async () => ({ steps: [{ kind: "operate", target: notes.id, goal: "x" }] }) },
      undefined, undefined, [outlook, notes], outlook.id, undefined, undefined, [], undefined, undefined, { front: outlook.name });
    assert.deepEqual(moved.steps?.map(step => step.target), [notes.id], words);
  }
  // A page of some website is in front and the words read like a search of it. They still carry on the request Bob
  // worked on in Outlook, so they are not for that page.
  const safari = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
  const onShop = jev({ follows: 0.9 }, search, { forward: "website", backward: "website" });
  const away = await resolveMasterRequest(again, settings, earlier, { rank: async () => undefined, jev: onShop,
    plan: async (_config: unknown, prompt: string) => { contexts.push(JSON.parse(prompt.split("\n").at(-1)!)); return { steps: inOutlook("anything") }; } },
    undefined, undefined, [safari, { ...outlook, active: false }], outlook.id, undefined, step => started.push(step), [], undefined, undefined,
    { front: "Safari", browser: safari.id, site: "shop.example" });
  assert.deepEqual([away, contexts.at(-1)!.request], [{ request: whole, steps: inOutlook(whole) }, whole]);
  assert.deepEqual(started, []);
  // Words that can be carried out on the page the earlier request opened go back into that page, while its website
  // is still in front. Words that take its results elsewhere, and words said over another website, are planned.
  const flights = [{ role: "user" as const, text: "find flights to rome" }, { role: "assistant" as const, text: "Opened www.google.com in Safari." }];
  const results = { kind: "browser", target: "https://www.google.com/travel/flights?q=Flights%20to%20rome" } as const;
  const cheapest = "which one is the cheapest", both = "find flights to rome\nThe person then said: " + cheapest;
  let plans = 0;
  const onPage = (shown: number, site: string, workedIn?: string, linked?: string) => resolveMasterRequest(cheapest, settings, flights, { rank: async () => undefined,
    jev: jev({ follows: 0.9, shown }, { family: "think" }), plan: async () => { plans++; return { steps: [{ kind: "operate", target: safari.id, goal: "x" }] }; } },
    undefined, results, [safari], workedIn, undefined, undefined, [], undefined, undefined, { front: "Safari", browser: safari.id, site, linked });
  assert.deepEqual(await onPage(0.9, "www.google.com"), { request: both, steps: [{ kind: "operate", target: safari.id, goal: both }] });
  // That page can be one behind the page Bob opened, such as a result of the search.
  assert.deepEqual(await onPage(0.9, "shop.example", safari.id, "https://shop.example/flights"), { request: both, steps: [{ kind: "operate", target: safari.id, goal: both }] });
  assert.equal(plans, 0);
  await onPage(0.1, "www.google.com");
  await onPage(0.9, "shop.example");
  assert.equal(plans, 2);
  // After Bob worked in an app, the words carry on that work and not the page it opened before.
  await onPage(0.9, "www.google.com", outlook.id);
  assert.equal(plans, 3);
  // Words that carry on a request that was itself carried on keep all of it.
  const twice = [{ role: "user" as const, text: whole }, earlier[1]];
  const third = await ask("write that the build passed", jev({ follows: 0.95 }, { family: "think" }), outlook.id, undefined, twice);
  assert.equal(third.request, whole + "\nThe person then said: write that the build passed");
  // Words that stand alone are carried out as they are, once Jev has said so.
  const quiet = [{ kind: "volume", target: "output", value: "mute" }];
  const alone = jev({ follows: 0.1 }, { family: "sound", "pick.sound": "Mute the sound" }, { finished: 0.95 });
  assert.deepEqual(await ask("silence the speakers", alone, outlook.id), { steps: quiet });
  assert.deepEqual(started, quiet);
  // Jev gives no answer about the conversation: the words are read alone.
  const script = jev({ family: "sound", "pick.sound": "Mute the sound" }, { finished: 0.95 });
  const silent: AskJev = (state, questions) => "follows" in questions ? Promise.reject(new Error("timed out")) : script(state, questions);
  assert.deepEqual((await ask("silence the speakers", silent, outlook.id)).steps, quiet);
  // The first request of a conversation, and one that follows the person's own words only, ask nothing about it.
  const first = jev({ family: "sound", "pick.sound": "Mute the sound" }, { finished: 0.95 });
  assert.deepEqual((await ask("silence the speakers", first, outlook.id, undefined, [])).steps, quiet);
  assert.equal(first.calls, 2);
});

// Taken as one task with the question, the order went on to slice the model and pressed the button that prints.
test("an order after a question that has its answer stands alone, in the app the question was about", async () => {
  const shed = { id: "com.example.slice-shed", name: "Slice Shed", active: true }, order = "restore the unsaved project", question = "is this ready to print";
  const ask = (over: number) => resolveMasterRequest(order, settings,
    [{ role: "user", text: question }, { role: "assistant", text: "Not yet: a box asks whether to restore the unsaved project." }],
    { rank: async () => undefined, jev: jev({ follows: 0.9, over }, { family: "think" }), plan: async () => assert.fail("the planning model was asked") },
    undefined, undefined, [shed], shed.id, undefined, undefined, [], undefined, undefined, { front: shed.name });
  const work = (goal: string) => [{ kind: "operate", target: shed.id, goal }], both = question + "\nThe person then said: " + order;
  assert.deepEqual(await ask(thresholds.over), { steps: work(order) });
  assert.deepEqual(await ask(thresholds.over - 0.01), { request: both, steps: work(both) });
});

test("an answer to what Bob asked goes on in the work it asked about, however long that was", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true }, seen: { outcome?: string }[] = [];
  const request = "Email the links to Dana", question = "Stopped: Which “Dana” do you mean: Dana Shore · Dana Reed?";
  const ask = (text: string, outcome: string, follows: number) => {
    const answer = jev({ follows }, { family: "think" });
    return resolveMasterRequest(text, settings, [{ role: "user", text: request }, { role: "assistant", text: outcome }], { rank: async () => undefined,
      jev: (state, questions) => { if ("follows" in questions) seen.push(state as { outcome: string }); return answer(state, questions); }, plan: async () => ({ reply: "Planned anew" }) },
      undefined, undefined, [outlook], outlook.id, undefined, undefined, [], undefined, undefined, { front: outlook.name });
  };
  const worked = "Worked in " + outlook.id + ".\n", whole = request + "\nThe person then said: Dana Reed";
  assert.deepEqual(await ask("Dana Reed", worked + question, thresholds.follows), { request: whole, steps: [{ kind: "operate", target: outlook.id, goal: whole }] });
  assert.deepEqual(await ask("Dana Reed", worked + question, thresholds.follows - 0.01), { reply: "Planned anew" });
  assert.deepEqual(seen[0]!.outcome, worked + question);
  // What Bob did before it asked can be long: Jev still reads how the work began and the question.
  assert.equal((await ask("Dana Reed", worked + "Done in this app: set · Subject\n".repeat(60) + question, thresholds.follows)).request, whole);
  assert.ok(seen.at(-1)!.outcome!.length < 750 && seen.at(-1)!.outcome!.startsWith(worked) && seen.at(-1)!.outcome!.endsWith(question));
  // Words that only drop the request ask for nothing, and no model is asked about them.
  seen.length = 0;
  for (const text of ["Never mind.", "Forget it", "never mind"]) assert.deepEqual(await ask(text, worked + question, 0.9), { reply: "Okay." }, text);
  assert.deepEqual(seen, []);
});

test("the browser, named by no name, is the one this Mac opens pages in", async () => {
  const contexts: { browserActions: object[] }[] = [];
  const result = await resolve("never mind, just get me the browser", { rank: async () => undefined, jev: jev({ family: "think" }),
    plan: async (_config: unknown, prompt: string) => {
      contexts.push(JSON.parse(prompt.split("\n").at(-1)!));
      return { steps: [{ kind: "browser", target: "default" }] };
    } });
  assert.deepEqual(contexts[0].browserActions, [{ kind: "browser", target: "default" }]);
  assert.deepEqual(result.steps, [{ kind: "browser", target: "default" }]);
});

test("opening the first app does not lose the work in another app", async () => {
  const text = "In Excel test the filter and put the report in Notes for later";
  const open = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Microsoft Excel" };
  const early: Step[] = [];
  const tasks = [desktop[0], desktop[2]].map(app => ({ kind: "operate", target: app.id, goal: text }));
  const result = await resolve(text, {
    ...noModel, jev: jev({ ...open, within: 0.1 }, { family: "inside", next: "act" }),
    plan: async (_, prompt) => {
      assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)!).done, ["Opened the app Microsoft Excel"]);
      return { steps: tasks };
    },
  }, { onStep: step => early.push(step) });
  assert.deepEqual(early, [{ kind: "open", target: "Microsoft Excel" }]);
  assert.deepEqual(result.steps, [...early, ...tasks]);
});

test("the destination still receives the result when more instructions follow its name", async () => {
  const open = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Microsoft Excel" };
  for (const text of ["In Microsoft Excel test the filter and put the report in Notes", "In Excel test the filter and put the report in Notes",
    "Look up the order in Microsoft Excel and put the date in Notes and leave the spreadsheet unchanged"]) {
    const tasks = [desktop[0], desktop[2]].map(app => ({ kind: "operate", target: app.id, goal: text }));
    const result = await resolve(text, {
      ...noModel, jev: jev({ ...open, within: 0.1 }, { family: "inside", next: "act" }),
      plan: async () => ({ steps: tasks }),
    });
    assert.deepEqual(result.steps, [{ kind: "open", target: "Microsoft Excel" }, ...tasks], text);
  }
});

test("a plan that repeats the app just opened does not switch twice or lose a later return", async () => {
  const text = "Find the order in Excel and put it in Notes then return to Excel";
  const opened = { kind: "open", target: "Microsoft Excel" };
  const work = [desktop[0], desktop[2]].map(app => ({ kind: "operate", target: app.id, goal: text }));
  const result = await resolve(text, {
    ...noModel, jev: jev({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: opened.target },
      { family: "inside", next: "act" }),
    plan: async () => ({ steps: [opened, ...work, opened] }),
  });
  assert.deepEqual(result.steps, [opened, ...work, opened]);
});

test("a follow-up naming another app carries the report there without repeating the test", async () => {
  const history = [
    { role: "user" as const, text: "Test the filter in Notes" },
    { role: "assistant" as const, text: "FAIL · Notes\nExpected: Blue\nActual: Green" },
  ];
  const follow = "Put that report in Excel";
  const whole = history[0].text + "\nThe person then said: " + follow;
  const destination = { kind: "operate", target: desktop[0].id, goal: whole };
  const early: Step[] = [];
  const result = await resolveMasterRequest(follow, settings, history, {
    ...noModel, jev: jev({ follows: 0.98 }, { family: "inside", within: 0.9 }),
    plan: async (_, prompt) => {
      const context = JSON.parse(prompt.split("\n").at(-1)!);
      assert.deepEqual(context.history, history);
      assert.equal(context.request, whole);
      assert.match(prompt, /another app for the result/);
      return { steps: [destination] };
    },
  }, undefined, undefined, desktop, desktop[2].id, undefined, step => early.push(step), [], undefined, undefined, { front: "Notes" });
  assert.deepEqual(early, []);
  assert.deepEqual(result, { request: whole, steps: [destination] });
});

test("a follow-up can take results off the page even when Jev selects that page", async () => {
  const safari = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
  const page = { kind: "browser" as const, target: "https://shop.example/items" };
  const history = [{ role: "user" as const, text: "Find pencils" }, { role: "assistant" as const, text: "Opened the results in Safari." }];
  const follow = "Write those prices in Excel";
  const goal = history[0].text + "\nThe person then said: " + follow;
  const steps = [safari, desktop[0]].map(app => ({ kind: "operate", target: app.id, goal }));
  const result = await resolveMasterRequest(follow, settings, history, {
    ...noModel, jev: jev({ follows: 0.9, shown: 0.9 }, { family: "inside" }, { forward: "website", backward: "website" }),
    plan: async () => ({ steps }),
  }, undefined, page, [safari, desktop[0]], undefined, undefined, undefined, [], undefined, undefined,
  { front: "Safari", browser: safari.id, site: "shop.example" });
  assert.deepEqual(result, { request: goal, steps });
});

test("a search that opens its browser or its website first goes straight to the results", async () => {
  const chrome = { id: "com.google.Chrome", name: "Google Chrome", active: true, browser: true };
  const player = { id: "com.apple.Music", name: "Music", active: false };
  const ask = async (text: string, ...turns: Parameters<typeof jev>) => (await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev(...turns) },
    undefined, undefined, [chrome, player], undefined, undefined, undefined, [], undefined, undefined, { front: chrome.name, browser: chrome.id })).steps;
  const boats = { fits: 0.9, "value.query": "paper boats" };
  const youtube = { kind: "browser", target: "https://www.youtube.com/results?search_query=paper+boats" };
  assert.deepEqual(await ask("I want you to open my Chrome browser, and I want you to search for paper boats.", boats),
    [{ kind: "browser", target: "https://www.google.com/search?q=paper+boats", browser: "chrome" }]);
  for (const text of ["Go to YouTube and search for paper boats", "Open YouTube and look for paper boats"]) {
    assert.deepEqual(await ask(text, boats), [youtube], text);
  }
  assert.deepEqual(await ask("Open Amazon and search for paper boats", { fits: 0.9, "value.input": "paper boats" }),
    [{ kind: "browser", target: "https://www.amazon.com/s?k=paper+boats" }]);
  // So does "open SITE and find …", once Jev says that this is a search of the website.
  for (const text of ["Open YouTube and find paper boats", "Go to YouTube and show me some paper boats"]) {
    assert.deepEqual(await ask(text, boats), [youtube], text);
  }
  const etsy = { kind: "browser", target: "https://www.etsy.com/search?q=paper+boats" };
  assert.deepEqual(await ask("Go to Etsy and show me paper boats", boats), [etsy]);
  assert.deepEqual(await ask("Open Google Maps and look for the harbour", { fits: 0.9, "value.query": "harbour" }),
    [{ kind: "browser", target: "https://www.google.com/maps/search/harbour" }]);
  // More than the search is work in the page it opens. To tell about it Bob reads that page.
  const work = (goal: string) => ({ kind: "operate", target: chrome.id, goal });
  for (const text of ["Open YouTube and find paper boats and open the first one", "Open YouTube and play paper boats"]) {
    assert.deepEqual(await ask(text, { ...boats, more: 0.9 }), [youtube, work(text)], text);
  }
  // An app can stand in the words to search for, and is then no place the work goes to.
  const music = "Open YouTube and play some relaxing music";
  assert.deepEqual(await ask(music, { fits: 0.9, more: 0.9, "value.query": "relaxing music" }),
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=relaxing+music" }, work(music)]);
  const told = "Go to Etsy and tell me what paper boats cost";
  assert.deepEqual(await ask(told, { ...boats, more: 0.9 }), [{ ...etsy, goal: told }]);
  // No search of the website: its front page opens, and Bob works there.
  const own = "Open YouTube and find my watch history";
  assert.deepEqual(await ask(own, { fits: 0.1 }), [{ kind: "browser", target: "https://www.youtube.com/" }, work(own)]);
  // A further wish is work on the website, and that opens first.
  const text = "Open Amazon and search for paper boats and put the first one in the basket";
  assert.deepEqual(await ask(text, { fits: 0.9, more: 0.9, "value.input": "paper boats" }),
    [{ kind: "browser", target: "https://www.amazon.com/" }, { kind: "operate", target: chrome.id, goal: text }]);
});

test("a search said right after a website is made there and not on the web", async () => {
  const chrome = { id: "com.google.Chrome", name: "Google Chrome", active: true, browser: true }, notes = { id: "com.apple.Notes", name: "Notes", active: false };
  const ask = async (text: string, turn: Parameters<typeof jev>[0], more: object = {}) => (await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev(turn) },
    undefined, undefined, [chrome, notes], undefined, undefined, undefined, [], undefined, undefined, { front: chrome.name, browser: chrome.id, ...more })).steps;
  const shop = "https://boats.example/", search = { fits: 0.9, "value.query": "paper boats" };
  const page = (target: string, browser?: string) => ({ kind: "browser", target, ...(browser ? { browser } : {}) });
  // Bob knows no search page of this website, so it opens and Bob works there: named by its address, after the browser, or both.
  for (const [text, read, browser] of [
    ["Go to boats.example and search for paper boats"],
    ["Visit boats.example and find cheap paper boats"],
    ["Open boats.example in Chrome and look for paper boats", undefined, "chrome"],
    ["Could you launch the Chrome browser and visit boats.example and look for paper boats", "launch the Chrome browser and visit boats.example and look for paper boats", "chrome"],
    ["Take me to boats.example and search for paper boats"],
  ] as [string, string?, string?][]) {
    assert.deepEqual(await ask(text, { fits: 0.1 }), [page(shop, browser), { kind: "operate", target: chrome.id, goal: read ?? text }], text);
  }
  // The address of a website Bob knows is that website, which can have a search page of its own.
  const etsy = "https://www.etsy.com/search?q=paper+boats";
  assert.deepEqual(await ask("Go to etsy.com and search for paper boats", search), [page(etsy)]);
  assert.deepEqual(await ask("Open Chrome and go to Etsy and search for paper boats", search), [page(etsy, "chrome")]);
  for (const verb of ["Launch", "Bring up", "Show me", "Take me to"]) assert.deepEqual(await ask(`${verb} Etsy and search for paper boats`, search), [page(etsy)], verb);
  assert.deepEqual(await ask("Go to Trello and search for paper boats", search), [page("https://trello.com/"), { kind: "operate", target: chrome.id, goal: "Go to Trello and search for paper boats" }]);
  assert.deepEqual(await ask("Go to youtube.com and search for paper boats", search), [page("https://www.youtube.com/results?search_query=paper+boats")]);
  assert.deepEqual(await ask("Go to google.com and search for paper boats", search), [page("https://www.google.com/search?q=paper+boats")]);
  // A search that names its own place goes there.
  for (const place of ["Google", "the web"]) {
    assert.deepEqual(await ask(`Go to boats.example and search ${place} for paper boats`, { fits: 0.1 }), [page(shop), page("https://www.google.com/search?q=paper+boats")], place);
  }
  // What comes after it is a job of its own.
  assert.deepEqual(await ask("Go to boats.example and search for paper boats and then open Notes", { fits: 0.1 }),
    [page(shop), { kind: "operate", target: chrome.id, goal: "Go to boats.example and search for paper boats" }, { kind: "open", target: "Notes" }]);
  assert.deepEqual(await ask("Go to Etsy and search for paper boats and open Notes", search), [page(etsy), { kind: "open", target: "Notes" }]);
  // The same after an app, a folder and the mail. After a change of the volume it is one of the web.
  for (const text of ["Bring up Notes and look for paper boats", "Show me my downloads folder and look for paper boats", "Check my email and search for paper boats"]) {
    await assert.rejects(ask(text, { fits: 0.1 }), /the planning model was asked/, text);
  }
  assert.deepEqual((await ask("Turn the volume up and search for paper boats", { fits: 0.1 }))!.at(-1), page("https://www.google.com/search?q=paper+boats"));
  // While the person speaks the rules start no search of the web for it, and none for words that end in an address.
  assert.equal(await ask("Open Chrome and go to boats.example and search for paper boats", { fits: 0.1 }, { rules: true }), undefined);
  await assert.rejects(ask("Search for paper boats on boats.example", { fits: 0.1 }), /the planning model was asked/);
  // The work begins once the person has said what to look for. The website opens before that.
  for (const [text, target, browser] of [["Go to boats.example and search", shop], ["Open Chrome and go to boats.example and look for", shop, "chrome"], ["Go to Etsy and search for the", "https://www.etsy.com/"]] as [string, string, string?][]) {
    assert.equal(await ask(text, { fits: 0.1 }, { rules: true }), undefined, text);
    for (const more of [{ ahead: true }, {}]) assert.deepEqual(await ask(text, { fits: 0.1 }, more), [page(target, browser)], text);
  }
});

test("an unfinished command can only bring forward an unambiguous allowed destination", async () => {
  const edit = { name: "TextEdit", id: "com.apple.TextEdit", active: false };
  const apps = [...desktop, edit];
  const first = (text: string) => speechDestination(text, apps, settings);
  assert.deepEqual(first("In TextEdit , point out"), { kind: "open", target: edit.name });
  assert.deepEqual(first("On YouTube search for birds"), { kind: "browser", target: "https://www.youtube.com/" });
  assert.deepEqual(first("In Google Flights search for a trip"), { kind: "browser", target: "https://www.google.com/travel/flights" });
  assert.deepEqual(first("On AliExpress find a camera"), { kind: "browser", target: "https://www.aliexpress.com/" });
  assert.equal(first("email my notes to TextEdit"), undefined);
  assert.equal(first("open Photosynthesis"), undefined);
  assert.equal(first("Don't open TextEdit"), undefined);
  assert.equal(first("In Notes write"), undefined);
  // The recognizer cuts its last word off in the middle, and can miss the first one.
  assert.deepEqual(first("open TextEdit pl"), { kind: "open", target: edit.name });
  // It writes a name of one word as two.
  assert.deepEqual(first("open text edit and write"), { kind: "open", target: edit.name });
  assert.deepEqual(first("to YouTube and"), { kind: "browser", target: "https://www.youtube.com/" });
  assert.equal(first("open TextEdit files from"), undefined);
  // "Open Google" may go on as "Google Maps", and "open TextEdit" as another app of this Mac.
  assert.equal(first("open Google"), undefined);
  assert.equal(speechDestination("open TextEdit", apps, settings, undefined, ["TextEdit Pro"]), undefined);
  // "Open Etsy in" goes on with a browser, and a single letter with the rest of a name: the "X" of "Xcode". An app
  // that is called like a website is for the full request.
  assert.deepEqual(first("open Etsy"), { kind: "browser", target: "https://www.etsy.com/" });
  assert.equal(first("open Etsy in"), undefined);
  assert.deepEqual(first("open Etsy in Chrome"), { kind: "browser", target: "https://www.etsy.com/", browser: "chrome" });
  assert.equal(first("open X"), undefined);
  assert.equal(speechDestination("open Etsy", apps, settings, undefined, ["Etsy"]), undefined);
  assert.equal(speechDestination("In TextEdit", apps, { ...settings, allowAllApps: false, allowedApps: [] }), undefined);
  assert.equal(speechDestination("In TextEdit", apps.concat(edit), settings), undefined);
  const guided = await resolveMasterRequest("In TextEdit , point out the Format menu", settings, [], noModel, undefined, undefined, apps);
  assert.equal(guided.steps?.[0]?.kind, "guide");
});

test("words that begin an instruction of their own say that the ones before them are complete", () => {
  for (const next of ["and then put", "and I want you to open", "then search YouTube", "I'd like you to go to"]) assert.equal(beginsInstruction(next), true, next);
  for (const next of ["and dogs", "page", "and the voice", "then"]) assert.equal(beginsInstruction(next), false, next);
});

test("requests come through the way a recognizer writes them down", async () => {
  const rules = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
  const ask = async (text: string) => (await resolveMasterRequest(text, rules, [], noModel, undefined, undefined, desktop, undefined, undefined, undefined, [],
    undefined, undefined, { front: "Finder" })).steps;
  const boats = "https://www.google.com/search?q=paper+boats";
  // It can miss the first word, and the full stop between two wishes.
  assert.deepEqual(await ask("to YouTube and search for paper boats"), [{ kind: "browser", target: "https://www.youtube.com/results?search_query=paper+boats" }]);
  assert.deepEqual(await ask("Open my Chrome browser I want you to search for paper boats"), [{ kind: "browser", target: boats, browser: "chrome" }]);
  // Sounds that say nothing are left out, and a sentence can end right after its "and". A name stays a name.
  for (const text of ["Um, could you, uh, open Notes and, um, open Google Chrome", "Open Notes, uh, and. Open Google Chrome.", "Open Notes and. Um, open Google Chrome, uh."]) {
    assert.deepEqual(await ask(text), [{ kind: "open", target: "Notes" }, { kind: "browser", target: "default", browser: "chrome" }], text);
  }
  assert.deepEqual(await ask("Search YouTube for um paper boats"), [{ kind: "browser", target: "https://www.youtube.com/results?search_query=paper+boats" }]);
  assert.deepEqual(await ask("Search for Um Kulthum songs"), [{ kind: "browser", target: "https://www.google.com/search?q=Um+Kulthum+songs" }]);
  // Bob finds the tab for a page himself.
  assert.deepEqual(await ask("Open a new tab and search for paper boats"), [{ kind: "browser", target: boats }]);
  assert.deepEqual(await ask("Go into the open tab in Safari and search for paper boats"), [{ kind: "browser", target: boats, browser: "safari" }]);
  // Videos are on YouTube, unless the person names another place.
  for (const text of ["Show me some videos about paper boats", "I want to see videos about paper boats", "Watch a video about paper boats"]) {
    assert.deepEqual(await ask(text), [{ kind: "browser", target: "https://www.youtube.com/results?search_query=paper+boats" }], text);
  }
  assert.deepEqual(await ask("Search Google for videos about paper boats"), [{ kind: "browser", target: "https://www.google.com/search?q=videos+about+paper+boats" }]);
  // A part the Mac carries out itself, whatever is in front.
  assert.deepEqual(await ask("Open my downloads folder and then open Notes"), [{ kind: "folder", target: "Downloads" }, { kind: "open", target: "Notes" }]);
});

test("a hesitant search on a named site uses only the requested topic for the email", async () => {
  const app = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true };
  const request = "Search for on YouTube for videos about wild birds and put the top ten links in a draft email in Microsoft Outlook. Do not send anything.";
  const result = await resolveMasterRequest(request, settings, [], noModel, undefined, undefined, [app]);
  assert.equal(result.steps?.[0].target, "https://www.youtube.com/results?search_query=wild+birds");
  assert.equal(result.steps?.[1].target, app.id);
});

test("a follow-up in the last browser still needs a matching page", async () => {
  const browser = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
  const earlier = [{ role: "user" as const, text: "find a direct flight to London" },
    { role: "assistant" as const, text: "Stopped: Could not make a plan." }];
  const ask = (text: string, site: string, shown: number, outcome = earlier[1].text) => resolveMasterRequest(text, settings, [earlier[0], {role: "assistant", text: outcome}],
    { rank: noModel.rank, jev: jev({ follows: 0.96, shown }, { family: "think" }),
      plan: async () => ({ reply: "Which airport?" }) }, undefined, { kind: "browser", target: "https://" + site + "/" },
    [browser], browser.id, undefined, undefined, [], undefined, undefined, { front: browser.name, browser: browser.id, site });
  assert.equal((await ask("Why don't you search for the flights", "shop.example", 0.02)).reply, "Which airport?");
  assert.equal((await ask("Try the same search again", "shop.example", 0.99)).reply, "Which airport?");
  assert.equal((await ask("Only show direct flights", "air.example", 0.94, "Worked in com.apple.Safari.\nShowing direct flights")).steps?.[0].kind, "operate");
  const other = await ask("Go to the home of the Kayak and search for it", "booking.kayak.com", 0.9);
  assert.equal(other.steps?.[0]?.target, "https://www.kayak.com/");
  assert.equal(other.steps?.[1]?.kind, "operate");
});

test("writing in a draft continues the goal instead of starting a second empty item", async () => {
  const app = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: true };
  const earlier = [{ role: "user" as const, text: "Draft an email to Lane about the hiking trip. Do not send." },
    { role: "assistant" as const, text: "Worked in com.microsoft.Outlook.\nStopped: Which Lane?" }];
  for (const request of ["Can you write the email for me", "I added the address, just write the message", "Don't send anything, just write the email"]) {
    const result = await resolveMasterRequest(request, settings, earlier, { ...noModel, jev: jev({ follows: 0.9 }, { family: "think" }) },
      undefined, undefined, [app], app.id, undefined, undefined, [], undefined, undefined, { front: app.name });
    assert.deepEqual(result.steps?.map(step => step.kind), ["operate"]);
    assert.match(result.request!, /hiking trip/);
  }
});

const reader = { id: "com.apple.mail", name: "Mail", active: true };
const writer = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false };
const letters = [reader, writer];
const emailApp = { key: "email-app", value: "Outlook" };
const opened = { kind: "browser" as const, target: "https://www.youtube.com/results?search_query=kites", browser: "chrome" as const };

test("an app correction continues a stopped transfer, including what the user forbade", async () => {
  const request = "Put the top 6 links into a new email. Do not send.";
  const unfinished = { request, app: reader.id, started: false };
  const run = (text: string, follows: number, allowedApps = letters.map(a => a.id)) =>
    resolveMasterRequest(text, { ...settings, allowedApps, allowAllApps: false }, [], {
      ...noModel, jev: jev({ follows }, { family: "think" }),
    }, undefined, opened, letters, undefined, undefined, undefined, [], undefined, undefined,
    { have: letters, unfinished, heldLinks: true });
  for (const text of ["Use my Outlook , not Discord", "In Microsoft Outlook instead"]) {
    const result = await run(text, 0.01);
    assert.equal(result.continuing, true);
    assert.deepEqual(result.steps?.map(s => [s.kind, s.target]), [["operate", writer.id]]);
    assert.ok(result.request?.includes(request));
    assert.equal(result.editor?.control, "File → New → Mail");
  }
  const blocked = await run("Use Outlook instead", 0.99, [reader.id]);
  assert.ok(!blocked.steps && blocked.reply);
  const addition = await run("Make that a little shorter", 0.98);
  assert.equal(addition.steps?.[0].target, reader.id);
  assert.equal(addition.continuing, true);
  const other = await run("Open Outlook", 0.02);
  assert.equal(other.steps?.[0].kind, "open");
  assert.equal(other.continuing, undefined);
});

test("a link transfer uses the current results and the saved app, unless a destination was named", async () => {
  const chrome = { ...desktop[1], active: true };
  const run = (text: string, heldLinks = false, have = letters) =>
    resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ family: "think" }) }, undefined, opened, [chrome],
      undefined, undefined, undefined, [], undefined, undefined,
      { have, preferences: [emailApp], browser: chrome.id, site: "www.youtube.com", heldLinks });
  const result = await run("Take the first six links from this page and put them into a new email");
  assert.deepEqual(result.steps?.map(s => [s.kind, s.target]), [["exportLinks", writer.id]]);
  assert.equal(result.steps?.[0].kind === "exportLinks" && result.steps[0].limit, 6);
  assert.equal(result.editor?.kind, "menu");
  const explicit = await run("Put the top 3 links in a new email in Apple Mail");
  assert.equal(explicit.steps?.[0].target, reader.id);
  assert.equal(explicit.editor?.control, "File → New Message");
  const held = await run("Perfect, now put the links into a new email", true);
  assert.deepEqual(held.steps?.map(s => s.kind), ["operate"]);
  assert.equal(held.editor?.target, writer.id);
  const search = await run("Search YouTube for paper boats and put the first 4 links in a new email", true);
  assert.deepEqual(search.steps?.map(s => s.kind), ["browser", "exportLinks"]);
  assert.equal(search.steps?.[0].target, "https://www.youtube.com/results?search_query=paper+boats");
  const missing = await run("Put those links in a new email", true, [reader]);
  assert.ok(!missing.steps && missing.reply);
  // An order to email them asks for a new one as well. "The email" and "my email" are one the person has.
  const taken = ({ steps, editor }: Awaited<ReturnType<typeof run>>) => [steps?.map(step => [step.kind, step.target, step.kind === "exportLinks" && step.limit]), editor?.kind];
  for (const [words, limit, opens] of [["And I want to email the top three videos to Ben, use my Outlook", 3, true], ["mail the first 5 links to Ben with Outlook", 5, true],
    ["Take the first 3 links from this page and mail them to Ben", 3, true], ["Send the first 3 links from this page to Ben by email", 3, true], ["Email the first video to Ben", 1, true],
    ["Put the first 3 links from this page into the email to Ben", 3, false], ["Add the first 3 links from this page to my email", 3, false]] as const) {
    assert.deepEqual(taken(await run(words)), [[["exportLinks", writer.id, limit]], opens ? "menu" : undefined], words);
  }
  // Nobody named the mail app that is in front, and none is saved.
  const front = await resolveMasterRequest("Email Ben the first 4 results", settings, [], { ...noModel, jev: jev() }, undefined, opened, [{ ...writer, active: true }],
    undefined, undefined, undefined, [], undefined, undefined, { have: letters });
  assert.deepEqual(taken(front), [[["exportLinks", writer.id, 4]], "menu"]);
});

test("an email nobody named an app for goes to the mail app that is open", async () => {
  const chrome = { ...desktop[1], active: true }, closed = { ...reader, active: false };
  const run = async (text: string, open: typeof letters, apps = [chrome]) => {
    let offered: string[] | undefined;
    const { steps, mail } = await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ family: "think", newMail: 0.9 }), plan: async (_config, prompt) => {
      offered = JSON.parse(prompt.slice(prompt.lastIndexOf("\n{"))).desktopApps.map((app: { id: string }) => app.id);
      return { steps: [{ kind: "operate", target: writer.id, goal: text }] };
    } }, undefined, opened, apps, undefined, undefined, undefined, [], undefined, undefined, { have: letters, open, browser: chrome.id, site: "www.youtube.com" });
    return { step: steps?.map(step => step.kind + " " + step.target), mail, offered };
  };
  const links = { step: ["exportLinks " + writer.id], mail: true, offered: undefined };
  assert.deepEqual(await run("And I want to email the top ten videos to Ben", [writer]), links);
  // The word "mail" makes an app of that name count as named, also when it is closed.
  assert.deepEqual(await run("Mail the first 4 results to Ben", [writer], [chrome, closed]), links);
  const written = await run("Mail Ben that the boat is late", [writer], [chrome, closed]);
  assert.deepEqual(written, { step: ["operate " + writer.id], mail: true, offered: [chrome.id, writer.id] });
  // With both open, or an app named, nothing is taken for granted.
  assert.deepEqual((await run("Email Ben the first 4 results", [writer, closed])).offered, [chrome.id, writer.id, reader.id]);
  assert.deepEqual((await run("Mail Ben that the boat is late, use the mail app", [writer], [chrome, closed])).offered, [chrome.id, reader.id, writer.id]);
});

test("a text about the results of a page takes no links", async () => {
  const chrome = { ...desktop[1], active: true }, work: Step[] = [{ kind: "operate", target: writer.id, goal: "Write it" }];
  for (const text of ["Write an email to Ben about the articles we read", "Email Ben about the videos", "Open the email with the links"]) {
    const { steps } = await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ family: "think" }), plan: async () => ({ steps: work }) }, undefined, opened, [chrome],
      undefined, undefined, undefined, [], undefined, undefined, { have: letters, preferences: [emailApp], browser: chrome.id, site: "www.youtube.com" });
    assert.deepEqual(steps?.map(step => step.kind), ["operate"], text);
  }
});

test("a request Jev reads as a new email brings the command that opens one, whatever is open in the mail app", async () => {
  const chrome = { ...desktop[1], active: true };
  const run = async (newMail: number, plan: object[], front = chrome, request = "Let Ben know by mail that the boat is late") => {
    const { steps, editor, overText, mail } = await resolveMasterRequest(request, settings, [], { ...noModel, jev: jev({ family: "think", newMail }), plan: async () => ({ steps: plan }) },
      undefined, undefined, [front], undefined, undefined, undefined, [], undefined, undefined, { front: front.name, open: [...letters, desktop[2]], have: letters });
    assert.equal(overText, undefined);
    // The Mac app is told that it is an email, which it can open written already.
    assert.equal(mail, editor ? true : undefined);
    return [steps?.map(step => step.kind), editor?.kind === "menu" ? editor.target + " " + editor.control : undefined];
  };
  const work = { kind: "operate", target: writer.id, goal: "Write it" };
  assert.deepEqual(await run(thresholds.newMail, [work]), [["operate"], writer.id + " File → New → Mail"]);
  assert.deepEqual(await run(thresholds.newMail, [work], { ...writer, active: true }), [["operate"], writer.id + " File → New → Mail"]);
  assert.deepEqual(await run(thresholds.newMail - 0.01, [work]), [["operate"], undefined]);
  // Links go into it, and work after it changes nothing.
  assert.deepEqual(await run(0.9, [{ kind: "collect", app: reader.id, site: "youtube", query: "kites", count: 3, order: "shown" }], chrome, "Let Ben have three videos about kites by mail"),
    [["browser", "exportLinks"], reader.id + " File → New Message"]);
  assert.deepEqual(await run(0.9, [work, { ...work, target: desktop[2].id }]), [["operate", "operate"], writer.id + " File → New → Mail"]);
  // An app without such a command leaves it to the planning model.
  assert.deepEqual(await run(0.9, [{ ...work, target: chrome.id }]), [["operate"], undefined]);
});

test("a follow-up on a previous page cannot repeat the same search or draft around a collection", async () => {
  const chrome = { ...desktop[1], active: true };
  const history = [{ role: "user" as const, text: "Search YouTube for kites" }, { role: "assistant" as const, text: "Showing the results." }];
  const text = "Take the top 3 links from here for my email";
  const result = await resolveMasterRequest(text, settings, history, {
    ...noModel, jev: jev({ follows: 0.98, shown: 0.01 }, { family: "think" }),
    plan: async () => ({ steps: [
      { kind: "operate", target: chrome.id, goal: text },
      { kind: "collect", app: reader.id, site: "youtube", query: "kites", count: 3, order: "shown" },
      { kind: "operate", target: reader.id, goal: text },
    ] }),
  }, undefined, opened, [chrome], undefined, undefined, undefined, [], undefined, undefined,
  { browser: chrome.id, site: "www.youtube.com", open: letters });
  assert.deepEqual(result.steps?.map(s => [s.kind, s.target]), [["exportLinks", reader.id]]);
});

test("a change of app named inside a correction moves only the unfinished work", async () => {
  const unfinished = { request: "Keep the collected links in a new document", app: "com.apple.TextEdit" };
  const run = (words: string, answer: number) => resolveMasterRequest(words, settings, [], {
    ...noModel,
    jev: async (state, questions) => {
      assert.equal((state as { task?: string }).task, unfinished.request);
      return jev({ follows: answer, destination0: 0.94 })(state, questions);
    },
  }, undefined, undefined, [desktop[2]], undefined, undefined, undefined, [], undefined, undefined,
  { unfinished, heldLinks: true, have: desktop });
  const result = await run("Please put those in Notes instead", 0.9);
  assert.equal(result.steps?.[0].target, desktop[2].id);
  assert.equal((await run("Add a short introduction about winter", 0.94)).steps?.[0].target, unfinished.app);
});

// What Bob is told about a Mac with these apps, the first one in front.
const facing = (app: (typeof desktop)[number], more: object = {}) => ({ front: app.name, open: desktop.map(one => ({ ...one, active: one === app })), have: desktop, ...more });
const [, webBrowser, notebook] = desktop;

test("words that say where to go on need less to be taken for the same work", async () => {
  const unfinished = { request: "Click the link in Dana's note", app: webBrowser!.id };
  const run = (words: string, follows: number) => resolveMasterRequest(words, settings, [], { ...noModel, plan: async () => ({ reply: "planned" }), jev: jev({ follows }) },
    undefined, undefined, [webBrowser!], undefined, undefined, undefined, [], undefined, undefined, facing(webBrowser!, { unfinished }));
  const back = await run("Better go back to Notes and press it again", 0.5);
  assert.deepEqual(back.steps, [{ kind: "operate", target: notebook!.id, goal: unfinished.request + "\nThe person then said: Better go back to Notes and press it again" }]);
  assert.equal(back.continuing, true);
  for (const [words, follows] of [["Better go back to Notes and press it again", 0.4], ["Write down what is new in Notes", 0.5]] as const) assert.equal((await run(words, follows)).continuing, undefined, words);
});

test("\"continue\" and \"try again\" are about the request before, and about the music only where that was the last thing", async () => {
  const music = [{ kind: "media", target: "playback", value: "play" }], request = "Find a train to the sea on Friday";
  const run = (words: string, before?: [string, string], more: object = {}, app: string | undefined = notebook!.id) => resolveMasterRequest(words, settings,
    before ? [{ role: "user", text: before[0] }, { role: "assistant", text: before[1] }] : [], { ...noModel, jev: jev({}) }, undefined, undefined, [notebook!], app, undefined, undefined, [], undefined, undefined, facing(notebook!, more));
  const goOn = (words: string) => [{ kind: "operate", target: notebook!.id, goal: request + "\nThe person then said: " + words }];
  for (const ended of ["Worked in com.apple.Notes.\nChose two adults.\nStopped: The limit is reached.", "Worked in com.apple.Notes.\nThere are three trains."]) {
    assert.deepEqual((await run("Please continue", [request, ended])).steps, goOn("continue"));
    assert.deepEqual((await run("Please go on with the search", [request, ended])).steps, goOn("go on with the search"));
  }
  assert.deepEqual((await run("Keep going with that", undefined, { unfinished: { request, app: notebook!.id } })).steps, [{ kind: "operate", target: notebook!.id, goal: request }]);
  // Work that goes on has the word to itself, and nothing at all before it leaves it to the music.
  assert.deepEqual((await run("Continue", undefined, { unfinished: { request, app: notebook!.id } })).steps, [{ kind: "operate", target: notebook!.id, goal: request }]);
  assert.deepEqual((await run("Continue", ["Pause the music", "Paused."])).steps, music);
  assert.deepEqual((await run("Continue")).steps, music);
  // A request that failed before Bob got anywhere is read once more, and so is one that is done.
  assert.deepEqual((await run("Try again", ["Open Notes and put it on the left", "Stopped: The model took too long to answer."], {}, undefined)).steps,
    [{ kind: "open", target: "Notes" }, { kind: "window", target: "front", value: "left" }]);
  assert.deepEqual((await run("Do it once more", ["Scroll down", "Scrolled down."])).steps, [{ kind: "scroll", target: notebook!.id, value: "down" }]);
  const down = { kind: "scroll", target: notebook!.id, value: "down" };
  assert.deepEqual((await run("Continue", ["Scroll down", "Scrolled down."], { scrolled: down })).steps, [down]);
});

test("a page opened by a link opens once more in the browser window in front", async () => {
  const page = "https://boats.example/plans", other = { kind: "browser" as const, target: "https://other.example/", browser: "chrome" as const };
  const run = (words: string, here: number, more: object = { linked: page }, before?: typeof other, front = webBrowser!) => resolveMasterRequest(words, settings, [],
    { ...noModel, plan: async () => ({ reply: "planned" }), jev: async (state, questions) => {
      if (!("here" in questions)) return jev({ family: "think" })(state, questions);
      assert.deepEqual(Object.keys(questions), ["here"]);
      return { here: { noul: here } };
    } }, undefined, before, [front], undefined, undefined, undefined, [], undefined, undefined, facing(front, more));
  const here = [{ kind: "browser", target: page, browser: "chrome", here: true }];
  assert.deepEqual((await run("That page Dana sent, could you load it in this window", 0.9)).steps, here);
  assert.deepEqual((await run("Open that page in this window", 0.9)).steps, here);
  // Without a link, the page Bob opened last.
  assert.deepEqual((await run("Open it here", 0.9, {}, other)).steps, [{ ...here[0], target: other.target }]);
  assert.equal((await run("Open the second link here", 0.4)).reply, "planned");
  assert.notDeepEqual((await run("Open it here", 0.9, { linked: page }, undefined, notebook!)).steps, here);
});

test("a browser opens one of its profiles by the name the person gives it", async () => {
  const safari = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
  const run = (words: string, front: { id: string; name: string; active: boolean; browser?: boolean }) => resolveMasterRequest(words, settings, [], { ...noModel, jev: jev({ fits: 0.95, "value.name": "Garden" }) }, undefined, undefined,
    [{ ...front, active: true }], undefined, undefined, undefined, [], undefined, undefined, { front: front.name, open: [{ ...front, active: true }], have: [...desktop, safari] });
  const inSafari = [{ kind: "menu", target: safari.id, control: "File → New Window → New Garden Window", options: ["File → New Garden Window"] }];
  for (const words of ["Switch to the profile named Garden", "Open a new window with my Garden profile"]) assert.deepEqual((await run(words, safari)).steps, inSafari, words);
  assert.deepEqual((await run("Open Safari with the Garden profile", notebook!)).steps, inSafari);
  assert.deepEqual((await run("Switch to the Garden profile", webBrowser!)).steps, [{ kind: "menu", target: webBrowser!.id, control: "Profiles → Garden" }]);
});

test("the browser a person prefers takes no work away from the browser in front", async () => {
  const front = { id: "com.apple.Safari", name: "Safari", active: true, browser: true };
  const result = await resolveMasterRequest("Open the second link here", settings, [], { ...noModel, plan: async () => ({ reply: "planned" }), jev: async (state, questions) => {
    assert(!("app0" in questions), "Jev was asked whether the request belongs in the other browser");
    return jev({ family: "inside", within: 0.97 })(state, questions);
  } }, undefined, undefined, [front], undefined, undefined, undefined, [], undefined, undefined, { front: "Safari", open: [front], have: [...desktop, front], preferences: [{ key: "browser-app", value: "Chrome" }] });
  assert.equal(result.reply, "planned");
});

test("dictated follow-ups preserve the search boundary and never start a new item for a current draft", async () => {
  const apps = [reader, writer, desktop[1]];
  const run = (words: string) => resolveMasterRequest(words, settings, [], { ...noModel, jev: jev({ family: "think" }) },
    undefined, opened, apps, undefined, undefined, undefined, [], undefined, undefined,
    { have: letters, browser: desktop[1].id, preferences: [emailApp], heldLinks: true });
  const plan = await run("Open Chrome and search in YouTube for solar kites I want you to take the first ten videos from here and send them in an email");
  assert.equal(plan.steps?.[0].target, "https://www.youtube.com/results?search_query=solar+kites");
  assert.equal(plan.steps?.[1].target, writer.id);
  for (const text of ["Put these links into an existing draft in Outlook", "Paste the links in the current message in Outlook"]) {
    const edit = await run(text);
    assert.deepEqual(edit.steps?.map(s => s.kind), ["operate"]);
    assert.equal(edit.editor, undefined);
  }
});

test("work that writes a new text brings the app's command for an empty editor", async () => {
  const edit = { id: "com.apple.TextEdit", name: "TextEdit", active: true }, [, chrome, notes] = desktop;
  const ask = (text: string, services: Services = { ...noModel, jev: jev({ family: "inside", within: 0.97 }) }, front: typeof edit = edit, memory: Parameters<typeof resolveMasterRequest>[10] = []) =>
    resolveMasterRequest(text, settings, [], services, undefined, undefined, [chrome, edit, notes].filter(app => app.browser || app.id === front.id).map(app => ({ ...app, active: app.id === front.id })),
      undefined, undefined, undefined, memory, undefined, undefined, { front: front.name, open: [edit], have: [edit, notes] });
  const opened = async (...given: Parameters<typeof ask>) => {
    const { steps, editor, overText } = await ask(...given);
    assert.equal(steps?.at(-1)?.kind, "operate", given[0]);
    assert.equal(overText, editor && true);
    return editor?.kind === "menu" ? editor.control : undefined;
  };
  for (const text of ["Write a short poem about the sea", "Write me a thank-you letter that mentions the boat", "In TextEdit, make a list of three rivers", "Type hello in a new document"]) {
    assert.equal(await opened(text), "File → New", text);
  }
  assert.equal(await opened("Write a short poem about the sea", undefined, notes), "File → New Note");
  // The planning model chose the app.
  const plan = async () => ({ steps: [{ kind: "open", target: edit.name }, { kind: "operate", target: edit.id, goal: "Write it" }] });
  assert.equal(await opened("Write a short poem about the sea", { ...noModel, jev: jev({ family: "think" }), plan }, { ...chrome, active: true }), "File → New");
  const both = await ask("Write a short poem about the sea and then open Notes", { ...noModel, jev: jev({ family: "think" }), plan }, { ...chrome, active: true });
  assert.deepEqual([both.steps?.map(step => step.kind), both.editor?.target], [["open", "operate", "open"], edit.id]);
  // Where the words do not show it, Jev says that the text is one of its own, for the planning model's plan as well.
  const said = (ownText: number, more: Services = {}) => ({ ...noModel, jev: jev({ family: more.plan ? "think" : "inside", within: 0.97, ownText }), ...more });
  assert.equal(await opened("Jot down that the ferry is late", said(thresholds.ownText)), "File → New");
  assert.equal(await opened("Jot down that the ferry is late", said(thresholds.ownText - 0.01)), undefined);
  const lookUp = "Look up when the harbour opens and write it into a new text edit document";
  assert.equal(await opened(lookUp, said(0.9, { plan }), { ...chrome, active: true }), "File → New");
  // What belongs to the text that is open goes into it.
  for (const text of ["Write the words see you on Monday at the end of this document", "Write a summary of this", "Write a list at the top of the page", "Fix the spelling", "Save this in a new file"]) {
    assert.equal(await opened(text), undefined, text);
  }
  // The way Bob learned opens its own editor.
  const goal = "Write a short poem about the sea";
  const learned = { name: goal, aliases: [], steps: [{ kind: "operate" as const, target: edit.id, goal, route: [{ kind: "press" as const, role: "AXButton", label: "New page" }] }] };
  assert.equal(await opened(goal, undefined, edit, [learned]), undefined);
});

test("what a request says about the page in front is read there before the work in another app", async () => {
  const chrome = { ...desktop[1], active: true }, others = [{ id: "com.apple.TextEdit", name: "TextEdit" }, { id: "com.apple.Notes", name: "Notes" }, { id: "com.microsoft.Outlook", name: "Microsoft Outlook" }];
  const ask = async (text: string, turns = [{ family: "think" }] as Parameters<typeof jev>, more: { site?: string; plan?: Services["plan"] } = {}) => {
    const { site = "en.wikipedia.org", plan = noModel.plan } = more, named = others.filter(app => text.includes(app.name.split(" ").at(-1)!));
    const answer = await resolveMasterRequest(text, settings, [], { ...noModel, jev: jev(...turns), plan }, undefined, undefined, [chrome, ...named.map(app => ({ ...app, active: false }))],
      undefined, undefined, undefined, [], undefined, undefined, { front: chrome.name, browser: chrome.id, ...(site ? { site } : {}), have: others });
    return { ...answer, places: answer.steps?.map(step => step.kind + " " + (others.find(app => app.id === step.target)?.name ?? step.target)) };
  };
  const page = "operate " + chrome.id;
  const summary = await ask("Write a short summary of this article in TextEdit");
  assert.deepEqual([summary.places, summary.editor?.target, summary.overText], [[page, "operate TextEdit"], "com.apple.TextEdit", true]);
  // The planning model left the page out.
  const notesOnly = async () => ({ steps: [{ kind: "operate", target: "com.apple.Notes", goal: "Write it" }] });
  for (const text of ["Copy this article into Notes", "Add this video to my Notes", "Read this page and write three questions about it in Notes", "Write what you think of this in Notes"]) {
    assert.deepEqual((await ask(text, undefined, { plan: notesOnly })).places, [page, "operate Notes"], text);
  }
  assert.deepEqual((await ask("Write an email about this article in Outlook")).places, ["menu Microsoft Outlook", page, "operate Microsoft Outlook"]);
  // More than the one text is for the planning model to plan.
  await assert.rejects(ask("Write a summary of this article in TextEdit and then close the browser"), /the planning model was asked/);
  // An app that Jev has opened stays the first step. Jev is also asked whether the request is for the page in front.
  const open = { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "TextEdit", within: 0.97 };
  assert.deepEqual((await ask("Get TextEdit up and write down what this page is about", [open, {}, { family: "think", next: "act" }])).places, ["open TextEdit", page, "operate TextEdit"]);
  // A note is not in the page. The planning model says where it goes.
  const plan = async () => ({ steps: [{ kind: "operate", target: chrome.id, goal: "Read it" }, { kind: "operate", target: "com.apple.Notes", goal: "Write it" }] });
  assert.deepEqual((await ask("Take a note about this article", [{ family: "inside", within: 0.97 }], { plan })).places, [page, "operate Notes"]);
  // Without a web page in front there is nothing to read there.
  assert.deepEqual((await ask("Copy this article into Notes", undefined, { site: "", plan: notesOnly })).places, ["operate Notes"]);
  assert.deepEqual((await ask("Write a short poem about the sea in Notes", [{ family: "think", within: 0.97 }])).places, ["operate Notes"]);
});

test("a plan that is right but filled in another way is carried out", async () => {
  const text = "Write a summary of the top five videos about bread in Notes", notes = "com.apple.Notes", chrome = desktop[1].id;
  const plan = async (steps: unknown[], request = text) => (await resolveMasterRequest(request, settings, [], { ...noModel, jev: jev({ family: "think" }), plan: async () => ({ steps }) }, undefined, undefined, desktop,
    undefined, undefined, undefined, [], undefined, undefined, { front: "Google Chrome", browser: chrome, site: "en.wikipedia.org" })).steps?.map(step => step.kind + " " + step.target);
  const page = "browser https://www.youtube.com/results?search_query=bread", work = { kind: "operate", target: notes, goal: "Write it" };
  // The app to open with a goal, and the work without one.
  assert.deepEqual(await plan([{ kind: "open", target: "Notes", goal: "Open Notes" }, { kind: "operate", target: notes }]), ["open Notes", "operate " + notes]);
  // The browser as the app of results that the work after them needs in another app.
  const collect = { kind: "collect", site: "youtube", query: "bread", app: chrome, count: 5 };
  assert.deepEqual(await plan([collect, work]), [page, "exportLinks " + notes, "operate " + notes]);
  // The address of a page in the field of another step, with the goal of the work in that page, and the browser as its app.
  const kettle = "Compare the prices of a red kettle on Amazon and eBay", amazon = { kind: "browser", browser: "https://www.amazon.com/", goal: "Find the kettle" };
  assert.deepEqual(await plan([amazon, { kind: "operate", app: chrome, goal: "Read the price" },
    { kind: "site", target: "https://www.ebay.com", browser: chrome, goal: "Find the kettle" }, { kind: "operate", browser: chrome, goal: "Read the price" }], kettle),
    ["browser https://www.amazon.com/", "operate " + chrome, "browser https://www.ebay.com/", "operate " + chrome]);
  await assert.rejects(plan([amazon, { ...work, goal: "Write the price down" }], kettle), /supported action/);
  // A goal with no work after it is not lost: the model is asked for another plan.
  await assert.rejects(plan([{ kind: "open", target: "Notes", goal: "Write the summary" }]), /supported action/);
  await assert.rejects(plan([collect]), /supported action/);
});

test("a rejected or ambiguous destination never falls back to memory or the front app", async () => {
  const run = (text: string) => resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ family: "think" }) },
    undefined, opened, letters, undefined, undefined, undefined, [], undefined, undefined,
    { have: letters, preferences: [{ key: "email-app", value: "Apple Mail" }], heldLinks: true });
  const correct = await run("Put these links in a new email in Outlook, not Apple Mail");
  assert.equal(correct.steps?.[0].target, writer.id);
  const ambiguous = await run("Put these links in a new email in Outlook or Apple Mail");
  assert.ok(!ambiguous.steps && ambiguous.reply);
  const rejected = await run("Put these links in a new email but don't use Apple Mail");
  assert.notEqual(rejected.steps?.[0].target, reader.id);
});

test("only an explicit reference to held results reuses links, and an explicit new source wins", async () => {
  const run = (text: string) => resolveMasterRequest(text, settings, [], { ...noModel, jev: jev({ family: "think" }) },
    undefined, opened, letters, undefined, undefined, undefined, [], undefined, undefined,
    { have: letters, site: "another.example", browser: desktop[1].id, preferences: [emailApp], heldLinks: true });
  const held = await run("Put those links into a new email");
  assert.equal(held.reuseLinks, true);
  const page = await run("Put the first 4 links from this page into a new email");
  assert.equal(page.reuseLinks, undefined);
  assert.equal(page.steps?.[0].kind === "exportLinks" && page.steps[0].inFront, true);
  const unrelated = await run("Open Outlook");
  assert.equal(unrelated.reuseLinks, undefined);
});

test("links Bob holds go into what is open in front as soon as Jev says so, with nothing left to plan", async () => {
  const board = { id: "com.example.board", name: "Pinboard", active: true };
  const asked: object[] = [];
  const run = (text: string, sure: number, heldLinks = true, apps = [board]) => {
    asked.length = 0;
    const answer = jev({ family: "think" });
    return resolveMasterRequest(text, settings, [], { ...noModel, jev: async (state, questions) => {
      if (!("sure" in questions)) return answer(state, questions);
      asked.push(state);
      return { sure: { noul: sure } };
    }, plan: async () => ({ reply: "Asked the planning model" }) }, undefined, opened, apps, undefined, undefined, undefined, [], undefined, undefined,
    { have: letters, heldLinks });
  };
  for (const text of ["Put the kite videos under the title", "paste them here"]) {
    const plan = await run(text, 0.94);
    assert.deepEqual([plan.steps, plan.reuseLinks], [[{ kind: "operate", target: board.id, goal: text }], true]);
    assert.deepEqual(asked, [{ request: text, app: board.name }]);
  }
  // Jev is not sure, or another place is named, a new item or the page of the browser: that is planned as ever.
  assert.equal((await run("Which of those videos is the longest?", 0.11)).reuseLinks, undefined);
  for (const text of ["put the links in Outlook", "write an email with these links", "take the links of this page"]) {
    assert.equal((await run(text, 0.94, true, [board, writer])).reuseLinks, undefined, text);
    assert.equal(asked.some(state => "app" in state), false, text);
  }
  // Nobody is asked while Bob holds none, or with the browser in front.
  await run("Put the kite videos under the title", 0.94, false);
  assert.equal(asked.some(state => "app" in state), false);
  await run("Put the kite videos under the title", 0.94, true, [{ ...desktop[1], active: true }]);
  assert.equal(asked.some(state => "app" in state), false);
});

test("a change of medium can continue the same material, while a new app launch stays independent", async () => {
  const unfinished = { request: "Put those links at the end of the document", app: "com.apple.TextEdit" };
  const text = "Actually, put them in a new email in Outlook instead";
  const result = await resolveMasterRequest(text, settings, [], {
    ...noModel, jev: jev({ follows: 0.67, destination0: 0.9, transfer: 0.81 }),
  }, undefined, undefined, [writer], undefined, undefined, undefined, [], undefined, undefined,
  { unfinished, heldLinks: true, have: letters });
  assert.equal(result.continuing, true);
  assert.equal(result.editor?.target, writer.id);
  assert.ok(result.request?.includes(unfinished.request));
});

test("a search with a dedicated site starts with its empty page, then keeps the whole request for the form", async () => {
  const browser = "com.apple.Safari";
  const page = "https://www.google.com/travel/flights";
  const ask = (text: string, ahead: boolean, services: Services, rules = false, early = false) =>
    resolveMasterRequest(text, settings, [], services, undefined, undefined, desktop, undefined, undefined, undefined,
      [], undefined, undefined, { browser, ahead, rules, early });
  for (const early of [false, true]) {
    const partial = await ask("help me search for a flight", !early, { ...noModel, jev: jev({ fits: 0.96 }) }, false, early);
    assert.deepEqual(partial.destination, { kind: "browser", target: page });
    assert.equal(partial.steps, undefined);
  }
  const request = "search for direct flights to Dublin from Lisbon in October, three adults and one child for two weeks";
  assert.equal((await ask(request, false, noModel, true)).steps, undefined);
  // The site reads all of it from one sentence, which the planning model writes. Without one its page opens with the places Jev read.
  const words = { fits: 0.92, "value.from": "Lisbon", "value.to": "Dublin" };
  const sentence = "nonstop flights from Lisbon to Dublin on October 15 2027 returning October 29 2027 for 3 adults and 1 child";
  for (const [answer, address] of [[{ reply: sentence }, page + "?q=" + encodeURIComponent(sentence)], [{ reply: "" }, page + "?q=Flights%20from%20Lisbon%20to%20Dublin"],
    [{ steps: [] }, page + "?q=Flights%20from%20Lisbon%20to%20Dublin"]] as const) {
    const prompts: string[] = [];
    const result = await ask(request, false, { ...noModel, jev: jev(words), plan: async (_: unknown, prompt: string) => { prompts.push(prompt); return answer; } });
    assert.deepEqual(result.steps, [{ kind: "browser", target: address }, { kind: "operate", target: browser, goal: request }]);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /"request":"search for direct flights to Dublin.*"today":"[A-Z][a-z]+day \d{4}-\d\d-\d\d \d\d:\d\d"/);
  }
  const unsure = await ask("find a flight to Dublin", false, { ...noModel, jev: jev({ fits: 0.92 }), plan: async () => ({ reply: "" }) });
  assert.equal(unsure.steps?.[0].target, page);
  assert.equal(unsure.steps?.at(-1)?.goal, "find a flight to Dublin");
});

test("an explicit website, a web search and other uses of the same word keep their own destination", async () => {
  const browser = "com.apple.Safari";
  const ask = (text: string, judge: AskJev) => resolveMasterRequest(text, settings, [], { ...noModel, jev: judge },
    undefined, undefined, [], undefined, undefined, undefined, [], undefined, undefined, { browser });
  const kayak = await ask("find flights from Lisbon to Dublin on Kayak", jev({ fits: 0.96 }));
  assert.equal(kayak.steps?.[0].target, "https://www.kayak.com/flights");
  const web = await ask("search Google for flights", jev({ fits: 0.98, "value.query": "flights" }));
  assert.match(web.steps![0].target, /google\.com\/search\?q=flights/);
  const other = await ask("search for flight simulators", jev({ fits: 0.04 }, { fits: 0.95, "value.query": "flight simulators" }));
  assert.match(other.steps![0].target, /google\.com\/search\?q=flight\+simulators/);
});

test("a new search site carries the same task through a failure, an interruption and a change of dates", async () => {
  const browser = "com.apple.Safari", site = "www.google.com";
  const app = { id: browser, name: "Safari", active: true, browser: true };
  const earlier = "find nonstop flights from Lisbon to Dublin for three adults in August\nThe person then said: change to September";
  const history = [{ role: "user" as const, text: earlier }, { role: "assistant" as const, text: "Stopped: I cannot find the filter." }];
  const run = (words: string, interrupted: boolean) => resolveMasterRequest(words, settings, history,
    { ...noModel, jev: jev({ follows: 0.98, shown: 0.95 }) }, undefined, { kind: "browser", target: "https://www.google.com/travel/flights" },
    [app], browser, undefined, undefined, [], undefined, undefined,
    { browser, site, unfinished: interrupted ? { request: earlier, app: browser } : undefined });
  for (const interrupted of [true, false]) {
    const result = await run("Use Skyscanner", interrupted);
    assert.equal(result.steps?.[0].target, "https://www.skyscanner.net/");
    assert.deepEqual(result.steps?.at(-1), { kind: "operate", target: browser, goal: earlier + "\nThe person then said: Use Skyscanner" });
    assert.equal(result.request, result.steps?.at(-1)?.goal);
  }
  const elsewhere = await run("maybe try a different website if the filter is missing", false);
  assert.equal(elsewhere.steps?.[0].kind, "browser");
  assert.doesNotMatch(elsewhere.steps![0].target, /google\.com/);
  assert.ok(elsewhere.steps?.at(-1)?.goal?.includes(earlier));
});

test("an unfinished search stays on the active site across a switch, a regional redirect and a new constraint", async () => {
  const browser = "com.apple.Safari";
  const earlier = "find direct flights from Oslo to Nice for four in October";
  const run = (text: string, place: string, request: string, judge: AskJev, site = new URL(place).hostname) =>
    resolveMasterRequest(text, settings,
      [{ role: "user", text: request }, { role: "assistant", text: "Worked in " + browser + ".\nStopped: the control is unavailable." }],
      { ...noModel, jev: judge }, undefined, { kind: "browser", target: place },
      [{ id: browser, name: "Safari", active: true, browser: true }], browser, undefined, undefined, [], undefined, undefined, { browser, site });
  const switched = await run("try a different website if you don't see that control", "https://www.google.com/travel/flights", earlier,
    jev({ follows: 0.82, shown: 0.1 }));
  assert.equal(switched.steps?.[0].target, "https://www.skyscanner.net/");
  const current = await run("now find a flight to Nice until October 20", "https://www.skyscanner.net/", switched.request!,
    jev({ follows: 0.96, shown: 0.9 }, { fits: 0.91 }), "www.skyscanner.co.il");
  assert.deepEqual(current.steps?.map(step => step.kind), ["operate"]);
  assert.ok(current.request?.includes(earlier));
  assert.equal(current.steps![0].goal, current.request);
  const separate = await run("find a flight from Perth to Sydney for one", "https://www.skyscanner.net/", switched.request!,
    jev({ follows: 0.04 }, { fits: 0.96 }));
  assert.doesNotMatch(separate.steps!.at(-1)!.goal!, /Oslo|Nice/);
});

test("a generic results tab cannot substitute for the dedicated form on the same host", async () => {
  const browser = "com.apple.Safari";
  const web = { kind: "browser" as const, target: "https://www.google.com/search?q=trains" };
  const start = await resolveMasterRequest("please find flights", settings, [], { ...noModel, jev: jev({ fits: 0.94 }) },
    undefined, web, [], undefined, undefined, undefined, [], undefined, undefined, { browser, site: "www.google.com", ahead: true });
  assert.equal(start.destination?.target, "https://www.google.com/travel/flights");
});

test("a site change must match an affirmative request for the same job", async () => {
  const browser = "com.apple.Safari", site = "www.google.com";
  const request = "find flights from Oslo to Paris";
  for (const words of ["don't use Kayak", "do not switch to a different website", "use another site for my photos"]) {
    const result = await resolveMasterRequest(words, settings, [], { ...noModel, jev: jev({ follows: 0.99 }) },
      undefined, undefined, [], undefined, undefined, undefined, [], undefined, undefined,
      { browser, site, unfinished: { app: browser, request } });
    assert.equal(result.steps?.some(s => s.kind === "browser"), false, words);
  }
});
