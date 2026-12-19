import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexText, listTopics, topicText } from "../src/control-center/memory-store.js";
import { masterSettingsSchema, masterStepsSchema, resolveMasterRequest } from "../src/bob-master/core.js";
import { flowCatalog, flowLibrary, learnedRoot, learnFlow, publicFlow, sharedRoot } from "../src/bob-master/flows.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
const app = { id: "org.test.Canvas", name: "Canvas", active: false };
const other = { id: "org.test.Other", name: "Other", active: false };
const local = { plan: async () => assert.fail("unexpected planner call"), rank: async () => assert.fail("unexpected ranking") };
const route = [{ kind: "set", role: "AXTextField", label: "Search" }, { kind: "press", role: "AXButton", label: "Go" }];
const task = { kind: "operate", target: app.id, goal: "In Canvas, find private-marker", value: "private-marker", route };
const steps = masterStepsSchema.parse([task]);

test("successful app flows learn once and reuse new inputs only in the right app", async () => {
  for (const status of ["failed", "interrupted"] as const) learnFlow(status, steps);
  assert.deepEqual(listTopics(learnedRoot), []);
  learnFlow("completed", steps);
  learnFlow("completed", masterStepsSchema.parse([{ ...task, value: "pears", goal: "In Canvas, find pears" }]));
  const topics = listTopics(learnedRoot);
  assert.equal(topics.length, 1);
  assert.equal(readFileSync(join(learnedRoot, "INDEX.md"), "utf8"), indexText(topics));
  assert.doesNotMatch(JSON.stringify(topics), /private-marker|Canvas|pears|AXTextField/);
  learnFlow("completed", masterStepsSchema.parse([{ ...task, value: "oranges", goal: "Search for oranges in Canvas" }]));
  const memory = flowLibrary(settings);
  const plan = (text: string) => resolveMasterRequest(text, settings, [], local, undefined, undefined, [app, other], undefined, undefined, undefined, memory);
  for (const phrase of ["In Canvas, find cherries", "Search for cherries in Canvas", "Look for cherries in Canvas"]) {
    const result = await plan(phrase);
    assert.deepEqual(result.steps, [{ ...task, value: "cherries", goal: phrase, route }]);
  }
  for (const phrase of ["In Other, find cherries", "In Canvas, find cherries and then delete them"]) {
    const result = await plan(phrase);
    assert.ok(result.steps?.[0].kind === "operate" && !result.steps[0].route);
  }
  assert.equal(publicFlow(steps), undefined);
  assert.ok(flowCatalog(settings, "Canvas").every(flow => flow.source === "This Mac"));
  assert.ok(flowCatalog(settings, "press").length);
  assert.doesNotMatch(JSON.stringify(flowCatalog(settings)), /private-marker|oranges|pears|AXTextField/);
  for (let i = 0; i < 100; i++) {
    const value = "sample " + i;
    const text = ["Search for " + value + " in Canvas", "In Canvas, look for " + value, "Use Canvas to find " + value][i % 3];
    assert.deepEqual((await plan(text)).steps, [{ ...task, goal: text, value, route }]);
  }
  assert.equal(flowLibrary({ ...settings, learnFlows: false }).some(f => f.steps[0].target === app.id), false);
});

test("shared topics contain only canonical instructions and never copy personal data", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const shared = listTopics(sharedRoot);
  assert.ok(shared.length >= 4);
  assert.equal(readFileSync(join(sharedRoot, "INDEX.md"), "utf8"), indexText(shared));
  const sample = (topic: string) => masterStepsSchema.parse([
    { kind: "browser", target: "https://www.youtube.com/results?search_query=" + encodeURIComponent(topic) },
    { kind: "exportLinks", goal: "Research " + topic + " for bob@example.org", target: excel.id, limit: 37 },
  ]);
  const exported = publicFlow(sample("private-marker"));
  assert.ok(exported);
  assert.deepEqual(exported, publicFlow(sample("different person /Users/name, 555-123-4567")));
  assert.doesNotMatch(topicText(exported), /private-marker|example.org|37|Users/);
  assert.equal(publicFlow(masterStepsSchema.parse([{ kind: "browser", target: "https://private.example/" }, sample("x")[1]])), undefined);
  assert.equal(readFileSync(join(sharedRoot, exported.name + ".md"), "utf8"), topicText(exported));
  learnFlow("completed", sample("private-marker"));
  const memory = flowLibrary(settings);
  const plan = await resolveMasterRequest("Run YouTube links Excel with C++ & tea", settings, [], local, undefined, undefined, [excel], undefined, undefined, undefined, memory);
  assert.equal(plan.steps?.[0].target, "https://www.youtube.com/results?search_query=C%2B%2B+%26+tea");
  assert.equal(plan.steps?.[1].target, excel.id);
  const blocked = await resolveMasterRequest("Run YouTube links Excel with flowers", settings, [], local, undefined, undefined, [], undefined, undefined, undefined, memory);
  assert.ok(!blocked.steps);
});

test("a portable field recipe strips app identity and binds only to a named, permitted native app", async () => {
  const safe = masterStepsSchema.parse([{ ...task, route: [route[0]] }]);
  const generic = publicFlow(safe);
  assert.ok(generic);
  assert.doesNotMatch(topicText(generic), /Canvas|org.test|private-marker/);
  // The Mac app keeps the planner's mark with each action of a route. The shared recipe is the same with it.
  assert.deepEqual(publicFlow(masterStepsSchema.parse([{ ...task, route: [{ ...route[0], irreversible: false }] }])), generic);
  for (const label of ["Search for Sam", "alice@example.org", "Password", "Buy", "Delete", "Send"]) {
    const action = { ...route[0], label };
    assert.equal(publicFlow(masterStepsSchema.parse([{ ...task, route: [action] }])), undefined);
  }
  const memory = flowLibrary(settings);
  const text = "Run Search field in Canvas with green & blue";
  const ask = (config: typeof settings, apps: typeof app[]) => resolveMasterRequest(text, config, [], local, undefined, undefined, apps, undefined, undefined, undefined, memory);
  const result = await ask(settings, [app]);
  assert.deepEqual(result.steps, [{ kind: "operate", target: app.id, value: "green & blue", goal: "Search for green & blue", route: [route[0]] }]);
  assert.ok(!(await ask({ ...settings, allowAllApps: false, allowedApps: [] }, [app])).steps);
  assert.ok(!(await ask(settings, [app, { ...app, id: other.id }])).steps);
});

test("a learned upload-date search keeps its ordering without retaining the topic", async () => {
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const steps = masterStepsSchema.parse([
    { kind: "browser", target: "https://www.youtube.com/results?search_query=personal-marker" },
    { kind: "exportLinks", target: excel.id, goal: "newest five", rankByDate: true, limit: 5 },
  ]);
  learnFlow("completed", steps);
  const memory = flowLibrary(settings);
  const result = await resolveMasterRequest("Run YouTube 5 newest Excel with pottery", settings, [], local, undefined, undefined, [excel], undefined, undefined, undefined, memory);
  assert.equal(result.steps?.[0].target, "https://www.youtube.com/results?search_query=pottery");
  assert.ok(result.steps?.[1].kind === "exportLinks" && result.steps[1].rankByDate && result.steps[1].limit === 5);
  assert.equal(publicFlow(steps)?.name, "youtube-newest-excel");
  assert.doesNotMatch(JSON.stringify(publicFlow(steps)), /personal-marker/);
});
