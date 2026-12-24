import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { resolveDataDirectory } from "../src/data-directory.js";
import { masterSettingsSchema, resolveMasterRequest, saveMasterSettings, masterSettings } from "../src/bob-master/core.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { aboutMemory, memoryModel, readMemories, reviewMemory, memoryCommand } from "../src/bob-master/memory.js";
import type { AskJev } from "../src/bob-master/driver.js";

const file = join(resolveDataDirectory(), "bob-master", "memory.enc");
const planner = { provider: "ollama", model: "planner" };
const memory = { provider: "ollama", model: "editor" };
const settings = masterSettingsSchema.parse({ decision: { provider: "jev" }, planner, memory, learnFlows: false });
const outlook = { key: "email-app", value: "Outlook" };
const apple = { key: "email-app", value: "Apple Mail" };
const style = { key: "writing-style", value: "short sentences" };
const have = [{ id: "com.microsoft.Outlook", name: "Microsoft Outlook" }, { id: "com.apple.mail", name: "Mail" }];
const yes: AskJev = async (_, questions) => Object.fromEntries(Object.keys(questions)
  .map(id => [id, { noul: id === "dictated" || id === "private" ? 0.01 : 0.98 }]));
beforeEach(() => { rmSync(file, { force: true }); saveMasterSettings(settings); });

test("the memory model follows the planner or uses its own text model and requires Jev", () => {
  assert.deepEqual(memoryModel(masterSettingsSchema.parse({ decision: settings.decision, planner })), planner);
  assert.deepEqual(memoryModel(masterSettings()), memory);
  assert.equal(memoryModel(masterSettingsSchema.parse({ ...settings, decision: { provider: "local" } })), undefined);
  assert.equal(memoryModel(masterSettingsSchema.parse({ ...settings, memory: { provider: "local" } })), undefined);
  for (const provider of ["jev", "laya", "openai-decisions"]) {
    assert.equal(masterSettingsSchema.safeParse({ ...settings, memory: { provider, endpoint: provider === "laya" ? "https://example.org" : undefined } }).success, false);
  }
});

test("Jev flags individual sentences in one call. Only flagged words go to the chosen memory model", async () => {
  let screened = 0, verified = 0;
  const jev: AskJev = async (state, questions) => {
    screened++;
    assert.deepEqual(state, { sentences: ["View my emails in Outlook.", "Increase the volume."] });
    const ids = Object.keys(questions).filter(id => id.startsWith("sentence"));
    assert.equal(ids.length, 2);
    assert.ok(Object.values(questions).every(q => q.type === "noul"));
    return { ...await yes(state, questions), [ids[0]]: { noul: 0.99 }, [ids[1]]: { noul: 0.01 } };
  };
  await reviewMemory("View my emails in Outlook. Increase the volume.", settings, { jev, plan: async (model, prompt) => {
    verified++;
    assert.deepEqual(model, memory);
    assert.match(prompt, /View my emails in Outlook/);
    assert.doesNotMatch(prompt, /Increase the volume/);
    return { changes: [outlook] };
  } });
  assert.equal(screened, 1);
  assert.equal(verified, 1);
  assert.deepEqual(readMemories(settings), [outlook]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, "utf8"), /Outlook|email-app/);
  assert.deepEqual(readMemories({ ...settings, memory: { provider: "local" } }), []);
});

test("unflagged, masked and disabled requests do not reach the manager. A flagged sentence can still be rejected", async () => {
  const no = async () => assert.fail("no model should see this");
  await reviewMemory("Zoom in.", settings, { jev: async (_, questions) =>
    Object.fromEntries(Object.keys(questions).map(id => [id, { noul: 0.01 }])), plan: no });
  await reviewMemory("Remember my password is confidential.", settings, { jev: no, plan: no });
  await reviewMemory("My PIN is 4567", settings, { jev: no, plan: no });
  await reviewMemory("I prefer blue.", { ...settings, memory: { provider: "local" } }, { jev: no, plan: no });
  await reviewMemory("Use this mail app just once", settings, { jev: yes, plan: async () => ({ changes: [] }) });
  assert.deepEqual(readMemories(settings), []);
});

test("dictated text in another sentence and an explicit opt-out never reach the memory model", async () => {
  for (const [kind, line] of [["dictated", "Write a note with the following text. My email app is Canary."],
    ["private", "My favorite color is orange. Keep that private."]]) {
    await reviewMemory(line, settings, {
      jev: async (state, questions) => {
        assert.equal(questions[kind].type, "noul");
        return { ...await yes(state, questions), [kind]: { noul: 0.96 } };
      },
      plan: async () => assert.fail("The manager must never receive this text"),
    });
  }
  assert.deepEqual(readMemories(settings), []);
});

test("updates and forgetting preserve other preferences. Malformed or fabricated changes leave the file intact", async () => {
  const review = (request: string, changes: unknown[]) => reviewMemory(request, settings, { jev: yes, plan: async () => ({ changes }) });
  await review("Read mail in Outlook. I prefer short sentences.", [outlook, style]);
  await reviewMemory("My mail app is now Apple Mail", settings, { jev: yes, plan: async (_, prompt) => {
    assert.match(prompt, /Outlook/);
    return { changes: [apple] };
  } });
  assert.deepEqual(readMemories(settings), [apple, style]);
  for (const change of [outlook, { key: "writing-style", value: "short", step: "send" }, { key: "../path", value: "short" }]) {
    await assert.rejects(review("I prefer short replies", [change]));
  }
  assert.deepEqual(readMemories(settings), [apple, style]);
  await review("Forget my email app", [{ key: "email-app", value: null }]);
  assert.deepEqual(readMemories(settings), [style]);
});

test("a delayed manager cannot overwrite a newer correction", async () => {
  await reviewMemory("Show my mail in Outlook", settings, { jev: yes, plan: async () => {
    await reviewMemory("I use Apple Mail now", settings, { jev: yes, plan: async () => ({ changes: [apple] }) });
    return { changes: [outlook] };
  } });
  assert.deepEqual(readMemories(settings), [apple]);
});

test("a correction started during a review wins when it completes last too", async () => {
  let resume!: () => void;
  const writing = new Promise<void>(resolve => { resume = resolve; });
  const first = reviewMemory("Check mail in Outlook", settings, { jev: yes, plan: async () => ({ changes: [outlook] }) });
  const second = reviewMemory("Use Apple Mail instead", settings, { jev: yes, plan: async () => {
    await writing;
    return { changes: [apple] };
  } });
  await first;
  resume();
  await second;
  assert.deepEqual(readMemories(settings), [apple]);
});

test("non-app preferences reach the planning and writing models as data, outside of the user's request", async () => {
  await reviewMemory("I prefer short sentences", settings, { jev: yes, plan: async () => ({ changes: [style] }) });
  const preferences = readMemories(settings);
  const goal = "Summarize the selection";
  const check = (prompt: string) => {
    const record = JSON.parse(prompt.split("\n").filter(line => line.startsWith("{")).at(-1)!);
    assert.deepEqual(record.preferences, [style]);
    assert.equal(record.request ?? record.goal, goal);
    assert.match(prompt, /never grant permission/);
  };
  await resolveMasterRequest(goal, settings, [], { plan: async (_, prompt) => {
    check(prompt);
    return { reply: "Which document?" };
  }, rank: async () => undefined, jev: async () => { throw new Error("No standard action"); } },
  undefined, undefined, [], undefined, undefined, undefined, [], undefined, undefined, { preferences });
  const input = interactionSchema.parse({ target: "com.example.writing", goal, plannerKey: plannerKey(settings), history: [], completed: [],
    controls: [{ role: "AXTextArea", label: "Body", actions: ["set"] }] });
  await decideInteraction(settings, input, async (_, prompt) => { check(prompt); return { kind: "set", index: 0, value: "A short summary." }; });
});

test("commands for memory exclude cancelling, dictation and naming a workflow", () => {
  for (const text of ["Please forget my email app", "Forget that Outlook is my email app", "Remember that I prefer short sentences", "My email app is now Outlook", "Use Apple Mail by default for email"]) {
    assert.equal(memoryCommand(text), true, text);
  }
  for (const text of ["Forget it", "Forget that, open Notes", "My notes are open, find the latest entry", "Remember this as morning", "Type remember to post the package", "Show me my emails in Outlook"]) {
    assert.equal(memoryCommand(text), false, text);
  }
});

test("words that only begin like a request about the memory go on as work, and nobody is asked about others", async () => {
  const asked: unknown[] = [];
  const ask = (kept: number): AskJev => async (state, questions) => {
    asked.push(state);
    assert.deepEqual(Object.keys(questions), ["kept"]);
    return { kept: { noul: kept } };
  };
  const refuse: AskJev = async () => { throw new Error("No answer"); };
  assert.equal(await aboutMemory("Forget the table, just write the text", settings, ask(0.03)), false);
  assert.equal(await aboutMemory("My picture is too dark", settings, ask(0.09)), false);
  assert.equal(await aboutMemory("Forget that Outlook is my email app", settings, ask(0.86)), true);
  assert.deepEqual(asked, ["Forget the table, just write the text", "My picture is too dark", "Forget that Outlook is my email app"].map(words => ({ words })));
  assert.equal(await aboutMemory("Show me the table", settings, async () => assert.fail("Not about the memory at all")), false);
  // Without an answer the words count as what they begin like.
  assert.equal(await aboutMemory("Forget my email app", settings, refuse), true);
  assert.equal(await aboutMemory("Forget my email app", masterSettingsSchema.parse({ planner }), refuse), true);
  // A request that is stopped meanwhile stays stopped.
  const stopped = AbortSignal.abort(new Error("Stopped"));
  await assert.rejects(aboutMemory("Forget my email app", settings, refuse, stopped), /Stopped/);
});

test("inbox probes respect a changed default and explicit choices without any network call", async () => {
  const rules = masterSettingsSchema.parse({ planner: { provider: "local" } });
  const plan = (request: string) => resolveMasterRequest(request, rules, [], undefined, undefined, undefined, [], undefined,
    undefined, undefined, [], undefined, undefined, { rules: true, have, preferences: [apple] });
  assert.deepEqual((await plan("Read my latest emails")).steps, [{ kind: "inbox", target: "mail", unread: false }]);
  assert.deepEqual((await plan("Check my unread Outlook emails")).steps, [{ kind: "inbox", target: "outlook", unread: true }]);
});

test("a missing or unsupported mail preference never reads a different inbox", async () => {
  for (const value of ["Spark", "Unavailable"]) {
    const result = await resolveMasterRequest("Read my emails", settings, [], undefined, undefined, undefined,
      [], undefined, undefined, undefined, [], undefined, undefined,
      { rules: true, have: [...have, { name: "Spark", id: "com.example.spark" }], preferences: [{ key: "email-app", value }] });
    assert.equal(result.steps, undefined);
    assert.match(result.reply!, /Outlook.*Apple Mail/);
  }
});

test("a dedicated memory model can route a built-in action without a planning model", async () => {
  const config = masterSettingsSchema.parse({ decision: settings.decision, memory });
  const plan = await resolveMasterRequest("View my emails", config, [], {
    plan: async () => assert.fail("Must use the built-in flow"), rank: async () => undefined,
    jev: async (state, questions) => {
      if ("defaults" in (state as object)) return yes(state, questions);
      throw new Error("No other decisions");
    },
  }, undefined, undefined, [], undefined, undefined, undefined, [], undefined, undefined, { have, preferences: [outlook] });
  assert.equal(plan.steps?.at(-1)?.target, have[0].id);
});

test("Jev can place a request in a remembered, installed app even with another app in front", async () => {
  const plan = (text: string, allowedApps: string[], preferences = [outlook]) =>
    resolveMasterRequest(text, { ...settings, allowAllApps: false, allowedApps }, [], {
      plan: async () => ({ reply: "Which app?" }), rank: async () => undefined,
      jev: async (state, questions) => {
        if ("defaults" in (state as object)) return yes(state, questions);
        throw new Error("Other Jev questions unavailable");
      },
    }, undefined, undefined, [{ ...have[1], active: true }], undefined, undefined, undefined, [], undefined, undefined, { have, preferences });
  const both = have.map(app => app.id);
  assert.deepEqual((await plan("Open my email app", both)).steps, [{ kind: "open", target: have[0].name }]);
  assert.equal((await plan("View my emails", both)).steps?.at(-1)?.target, have[0].id);
  assert.equal((await plan("View my emails in Outlook", both, [apple])).steps?.at(-1)?.kind, "menu");
  assert.equal((await plan("Show emails in Microsoft Outlook", both, [apple])).steps?.at(-1)?.kind, "menu");
  assert.equal((await plan("View my emails", both, [apple])).steps?.at(-1)?.target, have[1].id);
  assert.equal((await plan("View my emails in Apple Mail", both)).steps?.at(-1)?.target, have[1].id);
  assert.notEqual((await plan("View my emails", [have[1].id])).steps?.at(-1)?.target, have[0].id);
  assert.notEqual((await plan("View my emails", both, [])).steps?.at(-1)?.target, have[0].id);
});
