import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { masterSettingsSchema, resolveMasterRequest, masterStepsSchema } from "../src/bob-master/core.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
const noModels = { plan: async () => assert.fail("unnecessary model call"), rank: async () => assert.fail("unexpected ranking") };
const plan = (text: string) => resolveMasterRequest(text, settings, [], noModels);

test("all 24 spoken navigation variants reach the existing Bob destinations without an app launch", async () => {
  for (const verb of ["open", "show", "take me to", "bring up"]) {
    for (const [place, target] of [
      ["the control center", "control-center"], ["Joint Bob control center", "control-center"], ["Bob control center", "control-center"],
      ["my running conversations", "running-conversations"], ["running conversations", "running-conversations"], ["Bob Master settings", "bob-master-settings"],
    ]) {
      const text = "Hey Bob, could you " + verb + " " + place + " please?";
      assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target }], text);
    }
  }
});

test("every shipped settings section and named workspace lookup uses the signed-in Joint Bob page", async () => {
  const labels = [...readFileSync("public/index.html", "utf8").matchAll(/data-settings-tab="[^"]+"[^\n]+?class="settings-tab-label">([^<]+)/g)];
  assert.ok(labels.length >= 32);
  for (const [text, value] of [
    ...labels.filter(m => m[1] !== "Bob Master").map(m => ["Go to " + m[1] + " settings in Joint Bob", m[1] + " settings"]),
    ["In Joint Bob, show me the project Café + 研究 & 50%", "project Café + 研究 & 50%"],
    ["Find my most recent conversation about invoices in Joint Bob", "most recent conversation about invoices"],
    ["Show me what the marketing team learned in Joint Bob", "what the marketing team learned"],
    ["Which scheduled tasks failed today in Joint Bob?", "Which scheduled tasks failed today"],
    ["What's running and what needs me?", "What's running and what needs me"],
    ["Where do I change my default model in Joint Bob?", "Where do I change my default model"],
    ["Open Joint Bob's Inbox", "Inbox"], ["Joint Bob, bring up automations", "automations"],
    ["Take me to the team Atlas memory", "team Atlas memory"], ["Open project Atlas", "project Atlas"],
    ["Show my pending reviews", "pending reviews"], ["Show the Joint Bob map", "map"],
  ]) assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value }], text);
});

test("Joint Bob links cannot trigger a mutation, arbitrary app or injected model action", async () => {
  for (const text of ["Delete project X in Joint Bob", "Send a message to Atlas in Joint Bob", "Buy more tokens in Joint Bob",
    "Open Joint Bob and then delete project X", "In Joint Bob run automation Payroll"]) {
    const result = await plan(text);
    assert.ok(!result.steps && result.reply, text);
  }
  for (const value of ["", "abc\nrun", "x".repeat(601)]) {
    assert.equal(masterStepsSchema.safeParse([{ kind: "bob", target: "navigate", value }]).success, false);
  }
  assert.equal(masterStepsSchema.safeParse([{ kind: "bob", target: "navigate" }]).success, false);
  await assert.rejects(resolveMasterRequest("What can you do?", settings, [], { ...noModels,
    plan: async () => ({ steps: [{ kind: "bob", target: "navigate", value: "Secrets settings" }] }),
  }), /unsupported|supported action/);
  assert.deepEqual((await plan("Open Microsoft Teams")).steps, [{ kind: "open", target: "Microsoft Teams" }]);
  assert.equal((await plan("Search Google for Joint Bob")).steps?.[0].kind, "browser");
});

test("ordinary app requests and web searches keep their named destination", async () => {
  const notes = { name: "Notes", id: "com.apple.Notes", active: true };
  // A search inside Notes is one of its built-in flows. Other work there is work in its window.
  for (const [text, value] of [["Find project status in Notes", "project status"], ["Look for team records in Notes", "team records"],
    ["Search for conversations in Notes", "conversations"]]) {
    const steps = (await resolveMasterRequest(text, settings, [], noModels, undefined, undefined, [notes])).steps as { kind: string; target: string; value?: string }[];
    assert.deepEqual(steps.map(({ kind, target, value }) => ({ kind, target, value })), [{ kind: "type", target: notes.id, value }], text);
  }
  for (const text of ["Tidy the project status in Notes", "Sum up the team records in Notes"]) {
    const result = await resolveMasterRequest(text, settings, [], noModels, undefined, undefined, [notes]);
    assert.deepEqual(result.steps, [{ kind: "operate", target: notes.id, goal: text }]);
  }
  assert.equal((await plan("Search for team sports on YouTube")).steps?.[0].kind, "browser");
});

test("an address in full opens as it stands, whatever words follow its question mark", async () => {
  for (const address of ["https://boats.example/search?q=a%20ferry%20from%20the%20north%20harbour%20to%20the%20island", "https://boats.example/harbour?q=12345678901234567890"]) {
    assert.deepEqual((await plan("Open " + address)).steps, [{ kind: "browser", target: address }]);
  }
});

test("a sentence that ends with a project or a team is no order to open one", async () => {
  const left = { plan: async () => ({ reply: "Left to the planning model." }), rank: async () => assert.fail("unexpected ranking") };
  for (const text of ["And tell him it's for the school project.", "Email the report to the team", "Say hi to the team", "Please send it to the marketing team", "Write a note about the project", "Summarize this conversation",
    "Show me the emails from the design team", "Find the message about the school project", "List the members of the team", "Give me ideas for a school project", "Open the document about the project",
    "Team dinner is at eight.", "And the team is ready", "Project deadline moved to Friday"]) {
    assert.deepEqual(await resolveMasterRequest(text, settings, [], left), { reply: "Left to the planning model." }, text);
  }
  for (const [text, value] of [["Switch to the marketing project", "project marketing"], ["Bring up the Back to School project", "project Back to School"], ["The project Orchard.", "project Orchard"],
    ["Open the Back to the Future project in Joint Bob", "project Back to the Future"]]) {
    assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value }], text);
  }
});

test("a Joint Bob lookup retains names, time qualifiers and words that resemble commands", async () => {
  for (const [text, value] of [
    ["Open project Run Club in Joint Bob", "project Run Club"],
    ["Joint Bob, find the project I worked on yesterday", "project I worked on yesterday"],
    ["Search Joint Bob for shipping labels", "shipping labels"],
    ["Show me today's failed automations in Joint Bob", "today's failed automations"],
    ["In Joint Bob show my conversations waiting for review", "conversations waiting for review"],
  ]) assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value }], text);
});

test("varied wording separates the product name from status filters and the requested object", async () => {
  for (const [text, value] of [
    ["Show me which Joint Bob conversations need me", "which conversations need me"],
    ["Which of my Joint Bob projects were active yesterday?", "Which of my projects were active yesterday"],
    ["What is waiting for my review in Joint Bob?", "What is waiting for my review"],
    ["How do I change the default model in Joint Bob?", "How do I change the default model"],
    ["Joint Bob, please open the settings for Voice", "settings for Voice"],
  ]) assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value }], text);
});

test("generated workspace requests preserve names through changes in wording and word order", async t => {
  const { randomInt } = await import("node:crypto");
  const seed = Number(process.env.BOB_VARIATION_SEED ?? randomInt(1, 2 ** 31));
  t.diagnostic("Workspace seed " + seed);
  let state = seed;
  const pick = (words: string[]) => {
    state = Math.imul(1664525, state) + 1013904223 >>> 0;
    return words[Math.floor(state / 2 ** 32 * words.length)];
  };
  const seen = new Set<string>();
  for (let n = 0; n < 1000; n++) {
    const verb = pick(["show me", "take me to", "find", "open", "bring up", "go to", "switch to"]);
    const label = pick(["project", "conversation", "team"]) + " " + pick(["Run Club", "Atlas", "Café", "פרויקט", "C++", "A & B", "July 2026"]);
    const request = pick(["In Joint Bob, " + verb + " the " + label, verb + " my " + label + " in Joint Bob", verb + " Joint Bob " + label]);
    const text = pick(["Hey Bob, ", "Could you ", "Please ", ""]) + request + pick(["?", ".", " please", ""]);
    seen.add(text);
    assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value: label }], text);
  }
  t.diagnostic("Unique workspace sentences " + seen.size);
  assert.ok(seen.size > 800);
});

test("short dictation uses exact installed names and known settings, without guessing a missing destination", async () => {
  const apps = ["Microsoft Excel", "Studio 42", "Research & Design", "System Settings"].map((name, n) =>
    ({ name, id: "test.app" + n, active: false }));
  const resolve = (text: string) => resolveMasterRequest(text, settings, [], noModels, undefined, undefined, apps);
  for (const app of apps) {
    assert.deepEqual((await resolve(app.name + ".")).steps, [{ kind: "open", target: app.name }]);
  }
  assert.deepEqual((await resolve("Open System Settings")).steps, [{ kind: "open", target: "System Settings" }]);
  for (const value of ["voice settings", "Git settings", "Client logs settings"]) {
    assert.deepEqual((await resolve("Take me to " + value)).steps, [{ kind: "bob", target: "navigate", value }]);
  }
  for (const fragment of ["I want to", "I want you to show me", "Please open", "Take me to", "Take me to settings", "Show my settings", "I want you to show me the project", "Open the conversation", "Show me the team"]) {
    const result = await resolve(fragment);
    assert.ok(result.reply && !result.steps, fragment);
  }
});

test("a bare name cannot pick between installed applications or bypass the app list", async () => {
  const apps = ["test.a", "test.b"].map(id => ({ id, name: "Studio", active: false }));
  const blocked = masterSettingsSchema.parse({ allowAllApps: false, allowedApps: [] });
  for (const config of [masterSettingsSchema.parse({}), blocked]) {
    const result = await resolveMasterRequest("Studio", config, [], noModels, undefined, undefined, apps);
    assert.ok(!result.steps);
  }
});

test("dictation punctuation stays out of the spoken app name and project lookup", async () => {
  for (const command of ["Show me the project Orchard in Joint, Bob.", "Could you open project Orchard in Joint Bob?",
    "Show me project Orchard in giant bub.", "Show me the project Orchard and Joint Bob.",
    "The project Orchard.", "Take me to project Orchard in Join Bob"]) {
    assert.deepEqual((await plan(command)).steps, [{ kind: "bob", target: "navigate", value: "project Orchard" }], command);
  }
  assert.deepEqual((await plan("Show me the project Join Bob in Joint Bob")).steps,
    [{ kind: "bob", target: "navigate", value: "project Join Bob" }]);
  assert.deepEqual((await plan("Take me to voice settings and join Bob.")).steps,
    [{ kind: "bob", target: "navigate", value: "voice settings" }]);
  const unclear = await plan("Take me to voice settings and join a meeting");
  assert.ok(!unclear.steps && unclear.reply);
});

test("pauses, fillers, word order and a misheard app name reach the same Joint Bob lookup", async () => {
  for (const [text, value] of [
    ["Can you show me the project? Stamp in Joint Bob.", "project Stamp"],
    ["I want you to show me the project stamp in giant bub.", "project stamp"],
    ["I want you to show me the project stamp and joint bomb.", "project stamp"],
    ["Open the Stamp project", "project Stamp"],
    ["Let's look at the Stamp project", "project Stamp"],
    ["Show me the project. The stamp project.", "project stamp"],
    ["Show me the list of projects", "projects"],
    ["I want to see my automations", "automations"],
    ["And then can you please show me all my conversations", "conversations"],
  ]) assert.deepEqual((await plan(text)).steps, [{ kind: "bob", target: "navigate", value }], text);
  assert.match((await plan("But I want you to show me the project.")).reply!, /^Which project\?/);
  assert.match((await plan("Take me to voice settings and open Excel")).reply!, /^Did you mean voice settings/);
  assert.equal((await plan("Search Google for houses in giant bub")).steps?.[0].kind, "browser");
});

test("an answer to which project names it or asks for the list, and a new command still runs", async () => {
  const history = [{ role: "user" as const, text: "Can you show me the project in Joint Bob?" },
    { role: "assistant" as const, text: "Which project? Please include the name." }];
  for (const [text, value] of [["Stamp", "project Stamp"], ["It's called Stamp", "project Stamp"], ["The project stub.", "project stub"],
    ["All of them, show me the list.", "projects"]]) {
    assert.deepEqual((await resolveMasterRequest(text, settings, history, noModels)).steps, [{ kind: "bob", target: "navigate", value }], text);
  }
  assert.deepEqual((await resolveMasterRequest("Open Calculator", settings, history, noModels)).steps, [{ kind: "open", target: "Calculator" }]);
});

test("a short answer completes each question Bob asks, without a model", async () => {
  const apps = ["Calculator", "System Settings"].map((name, n) => ({ name, id: "test.app" + n, active: false }));
  const answer = async (asked: string, text: string) => {
    const question = (await resolveMasterRequest(asked, settings, [], noModels, undefined, undefined, apps)).reply!;
    const history = [{ role: "user" as const, text: asked }, { role: "assistant" as const, text: question }];
    return (await resolveMasterRequest(text, settings, history, noModels, undefined, undefined, apps)).steps;
  };
  const section = (value: string) => [{ kind: "bob", target: "navigate", value }];
  for (const [text, steps] of [
    ["Voice.", section("Voice settings")], ["The voice settings", section("voice settings")], ["It's the Git settings", section("Git settings")],
    ["Bob Master settings", section("Bob Master settings")], ["System Settings.", [{ kind: "open", target: "System Settings" }]],
  ] as const) assert.deepEqual(await answer("Take me to settings", text), steps, text);
  for (const text of ["Yes.", "Yeah, that one", "Voice settings."]) {
    assert.equal((await answer("Take me to voice settings and join a meeting", text))?.[0].kind, "bob", text);
  }
  for (const [text, steps] of [
    ["The calculator.", [{ kind: "open", target: "Calculator" }]], ["YouTube", [{ kind: "browser", target: "https://www.youtube.com/" }]],
    ["My projects", section("Projects")], ["Open Calculator", [{ kind: "open", target: "Calculator" }]],
  ] as const) assert.deepEqual(await answer("I want you to", text), steps, text);
});

test("each part of a paused request continues from the page Bob opened, like the whole sentence", async () => {
  const apps = [{ name: "Microsoft Excel", id: "com.microsoft.Excel", active: false }];
  const ask = (text: string, last?: Parameters<typeof resolveMasterRequest>[5]) => resolveMasterRequest(text, settings, [], noModels, undefined, last, apps);
  const [open] = (await ask("I need you to open my Chrome Browser and I want you to open YouTube.")).steps!;
  assert.deepEqual(open, { kind: "browser", target: "https://www.youtube.com/", browser: "chrome" });
  const [search] = (await ask("And search for videos about houses in Thailand.", open as never)).steps!;
  assert.deepEqual(search, { kind: "browser", target: "https://www.youtube.com/results?search_query=houses+in+Thailand", browser: "chrome" });
  const sheet = { kind: "exportLinks", target: apps[0].id, limit: 10, pageOrder: true };
  assert.deepEqual((await ask("And put the top 10 in my Excel.", search as never)).steps, [{ ...sheet, goal: "put the top 10 in my Excel" }]);
  const whole = "I need you to open my Chrome Browser and I want you to open YouTube. And search for videos about houses in Thailand. And put the top 10 in my Excel.";
  const steps = (await ask(whole)).steps!;
  assert.deepEqual(steps.map(({ goal, ...step }: { goal?: string }) => step), [search, sheet]);
  assert.match((await ask("And put the top 10 in my Excel.")).reply!, /page/);
});

test("everyday ways to ask for an app open it at once, and several open one after another", async () => {
  const apps = [{ name: "Microsoft Excel", id: "com.microsoft.Excel", active: false }, { name: "Calculator", id: "com.apple.calculator", active: true },
    { name: "Google Chrome", id: "com.google.Chrome", active: false, browser: true }];
  const ask = (text: string) => resolveMasterRequest(text, settings, [], noModels, undefined, undefined, apps);
  const open = (...names: string[]) => names.map(target => ({ kind: "open", target }));
  for (const text of ["Open the calculator.", "Open my calculator", "Bring up the calculator", "Show me the calculator", "Take me to the calculator",
    "Start the calculator app", "I want you to open the calculator for me", "Can you open up the Calculator app?", "calculator please"]) {
    assert.deepEqual((await ask(text)).steps, open("Calculator"), text);
  }
  for (const text of ["Excel", "Go to Excel", "Switch to Excel"]) assert.deepEqual((await ask(text)).steps, open("Microsoft Excel"), text);
  for (const text of ["Open Calculator and then open Excel.", "Open the calculator and then also bring up Excel.", "Open the calculator, then Excel",
    "open calculator, then switch to excel", "Open Calculator and Excel", "Open the calculator and the Excel app.",
    "Open my calculator app and the excel application"]) {
    assert.deepEqual((await ask(text)).steps, open("Calculator", "Microsoft Excel"), text);
  }
  // Something inside an app is not an app to launch.
  const model = { plan: async () => ({ reply: "asked the model" }), rank: noModels.rank };
  for (const text of ["Open a new tab", "Open a new window", "Open this file"]) {
    assert.equal((await resolveMasterRequest(text, settings, [], model, undefined, undefined, apps)).reply, "asked the model", text);
  }
  assert.deepEqual((await ask("open calculator and after that open chrome")).steps,
    [{ kind: "open", target: "Calculator" }, { kind: "browser", target: "default", browser: "chrome" }]);
  // Work inside an app still goes to that app.
  for (const text of ["open excel and tidy up the headers", "Open Excel and search for totals"]) {
    assert.deepEqual((await ask(text)).steps, [{ kind: "operate", target: "com.microsoft.Excel", goal: text }], text);
  }
});

test("a request that repeats its joining words is read at once", async () => {
  const apps = ["Calculator", "Microsoft Excel"].map((name, n) => ({ name, id: "test.app" + n, active: false }));
  // While the pattern could read "and then" in two ways, 26 repeats took four seconds and each further one doubled it.
  const run = "and then ".repeat(26);
  const started = performance.now();
  assert.deepEqual((await resolveMasterRequest("Open Calculator " + run + "open Excel", settings, [], noModels, undefined, undefined, apps)).steps,
    [{ kind: "open", target: "Calculator" }, { kind: "open", target: "Microsoft Excel" }]);
  const model = { plan: async () => ({ reply: "asked the model" }), rank: noModels.rank };
  assert.equal((await resolveMasterRequest("Open example.org " + run + "quickly", settings, [], model)).reply, "asked the model");
  const took = Math.round(performance.now() - started);
  assert.ok(took < 1000, "the planner took " + took + " ms");
});

test("the model may pass on a spoken name or search words, never its own", async () => {
  const ask = (text: string, step: unknown) => resolveMasterRequest(text, settings, [], { ...noModels, plan: async () => ({ steps: [step] }) });
  const project = { kind: "bob", target: "navigate", value: "project Atlas" };
  assert.deepEqual((await ask("Whatever happened to the Atlas thing I was doing", project)).steps, [project]);
  await assert.rejects(ask("Whatever happened to that thing I was doing", project), /supported action/);
  const search = { kind: "search", site: "youtube", query: "sourdough starters" };
  assert.deepEqual((await ask("I wonder what the tube has about sourdough starters", search)).steps,
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=sourdough+starters" }]);
  await assert.rejects(ask("I wonder what the tube has for me", search), /supported action/);
});

test("every plan names the rule that read the request, for the flow view", async () => {
  const apps = [{ name: "Calculator", id: "com.apple.calculator", active: false, browser: false },
    { name: "Microsoft Excel", id: "com.microsoft.Excel", active: true, browser: false }];
  const model = { ...noModels, plan: async () => ({ reply: "Hello." }) };
  async function route(text: string, history: { role: "user" | "assistant"; text: string }[] = []) {
    const names: string[] = [];
    await resolveMasterRequest(text, settings, history, model, undefined, undefined, apps, undefined, undefined, undefined, [], name => names.push(name));
    return names;
  }
  assert.deepEqual(await route("Open the calculator."), ['Read as "Open the calculator"', "A built-in command"]);
  assert.deepEqual(await route("Excel"), ["An app, by its name"]);
  assert.deepEqual(await route("Take me to voice settings"), ["A place in Joint Bob"]);
  assert.deepEqual(await route("Search YouTube for videos about dogs"), ["A built-in command"]);
  assert.deepEqual(await route("Format the header row in Excel"), ["Work inside Microsoft Excel, the app in front"]);
  assert.deepEqual(await route("I love you so much."), ['Read as "I love you so much"', "The planning model, fixture"]);
  assert.deepEqual(await route("Put the top 10 videos about cats in Excel"), ["A search, then a spreadsheet", "The model picks the search words"]);
  assert.deepEqual(await route("Voice.", [{ role: "user", text: "Take me to settings" },
    { role: "assistant", text: "Which settings? Say System Settings, Bob Master settings, or the name of a Joint Bob section." }]),
    ['Read as "Voice"', "An answer to Bob's question", "A place in Joint Bob"]);
});

type Scrolled = Extract<NonNullable<Awaited<ReturnType<typeof resolveMasterRequest>>["steps"]>[number], { kind: "scroll" }>;
test("a scroll goes a page, a bit or slowly, the next words carry it on, and nothing else has a say in it", async () => {
  // The name of an app can hold signs of its own.
  const apps = [{ name: "Letters", id: "com.example.letters", active: true }, { name: "Post & Mail (new)", id: "com.example.post", active: false }, { name: "Home", id: "com.example.home", active: false }];
  const model = { plan: async () => ({ reply: "asked the model" }), rank: noModels.rank };
  // The Mac app tells how the command before scrolled, if it did.
  const after = async (...said: string[]) => {
    let scrolled: Scrolled | undefined, answer: string | undefined;
    for (const text of said) {
      const result = await resolveMasterRequest(text, settings, [], model, undefined, undefined, apps, undefined, undefined, undefined, [], undefined, undefined, { scrolled });
      const step = result.steps?.[0];
      scrolled = step?.kind === "scroll" ? step : undefined;
      answer = scrolled ? [scrolled.target.split(".").at(-1), scrolled.value, scrolled.by, scrolled.limit, scrolled.control].filter(Boolean).join(" ") : result.reply ?? step?.kind;
    }
    return answer;
  };
  const says: [string, ...string[]][] = [
    ["letters down", "Scroll down", "I am only telling you to scroll the page", "Damn it, scroll down", "What the hell, scroll down", "The report is on screen. Scroll it down.", "It's open. Scroll down"],
    ["letters up", "Stop. Scroll up"],
    ["letters down bit", "Scroll down a bit", "scroll a little further down", "No, please scroll a little down", "scroll down a few lines", "[laughs] scroll down a bit", "laugh ]Scroll down a bit"],
    ["letters down steady", "Scroll it down gently so that I can follow it", "I'd like you to slowly scroll down while I read along", "keep scrolling", "Scroll down while I read"],
    ["letters down steady 2", "scroll down very slowly"], ["letters up steady", "keep scrolling up"], ["letters bottom", "Go to the end of the document"], ["letters down list", "scroll the list down"], ["letters top list", "Go to the top of my inbox", "scroll to the top of the list"],
    ["post down", "Scroll down in Post & Mail (new)", "In Post & Mail (new), scroll down", "scroll the Post & Mail (new) window down", "I have a list open in Post & Mail (new). Scroll down",
      "The Post & Mail (new) window is open, scroll down", "The list in Post & Mail (new) is open. Scroll down", "I have Post & Mail (new) open. Scroll down"],
    // Where to scroll to, and what is to be done as well, takes a look at the window.
    ["asked the model", "No more", "no scrolling", "No further", "scroll down faster", "Scroll down to the chapter about boats", "scroll down so that I can see the table", "Scroll down and open the link", "a bit more", "faster", "scroll down the home page"],
    // Whatever else was said stays part of the request.
    ["asked the model", "That is fine, send it and scroll to the top", "The title is wrong. Change it to Boats and scroll down.", "The report is open in Letters, save it and scroll down"],
  ];
  for (const [meant, ...texts] of says) for (const text of texts) assert.equal(await after(text), meant, text);
  const goesOn: [string, ...string[]][] = [
    ["letters down bit", "Scroll down a bit", "A bit more", "A bit more", "a bit more"], ["letters down bit", "Scroll down", "a bit more"], ["letters down bit", "Scroll down slowly", "a bit more"], ["letters up bit", "Scroll down slowly", "up a bit"], ["letters up bit", "scroll up a bit", "more"], ["letters up", "Scroll down", "back up"],
    ["letters down steady", "Scroll down", "Slowly, so I can read"], ["letters down steady 4", "Scroll down slowly", "faster"], ["letters down steady", "scroll down slowly", "faster", "slower"], ["letters down steady 1", "scroll down slowly", "slower", "slower", "slower"],
    ["letters up steady", "Scroll up", "keep scrolling"], ["letters bottom", "Scroll to the bottom", "again"], ["asked the model", "Open Letters", "a bit more"],
    ["letters down bit", "The report is on screen. Scroll it down a bit.", "more"], ["letters down bit", "Scroll down", "go down a bit"], ["asked the model", "Turn the volume up", "go down a bit"],
    ["letters up", "Scroll down slowly", "Stop, go back up"], ["letters up bit", "Scroll down slowly", "Stop. Up a bit"], ["asked the model", "Scroll down slowly", "No more"],
    ["letters down steady 4", "Scroll down slowly", "Scroll down faster"], ["letters down steady 2", "Scroll down slowly", "Can you make it slower?"], ["letters down steady 5", "Scroll down slowly", "a lot faster"],
    ["letters up steady", "Scroll down", "go back up slowly"], ["letters up bit", "Scroll up", "scroll a bit more"], ["letters up", "Scroll up", "go on"], ["asked the model", "Scroll down", "Scroll down in Post & Mail (new)", "Open Letters", "again"],
    ["letters down", "Scroll down", "more", "more", "more", "more", "more"], ["asked the model", "Scroll down in Post & Mail (new)", "more"],
  ];
  for (const [meant, ...said] of goesOn) assert.equal(await after(...said), meant, said.join(" / "));
  // "Stop" asks for nothing more once other words follow it, and a question keeps its first words.
  const heard: string[] = [], listens = { plan: async (_config: unknown, prompt: string) => { heard.push(prompt); return { reply: "Hello." }; }, rank: noModels.rank };
  for (const [said, kept] of [["Stop. Open the letter from Dana", "Open the letter from Dana"], ["Stop, don't send it", "Stop, don't send it"], ["What the hell did Dana write?", "What the hell did Dana write"]] as const) {
    await resolveMasterRequest(said, settings, [], listens, undefined, undefined, apps);
    assert.ok(heard.at(-1)!.includes(JSON.stringify(kept)), said);
  }
  // Work that was stopped waits while the page moves.
  const stopped = await resolveMasterRequest("Scroll down a bit", settings, [{ role: "user", text: "Write a letter to Robin" }], model, undefined, undefined, apps, undefined, undefined, undefined, [], undefined, undefined,
    { unfinished: { request: "Write a letter to Robin", app: "com.example.letters" } });
  assert.deepEqual(stopped.steps, [{ kind: "scroll", target: "com.example.letters", value: "down", by: "bit" }]);
  assert.equal(stopped.aside, true);
});

test("scrolling and a command the person names from the menus of the app in front run without a model", async () => {
  const apps = [{ name: "Safari", id: "com.apple.Safari", active: true, browser: true },
    { name: "Notes", id: "com.apple.Notes", active: false, browser: false }];
  const menu = ["Safari → Settings…", "Safari → Quit Safari", "Safari → Quit and Close All Windows", "File → New Tab", "File → New Tab at End",
    "File → New Private Window", "File → Close Window", "File → Close Window", "File → Close Tab", "File → Close Other Tabs", "File → Print…",
    "Edit → Undo Typing", "Edit → Copy", "Edit → Delete", "Edit → Select All", "Edit → Find → Find…", "Edit → Find → Find Next",
    "View → Show Downloads", "View → Reload Page", "View → Reload Page From Origin", "View → Zoom In", "View → Enter Full Screen",
    "History → Back", "Window → Zoom", "Window → Show Next Tab", "Window → Go To Next Tab Group"];
  const model = { plan: async () => ({ reply: "asked the model" }), rank: noModels.rank };
  async function ask(text: string, scrolled?: Scrolled, listed = true) {
    const names: string[] = [];
    const result = await resolveMasterRequest(text, settings, [], model, undefined, undefined, apps, undefined, undefined, undefined, [],
      name => names.push(name), listed ? menu : undefined, scrolled && { scrolled });
    return { ...result, rule: names.at(-1) };
  }
  const scroll = (value: string, limit?: number, target = "com.apple.Safari") => [{ kind: "scroll", target, value, ...(limit ? { limit } : {}) }];
  for (const text of ["Scroll down.", "Page down", "Can you scroll down please?", "scroll", "Scroll down in Safari"]) assert.deepEqual((await ask(text)).steps, scroll("down"), text);
  assert.deepEqual((await ask("Scroll back up")).steps, scroll("up"));
  assert.deepEqual((await ask("page down twice")).steps, scroll("down", 2));
  assert.deepEqual((await ask("Scroll up three pages")).steps, scroll("up", 3));
  assert.deepEqual((await ask("scroll down a lot")).steps, scroll("down", 3));
  for (const text of ["Scroll to the top", "go back to the top of the page", "scroll all the way up"]) assert.deepEqual((await ask(text)).steps, scroll("top"), text);
  for (const text of ["Go to the bottom of the page", "scroll all the way down"]) assert.deepEqual((await ask(text)).steps, scroll("bottom"), text);
  assert.deepEqual((await ask("Scroll down in Notes")).steps, scroll("down", undefined, "com.apple.Notes"));
  assert.equal((await ask("Scroll down")).rule, "Scrolling in Safari");
  // Words that carry on the scrolling before them.
  for (const text of ["More.", "Again", "keep going"]) assert.deepEqual((await ask(text, { kind: "scroll", target: "com.apple.Safari", value: "up" })).steps, scroll("up"), text);
  assert.equal((await ask("Again")).reply, "asked the model");
  // Scrolling to a place on the page takes reading the page.
  assert.equal((await ask("Scroll down to the comments section")).reply, "asked the model");

  const choose = (control: string) => [{ kind: "menu", target: "com.apple.Safari", control }];
  const commands: [string, string][] = [["New tab", "File → New Tab"], ["Open a new tab, please.", "File → New Tab"], ["Click on new tab", "File → New Tab"],
    ["close this tab", "File → Close Tab"], ["Close the current tab", "File → Close Tab"], ["Zoom in a bit", "View → Zoom In"],
    ["Go back", "History → Back"], ["Reload", "View → Reload Page"], ["Reload the page", "View → Reload Page"],
    ["Press the reload button", "View → Reload Page"], ["Full screen", "View → Enter Full Screen"], ["Next tab", "Window → Show Next Tab"],
    ["Go to the next tab", "Window → Show Next Tab"], ["Select all", "Edit → Select All"], ["copy that", "Edit → Copy"], ["Undo", "Edit → Undo Typing"],
    ["Find", "Edit → Find → Find…"], ["Downloads", "View → Show Downloads"], ["Quit", "Safari → Quit Safari"], ["Delete it", "Edit → Delete"],
    ["new tab in Safari", "File → New Tab"], ["Refresh the page", "View → Reload Page"], ["New tab. Thanks", "File → New Tab"], ["Close this tab, thank you Bob!", "File → Close Tab"]];
  // Safari's built-in flows name the same commands, with the shortcut to fall back on. The Mac reads a title with
  // or without its ellipsis.
  const plain = (title: string) => title.replace(/…$/, "");
  for (const [text, control] of commands) {
    const steps = (await ask(text)).steps as { kind: string; target: string; control: string }[];
    assert.deepEqual(steps.map(({ kind, target, control }) => ({ kind, target, control: plain(control) })), choose(plain(control)), text);
  }
  assert.equal((await ask("New tab")).rule, "A built-in flow: Safari · Open a new tab");
  assert.equal((await ask("Quit")).rule, "A command in the menus of Safari");
  // Two commands are as close as each other, a word that only ends a name, and anything longer than a name go to the model.
  for (const text of ["Close", "window", "page", "in", "New tab and go to YouTube", "What is on this page?"]) {
    assert.equal((await ask(text)).reply, "asked the model", text);
  }
  // A song can be called so, and a text can end so.
  assert.equal((await ask("Play thank you")).reply, "asked the model");
  assert.equal((await ask("Write that I come on Monday. Thanks")).reply, "asked the model");
  // The built-in commands come first, and without the menus nothing is guessed.
  assert.deepEqual((await ask("Open Notes")).steps, [{ kind: "open", target: "Notes" }]);
  // "Settings" with an app in front is that app's own. With no app in front Bob asks which.
  assert.deepEqual((await ask("Open settings")).steps?.map(step => step.kind), ["menu"]);
  assert.match((await resolveMasterRequest("Open settings", settings, [], model)).reply!, /^Which settings\?/);
  assert.equal((await ask("Quit", undefined, false)).reply, "asked the model");
  // A model cannot issue either action itself.
  for (const step of [choose("File → Print…")[0], scroll("down")[0]]) {
    await assert.rejects(resolveMasterRequest("Do the thing", settings, [], { ...noModels, plan: async () => ({ steps: [step] }) }), /supported action/);
  }
  assert.equal(masterStepsSchema.safeParse(choose("File → New Tab")).success, true);
  assert.equal(masterStepsSchema.safeParse([{ kind: "scroll", target: "com.apple.Safari", value: "sideways" }]).success, false);
});
