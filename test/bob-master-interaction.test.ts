import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { resolveDataDirectory } from "../src/data-directory.js";
import { test } from "node:test";
import { masterSettings, saveMasterSettings, masterSettingsSchema, rememberMasterWorkflow, resolveMasterRequest } from "../src/bob-master/core.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";

const target = "com.example.sketchbook";
const apps = [{ id: target, name: "Sketch Book", active: true }];
const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, allowedApps: [target] });
const noModels = { plan: async () => assert.fail("unexpected routing call"), rank: async () => assert.fail("unexpected ranking") };
const goal = "Search for boats in Sketch Book";
const step = { kind: "operate", target, goal };
const state = interactionSchema.parse({
  target, goal, plannerKey: plannerKey(settings), completed: [], history: [],
  controls: [{ role: "AXTextField", label: "Find", actions: ["set", "confirm"] }],
});

test("new apps get a live task before generic web search and replay against current controls", async () => {
  const plan = await resolveMasterRequest(goal, settings, [], noModels, undefined, undefined, apps);
  assert.deepEqual(plan.steps, [step]);
  const saved = rememberMasterWorkflow(settings, "boat finder", plan.steps!);
  assert.deepEqual((await resolveMasterRequest("boat finder", saved, [], noModels)).steps, [step]);
  const open = await resolveMasterRequest("Open Sketch Book", settings, [], noModels, undefined, undefined, apps);
  assert.deepEqual(open.steps, [{ kind: "open", target: "Sketch Book" }]);
});

test("implicit tasks use the active allowed app and retain the user's goal", async () => {
  const result = await resolveMasterRequest("Duplicate that layer", settings, [], {
    ...noModels, plan: async (_, prompt) => {
      assert.match(prompt, /Sketch Book/);
      return { steps: [{ ...step, goal: "unrelated instruction" }] };
    },
  }, undefined, undefined, apps);
  assert.deepEqual(result.steps, [{ ...step, goal: "Duplicate that layer" }]);
  await assert.rejects(resolveMasterRequest("Duplicate that layer", settings, [], {
    ...noModels, plan: async () => ({ steps: [{ ...step, target: "com.example.other" }] }),
  }), /Access/);
});

test("each decision uses the new controls and the verified outcome", async () => {
  const action = { kind: "set", index: 0, value: "boats" };
  assert.deepEqual(await decideInteraction(settings, state, async (_, prompt) => {
    assert.match(prompt, /Find/);
    return action;
  }), action);
  const next = interactionSchema.parse({ ...state, completed: [{ kind: "set", label: "Find", changed: true }],
    controls: [{ role: "AXStaticText", label: "3 matches", actions: [] }] });
  const done = { kind: "done", reply: "3 matches" };
  assert.deepEqual(await decideInteraction(settings, next, async (_, prompt) => {
    assert.match(prompt, /3 matches/);
    assert.match(prompt, /"changed":true/);
    return done;
  }), done);
});

test("revoked apps and changed planners stop before sharing controls", async () => {
  for (const config of [{ ...settings, allowedApps: [] }, { ...settings, planner: { ...settings.planner, model: "other" } }]) {
    await assert.rejects(decideInteraction(config, state, noModels.plan), /access|planner/i);
  }
});

test("the model cannot invent actions, fields, targets or report success after an unchanged press", async () => {
  for (const choice of [{ kind: "press", index: 0 }, { kind: "set", index: 3, value: "x" },
    { kind: "shell", index: 0 }, { kind: "confirm", index: 0, target: "other" }, { kind: "set", index: 0 }]) {
    await assert.rejects(decideInteraction(settings, state, async () => choice), /control|action/i);
  }
  const unchanged = interactionSchema.parse({ ...state, completed: [{ kind: "confirm", label: "Find", changed: false }] });
  for (const choice of [{ kind: "done", reply: "ok" }, { kind: "confirm", index: 0 }]) {
    await assert.rejects(decideInteraction(settings, unchanged, async () => choice), /verify|repeat/i);
  }
});

test("companion CLI routes a new app through a loopback model and stops on revocation", async () => {
  async function send(input: object) {
    const child = spawn(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts"], {
      env: { ...process.env, JOINT_BOB_DATA_DIR: resolveDataDirectory() },
    });
    const done = once(child, "exit");
    child.stdin.end(JSON.stringify(input));
    const output = await text(child.stdout);
    assert.equal((await done)[0], 0, await text(child.stderr));
    return JSON.parse(output);
  }
  let calls = 0;
  const server = createServer(async (req, res) => {
    const body = JSON.parse(await text(req));
    assert.equal(body.model, "fixture");
    assert.match(body.messages[0].content, /Find/);
    calls++;
    res.end(JSON.stringify({ message: { content: '{"kind":"set","index":0,"value":"boats"}' } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = masterSettings();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const planner = { ...settings.planner, endpoint: "http://127.0.0.1:" + address.port };
    saveMasterSettings(masterSettingsSchema.parse({ planner }));
    const allowed = await send({ op: "allowApp", text: target });
    assert.deepEqual(allowed.config.allowedApps, [target]);
    const plan = await send({ op: "plan", text: goal, apps });
    assert.deepEqual(plan.steps, [step]);
    const request = { op: "interact", interaction: { ...state, plannerKey: plan.config.plannerKey } };
    assert.deepEqual((await send(request)).decision, { kind: "set", index: 0, value: "boats" });
    saveMasterSettings(masterSettingsSchema.parse({ planner }));
    assert.match((await send(request)).error, /revoked/);
    assert.equal(calls, 1);
  } finally {
    saveMasterSettings(original);
    server.close();
    await once(server, "close");
  }
});

test("a follow-up search stays in the last active app until a destination is specified", async () => {
  const history = [{ role: "assistant" as const, text: "Worked in " + target + "." }];
  const run = (text: string) => resolveMasterRequest(text, settings, history, noModels, undefined, undefined, apps, target);
  assert.deepEqual((await run("search for trains instead")).steps, [{ ...step, goal: "search for trains instead" }]);
  assert.equal((await run("search for trains on YouTube")).steps?.[0].kind, "browser");
  assert.equal((await run("open Safari")).steps?.[0].kind, "browser");
});

test("menu discovery only offers exposed commands and stops at the action limit", async () => {
  const menu = interactionSchema.parse({ ...state, controls: [{ role: "AXMenuBarItem", label: "Layers", actions: ["inspectMenu"] }] });
  const inspect = { kind: "inspectMenu", index: 0 };
  assert.deepEqual(await decideInteraction(settings, menu, async () => inspect), inspect);
  await assert.rejects(decideInteraction(settings, menu, async () => ({ kind: "press", index: 0 })), /control/);
  menu.completed = Array(8).fill({ kind: "press", label: "Next", changed: true });
  await assert.rejects(decideInteraction(settings, menu, async () => inspect), /eight/);
});
