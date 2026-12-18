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
  for (const text of ["Find project status in Notes", "Look for team records in Notes", "Search for conversations in Notes"]) {
    const result = await resolveMasterRequest(text, settings, [], noModels, undefined, undefined, [notes]);
    assert.deepEqual(result.steps, [{ kind: "operate", target: notes.id, goal: text }]);
  }
  assert.equal((await plan("Search for team sports on YouTube")).steps?.[0].kind, "browser");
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
    "Take me to project Orchard in Join Bob"]) {
    assert.deepEqual((await plan(command)).steps, [{ kind: "bob", target: "navigate", value: "project Orchard" }], command);
  }
  assert.deepEqual((await plan("Show me the project Join Bob in Joint Bob")).steps,
    [{ kind: "bob", target: "navigate", value: "project Join Bob" }]);
  assert.deepEqual((await plan("Take me to voice settings and join Bob.")).steps,
    [{ kind: "bob", target: "navigate", value: "voice settings" }]);
  const unclear = await plan("Take me to voice settings and join a meeting");
  assert.ok(!unclear.steps && unclear.reply);
});
