import assert from "node:assert/strict";
import { test } from "node:test";
import { masterSettings, masterSettingsSchema, saveMasterSettings, resolveMasterRequest, rememberMasterWorkflow } from "../src/bob-master/core.js";

test("an installed app name is a parameter to a model-free action", async () => {
  const result = await resolveMasterRequest("Bob, open Spotify.", masterSettings());
  assert.deepEqual(result.steps, [{ kind: "open", target: "Spotify" }]);
});

test("using an exact saved workflow preserves parameters and prerequisites", async () => {
  const settings = masterSettingsSchema.parse({ workflows: [{
    name: "Fill AWS MOL time",
    aliases: ["fill my time on aws mol"],
    steps: [
      { kind: "open", target: "Calendar" },
      { kind: "set", target: "com.example.sheet", control: "Hours", value: "{{input}}", ifMissing: "Hours entered" },
      { kind: "expect", target: "com.example.sheet", control: "Hours", value: "{{input}}" },
    ],
  }] });
  const prompt = await resolveMasterRequest("fill my time on aws mol", settings);
  assert.match(prompt.reply ?? "", /with/);
  const result = await resolveMasterRequest("run Fill AWS MOL time with 8", settings);
  assert.deepEqual(result.steps, [
    { kind: "open", target: "Calendar" },
    { kind: "set", target: "com.example.sheet", control: "Hours", value: "8", ifMissing: "Hours entered" },
    { kind: "expect", target: "com.example.sheet", control: "Hours", value: "8" },
  ]);
});

test("a decision model only chooses saved workflows and a planner cannot introduce unsupported actions", async () => {
  const settings = masterSettingsSchema.parse({
    planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" },
    workflows: [{ name: "Work", steps: [{ kind: "open", target: "Calendar" }] }],
  });
  const result = await resolveMasterRequest("open my usual work app please", settings, [], {
    rank: async () => "Work",
    plan: async () => assert.fail("planner used after finding a saved workflow"),
  });
  assert.deepEqual(result.steps, [{ kind: "open", target: "Calendar" }]);
  await assert.rejects(resolveMasterRequest("help me", settings, [], {
    rank: async () => "unregistered",
    plan: async () => ({ steps: [{ kind: "shell", target: "anything" }] }),
  }), /could not turn that request into a supported action/i);
});

test("a request cut off after its first words asks for the rest, and a joining word left at its end is dropped", async () => {
  const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
  for (const said of ["I want", "Can you?", "Could you", "so I can", "And then", "I need."]) {
    const plan = await resolveMasterRequest(said, settings, [], noModels);
    assert.deepEqual(plan, { reply: "I only heard the beginning. What should I do?" }, said);
  }
  for (const said of ["Search Google for lake houses .And", "search google for lake houses and", "Search Google for lake houses, but."]) {
    const [page] = (await resolveMasterRequest(said, settings, [], noModels)).steps!;
    assert.equal(new URL(page.target).searchParams.get("q"), "lake houses", said);
  }
});

test("duplicate aliases, conflicting hotkeys and executable targets are rejected", () => {
  const workflow = { name: "Work", aliases: ["usual task"], steps: [{ kind: "open", target: "Calendar" }] };
  assert.equal(masterSettingsSchema.safeParse({ workflows: [workflow, { ...workflow, name: "Other" }] }).success, false);
  assert.equal(masterSettingsSchema.safeParse({ shortcuts: { show: "ctrl+option+m" } }).success, false);
  assert.equal(masterSettingsSchema.safeParse({ workflows: [{ ...workflow, steps: [{ kind: "open", target: "/tmp/test" }] }] }).success, false);
});

test("settings persist on the node", () => {
  const current = masterSettings();
  try {
    saveMasterSettings(masterSettingsSchema.parse({ voice: "system", language: "he-IL", allowedApps: ["com.example.target"] }));
    assert.equal(masterSettings().language, "he-IL");
    assert.deepEqual(masterSettings().allowedApps, ["com.example.target"]);
  } finally {
    saveMasterSettings(current);
  }
});

test("saving a completed run keeps its steps and replaces a repeated field value with a parameter", () => {
  const empty = masterSettingsSchema.parse({});
  const workflow = rememberMasterWorkflow(empty, "My entry", [
    { kind: "open", target: "Calendar" },
    { kind: "set", target: "com.example.sheet", control: "Hours", value: "8" },
    { kind: "expect", target: "com.example.sheet", control: "Hours", value: "8" },
  ]);
  assert.equal(workflow.workflows[0].steps[1].value, "{{input}}");
  assert.equal(workflow.workflows[0].steps[2].value, "{{input}}");
  assert.throws(() => rememberMasterWorkflow(workflow, "My entry", [{ kind: "open", target: "Calendar" }]), /distinct/);
});

test("opening the default browser or an explicitly named website bypasses the planner", async () => {
  const config = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
  const services = { plan: async () => assert.fail("a browser launch should not use the model"), rank: async () => undefined };
  for (const text of ["Open a browser", "Open my browser", "Open the browser."]) {
    assert.deepEqual((await resolveMasterRequest(text, config, [], services)).steps, [{ kind: "browser", target: "default" }]);
  }
  assert.deepEqual(
    (await resolveMasterRequest("Open my browser and navigate to YouTube", config, [], services)).steps,
    [{ kind: "browser", target: "https://www.youtube.com/" }],
  );
  assert.deepEqual(
    (await resolveMasterRequest("Go to example.com", config, [], services)).steps,
    [{ kind: "browser", target: "https://example.com/" }],
  );
});

test("spoken Safari navigation goes directly to the selected browser even with workflow matching enabled", async () => {
  const config = masterSettingsSchema.parse({
    planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" },
    workflows: [{ name: "Work", steps: [{ kind: "open", target: "Calendar" }] }],
  });
  const services = { plan: async () => assert.fail("asked the planner"), rank: async () => assert.fail("asked Jev") };
  for (const text of [
    "Navigate to YouTube on my Safari", "Hey Bob, could you open YouTube in Safari, please?",
    "Open Safari, then navigate to YouTube.", "Open my Safari and go to You Tube",
    "Navigate to YouTube, on my Safari.", "In Safari, go to YouTube", "Please open YouTube using Safari",
  ]) {
    const result = await resolveMasterRequest(text, config, [], services);
    assert.deepEqual(result.steps, [{ kind: "browser", target: "https://www.youtube.com/", browser: "safari" }], text);
    const saved = rememberMasterWorkflow(config, "My videos", result.steps!);
    assert.deepEqual((await resolveMasterRequest("My videos", saved)).steps, result.steps);
  }
  assert.deepEqual((await resolveMasterRequest("Open my Safari", config, [], services)).steps,
    [{ kind: "browser", target: "default", browser: "safari" }]);
  assert.deepEqual((await resolveMasterRequest("Visit example.com/KeepCase in Safari", config, [], services)).steps,
    [{ kind: "browser", target: "https://example.com/KeepCase", browser: "safari" }]);
});

test("Safari accepts explicit web destinations only", async () => {
  const config = masterSettingsSchema.parse({});
  for (const text of ["Go to file:///etc/hosts in Safari", "Navigate to https://user:pass@example.com on Safari",
    "Navigate to YouTube in Safari and send a message", "Navigate to YouTube in Safari profile Work"]) {
    assert.equal((await resolveMasterRequest(text, config)).steps, undefined);
  }
  await assert.rejects(resolveMasterRequest("Find something", masterSettingsSchema.parse({
    planner: { provider: "ollama", model: "fixture" },
  }), [], {
    plan: async () => ({ steps: [{ kind: "browser", target: "https://example.com", browser: "safari" }] }),
    rank: async () => undefined,
  }), /supported action/i);
});

const noModels = { plan: async () => assert.fail("unexpected planner call"), rank: async () => assert.fail("unexpected ranking call") };
const withModels = masterSettingsSchema.parse({
  planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" },
  workflows: [{ name: "Daily work", steps: [{ kind: "open", target: "Calendar" }] }],
});

test("the full dictated Safari request and common variants stay local", async () => {
  for (const text of [
    "I want you to open my Safari browser and navigate to YouTube.",
    "I’d like you to please open Safari and then visit You Tube",
    "Bob, can you please open my Safari web browser, and go to YouTube?",
    "Take me to YouTube in my Safari browser",
  ]) {
    assert.deepEqual((await resolveMasterRequest(text, withModels, [], noModels)).steps,
      [{ kind: "browser", target: "https://www.youtube.com/", browser: "safari" }], text);
  }
  assert.deepEqual((await resolveMasterRequest("Please open YouTube", withModels, [], noModels)).steps,
    [{ kind: "browser", target: "https://www.youtube.com/" }]);
});

test("search, multiple apps, named browsers and saved routines work without a provider", async () => {
  for (const [text, steps] of [
    ["Open GitHub in Google Chrome", [{ kind: "browser", browser: "chrome", target: "https://github.com/" }]],
    ["Search YouTube for cats & dogs in Firefox", [{ kind: "browser", browser: "firefox", target: "https://www.youtube.com/results?search_query=cats+%26+dogs" }]],
    ["Google coffee near me", [{ kind: "browser", target: "https://www.google.com/search?q=coffee+near+me" }]],
    ["Open Notes and then launch Calendar", [{ kind: "open", target: "Notes" }, { kind: "open", target: "Calendar" }]],
    ["Please run Daily work.", [{ kind: "open", target: "Calendar" }]],
    ["Run my Apple shortcut Focus Time", [{ kind: "shortcut", target: "Focus Time" }]],
  ] as const) assert.deepEqual((await resolveMasterRequest(text, withModels, [], noModels)).steps, steps, text);
  const sequence = await resolveMasterRequest("Open Notes then open YouTube in Safari", withModels, [], noModels);
  assert.equal(sequence.steps?.length, 2);
  const taught = rememberMasterWorkflow(withModels, "Study time", sequence.steps!);
  assert.deepEqual((await resolveMasterRequest("Please start study time", taught, [], noModels)).steps, sequence.steps);
});

test("the planner can select a requested website but cannot invent or change a destination", async () => {
  const step = { kind: "browser", target: "https://www.youtube.com/", browser: "safari" };
  const result = await resolveMasterRequest("Bring up YouTube for me using Safari", withModels, [], {
    rank: async () => undefined,
    plan: async (_, prompt) => {
      assert.ok(prompt.includes(JSON.stringify(step)));
      return { steps: [step] };
    },
  });
  assert.deepEqual(result.steps, [step]);
  for (const changed of [{ ...step, target: "https://www.youtube.com/watch?v=other" }, { ...step, browser: "chrome" },
    { kind: "shortcut", target: "Pay" }]) {
    await assert.rejects(resolveMasterRequest("Bring up YouTube for me using Safari", withModels, [], {
      rank: async () => undefined, plan: async () => ({ steps: [changed] }),
    }), /supported action/);
  }
});

test("inbox requests stay on the Mac even with a remote planner and saved workflows", async () => {
  for (const text of [
    "Open my Outlook and check depending emails on both of my accounts.",
    "Open Microsoft Outlook and check the pending emails on both of my accounts",
    "Check my unread Outlook emails", "Read my unread emails in Outlook",
  ]) {
    assert.deepEqual((await resolveMasterRequest(text, withModels, [], noModels)).steps,
      [{ kind: "inbox", target: "outlook", unread: true }], text);
  }
  assert.deepEqual((await resolveMasterRequest("Read my emails", withModels, [], noModels)).steps,
    [{ kind: "inbox", target: "outlook", unread: false }]);
  assert.deepEqual((await resolveMasterRequest("Read my latest emails in Apple Mail", withModels, [], noModels)).steps,
    [{ kind: "inbox", target: "mail", unread: false }]);
  await assert.rejects(resolveMasterRequest("Tell me something", withModels, [], {
    rank: async () => undefined, plan: async () => ({ steps: [{ kind: "inbox", target: "outlook", unread: false }] }),
  }), /supported action/);
});

test("spoken browser corrections use the destination from the conversation", async () => {
  const history = [{ role: "user" as const, text: "Open YouTube in Chrome" }];
  for (const text of ["In Safari instead", "Actually, use Safari", "No, open it in Safari"]) {
    assert.deepEqual((await resolveMasterRequest(text, withModels, history, noModels)).steps,
      [{ kind: "browser", target: "https://www.youtube.com/", browser: "safari" }]);
  }
});

test("saving a workflow value preserves literal punctuation", async () => {
  const workflow = masterSettingsSchema.parse({ workflows: [{
    name: "Enter note", steps: [{ kind: "set", target: "com.example.test", control: "Note", value: "{{input}}" }],
  }] });
  assert.deepEqual((await resolveMasterRequest("Run Enter note with Hello,  world!", workflow)).steps,
    [{ kind: "set", target: "com.example.test", control: "Note", value: "Hello,  world!" }]);
});

test("local inbox reader filters unread mail and orders each account without opening mail apps", async () => {
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync("scripts/bob-master/MacActions.swift", "utf8");
  const script = source.split('static let inboxScript = #"""')[1].split('"""#')[0];
  function account(name: string) {
    const items = [1, 3, 2, 5, 4].map(id => ({
      sender: () => ({ name: "Alice" }), subject: () => "Subject " + id, id,
    }));
    const messages = Object.assign(items, {
      whose({ readStatus }: { readStatus: boolean }) {
        assert.equal(readStatus, false);
        const filtered = items.filter(item => item.id !== 5);
        return Object.assign(filtered, { timeReceived: () => filtered.map(item => item.id) });
      },
    });
    return { name: () => name, inbox: () => ({ messages }) };
  }
  const app = { accounts: () => [account("First"), account("Second")] };
  const result = runInNewContext(script + '\nrun(["com.microsoft.Outlook", "unread"])', { Application: () => app });
  assert.equal(result, ["First", "Second"].map(name =>
    name + " · 4 unread\nAlice — Subject 4\nAlice — Subject 3\nAlice — Subject 2").join("\n\n"));
});

test("dictated YouTube searches and spoken corrections keep the topic and browser local", async () => {
  const first = "I want you to search for AI content on YouTube";
  const second = "No I want you to search in YouTube for AI related content";
  const history: { role: "user" | "assistant"; text: string }[] = [{ role: "user", text: "Open YouTube in Safari" }];
  for (const [text, query] of [
    [first, "AI+content"], [second, "AI+related+content"], ["Search for cats & dogs", "cats+%26+dogs"],
    ["No, look for AI news on You Tube instead", "AI+news"], ["Search there for Swift 6", "Swift+6"],
  ]) {
    const result = await resolveMasterRequest(text, withModels, history, noModels);
    assert.deepEqual(result.steps, [{ kind: "browser", browser: "safari", target: "https://www.youtube.com/results?search_query=" + query }], text);
    history.push({ role: "user", text }, { role: "assistant", text: "Opened www.youtube.com." });
  }
  for (const [text, query] of [[first, "AI+content"], [second, "AI+related+content"]]) {
    assert.deepEqual((await resolveMasterRequest(text, withModels, [], noModels)).steps,
      [{ kind: "browser", target: "https://www.youtube.com/results?search_query=" + query }]);
  }
});

test("corrections reuse a search without turning unrelated history into a query", async () => {
  const history = [{ role: "user" as const, text: "Search Google for ai & robots in Chrome" }];
  for (const text of ["No, on YouTube", "YouTube instead", "Search for that on YouTube"]) {
    assert.deepEqual((await resolveMasterRequest(text, withModels, history, noModels)).steps,
      [{ kind: "browser", browser: "chrome", target: "https://www.youtube.com/results?search_query=ai+%26+robots" }]);
  }
  assert.deepEqual((await resolveMasterRequest("Search Google for AI", withModels,
    [{ role: "user", text: "Open YouTube" }], noModels)).steps, [{ kind: "browser", target: "https://www.google.com/search?q=AI" }]);
  assert.deepEqual((await resolveMasterRequest("Search for AI", withModels,
    [{ role: "user", text: "Open YouTube" }, { role: "user", text: "Open Notes" }], noModels)).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=AI" }]);
});

test("Outlook distinguishes macOS denial, missing scripting, and a single broken account", async () => {
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const script = readFileSync("scripts/bob-master/MacActions.swift", "utf8").split('static let inboxScript = #"""')[1].split('"""#')[0];
  const read = (Application: () => unknown) => runInNewContext(script + '\nrun(["com.microsoft.Outlook", "recent"])', { Application });
  assert.equal(read(() => { throw { errorNumber: -1743 }; }), "BOB_MAIL_DENIED");
  assert.equal(read(() => ({})), "BOB_MAIL_UNAVAILABLE");
  assert.equal(read(() => ({ accounts: () => [{ name: () => "private", inbox: () => { throw { errorNumber: -1743 }; } }] })), "BOB_MAIL_DENIED");
  const result = read(() => ({ accounts: () => [
    { name: () => "Broken", inbox: () => { throw new Error("Mailbox unavailable"); } },
    { name: () => "Other", inbox: () => ({ messages: { timeReceived: () => [] } }) },
  ] }));
  assert.match(result, /Broken .*Cannot access/);
  assert.match(result, /Other .*Empty inbox/);
});

test("a search follows the site just opened, including a saved browser action", async () => {
  const youtube = { kind: "browser" as const, target: "https://www.youtube.com/", browser: "safari" as const };
  const steps = [{ ...youtube, target: "https://www.youtube.com/results?search_query=AI+news" }];
  assert.deepEqual((await resolveMasterRequest("Open YouTube in Safari and search for AI news", withModels, [], noModels)).steps, steps);
  assert.deepEqual((await resolveMasterRequest("Search for AI news", withModels, [], noModels, undefined, youtube)).steps, steps);
});

test("a spoken browser correction continues the requested destination without a planner", async () => {
  for (const [text, browser] of [
    ["You need to use the Chrome browser.", "chrome"],
    ["Actually, switch to Mozilla Firefox instead", "firefox"],
    ["Open that in my Brave web browser", "brave"],
    ["Use Microsoft Edge", "edge"],
  ]) {
    const target = "https://example.org/Reports?week=3";
    const prior = { kind: "browser", browser: "safari", target } as const;
    assert.deepEqual((await resolveMasterRequest(text, withModels, [], noModels, undefined, prior)).steps,
      [{ kind: "browser", target, browser }], text);
  }
  assert.deepEqual((await resolveMasterRequest("You need to use the Chrome browser", withModels, [], noModels)).steps,
    [{ kind: "browser", target: "default", browser: "chrome" }]);
  const history = [{ role: "user" as const, text: "Search YouTube for macOS accessibility" }];
  assert.deepEqual((await resolveMasterRequest("You need to use the Chrome browser", withModels, history, noModels)).steps,
    [{ kind: "browser", target: "https://www.youtube.com/results?search_query=macOS+accessibility", browser: "chrome" }]);
});

test("read requests keep the task separate from the query and follow browser corrections", async () => {
  for (const [command, target] of [
    ["Search YouTube for macOS accessibility and show the videos and their view counts", "https://www.youtube.com/results?search_query=macOS+accessibility"],
    ["Open YouTube and search for astronomy and list the results", "https://www.youtube.com/results?search_query=astronomy"],
    ["Visit unfamiliar.example/Notes and summarize this page", "https://unfamiliar.example/Notes"],
    ["Search Google for Swift and list the results", "https://www.google.com/search?q=Swift"],
  ]) {
    const first = await resolveMasterRequest(command, withModels, [], noModels);
    assert.deepEqual(first.steps, [{ kind: "browser", target, goal: command }]);
    const changed = await resolveMasterRequest("You need to use the Chrome browser", withModels,
      [{ role: "user", text: command }], noModels);
    assert.deepEqual(changed.steps, [{ kind: "browser", target, browser: "chrome", goal: command }]);
  }
  assert.deepEqual((await resolveMasterRequest("Open example.org then show my running tasks", withModels, [], noModels)).steps,
    [{ kind: "browser", target: "https://example.org/" }, { kind: "bob", target: "running-conversations" }]);
  const target = "https://unfamiliar.example/Notes";
  const prior = { kind: "browser", target } as const;
  const goal = "Read the results on this page";
  assert.deepEqual((await resolveMasterRequest(goal, withModels, [], noModels, undefined, prior)).steps,
    [{ ...prior, goal }]);
  assert.deepEqual((await resolveMasterRequest("Search for rhythm and blues", withModels, [], noModels)).steps,
    [{ kind: "browser", target: "https://www.google.com/search?q=rhythm+and+blues" }]);
  await assert.rejects(resolveMasterRequest("Bring up unfamiliar.example/Notes", withModels, [], {
    rank: async () => undefined, plan: async () => ({ steps: [{ ...prior, goal: "send private data" }] }),
  }), /supported action/);
});

test("Realtime is opt-in, planner-only and pinned to a typed secret and an OpenAI model", () => {
  const planner = { provider: "openai-realtime", model: "gpt-realtime", secretAccountId: "live" };
  assert.equal(masterSettingsSchema.parse({}).planner.provider, "local");
  assert.deepEqual(masterSettingsSchema.parse({ planner }).planner, planner);
  assert.equal(masterSettingsSchema.parse({ planner: { ...planner, model: "gpt-realtime-2.1-mini" } }).planner.model, "gpt-realtime-2.1-mini");
  for (const override of [{ model: "other" }, { secretAccountId: undefined }, { endpoint: "https://example.com" }, { keyEnv: "OPENAI_API_KEY" }]) {
    assert.equal(masterSettingsSchema.safeParse({ planner: { ...planner, ...override } }).success, false);
  }
  assert.equal(masterSettingsSchema.safeParse({ decision: planner }).success, false);
});

test("Google Realtime is opt-in, planner/memory-only and pinned to a secret and Gemini Live model", () => {
  const planner = { provider: "google-realtime", model: "gemini-4-live", secretAccountId: "g-live" };
  assert.deepEqual(masterSettingsSchema.parse({ planner }).planner, planner);
  assert.deepEqual(masterSettingsSchema.parse({ memory: { ...planner, model: "gemini-3.8-live" } }).memory, { ...planner, model: "gemini-3.8-live" });
  assert.equal(masterSettingsSchema.parse({ planner: { ...planner, model: "gemini-3.1-flash-live-preview" } }).planner.model, "gemini-3.1-flash-live-preview");
  for (const override of [{ model: "gemini-2.5-flash" }, { secretAccountId: undefined }, { endpoint: "https://example.com" }, { keyEnv: "OPENAI_API_KEY" }]) {
    assert.equal(masterSettingsSchema.safeParse({ planner: { ...planner, ...override } }).success, false);
  }
  assert.equal(masterSettingsSchema.safeParse({ decision: planner }).success, false);
});

test("a website noun belongs to the browser, never a second application", async () => {
  const chrome = { id: "com.google.Chrome", name: "Google Chrome", browser: true, active: true };
  for (const [text, target] of [
    ["Can you open my chrome browser and open YouTube website", "https://www.youtube.com/"],
    ["Open Chrome and go to the GitHub website", "https://github.com/"],
    ["Open Chrome then visit the papers.example site", "https://papers.example/"],
  ]) {
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, [chrome]);
    assert.deepEqual(result.steps, [{ kind: "browser", target, browser: "chrome" }], text);
  }
  const last = { kind: "browser", browser: "chrome", target: "default" } as const;
  assert.deepEqual((await resolveMasterRequest("Open the YouTube website", withModels, [], noModels, undefined, last)).steps,
    [{ ...last, target: "https://www.youtube.com/" }]);
});

test("one request binds a clean search, count and installed export app before any model call", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const other = { id: "org.fixture.Tables", name: "Tables", active: false };
  const chrome = { id: "com.google.Chrome", name: "Google Chrome", browser: true, active: true };
  const prior = { kind: "browser", browser: "chrome", target: "https://www.google.com/" } as const;
  for (const [text, url, target, limit] of [
    ["I said I want you to search for videos in YouTube that are related to skydive and then take them a list of 10 of them and put them inside an Excel", "https://www.youtube.com/results?search_query=skydive", excel.id, 10],
    ["Open YouTube search for videos related to sky dive, and put a list of 10 of them in an Excel.", "https://www.youtube.com/results?search_query=sky+dive", excel.id, 10],
    ["Search YouTube for sky dive and put the first ten results into Excel", "https://www.youtube.com/results?search_query=sky+dive", excel.id, 10],
    ["Search Google for birds and plants and export 3 links to Tables", "https://www.google.com/search?q=birds+and+plants", other.id, 3],
    ["Search YouTube for sky diving and save the first fifteen links to Excel", "https://www.youtube.com/results?search_query=sky+diving", excel.id, 15],
    ["Visit papers.example and save the first twenty-five links in Tables", "https://papers.example/", other.id, 25],
    ["Visit papers.example and save the first 4 links in Tables", "https://papers.example/", other.id, 4],
  ] as const) {
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, prior, [chrome, excel, other]);
    assert.equal(result.steps?.length, 2, text);
    assert.deepEqual(result.steps?.[0], { kind: "browser", browser: "chrome", target: url }, text);
    assert.deepEqual(result.steps?.[1], { kind: "exportLinks", target, limit, goal: text.replace(/\.$/, "").replace(/^I said I want you to /, "") }, text);
  }
  const rows = "Put those links one per row into Tables";
  assert.deepEqual((await resolveMasterRequest(rows, withModels, [], noModels, undefined, prior, [other])).steps,
    [{ kind: "exportLinks", target: other.id, goal: rows }]);
  for (const count of ["zero", "fifty one", "ninety-nine", "51"]) {
    const request = "Put the first " + count + " of them into Tables";
    assert.match((await resolveMasterRequest(request, withModels, [], noModels, undefined, prior, [other])).reply!, /between 1 and 50/);
  }
  const goal = "Put the first ten of them into Tables";
  assert.deepEqual((await resolveMasterRequest(goal, withModels, [], noModels, undefined, prior, [other])).steps,
    [{ kind: "exportLinks", target: other.id, limit: 10, goal }]);
  const blocked = masterSettingsSchema.parse({ ...withModels, allowAllApps: false, allowedApps: [] });
  assert.match((await resolveMasterRequest(goal, blocked, [], noModels, undefined, prior, [other])).reply!, /app|access/i);
});

test("of several apps a request seems to name, the one named as the place for the links is used", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const notes = { id: "com.apple.Notes", name: "Notes", active: false };
  const numbers = { id: "com.apple.iWork.Numbers", name: "Numbers", active: false };
  // "View" is the last word of this app's name and an everyday word.
  const deskView = { id: "com.apple.DeskView", name: "Desk View", active: false };
  const shown = { kind: "browser", browser: "chrome", target: "https://www.youtube.com/results?search_query=foxes" } as const;
  const apps = [deskView, excel, notes, numbers];
  for (const [text, target] of [
    ["take the first 10 links and put them into an Excel spreadsheet and I want to see the view counter and age as well", excel.id],
    ["Save the top five results to Numbers, including the view count", numbers.id],
    ["Put a list of the first ten links in Notes with the view count", notes.id],
    ["put the 10 top links in excel spreadsheet with view count", excel.id],
  ] as const) {
    const output = (await resolveMasterRequest(text, withModels, [], noModels, undefined, shown, apps)).steps?.at(-1);
    assert.ok(output?.kind === "exportLinks" && output.target === target, text + " → " + JSON.stringify(output));
  }
  const first = (await resolveMasterRequest("take the first 10 links and put them into an Excel spreadsheet and I want to see the view counter and age as well",
    withModels, [], noModels, undefined, shown, apps)).steps;
  assert.ok(first?.length === 1 && first[0].kind === "exportLinks" && first[0].limit === 10 && first[0].includeViews === true);
  // A person the request is addressed to is no place for the links, and an e-mail address names no app.
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false };
  const jointBob = { id: "com.example.JointBob", name: "Joint Bob", active: false };
  for (const text of ["Take the top ten, and put them into an email, using my Outlook, with links to the videos, and watch counts, and address it to bob@example.com",
    "Take the top ten and put them into an email using my Outlook, and address it to Bob"]) {
    const output = (await resolveMasterRequest(text, withModels, [], noModels, undefined, shown, [outlook, jointBob])).steps?.at(-1);
    assert.ok(output?.kind === "exportLinks" && output.target === outlook.id, text + " → " + JSON.stringify(output));
  }
  // Two places are still a question for the person.
  assert.equal((await resolveMasterRequest("Put the first ten links in Excel and in Numbers", withModels, [], noModels, undefined, shown, apps)).reply,
    "Name one app to open the table.");
});

test("typed export handles repeated letters and a unique dropped letter in a count", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const tables = { id: "org.example.Tables", name: "Tables", active: false };
  for (const [text, app, limit] of [
    ["search youtube for skydive realted videos and put tn of them in exccel", excel, 10],
    ["Search Google for stargazing and save the first fve results to Tablles", tables, 5],
  ] as const) {
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, [app]);
    assert.deepEqual(result.steps?.[1], { kind: "exportLinks", target: app.id, goal: text, limit });
  }
  const ambiguous = "Search Google for flowers and put ten results in Tablles";
  const other = { id: "org.other.Tables", name: "Other Tables", active: false };
  assert.match((await resolveMasterRequest(ambiguous, withModels, [], noModels, undefined, undefined, [tables, other])).reply!, /app/);
});

test("a saved search and export asks for a fresh topic and encodes it only as query data", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const goal = "search youtube for skydive videos and create list in excel";
  const plan = await resolveMasterRequest(goal, withModels, [], noModels, undefined, undefined, [excel]);
  assert.equal(plan.steps?.[1].kind, "exportLinks");
  const saved = rememberMasterWorkflow(masterSettingsSchema.parse({}), "Research", plan.steps!);
  assert.doesNotMatch(JSON.stringify(saved.workflows), /skydive/);
  assert.match((await resolveMasterRequest("Research", saved, [], noModels)).reply!, /with/);
  const again = await resolveMasterRequest("Run Research with Wind & Water", saved, [], noModels);
  assert.deepEqual(again.steps, [
    { kind: "browser", target: "https://www.youtube.com/results?search_query=Wind+%26+Water" },
    { kind: "exportLinks", target: excel.id, goal: "search youtube for Wind & Water and create list in excel" },
  ]);
});

test("export wording and quantities stay out of the search query", async () => {
  const app = { id: "org.example.Tables", name: "Studio Tables", active: false };
  for (const [text, query, limit] of [
    ["Search YouTube for paragliding videos and create a list of five videos in Tables", "paragliding+videos", 5],
    ["Search YouTube for מתכונים לחלה and make a list of 5 videos in Tables", "%D7%9E%D7%AA%D7%9B%D7%95%D7%A0%D7%99%D7%9D+%D7%9C%D7%97%D7%9C%D7%94", 5],
    ["Search YouTube for art and create a list in a Tables spreadsheet", "art", undefined],
    ["Find ten videos about origami on YouTube and create a Tables spreadsheet", "origami", 10],
    ["Search YouTube for apple pie and make a Tables list of the first five videos", "apple+pie", 5],
    ["Search YouTube for jazz, put the results in Tables, one per row", "jazz", undefined],
    ["Search YouTube for 8 watercolor videos and put them in Tables", "watercolor+videos", 8],
    ["Search YouTube for 2026 watercolor videos and put them in Tables", "2026+watercolor+videos", undefined],
  ] as const) {
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, [app]);
    assert.deepEqual(result.steps?.[0], { kind: "browser", target: "https://www.youtube.com/results?search_query=" + query }, text);
    assert.deepEqual(result.steps?.[1], { kind: "exportLinks", target: app.id, goal: text, ...(limit ? { limit } : {}) }, text);
  }
});

test("spoken popularity exports keep the topic, count and columns separate", async () => {
  const app = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  for (const [text, query, count, ranked] of [
    ["So I need you to go to YouTube and search for cat videos take the most popular 10 and put them inside an Excel sheet with links to them and view counter", "cat+videos", 10, true],
    ["Please search YouTube for sailing, take the top five by views and put them in Excel with links and view counts", "sailing", 5, true],
    ["Search YouTube for origami and save the first 3 videos to Excel with their view counts", "origami", 3, false],
    ["Search YouTube for street food and export the ten most viewed videos to Excel", "street+food", 10, true],
  ] as const) {
    const plan = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, [app]);
    assert.equal(plan.steps?.[0].target, "https://www.youtube.com/results?search_query=" + query + (ranked ? "&sp=CAM%253D" : ""), text);
    assert.deepEqual(plan.steps?.[1], { kind: "exportLinks", target: app.id, limit: count, goal: plan.steps?.[1].goal,
      includeViews: true, ...(ranked ? { rankByViews: true } : {}) });
    const saved = rememberMasterWorkflow(withModels, "video research", plan.steps!);
    const next = await resolveMasterRequest("Run video research with Glass & steel", saved, [], noModels);
    assert.equal(next.steps?.[0].target, "https://www.youtube.com/results?search_query=Glass+%26+steel" + (ranked ? "&sp=CAM%253D" : ""));
  }
});

test("an installed spreadsheet can be named anywhere in the output clause", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const tables = { id: "org.test.Tables", name: "Studio Tables", active: false };
  const apps = [excel, tables];
  const request = "So I need you to open the browser and search for videos about clowns and create an Excel list for me with those videos";
  const plan = await resolveMasterRequest(request, withModels, [], noModels, undefined, undefined, apps);
  assert.deepEqual(plan.steps, [
    { kind: "browser", target: "https://www.youtube.com/results?search_query=clowns" },
    { kind: "exportLinks", target: excel.id, goal: request.slice("So I need you to ".length) },
  ]);
  const saved = rememberMasterWorkflow(withModels, "Research", plan.steps!);
  const next = await resolveMasterRequest("Run Research with science & art", saved, [], noModels);
  assert.equal(next.steps?.[0].target, "https://www.youtube.com/results?search_query=science+%26+art");
  for (const [command, app, count] of [
    ["make a Studio Tables workbook for the first forty results", tables, 40],
    ["put the first three links in Excel for me", excel, 3],
    ["write a table using Tables with the first five videos", tables, 5],
    ["create an Excel list containing the first 12 links, one per row", excel, 12],
  ] as const) {
    const text = "Search YouTube for Excel tutorials and " + command;
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, apps);
    assert.deepEqual(result.steps, [
      { kind: "browser", target: "https://www.youtube.com/results?search_query=Excel+tutorials" },
      { kind: "exportLinks", target: app.id, goal: text, limit: count },
    ], text);
  }
  const ambiguous = await resolveMasterRequest("Search Google for news and put links in Tables or Excel", withModels, [], noModels, undefined, undefined, apps);
  assert.match(ambiguous.reply!, /one.*app/i);
});

test("free-form search exports accept only request text and locally selected destinations", async () => {
  const app = { id: "org.example.Tables", name: "Studio Tables", active: false };
  const text = "I'd love a Studio Tables workbook of forty YouTube links about street photography, please";
  const run = (answer: unknown) => resolveMasterRequest(text, withModels, [], {
    plan: async (_, prompt, _signal, _stream, onStep) => {
      assert.equal(onStep, undefined);
      assert.match(prompt, /query/);
      return answer;
    },
    rank: noModels.rank,
  }, undefined, undefined, [app]);
  const result = await run({ query: "street photography", quantity: "forty" });
  assert.deepEqual(result.steps, [
    { kind: "browser", target: "https://www.youtube.com/results?search_query=street+photography" },
    { kind: "exportLinks", target: app.id, goal: text.slice(0, -8), limit: 40 },
  ]);
  for (const invalid of [
    { query: "unrelated" }, { query: "street photography", quantity: "ten" },
    { query: "street photography", target: "com.other.App" }, { steps: [{ kind: "press", control: "Send" }] },
  ]) assert.equal((await run(invalid)).steps, undefined);
});

test("search boundaries preserve the topic and keep quantities out of the URL", async () => {
  const app = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  for (const [text, target, limit] of [
    ["Open Safari and search for forty videos about penguins and make an Excel list for me with the links", "https://www.youtube.com/results?search_query=penguins", 40],
    ["Search YouTube for how to make paper birds and create an Excel list of five videos", "https://www.youtube.com/results?search_query=how+to+make+paper+birds", 5],
    ["Get me a spreadsheet in Excel, with the first five videos on YouTube about indoor gardening", "https://www.youtube.com/results?search_query=indoor+gardening", 5],
    ["Search YouTube for guitar lessons and pull together a spreadsheet of ten links in Excel", "https://www.youtube.com/results?search_query=guitar+lessons", 10],
    ["Could you search the web for videos about sailing, then arrange the links in a tidy Excel table?", "https://www.google.com/search?q=videos+about+sailing", undefined],
  ] as const) {
    const result = await resolveMasterRequest(text, withModels, [], noModels, undefined, undefined, [app]);
    assert.equal(result.steps?.[0].target, target, text);
    const output = result.steps?.[1];
    assert.ok(output?.kind === "exportLinks" && output.target === app.id, text);
    assert.equal(output.limit, limit, text);
  }
});

test("results asked for without a subject are those of the page Bob opened last, or of the request before", async () => {
  const shown = { kind: "browser", browser: "chrome", target: "https://www.youtube.com/results?search_query=paper+boats" } as const;
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const history = [{ role: "user" as const, text: "Search for paper boats" }, { role: "assistant" as const, text: "Stopped: The browser was busy." }];
  const goal = "pick the first eight videos and save them in an Excel table";
  const ask = (text: string, page?: { kind: "browser"; target: string }, before = history, plan: typeof noModels.plan = noModels.plan) =>
    resolveMasterRequest(text, withModels, before, { rank: async () => undefined, plan }, undefined, page, [excel]);
  const exported = { kind: "exportLinks", target: excel.id, goal, limit: 8 };
  assert.deepEqual((await ask("Now please " + goal + ".", shown)).steps, [{ ...exported, pageOrder: true }]);
  // A web search lists pages, so the videos come from YouTube, also when that search never opened.
  const videos = [{ kind: "browser", target: "https://www.youtube.com/results?search_query=paper+boats" }, exported];
  assert.deepEqual((await ask("Now please " + goal + ".", { kind: "browser", target: "https://www.google.com/search?q=paper+boats" })).steps, videos);
  assert.deepEqual((await ask("Now please " + goal + ".")).steps, videos);
  // No page is known. The planning model reads the words together with the request before them.
  let prompt = "";
  const unread = [{ role: "user" as const, text: "I'd love to see what others fold, boats out of paper most of all" }, history[1]];
  const collect: typeof noModels.plan = async (_, asked) => {
    prompt = asked;
    return { steps: [{ kind: "collect", site: "youtube", query: "paper boats", app: excel.id, order: "shown", count: 8 }] };
  };
  const planned = await ask("Now please " + goal + ".", undefined, unread, collect);
  assert.ok(prompt.includes(JSON.stringify(unread[0].text + "\nThe person then said: " + goal)));
  assert.deepEqual(planned.steps, [{ kind: "browser", target: shown.target }, { ...exported, pageOrder: true }]);
  // Words with a subject of their own are a search of their own.
  const own = "Find eight videos about kites and put them into Excel";
  assert.deepEqual((await ask(own, shown, unread)).steps, [{ kind: "browser", browser: "chrome", target: "https://www.youtube.com/results?search_query=kites" },
    { kind: "exportLinks", target: excel.id, goal: own, limit: 8 }]);
});

test("ratings, which the results of YouTube do not show, come as view counts and the person is told", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const text = "Save the first eight videos in an Excel table with their links and ratings";
  const from = (target: string) => resolveMasterRequest(text, withModels, [], noModels, undefined, { kind: "browser", target }, [excel]);
  const videos = await from("https://www.youtube.com/results?search_query=paper+boats");
  assert.deepEqual(videos.steps, [{ kind: "exportLinks", target: excel.id, goal: text, limit: 8, includeViews: true }]);
  assert.match(videos.reply!, /no ratings.*view counts/);
  const shop = await from("https://shop.example/items");
  assert.deepEqual(shop.steps, [{ kind: "exportLinks", target: excel.id, goal: text, limit: 8 }]);
  assert.match(shop.reply!, /no ratings/);
});

test("a column added during a spreadsheet export keeps the page, size and destination", async () => {
  const shown = { kind: "browser", browser: "safari", target: "https://www.youtube.com/results?search_query=boats" } as const;
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: true };
  const request = "And I want you to take the top 10 videos and put them into an Excel spreadsheet";
  for (const words of ["With links and view counters", "And also the view counter."]) {
    const result = await resolveMasterRequest(words, withModels, [
      { role: "user", text: request }, { role: "assistant", text: "Stopped before it finished: the person spoke again." },
    ], noModels, undefined, shown, [excel]);
    assert.equal(result.steps?.length, 1);
    const step = result.steps![0];
    assert.ok(step.kind === "exportLinks" && step.target === excel.id && step.limit === 10 && step.includeViews && !step.rankByViews);
  }
});
