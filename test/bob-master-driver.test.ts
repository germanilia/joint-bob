import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettingsSchema, resolveMasterRequest, type Step } from "../src/bob-master/core.js";
import { drive, goneOn, standardRoutines, type AskJev } from "../src/bob-master/driver.js";
import { numbersIn, panes, spans, thresholds } from "../src/bob-master/driver-questions.js";

// Jev as a script: for each call, the option wanted per question, by its id or by the words Jev reads.
// A question the script leaves out gets "none", and a yes/no gets 0.
function jev(...turns: Record<string, string | number | [string, number]>[]): AskJev & { calls: number } {
  const ask = (async (_state, questions) => {
    const wanted = turns[ask.calls++] ?? {};
    return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const want = wanted[id];
      if (question.type === "noul") return [id, { noul: Number(want ?? 0) }];
      const [words, confidence] = Array.isArray(want) ? want : [want, 0.95];
      const choice = words === undefined ? "none" in question.criteria ? "none" : "think"
        : Object.keys(question.criteria).find(option => option === words || question.criteria[option] === words);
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
  drive({ request, app, apps, routines: standardRoutines() }, ask, emit);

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
  // Two numbers: which one is the level is not Jev's call.
  assert.deepEqual(await one("set the volume to 40 or 50", { family: "sound", "pick.sound": "Set the sound volume to a given level" }), []);
  assert.deepEqual(await one("set the volume", { family: "sound", "pick.sound": "Set the sound volume to a given level" }), []);
  const search = "Search a website or the web for something";
  assert.deepEqual(await one("look up pasta recipes on youtube", { family: "web", "pick.web": search, site: "YouTube", query: "pasta recipes" }),
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=pasta+recipes" }]);
  // The browser Bob is working in is the one that gets the page. A search with no site is a web search.
  assert.deepEqual(await one("google pasta recipes", { family: "web", "pick.web": search, query: "google pasta recipes" }, "Google Chrome"),
    [{ kind: "browser", target: "https://www.google.com/search?q=pasta+recipes", browser: "chrome" }]);
  // A website counts only when the person said its name, in one word or two. Jev also offers the one that fits
  // best, such as a shop for something to buy: that request goes on to the planning model.
  assert.deepEqual(await one("search you tube for pasta recipes", { family: "web", "pick.web": search, site: "YouTube", query: "pasta recipes" }),
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=pasta+recipes" }]);
  assert.deepEqual(await one("search for a graphics card and put it in my basket", { family: "web", "pick.web": search, site: "Amazon", query: "a graphics card" }), []);
  // "Google Maps" is the website, not the Maps app.
  assert.deepEqual(await one("open google maps", { family: "app", "pick.app": "Open an app, or switch to it when it is already open", app: "Maps" }),
    [{ kind: "browser", target: "https://www.google.com/maps" }]);
  assert.deepEqual(await one("search for something", { family: "web", "pick.web": search, query: ["something", 0.3] }), []);
});

test("a shorter and a longer run of the same words count as one answer", async () => {
  const ask: AskJev = async (_state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
    if (question.type === "noul") return [id, { noul: 0.95 }];
    const option = (words: string) => Object.keys(question.criteria).find(key => question.criteria[key] === words)!;
    if (id === "family") return [id, { choice: "web", confidence: 0.95, probabilities: { web: 0.95 } }];
    if (id === "pick.web") return [id, { choice: option("Search a website or the web for something"), confidence: 0.95, probabilities: {} }];
    if (id === "site") return [id, { choice: option("YouTube"), confidence: 0.95, probabilities: {} }];
    if (id === "query") return [id, { choice: option("videos about dogs"), confidence: 0.4,
      probabilities: { [option("videos about dogs")]: 0.4, [option("dogs")]: 0.35, [option("search")]: 0.25 } }];
    return [id, { choice: "none", confidence: 0.95, probabilities: { none: 0.95 } }];
  }));
  const result = await run("search youtube for videos about dogs", ask);
  assert.deepEqual(result.steps, [{ kind: "browser", target: "https://www.youtube.com/results?search_query=videos+about+dogs" }]);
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
    if (question.type === "noul") return [id, { noul: 0.9 }];
    const option = (words: string) => Object.keys(question.criteria).find(key => question.criteria[key] === words) ?? words;
    if (id === "routine") return [id, { choice: option("Fetch results"), confidence: 0.9, probabilities: {} }];
    if (id !== "flow.fetch.order") return [id, { choice: "none", confidence: 0.9, probabilities: { none: 0.9 } }];
    const [[top, chance]] = Object.entries(probabilities).sort((a, b) => b[1] - a[1]);
    return [id, { choice: option(top), confidence: chance, probabilities: Object.fromEntries(Object.entries(probabilities).map(([words, value]) => [option(words), value])) }];
  }));
  const fetch = async (probabilities: Record<string, number>) =>
    (await drive({ request: "fetch them", app: "", apps, routines: [routine] }, order(probabilities))).steps.map(step => step.target);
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
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" } });
const desktop = [
  { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false },
  { id: "com.google.Chrome", name: "Google Chrome", active: false, browser: true },
  { id: "com.apple.Notes", name: "Notes", active: true },
];
const noModel = { rank: async () => undefined, plan: async () => assert.fail("the planning model was asked") };
type Services = NonNullable<Parameters<typeof resolveMasterRequest>[3]>;
function resolve(text: string, services: Services, options: { ahead?: boolean; onStep?: (step: Step) => void; route?: string[] } = {}) {
  return resolveMasterRequest(text, settings, [], services, undefined, undefined, desktop, undefined, undefined, options.onStep, [],
    name => options.route?.push(name), undefined, { front: "Notes", systemApps: [{ name: "Calculator", id: "com.apple.calculator" }, { name: "System Settings" }], ahead: options.ahead });
}

test("a dictated search into a spreadsheet is one routine, however it was worded", async () => {
  const collect = "Search a website for something and put the results into a spreadsheet";
  const ask = jev({ routine: collect, "fits.collect": 0.9, "flow.collect.site": "YouTube", "flow.collect.input": "videos about dogs",
    "flow.collect.app": "Microsoft Excel", "flow.collect.order": "The first ones, in the order the page shows them" }, { finished: 0.95 });
  const route: string[] = [];
  const result = await resolve("I want you to open my Chrome brows and I want you to search YouTube for videos about dogs and they want you to Put the top 10 in Excel.",
    { ...noModel, jev: ask }, { route });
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

test("in the place Jev led to, Bob goes on only when the person wants it to act there", async () => {
  const open = (app: string) => ({ family: "app", "pick.app": "Open an app, or switch to it when it is already open", app });
  const ask = (text: string, ...turns: Parameters<typeof jev>) => resolve(text, { ...noModel, jev: jev(...turns) });
  // An app that comes with macOS and that Jev opened: Bob may work inside it.
  assert.deepEqual((await ask("what is fifteen percent of eighty", open("Calculator"), { family: "inside", next: "act" })).steps,
    [{ kind: "open", target: "Calculator" }, { kind: "operate", target: "com.apple.calculator", goal: "what is fifteen percent of eighty" }]);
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
  // With no such app open, Bob asks for a name and the model is not asked.
  const asked = contexts.length;
  assert.match((await ask(search, { family: "think" }, [], [])).reply!, /^Name one installed app/);
  assert.equal(contexts.length, asked);
});

test("a request that names no installed app is not opened as one", async () => {
  // The rules read "open the wifi page" as an app called "wifi page".
  const page = await resolve("open the wifi page", { ...noModel, jev: jev({ family: "settings", pane: "Wi-Fi" }, { finished: 0.9 }) });
  assert.deepEqual(page.steps, [{ kind: "settings", target: panes["Wi-Fi"], value: "Wi-Fi" }]);
  // When Jev has no better reading, the rule stands.
  assert.deepEqual((await resolve("open Ghostty", { ...noModel, jev: jev({ family: "think" }) })).steps, [{ kind: "open", target: "Ghostty" }]);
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

test("a search that names no website is Jev's to place while an app that is no browser is in front", async () => {
  const stays = "search for my shopping list";
  // Notes is in front. Jev places the search inside it and says all of it happens there: the search of Notes' own
  // built-in flows runs. An app without such a flow gets work in its window.
  const inNotes = (await resolve(stays, { ...noModel, jev: jev({ family: "inside", within: 0.9 }) })).steps as { kind: string; target: string; value?: string }[];
  assert.deepEqual(inNotes.map(({ kind, target, value }) => ({ kind, target, value })), [{ kind: "type", target: "com.apple.Notes", value: "my shopping list" }]);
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
  // Jev is not sure, or says the request does not stay in the app: the rule stands.
  for (const turn of [{ family: ["inside", 0.5] as [string, number] }, { family: "inside", within: 0.2 }, { family: "think" }]) {
    assert.deepEqual((await resolve("search for foxes", { ...noModel, jev: jev(turn) })).steps, [{ kind: "browser", target: "https://www.google.com/search?q=foxes" }]);
  }
  // A named website needs no second reading.
  const unasked = jev();
  assert.deepEqual((await resolve("search for foxes on youtube", { ...noModel, jev: unasked })).steps,
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=foxes" }]);
  assert.equal(unasked.calls, 0);
  // Asked while the person may still be speaking, the rules alone leave it for Jev, and work inside the app for the full request.
  const probe = (decision: "local" | "jev", mac: { rules?: boolean; ahead?: boolean }, ask?: AskJev) => resolveMasterRequest(stays,
    masterSettingsSchema.parse({ planner: { provider: "local" }, decision: { provider: decision } }), [], { ...noModel, jev: ask }, undefined, undefined, desktop,
    undefined, undefined, () => assert.fail("a step started early"), [], undefined, undefined, { front: "Notes", ...mac });
  assert.equal((await probe("local", { rules: true })).steps, undefined);
  assert.equal((await probe("jev", { ahead: true }, jev({ family: "inside", within: 0.9 }))).steps, undefined);
  assert.deepEqual((await probe("jev", { ahead: true }, jev({ family: "think" }))).steps, [{ kind: "browser", target: "https://www.google.com/search?q=my+shopping+list" }]);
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
  // Jev is told the website and places the search there: Bob works in that page, and no web search opens.
  assert.deepEqual(await ask(cases, [web("phone cases"), onSite], page, shop), { steps: inPage(cases), calls: 2 });
  assert.deepEqual(states.at(-1), { request: cases, website: "shop.example.org" });
  // The step questions are asked as they are without a page: the website would colour their answers.
  assert.equal(states.at(-2)!.website, undefined);
  // The same after Bob worked in that browser, and for a request the rules misread as an app to open.
  assert.deepEqual((await ask(cases, [web("phone cases"), onSite], page, shop, undefined, chrome)).steps, inPage(cases));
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
  // Jev is not sure of anything: the rules' search stands.
  assert.deepEqual((await ask(cases, [{ family: "think" }], page, shop)).steps, found);
  // A search that names its website, the web or a browser is that search, and Jev is not asked.
  assert.deepEqual(await ask("search youtube for dog videos", [], page, shop),
    { steps: [{ kind: "browser", target: "https://www.youtube.com/results?search_query=dog+videos" }], calls: 0 });
  assert.deepEqual(await ask("search for dog videos on the web", [], page, shop),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=dog+videos" }], calls: 0 });
  assert.deepEqual(await ask("search for dog videos in chrome", [], page, shop),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=dog+videos", browser: "chrome" }], calls: 0 });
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
  // A search of a few words is the rules' own, and so is a long one where no model can read it.
  assert.deepEqual(await ask("search for milk chocolate", [], page, unread),
    { steps: [{ kind: "browser", target: "https://www.google.com/search?q=milk+chocolate" }], calls: 0 });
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
