import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { test } from "node:test";
import { masterSettingsSchema, resolveMasterRequest } from "../src/bob-master/core.js";

const seed = Number(process.env.BOB_VARIATION_SEED ?? randomInt(1, 2 ** 31));
const apps = [
  { name: "Microsoft Excel", id: "com.microsoft.Excel", active: false },
  { name: "Apple Numbers", id: "com.apple.iWork.Numbers", active: false },
  { name: "Studio Tables", id: "org.test.Tables", active: false },
];
const config = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "test" } });
const local = { plan: async () => assert.fail("unexpected model call"), rank: async () => assert.fail("unexpected ranking") };

test("randomized speech preserves query, destination, count and browser (seed " + seed + ")", async t => {
  let state = seed;
  function pick<T>(items: readonly T[]): T {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return items[Math.floor(state / 2 ** 32 * items.length)];
  }
  const failures: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 1500; i++) {
    const app = pick(apps), name = pick([app.name, app.name.split(" ").at(-1)!]);
    const [number, count] = pick([["three", 3], ["7", 7], ["thirteen", 13], ["twenty-five", 25], ["forty", 40], ["50", 50]] as const);
    const topic = pick(["C++ tips & tricks", "陶芸", "how to make a kite", "birds and plants", "מתכונים", "2026 jazz", "50 mm photography", "café", "clowns"]);
    const intro = pick(["", "Please ", "Hey Bob, ", "So I need you to ", "Could you ", "I would like you to "]);
    const browser = pick(["", "chrome", "safari", "firefox"]);
    const site = pick(["YouTube", "Google"]);
    const launch = browser ? "open my " + browser + " browser and " : "";
    const search = pick(["search " + site + " for ", "I want you to open " + site + " and search for ",
      "go to " + site + " and then please look for ", "open " + site + " then find "]);
    const source = launch + search + topic;
    const subject = "the first " + number + " results";
    const output = pick([
      "put the top " + number + " in my " + name,
      "please copy the first " + number + " into " + name,
      "put " + subject + " in " + name,
      "export " + subject + " into " + name + " for me",
      "make a " + name + " list with " + subject,
      "create a spreadsheet in " + name + " containing " + subject,
      "write " + subject + " to a " + name + " workbook",
      "save " + subject + " in " + name + ", one per row",
      "organize " + subject + " as a table using " + name,
    ]);
    const text = intro + source + pick([" and ", ", then ", " and then ", " then "]) + output + pick([".", "", ", please", "?"]);
    if (seen.has(text)) continue;
    seen.add(text);
    const url = new URL(site === "Google" ? "https://www.google.com/search" : "https://www.youtube.com/results");
    url.searchParams.set(site === "Google" ? "q" : "search_query", topic);
    try {
      const plan = await resolveMasterRequest(text, config, [], local, undefined, undefined, apps);
      const [page, sheet] = plan.steps ?? [];
      assert.equal(plan.steps?.length, 2, plan.reply);
      assert.deepEqual(page, { kind: "browser", target: url.href, ...(browser ? { browser } : {}) });
      assert.ok(sheet.kind === "exportLinks" && sheet.target === app.id && sheet.limit === count && !sheet.rankByViews && !sheet.includeViews,
        JSON.stringify(sheet));
    } catch (error) { failures.push(text + " → " + String(error).slice(0, 230)); }
  }
  t.diagnostic("Unique sentences " + seen.size + ", failures " + failures.length);
  assert.ok(seen.size > 1400);
  assert.equal(failures.length, 0, failures.slice(0, 5).join("\n"));
});

test("unrelated app actions cannot become exports or reuse a different app's controls (seed " + seed + ")", async () => {
  const random = (items: string[], n: number) => items[((seed ^ n) >>> 0) % items.length];
  const desktop = [...apps, { name: "Sketch Book", id: "org.fixture.Sketch", active: true }];
  for (let i = 0; i < 240; i++) {
    const app = desktop[(seed + i) % desktop.length];
    const verb = random(["remove", "delete", "buy", "archive", "hide", "inspect", "select"], i);
    const noun = random(["those links", "them", "the first result", "the selected rows"], i * 7);
    const text = "Search for sample " + i + " and then " + verb + " " + noun + " in " + app.name;
    assert.deepEqual((await resolveMasterRequest(text, config, [], local, undefined, undefined, desktop)).steps,
      [{ kind: "operate", target: app.id, goal: text }], text);
  }
});

test("video exports honor upload age, including informal requests without a named site", async () => {
  for (const [text, topic, limit] of [
    ["I want you to open my browser and search for videos about dogs and put the most new ones in Excel spreadsheet", "dogs", undefined],
    ["Open Safari and search for videos about windsurfing and put the most recent five in Excel", "windsurfing", 5],
    ["Search YouTube for auroras then put the latest three results in Excel", "auroras", 3],
    ["Search for the latest five videos about climbing and create a list in Excel", "climbing", 5],
    ["Search for the 6 newest videos about camping then export them to Excel", "camping", 6],
    ["Search for the newest videos about jazz and create a spreadsheet in Excel", "jazz", undefined],
    ["Search YouTube for ceramic art and put the first seven results in Excel sorted by upload date", "ceramic art", 7],
  ] as const) {
    const result = await resolveMasterRequest(text, config, [], local, undefined, undefined, apps);
    const [page, exportStep] = result.steps ?? [];
    assert.ok(page?.kind === "browser" && exportStep?.kind === "exportLinks", text);
    assert.equal(new URL(page.target).hostname, "www.youtube.com", text);
    assert.equal(new URL(page.target).searchParams.get("search_query"), topic);
    assert.equal(exportStep.rankByDate, true);
    assert.equal(exportStep.limit, limit);
    if (text.includes("Safari")) assert.equal(page.browser, "safari");
    assert.equal(exportStep.target, apps[0].id);
  }
  const google = await resolveMasterRequest("Search Google for videos about jazz and put the newest results in Excel", config, [], local, undefined, undefined, apps);
  assert.ok(!google.steps && google.reply?.includes("YouTube"));
  const unchanged = await resolveMasterRequest("Search YouTube for latest news and put five results in Excel", config, [], local, undefined, undefined, apps);
  assert.equal(new URL(unchanged.steps![0].target).searchParams.get("search_query"), "latest news");
});

test("ranked video instructions can precede the topic and a separate sentence naming the columns", async () => {
  for (const [text, topic, count, app] of [
    ["Please open my browser and find the ten most popular skydiving videos. Put the titles, links and number of views into a new spreadsheet in Excel.", "skydiving", 10, apps[0]],
    ["Open my browser and find the 10 most popular skydiving videos put the titles links and number of views into a new spreadsheet in Excel", "skydiving", 10, apps[0]],
    ["Open Chrome and look for the 8 most viewed videos about hiking, put the links and titles in Excel", "hiking", 8, apps[0]],
    ["Open Safari and find the most watched five videos about camping then export the links and view counts to a Numbers spreadsheet", "camping", 5, apps[1]],
    ["Search YouTube for the 8 most viewed videos about pottery. Save a list of the links and titles in Excel", "pottery", 8, apps[0]],
  ] as const) {
    const { steps } = await resolveMasterRequest(text, config, [], local, undefined, undefined, apps);
    const [page, sheet] = steps ?? [];
    assert.ok(page?.kind === "browser" && sheet?.kind === "exportLinks", text);
    assert.equal(page.target, "https://www.youtube.com/results?search_query=" + topic + "&sp=CAM%253D");
    assert.equal(sheet.target, app.id);
    assert.equal(sheet.limit, count);
    assert.ok(sheet.rankByViews && sheet.includeViews && !sheet.rankByDate);
    if (text.includes("Safari")) assert.equal(page.browser, "safari");
  }
});

test("multi-clause dictation keeps the browser and exports a count without a repeated noun", async () => {
  for (const text of [
    "I need you to open my Chrome browser and I want you to open YouTube and search for videos about birds and plants and put the top 10 in my Excel",
    "Open Chrome. Open YouTube. Search for birds and plants. Put the first ten in Excel.",
    "Using Google Chrome, please search YouTube for birds and plants and then put the top ten into Microsoft Excel",
  ]) {
    const result = await resolveMasterRequest(text, config, [], local, undefined, undefined, apps);
    assert.deepEqual(result.steps?.[0], { kind: "browser", browser: "chrome", target: "https://www.youtube.com/results?search_query=birds+and+plants" }, text);
    const sheet = result.steps?.[1];
    assert.ok(sheet?.kind === "exportLinks" && sheet.target === apps[0].id && sheet.limit === 10 && sheet.pageOrder && !sheet.rankByViews, text);
  }
});

test("a request for a text, or about the one article or video in front, is no search for links", async () => {
  const notes = { name: "Notes", id: "com.apple.Notes", active: false };
  async function ask(text: string, app: { id: string }, page?: { kind: "browser"; target: string }, ...answers: unknown[]) {
    const asked: unknown[] = [];
    const plan = async (...args: unknown[]) => { asked.push(args.at(-1)); return answers.shift() ?? { steps: [{ kind: "operate", target: app.id, goal: text }] }; };
    const { steps } = await resolveMasterRequest(text, config, [], { ...local, plan }, undefined, page, [...apps, notes]);
    assert.deepEqual(steps?.map(step => [step.kind, step.target]), [["operate", app.id]], text);
    return asked;
  }
  const page = { kind: "browser" as const, target: "https://en.wikipedia.org/w/index.php?search=origami" };
  for (const text of ["Write a short summary of this article in Notes", "Copy this article into Notes", "Add this video to my Notes", "Copy the link to this article into Notes",
    "Write an article about bees in Notes", "Write a short summary of the top five articles about bees in Notes", "Write a summary of these articles in Notes",
    "Write a list of five online games in Notes", "Write a list of questions about this video in Notes"]) {
    for (const shown of [undefined, page]) assert.ok(!(await ask(text, notes, shown)).includes("export"), text);
  }
  assert.ok(!(await ask("Make a list of web browsers in Excel", apps[0])).includes("export"));
  // Where the wording leaves it open the model says that there is nothing to search for, and the request is read as a whole.
  for (const nothing of [{}, { query: "" }]) assert.equal((await ask("Put the videos I made last week into Excel", apps[0], undefined, nothing))[0], "export");
});

test("an export that names no search of its own uses the page Bob opened last", async () => {
  const page = { kind: "browser" as const, browser: "chrome" as const, target: "https://www.youtube.com/results?search_query=dogs" };
  const ask = (text: string, shown?: typeof page) => resolveMasterRequest(text, config, [], local, undefined, shown, apps);
  for (const text of [
    "Now, put the links to the 10 top videos to Excel spreadsheet.", "Put the top ten in my Excel.", "Now put the first 10 videos in an Excel sheet",
    "Take the top 10 results and put them in Excel", "Export the top 10 videos to Excel", "Make me an Excel list of the top 10 videos",
    "Create an Excel spreadsheet with the links to the top ten videos",
  ]) {
    const steps = (await ask(text, page)).steps;
    assert.equal(steps?.length, 1, text);
    const sheet = steps![0];
    assert.ok(sheet.kind === "exportLinks" && sheet.target === apps[0].id && sheet.limit === 10 && sheet.pageOrder, text);
  }
  const viewed = (await ask("Copy the 10 most viewed videos into Excel with their links", page)).steps;
  assert.deepEqual(viewed?.[0], { ...page, target: page.target + "&sp=CAM%253D" });
  assert.ok(viewed?.[1].kind === "exportLinks" && viewed[1].rankByViews);
  // A subject of its own is a new search, which the model words.
  for (const [text, query, quantity] of [["Put the top 10 videos about cats in Excel", "videos about cats", "10"], ["Put ten cat videos in Excel", "cat videos", "ten"]]) {
    const model = { ...local, plan: async () => ({ query, quantity }) };
    const [search, sheet] = (await resolveMasterRequest(text, config, [], model, undefined, page, apps)).steps!;
    assert.match(search.target, /\bcats?\b/, text);
    assert.ok(sheet.kind === "exportLinks" && sheet.limit === 10, text);
  }
});
