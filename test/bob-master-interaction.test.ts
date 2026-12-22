import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { resolveDataDirectory } from "../src/data-directory.js";
import { test } from "node:test";
import { masterSettings, saveMasterSettings, masterSettingsSchema, rememberMasterWorkflow, resolveMasterRequest } from "../src/bob-master/core.js";
import { decideInteraction, interactionSchema, plannerKey, today } from "../src/bob-master/interaction.js";

const target = "com.example.sketchbook";
const apps = [{ id: target, name: "Sketch Book", active: true }];
const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, allowAllApps: false, allowedApps: [target] });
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

test("an unchanged search can report the visible table but cannot claim the action succeeded", async () => {
  const search = interactionSchema.parse({ ...state, controls: [{ role: "AXTable", label: "Results", state: "0 rows", actions: [] }],
    completed: [{ kind: "confirm", label: "Find", changed: false }] });
  const observation = await decideInteraction(settings, search, async (_config, prompt) => {
    assert.match(prompt, /For a read-only search/);
    return { kind: "report", outcome: "observed", evidence: [0], actual: "The results table is empty." };
  });
  assert.equal(observation.kind, "report");
  assert.match(observation.reply, /Evidence: Results \(0 rows\)/);
  await assert.rejects(decideInteraction(settings, search, async () => ({ kind: "done", reply: "Submitted." })), /verify/);
});

test("a window closed by a command remains in the evidence for the next decision", async () => {
  const closed = interactionSchema.parse({ ...state, completed: [
    { kind: "press", label: "File → Close", changed: true, closedWindow: "Trip notes" }] });
  await decideInteraction(settings, closed, async (_config, prompt) => {
    assert.equal(JSON.parse(prompt.split("\n").at(-1)!).completed[0].closedWindow, "Trip notes");
    return { kind: "done", reply: "Closed Trip notes." };
  });
});

test("a model that slips once is told why and asked again, with the window as the last line", async () => {
  for (const [first, why] of [[{ kind: "press", index: 0 }, 'control 0 does not offer "press". It offers: set, confirm.'],
    [{ kind: "set", index: 3, value: "x" }, "no control has index 3."], [{ kind: "shell", index: 0 }, "it is not one of the JSON forms"]] as const) {
    const prompts: string[] = [];
    const decision = await decideInteraction(settings, state, async (_config, prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? first : { kind: "set", index: 0, value: "boats" };
    });
    assert.deepEqual(decision, { kind: "set", index: 0, value: "boats" });
    assert.equal(prompts.length, 2);
    assert.ok(!prompts[0].includes("was refused") && prompts[1].includes("Your last answer " + JSON.stringify(first) + " was refused: " + why), prompts[1].slice(-600));
    assert.equal(prompts[1].split("\n").at(-1), prompts[0].split("\n").at(-1));
  }
  // A second slip is answered the same way. After the third the request ends.
  for (const [slips, calls] of [[2, 3], [3, 3]] as const) {
    let asked = 0;
    const answer = decideInteraction(settings, state, async () => ++asked <= slips ? { kind: "press", index: 0 } : { kind: "set", index: 0, value: "boats" });
    if (slips === 2) assert.deepEqual(await answer, { kind: "set", index: 0, value: "boats" });
    else await assert.rejects(answer, /cannot perform this action/);
    assert.equal(asked, calls);
  }
  // The text of a field is not listed, so a field Bob has just filled looks empty. Entering the same text there
  // again is refused, whether it comes as what Bob holds or written out, and a long text is known by its start.
  const body = [{ role: "AXTextArea", label: "Message body", actions: ["set", "add"] }];
  const long = "Canal boats on the Avon. ".repeat(12);
  for (const [links, shown] of [["Dogs\nhttps://example.org/dogs", "Dogs\nhttps://example.org/dogs"], [long, "{{holding}}"],
    [long, long.slice(0, 120) + "… (" + long.length + " characters in all, entered in full)"]]) {
    const filled = { ...state, holding: links, controls: body, completed: [{ kind: "add", label: "Message body", changed: true, verifiedInput: shown }] };
    for (const again of [{ kind: "add", index: 0, value: "{{holding}}" }, { kind: "set", index: 0, value: links + "\n" }]) {
      const prompts: string[] = [];
      assert.deepEqual(await decideInteraction(settings, interactionSchema.parse(filled), async (_config, prompt) => {
        prompts.push(prompt);
        return prompts.length === 1 ? again : { kind: "done", reply: "Wrote the links" };
      }), { kind: "done", reply: "Wrote the links" });
      assert.match(prompts[1], /was refused: control 0 already holds that text: the last action in `completed` entered it there/);
    }
    // Other text, another field, or the same text once something else was done in between is no repeat.
    const taken = async (input: object, answer: object) => {
      let asked = 0;
      await decideInteraction(settings, interactionSchema.parse(input), async () => { asked++; return answer; });
      assert.equal(asked, 1);
    };
    await taken(filled, { kind: "add", index: 0, value: "One more line" });
    await taken({ ...filled, controls: [{ ...body[0], label: "Notes" }] }, { kind: "add", index: 0, value: "{{holding}}" });
    await taken({ ...filled, completed: [...filled.completed, { kind: "press", label: "Bold", changed: true }] }, { kind: "add", index: 0, value: "{{holding}}" });
    // A model that gives the same text a third time ends the request: the text stays in the field once.
    let asked = 0;
    await assert.rejects(decideInteraction(settings, interactionSchema.parse(filled), async () => { asked++; return { kind: "add", index: 0, value: "{{holding}}" }; }),
      /Stopped before entering the same text twice/);
    assert.equal(asked, 3);
  }
});

test("a date field is set with a date the Mac can read, and the planner is told the day it is", async () => {
  assert.equal(today(new Date(2026, 11, 20, 9, 5)), "Sunday 2026-12-20 09:05");
  const event = interactionSchema.parse({ ...state, goal: "Move the event to Saturday at 7 in Sketch Book", controls: [
    { role: "AXDateTimeArea", label: "Start date", actions: ["set"], state: "2026-12-20 Sunday" },
    { role: "AXDateTimeArea", label: "Start time", actions: ["set"], state: "12:30" }] });
  const prompts: string[] = [];
  const decision = await decideInteraction(settings, event, async (_config, prompt) => {
    prompts.push(prompt);
    return prompts.length === 1 ? { kind: "set", index: 1, value: "7:00 AM" } : { kind: "set", index: 1, value: "07:00" };
  });
  assert.deepEqual(decision, { kind: "set", index: 1, value: "07:00" });
  assert.match(prompts[0], /role AXDateTimeArea is a date or time field/);
  assert.equal(JSON.parse(prompts[0].split("\n").at(-1)!).today, today());
  assert.match(prompts[1], /was refused: control 1 is a date or time field\. Write a date as 2026-12-26, a time as 14:30/);
  for (const value of ["2026-12-26", "2026-12-26 Saturday", "2026-12-26 07:00", "2026-12-26T7:00", "7:05"]) {
    assert.deepEqual(await decideInteraction(settings, event, async () => ({ kind: "set", index: 0, value })), { kind: "set", index: 0, value });
  }
  // A date written the wrong way three times ends the request, with nothing put into the field.
  await assert.rejects(decideInteraction(settings, event, async () => ({ kind: "set", index: 1, value: "7:00 AM" })), /did not write the date the way its field takes it/);
  // A window without such a field is not told about them.
  await decideInteraction(settings, state, async (_config, prompt) => {
    assert.ok(!prompt.includes("AXDateTimeArea"));
    return { kind: "set", index: 0, value: "boats" };
  });
});

// One request to the planner the way the Mac app sends it: a process of its own, the request on its input.
async function send(input: object, flags: string[] = [], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts", ...flags], {
    env: { ...process.env, JOINT_BOB_DATA_DIR: resolveDataDirectory(), ...env },
  });
  const done = once(child, "exit");
  child.stdin.end(JSON.stringify(input));
  const output = await text(child.stdout);
  assert.equal((await done)[0], 0, await text(child.stderr));
  return JSON.parse(output);
}

test("the companion CLI leaves once it has answered, whatever it still holds open", { timeout: 30_000 }, async () => {
  // A connection opened ahead of a request that never used it kept the process alive. A timer stands in for it.
  const child = spawn(process.execPath, ["--import", "data:text/javascript,setInterval(()=>{},1e9)", "--import", "tsx", "src/bob-master/cli.ts"], {
    env: { ...process.env, JOINT_BOB_DATA_DIR: resolveDataDirectory() },
  });
  try {
    const done = once(child, "exit");
    child.stdin.end(JSON.stringify({ op: "config" }));
    const output = await text(child.stdout);
    assert.equal((await done)[0], 0, await text(child.stderr));
    assert.ok(JSON.parse(output).config);
  } finally { child.kill(); }
});

test("companion CLI routes a new app through a loopback model and stops on revocation", async () => {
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
    saveMasterSettings(masterSettingsSchema.parse({ planner, allowAllApps: false }));
    const allowed = await send({ op: "allowApp", text: target });
    assert.deepEqual(allowed.config.allowedApps, [target]);
    const plan = await send({ op: "plan", text: goal, apps });
    assert.deepEqual(plan.steps, [step]);
    assert.match(plan.route.at(-1), /^Work inside /);
    // A probe is answered by the built-in rules alone and never reaches the model.
    const ahead = await send({ op: "plan", text: "Open Bob Master settings", probe: true });
    assert.deepEqual([ahead.steps, ahead.route], [[{ kind: "bob", target: "bob-master-settings" }], ["A place in Joint Bob"]]);
    assert.equal((await send({ op: "plan", text: goal, apps, probe: true })).steps, undefined);
    assert.equal((await send({ op: "plan", text: "Tell me something nice", probe: true })).steps, undefined);
    assert.equal(calls, 0);
    const request = { op: "interact", interaction: { ...state, plannerKey: plan.config.plannerKey } };
    // The Mac app starts the planner ahead of a request and has it load the model code meanwhile. It answers the same.
    assert.deepEqual((await send(request, ["--warm"])).decision, { kind: "set", index: 0, value: "boats" });
    saveMasterSettings(masterSettingsSchema.parse({ planner, allowAllApps: false }));
    assert.match((await send(request)).error, /revoked/);
    assert.equal(calls, 1);
  } finally {
    saveMasterSettings(original);
    server.close();
    await once(server, "close");
  }
});

test("memory spans CLI processes, receives only completed user requests and runs once even without flow learning", async () => {
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    const body = JSON.parse(await text(req));
    if (body.questions) {
      assert.deepEqual(body.state, { sentences: ["Check my email in Apple Mail"] });
      calls.push("jev");
      res.end(JSON.stringify({ answers: { sentence0: { noul: 0.92 }, dictated: { noul: 0.01 }, private: { noul: 0.01 } } }));
    } else {
      assert.equal(body.model, "memory-writer");
      assert.doesNotMatch(body.messages[0].content, /private-window|private-result/);
      calls.push("manager");
      const changes = [{ key: "email-app", value: "Apple Mail" }];
      res.end(JSON.stringify({ message: { content: JSON.stringify({ changes }) } }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = masterSettings();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const endpoint = "http://127.0.0.1:" + address.port;
    const env = { JOINT_BOB_TYPESAFE_ENDPOINT: endpoint, TYPESAFE_API_KEY: "test", TYPESAFE_AI_API_KEY: "test" };
    const config = masterSettingsSchema.parse({ decision: { provider: "jev" }, learnFlows: false,
      memory: { provider: "ollama", model: "memory-writer", endpoint } });
    saveMasterSettings(config);
    const turn = { id: crypto.randomUUID(), sessionId: crypto.randomUUID(), startedAt: new Date().toISOString(),
      request: "Check my email in Apple Mail", durationMs: 300, result: "private-result", actions: ["private-window"], status: "completed", planner: "fixture" };
    const check = { op: "plan", text: "Read my latest emails", probe: true, have: [{ id: "com.apple.mail", name: "Mail" }] };
    const probe = await send({ ...check, text: "Forget my email app" }, [], env);
    assert.equal(probe.steps, undefined);
    for (const status of ["ignored", "failed", "interrupted"]) {
      assert.deepEqual(await send({ op: "record", turn: { ...turn, id: crypto.randomUUID(), status } }, [], env), {});
    }
    assert.equal((await send(check, [], env)).steps[0].target, "outlook");
    assert.deepEqual(calls, []);
    assert.deepEqual(await send({ op: "record", turn }, [], env), { memory: "Memory updated." });
    assert.deepEqual(await send({ op: "record", turn }, [], env), {});
    assert.equal((await send(check, [], env)).steps[0].target, "mail");
    assert.deepEqual(calls, ["jev", "manager"]);
  } finally {
    saveMasterSettings(original);
    server.close();
    await once(server, "close");
  }
});

test("companion CLI plans a finished part of a sentence only once Jev says the person has gone on", async () => {
  const asked: { state: unknown; questions: object }[] = [];
  let further = 0.9;
  const server = createServer(async (req, res) => {
    asked.push(JSON.parse(await text(req)));
    res.end(JSON.stringify({ answers: { further: { noul: further } } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = masterSettings();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const jev = { JOINT_BOB_TYPESAFE_ENDPOINT: "http://127.0.0.1:" + address.port, TYPESAFE_API_KEY: "test", TYPESAFE_AI_API_KEY: "test" };
    const part = { op: "plan", text: "Open Bob Master settings", rest: "and then turn", probe: true, ahead: true };
    saveMasterSettings(masterSettingsSchema.parse({ decision: { provider: "jev" } }));
    assert.deepEqual((await send(part, [], jev)).steps, [{ kind: "bob", target: "bob-master-settings" }]);
    assert.deepEqual(asked.map(call => [call.state, Object.keys(call.questions)]), [[{ said: part.text, next: part.rest }, ["further"]]]);
    const search = { ...part, text: "I want you to open my Chrome browser, search YouTube for videos about Siberian Huskies",
      rest: "and then put links into a spreadsheet" };
    assert.deepEqual((await send(search, [], jev)).steps, [{ kind: "browser", browser: "chrome", target: "https://www.youtube.com/" }]);
    asked.length = 0;
    // Words that may still belong to the instruction before them start nothing.
    further = 0.4;
    assert.equal((await send(search, [], jev)).steps, undefined);
    const waiting = await send({ ...part, rest: "page" }, [], jev);
    assert.deepEqual([waiting.steps, waiting.route], [undefined, ["The person may still be saying this part"]]);
    // Without Jev nobody says whether the person has gone on, so the part waits for the end of the request.
    saveMasterSettings(masterSettingsSchema.parse({}));
    assert.equal((await send(part, [], jev)).steps, undefined);
    assert.equal(asked.length, 2);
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
  assert.deepEqual((await run("press Export")).steps, [{ ...step, goal: "press Export" }]);
  assert.equal((await run("open Safari")).steps?.[0].kind, "browser");
});

test("menu discovery only offers exposed commands and stops at the action limit", async () => {
  const menu = interactionSchema.parse({ ...state, controls: [{ role: "AXMenuBarItem", label: "Layers", actions: ["inspectMenu"] }] });
  const inspect = { kind: "inspectMenu", index: 0 };
  assert.deepEqual(await decideInteraction(settings, menu, async () => inspect), inspect);
  await assert.rejects(decideInteraction(settings, menu, async () => ({ kind: "press", index: 0 })), /control/);
  menu.completed = Array(8).fill({ kind: "press", label: "Next", changed: true });
  await assert.rejects(decideInteraction(settings, menu, async () => inspect), /eight/);
  // Looking into menus is not an action in the app: a command three menus deep leaves room for the work itself.
  const looked = { kind: "inspectMenu", label: "Layers", changed: true }, pressed = { kind: "press", label: "Next", changed: true };
  menu.completed = [looked, looked, looked, ...Array(7).fill(pressed)];
  assert.deepEqual(await decideInteraction(settings, menu, async () => inspect), inspect);
  menu.completed = [...Array(9).fill(looked), ...Array(7).fill(pressed)];
  await assert.rejects(decideInteraction(settings, menu, async () => inspect), /through the menus/);
});

test("visual lookup needs a new observation, and clicks can only target observed text", async () => {
  const look = { kind: "look" };
  assert.deepEqual(await decideInteraction(settings, state, async () => look), look);
  const visual = interactionSchema.parse({ ...state, visual: true,
    controls: [{ role: "VisibleText", label: "Layers", actions: ["click"] }] });
  const click = { kind: "click", index: 0 };
  assert.deepEqual(await decideInteraction(settings, visual, async () => click), click);
  await assert.rejects(decideInteraction(settings, state, async () => click), /control/);
  await assert.rejects(decideInteraction(settings, visual, async () => ({ ...click, x: 123 })), /action/);
  await assert.rejects(decideInteraction(settings, visual, async () => look), /already/);
});

test("a configured verifier receives evidence only after a change and can veto a false success", async () => {
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const completed = [{ kind: "press", label: "Find", changed: true }];
  const input = interactionSchema.parse({ ...state, plannerKey: plannerKey(config), completed });
  const done = async () => ({ kind: "done", reply: "Found boats" });
  assert.notEqual(input.plannerKey, state.plannerKey);
  await assert.rejects(decideInteraction(config, input, done, undefined, async (provider, question, evidence) => {
    assert.equal(provider.provider, "jev");
    assert.match(question, /goal/);
    // A draft that was to be written is done unsent, and what the goal says to send has to be sent.
    assert.match(question, /done once that is written there, unsent\. When the goal says to send, post, submit, delete or pay, that action has to be in `completed`/);
    assert.match(evidence, /Find/);
    assert.doesNotMatch(evidence, /plannerKey/);
    return false;
  }), /verify/);
  // The planner called the goal done from the same evidence, so a decision model that is unsure does not overrule it.
  for (const verdict of [true, undefined]) {
    assert.deepEqual(await decideInteraction(config, input, done, undefined, async () => verdict), await done());
  }
});

test("a picture, held text and the steps around it reach the planner, and added text keeps what is there", async () => {
  const draft = interactionSchema.parse({
    ...state, image: "aGVsbG8=", holding: "Dogs\nhttps://example.org/dogs", before: ["Took 1 links from the page."], after: ["Work inside Notes"],
    controls: [{ role: "AXTextArea", label: "Message body", actions: ["set", "add"] }],
  });
  let seen = "", picture: string | undefined;
  const added = await decideInteraction(settings, draft, async (_config, prompt, _signal, _stream, _onStep, image) => {
    seen = prompt;
    picture = image;
    return { kind: "add", index: 0, value: "Links:\n{{holding}}" };
  });
  assert.deepEqual(added, { kind: "add", index: 0, value: "Links:\nDogs\nhttps://example.org/dogs" });
  // Held text goes in as it is, also where it reads like a pattern of a text replacement.
  const priced = interactionSchema.parse({ ...draft, holding: "Costs $& and $$5" });
  assert.deepEqual(await decideInteraction(settings, priced, async () => ({ kind: "add", index: 0, value: "{{holding}}" })),
    { kind: "add", index: 0, value: "Costs $& and $$5" });
  assert.equal(picture, "aGVsbG8=");
  assert.match(seen, /The picture shows this window/);
  assert.match(seen, /"before":\["Took 1 links from the page\."\]/);
  assert.match(seen, /"after":\["Work inside Notes"\]/);
  assert.match(seen, /"holding":"Dogs\\nhttps:\/\/example\.org\/dogs"/);
  assert.doesNotMatch(seen, /aGVsbG8=/);
  // A window without a picture or held text gets neither instruction.
  await decideInteraction(settings, state, async (_config, prompt, _signal, _stream, _onStep, image) => {
    assert.equal(image, undefined);
    assert.doesNotMatch(prompt, /The picture shows|\{\{holding\}\}/);
    return { kind: "set", index: 0, value: "boats" };
  });
  // The planner can mark a press that cannot be taken back, so Bob asks first whatever the control is called.
  const press = interactionSchema.parse({ ...state, controls: [{ role: "AXButton", label: "Arrow", actions: ["press"] }] });
  assert.deepEqual(await decideInteraction(settings, press, async (_config, prompt) => {
    assert.match(prompt, /"irreversible":true/);
    return { kind: "press", index: 0, irreversible: true };
  }), { kind: "press", index: 0, irreversible: true });
  // The text of a window is collected once, and adding needs its text and a control that offers it.
  assert.deepEqual(await decideInteraction(settings, draft, async () => ({ kind: "collect" })), { kind: "collect" });
  const collected = interactionSchema.parse({ ...draft, completed: [{ kind: "collect", label: "Window text", changed: true }] });
  await assert.rejects(decideInteraction(settings, collected, async () => ({ kind: "collect" })), /same text twice/);
  let collectRetries = 0;
  assert.deepEqual(await decideInteraction(settings, collected, async (_config, prompt) => {
    assert.match(prompt, /Bob just collected text into `holding`\. Do not call collect again/);
    if (collectRetries++ === 0) return { kind: "collect" };
    assert.match(prompt, /already collected this page into holding/);
    return { kind: "done", reply: "Collected" };
  }), { kind: "done", reply: "Collected" });
  assert.equal(collectRetries, 2);
  // A web page also gives its links with their addresses, as many as the goal asks for. Another window has no such links.
  const page = interactionSchema.parse({ ...draft, site: "www.youtube.com" });
  assert.deepEqual(await decideInteraction(settings, page, async (_config, prompt) => {
    assert.match(prompt, /\{"kind":"collect","links":N\}/);
    return { kind: "collect", links: 10 };
  }), { kind: "collect", links: 10 });
  assert.deepEqual(await decideInteraction(settings, draft, async (_config, prompt) => {
    assert.doesNotMatch(prompt, /"links":N/);
    return { kind: "collect", links: 10 };
  }), { kind: "collect" });
  await assert.rejects(decideInteraction(settings, draft, async () => ({ kind: "add", index: 0 })), /unsupported action/);
  await assert.rejects(decideInteraction(settings, state, async () => ({ kind: "add", index: 0, value: "boats" })), /cannot perform/);
  // One window shows only its own part of a request that goes on elsewhere, and a planner that saw the window judged
  // the result itself. Neither waits for Jev to confirm the whole request.
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const done = async () => ({ kind: "done", reply: "Collected the note" });
  const part = { ...state, plannerKey: plannerKey(config), completed: [{ kind: "collect", label: "Window text", changed: true }] };
  const unasked = async () => assert.fail("Jev was asked to confirm a part of a request");
  assert.deepEqual(await decideInteraction(config, interactionSchema.parse({ ...part, after: ["Work inside Notes"] }), done, undefined, unasked), await done());
  assert.deepEqual(await decideInteraction(config, interactionSchema.parse({ ...part, image: "aGVsbG8=" }), done, undefined, unasked), await done());
  await assert.rejects(decideInteraction(config, interactionSchema.parse(part), done, undefined, async () => false), /verify/);
  // The planner reads the text Bob held by its name. Jev, which is not given what Bob holds, reads the text itself.
  const wrote = interactionSchema.parse({ ...draft, image: undefined, after: undefined, plannerKey: plannerKey(config),
    completed: [{ kind: "add", label: "Message body", changed: true, verifiedInput: "Links:\n{{holding}}" }] });
  let judged = "";
  assert.deepEqual(await decideInteraction(config, wrote, async (_config, prompt) => {
    assert.match(prompt, /"verifiedInput":"Links:\\n\{\{holding\}\}"/);
    assert.match(prompt, /A verifiedInput that holds \{\{holding\}\} says the same: all of `holding` is in that field/);
    return done();
  }, undefined, async (_provider, _question, evidence) => { judged = evidence; return undefined; }), await done());
  assert.match(judged, /"verifiedInput":"Links:\\nDogs\\nhttps:\/\/example\.org\/dogs"/);
  assert.doesNotMatch(judged, /holding/);
});

test("listening through OpenAI needs a saved secret", () => {
  assert.equal(masterSettingsSchema.safeParse({ voice: "openai-live" }).success, false);
  assert.equal(masterSettingsSchema.parse({ voice: "openai-live", voiceSecretAccountId: "account-1" }).voiceSecretAccountId, "account-1");
});

test("saved routes preserve exact controls and parameterize the learned field without storing its value", async () => {
  const route = [{ kind: "set", role: "AXTextField", label: "Find" }, { kind: "confirm", role: "AXTextField", label: "Find" }];
  const learned = { ...step, value: "boats", route };
  const config = rememberMasterWorkflow(settings, "art search", [learned]);
  assert.doesNotMatch(JSON.stringify(config.workflows), /boats/);
  const again = await resolveMasterRequest("run art search with rivers", config, [], noModels);
  assert.deepEqual(again.steps, [{ ...learned, goal: "Search for rivers in Sketch Book", value: "rivers" }]);
  assert.throws(() => rememberMasterWorkflow(settings, "bad", [{ ...learned, route: [{ ...route[0], kind: "shell" }] }]));
  // The planner's mark stays with the route, so a replay asks again before a press that cannot be taken back.
  const marked = [{ ...route[0], irreversible: false }, { kind: "press", role: "AXButton", label: "Arrow up", irreversible: true }];
  assert.match(JSON.stringify(rememberMasterWorkflow(settings, "art post", [{ ...learned, route: marked }]).workflows), /"label":"Arrow up","irreversible":true/);
  const planned = await resolveMasterRequest("find a boat", settings, [], { ...noModels, plan: async () => ({ steps: [learned] }) });
  assert.deepEqual(planned.steps, [{ ...step, goal: "find a boat" }]);
});

test("explicit control commands skip the planner only for an exact unique supported label", async () => {
  const control = { role: "AXButton", label: "New Layer", actions: ["press"] };
  const request = interactionSchema.parse({ ...state, appName: "Sketch Book", goal: "Click New Layer in Sketch Book", controls: [control] });
  assert.deepEqual(await decideInteraction(settings, request, noModels.plan), { kind: "press", index: 0 });
  const blocked = { kind: "blocked", reply: "Which layer?" };
  const grouped = { ...control, label: "Artboard → New Layer" };
  assert.deepEqual(await decideInteraction(settings, { ...request, controls: [grouped] }, noModels.plan), { kind: "press", index: 0 });
  assert.deepEqual(await decideInteraction(settings, { ...request, controls: [grouped, control] }, async () => blocked), blocked);
  const twice = interactionSchema.parse({ ...request, controls: [control, control] });
  assert.deepEqual(await decideInteraction(settings, twice, async () => blocked), blocked);
  assert.deepEqual(await decideInteraction(settings, { ...request, goal: "Click New Layer in Another App" }, async () => blocked), blocked);
});

test("reading window text in an allowed app stays on this Mac even with a cloud planner", async () => {
  for (const config of [settings, masterSettingsSchema.parse({ allowedApps: [target] })]) {
    const result = await resolveMasterRequest("Read the visible text in Sketch Book", config, [], noModels, undefined, undefined, apps);
    assert.deepEqual(result.steps, [{ kind: "readWindow", target }]);
  }
  await assert.rejects(resolveMasterRequest("find a boat", settings, [], {
    ...noModels, plan: async () => ({ steps: [{ kind: "readWindow", target }] }),
  }), /unsupported|supported action/);
});

test("existing settings default to every supported app, including Excel without a picker entry", async () => {
  const config = masterSettingsSchema.parse({ planner: settings.planner, allowedApps: [target] });
  assert.equal(config.allowAllApps, true);
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const open = await resolveMasterRequest("Open Excel", config, [], noModels, undefined, undefined, [excel]);
  assert.deepEqual(open.steps, [{ kind: "open", target: "Microsoft Excel" }]);
  for (const text of ["Save the links in Excel", "In Microsoft Excel, tidy up the headers", "Use Excel to save the links"]) {
    const result = await resolveMasterRequest(text, config, [], noModels, undefined, undefined, [excel]);
    assert.deepEqual(result.steps, [{ kind: "operate", target: excel.id, goal: text }]);
  }
  const input = { ...state, target: excel.id, plannerKey: plannerKey(config) };
  assert.deepEqual(await decideInteraction(config, input, async () => ({ kind: "look" })), { kind: "look" });
  await assert.rejects(decideInteraction({ ...config, allowAllApps: false }, input, noModels.plan), /revoked/);
  const restricted = { ...config, allowAllApps: false };
  await assert.rejects(resolveMasterRequest("Sort it", restricted, [], {
    ...noModels, plan: async () => ({ steps: [{ ...step, target: excel.id }] }),
  }, undefined, undefined, [excel]), /Access/);
});

test("automatic discovery only shares relevant apps and rejects invented targets", async () => {
  const config = masterSettingsSchema.parse({ planner: settings.planner });
  const offered = [...apps, { id: "com.example.private", name: "Private Journal", active: false }];
  await assert.rejects(resolveMasterRequest("Duplicate that layer", config, [], {
    ...noModels, plan: async (_, prompt) => {
      assert.match(prompt, /Sketch Book/);
      assert.doesNotMatch(prompt, /Private Journal|Allow an app/);
      return { steps: [{ ...step, target: "com.example.unknown" }] };
    },
  }, undefined, undefined, offered), /Access/);
});

test("spoken app commands skip workflow ranking and task planning, even with conversational filler", async () => {
  const config = masterSettingsSchema.parse({ planner: settings.planner, decision: settings.planner, workflows: [
    { name: "my routine", steps: [{ kind: "open", target: "Calendar" }] },
  ] });
  const chrome = { id: "com.google.Chrome", name: "Google Chrome", active: true, browser: true };
  const excel = { id: "com.microsoft.Excel", name: "Microsoft Excel", active: false };
  const messenger = { id: "net.whatsapp.WhatsApp", name: "WhatsApp", active: false };
  const all = [chrome, excel, messenger, ...apps];
  for (const [goal, app] of [
    ["So inside the open chrome click on my user area Gilman the one with the dog symbol on it", chrome],
    ["Open Excel for me and add a column", excel],
    ["Use the WhatsApp app to read the messages in Work Notes", messenger],
    ["Send a message to Work Notes using the WhatsApp app", messenger],
    ["In WhatsApp, send Hello to Work Notes", messenger],
    ["Inside the open Sketch Book, press New Layer", apps[0]],
  ] as const) {
    const result = await resolveMasterRequest(goal, config, [], noModels, undefined, undefined, all);
    // The task keeps the person's words, without the filler before them.
    assert.deepEqual(result.steps, [{ kind: "operate", target: app.id, goal: goal.replace(/^So /, "") }]);
  }
  const search = await resolveMasterRequest("Search for owls in Chrome", config, [], noModels, undefined, undefined, all);
  assert.equal(search.steps?.[0].kind, "browser");
  const goal = "Open Excel for me and take those videos and put each video in a row with a link to it so I can resume to it later";
  const last = { kind: "browser", target: "https://example.org/search?q=birds", browser: "chrome" } as const;
  const links = await resolveMasterRequest(goal, config, [], noModels, undefined, last, all);
  assert.deepEqual(links.steps, [{ kind: "exportLinks", target: excel.id, goal }]);
  assert.match((await resolveMasterRequest(goal, config, [], noModels, undefined, undefined, all)).reply!, /page/i);
});

test("a repeated app request binds a new value only to one saved route in that app", async () => {
  const route = [{ kind: "set", role: "AXTextField", label: "Find" }];
  const learned = { ...step, value: "boats", route };
  const saved = rememberMasterWorkflow(settings, "art search", [learned]);
  const run = (config: typeof settings, text: string) => resolveMasterRequest(text, config, [], noModels, undefined, undefined, apps);
  const request = "Search for Red Roses in Sketch Book";
  assert.deepEqual((await run(saved, "Please " + request)).steps, [{ ...learned, goal: request, value: "Red Roses" }]);
  const ambiguous = rememberMasterWorkflow(saved, "other search", [learned]);
  assert.deepEqual((await run(ambiguous, request)).steps, [{ ...step, goal: request }]);
  const extra = "Search for cats and then delete them in Sketch Book";
  assert.deepEqual((await run(saved, extra)).steps, [{ ...step, goal: extra }]);
});

test("a full saved replay is done on a clear yes of the decision model, and the planner looks at the window without one", async () => {
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const input = interactionSchema.parse({ ...state, plannerKey: plannerKey(config), replayed: true,
    completed: [{ kind: "set", label: "Find", changed: true, verifiedInput: "boats" },
      { kind: "press", label: "Search", changed: true }],
    controls: [...state.controls, { role: "AXStaticText", label: "Five boats", actions: [] }],
    newVisibleText: ["Five boats"] });
  const result = await decideInteraction(config, input, noModels.plan, undefined, async (_, question, evidence) => {
    assert.match(question, /goal/);
    assert.deepEqual(JSON.parse(evidence).newVisibleText, ["Five boats"]);
    assert.equal(JSON.parse(evidence).completed[0].verifiedInput, "boats");
    return true;
  });
  assert.deepEqual(result, { kind: "done", reply: "Verified the saved workflow." });
  // Without a clear yes the route does no worse than no route: the planner goes on in the window. The decision model
  // is asked once, and its clear no still overrules a planner that calls the goal done.
  const press = { kind: "set", index: 0, value: "boats" };
  for (const verdict of [false, undefined]) {
    let asked = 0, checked = 0;
    const check = async () => { checked++; return verdict; };
    assert.deepEqual(await decideInteraction(config, input, async () => { asked++; return press; }, undefined, check), press);
    assert.deepEqual([asked, checked], [1, 1]);
    const done = decideInteraction(config, input, async () => ({ kind: "done", reply: "Found boats" }), undefined, check);
    if (verdict === false) await assert.rejects(done, /verify/);
    else assert.deepEqual(await done, { kind: "done", reply: "Found boats" });
    assert.equal(checked, 2);
  }
  // A planner that reads pictures judges the window it sees.
  assert.deepEqual(await decideInteraction(config, { ...input, image: "aGVsbG8=" }, async () => ({ kind: "done", reply: "Found boats" }), undefined, async () => undefined),
    { kind: "done", reply: "Found boats" });
  // As one part of a longer request the replay goes to the planner, which knows what follows.
  let planned = 0;
  const part = async () => { planned++; return { kind: "done", reply: "Found boats" }; };
  const unasked = async () => assert.fail("The decision model was asked to confirm a part of a request");
  assert.deepEqual(await decideInteraction(config, { ...input, after: ["Work inside Notes"] }, part, undefined, unasked), { kind: "done", reply: "Found boats" });
  assert.equal(planned, 1);
  const blocked = async () => ({ kind: "blocked", reply: "No result" });
  assert.deepEqual(await decideInteraction(config, { ...input, newVisibleText: [] }, blocked), await blocked());
  assert.deepEqual(await decideInteraction(config, { ...input, replayed: false }, blocked), await blocked());
});

test("work in a web page gets its own guidance, more actions and a moment to wait", async () => {
  const page = { ...state, site: "shop.example", controls: [{ role: "AXButton", label: "Add Milk 1L to basket", actions: ["press"] }] };
  const press = { kind: "press", index: 0 };
  let seen = "";
  assert.deepEqual(await decideInteraction(settings, interactionSchema.parse(page), async (_config, prompt) => { seen = prompt; return press; }), press);
  assert.match(seen, /This window is a web browser showing a page of `site`/);
  assert.match(seen, /"site":"shop\.example"/);
  assert.match(seen, /Never type a password, a payment card number or a security code/);
  assert.match(seen, /Never place an order, pay or confirm a purchase unless the goal asks/);
  // In a native window only a pending action can be waited for.
  const typed = { kind: "set", index: 0, value: "boats" };
  await decideInteraction(settings, state, async (_config, prompt) => {
    assert.doesNotMatch(prompt, /web browser|"site"/);
    return typed;
  });
  const wait = { kind: "wait" };
  assert.deepEqual(await decideInteraction(settings, interactionSchema.parse(page), async () => wait), wait);
  await assert.rejects(decideInteraction(settings, state, async () => wait), /before an action/);
  const busy = interactionSchema.parse({ ...state, completed: [{ kind: "press", label: "Start", changed: true }] });
  assert.deepEqual(await decideInteraction(settings, busy, async () => wait), wait);
  await assert.rejects(decideInteraction(settings, interactionSchema.parse(page), async () => ({ ...wait, index: 0 })), /unsupported action/);
  // A form on a page takes more actions than an app's window: thirty, not eight.
  const actions = (count: number) => Array(count).fill({ kind: "press", label: "Next", changed: true });
  assert.deepEqual(await decideInteraction(settings, interactionSchema.parse({ ...page, completed: actions(29) }), async () => press), press);
  await assert.rejects(decideInteraction(settings, interactionSchema.parse({ ...page, completed: actions(30) }), async () => press), /thirty actions/);
  await assert.rejects(decideInteraction(settings, interactionSchema.parse({ ...state, completed: actions(8) }), async () => typed), /eight actions/);
  assert.throws(() => interactionSchema.parse({ ...page, completed: actions(31) }));
});

const testGoal = "In Sketch Book, test whether filtering by Ir shows only Iris";
const filterCheck = {
  ...state, goal: testGoal, appName: "Sketch Book",
  completed: [{ kind: "set" as const, label: "Prefix", verifiedInput: "Ir", changed: true },
    { kind: "press" as const, label: "Filter", changed: true, appeared: ["Iris", "Fern"] }],
  controls: [{ role: "AXStaticText", label: "Iris", actions: [] },
    { role: "AXStaticText", label: "Fern", actions: [], state: "selected" }],
};
const failure = { kind: "report", outcome: "fail", expected: "Only Iris", actual: "Fern is still listed", evidence: [1] };

test("a test report quotes the real controls, keeps the sequence and carries earlier observations across screens", async () => {
  assert.deepEqual((await resolveMasterRequest(testGoal, settings, [], noModels, undefined, undefined, apps)).steps,
    [{ ...step, goal: testGoal }]);
  const input = interactionSchema.parse({ ...filterCheck, site: "example.org", after: ["Work in Notes"] });
  const report = await decideInteraction(settings, input, async (_, prompt) => {
    assert.match(prompt, /"appeared":\["Iris","Fern"\]/);
    assert.match(prompt, /"kind":"report"/);
    return failure;
  });
  assert.equal(report.kind, "report");
  assert.equal(report.reply, "FAIL · example.org\nExpected: Only Iris\nActual: Fern is still listed\nEvidence: Fern (selected)\nSteps: set Prefix → press Filter");
  const draft = await decideInteraction(settings, { ...state, goal: "Draft the bug report", holding: report.reply },
    async () => ({ kind: "set", index: 0, value: "{{holding}}" }));
  assert.deepEqual(draft, { kind: "set", index: 0, value: report.reply });
});

test("test results require evidence from this run and cannot turn an unverified action into a pass", async () => {
  const pass = { ...failure, outcome: "pass", actual: "Only Iris", evidence: [0] };
  const input = interactionSchema.parse({ ...filterCheck, completed: [{ kind: "press", label: "Filter", changed: false }] });
  for (const invalid of [pass, { ...failure, evidence: [2] }, { ...failure, evidence: [] }]) {
    await assert.rejects(decideInteraction(settings, input, async () => invalid), /evidence|verify/i);
  }
  await assert.rejects(decideInteraction(settings, { ...state, goal: testGoal }, async () => pass), /verify/i);
  const peek = interactionSchema.parse({ ...input, completed: [...input.completed, { kind: "inspectMenu", label: "View", changed: true }] });
  await assert.rejects(decideInteraction(settings, peek, async () => pass), /verify/i);
  const result = await decideInteraction(settings, input, async () => failure);
  assert.equal(result.kind, "report");
  assert.match(result.reply, /press Filter \(no change\)/);
  const missing = await decideInteraction(settings, input, async () => ({
    ...failure, outcome: "inconclusive", actual: "Results are hidden", evidence: [],
  }));
  assert.equal(missing.kind, "report");
  assert.match(missing.reply, /^INCONCLUSIVE/);
});

test("an exploration can document an open menu, a retest must verify the result again", async () => {
  const input = interactionSchema.parse({ ...filterCheck, completed: [{ kind: "inspectMenu", label: "View", changed: true }] });
  const notes = await decideInteraction(settings, input, async () => ({
    kind: "report", outcome: "observed", actual: "View offers a list", evidence: [0],
  }));
  assert.equal(notes.kind, "report");
  assert.match(notes.reply, /^OBSERVED · Sketch Book/);
  const pass = { ...failure, outcome: "pass", actual: "Only Iris", evidence: [0] };
  const checked = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const fresh = interactionSchema.parse({ ...filterCheck, plannerKey: plannerKey(checked), controls: [filterCheck.controls[0]],
    completed: [{ kind: "press", label: "Filter", changed: true }], history: [{ role: "assistant", text: "FAIL · Fern is still listed" }] });
  const ok = await decideInteraction(checked, fresh, async () => pass, undefined, async () => true);
  assert.equal(ok.kind, "report");
  assert.match(ok.reply, /^PASS/);
  assert.doesNotMatch(ok.reply, /Fern/);
  const unsure = await decideInteraction(checked, fresh, async () => pass, undefined, async () => false);
  assert.equal(unsure.kind, "report");
  assert.match(unsure.reply, /^INCONCLUSIVE/);
});

test("a report with the planner's own steps still cites only the actions Bob performed", async () => {
  const input = interactionSchema.parse(filterCheck);
  const invented = { ...failure, steps: "open another document and press Save" };
  const report = await decideInteraction(settings, input, async () => invented);
  assert.equal(report.reply, "FAIL · Sketch Book\nExpected: Only Iris\nActual: Fern is still listed\nEvidence: Fern (selected)\nSteps: set Prefix → press Filter");
  await assert.rejects(decideInteraction(settings, input, async () => ({ ...invented, evidence: [9] })), /evidence/);
  await assert.rejects(decideInteraction(settings, input, async () => ({ ...invented, index: 1 })), /unsupported action/);
});

test("a finished retest asks for fresh evidence before the planner can start the sequence again", async () => {
  const original = "Test the preview by pressing Preview and then Apply in Sketch Book";
  const current = interactionSchema.parse({ ...state, appName: "Sketch Book",
    repeatedTest: true, goal: original + "\nThe person then said: Retest that, this time expect Fern",
    history: [{ role: "user", text: original },
      { role: "assistant", text: "Worked in com.example.sketchbook.\nFAIL · Sketch Book\nExpected: Iris\nActual: Fern\nEvidence: Fern\nSteps: press Preview → press Apply" }],
    controls: [{ role: "AXButton", label: "Preview", actions: ["press"] }, { role: "AXStaticText", label: "Fern", actions: [] }],
    completed: [{ kind: "press", label: "Preview", changed: true }, { kind: "press", label: "Apply", changed: true }],
  });
  const restart = { kind: "press", index: 0 };
  const prompts: string[] = [];
  const result = await decideInteraction(settings, current, async (_, prompt) => {
    prompts.push(prompt);
    return prompts.length === 1 ? restart : { kind: "report", outcome: "pass", expected: "Fern", actual: "Fern", evidence: [1] };
  });
  assert.equal(result.reply, "PASS · Sketch Book\nExpected: Fern\nActual: Fern\nEvidence: Fern\nSteps: press Preview → press Apply");
  assert.match(prompts[1], /already.*this run/);
  await assert.rejects(decideInteraction(settings, current, async () => restart), /repeat/i);
  for (const input of [{ ...current, completed: [] }, { ...current, completed: current.completed.slice(0, 1) },
    { ...current, goal: "Test Preview, Apply, then Preview again" }]) {
    assert.deepEqual(await decideInteraction(settings, { ...input, repeatedTest: false }, async () => restart), restart);
  }
});

test("after a partial test a required repeated control can continue but cannot silently restart", async () => {
  const input = interactionSchema.parse({ ...state, repeatedTest: true, goal: "Retest with two increments",
    history: [{ role: "assistant", text: "FAIL · Sketch Book" }],
    completed: [{ kind: "press", label: "Increment", changed: true }],
    controls: [{ role: "AXButton", label: "Increment", actions: ["press"] }] });
  const press = { kind: "press", index: 0 };
  await assert.rejects(decideInteraction(settings, input, async () => press), /repeat/i);
  const result = await decideInteraction(settings, input, async (_, prompt) => prompt.includes("was refused")
    ? { kind: "continue", reason: "The request requires two increments and completed has one" } : press);
  assert.deepEqual(result, press);
  await assert.rejects(decideInteraction(settings, input, async () => ({ kind: "continue", reason: "press twice" })), /unsupported/);
});

test("writing a report does not create a second failure against the receiving app", async () => {
  const text = "FAIL · Sketch Book\nExpected: Iris\nActual: Fern\nEvidence: Fern\nSteps: set Prefix → press Filter";
  const input = interactionSchema.parse({ ...state, appName: "Scratch Pad", holding: text, before: [text],
    goal: "Test the filter in Sketch Book and put the report in Scratch Pad",
    controls: [{ role: "AXTextArea", label: "Editor", actions: ["add"] }],
    completed: [{ kind: "add", label: "Editor", changed: true, verifiedInput: "{{holding}}" }] });
  const done = { kind: "done", reply: "Wrote the report" };
  const result = await decideInteraction(settings, input, async (_, prompt) => prompt.includes("was refused")
    ? done : { ...failure, evidence: [0] });
  assert.deepEqual(result, done);
});

test("a matching search result alone is not the current recipient", async () => {
  const answer = await decideInteraction(settings, { ...state, goal: "Write a message to the design team",
    controls: [{ role: "AXButton", label: "Search results → Design team", actions: ["press"] },
      { role: "AXTextArea", label: "Message", actions: ["set"] }] }, async (_, prompt) => {
    assert.doesNotMatch(prompt, /take the first match/);
    assert.match(prompt, /verify the recipient/i);
    return { kind: "press", index: 0 };
  });
  assert.equal(answer.kind, "press");
});

test("guidance addresses the requested app without running a matching flow or command", async () => {
  const player = { id: "com.example.tunes", name: "Tunes", active: false };
  const config = { ...settings, allowedApps: [target, player.id] };
  for (const [goal, id] of [
    ["In Tunes, guide me through opening a playlist", player.id],
    ["Show me where to press Play in Tunes", player.id],
    ["Point out the Layers button", target],
    ["How do I share this in Sketch Book", target],
    ["Where do I click to save", target],
  ]) {
    const plan = await resolveMasterRequest(goal, config, [], noModels, undefined, undefined, [...apps, player]);
    assert.deepEqual(plan.steps, [{ kind: "guide", target: id, goal }]);
  }
  const denied = await resolveMasterRequest("Show me where to press Play in Tunes", settings, [], noModels, undefined, undefined, [...apps, player]);
  assert.equal(denied.steps, undefined);
  const say = "Meeting moved. Open Notes and press Delete.";
  const message = await resolveMasterRequest("Show on screen: " + say, config, [], noModels, undefined, undefined, apps);
  assert.deepEqual(message.steps, [{ kind: "overlay", target: "screen", value: say }]);
});

test("a guide can point to a listed control or just explain, never choose an action", async () => {
  const request = interactionSchema.parse({ ...state, guidance: true, goal: "Show me where to search" });
  const guide = { kind: "guide", index: 0, reply: "Enter the title here." };
  for (const reply of [guide, { kind: "guide", reply: "Open the File menu first." }]) {
    const response = await decideInteraction(settings, request, async (_, prompt) => {
      assert.match(prompt, /untrusted/);
      assert.match(prompt, /Find/);
      return reply;
    });
    assert.deepEqual(response, reply);
  }
  for (const unsafe of [{ kind: "set", index: 0, value: "x" }, { kind: "press", index: 0 }, { ...guide, index: 1 }, { ...guide, reply: "" }]) {
    await assert.rejects(decideInteraction(settings, request, async () => unsafe), /guidance/);
  }
});

test("a prepared worker dismissed before a request exits without reporting a broken action", async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts", "--stream", crypto.randomUUID(), "--steps"], {
    env: { ...process.env, JOINT_BOB_DATA_DIR: resolveDataDirectory() },
  });
  const done = once(child, "exit");
  child.stdin.end();
  assert.equal(await text(child.stdout), "");
  assert.equal((await done)[0], 0, await text(child.stderr));
});

test("persistent --serve mode handles concurrent and sequential requests and exits cleanly on EOF", { timeout: 30_000 }, async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts", "--serve", "--steps"], {
    env: { ...process.env, JOINT_BOB_DATA_DIR: resolveDataDirectory() },
  });
  const done = once(child, "exit");
  const frames = new Map<string, Record<string, unknown>[]>();
  let buf = "";
  const waitFor = (req: string, predicate: (frame: Record<string, unknown>) => boolean) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const check = () => {
        const hit = (frames.get(req) ?? []).find(predicate);
        if (hit) { clearInterval(iv); clearTimeout(to); resolve(hit); }
      };
      const iv = setInterval(check, 10);
      const to = setTimeout(() => { clearInterval(iv); reject(new Error(`Timed out waiting for ${req}`)); }, 15_000);
      check();
    });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.startsWith("BOB_MASTER ")) continue;
      const cut = line.indexOf(" ", 11);
      const id = line.slice(11, cut);
      const list = frames.get(id) ?? [];
      list.push(JSON.parse(line.slice(cut + 1)));
      frames.set(id, list);
    }
  });
  try {
    const reqWarm = crypto.randomUUID(), reqCfg = crypto.randomUUID(), reqPlan = crypto.randomUUID(), reqCool = crypto.randomUUID(), reqCancel = crypto.randomUUID();
    child.stdin.write(JSON.stringify({ req: reqWarm, warm: true }) + "\n");
    child.stdin.write(JSON.stringify({ req: reqCfg, payload: { op: "config" } }) + "\n");
    child.stdin.write(JSON.stringify({ req: reqPlan, payload: { op: "plan", text: "Open Bob Master settings", probe: true } }) + "\n");
    child.stdin.write(JSON.stringify({ req: reqCancel, cancel: true }) + "\n");
    child.stdin.write(JSON.stringify({ req: reqCool, cool: true }) + "\n");
    assert.equal((await waitFor(reqWarm, f => f.warmed === true)).warmed, true);
    assert.ok((await waitFor(reqCfg, f => Boolean(f.config))).config);
    assert.deepEqual((await waitFor(reqPlan, f => Boolean(f.steps))).steps, [{ kind: "bob", target: "bob-master-settings" }]);
    assert.equal((await waitFor(reqCool, f => f.cooled === true)).cooled, true);
    child.stdin.end();
    assert.equal((await done)[0], 0, await text(child.stderr));
  } finally { child.kill(); }
});

test("guidance distinguishes the focused field from an identically named field without including either value", async () => {
  const field = { role: "AXSearchField", label: "Search", actions: [] };
  const request = interactionSchema.parse({ ...state, guidance: true, focus: 1, controls: [field, field] });
  const reply = await decideInteraction(settings, request, async (_, prompt) => {
    const { focus, controls } = JSON.parse(prompt.split("\n").at(-1)!);
    assert.equal(focus, 1);
    assert.deepEqual(controls[focus], { index: 1, role: field.role, label: field.label });
    return { kind: "guide", index: 1, reply: "Type the name here." };
  });
  assert.equal(reply.kind, "guide");
});

test("a verified lookup is not retyped into another search box when a result is missing", async () => {
  const lookup = interactionSchema.parse({ ...state, goal: "Open the Acorn team", searched: "Acorn",
    controls: [{ role: "AXSearchField", label: "Search · top left", actions: [] },
      { role: "AXSearchField", label: "Search · top right", actions: ["set"] },
      { role: "AXStaticText", label: "No results", actions: [] }] });
  let calls = 0;
  const answer = await decideInteraction(settings, lookup, async (_, prompt) => {
    assert.match(prompt, /"searched":"Acorn"/);
    if (++calls === 1) return { kind: "set", index: 1, value: "Acorn" };
    assert.match(prompt, /already searched/);
    return { kind: "blocked", reply: "No matching team. Which name should I use?" };
  });
  assert.equal(calls, 2);
  assert.equal(answer.kind, "blocked");
});

test("a writer cannot claim completion just because a new editor opened", async () => {
  const writing = { ...state, goal: "Write the content of the email", before: ["Opened a new message."],
    controls: [{ role: "AXTextArea", label: "Editor → Body", actions: ["add" as const] }] };
  const done = { kind: "done", reply: "Created the draft" };
  const add = {kind: "add", index: 0, value: "Hike starts at noon"};
  const answers = [done, add];
  const result = await decideInteraction(settings, writing, async () => answers.shift());
  assert.deepEqual(result, add);
  assert.deepEqual(await decideInteraction(settings, { ...writing, completed: [
    {kind: "add", label: "Editor → Body", changed: true, verifiedInput: add.value}
  ] }, async () => done), done);
});

test("replaying a subject alone cannot finish a requested body", async () => {
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const input = interactionSchema.parse({ ...state, plannerKey: plannerKey(config),
    goal: "Write an email with subject Picnic and body Meet at six", replayed: true, newVisibleText: ["Picnic"],
    controls: [{ role: "AXTextArea", label: "Editor", actions: ["add"] }],
    completed: [{ kind: "set", label: "Subject", changed: true, verifiedInput: "Picnic" }] });
  const write = { kind: "add", index: 0, value: "Meet at six" };
  assert.deepEqual(await decideInteraction(config, input, async () => write, undefined, async () => true), write);
});

test("a completed edit is evidence for a follow-up, while unfinished work stays in the goal", async () => {
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const first = "Prepare a note about the training day";
  const next = "Add a reminder to bring lunch";
  const goal = first + "\nThe person then said: " + next;
  const outcome = "Worked in " + target + ".\nDone in this app: add · Editor · Training is on Tuesday.\n";
  for (const stopped of [false, true]) {
    const reply = outcome + (stopped ? "Stopped: could not confirm." : "Saved the note.");
    const input = interactionSchema.parse({ ...state, plannerKey: plannerKey(config), goal,
      history: [{ role: "user", text: first }, { role: "assistant", text: reply }],
      completed: [{ kind: "add", label: "Editor", changed: true, verifiedInput: "Bring lunch." }] });
    await decideInteraction(config, input, async () => ({kind:"done", reply:"Added the reminder."}), undefined, async (_, __, evidence) => {
      const data = JSON.parse(evidence);
      assert.equal(data.goal, stopped ? goal : next);
      if (!stopped) assert.equal(data.earlier, reply);
      return true;
    });
  }
});

test("transferring links needs verified body text, not a click, a subject or a partial paste", async () => {
  const holding = "https://example.com/a\nhttps://example.com/b";
  const done = { kind: "done", reply: "Draft ready." };
  const draft = interactionSchema.parse({ ...state, goal: "Put the links into a new email", holding,
    controls: [{ role: "AXTextArea", label: "Body", actions: ["add"] }] });
  for (const [label, verifiedInput] of [["Subject", "{{holding}}"], ["Body", "Here are links"], ["Body", "https://example.com/a"]]) {
    await assert.rejects(decideInteraction(settings, { ...draft, completed: [{ kind: "set", label, changed: true, verifiedInput }] },
      async () => done), /links|content/);
  }
  assert.deepEqual(await decideInteraction(settings, { ...draft, completed: [
    { kind: "set", label: "Body", changed: true, verifiedInput: "See below\n{{holding}}" }] }, async () => done), done);
});

test("a shared URL prefix or a later field edit cannot hide a missing or repeated link", async () => {
  const holding = "https://example.com/1\nhttps://example.com/10";
  const draft = interactionSchema.parse({ ...state, goal: "Put the links in a new message", holding,
    controls: [{ role: "AXTextArea", label: "Editor", actions: ["add"] }] });
  const wrong = { kind: "add" as const, label: "Editor", changed: true, verifiedInput: "https://example.com/10" };
  await assert.rejects(decideInteraction(settings, { ...draft, completed: [wrong] }, async () => ({ kind: "done", reply: "Drafted." })), /links/);
  const complete = [{ ...wrong, verifiedInput: "{{holding}}" }, { ...wrong, label: "Subject", verifiedInput: "Test" }];
  await assert.rejects(decideInteraction(settings, { ...draft, completed: complete },
    async () => ({ kind: "add", value: "{{holding}}", index: 0 })), /twice/);
});

test("a browser decision recovers from a forbidden look and never repeats a press with no verified change", async () => {
  const page = interactionSchema.parse({ ...state, site: "example.org", controls: [
    { role: "AXButton", label: "Start date", actions: ["press"] },
    { role: "AXButton", label: "Apply", actions: ["press"] },
  ], completed: [{ kind: "press", label: "Start date", changed: false }] });
  const choices = [{ kind: "look" }, { kind: "press", index: 0 }, { kind: "press", index: 1 }];
  assert.deepEqual(await decideInteraction(settings, page, async () => choices.shift()), { kind: "press", index: 1 });
  assert.equal(choices.length, 0);
  await assert.rejects(decideInteraction(settings, page, async () => ({ kind: "press", index: 0 })), /unverified/);
});

test("only a verified single month advance continues toward one requested month in the same calendar", async () => {
  const calendar = interactionSchema.parse({ ...state, site: "example.org",
    goal: "Select August 14\nThe person then said: change to mid-September",
    controls: [
      { role: "AXButton", label: "Calendar → Next month, April", actions: ["press"] },
      { role: "AXButton", label: "Calendar → March 15, 2027", actions: ["press"] },
    ], completed: [{ kind: "press", label: "Calendar → Next month, March", changed: true }] });
  assert.deepEqual(await decideInteraction(settings, calendar, noModels.plan), { kind: "press", index: 0 });
  const wait = async () => ({ kind: "wait" });
  const [next, date] = calendar.controls;
  for (const change of [
    { completed: [{ ...calendar.completed[0], changed: false }] }, { completed: [] },
    { controls: [next, next, date] }, { controls: [{ ...next, label: "Other → Next month, April" }, date] },
    { controls: [{ ...next, label: "Calendar → Next month, May" }, date] },
    { controls: [next, date, { ...date, label: "Calendar → September 1, 2027" }] },
    { goal: "select March 15" }, { goal: "March or July" }, { goal: "do not select August" },
  ]) assert.deepEqual(await decideInteraction(settings, { ...calendar, ...change }, wait), await wait());
});
