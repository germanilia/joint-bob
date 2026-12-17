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
