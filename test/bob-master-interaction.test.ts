import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { resolveDataDirectory } from "../src/data-directory.js";
import { test } from "node:test";
import { masterSettings, saveMasterSettings, masterSettingsSchema, rememberMasterWorkflow, resolveMasterRequest } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";
import type { Check } from "../src/bob-master/providers.js";
import { today } from "../src/bob-master/calendar.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { normalizeStructuredArgs } from "../src/bob-master/schemas.js";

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
// Bob found no next step: he says so, and the person's next words go on from there.
const stuck = async (answer: ReturnType<typeof decideInteraction>, said: RegExp, message?: string) => {
  const { kind, reply } = await answer as { kind: string; reply?: string };
  assert.equal(kind, "blocked", message);
  assert.match(reply!, said, message);
};
// What a question to the decision model says, with criteria or without.
const asksOf = (question: Check) => typeof question === "string" ? question : question.instructions;
// What the planning model is told besides the controls, which follow one a line.
const situation = (prompt: string) => JSON.parse(prompt.split("\n").filter(line => line.startsWith("{")).at(-1)!);

test("a page that only has to be read needs no planner, and Bob goes on to the next app by himself", async () => {
  const read = { kind: "collect" as const, label: "Page text", changed: true }, next = ["Work inside TextEdit"], reply = "Read en.wikipedia.org.";
  const page = (goal: string, more: object = {}) => interactionSchema.parse({ ...state, goal, site: "en.wikipedia.org", after: next, usedLater: true,
    controls: [{ role: "AXMenuBarItem", label: "Safari", actions: ["inspectMenu"] }, { role: "AXLink", label: "History", actions: ["press"] }], ...more });
  const unasked = async () => assert.fail("the planner was asked");
  for (const goal of ["Write a short summary of this article in TextEdit", "Open TextEdit and write three questions about this article", "Read this page and then make a list of its places in Notes",
    "Copy this article into Notes", "Add this video to my notes"]) {
    assert.deepEqual(await decideInteraction(settings, page(goal), unasked), { kind: "collect", reply }, goal);
  }
  // Work in the page itself, a page that gave no text, or nothing to do in another app is for the planner.
  const press = async () => ({ kind: "press", index: 1, label: "History" });
  for (const input of [page("Open the first link on this page and copy its title into Notes"), page("Copy the last comment on this video into Notes"),
    page("Write a summary of this article in Notes and then close the page"), page("Copy this article into Notes", { completed: [{ ...read, changed: false, problem: "It changed" }] }),
    page("Write a summary of this article", { after: undefined, usedLater: undefined }), page("Tell me what this article says and open Notes", { after: ["Opening Notes…"], usedLater: undefined })]) {
    assert.equal((await decideInteraction(settings, input, press)).kind, "press", input.goal);
  }
  // With the text collected, going to the next app is Bob's part. A press in the page is still the planner's.
  const collected = page("Open the first link on this page and copy its title into Notes", { completed: [read] });
  for (const wandering of [{ kind: "press", index: 0, label: "Notes" }, { kind: "raise", index: 0, label: "Notes" }, { kind: "inspectMenu", index: 0, label: "Safari" }, { kind: "wait" },
    { kind: "continue", reason: "Notes is next" }, { kind: "collect" }]) {
    let asked = 0;
    assert.equal((await decideInteraction(settings, collected, async () => { asked++; return wandering; })).kind, "done", wandering.kind);
    assert.equal(asked, 1);
  }
  assert.equal((await decideInteraction(settings, collected, press)).kind, "press");
  assert.equal((await decideInteraction(settings, { ...collected, after: undefined }, async () => ({ kind: "wait" }))).kind, "wait");
});

test("two places are compared with one look at the first: the decision model says when its text is all that is needed", async () => {
  const judged: { question: any; evidence: any; yes?: number }[] = [];
  const says = (answer?: boolean): any => async (_: unknown, question: unknown, evidence: string, _signal: unknown, yes?: number) => {
    judged.push({ question, evidence: JSON.parse(evidence), yes });
    return answer;
  };
  const shop = (more: object = {}) => interactionSchema.parse({ ...state, goal: "Compare the price of a lamp at Lamp House and Light Barn", site: "lamps.example.com",
    after: ["Opening barn.example.com…", "Work inside Safari"], usedLater: true, controls: [{ role: "AXMenuBarItem", label: "Safari", actions: ["inspectMenu"] },
      { role: "AXCheckBox", label: "In stock", actions: ["press"], state: "on" }, { role: "AXRow", label: "Reading Lamp", actions: ["press"], more: "$20" }], ...more });
  const unasked = async () => assert.fail("the planner was asked"), press = async () => ({ kind: "press", index: 2, label: "Reading Lamp" });
  const reply = "Read lamps.example.com.", searched = { kind: "press" as const, label: "Search", changed: true, appeared: ["Results"] };
  assert.deepEqual(await decideInteraction(settings, shop({ completed: [searched] }), unasked, undefined, says(true)), { kind: "collect", reply });
  assert.deepEqual(judged[0].evidence, { goal: shop().goal, place: "lamps.example.com", completed: [{ kind: "press", label: "Search", changed: true }],
    after: shop().after, shown: ["In stock (on)", "Reading Lamp, $20"] });
  assert.match(judged[0].question.criteria.false, /not in `completed` yet/);
  assert.equal(judged[0].yes, 0.6);
  // The planner collected the text itself: the work there is over.
  assert.deepEqual(await decideInteraction(settings, shop({ completed: [{ kind: "collect", label: "Page text", changed: true }] }), unasked, undefined, says(true)), { kind: "done", reply });
  // Something is left to do, or the decision model is not sure or gives no answer.
  for (const answer of [false, undefined]) assert.equal((await decideInteraction(settings, shop(), press, undefined, says(answer))).kind, "press");
  assert.equal((await decideInteraction(settings, shop(), press, undefined, (async () => { throw new Error("offline"); }) as any)).kind, "press");
  // A step that is there to read the page needs no judge.
  assert.deepEqual(await decideInteraction(settings, shop({ goal: "Take the text of this page along." }), unasked, undefined, says(false)), { kind: "collect", reply });
  // Nobody asks after typing, which has something follow it, after a press that did nothing, or where no later window takes a text.
  const textIsAll = judged[0].question;
  judged.length = 0;
  for (const input of [shop({ completed: [{ kind: "set", label: "Search", changed: true }] }), shop({ completed: [{ ...searched, changed: false }] }), shop({ usedLater: undefined })]) {
    assert.equal((await decideInteraction(settings, input, press, undefined, says(true))).kind, "press");
  }
  assert.ok(judged.every(({ question }) => question !== textIsAll));
});

test("a question about an app's window is answered from what it shows, and what is not there is looked for", async () => {
  const forms: { form?: string; picture?: unknown; prompt: string }[] = [], judged: { question: any; evidence: any; yes?: number }[] = [];
  const says = (answer?: boolean): any => async (_: unknown, question: unknown, evidence: string, _signal: unknown, yes?: number) => {
    judged.push({ question, evidence: JSON.parse(evidence), yes });
    return answer;
  };
  const next = { kind: "press", index: 1, label: "Next day" };
  const planner = (answer: object): any => async (_: unknown, prompt: string, _signal: unknown, _json: unknown, _part: unknown, picture: unknown, form: string) => {
    forms.push({ form, picture, prompt });
    return form === "readWindow" ? answer : next;
  };
  const day = (goal: string, more: object = {}) => interactionSchema.parse({ ...state, goal, appName: "Paper Planner", before: ["Showing Monday, January 4 in Paper Planner."],
    controls: [{ role: "AXMenuBarItem", label: "View", actions: ["inspectMenu"] }, { role: "AXButton", label: "Next day", actions: ["press"] },
      { role: "AXGroup", label: "Mon, 4 Jan → Boat inspection", actions: ["press"] }], ...more });
  const goal = "What do I have on Monday", told = { seen: "Boat inspection at 15:30", answered: true, reply: "The boat inspection at 15:30." };
  // Bob turned the calendar to that day. The model has only the answer to write, and no control to turn it on with.
  assert.deepEqual(await decideInteraction(settings, day(goal, { image: "aGk=" }), planner(told), undefined, says(true)), { kind: "done", reply: told.reply });
  assert.deepEqual(forms.map(({ form, picture }) => [form, picture]), [["readWindow", "aGk="]]);
  assert.deepEqual([judged[0].evidence, judged[0].yes], [{ goal, place: "Paper Planner", before: day(goal).before }, 0.5]);
  assert.deepEqual(JSON.parse(forms[0].prompt.split("\n").at(-1)!).shown, ["Next day", "Mon, 4 Jan → Boat inspection"]);
  // The answer is somewhere else in the app, or none came: the planner works in the window.
  for (const answer of [{ ...told, answered: false }, { ...told, reply: "" }, {}]) assert.equal((await decideInteraction(settings, day(goal), planner(answer), undefined, says(true))).kind, "press");
  // Without a picture a time that stands nowhere is made up. One that is there may be said the other way.
  assert.equal((await decideInteraction(settings, day(goal), planner(told), undefined, says(true))).kind, "press");
  const timed = day(goal, { controls: [...day(goal).controls, { role: "AXStaticText", label: "15:30", actions: [] }] });
  for (const reply of [told.reply, "The boat inspection at 3:30 PM."]) assert.deepEqual(await decideInteraction(settings, timed, planner({ ...told, reply }), undefined, says(true)), { kind: "done", reply });
  // Something is to be done as well, or Jev is not sure.
  for (const answer of [false, undefined]) assert.equal((await decideInteraction(settings, day(goal), planner(told), undefined, says(answer))).kind, "press");
  // Nobody asks where the last words hold no question, once something was done in the window, or where the work goes on in another place.
  const onlyAsks = judged[0].question, asked: unknown[] = [];
  const onlyThat: any = async (_: unknown, question: unknown) => { asked.push(question); return question === onlyAsks; };
  for (const input of [day("Move the inspection to ten"), day(goal + "\nThe person then said: Move it to ten"), day(goal, { completed: [{ kind: "press", label: "Next day", changed: true }] }), day(goal, { after: ["Work inside Notes"] })]) {
    assert.equal((await decideInteraction(settings, input, planner(told), undefined, onlyThat)).kind, "press");
  }
  assert.ok(!asked.includes(onlyAsks));
  // A question after finished work is judged by its own words, with that work beside it, and once Bob did something for the words before it as well.
  const before = "Open the plan for Monday", follows = before + "\nThe person then said: " + goal, opened = [{ kind: "press", label: "Next day", changed: true }];
  for (const more of [{}, { completed: opened, asked: { question: "", after: 1, finished: true } }]) {
    judged.length = 0;
    assert.deepEqual(await decideInteraction(settings, day(follows, { image: "aGk=", before: undefined, ...more }), planner(told), undefined, says(true)), { kind: "done", reply: told.reply });
    assert.deepEqual(judged[0].evidence, { goal, place: "Paper Planner", before: ["The person asked before: " + before] });
  }
  // Work that was stopped is still to be done, so there the whole is judged.
  judged.length = 0;
  await decideInteraction(settings, day(follows, { completed: opened, asked: { question: "", after: 1 } }), planner(told), undefined, says(true));
  assert.equal(judged.find(({ question }) => question === onlyAsks)!.evidence.goal, follows);
  // A command of the menus that opened what holds the answer is no work in the window.
  const counted = day("How many meetings do I have", { completed: [{ kind: "press", label: "View → Show Totals…", changed: true }], commands: ["View → Show Totals…"] });
  assert.deepEqual(await decideInteraction(settings, counted, planner({ ...told, reply: "One." }), undefined, says(true)), { kind: "done", reply: "One." });
});

test("at the last place of a comparison the planner only writes the answer, once the page shows what it needs", async () => {
  const held = "Reading Lamp, $20", judged: { question: any; evidence: any }[] = [], prompts: { prompt: string; form?: string; picture?: unknown }[] = [];
  const says = (answer?: boolean): any => async (_: unknown, question: unknown, evidence: string) => { judged.push({ question, evidence: JSON.parse(evidence) }); return answer; };
  const barn = (more: object = {}) => interactionSchema.parse({ ...state, goal: "Compare the price of a lamp at Lamp House and Light Barn", site: "barn.example.com", holding: held,
    before: ["Opened lamps.example.com", "Read lamps.example.com."], controls: [{ role: "AXMenuBarItem", label: "Safari", actions: ["inspectMenu"] },
      { role: "AXLink", label: "Desk Lamp", actions: ["press"], more: "$35" }], ...more });
  const planner = (answer: object): any => async (_: unknown, prompt: string, _signal: unknown, _json: unknown, _part: unknown, picture: unknown, form: string) => {
    prompts.push({ prompt, form, picture });
    return answer;
  };
  const told = { reply: "Lamp House asks $20 and Light Barn $35.", linkIndices: [] }, press = { kind: "press", index: 1, label: "Desk Lamp" };
  assert.deepEqual(await decideInteraction(settings, barn(), planner(told), undefined, says(true)), { kind: "done", reply: told.reply });
  assert.deepEqual(judged[0].evidence, { goal: barn().goal, place: "barn.example.com", before: barn().before, holding: held, completed: [], shown: ["Desk Lamp, $35"] });
  // The answer has a form of its own, and nothing of the window's controls goes with it.
  assert.equal(prompts.length, 1);
  assert.deepEqual([prompts[0].form, prompts[0].picture], ["readPage", undefined]);
  const { today: _today, ...given } = JSON.parse(prompts[0].prompt.split("\n").at(-1)!);
  assert.deepEqual(given, { goal: barn().goal, before: barn().before, holding: held, shown: ["Desk Lamp, $35"] });
  // Something is left to do there, the model gives no answer, or there is no page to answer from: the planner works in the window.
  for (const answer of [false, true]) assert.equal((await decideInteraction(settings, barn(), planner(press), undefined, says(answer))).kind, "press");
  const answerIsAll = judged[0].question, answers: any = async (_: unknown, question: unknown) => question === answerIsAll;
  for (const input of [barn({ holding: undefined }), barn({ after: ["Opening Notes…"] }), barn({ site: undefined }), barn({ completed: [{ kind: "set", label: "Search", changed: true }] })]) {
    assert.equal((await decideInteraction(settings, input, planner(press), undefined, answers)).kind, "press");
  }
});

test("a new table in a spreadsheet app comes as a workbook the planner writes", async () => {
  const questions: unknown[] = [], asked: { evidence: any; yes?: number }[] = [], prompts: string[] = [], forms: (string | undefined)[] = [];
  const says = (answer: boolean | undefined): any => async (_: unknown, question: unknown, evidence: string, _signal: unknown, yes?: number) => {
    questions.push(question);
    asked.push({ evidence: JSON.parse(evidence), yes });
    return answer;
  };
  const press = { kind: "press", index: 0, label: "Insert" }, goal = "Look up the population of three cities and make a table in Excel";
  const planner = (answer: object): any => async (_: unknown, prompt: string, _signal: unknown, _json: unknown, _part: unknown, _picture: unknown, form: string) => {
    prompts.push(prompt);
    forms.push(form);
    return form === "table" ? answer : press;
  };
  const sheet = (more: object = {}) => interactionSchema.parse({ ...state, appName: "Microsoft Excel", goal, tables: true, before: ["Read www.google.com."],
    holding: "Rome 2,8 million, Oslo 724,290", controls: [{ role: "AXRadioButton", label: "Insert", actions: ["press"] }], ...more });
  // A figure may come as a number, and a row with a value too few or too many.
  const made = { columns: ["City", "Population"], rows: [["Rome", 2800000], ["Oslo", "724290", "Norway"], ["Bergen"], [null, " 3 "]] };
  assert.deepEqual(await decideInteraction(settings, sheet(), planner(made), undefined, says(true)),
    { kind: "table", columns: made.columns, rows: [["Rome", "2800000"], ["Oslo", "724290"], ["Bergen", ""], ["", "3"]] });
  assert.deepEqual([asked, forms], [[{ evidence: { goal, place: "Microsoft Excel" }, yes: 0.5 }], ["table"]]);
  assert.equal(JSON.parse(prompts[0].split("\n").at(-1)!).holding, "Rome 2,8 million, Oslo 724,290");
  // Work in a sheet that is there, no answer from Jev, or no table from the planner: the planner works in the window.
  for (const answer of [false, undefined]) assert.equal((await decideInteraction(settings, sheet(), planner(made), undefined, says(answer))).kind, "press");
  assert.equal((await decideInteraction(settings, sheet(), planner({ columns: ["City"], rows: [] }), undefined, says(true))).kind, "press");
  // Another app has no tables to open, and once something is done in the window the work goes on there: nobody asks.
  const tableIsAll = questions[0];
  questions.length = 0;
  for (const input of [sheet({ tables: undefined }), sheet({ completed: [{ kind: "press", label: "Insert", changed: true }] })]) await decideInteraction(settings, input, planner(made), undefined, says(true));
  assert.ok(!questions.includes(tableIsAll));
});

test("a question the page in front answers takes its text and one answer of the planner", async () => {
  const judged: { question: any; evidence: any; yes?: number }[] = [], forms: (string | undefined)[] = [], prompts: string[] = [];
  const says = (...answers: (boolean | undefined)[]): any => async (_: unknown, question: unknown, evidence: string, _signal: unknown, yes?: number) => {
    judged.push({ question, evidence: JSON.parse(evidence), yes });
    return answers.length > 1 ? answers.shift() : answers[0];
  };
  const page = (goal: string, more: object = {}) => interactionSchema.parse({ ...state, goal, site: "lamps.example.com", before: ["Opened lamps.example.com"],
    controls: [{ role: "AXMenuBarItem", label: "Safari", actions: ["inspectMenu"] }, { role: "AXLink", label: "Desk Lamp", actions: ["press"], more: "$35" }], ...more });
  const press = { kind: "press", index: 1, label: "Desk Lamp" };
  const planner = (answer: object): any => async (_: unknown, prompt: string, _signal: unknown, _json: unknown, _part: unknown, _picture: unknown, form: string) => {
    prompts.push(prompt);
    forms.push(form);
    return answer;
  };
  const goal = "Go to Lamp House and tell me what the lamp costs", told = { reply: "It costs $35.", linkIndices: [] };
  // The Mac app ends its work in a window with the text it takes when the decision holds a reply. The answer is still to come here.
  assert.deepEqual(await decideInteraction(settings, page(goal), planner(press), undefined, says(true)), { kind: "collect" });
  assert.equal(forms.length, 0);
  // With the text of the page, the same question about the same page, which Jev has answered already, and then the answer.
  const read = { holding: "Desk Lamp, $35, ships on Monday", completed: [{ kind: "collect", label: "Page", changed: true }] };
  assert.deepEqual(await decideInteraction(settings, page(goal, read), planner(told), undefined, says(true)), { kind: "done", reply: told.reply });
  assert.deepEqual(judged[0], { question: judged[0].question, evidence: { goal, place: "lamps.example.com", shown: ["Desk Lamp, $35"] }, yes: 0.7 });
  assert.deepEqual(judged[1], judged[0]);
  assert.deepEqual([judged.length, forms], [2, ["readPage"]]);
  const shown = JSON.parse(prompts[0].split("\n").at(-1)!);
  assert.equal(shown.holding, read.holding);
  // "Is the shop open now?" needs the day and the time.
  assert.match(shown.today, /^[A-Z][a-z]+day \d{4}-\d\d-\d\d \d\d:\d\d$/);
  // An answer that is too long is cut.
  const long = await decideInteraction(settings, page(goal, read), planner({ ...told, reply: "Desk lamp. ".repeat(300) }), undefined, says(true));
  assert.equal(long.kind === "done" && long.reply.length, 2_000);
  // The text Bob holds from the question before is not about this page. He takes the page's own, and never answers from the other.
  const earlier = { holding: "Red Kettle, $20", heldBefore: true };
  assert.deepEqual(await decideInteraction(settings, page(goal, earlier), planner(press), undefined, says(true)), { kind: "collect" });
  [judged.length, forms.length] = [0, 0];
  assert.equal((await decideInteraction(settings, page(goal, earlier), planner(press), undefined, says(false))).kind, "press");
  assert.deepEqual([judged.length, forms.includes("readPage")], [1, false]);
  [judged.length, forms.length] = [0, 0];
  // Not sure, no answer from Jev, or a page that gave no text: the planner works in the window.
  for (const answer of [false, undefined]) assert.equal((await decideInteraction(settings, page(goal), planner(press), undefined, says(answer))).kind, "press");
  assert.equal((await decideInteraction(settings, page(goal, { completed: [{ kind: "collect", label: "Page", changed: false, problem: "It changed" }] }), planner(press), undefined, says(true))).kind, "press");
  // Something to do on the page is no question, a later place gets the text, and an app's window is no page: nobody asks.
  judged.length = 0;
  for (const input of [page("Put the first one in the cart"), page(goal, { after: ["Opening Notes…"] }), page(goal, { site: undefined }), page(goal, { completed: [{ kind: "press", label: "Menu", changed: true }] })]) {
    assert.equal((await decideInteraction(settings, input, planner(press), undefined, says(false))).kind, "press");
  }
  assert.ok(judged.every(({ yes }) => yes !== 0.7));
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
    await stuck(decideInteraction(settings, state, async () => choice), /found no way|could not work out/);
  }
  const unchanged = interactionSchema.parse({ ...state, completed: [{ kind: "confirm", label: "Find", changed: false }] });
  for (const choice of [{ kind: "done", reply: "ok" }, { kind: "confirm", index: 0 }]) {
    await stuck(decideInteraction(settings, unchanged, async () => choice), /verify|did nothing/);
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
  await stuck(decideInteraction(settings, search, async () => ({ kind: "done", reply: "Submitted." })), /verify/);
});

test("a window closed by a command remains in the evidence for the next decision", async () => {
  const closed = interactionSchema.parse({ ...state, completed: [
    { kind: "press", label: "File → Close", changed: true, closedWindow: "Trip notes" }] });
  await decideInteraction(settings, closed, async (_config, prompt) => {
    assert.equal(situation(prompt).completed[0].closedWindow, "Trip notes");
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
    assert.deepEqual([situation(prompts[1]), prompts[1].split("\n").at(-1)], [situation(prompts[0]), "0|TextField|Find|set confirm"]);
  }
  // A second slip is answered the same way. After the third the request ends.
  for (const [slips, calls] of [[2, 3], [3, 3]] as const) {
    let asked = 0;
    const answer = decideInteraction(settings, state, async () => ++asked <= slips ? { kind: "press", index: 0 } : { kind: "set", index: 0, value: "boats" });
    if (slips === 2) assert.deepEqual(await answer, { kind: "set", index: 0, value: "boats" });
    else await stuck(answer, /found no way to do that here/);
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
    await stuck(decideInteraction(settings, interactionSchema.parse(filled), async () => { asked++; return { kind: "add", index: 0, value: "{{holding}}" }; }),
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
  assert.match(prompts[0], /role DateTimeArea is a date or time field/);
  assert.equal(situation(prompts[0]).today, today());
  assert.match(prompts[1], /was refused: control 1 is a date or time field\. Write a date as 2026-12-26, a time as 14:30/);
  for (const value of ["2026-12-26", "2026-12-26 Saturday", "2026-12-26 07:00", "2026-12-26T7:00", "7:05"]) {
    assert.deepEqual(await decideInteraction(settings, event, async () => ({ kind: "set", index: 0, value })), { kind: "set", index: 0, value });
  }
  // A date written the wrong way three times ends the request, with nothing put into the field.
  await stuck(decideInteraction(settings, event, async () => ({ kind: "set", index: 1, value: "7:00 AM" })), /did not write the date the way its field takes it/);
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
    // Asked while the recognizer closes the phrase, the whole question also goes on to what only a model can do.
    assert.deepEqual((await send({ op: "plan", text: goal, apps, ahead: true })).steps, [step]);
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

test("memory spans CLI processes, receives only requests Bob understood and runs once even without flow learning", async () => {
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
    // Only the finished request changes the memory: not a probe, and not the whole question asked before its end.
    for (const early of [{ probe: true }, { probe: undefined, ahead: true }]) {
      const { config, ...rest } = await send({ ...check, ...early, text: "Forget my email app" }, [], env);
      assert(config);
      assert.deepEqual(rest, {});
    }
    for (const [status, actions] of [["ignored", turn.actions], ["interrupted", turn.actions], ["failed", []]] as const) {
      assert.deepEqual(await send({ op: "record", turn: { ...turn, id: crypto.randomUUID(), status, actions } }, [], env), {});
    }
    assert.equal((await send(check, [], env)).steps[0].target, "outlook");
    assert.deepEqual(calls, []);
    assert.deepEqual(await send({ op: "record", turn }, [], env), { memory: "Remembered. Email app: Apple Mail." });
    assert.deepEqual(await send({ op: "record", turn }, [], env), {});
    assert.equal((await send(check, [], env)).steps[0].target, "mail");
    assert.deepEqual(calls, ["jev", "manager"]);
    // A request that failed after Bob had begun on it was understood, and its words count too.
    assert.deepEqual(await send({ op: "record", turn: { ...turn, id: crypto.randomUUID(), status: "failed" } }, [], env), {});
    assert.deepEqual(calls, ["jev", "manager", "jev", "manager"]);
  } finally {
    saveMasterSettings(original);
    server.close();
    await once(server, "close");
  }
});

test("the companion CLI notes how an app works once its work there is over, and not without learning", async () => {
  const asked: string[] = [];
  const server = createServer(async (req, res) => {
    asked.push(JSON.parse(await text(req)).messages[0].content);
    const answer = asked.length === 2 ? { kind: "set", index: 0, value: "boats" } : { notes: [{ text: "The theme is in Settings under Look.", by: [1] }], gone: [] };
    res.end(JSON.stringify({ message: { content: JSON.stringify(answer) } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = masterSettings();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const config = masterSettingsSchema.parse({ planner: { ...settings.planner, endpoint: "http://127.0.0.1:" + address.port }, allowAllApps: true });
    saveMasterSettings(config);
    const turn = (status: string) => ({ id: crypto.randomUUID(), sessionId: crypto.randomUUID(), startedAt: new Date().toISOString(), request: "Make the theme dark", durationMs: 300,
      result: "The theme is dark.", actions: ["press Look"], status, planner: "fixture" });
    const work = [{ place: "com.example.paint-shed", name: "Paint Shed", goal: "Make the theme dark", done: true, looks: 4, tried: [
      { kind: "press", role: "AXMenuItem", label: "View → Colours", changed: false, problem: "It is greyed out." },
      { kind: "press", role: "AXButton", label: "Look", changed: true, brought: [{ role: "AXPopUpButton", label: "Theme" }] }, { kind: "set", role: "AXTextField", label: "Name", typed: "private-text", changed: true }] }];
    assert.deepEqual(await send({ op: "record", turn: turn("completed"), work }), { noted: "Learned about Paint Shed: The theme is in Settings under Look." });
    assert.equal(asked.length, 1);
    assert.doesNotMatch(asked[0], /private-text/);
    // The next decision there comes with the note. The work of a request that failed counts too, and what is known already is no news.
    const window = { ...state, target: "com.example.paint-shed", appName: "Paint Shed", plannerKey: plannerKey(config) };
    assert.deepEqual((await send({ op: "interact", interaction: window })).decision, { kind: "set", index: 0, value: "boats" });
    assert.match(asked[1], /"notes":\["The theme is in Settings under Look\."\]/);
    assert.deepEqual(await send({ op: "record", turn: turn("failed"), work }), {});
    assert.equal(asked.length, 3);
    for (const [status, learnFlows] of [["interrupted", true], ["completed", false]] as const) {
      saveMasterSettings({ ...config, learnFlows });
      assert.deepEqual(await send({ op: "record", turn: turn(status), work }), {});
    }
    assert.equal(asked.length, 3);
  } finally {
    saveMasterSettings(original);
    server.close();
    await once(server, "close");
  }
});

test("companion CLI plans a finished part of a sentence once the person has gone on", async () => {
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
    const jev = { JOINT_BOB_TYPESAFE_ENDPOINT: "http://127.0.0.1:" + address.port, TYPESAFE_API_KEY: "0", TYPESAFE_AI_API_KEY: "0" };
    const part = { op: "plan", text: "Open Bob Master settings", rest: "and then turn", probe: true, ahead: true };
    const settings = [{ kind: "bob", target: "bob-master-settings" }];
    saveMasterSettings(masterSettingsSchema.parse({ decision: { provider: "jev" } }));
    // Words that begin an instruction of their own need no question.
    assert.deepEqual((await send(part, [], jev)).steps, settings);
    assert.deepEqual(asked, []);
    // Of other words Jev says whether the person has gone on. What may still belong to the part starts nothing.
    const other = { ...part, rest: "and the voice" };
    assert.deepEqual((await send(other, [], jev)).steps, settings);
    assert.deepEqual(asked.map(call => [call.state, Object.keys(call.questions)]), [[{ said: part.text, next: other.rest }, ["further"]]]);
    further = 0.4;
    const waiting = await send(other, [], jev);
    assert.deepEqual([waiting.steps, waiting.route], [undefined, ["The person may still be saying this part"]]);
    // Without Jev nobody says it, so the part waits for the end of the request.
    saveMasterSettings(masterSettingsSchema.parse({}));
    assert.deepEqual((await send(part, [], jev)).steps, settings);
    assert.equal((await send(other, [], jev)).steps, undefined);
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
  await stuck(decideInteraction(settings, menu, async () => ({ kind: "press", index: 0 })), /found no way to do that here/);
  menu.completed = Array(39).fill({ kind: "press", label: "Next", changed: true });
  assert.deepEqual(await decideInteraction(settings, menu, async () => inspect), inspect);
  menu.completed = Array(40).fill({ kind: "press", label: "Next", changed: true });
  await assert.rejects(decideInteraction(settings, menu, async () => inspect), /Stopped after forty actions\. Check the app/);
  // The answer to the last action still counts.
  assert.equal((await decideInteraction(settings, menu, async () => ({ kind: "done", reply: "Added the layers" }))).kind, "done");
});

test("visual lookup needs a new observation, and clicks can only target observed text", async () => {
  const look = { kind: "look" };
  assert.deepEqual(await decideInteraction(settings, state, async () => look), look);
  const visual = interactionSchema.parse({ ...state, visual: true,
    controls: [{ role: "VisibleText", label: "Layers", actions: ["click"] }] });
  const click = { kind: "click", index: 0 };
  assert.deepEqual(await decideInteraction(settings, visual, async () => click), click);
  await stuck(decideInteraction(settings, state, async () => click), /found no way to do that here/);
  await stuck(decideInteraction(settings, visual, async () => ({ ...click, x: 123 })), /could not work out the next step/);
  await stuck(decideInteraction(settings, visual, async () => look), /already/);
});

test("a configured verifier receives evidence only after a change and can veto a false success", async () => {
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const completed = [{ kind: "press", label: "Find", changed: true }];
  const input = interactionSchema.parse({ ...state, plannerKey: plannerKey(config), completed });
  const done = async () => ({ kind: "done", reply: "Found boats" });
  assert.notEqual(input.plannerKey, state.plannerKey);
  await stuck(decideInteraction(config, input, done, undefined, async (provider, check, evidence) => {
    const question = asksOf(check);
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

test("a line break that is written out goes in as one, but not in a line of code", async () => {
  const page = interactionSchema.parse({ ...state, goal: "write about boats", controls: [{ role: "AXTextArea", label: "Page", actions: ["set", "add"] }] });
  for (const [value, text] of [["Boats\\nTwo sails", "Boats\nTwo sails"], ["Boats\\\\nTwo sails", "Boats\nTwo sails"], ['puts("Ahoy\\n");', 'puts("Ahoy\\n");'],
    ['main() {\n  puts("Ahoy" + "\\n" + "\\nBoats");\n}', 'main() {\n  puts("Ahoy" + "\\n" + "\\nBoats");\n}']]) {
    assert.deepEqual(await decideInteraction(settings, page, async () => ({ kind: "set", index: 0, value })), { kind: "set", index: 0, value: text });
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
  const collected = interactionSchema.parse({ ...draft, after: undefined, completed: [{ kind: "collect", label: "Window text", changed: true }] });
  await stuck(decideInteraction(settings, collected, async () => ({ kind: "collect" })), /same text twice/);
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
  await stuck(decideInteraction(settings, draft, async () => ({ kind: "add", index: 0 })), /could not work out the next step/);
  await stuck(decideInteraction(settings, state, async () => ({ kind: "add", index: 0, value: "boats" })), /found no way to do that here/);
  // One window shows only its own part of a request that goes on elsewhere, and a planner that saw the window judged
  // the result itself. Neither waits for Jev to confirm the whole request.
  const config = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const done = async () => ({ kind: "done", reply: "Collected the note" });
  const part = { ...state, plannerKey: plannerKey(config), completed: [{ kind: "collect", label: "Window text", changed: true }] };
  const unasked = async () => assert.fail("Jev was asked to confirm a part of a request");
  assert.deepEqual(await decideInteraction(config, interactionSchema.parse({ ...part, after: ["Work inside Notes"] }), done, undefined, unasked), await done());
  assert.deepEqual(await decideInteraction(config, interactionSchema.parse({ ...part, image: "aGVsbG8=" }), done, undefined, unasked), await done());
  await stuck(decideInteraction(config, interactionSchema.parse(part), done, undefined, async () => false), /verify/);
  // The planner reads the text Bob held by its name. Jev, which is not given what Bob holds, reads the text itself.
  const wrote = interactionSchema.parse({ ...draft, image: undefined, after: undefined, plannerKey: plannerKey(config),
    completed: [{ kind: "add", label: "Message body", changed: true, verifiedInput: "Links:\n{{holding}}" }] });
  let judged = "";
  assert.deepEqual(await decideInteraction(config, wrote, async (_config, prompt) => {
    assert.match(prompt, /"verifiedInput":"Links:\\n\{\{holding\}\}"/);
    assert.match(prompt, /A verifiedInput that holds \{\{holding\}\} says the same: all of `holding` is in that field/);
    return done();
  }, undefined, async (_provider, _question, evidence) => { if (evidence.includes("completed")) judged = evidence; return undefined; }), await done());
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
  // The next time something else may be in a place without a name, or in one read off a picture. The task stays, without
  // its way.
  for (const place of [{ kind: "add", role: "AXTextArea", label: "Editor → Unlabeled text area" }, { kind: "click", role: "VisibleText", label: "Boats" }]) {
    assert.deepEqual(rememberMasterWorkflow(settings, "art note", [{ ...learned, route: [...route, place] }]).workflows.at(-1)!.steps, [step]);
  }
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
  for (const goal of ["Click on New Layer", "Click the New Layer button", "Open the harbour drawing\nThe person then said: press New Layer"]) {
    assert.deepEqual(await decideInteraction(settings, { ...request, goal }, noModels.plan), { kind: "press", index: 0 });
  }
  // A click on an entry of a list chooses it, also where a press would open it.
  for (const actions of [["press", "showMenu", "select"], ["select"]]) {
    const entry = { role: "AXRow", label: "Harbour plans", actions, state: "unselected" };
    assert.deepEqual(await decideInteraction(settings, { ...request, goal: "Click on Harbour plans", controls: [control, entry] }, noModels.plan), { kind: "select", index: 1 });
  }
});

test("a slider goes to the number the planning model sets it to, up or down, in one action", async () => {
  const slider = (label: string, state: string, more?: string) => ({ role: "AXSlider", label, actions: ["increment", "decrement"], state, more });
  const controls = [slider("Leave after", "6", "0 to 24"), slider("Arrive before", "24", "0 to 24"), { role: "AXButton", label: "Done", actions: ["press"] }];
  const input = interactionSchema.parse({ ...state, goal: "Leave after ten and arrive before six in the evening", completed: [], controls });
  const asked = async (_: unknown, prompt: string) => {
    assert.match(prompt, /\n0\|Slider\|Leave after\|set\|6\|0 to 24\n/);
    return { kind: "set", index: 0, label: "Leave after", value: "10:00", then: [{ kind: "set", index: 1, label: "Arrive before", value: 18 }, { kind: "press", index: 2, label: "Done" }] };
  };
  assert.deepEqual(await decideInteraction(settings, input, asked), { kind: "increment", index: 0, value: "10", then: [{ kind: "decrement", index: 1, value: "18" }, { kind: "press", index: 2 }] });
  // An app of an earlier version tells no range, and takes one step at a time.
  const older = interactionSchema.parse({ ...input, controls: [slider("Leave after", "6")] });
  assert.deepEqual(await decideInteraction(settings, older, async (_: unknown, prompt: string) => {
    assert.match(prompt, /\n0\|Slider\|Leave after\|increment decrement\|6$/);
    return { kind: "increment", index: 0 };
  }), { kind: "increment", index: 0 });
});

test("a message that stands in a chat is sent by its one button, with no planner and always as something that cannot be undone", async () => {
  // Some apps put an invisible mark before the names of their buttons.
  const box = { role: "AXTextArea", label: "\u200eCompose message", actions: ["press", "set"], more: "holds text" }, button = { role: "AXButton", label: "\u200eSend", actions: ["press"] };
  const unasked = async () => assert.fail("the planner was asked"), press = { kind: "press", index: 1, irreversible: true }, set = { kind: "set", label: box.label, changed: true, verifiedInput: "The seeds arrived" };
  const chat = (goal: string, more: object = {}) => interactionSchema.parse({ ...state, appName: "Garden Chat", goal, controls: [box, button], completed: [], ...more });
  for (const goal of ["Send it", "Write that the seeds arrived\nThe person then said: OK, send the message now.", "Yes, please send it"]) {
    assert.deepEqual(await decideInteraction(settings, chat(goal), unasked), press);
  }
  assert.deepEqual(await decideInteraction(settings, chat("Write that the seeds arrived\nThe person then said: Send it", { completed: [set], asked: { question: "", after: 1, finished: true } }), unasked), press);
  // A message that was just written goes out when Jev sees nothing else left to do.
  const goal = "Tell the Garden group that the seeds arrived", asked: string[] = [], sees = (left: boolean): any => async (_: unknown, { instructions }: { instructions: string }, evidence: string) => {
    if (!instructions.includes("Is sending it all that is left")) return;
    asked.push(evidence);
    return left;
  };
  assert.deepEqual(await decideInteraction(withJev, chat(goal, { completed: [set], plannerKey: plannerKey(withJev) }), unasked, undefined, sees(true)), press);
  assert.deepEqual(asked.map(evidence => JSON.parse(evidence)), [{ goal, text: "The seeds arrived" }]);
  const wait = async () => ({ kind: "wait" });
  const planned: [string, object, boolean][] = [
    [goal, { completed: [set] }, false], ["Write the Garden group that the seeds arrived", { completed: [set] }, true], ["Send it to Dana", {}, true],
    [goal, { completed: [set], controls: [box, button, { role: "AXTextField", label: "To", actions: ["set"] }] }, true], ["Send it", { controls: [box, button, button] }, true], ["Send it", { controls: [box] }, true],
  ];
  for (const [words, more, left] of planned) {
    assert.deepEqual(await decideInteraction(withJev, chat(words, { plannerKey: plannerKey(withJev), ...more }), wait, undefined, sees(left)), { kind: "wait" });
  }
  assert.equal(asked.length, 2);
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
    assert.match(asksOf(question), /goal/);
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
    // What a field takes is asked about besides.
    const check = async (_: unknown, __: unknown, evidence: string) => { if (!JSON.parse(evidence).field) checked++; return verdict; };
    assert.deepEqual(await decideInteraction(config, input, async () => { asked++; return press; }, undefined, check), press);
    assert.deepEqual([asked, checked], [1, 1]);
    const done = decideInteraction(config, input, async () => ({ kind: "done", reply: "Found boats" }), undefined, check);
    if (verdict === false) await stuck(done, /verify/);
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

test("work in a web page gets its own guidance and a moment to wait", async () => {
  const page = { ...state, site: "shop.example", controls: [{ role: "AXButton", label: "Add Milk 1L to basket", actions: ["press"] }] };
  const press = { kind: "press", index: 0 };
  let seen = "";
  assert.deepEqual(await decideInteraction(settings, interactionSchema.parse(page), async (_config, prompt) => { seen = prompt; return press; }), press);
  assert.match(seen, /This window is a web browser showing a page of `site`/);
  assert.match(seen, /"site":"shop\.example"/);
  assert.match(seen, /Never type a password, a payment card number or a security code/);
  assert.match(seen, /Never place an order, pay or confirm a purchase unless the goal asks/);
  const typed = { kind: "set", index: 0, value: "boats" };
  await decideInteraction(settings, state, async (_config, prompt) => {
    assert.doesNotMatch(prompt, /web browser|"site"/);
    return typed;
  });
  const wait = { kind: "wait" };
  assert.deepEqual(await decideInteraction(settings, interactionSchema.parse(page), async () => wait), wait);
  const busy = interactionSchema.parse({ ...state, completed: [{ kind: "press", label: "Start", changed: true }] });
  assert.deepEqual(await decideInteraction(settings, busy, async () => wait), wait);
  await stuck(decideInteraction(settings, interactionSchema.parse(page), async () => ({ ...wait, index: 0 })), /could not work out the next step/);
  const actions = (count: number) => Array(count).fill({ kind: "press", label: "Next", changed: true });
  await assert.rejects(decideInteraction(settings, interactionSchema.parse({ ...page, completed: actions(40) }), async () => press), /Stopped after forty actions\. Check the page/);
  assert.throws(() => interactionSchema.parse({ ...page, completed: actions(41) }));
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
    await stuck(decideInteraction(settings, input, async () => invalid), /evidence|verify/i);
  }
  await stuck(decideInteraction(settings, { ...state, goal: testGoal }, async () => pass), /verify/i);
  const peek = interactionSchema.parse({ ...input, completed: [...input.completed, { kind: "inspectMenu", label: "View", changed: true }] });
  await stuck(decideInteraction(settings, peek, async () => pass), /verify/i);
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
  const unsure = await decideInteraction(checked, fresh, async () => pass, undefined, async (_config, question) => /a request to find out/.test(question));
  assert.equal(unsure.kind, "report");
  assert.match(unsure.reply, /^INCONCLUSIVE/);
});

test("the planner reads the conversation before what is asked now", async () => {
  const history = [{ role: "user" as const, text: "Test the filter again" }, { role: "assistant" as const, text: "Stopped: Could not verify the test result." }];
  await decideInteraction(settings, interactionSchema.parse({ ...filterCheck, history }), async (_config, prompt) => {
    const read = situation(prompt);
    assert.deepEqual([Object.keys(read)[0], read.history, read.goal], ["history", history, filterCheck.goal]);
    return { kind: "blocked", reply: "Which filter?" };
  });
});

test("a report with the planner's own steps still cites only the actions Bob performed", async () => {
  const input = interactionSchema.parse(filterCheck);
  const invented = { ...failure, steps: "open another document and press Save" };
  const report = await decideInteraction(settings, input, async () => invented);
  assert.equal(report.reply, "FAIL · Sketch Book\nExpected: Only Iris\nActual: Fern is still listed\nEvidence: Fern (selected)\nSteps: set Prefix → press Filter");
  await stuck(decideInteraction(settings, input, async () => ({ ...invented, evidence: [9] })), /evidence/);
  await stuck(decideInteraction(settings, input, async () => ({ ...invented, index: 1 })), /could not work out the next step/);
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
  await stuck(decideInteraction(settings, current, async () => restart), /repeat/i);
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
  await stuck(decideInteraction(settings, input, async () => press), /repeat/i);
  const result = await decideInteraction(settings, input, async (_, prompt) => prompt.includes("was refused")
    ? { kind: "continue", reason: "The request requires two increments and completed has one" } : press);
  assert.deepEqual(result, press);
  await stuck(decideInteraction(settings, input, async () => ({ kind: "continue", reason: "press twice" })), /could not work out the next step/);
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

test("the work is over once the person has called it off, and goes on after any other answer", async () => {
  const jevs = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), asks = "Paper Planner asks: Do you want to keep this new plan? Delete, Cancel, Save";
  const run = async (words: string, last: object, more: object = {}, off = true) => {
    const judged: any[] = [];
    const answer = await decideInteraction(jevs, interactionSchema.parse({ ...state, plannerKey: plannerKey(jevs), goal: "Close this window\nThe person then said: " + words, history: [{ role: "user", text: "Close this window" }, { role: "assistant", text: asks }],
      completed: [{ kind: "press", label: "save → Cancel", changed: true, ...last }], ...more }), async () => ({ kind: "blocked", reply: "the planning model" }), undefined,
      async (_config, _question, evidence) => { const state = JSON.parse(evidence); if (!("request" in state && "answer" in state)) return undefined; judged.push(state); return off; });
    return [answer.kind === "blocked" ? "goes on" : answer, judged];
  };
  const question = [{ request: "Close this window", asks, answer: "Cancel" }];
  assert.deepEqual(await run("Cancel", {}), [{ kind: "done", reply: "Pressed “Cancel”." }, question]);
  assert.deepEqual(await run("Cancel", { kind: "moves", label: "click Cancel button at 512, 400" }), [{ kind: "done", reply: "Pressed “Cancel”." }, question]);
  assert.deepEqual(await run("Cancel", {}, {}, false), ["goes on", question]);
  // The buttons of a window that is only a picture were not read out with its question.
  const drawn = "Paper Planner asks: There are unsaved changes. Save them first?";
  assert.deepEqual(await run("Cancel", {}, { history: [{ role: "assistant", text: drawn }] }), [{ kind: "done", reply: "Pressed “Cancel”." }, [{ ...question[0], asks: drawn }]]);
  // The window that was to be closed is gone, and nobody is asked whether that was all. An app that quits can have more to ask, and so can other work.
  const gone = { label: "save → Delete", closedWindow: "Boats" };
  assert.deepEqual(await run("Delete it", gone), [{ kind: "done", reply: "Closed “Boats”." }, []]);
  assert.deepEqual(await run("Delete it", gone, { goal: "Quit Paper Planner\nThe person then said: Delete it" }), ["goes on", []]);
  assert.deepEqual(await run("Delete it", gone, { history: [{ role: "assistant", text: "Do you want to keep this new plan? Delete, Cancel, Save" }] }), ["goes on", []]);
  // More than the answer was said, another button was pressed, the press did nothing, or nothing had been asked.
  for (const [words, last, more] of [["Cancel, and make a new one", {}], ["Cancel", { label: "Toolbar → New" }], ["Cancel", { changed: false }], ["Cancel", {}, { history: [{ role: "assistant", text: "Done." }] }]] as [string, object, object?][])
    assert.deepEqual(await run(words, last, more), ["goes on", []], words + JSON.stringify(last));
});

// A new message as a mail app shows it. Jev is asked about the field a short text goes into, and about the people who came up.
const letter = (more: object = {}) => interactionSchema.parse({ ...state, appName: "Letters", goal: "Email the crew list to Robin", completed: [{ kind: "press", label: "New Letter", changed: true }],
  controls: [{ role: "AXButton", label: "Send", actions: ["press"] }, { role: "AXTextField", label: "To", actions: ["set", "add"] }, { role: "AXTextField", label: "Subject", actions: ["set"] },
    { role: "AXTextArea", label: "Letter text", actions: ["set", "add"] }, { role: "AXRow", label: "Robin Ashe", actions: ["press"] }, { role: "AXRow", label: "Robin Bell", actions: ["press"] }], ...more });
test("somebody whose words answer the app's own question is not asked once more about that button", async () => {
  const jevs = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const told = "Paper Planner asks: Do you want to keep this new plan? Delete, Save", asks = "Do you want to keep this new plan?", offers = asks + " Delete, Save", said = "Close this window\nThe person then said: Don't save it";
  const press = { kind: "press", index: 2, irreversible: true }, button = (label: string) => ({ role: "AXButton", label, actions: ["press"] }), text = (label: string) => ({ role: "AXStaticText", label, actions: [] });
  const run = async (more: object, sure: boolean, pick: AskJev = async () => { throw new Error("no answer in time"); }, all = false) => {
    const judged: any[] = [];
    const answer = await decideInteraction(jevs, interactionSchema.parse({ ...state, plannerKey: plannerKey(jevs), goal: said, history: [{ role: "user", text: "Close this window" }, { role: "assistant", text: told }],
      controls: [text("Shall we meet on Monday?"), text("save → " + asks), button("save → Delete"), button("save → Save")], box: { question: 1, answers: [2, 3], fills: 3 }, ...more }), async () => press, undefined,
      async (_config, question, evidence) => { if (question.instructions.includes("settles the same question for others")) return all; if (!evidence.includes('"asks"')) return undefined; judged.push(JSON.parse(evidence)); return sure && evidence.includes('"answer":"Delete"'); }, pick);
    return { answer, judged: judged.filter(({ answer }) => answer === "Delete") };
  };
  assert.deepEqual(await run({}, true), { answer: { kind: "press", index: 2, irreversible: false, answered: true }, judged: [{ told, words: "Don't save it", asks: offers, answer: "Delete" }] });
  // Jev chooses among all the buttons of the box at once when its question was read out, and nothing else is asked.
  const asked: any[] = [], picks = (choice: string, sure = 0.8): AskJev => async (evidence, questions) => {
    asked.push([JSON.parse(evidence as string), Object.keys((questions.which as { criteria: object }).criteria)]);
    return { which: { choice, confidence: sure, probabilities: { [choice]: sure } } };
  };
  const no = "Close this window\nThe person then said: No";
  assert.deepEqual(await run({ goal: no }, false, picks("Delete")), { answer: { kind: "press", index: 2, irreversible: false, answered: true }, judged: [] });
  assert.deepEqual(asked, [[{ told, words: "No", asks }, ["Delete", "Save", "none"]]]);
  // The button that takes what stands in the fields waits for them, and is the person's own choice too.
  assert.deepEqual((await run({ goal: "Close this window\nThe person then said: Save it", box: { question: 1, answers: [2, 3], fills: 2 } }, false, picks("Delete"))).answer, { ...press, irreversible: false, answered: true });
  for (const unsure of [picks("Delete", 0.6), picks("none")]) assert.deepEqual((await run({ goal: no }, false, unsure)).answer, { kind: "blocked", reply: offers });
  // The answer to another question is none to the box that came up since.
  asked.length = 0;
  await run({ goal: no, history: [{ role: "user", text: "Close this window" }, { role: "assistant", text: "Which of the two windows?" }] }, false, picks("Delete"));
  assert.deepEqual(asked, []);
  // What the app asks about the next plan is for them as well, with no model in between, unless they spoke of all of them.
  const boats = told.replace("this new plan", "“Boats”"), next = { goal: "Quit Paper Planner\nThe person then said: Delete it", history: [{ role: "user", text: "Quit Paper Planner" }, { role: "assistant", text: boats }],
    completed: [{ kind: "press", label: "save → Delete", changed: true, closedWindow: "Boats" }] };
  assert.deepEqual(await run(next, false, picks("Delete")), { answer: { kind: "blocked", reply: offers }, judged: [{ request: "Quit Paper Planner", asks: offers, answer: "Delete" }, { request: "Quit Paper Planner", asks: offers, answer: "Delete" }] });
  assert.deepEqual((await run({ ...next, goal: "Quit Paper Planner\nThe person then said: delete them all" }, true, picks("Delete"), true)).answer, { kind: "press", index: 2, irreversible: false, answered: true });
  // Without a question of Bob's before it, the whole request has to say so.
  assert.deepEqual((await run({ goal: "Close this window without saving", history: [] }, true)).judged, [{ request: "Close this window without saving", asks: offers, answer: "Delete" }]);
  // Where the words leave it open, the person gets the question, whatever the planning model wants to press.
  assert.deepEqual((await run({ goal: "Close this window", history: [] }, false)).answer, { kind: "blocked", reply: offers });
  // The button that takes what stands in the fields of the box is the planning model's to press, after the fields.
  assert.deepEqual((await run({ box: { question: 1, answers: [2, 3], fills: 2 } }, true)).answer, press);
  // Without a box nothing is asked about it.
  assert.deepEqual(await run({ box: undefined }, true), { answer: press, judged: [] });
});

const jev = (several: boolean, asked: any[] = []): any => async (_: unknown, question: { instructions: string }, evidence: string) => {
  const seen = JSON.parse(evidence);
  asked.push(seen);
  return question.instructions.includes("where the people are entered") ? seen.field === "To" : question.instructions.includes("two of them different people") ? several : undefined;
};

test("a name for a field that takes people is marked for the Mac app, and nothing is done after it unseen", async () => {
  const asked: any[] = [], row = { kind: "set", index: 2, label: "Subject", value: "Crew list", then: [{ kind: "add", index: 3, label: "Letter text", value: "Ann, Bo and Cy sail on Monday, and the boat leaves at seven in the morning." },
    { kind: "set", index: 1, label: "To", value: "Robin" }, { kind: "press", index: 4, label: "Robin Ashe" }] };
  const answer = await decideInteraction(settings, letter(), async (_, prompt) => {
    assert.match(prompt, /then the text, and the recipient last, all three in one answer/);
    return row;
  }, undefined, jev(false, asked));
  assert.deepEqual(answer, { kind: "set", index: 2, value: "Crew list", then: [{ kind: "add", index: 3, value: row.then[0]!.value }, { kind: "set", index: 1, value: "Robin", people: true }] });
  // Only a short text without a number, or an address, can stand for somebody.
  assert.deepEqual(asked.filter(seen => seen.field).map(seen => [seen.app, seen.field, seen.text]), [["Letters", "Subject", "Crew list"], ["Letters", "To", "Robin"]]);
  for (const [value, people] of [["robin9@example.com", true], ["Pier 7", undefined]] as const) {
    assert.deepEqual(await decideInteraction(settings, letter(), async () => ({ kind: "set", index: 1, value }), undefined, jev(false)), { kind: "set", index: 1, value, ...(people ? { people } : {}) });
  }
});

test("Bob asks who is meant when several people came up for a name, or nobody did, and enters nothing twice", async () => {
  const wrote = [{ kind: "press", label: "New Letter", changed: true }, { kind: "add", label: "Letter text", changed: true, verifiedInput: "Ann, Bo and Cy" }];
  const named = (offered: string[] | undefined, before = wrote) => letter({ completed: [...before, { kind: "set", label: "To", changed: true, verifiedInput: "Robin", offered }] });
  const unasked = async () => assert.fail("the planner was asked");
  assert.deepEqual(await decideInteraction(settings, named(["Robin Ashe", "Robin Bell"]), unasked, undefined, jev(true)), { kind: "blocked", reply: "Which “Robin” do you mean: Robin Ashe · Robin Bell?" });
  assert.deepEqual(await decideInteraction(settings, named([]), unasked, undefined, jev(false)), { kind: "blocked", reply: "The rest is entered, but nobody came up for “Robin”. Who is it for?" });
  // One person, or one the request tells apart, is the planning model's to press.
  const press = { kind: "press", index: 4 };
  for (const input of [named(["Robin Ashe"]), named(["Robin Ashe", "Robin Bell"])]) assert.deepEqual(await decideInteraction(settings, input, async () => press, undefined, jev(false)), press);
  // Without the text there is work left, and the planning model is told to leave the name alone.
  const write = { kind: "add", index: 3, value: "Ann, Bo and Cy" };
  assert.deepEqual(await decideInteraction(settings, named([], wrote.slice(0, 1)), async (_, prompt) => {
    assert.match(prompt, /Nobody came up for “Robin” in “To”/);
    return write;
  }, undefined, jev(false)), write);
  // An app that says nothing about people is worked in as before.
  assert.deepEqual(await decideInteraction(settings, named(undefined), async (_, prompt) => { assert.doesNotMatch(prompt, /Nobody came up/); return press; }, undefined, jev(true)), press);
});

test("a new email is written before it opens, with what Bob holds below its text", async () => {
  const mail = (more: object = {}) => letter({ mail: true, completed: [], holding: "https://example.com/crew", ...more });
  const written = async (answer: unknown) => decideInteraction(settings, mail(), async (_, prompt, _signal, _json, _model, _image, form) => {
    assert.equal(form, "email");
    assert.match(prompt, /Email the crew list to Robin/);
    return answer;
  }, undefined, jev(false));
  assert.deepEqual(await written({ subject: " Crew list ", text: "Here it is.", held: true, to: ["Robin"] }), { kind: "draft", subject: "Crew list", value: "Here it is.\n\nhttps://example.com/crew", to: ["Robin"] });
  assert.deepEqual(await written({ subject: "Crew list", text: "Here it is." }), { kind: "draft", subject: "Crew list", value: "Here it is.", to: [] });
  // An answer in another form leaves the window to the planning model.
  assert.deepEqual(await written("Sure!"), { kind: "draft" });
  // A link the planner did not copy character by character is a dead one.
  assert.deepEqual(await written({ subject: "Crew list", text: "Here it is: https://example.com/crow" }), { kind: "draft" });
  assert.equal((await written({ subject: "Crew list", text: "Hi Robin,\\n\\nhere it is." })).value, "Hi Robin,\n\nhere it is.");
  // Two links of a longer list are known, and the start of one is not.
  const list = "Red boat\nhttps://boats.example/red\n\nBlue boat\nhttps://boats.example/blue\n\nOld boat\nhttps://boats.example/old", two = list.split("\n\n").slice(0, 2).join("\n\n");
  for (const [text, known] of [[two, true], ["See https://boats.example/blue.", true], ["See https://boats.example/blu", false]] as const) {
    const draft = await decideInteraction(settings, mail({ holding: list }), async () => ({ subject: "Boats", text, held: false, to: ["Robin"] }), undefined, jev(false));
    assert.equal(draft.value, known ? text : undefined, text);
  }
});

test("an email goes to the addresses that were given, and to the person's own when they ask for it themselves", async () => {
  const to = async (goal: string, given: string[], more: object = {}) => (await decideInteraction(settings, letter({ mail: true, completed: [], goal, ...more }),
    async () => ({ subject: "Crew list", text: "Here it is.", to: given }), undefined, jev(false))).to;
  assert.deepEqual(await to("Email Robin at boats dot example the crew list", ["robin@boats.example"]), ["robin@boats.example"]);
  assert.deepEqual(await to("Email the crew list to Dale", ["dale@boats.example"], { holding: "Ask Dale@Boats.example" }), ["dale@boats.example"]);
  assert.deepEqual(await to("Email the support of the kettle shop", ["support@kettleshop.example"]), []);
  // A mail app names the account in the title of its window.
  const window = { controls: [{ role: "AXWindow", label: "Inbox • ann@example.com", actions: [] }, { role: "AXRow", label: "bo@example.com", actions: ["press"] }] };
  assert.deepEqual(await to("Email me and Dale the crew list", ["me", "Dale"], window), ["ann@example.com", "Dale"]);
  assert.deepEqual(await to("Email me the crew list", ["Me"]), []);
  // Jev is told that this address is the person's.
  const asked: any[] = [], written = [{ kind: "set", label: "Subject", changed: true, verifiedInput: "Crew list" }, { kind: "add", label: "Letter text", changed: true, verifiedInput: "Ann and Bo" }];
  const ready = await decideInteraction(settings, letter({ ...window, goal: "Email me the crew list", people: [], addressed: ["ann@example.com"], completed: written }), async () => assert.fail("the planner was asked"), undefined,
    async (_, question: any, evidence) => { if (String(question.instructions).includes("Is that all of what")) asked.push(JSON.parse(evidence).to); return true; });
  assert.deepEqual([ready, asked], [{ kind: "done", reply: "The email to ann@example.com is ready. It is not sent." }, [["me"]]]);
});

test("the people of such an email are entered one after the other, beside the addresses that are in it", async () => {
  const wrote = [{ kind: "set", label: "Subject", changed: true, verifiedInput: "Crew list" }, { kind: "add", label: "Letter text", changed: true, verifiedInput: "Ann, Bo and Cy" }];
  const unasked = async () => assert.fail("the planner was asked"), to = (name: string, offered: string[]) => ({ kind: "set", label: "To", changed: true, verifiedInput: name, offered });
  const next = (more: object) => decideInteraction(settings, letter({ people: ["Robin", "Dale"], completed: wrote, ...more }), unasked, undefined, jev(true));
  assert.deepEqual(await next({}), { kind: "set", index: 1, value: "Robin", people: true });
  assert.deepEqual(await next({ addressed: ["ann@example.com"] }), { kind: "add", index: 1, value: "Robin", people: true });
  // The one who came up is chosen, and the next name goes in beside.
  assert.deepEqual(await next({ completed: [...wrote, to("Robin", ["Robin Bell"])] }), { kind: "press", index: 5 });
  assert.deepEqual(await next({ completed: [...wrote, to("Robin", ["Robin Bell"]), { kind: "press", label: "Robin Bell", changed: true }] }), { kind: "add", index: 1, value: "Dale", people: true });
});

test("with the people in, an email that says nothing yet is done", async () => {
  const unasked = async () => assert.fail("the planner was asked"), name = (value: string, offered?: string[]) => ({ kind: "set", label: "To", changed: true, verifiedInput: value, ...(offered ? { offered } : {}) });
  const next = (completed: object[], more: object = {}) => decideInteraction(settings, letter({ goal: "Write an email to Robin", people: ["Robin"], onlyPeople: true, completed, ...more }), unasked, undefined, jev(true));
  assert.deepEqual(await next([]), { kind: "set", index: 1, value: "Robin", people: true });
  assert.deepEqual(await next([name("Robin", ["Robin Bell"]), { kind: "press", label: "Robin Bell", changed: true }]), { kind: "done", reply: "The email to Robin Bell is open. It is not sent." });
  // An app that offers nobody keeps the name as it was typed.
  assert.deepEqual(await next([name("Robin")]), { kind: "done", reply: "The email to Robin is open. It is not sent." });
  assert.deepEqual(await next([name("Robin", [])]), { kind: "blocked", reply: "The rest is entered, but nobody came up for “Robin”. Who is it for?" });
  assert.match((await next([name("Robin", ["Robin Ashe", "Robin Bell"])])).reply ?? "", /^Which “Robin” do you mean/);
});

// The email whose "Robin" can be two people: Bob asked who is meant, and the person said something.
const withJev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
const robins = ["Robin Ashe, ashe@example.com.", "Robin Bell"], which = "Which “Robin” do you mean: Robin Ashe, ashe@example.com · Robin Bell?";
const answered = (said: string, since: object[] = [], more: object = {}) => letter({ goal: "Email the crew list to Robin\nThe person then said: " + said, people: ["Robin"], asked: { question: which, after: 3 }, plannerKey: plannerKey(withJev),
  completed: [{ kind: "set", label: "Subject", changed: true, verifiedInput: "Crew list" }, { kind: "add", label: "Letter text", changed: true, verifiedInput: "Ann, Bo and Cy" },
    { kind: "set", label: "To", changed: true, verifiedInput: "Robin", offered: robins }, ...since],
  controls: [...letter().controls.slice(0, 4), ...robins.map(label => ({ role: "AXMenuItem", label, actions: ["press"] }))], ...more });
// Jev: whom the words choose, whether they turn both down, whether they answer at all, what is done, and whether they want nobody in it, another text,
// more of it or other links.
const hears = ({ chooses = [] as string[], none = false, tells = chooses.length > 0 || none, keeps = !none, ready = false, done = undefined as boolean | undefined, nobody = false, changes = false, adds = false,
  links = false, met = ready as boolean | null, answers = [] as string[] }): any => async (_: unknown, question: any, evidence: string) => {
  const seen = JSON.parse(evidence), asks = String(question.instructions ?? question);
  return asks.includes("Do they choose `entry`") ? chooses.includes(seen.entry) : asks.includes("say who is meant") ? tells || answers.includes(seen.answer) : asks.includes("say that it is none of these") ? none
    : asks.includes("Is it still to go to") ? keeps : asks.includes("Do they want nobody entered") ? nobody : asks.includes("ask for something in `text` to go") ? changes
    : asks.includes("ask for other links") ? links : asks.includes("to say something more") ? adds : asks.includes("Is that everything `words` ask for") ? met ?? undefined
    : asks.includes("Is that all of what") ? ready : asks.startsWith("Has everything") ? done : asks.includes("where the people are entered") ? seen.field === "To" : undefined;
};

test("the person's answer says who is meant, and Bob chooses them", async () => {
  const unasked = async () => assert.fail("the planner was asked"), next = (input: ReturnType<typeof answered>, heard: object) => decideInteraction(withJev, input, unasked, undefined, hears(heard));
  assert.deepEqual(await next(answered("The second one."), { chooses: ["Robin Bell"] }), { kind: "press", index: 5 });
  // With its list closed, the address brings up that person alone.
  const closed = { controls: letter().controls.slice(0, 4) };
  assert.deepEqual(await next(answered("The first one.", [], closed), { chooses: ["Robin Ashe, ashe@example.com"] }), { kind: "set", index: 1, value: "ashe@example.com", people: true });
  // An answer that fits both, or neither for certain, brings the question again.
  assert.deepEqual(await next(answered("Robin."), { chooses: ["Robin Ashe, ashe@example.com", "Robin Bell"] }), { kind: "blocked", reply: which });
  assert.deepEqual(await next(answered("Robin from work."), { tells: true }), { kind: "blocked", reply: which });
  // Words said in the middle of the work can answer before Bob has asked.
  assert.deepEqual(await next(answered("I mean Robin Bell.", [], { asked: { question: "", after: 3 } }), { chooses: ["Robin Bell"] }), { kind: "press", index: 5 });
  // Once chosen, the email is ready, and nobody has to ask the planning model.
  assert.deepEqual(await next(answered("The first one.", [{ kind: "press", label: robins[0], changed: true }]), { ready: true }), { kind: "done", reply: "The email to Robin Ashe, ashe@example.com is ready. It is not sent." });
});

test("a name the person takes back is taken out of the email", async () => {
  const unasked = async () => assert.fail("the planner was asked"), cleared = { kind: "set", label: "To", changed: true, verifiedInput: "" };
  for (const heard of [{ none: true }, { keeps: false }]) {
    assert.deepEqual(await decideInteraction(withJev, answered("Leave the name out."), unasked, undefined, hears(heard)), { kind: "set", index: 1, value: "" });
  }
  assert.deepEqual(await decideInteraction(withJev, answered("Leave the name out.", [cleared]), unasked, undefined, hears({ ready: true, nobody: true })), { kind: "done", reply: "The email is ready, with nobody entered. It is not sent." });
  // Somebody else is for the planning model to enter, and a name that was not in yet is not entered against the person's word.
  const dale = { kind: "set", index: 1, value: "Dale" };
  assert.deepEqual(await decideInteraction(withJev, answered("To Dale instead.", [cleared]), async () => dale, undefined, hears({ ready: true })), { ...dale, people: true });
  const early = answered("Leave the name out.", [], { asked: { question: "", after: 2 }, completed: answered("").completed.slice(0, 2) });
  assert.deepEqual(await decideInteraction(withJev, early, async () => ({ kind: "done", reply: "Written." }), undefined, hears({ keeps: false })), { kind: "done", reply: "Written." });
});

test("an email that is ready takes more words", async () => {
  const chosen = { kind: "press", label: robins[0], changed: true }, unasked = async () => assert.fail("the planner was asked");
  const ready = (said: string, since: object[] = []) => answered("The first one.\nThe person then said: " + said, [chosen, ...since], { asked: { question: "", after: 4 } });
  const next = (input: ReturnType<typeof answered>, heard: object, plan: any = unasked) => decideInteraction(withJev, input, plan, undefined, hears(heard));
  assert.deepEqual(await next(ready("Forget about the recipient."), { nobody: true }), { kind: "set", index: 1, value: "" });
  // Bob changes no text, and says so before anything is tried.
  assert.deepEqual(await next(ready("Only the first two."), { changes: true }), { kind: "blocked", reply: "Bob adds to a text and does not change what is there. Change it by hand, or ask for a new one." });
  // What was done before these words is no reason to doubt the planner, and neither is the general question once Bob has begun: the email's own text tells.
  const line = { kind: "add", index: 3, value: "See you on Monday." }, cleared = { kind: "set", label: "To", changed: true, verifiedInput: "" };
  for (const since of [[], [cleared]]) assert.deepEqual(await next(ready("Leave the name out and add see you on Monday.", since), { done: true }, async (_: unknown, prompt: string) => {
    assert.doesNotMatch(prompt, /looks done/);
    return line;
  }), line);
  assert.deepEqual(await next(ready("Add see you on Monday.", [{ kind: "add", label: "Letter text", changed: true, verifiedInput: line.value }]), { ready: true }),
    { kind: "done", reply: "The email to Robin Ashe, ashe@example.com is ready. It is not sent." });
});

test("the text of an email that is ready is written anew, and nothing the person did not say", async () => {
  const two = "Here are the two boats:\nhttps://boats.example/one\nhttps://boats.example/two", one = "Here is the boat:\nhttps://boats.example/one";
  const chosen = { kind: "press", label: robins[0], changed: true }, done = { kind: "done", reply: "Looked." };
  const email = (said: string, more: object = {}, since: object[] = []) => answered("The first one.\nThe person then said: " + said, [chosen, ...since],
    { asked: { question: "", after: 4, finished: true }, written: two, controls: letter().controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text" } : control), ...more });
  // The planning model writes the email on a form of its own. Its answer for the window is "Looked.".
  const told: any[] = [], says = async (input: ReturnType<typeof answered>, heard: object, form: unknown, next: object = done) => decideInteraction(withJev, input, async (...given: any[]) => {
    if (given[6] !== "email") return next;
    told.push(JSON.parse(given[1].slice(given[1].lastIndexOf("\n{") + 1).split("\n")[0]));
    return form;
  }, undefined, hears(heard));
  const wanted = { kind: "rewrite", value: one, then: [{ kind: "set", index: 2, value: "One boat" }] };
  assert.deepEqual(await says(email("Only the first one."), { changes: true, links: true }, { subject: "One boat", text: one }), wanted);
  // Who was chosen for the name is no part of the wish: "The first one" left one link of ten.
  assert.deepEqual([told[0].words, told[0].goal, told[0].subject, told[0].text], ["Only the first one.", "Email the crew list to Robin", "Crew list", two]);
  const more = two + "\n\nI'll call tomorrow.";
  assert.deepEqual(await says(email("Add that I'll call tomorrow."), { adds: true }, { subject: "Crew list", text: "Here are the two boats:\n{{links 1}}\n\nI'll call tomorrow." }), { kind: "rewrite", value: more });
  // One wrong character makes a dead link, and an answer without a text is none.
  for (const form of [{ subject: "Crew list", text: "Here is the boat:\nhttps://boats.example/On3" }, { subject: "Crew list", text: "" }, "Sure!"]) {
    assert.deepEqual(await says(email("Only the first one."), { changes: true, links: true }, form), done);
  }
  // It was that way already.
  assert.deepEqual(await says(email("The boats' links, please."), { changes: true, links: true, ready: true }, { subject: "Crew list", text: two }), { kind: "done", reply: "The email to Robin Ashe, ashe@example.com is ready. It is not sent." });
  // Asked for the next action, the planner gives all of the text again: that takes the old one's place, and does not go in below it.
  for (const kind of ["set", "add"]) assert.deepEqual(await says(email("And add that I'll call tomorrow."), {}, {}, { kind, index: 3, value: more }), { kind: "rewrite", value: more });
  assert.notEqual((await says(email("Look at it once more."), {}, {}, { kind: "set", index: 3, value: two }) as { kind: string }).kind, "rewrite");
  // With the wish carried out it is ready again, however short of the first request it is now. That is only told of an email that was ready before.
  const changed = { kind: "set", label: "Letter text", changed: true, verifiedInput: one }, ready = { kind: "done", reply: "The email to Robin Ashe, ashe@example.com is ready. It is not sent." };
  assert.deepEqual(await says(email("Only the first one.", { written: one }, [changed]), { met: true }, {}), ready);
  assert.deepEqual(await says(email("Only the first one.", { written: one, asked: { question: "", after: 4 } }, [changed]), { met: true }, {}), done);
  assert.deepEqual(await says(email("Only the first one, and copy Dale.", { written: one }, [changed]), { met: false }, {}), done);
});

test("the links of an email stay whatever becomes of its sentences, and a slip of the planning model is asked for again", async () => {
  const list = "Red boat\nhttps://boats.example/red\n1.2M views · 2 years ago\n\nBlue boat\nhttps://boats.example/blue\n900K views · 1 year ago", written = "Here are the top two boats you can look at:\n\n" + list + "\n\nI'll call tomorrow.";
  const chosen = { kind: "press", label: robins[0], changed: true };
  const email = (said: string, more: object = {}) => answered("The first one.\nThe person then said: " + said, [chosen], { asked: { question: "", after: 4, finished: true }, written, holding: list,
    controls: letter().controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text" } : control), ...more });
  const run = async (input: ReturnType<typeof answered>, heard: object, ...forms: unknown[]) => {
    const prompts: string[] = [], got = await decideInteraction(withJev, input, async (...given: any[]) => { if (given[6] !== "email") return { kind: "done", reply: "Looked." }; prompts.push(given[1]); return forms.shift(); }, undefined, hears(heard)) as any;
    return { got, prompts, told: prompts.map(prompt => JSON.parse(/\n(\{"words".*)/.exec(prompt)![1]!)) };
  };
  // Words about the sentences: the model does not get to see the links, so it can lose none.
  const short = await run(email("Make it shorter."), { changes: true }, { subject: "Crew list", text: "Two boats:\n\n{{links 1}}\n\nI'll call tomorrow." });
  assert.deepEqual([short.told[0].text, short.told[0].holding], ["Here are the top two boats you can look at:\n\n{{links 1}}\n\nI'll call tomorrow.", "{{links 2}}"]);
  assert.deepEqual(short.got, { kind: "rewrite", value: "Two boats:\n\n" + list + "\n\nI'll call tomorrow." });
  assert.equal((await run(email("Make it shorter."), { changes: true }, { subject: "Crew list", text: "Two boats." })).got.value, "Two boats.\n\n" + list);
  // Words about the links: it sees them all.
  const red = await run(email("Only the red one."), { changes: true, links: true }, { subject: "Crew list", text: "Here is the boat:\n\nRed boat\nhttps://boats.example/red" });
  assert.deepEqual([red.told[0].text, red.told[0].holding, red.got.value], [written, list, "Here is the boat:\n\nRed boat\nhttps://boats.example/red"]);
  // A sentence above a link is no title, and a text that is nothing but a link is told as it is.
  const one = await run(email("Say it in French.", { written: "Here it is:\nhttps://boats.example/red", holding: "" }), { changes: true }, { subject: "Crew list", text: "Le voici :\n{{links 1}}" });
  assert.deepEqual([one.told[0].text, one.got.value], ["Here it is:\n{{links 1}}", "Le voici :\nhttps://boats.example/red"]);
  assert.equal((await run(email("Say it in French.", { written: "The red boat\nhttps://boats.example/red" }), { changes: true }, undefined)).told[0].text, "The red boat\nhttps://boats.example/red");
  // The text as it was, the order itself in the email, or a wrong link: asked once more, and told why.
  const shorter = { subject: "Crew list", text: "Two boats:\n\n{{links 1}}" };
  for (const [slip, why] of [[{ subject: "Crew list", text: "Here are the top two boats you can look at:\n\n{{links 1}}\n\nI'll call tomorrow." }, /it left the text as it was/], [{ subject: "Crew list", text: "Make it shorter!\n\n{{links 1}}" }, /it said `words` to the reader/],
    [{ subject: "Crew list", text: "See https://boats.example/rod\n\n{{links 1}}" }, /it held a link that is not in `text`/]] as const) {
    const again = await run(email("Make it shorter."), { changes: true }, slip, shorter);
    assert.match(again.prompts[1]!, why);
    assert.equal(again.got.value, "Two boats:\n\n" + list);
  }
  // Said to the reader because the person wants just that.
  assert.equal((await run(email("I'll be late."), { adds: true }, { subject: "Crew list", text: "Two boats:\n\n{{links 1}}\n\nI'll be late." })).prompts.length, 1);
  // Bob repeats all of a long text or none of it.
  const long = "Boat after boat. ".repeat(600).trim();
  assert.equal((await run(email("Add thanks.", { written: long, holding: "" }), { adds: true }, { subject: "Crew list", text: long + "\n\nThanks!" })).got.value.length, long.length + 9);
});

test("a text Bob wrote in a document or a note is changed in its place", async () => {
  const story = "The lamp burned all night. A boat came home.", controls = letter().controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text", actions: ["add"] } : control);
  const run = async (said: string, heard: { changes?: boolean; adds?: boolean; only?: boolean; links?: boolean }, forms: unknown[], more: object = {}) => {
    const told: any[] = [], questions: string[] = [], jev = hears(heard);
    const got = await decideInteraction(withJev, letter({ goal: "Write a story\nThe person then said: " + said, plannerKey: plannerKey(withJev), completed: [], written: story, controls, ...more }), async (...given: any[]) => {
      if (given[6] !== "text") return { kind: "blocked", reply: "Looked." };
      told.push([JSON.parse(/\n(\{"words".*)/.exec(given[1])![1]!), given[1]]);
      return forms.shift();
    }, undefined, (async (...given: any[]) => {
      const asks = String(given[1].instructions ?? given[1]);
      questions.push(asks);
      return asks.includes("Is a change to what `text` says all") ? heard.only : jev(...given);
    }) as never) as any;
    return { got, told, questions };
  };
  const short = await run("Make it shorter", { changes: true, only: true }, [{ text: "The lamp burned. A boat came." }]);
  assert.deepEqual(short.got, { kind: "rewrite", value: "The lamp burned. A boat came.", reply: "The text is changed." });
  assert.deepEqual([short.told[0][0].words, short.told[0][0].goal, short.told[0][0].text], ["Make it shorter", "Write a story", story]);
  // Something else is left to do, which the next decision is for.
  assert.deepEqual((await run("Add a title and make it bold", { adds: true }, [{ text: "The lamp\n\n" + story }])).got, { kind: "rewrite", value: "The lamp\n\n" + story });
  // Unchanged, it is asked for once more. Quotation marks written as two signs each stand there as one.
  const again = await run("Say hello in it", { adds: true, only: true }, [{ text: story }, { text: 'He said \\"hello\\".' }]);
  assert.match(again.told[1][1], /left the text as it was/);
  assert.equal(again.got.value, 'He said "hello".');
  // Words about its looks, work that has begun, and an answer to a question are for the window.
  assert.equal((await run("Make it bold", {}, [])).got.kind, "blocked");
  const begun = { completed: [{ kind: "add", label: "Letter text", changed: true, verifiedInput: story }] };
  assert.deepEqual((await run("Make it shorter", { changes: true }, [], begun)).told, []);
  assert.deepEqual((await run("Sunset", { adds: true }, [], { ...begun, asked: { question: "Under which name?", after: 1 } })).told, []);
  // Work that these words stopped goes on with them.
  assert.equal((await run("Make it shorter", { changes: true, only: true }, [{ text: "The lamp burned." }], { ...begun, asked: { question: "", after: 1 } })).got.value, "The lamp burned.");
  // Only a text with links raises the question whether they are to change.
  const boat = "The red boat\nhttps://boats.example/red";
  assert.equal(short.questions.some(asks => asks.includes("ask for other links")), false);
  assert.equal((await run("Say it in French", { changes: true, only: true }, [{ text: "Le bateau rouge\n{{links 1}}" }], { written: "Here it is:\n\n" + boat })).got.value, "Le bateau rouge\n" + boat);
});

test("a wish for the text is carried out while it is open who gets the email, and Bob asks again", async () => {
  const mail = { controls: answered("").controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text" } : control) }, unasked = async () => assert.fail("the planner was asked");
  const form = async (...given: any[]) => { assert.equal(given[6], "email"); return { subject: "Crew list", text: "Ann and Bo" }; };
  assert.deepEqual(await decideInteraction(withJev, answered("Leave Cy out.", [], { ...mail, written: "Ann, Bo and Cy" }), form, undefined, hears({ changes: true })), { kind: "rewrite", value: "Ann and Bo" });
  const changed = { kind: "set", label: "Letter text", changed: true, verifiedInput: "Ann and Bo" };
  assert.deepEqual(await decideInteraction(withJev, answered("Leave Cy out.", [changed], { ...mail, written: "Ann and Bo" }), unasked, undefined, hears({ ready: true })), { kind: "blocked", reply: which });
  // The answer comes with a wish: who it is first, then the text, and the model is told the wish alone.
  assert.deepEqual(await decideInteraction(withJev, answered("The second one, and leave Cy out.", [], { ...mail, written: "Ann, Bo and Cy" }), unasked, undefined, hears({ chooses: ["Robin Bell"], changes: true })), { kind: "press", index: 5 });
  const both = async (said: string, answers: string[]) => {
    const prompts: string[] = [], input = answered(said, [{ kind: "press", label: robins[1], changed: true }], { ...mail, written: "Ann, Bo and Cy" });
    assert.deepEqual(await decideInteraction(withJev, input, async (...given: any[]) => { prompts.push(given[1]); return form(...given); }, undefined, hears({ changes: true, answers })), { kind: "rewrite", value: "Ann and Bo" });
    const { words, done } = JSON.parse(/\n(\{"words".*)/.exec(prompts[0]!)![1]!);
    return [words, done];
  };
  assert.deepEqual(await both("The second one, and leave Cy out.", ["The second one,"]), ["and leave Cy out.", undefined]);
  assert.deepEqual(await both("Robin Bell. Leave Cy out but keep Bo.", ["Robin Bell."]), ["Leave Cy out but keep Bo.", undefined]);
  // Said in one breath it stays whole, with what is done for a part of it.
  assert.deepEqual(await both("number two leave Cy out", ["number two leave Cy out"]), ["number two leave Cy out", ["entered “Robin Bell” as the recipient"]]);
  // Nobody came up, and the text was changed: it is still open who gets it. Once the person has let that be, it is not asked again.
  const nobody = { ...mail, written: "Ann and Bo", asked: { question: "The rest is entered, but nobody came up for “Robin”. Who is it for?", after: 3 } }, open = answered("Leave Cy out.", [changed], nobody);
  open.completed[2]!.offered = [];
  assert.deepEqual(await decideInteraction(withJev, open, unasked, undefined, hears({ ready: true })), { kind: "blocked", reply: "The rest is entered, but nobody came up for “Robin”. Who is it for?" });
  assert.deepEqual(await decideInteraction(withJev, { ...open, asked: { question: "", after: 3, finished: true } }, unasked, undefined, hears({ ready: true, met: true })), { kind: "done", reply: "The email to Robin is ready. It is not sent." });
});

test("Bob knows the fields of an email by what he did there", async () => {
  const mail = { controls: letter().controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text" } : control), written: "Ann, Bo and Cy" }, wrote = { kind: "add", label: "Letter text", changed: true, verifiedInput: "Ann, Bo and Cy" };
  const said = (completed: object[], more: object = {}) => answered("Leave Cy out.", [], { people: [], completed, asked: { question: "", after: completed.length, finished: true }, ...mail, ...more });
  const form = async (...given: any[]) => given[6] === "email" ? { subject: "Two for the crew", text: "Ann and Bo" } : { kind: "done", reply: "Looked." };
  // It opened with no subject, and an address went into the field above it later: no new subject belongs there.
  assert.deepEqual(await decideInteraction(withJev, said([wrote, { kind: "set", label: "To", changed: true, verifiedInput: "dale@boats.example" }]), form, undefined, hears({ changes: true })), { kind: "rewrite", value: "Ann and Bo" });
  // A press on the text is no change to it.
  const pressed = said([wrote]), told: string[][] = [], heard = hears({ ready: true, met: false, nobody: true });
  assert.deepEqual(await decideInteraction(withJev, { ...pressed, completed: [...pressed.completed, { kind: "press", label: "Letter text", changed: true }] }, form, undefined, (async (...given: any[]) => {
    const seen = JSON.parse(given[2]);
    if (seen.done) told.push(seen.done);
    return heard(...given);
  }) as any), { kind: "done", reply: "Looked." });
  assert.deepEqual(told, [[]]);
});

test("an email is not ready before the last words about it are carried out", async () => {
  const look = { kind: "set", index: 2, value: "Paper boats" }, chosen = { kind: "press", label: robins[0], changed: true }, asked = { question: "", after: 4, finished: true };
  const ready = { kind: "done", reply: "The email to Robin Ashe, ashe@example.com is ready. It is not sent." };
  // All that was asked for together looks done, and the last of it is not.
  const next = (said: string, since: object[], more: object, heard: object) => decideInteraction(withJev, answered(said, [chosen, ...since], more), async () => look, undefined, hears({ ready: true, ...heard }));
  assert.deepEqual(await next("The first one.\nThe person then said: Change the subject to paper boats.", [], { asked }, { met: false }), look);
  assert.deepEqual(await next("The first one, and change the subject to paper boats.", [], {}, { met: false }), look);
  const subject = { kind: "set", label: "Subject", changed: true, verifiedInput: "Paper boats" };
  assert.deepEqual(await next("The first one.\nThe person then said: Change the subject to paper boats.", [subject], { asked }, { met: true }), ready);
  // Not sure about the last words alone, Bob goes by all of it, where he did something since. With nothing done they are left.
  assert.deepEqual(await next("The first one, use my Outlook.", [], {}, { met: null }), ready);
  assert.deepEqual(await next("The first one.\nThe person then said: Use Gmail instead.", [], { asked }, { met: null }), look);
  // Words that ask for nothing leave it as ready as it was, whatever all of it looks like.
  assert.deepEqual(await next("The first one.\nThe person then said: Great, that's it.", [], { asked }, { ready: false, met: true }), ready);
});

test("two wishes said one after the other are carried out together", async () => {
  const prompts: string[] = [], input = answered("The first one.\nThe person then said: Leave Cy out.\nThe person then said: And say thanks.", [{ kind: "press", label: robins[0], changed: true }], { written: "Ann, Bo and Cy", asked: { question: "", after: 4, finished: true, words: 2 },
    controls: letter().controls.map(control => control.role === "AXTextArea" ? { ...control, more: "holds text" } : control) });
  assert.equal((await decideInteraction(withJev, input, async (...given: any[]) => { prompts.push(given[1]); return { subject: "Crew list", text: "Ann and Bo. Thanks!" }; }, undefined, hears({ changes: true })) as any).value, "Ann and Bo. Thanks!");
  assert.match(prompts[0]!, /"words":"Leave Cy out\.\\nAnd say thanks\."/);
});

test("what the person answers when nobody came up is carried out", async () => {
  const asked = { question: "The rest is entered, but nobody came up for “Robin”. Who is it for?", after: 3 }, dale = { kind: "set", index: 1, value: "Dale" };
  const open = (said: string) => { const input = answered(said, [], { asked }); return { ...input, completed: [...input.completed.slice(0, 2), { ...input.completed[2]!, offered: [] }] }; };
  assert.deepEqual(await decideInteraction(withJev, open("It's for Dale."), async () => dale, undefined, hears({})), { ...dale, people: true });
  assert.deepEqual(await decideInteraction(withJev, open("Leave it empty."), async () => assert.fail("the planner was asked"), undefined, hears({ nobody: true })), { kind: "set", index: 1, value: "" });
});

test("other words are carried out while it is open who is meant, and Bob asks again", async () => {
  const line = { kind: "add", index: 3, value: "See you on Monday." }, heard = hears({});
  assert.deepEqual(await decideInteraction(withJev, answered("Add see you on Monday."), async (_, prompt) => {
    // Nobody is there to choose for the planning model.
    assert.doesNotMatch(prompt, /\n\d+\|MenuItem\|/);
    assert.match(prompt, /Several people came up for “Robin” in “To”/);
    return line;
  }, undefined, heard), line);
  const added = [{ kind: "add", label: "Letter text", changed: true, verifiedInput: "See you on Monday." }];
  assert.deepEqual(await decideInteraction(withJev, answered("Add see you on Monday.", added), async () => ({ kind: "done", reply: "Added." }), undefined, heard), { kind: "blocked", reply: "Added. " + which });
  // Return in the field would take the first of them, and sending waits for the answer.
  for (const answer of [{ kind: "returnKey", index: 1 }, { kind: "blocked", reply: "Who is it for?" }]) {
    assert.deepEqual(await decideInteraction(withJev, answered("Send it.", [], { controls: answered("").controls.map(control => control.label === "To" ? { ...control, actions: ["set", "add", "returnKey"] } : control) }),
      async () => answer, undefined, heard), { kind: "blocked", reply: which });
  }
  // What is in the email already needs no work.
  assert.deepEqual(await decideInteraction(withJev, answered("Put the crew list in."), async () => assert.fail("the planner was asked"), undefined, hears({ done: true })), { kind: "blocked", reply: "That is done already. " + which });
  // With no decision model the planning model reads the answer, and has the people before it.
  const first = { kind: "press", index: 4 };
  assert.deepEqual(await decideInteraction(settings, answered("The first one.", [], { plannerKey: state.plannerKey }), async (_, prompt) => {
    assert.match(prompt, /\n\d+\|MenuItem\|Robin Ashe/);
    assert.doesNotMatch(prompt, /Several people came up/);
    return first;
  }), first);
});

test("a planner that repeats a choice it made, or would replace a text, is told what is so", async () => {
  const told: string[] = [], pressed = letter({ controls: letter().controls.slice(0, 4), completed: [{ kind: "press", label: "Robin Bell", changed: true }] });
  const answers = [{ kind: "press", index: 5, label: "Robin Bell" }, { kind: "done", reply: "Robin Bell is in." }];
  assert.deepEqual(await decideInteraction(settings, pressed, async (_, prompt) => { told.push(prompt); return answers.shift(); }, undefined, jev(false)), { kind: "done", reply: "Robin Bell is in." });
  assert.match(told[1]!, /that is done: it is the last action in `completed`/);
  const held = letter({ controls: [{ role: "AXTextArea", label: "Letter text", actions: ["add"], more: "holds text" }] });
  await stuck(decideInteraction(settings, held, async () => ({ kind: "set", index: 0, value: "Only Ann" }), undefined, jev(false)), /Bob adds to a text and does not change what is there/);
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
  assert.deepEqual(await decideInteraction(config, input, async () => write, undefined, async (_, question) => asksOf(question).startsWith("Has everything")), write);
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
    await stuck(decideInteraction(settings, { ...draft, completed: [{ kind: "set", label, changed: true, verifiedInput }] },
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
  await stuck(decideInteraction(settings, { ...draft, completed: [wrong] }, async () => ({ kind: "done", reply: "Drafted." })), /links/);
  const complete = [{ ...wrong, verifiedInput: "{{holding}}" }, { ...wrong, label: "Subject", verifiedInput: "Test" }];
  await stuck(decideInteraction(settings, { ...draft, completed: complete },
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
  await stuck(decideInteraction(settings, page, async () => ({ kind: "press", index: 0 })), /did nothing I could see/);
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

const form = interactionSchema.parse({ ...state, goal: "Add Dana Levi, vegetarian, to the guest list in Sketch Book", controls: [
  { role: "AXTextField", label: "First name", actions: ["set"] }, { role: "AXTextField", label: "Last name", actions: ["set"] },
  { role: "AXCheckBox", label: "Vegetarian", actions: ["press"], state: "0" }, { role: "AXButton", label: "Add guest", actions: ["press"] }] });

test("actions that are clear from one list come as one decision", async () => {
  const first = { kind: "set", index: 0, value: "Dana" }, last = { kind: "set", index: 1, value: "Levi" }, tick = { kind: "press", index: 2 };
  const decide = (then: unknown, answer: object = first, input: object = form) => decideInteraction(settings, interactionSchema.parse(input), async (_config, prompt) => {
    assert.match(prompt, /add them in order as "then"/);
    return { ...answer, then };
  });
  assert.deepEqual(await decide([last, tick, { kind: "press", index: 3 }]), { ...first, then: [last, tick, { kind: "press", index: 3 }] });
  // Each hung on the one before it, or some of them, they are the same row in the same order.
  assert.deepEqual(await decide([{ ...last, then: [{ ...tick, then: [{ kind: "press", index: 3 }] }] }]), { ...first, then: [last, tick, { kind: "press", index: 3 }] });
  assert.deepEqual(await decide([{ ...last, then: [tick] }, { kind: "press", index: 3 }]), { ...first, then: [last, tick, { kind: "press", index: 3 }] });
  // The same button can be pressed again and again, and a field that was just filled takes Return.
  const plus = { kind: "press", index: 0 }, counter = { ...form, controls: [{ role: "AXButton", label: "Add one", actions: ["press"] }] };
  assert.deepEqual(await decide([plus, plus], plus, counter), { ...plus, then: [plus, plus] });
  assert.deepEqual(await decide([{ kind: "returnKey", index: 0 }]), { ...first, then: [{ kind: "returnKey", index: 0 }] });
  // They end before the first one that this list does not offer, that cannot be taken back or that types twice into one
  // field. What came before it still counts, so nothing is asked again.
  for (const wrong of [{ kind: "press", index: 9 }, { kind: "press", index: 1 }, { kind: "press", index: 3, irreversible: true }, { kind: "returnKey", index: 2 },
    { kind: "set", index: 0, value: "Dana" }, { kind: "set", index: 0 }, { kind: "done", reply: "Added" }, { kind: "blocked", reply: "Who?" }, "press", null]) {
    assert.deepEqual(await decide([last, wrong, tick]), { ...first, then: [last] }, JSON.stringify(wrong));
    assert.deepEqual(await decide([wrong, last]), first, JSON.stringify(wrong));
  }
  // Nothing follows an action that cannot be taken back, and a long row is cut.
  const add = { kind: "press", index: 3, irreversible: true };
  assert.deepEqual(await decide([tick], add), add);
  assert.deepEqual(await decide([]), first);
  assert.equal((await decide(Array(30).fill(plus), plus, counter) as { then: object[] }).then.length, 8);
  // Text that Bob holds is put in there as well.
  const held = await decide([{ kind: "set", index: 1, value: "{{holding}}" }], first, { ...form, holding: "Levi-Cohen" });
  assert.deepEqual(held, { ...first, then: [{ ...last, value: "Levi-Cohen" }] });
});

test("an action that did not work goes back to the planner with the reason", async () => {
  const problem = "The field did not take the keyboard focus.";
  const failed = interactionSchema.parse({ ...form, completed: [{ kind: "set", label: "First name", changed: false, problem }, { kind: "press", label: "Vegetarian", changed: true }] });
  const choices = [{ kind: "set", index: 0, value: "Dana" }, { kind: "press", index: 3 }];
  assert.deepEqual(await decideInteraction(settings, failed, async (_config, prompt) => {
    assert.equal(situation(prompt).completed[0].problem, problem);
    assert.match(prompt, /A `problem` says why that action did not work/);
    return choices.shift();
  }), { kind: "press", index: 3 });
  // Text that may be in the window already is not typed into the same control a second time, whether it is set or added.
  await stuck(decideInteraction(settings, failed, async () => ({ kind: "set", index: 0, value: "Dana" })), /did nothing I could see/);
  const body = { ...form, controls: [{ role: "AXTextArea", label: "Body", actions: ["set", "add"] }], completed: [{ kind: "add", label: "Body", changed: false, problem }] };
  for (const kind of ["add", "set"]) {
    await stuck(decideInteraction(settings, interactionSchema.parse(body), async () => ({ kind, index: 0, value: "Hello" })), /did nothing I could see/, kind);
  }
});

test("an answer that cannot work is asked again before the request ends", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const press = { kind: "press", index: 3 }, done = { kind: "done", reply: "Added" };
  const run = async (first: object, second: object, change: object = {}, verdict?: boolean) => {
    const prompts: string[] = [], answers = [first, second];
    const result = await decideInteraction(jev, interactionSchema.parse({ ...form, plannerKey: plannerKey(jev), ...change }),
      async (_config, prompt) => { prompts.push(prompt); return answers.shift(); }, undefined, async () => verdict);
    return { result, refused: prompts.slice(1).map(prompt => /was refused: ([^.]+)/.exec(prompt)?.[1]) };
  };
  const inspected = [{ kind: "inspectMenu", label: "File", changed: true }], unchanged = [{ kind: "press", label: "Vegetarian", changed: false }];
  const added = [{ kind: "press", label: "Add guest", changed: true }];
  for (const [first, change, verdict, why] of [
    [{ kind: "look" }, { visual: true }, undefined, /already read/], [{ kind: "find", value: "the plus sign" }, {}, undefined, /not allowed/],
    [{ kind: "find", value: "the plus sign" }, { sight: true, completed: [{ kind: "click", label: "the plus sign", changed: false }] }, undefined, /already clicked/],
    [done, { completed: inspected }, undefined, /only looked into a menu/], [done, { completed: unchanged }, undefined, /changed nothing/],
    [done, { completed: added }, false, /does not see/],
  ] as const) {
    const { result, refused } = await run(first, press, change, verdict);
    assert.deepEqual(result, press);
    assert.equal(refused.length, 1);
    assert.match(refused[0]!, why);
  }
  // A clear yes of the decision model is proof enough after a press that showed no change, and an app may still be starting.
  assert.deepEqual((await run(done, press, { completed: unchanged }, true)).result, done);
  // Without one the person gets to know what the planner saw, and that nothing changed.
  await stuck(decideInteraction(jev, interactionSchema.parse({ ...form, plannerKey: plannerKey(jev), completed: unchanged }), async () => done, undefined,
    async () => undefined), /^Could not verify the last action: .* The planning model says “Added”/);
  assert.deepEqual((await run({ kind: "wait" }, press)).result, { kind: "wait" });
});

test("a planner is told which part of its answer is missing", async () => {
  const prompts: string[] = [], whole = { kind: "report", outcome: "observed", actual: "The menu has four modes.", evidence: [0] };
  const { evidence: _, ...short } = whole;
  const result = await decideInteraction(settings, interactionSchema.parse(form), async (_config, prompt) => { prompts.push(prompt); return prompts.length > 1 ? whole : short; });
  assert.match(prompts[1], /was refused: it is not one of the JSON forms described here\. evidence: /);
  assert.equal(result.kind, "report");
});

test("a step Bob can do is not handed to the person", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const input = interactionSchema.parse({ ...form, plannerKey: plannerKey(jev) });
  const hand = { kind: "blocked", reply: "Please tick Vegetarian and tell me when it is done." }, tick = { kind: "press", index: 2 };
  const run = async (answers: object[], verdict: boolean | undefined) => {
    let asked = 0;
    const result = await decideInteraction(jev, input, async () => answers[asked++], undefined, async (_config, question, evidence) => {
      assert.match(question, /ask the person to do a step/);
      assert.equal(JSON.parse(evidence).reply, hand.reply);
      return verdict;
    });
    return { result, asked };
  };
  assert.deepEqual(await run([hand, tick], true), { result: tick, asked: 2 });
  // A planner that says it again has a reason, and one that asks what only the person knows is not asked twice.
  assert.deepEqual(await run([hand, hand], true), { result: hand, asked: 2 });
  for (const verdict of [false, undefined]) assert.deepEqual(await run([hand], verdict), { result: hand, asked: 1 });
});

test("the planner is told that an editor holds a text, and where a new text goes then", async () => {
  const told = async (more?: string, goal = "Write a short poem about the sea") => {
    let asked = "";
    const page = { role: "AXTextArea", label: "First Text View", actions: ["set", "add"], ...(more ? { more } : {}) };
    await decideInteraction(settings, interactionSchema.parse({ ...form, goal, controls: [page] }),
      async (_config, prompt) => { asked = prompt; return { kind: "add", index: 0, value: "Waves" }; });
    return asked;
  };
  const held = await told("holds text");
  assert.match(held, /gets a document or a note of its own: open an empty one first/);
  assert.match(held, /\n0\|TextArea\|First Text View\|set add\|\|holds text$/);
  assert.doesNotMatch(await told(), /holds text/);
  // It is not told to use the open editor as well: told both, it added a new text to the one the person had open.
  const letter = "Write a letter to the harbour master";
  assert.match(await told(undefined, letter), /Use the existing matching editor/);
  assert.doesNotMatch(await told("holds text", letter), /existing matching editor/);
});

test("a planner does not give up on what a long list holds further on", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const controls = [
    { role: "AXScrollArea", label: "Scroll area of notes", actions: ["scrollDown", "scrollUp"] },
    { role: "AXRow", label: "Anchor list", actions: ["select"], state: "unselected" },
  ];
  const more = { role: "AXStaticText", label: "Not all entries of this window's lists are shown here. Scroll or search for the others.", actions: [] };
  const page = { role: "AXGroup", label: "More of this page, further down", actions: ["scrollDown"] };
  const stop = { kind: "blocked", reply: "I can't see a note called Tide table." }, on = { kind: "scrollDown", index: 0, value: "Tide table" };
  const run = async (answers: object[], missing: boolean, change: object = {}) => {
    const input = interactionSchema.parse({ ...form, goal: "Show the note Tide table", controls: [...controls, more], plannerKey: plannerKey(jev), ...change });
    const prompts: string[] = [];
    const result = await decideInteraction(jev, input, async (_config, prompt) => { prompts.push(prompt); return answers[prompts.length - 1]; }, undefined,
      async (_config, question) => /could not be found/.test(question) && missing);
    return { result, prompts };
  };
  for (const shown of [[...controls, more], [...controls, page]]) {
    const { result, prompts } = await run([stop, on], true, { controls: shown });
    assert.deepEqual([result, prompts.length], [on, 2]);
    assert.match(prompts[0], /This window holds more than is listed here/);
    assert.match(prompts[1], /was refused: not all of the list or page is shown/);
  }
  // It may say so again, and a question that is about something else goes to the person at once.
  assert.deepEqual((await run([stop, stop], true)).result, stop);
  assert.deepEqual((await run([stop], false)).prompts.length, 1);
  // Nothing is left to look through in a list that is shown whole, at the end of a list or after a search.
  for (const change of [{ controls }, { completed: [{ kind: "scrollDown", label: "Scroll area of notes", changed: true, problem: "“Tide table” did not show up." }] },
    { completed: [{ kind: "set", label: "Search", changed: true, verifiedInput: "Tide table" }] }]) {
    const { result, prompts } = await run([stop], true, change);
    assert.deepEqual([result, prompts.length], [stop, 1]);
  }
  assert.doesNotMatch((await run([stop], true, { controls })).prompts[0], /This window holds more/);
});

test("windows are not brought forward in turn without end", async () => {
  const controls = [{ role: "AXWindow", label: "Another window → Recipes", actions: ["raise"] }, { role: "AXMenuBarItem", label: "Window", actions: ["inspectMenu"] }];
  const comes = (title: string, before: string) => ({ changed: true, appeared: ["Another window → " + before, title] });
  const raise = (title: string, before: string) => ({ kind: "raise", label: "Another window → " + title, ...comes(title, before) });
  const chosen = (title: string, before: string) => ({ kind: "press", label: "Window → " + title, ...comes(title, before) });
  const look = { kind: "inspectMenu", label: "Window", changed: true, appeared: ["Window → Recipes"] }, save = { kind: "press", label: "Save", changed: true };
  const stuck = { kind: "blocked", reply: "No open window is called Trip plans." };
  const run = async (answer: object, completed: object[]) => {
    const prompts: string[] = [];
    const result = await decideInteraction(settings, interactionSchema.parse({ ...state, controls, completed }), async (_config, prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? answer : stuck;
    }, undefined, async () => undefined);
    if (prompts.length > 1) assert.match(prompts[1]!, /was refused: you went through these windows before/);
    return result;
  };
  const back = { kind: "raise", index: 0 }, menu = { kind: "inspectMenu", index: 1 };
  const there = raise("Boats", "Recipes"), here = raise("Recipes", "Boats");
  assert.deepEqual(await run(back, [there, here, there]), stuck);
  assert.deepEqual(await run(menu, [look, chosen("Boats", "Recipes"), here, look, chosen("Boats", "Recipes")]), stuck);
  // A look at each window and then back to the right one is no such round, and neither is one with work done on the way.
  assert.deepEqual(await run(back, [here, there]), back);
  assert.deepEqual(await run(back, [here, raise("Trip notes", "Recipes"), raise("Boats", "Trip notes")]), back);
  assert.deepEqual(await run(back, [there, here, save, there]), back);
  assert.deepEqual(await run(menu, [there, here, there]), menu);
});

test("the entry of a list that the words name opens before the planning model is asked", async () => {
  const jevs = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), planned = { kind: "press", index: 1 };
  const row = (label: string, more: object = {}) => ({ role: "AXRow", label, actions: ["press", "select"], ...more });
  const controls = [{ role: "AXTextField", label: "Find", actions: ["set", "confirm"] }, { role: "AXButton", label: "New", actions: ["press"] }, row("Noam, Boat trip"),
    row("Tom, Budget for the pier", { more: "Has files" }), row("Lena, Interview", { actions: [], state: "selected" })];
  const asked: unknown[] = [];
  const run = async (goal: string, entry: string, { sure = 0.6, one = 0.5, config = jevs, ...more }: { sure?: number; one?: number; config?: typeof settings; [key: string]: unknown } = {}) => {
    const pick: AskJev = async (evidence, questions) => {
      if (!("one" in questions)) throw new Error("another question");
      asked.push(JSON.parse(evidence as string));
      return { which: { choice: entry, confidence: sure, probabilities: { [entry]: sure } }, one: { noul: one } } as never;
    };
    return decideInteraction(config, interactionSchema.parse({ ...state, goal, plannerKey: plannerKey(config), controls, appName: "Letters", ...more }), async () => planned, undefined, async () => undefined, pick);
  };
  assert.deepEqual(await run("Open the letter about the budget", "entry 2"), { kind: "press", index: 3, irreversible: false });
  assert.deepEqual(asked, [{ goal: "Open the letter about the budget", app: "Letters", entries: ["1. Noam, Boat trip", "2. Tom, Budget for the pier, Has files", "3. Lena, Interview"] }]);
  // The last words count, and an entry to select stays closed.
  assert.deepEqual(await run("Go to my letters\nThe person then said: open the one from Noam", "entry 1"), { kind: "press", index: 2, irreversible: false });
  assert.equal((asked.at(-1) as { goal: string }).goal, "open the one from Noam");
  assert.deepEqual(await run("Select the one from Noam", "entry 1"), { kind: "select", index: 2, irreversible: false });
  // Without a sure answer, and for an entry that is open already, the planning model decides.
  for (const [entry, more] of [["entry 2", { sure: 0.59 }], ["entry 2", { one: 0.49 }], ["none", {}], ["entry 3", {}]] as const) assert.deepEqual(await run("Open the letter about the budget", entry, more), planned, entry + JSON.stringify(more));
  // Nobody asks about work of another kind, a file that no list shows, work that has begun, or without that decision model.
  asked.length = 0;
  for (const goal of ["Archive the letter about the budget", "Open the attached file"]) assert.deepEqual(await run(goal, "entry 2"), planned, goal);
  assert.deepEqual(await run("Open the letter about the budget and answer it", "entry 2", { completed: [{ kind: "press", label: "Tom, Budget for the pier", changed: false }] }), planned);
  assert.deepEqual(await run("Open the letter about the budget", "entry 2", { config: settings }), planned);
  assert.deepEqual(asked, []);
  // What is attached is one of the files the window lists, never a letter that says it has some. The question names the letter that is open, and takes a surer answer.
  const files = [...controls, row("Pier plan.docx, 30 KB"), row("Prices 2026.xlsx, 1.2 MB")];
  assert.deepEqual(await run("Open the attached prices", "entry 2", { one: 0.8, controls: files }), { kind: "press", index: 6, irreversible: false });
  assert.deepEqual(asked, [{ goal: "Open the attached prices", app: "Letters", entries: ["1. Pier plan.docx, 30 KB", "2. Prices 2026.xlsx, 1.2 MB"], open: "Lena, Interview" }]);
  assert.deepEqual(await run("Open the file Tom attached", "entry 1", { one: 0.79, controls: files }), planned);
  // A file that is marked is not open: a click marked it. Only to choose it there is nothing left to do.
  const marked = [...controls, row("Pier plan.docx, 30 KB", { actions: ["press"], state: "selected" })];
  assert.deepEqual(await run("Open the attached file", "entry 1", { one: 0.8, controls: marked }), { kind: "press", index: 5, irreversible: false });
  assert.deepEqual(await run("Select the attached file", "entry 1", { one: 0.8, controls: marked }), planned);
  // In a window of its own the letter goes by the title.
  await run("Open the attachment", "entry 1", { one: 0.8, controls: [{ role: "AXWindow", label: "Another window → Letters", actions: ["raise"] }, { role: "AXWindow", label: "Budget for the pier", actions: [] }, row("Pier plan.docx, 30 KB")] });
  assert.equal((asked.at(-1) as { open: string }).open, "Budget for the pier");
});

test("the work ends with the entry that the words name, whatever the window calls it", async () => {
  const jevs = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), planned = { kind: "press", index: 2 }, entry = "3 messages,  Lena, Pier works";
  const controls = [{ role: "AXTable", label: "Letters", actions: [], state: "12 rows" }, { role: "AXRow", label: "Expanded, 3 messages, Pier works", actions: ["press"], state: "unselected" }, { role: "AXRow", label: "Tom, Pier plans", actions: ["press"] },
    { role: "AXStaticText", label: "Re: Pier works", actions: [] }];
  const pressed = { kind: "press", label: entry, changed: true, appeared: ["Letters (12 rows)", "Expanded, 3 messages, Pier works (unselected)", "Re: Pier works"] }, asked: unknown[] = [];
  const run = async (goal: string, { all = 0.75, window = 0.3, config = jevs, ...more }: { all?: number; window?: number; config?: typeof settings; [key: string]: unknown } = {}) => {
    const judge = async (_config: unknown, question: Check, evidence: string, _signal: unknown, yes = 0.85) => {
      if (asksOf(question).startsWith("Has everything")) return window >= yes;
      if (!asksOf(question).endsWith("Is there nothing left of `goal` to do?")) return false;
      asked.push(JSON.parse(evidence));
      return all >= yes;
    };
    return decideInteraction(config, interactionSchema.parse({ ...state, goal, plannerKey: plannerKey(config), controls, appName: "Letters", completed: [pressed], ...more }),
      async () => new Promise(resolve => setTimeout(() => resolve(planned), 50)), undefined, judge as never, async () => { throw new Error("no answer in time"); });
  };
  const goal = "Open the letter about the pier works", done = { kind: "done", reply: "Done." };
  assert.deepEqual(await run(goal), done);
  assert.deepEqual(asked, [{ goal, app: "Letters", entry: "3 messages, Lena, Pier works" }]);
  assert.deepEqual(await run("Go to my letters\nThe person then said: " + goal, { completed: [{ kind: "press", label: "Letters", changed: true }, pressed], asked: { question: "", after: 1 } }), done);
  // Words that came before the work was over leave the rest of it to do.
  const unfinished = "Answer Lena that I am coming\nThe person then said: Open the one about the pier works";
  await run(unfinished, { asked: { question: "Which letter from Lena?", after: 0 } });
  await run(unfinished, { asked: { question: "", after: 0, finished: true } });
  assert.deepEqual(asked.splice(1).map(one => (one as { goal: string }).goal), ["Go to my letters\nThe person then said: " + goal, unfinished, "Open the one about the pier works"]);
  // Where more is wanted, the planning model goes on.
  assert.deepEqual(await run(goal, { all: 0.74 }), planned);
  // A file opens in an app of its own, and the window there goes by its name. Another window in front says nothing.
  const file = (title: string) => run("Open the attached file", { appName: "Writer", completed: [{ kind: "press", label: "Pier plan.docx,  30 KB", changed: true, appeared: ["Writer"] }],
    controls: [{ role: "AXWindow", label: "Another window → Pier plan", actions: ["raise"] }, { role: "AXWindow", label: title, actions: [] }, { role: "AXButton", label: "Print", actions: ["press"] }] });
  asked.length = 0;
  assert.deepEqual(await file("Pier plan[2]  -  Read-Only"), done);
  assert.deepEqual(await file("Boat list"), planned);
  assert.deepEqual(asked, [{ goal: "Open the attached file", app: "Writer", entry: "Pier plan.docx, 30 KB" }]);
  // Nobody asks while only the list has changed, after a second action, or when the words are for something else.
  asked.length = 0;
  assert.deepEqual(await run(goal, { completed: [{ ...pressed, appeared: pressed.appeared.slice(0, 2) }] }), planned);
  assert.deepEqual(await run(goal, { completed: [pressed, pressed] }), planned);
  assert.deepEqual(await run("Archive the letter about the pier works"), planned);
  assert.deepEqual(asked, []);
});

test("a control that is listed and offers something else is named with that, and not looked for in the picture", async () => {
  const forms: unknown[] = [], prompts: string[] = [], press = { kind: "press", index: 1, label: "Tom, Budget for the pier" };
  const input = interactionSchema.parse({ ...state, goal: "Bring up the letter about the budget", image: "aGk=", moves: true, controls: [...state.controls, { role: "AXRow", label: press.label, actions: ["press"] }] });
  const answers = [{ kind: "press", index: 1, label: "Find" }, press];
  const plan = async (_config: unknown, prompt: string, _signal: unknown, _json: unknown, _key: unknown, _image: unknown, form: unknown) => { forms.push(form); prompts.push(prompt); return answers[forms.length - 1]; };
  assert.deepEqual(await decideInteraction(settings, input, plan as never), { kind: "press", index: 1 });
  assert.deepEqual(forms, ["interact", "interact"]);
  assert.match(prompts[1]!, /was refused: “Find” does not offer "press"\. It offers: set, confirm\./);
});

test("the models hear what the window no longer shows since an action", async () => {
  const jevs = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), completed = [{ kind: "escapeKey", label: "Find", changed: true, gone: ["Find → Whole words", "Find → Next"] }];
  const input = interactionSchema.parse({ ...state, goal: "Put the find panel away", plannerKey: plannerKey(jevs), completed });
  const seen: unknown[] = [], prompts: string[] = [];
  const judge = async (_config: unknown, question: Check, evidence: string) => { if (asksOf(question).startsWith("Has everything")) seen.push(JSON.parse(evidence).completed); return undefined; };
  await decideInteraction(jevs, input, async (_config, prompt) => { prompts.push(prompt); return { kind: "done", reply: "Closed." }; }, undefined, judge as never, async () => { throw new Error("no answer in time"); });
  assert.deepEqual(seen[0], completed);
  assert.deepEqual(situation(prompts[0]!).completed, completed);
});

test("a planner that goes on after the goal is reached looks once more", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const again = { kind: "press", index: 3 }, done = { kind: "done", reply: "Dana Levi is on the list." }, over = { kind: "done", reply: "Done." };
  const run = async (answers: object[], verdict: boolean | undefined, change: object = {}, surer = verdict) => {
    const input = interactionSchema.parse({ ...form, plannerKey: plannerKey(jev), completed: [{ kind: "press", label: "Add guest", changed: true, appeared: ["Dana Levi"] }], ...change });
    const prompts: string[] = [], asked: unknown[] = [];
    const result = await decideInteraction(jev, input, async (_config, prompt) => { prompts.push(prompt); return answers[prompts.length - 1]; }, undefined,
      async (_config, question, evidence, _signal, yes) => {
        if (/a request to find out/.test(asksOf(question))) return false;
        assert.match(asksOf(question), /everything `goal` asks for been done/);
        assert.deepEqual(JSON.parse(evidence).completed, input.completed);
        asked.push(yes);
        // It is less sure at first, and its answers differ a little from one time to the next.
        return yes === 0.5 ? verdict : asked.indexOf(0.7) < asked.length - 1 && surer;
      });
    for (const prompt of prompts.slice(1)) assert.match(prompt, /was refused: all that the goal asks for looks done/);
    return { result, planned: prompts.length, asked };
  };
  // A look, a surer one that would end the work at once, and the one after a planner that insists.
  const once = [0.5, 0.7], twice = [...once, 0.7];
  assert.deepEqual(await run([again, done], true), { result: done, planned: 2, asked: once });
  // So is one that chose something the window does not offer. Told only that, it opened the entry it had selected.
  assert.deepEqual(await run([{ kind: "select", index: 3 }, done], true), { result: done, planned: 2, asked: once });
  // A planner that names the action again knows what is still missing, unless the decision model is surer that nothing is.
  assert.deepEqual(await run([again, again], true, {}, false), { result: again, planned: 2, asked: twice });
  assert.deepEqual(await run([again, again], true), { result: over, planned: 2, asked: twice });
  // A look into a menu changes nothing, so it can go on.
  const menu = { kind: "inspectMenu", index: 4 }, controls = [...form.controls, { role: "AXMenuBarItem", label: "File", actions: ["inspectMenu"] }];
  assert.deepEqual(await run([again, menu], true, { controls }), { result: menu, planned: 2, asked: once });
  // In a picture the planner sees more than the decision model knows. What Bob did before still ends the work, and so does
  // anything once a window closed: the picture shows the next one.
  const tick = { kind: "press", index: 2 }, image = "picture", closed = [{ kind: "press", label: "Close", changed: true, closedWindow: "Trip notes" }];
  assert.deepEqual(await run([again, tick], true, { image }), { result: tick, planned: 2, asked: once });
  assert.deepEqual(await run([again, again], true, { image }), { result: over, planned: 2, asked: twice });
  assert.deepEqual(await run([tick, tick], true, { image, completed: closed }), { result: over, planned: 2, asked: twice });
  // Which window closed is what the person hears where they wanted one closed.
  assert.deepEqual(await run([tick, tick], true, { image, completed: closed, goal: "Close the trip notes" }), { result: { kind: "done", reply: "Closed “Trip notes”." }, planned: 2, asked: twice });
  // A command of the menus that was chosen before is not chosen again either.
  const command = { kind: "command", value: "File → New…" }, chosen = { image, commands: ["File → New…"], completed: [{ kind: "press", label: "File → New…", changed: true }, { kind: "press", label: "Start", changed: true }] };
  assert.deepEqual(await run([command, command], true, chosen), { result: over, planned: 2, asked: twice });
  assert.deepEqual(await run([command, command], true, { ...chosen, completed: chosen.completed.slice(1) }), { result: command, planned: 2, asked: once });
  for (const verdict of [false, undefined]) assert.deepEqual(await run([again], verdict), { result: again, planned: 1, asked: once });
  // There is nothing to ask before the first action, after one that changed nothing or in one part of a longer request.
  for (const change of [{ completed: [] }, { completed: [{ kind: "press", label: "Vegetarian", changed: false }] }, { after: ["Work in Notes"] }]) {
    assert.deepEqual(await run([again], true, change), { result: again, planned: 1, asked: [] });
  }
});

test("work that is surely done ends without waiting for the planner, unless the person wants an answer or a test", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } }), press = { kind: "press", index: 3 };
  const run = async (change: object, aTest = false) => {
    const input = interactionSchema.parse({ ...form, plannerKey: plannerKey(jev), completed: [{ kind: "press", label: "Add guest", changed: true }], ...change });
    let stopped = false;
    const answer = await decideInteraction(jev, input, (_config, _prompt, signal) => new Promise(done => {
      signal!.addEventListener("abort", () => { stopped = true; });
      setTimeout(() => done(press), 60);
    }), undefined, async (_config, question, _evidence, _signal, yes) => /a request to find out/.test(asksOf(question)) ? aTest : yes === 0.7);
    return [answer, stopped];
  };
  const over = [{ kind: "done", reply: "Done." }, true], asked = [press, false];
  assert.deepEqual(await run({}), over);
  assert.deepEqual(await run({ goal: "I have a guest called Dana. Add her" }), over);
  for (const goal of ["Is Dana on the list?", "Add Dana. How many guests are there now", "Add Dana and tell me who is missing", "כמה אורחים יש"]) assert.deepEqual(await run({ goal }), asked, goal);
  assert.deepEqual(await run({}, true), asked);
  // What was done for a request before says nothing about the words that came after it.
  assert.deepEqual(await run({ asked: { question: "", after: 1 } }), asked);
});

test("an answer that says or cites too much is cut, not refused", async () => {
  const input = interactionSchema.parse({ ...filterCheck, controls: Array.from({ length: 7 }, (_, key) => ({ role: "AXButton", label: "Key " + key, actions: ["press"] })) });
  const cited = await decideInteraction(settings, input, async () => ({ ...failure, evidence: [0, 1, 2, 3, 4, 5, 6] }));
  assert.match(cited.reply!, /\nEvidence: Key 0 · Key 1 · Key 2 · Key 3\n/);
  const long = await decideInteraction(settings, input, async () => ({ ...failure, expected: "e".repeat(400), actual: "a".repeat(1_200), evidence: [0] }));
  assert.match(long.reply!, /\nExpected: e{320}\nActual: a{1000}\nEvidence: Key 0\n/);
  assert.deepEqual(await decideInteraction(settings, input, async () => ({ kind: "blocked", reply: "b".repeat(2_100) })), { kind: "blocked", reply: "b".repeat(2_000) });
});

test("only a test ends with a report, other work with its answer", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const report = { kind: "report", outcome: "pass", expected: "1776", actual: "37 times 48 is 1776.", evidence: [0] };
  const end = (answers: object[], isTest: boolean | undefined, change: object = {}) => decideInteraction(jev, interactionSchema.parse({ ...state, plannerKey: plannerKey(jev),
    goal: "Work out 37 times 48 in Sketch Book", completed: [{ kind: "press", label: "=", changed: true }],
    controls: [{ role: "AXStaticText", label: "1776", actions: [] }, { role: "AXButton", label: "Show result", actions: ["press"] }], ...change }),
    async () => answers.shift(), undefined, async (_config, question) => /a request to find out/.test(question) ? isTest : !/what `expected` describes/.test(question));
  assert.deepEqual(await end([report], false), { kind: "done", reply: "37 times 48 is 1776." });
  for (const isTest of [true, undefined]) {
    assert.match((await end([report], isTest)).reply!, /^PASS/);
    assert.match((await end([{ ...report, outcome: "fail" }], isTest)).reply!, /^FAIL/);
  }
  // Work that has not worked out yet gets another try. With no other way left, Bob says what is missing.
  const press = { kind: "press", index: 1 };
  for (const outcome of ["fail", "inconclusive"]) {
    const unsolved = { ...report, outcome, actual: "The result does not show." };
    assert.deepEqual(await end([unsolved, press], false), press);
    assert.deepEqual(await end([unsolved, unsolved], false), { kind: "blocked", reply: "The result does not show." });
  }
  // The answer already stood in the window. Only a test has to be carried out for it.
  assert.deepEqual(await end([report], false, { completed: [] }), { kind: "done", reply: "37 times 48 is 1776." });
  assert.deepEqual(await end([report, press], true, { completed: [] }), press);
  // The next app gets the whole report.
  assert.match((await end([report], false, { after: ["Work in Notes"] })).reply!, /^PASS/);
});

test("a test that saw what it expected has passed, whatever the planner calls it", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const end = async (actual: string, change: object = {}) => (await decideInteraction(jev, interactionSchema.parse({ ...filterCheck, plannerKey: plannerKey(jev), ...change }),
    async () => ({ ...failure, actual }), undefined, async (_config, question, evidence) => {
      assert.match(question, /what `expected` describes is what happened/);
      const lines = JSON.parse(evidence);
      return lines.expected === lines.actual;
    })).reply!;
  assert.match(await end("Only Iris"), /^PASS · Sketch Book\nExpected: Only Iris\nActual: Only Iris\n/);
  assert.match(await end("Fern is still listed"), /^FAIL/);
  // An action that changed nothing proves nothing.
  assert.match(await end("Only Iris", { completed: [{ kind: "press", label: "Filter", changed: false }] }), /^FAIL/);
});

test("a decision model that gives no answer holds nothing up", async () => {
  const jev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
  const input = interactionSchema.parse({ ...form, plannerKey: plannerKey(jev), completed: [{ kind: "press", label: "Add guest", changed: true }] });
  const down = async () => { throw new Error("Model provider returned HTTP 503."); };
  for (const answer of [{ kind: "done", reply: "Added Dana Levi." }, { kind: "blocked", reply: "Which Dana?" }]) {
    assert.deepEqual(await decideInteraction(jev, input, async () => answer, undefined, down), answer);
  }
  // A request the person stopped ends there.
  const stop = new AbortController();
  await assert.rejects(decideInteraction(jev, input, async () => ({ kind: "blocked", reply: "Which Dana?" }), stop.signal, async () => { stop.abort(new Error("stopped")); throw new Error("aborted"); }), /stopped/);
});

test("an answer in a provider's own form loses its empty fields, also in the actions that follow", () => {
  const empty = { reply: null, irreversible: null, links: null, outcome: null, expected: null, actual: null, evidence: null, reason: null };
  const answer = { kind: "set", index: 0, value: "Dana", ...empty, then: [{ kind: "press", index: 2, value: null }, { kind: "set", index: 1, value: "Levi" }] };
  assert.deepEqual(normalizeStructuredArgs(answer, "interact"),
    { kind: "set", index: 0, value: "Dana", then: [{ kind: "press", index: 2 }, { kind: "set", index: 1, value: "Levi" }] });
  assert.deepEqual(normalizeStructuredArgs({ kind: "press", index: 2, value: null, ...empty, then: null }, "interact"), { kind: "press", index: 2 });
  assert.deepEqual(normalizeStructuredArgs({ kind: "wait", index: null, then: [] }, "interact"), { kind: "wait" });
  assert.deepEqual(normalizeStructuredArgs({ kind: "scrollDown", index: 1, value: "Tide table", then: [] }, "interact"), { kind: "scrollDown", index: 1, value: "Tide table" });
});

test("a clear answer that names its kind another way is taken without asking again", async () => {
  const selected = interactionSchema.parse({ ...state, goal: "Select the file Crew names", controls: [{ role: "AXRow", label: "Crew names", actions: ["press", "select"], state: "selected" }],
    completed: [{ kind: "select", label: "Crew names", changed: true }] });
  const answers = async (given: unknown, change: object = {}) => {
    let asked = 0;
    const answer = await decideInteraction(settings, { ...selected, ...change }, async () => { asked += 1; return asked === 1 ? given : { kind: "blocked", reply: "Asked again" }; });
    return [asked, answer];
  };
  const done = { kind: "done", reply: "Crew names is selected." };
  for (const given of [done, { done: { reply: done.reply } }, { reply: done.reply }]) assert.deepEqual(await answers(given), [1, done]);
  assert.deepEqual(await answers({ press: { label: "Crew names", index: 0 } }), [1, { kind: "press", index: 0 }]);
  assert.deepEqual(await answers({ reply: "Which of the two?" }), [1, { kind: "blocked", reply: "Which of the two?" }]);
  // Anything else still goes back to the planner, and so does a word that the work is done after an action without effect.
  for (const given of [{}, { done: true }, { reply: done.reply, index: 0 }]) assert.equal((await answers(given))[0], 2, JSON.stringify(given));
  assert.equal((await answers({ reply: done.reply }, { completed: [{ kind: "select", label: "Crew names", changed: false }] }))[0], 2);
});

test("keys that make another number than the goal has are looked at once more", async () => {
  const names = ["7", "8", "9", "×", "4", "5", "6", "−", "1", "2", "3", "+", "0", ".", "=", "Mon 15"];
  const run = async (goal: string, rows: string[], change: object = {}) => {
    const answers = rows.map(row => {
      const [first, ...then] = row.split(" ").map(label => ({ kind: "press", index: names.indexOf(label) }));
      return { ...first, then };
    });
    const prompts: string[] = [];
    const answer = await decideInteraction(settings, interactionSchema.parse({ ...state, goal, controls: names.map(label => ({ role: "AXButton", label: "Keypad → " + label, actions: ["press"] })), ...change }),
      async (_config, prompt) => { prompts.push(prompt); return answers[prompts.length - 1]; });
    for (const prompt of prompts.slice(1)) assert.match(prompt, /was refused: its keys make the number \d+, which the goal does not have/);
    const pressed = answer as { index: number; then?: { index: number }[] };
    return [[pressed, ...(pressed.then ?? [])].map(({ index }) => names[index]).join(" "), prompts.length];
  };
  const sum = "What is 37 times 48 in Sketch Book";
  for (const wrong of ["7 8 × 4 8 =", "7 3 × 4 8 =", "3 7 × 8 4"]) assert.deepEqual(await run(sum, [wrong, "3 7 × 4 8 ="]), ["3 7 × 4 8 =", 2]);
  // A planner that means another number says so by giving its answer again.
  assert.deepEqual(await run("Set the timer to 5 minutes", ["5 0 0", "5 0 0"]), ["5 0 0", 2]);
  // Whole numbers and their parts, decimals, a number the row does not end yet and one it goes on with.
  for (const [goal, row] of [[sum, "3 7 × 4 8 ="], [sum, "3 7 × 4"], ["Add 6 to 1,250.50", "1 2 5 0 . 5 0 + 6"], ["Dial 054-123 45", "0 5 4 1 2 3 4 5"], ["What is 15 % of 80", "8 0 × 0 . 1 5 ="],
    ["Press the seven, then the eight", "7 8"], ["Book the 15th for 2", "2"]]) assert.deepEqual(await run(goal, [row]), [row, 1]);
  const begun = ["5", "4"].map(label => ({ kind: "press", label: "Keypad → " + label, changed: true }));
  assert.deepEqual(await run("Dial 5412 in Sketch Book", ["1 2"], { completed: begun }), ["1 2", 1]);
  assert.deepEqual(await run("Dial 5412 in Sketch Book", ["2 1", "1 2"], { completed: begun }), ["1 2", 2]);
});

test("a control the planner names counts more than the number it gives for it", async () => {
  const keys = interactionSchema.parse({ ...state, goal: "What is 12 times 7 in Sketch Book", controls: ["7", "1", "2", "×", "="].map(label => ({ role: "AXButton", label, actions: ["press"] })) });
  const press = (label: string, index: number) => ({ kind: "press", label, index });
  // Numbers are the easiest to mix up: "press 7" as index 7, which is not there or is another key.
  assert.deepEqual(await decideInteraction(settings, keys, async () => ({ ...press("1", 1), then: [press("2", 3), press("×", 3), press("7", 7), press("=", 4)] })),
    { kind: "press", index: 1, then: [2, 3, 0, 4].map(index => ({ kind: "press", index })) });
  // The start of a long label is enough, in any case and spacing. A name two controls start with leaves the number.
  const rooms = interactionSchema.parse({ ...state, controls: [{ role: "AXLink", label: "Room 201, garden view", actions: ["press"] }, { role: "AXLink", label: "Room 204, sea view", actions: ["press"] },
    { role: "AXStaticText", label: "Room 207", actions: [] }] });
  assert.deepEqual(await decideInteraction(settings, rooms, async () => press("room  204", 0)), { kind: "press", index: 1 });
  assert.deepEqual(await decideInteraction(settings, rooms, async () => press("Room", 0)), { kind: "press", index: 0 });
  // The name after a section will do where the number points at it. Invisible marks, symbols and quotes make no other name.
  const labels = ["Guests → Add", "Add to cart", "\u200eSearch", "Don’t save", "❤️ Favourites", "Rooms → Add"];
  const chat = interactionSchema.parse({ ...state, controls: labels.map(label => ({ role: "AXButton", label, actions: ["press"] })) });
  for (const [label, index, meant] of [["Add", 0, 0], ["Add", 5, 5], ["Add to", 0, 1], ["Search", 2, 2], ["search", 4, 2], ["Don't save", 3, 3], ["Favourites", 4, 4]] as const) {
    assert.deepEqual(await decideInteraction(settings, chat, async () => press(label, index)), { kind: "press", index: meant }, label);
  }
  await stuck(decideInteraction(settings, chat, async () => press("Add", 3)), /found no way to do that here/, "Two controls go by “Add”.");
  // "Click" is a press of a control that offers one, also in a row of actions.
  const click = { ...press("Room 201", 0), kind: "click" };
  assert.deepEqual(await decideInteraction(settings, rooms, async () => ({ ...click, then: [{ ...press("Room 204", 1), kind: "click" }] })), { kind: "press", index: 0, then: [{ kind: "press", index: 1 }] });
  // A name that no control offering the action goes by is asked again, and ends a row of actions.
  const prompts: string[] = [];
  assert.deepEqual(await decideInteraction(settings, rooms, async (_config, prompt) => { prompts.push(prompt); return prompts.length === 1 ? press("Room 207", 1) : press("Room 204", 1); }),
    { kind: "press", index: 1 });
  assert.match(prompts[1], /was refused: control 1 does not go by “Room 207”/);
  assert.deepEqual(await decideInteraction(settings, rooms, async () => ({ ...press("Room 201", 0), then: [press("Room 207", 2), press("Room 204", 1)] })), { kind: "press", index: 0 });
  // An answer with a name and no number goes by the name, unless none or several go by it.
  const sea = { kind: "press", label: "Room 204" };
  assert.deepEqual(await decideInteraction(settings, rooms, async () => ({ ...sea, then: [{ kind: "press", label: "Room 201" }] })),
    { kind: "press", index: 1, then: [{ kind: "press", index: 0 }] });
  for (const label of ["Room", "Hall"]) {
    const asked: string[] = [];
    assert.deepEqual(await decideInteraction(settings, rooms, async (_config, prompt) => asked.push(prompt) === 1 ? { kind: "press", label } : sea), { kind: "press", index: 1 });
    assert.match(asked[1], new RegExp("was refused: no single control that offers this goes by “" + label + "”"));
  }
});

test("an app's own commands are listed with their control and carried out by their name", async () => {
  const chat = (label: string) => ({ role: "AXButton", label: "Chats → " + label, actions: ["press", "scrollDown", "act"], state: "unselected", named: ["Pin", "Archive", "Delete"] });
  const chats = interactionSchema.parse({ ...state, goal: "Archive the chat with Dana", controls: [chat("Dana"), chat("Tom"), { role: "AXScrollArea", label: "Chats", actions: ["scrollDown"] }] });
  const answer = (choice: object) => decideInteraction(settings, chats, async (_config, prompt) => {
    // The second entry of a section leaves its name out, and only the list itself is offered for scrolling.
    assert.ok(prompt.endsWith("\n0|Button|Chats → Dana|press act(Pin, Archive, Delete)\n1|Button|→ Tom|press act(Pin, Archive, Delete)\n2|ScrollArea|Chats|scrollDown"), prompt.slice(-300));
    return choice;
  });
  const archive = { kind: "act", index: 0, value: "Archive" };
  assert.deepEqual(await answer(archive), archive);
  assert.deepEqual(await answer({ ...archive, label: "Tom", value: "archive.", then: [{ ...archive, label: "Dana", value: "PIN" }] }), { kind: "act", index: 1, value: "Archive", then: [{ kind: "act", index: 0, value: "Pin" }] });
  await stuck(answer({ ...archive, value: "Mute" }), /found no way to do that here/);
  await stuck(answer({ kind: "act", index: 0 }), /could not work out the next step/);
  await stuck(answer({ ...archive, index: 2 }), /found no way to do that here/);
});

test("the rules for a test are told only where the words can mean one", async () => {
  const told = async (goal: string, history: object[] = []) => {
    let asked = "";
    await decideInteraction(settings, interactionSchema.parse({ ...state, goal, history }), async (_config, prompt) => { asked = prompt; return { kind: "set", index: 0, value: "boats" }; });
    return asked.includes("When the goal itself asks to test an app");
  };
  for (const goal of ["Test the search", "Find out whether the filter works", "Try the search with two words and write down the steps"]) assert.equal(await told(goal), true, goal);
  for (const goal of ["Search for boats", "Open my chat with Dana"]) assert.equal(await told(goal), false, goal);
  assert.equal(await told("Do it with two words", [{ role: "user", text: "Test the search" }]), true);
});

test("the planner reads what else the row of an entry shows", async () => {
  const notes = interactionSchema.parse({ ...state, controls: [{ role: "AXRow", label: "Harbour plans", actions: ["select"], state: "unselected", more: "2 pages · Monday" }] });
  await decideInteraction(settings, notes, async (_config, prompt) => {
    assert.match(prompt, /\n0\|Row\|Harbour plans\|select\|\|2 pages · Monday$/);
    return { kind: "select", index: 0 };
  });
});

test("of a list that Bob read on below what is in view the planner reads the first entries, and hears once that it goes on", async () => {
  const entries = (list: number, count: number, name: string) => Array.from({ length: count }, (_, at) => ({ role: "AXRow", label: `${name} ${at + 1}`, actions: ["select"], list }));
  const goesOn = (list: number) => ({ role: "AXStaticText", label: "This list has more entries.", actions: [], list });
  const told = async (count: number) => {
    const controls = [...entries(4, count, "Parcel"), goesOn(4), ...entries(9, 3, "Folder"), goesOn(9), { role: "AXButton", label: "Forward", actions: ["press"] }];
    let read: string[] = [];
    await decideInteraction(settings, interactionSchema.parse({ ...state, controls }), async (_config, prompt) => {
      read = prompt.split("\n").filter(line => /^\d+\|/.test(line));
      return { kind: "press", index: count + 5 };
    });
    return read;
  };
  // What a window shows by itself is told in full, as it always was.
  assert.equal((await told(40)).length, 40 + 1 + 3 + 1);
  const read = await told(300), at = (index: number) => read.find(line => line.startsWith(index + "|"));
  assert.deepEqual([read.length, at(59), at(60)], [60 + 1 + 3 + 1, "59|Row|Parcel 60|select", undefined]);
  // Every number still names the same control.
  assert.deepEqual([at(300), at(301), at(305)], ["300|StaticText|This list has more entries.", "301|Row|Folder 1|select", "305|Button|Forward|press"]);
});

test("a step that cannot be done is named to the person, and another command is no way around it", async () => {
  const label = "File → Compress", gone = "The app does not offer this command now: it is greyed out or gone from the menu.", goal = "Put the invoices in this folder into one zip";
  const files = (marked: boolean) => ["Invoice Boat Yard.txt", "Invoice Ferry Office.txt"].map(name => ({ role: "AXRow", label: name, actions: marked ? [] : ["select"], ...(marked ? { state: "selected" } : {}), list: 0 }));
  const completed = [{ kind: "select", label: "2 entries", changed: true }, { kind: "press", label, changed: false, problem: gone }], ways: string[] = [];
  const next = (done: number) => decideInteraction(withJev, interactionSchema.parse({ target, appName: "Garden Files", goal, plannerKey: plannerKey(withJev), history: [], completed: completed.slice(0, done),
    commands: [label, "File → New Folder with Selection"], controls: files(done > 0) }), async (_config, prompt, _signal, _json, _key, _image, form) => {
    if (form === "text") {
      ways.push(prompt);
      return { text: prompt.includes("does not work here") ? "1. Choose File → New Folder with Selection." : "1. Select the invoices.\n2. Choose File → Compress." };
    }
    return form === "asked" ? { what: "invoices", from: "", to: "" } : form === "entries" ? { lines: [0, 1] } : { kind: "command", value: label, irreversible: false };
  }, undefined, async (_config, { instructions }: any, evidence) => /marking several entries|with the marked entries/.test(instructions) || /go to the end of the job/.test(instructions) && !evidence.includes("New Folder"),
  async (state, questions) => {
    const step = JSON.parse(state).way?.findIndex((one: string) => /^\d+\. Select /.test(one)), choice = "which" in questions && "criteria" in questions.which! && /does it mark/.test(questions.which.instructions) ? "step " + (step + 1) : "none";
    return { which: { choice, probabilities: { [choice]: 1 } } } as never;
  });
  assert.deepEqual(await next(0), { kind: "select", index: 0, also: [1], keep: false, irreversible: false });
  assert.deepEqual(await next(1), { kind: "command", value: label, irreversible: false });
  assert.deepEqual(await next(2), { kind: "blocked", reply: "I could not do “" + label + "” here. " + gone + " Tell me another way, or do that step yourself and say “go on”." });
  assert.ok(ways.some(prompt => prompt.includes("does not work here")), "nobody asked for another way");
});

test("a step is done once the planning model gives its command a third time", async () => {
  const label = "File → Duplicate", goal = "Make copies of the invoices in this folder", completed = [{ kind: "select", label: "2 entries", changed: true }, { kind: "press", label, changed: true }, { kind: "press", label, changed: true }];
  const files = ["Invoice Boat Yard.txt", "Invoice Ferry Office.txt"].map(name => ({ role: "AXRow", label: name, actions: [], state: "selected", list: 0 })), first = files.map(row => ({ ...row, actions: ["select"], state: undefined }));
  const next = (done: number) => decideInteraction(withJev, interactionSchema.parse({ target, appName: "Garden Files", goal, plannerKey: plannerKey(withJev), history: [], completed: completed.slice(0, done), commands: [label], controls: done ? files : first }),
    async (_config, _prompt, _signal, _json, _key, _image, form) => form === "text" ? { text: "1. Select the invoices.\n2. Make a copy of each of them." } : form === "asked" ? { what: "invoices", from: "", to: "" } : form === "entries" ? { lines: [0, 1] } : { kind: "command", value: label, irreversible: false },
    undefined, async (_config, { instructions }: any) => /marking several entries|with the marked entries|go to the end of the job/.test(instructions), async (_state, questions) => {
      const { instructions = "" } = ("which" in questions ? questions.which : {}) as { instructions?: string }, choice = /does it mark/.test(instructions) ? "step 1" : /comes next/.test(instructions) ? "step 2" : "none";
      return { which: { choice, probabilities: { [choice]: 1 } } } as never;
    });
  assert.deepEqual(await next(0), { kind: "select", index: 0, also: [1], keep: false, irreversible: false });
  for (const done of [1, 2]) assert.deepEqual(await next(done), { kind: "command", value: label, irreversible: false }, String(done));
  assert.deepEqual(await next(3), { kind: "done", reply: "Done with these 2: “Invoice Boat Yard.txt”, “Invoice Ferry Office.txt”." });
});

test("a command that does nothing for good loses the mark the planning model gave it, and only then", async () => {
  const goal = "Compress the folder Boats", controls = [{ role: "AXButton", label: "Invite", actions: ["press"] }], commands = ["File → Compress “Boats”"];
  for (const [answer, says] of [[{ kind: "command", value: "File → Compress" }, false], [{ kind: "press", index: 0 }, false], [{ kind: "press", index: 0 }, true], [{ kind: "press", index: 0 }, undefined]] as const) {
    const buttons: string[] = [], input = interactionSchema.parse({ target, goal, plannerKey: plannerKey(withJev), history: [], completed: [], controls, commands, image: "c2lhbGw=" });
    const decided = await decideInteraction(withJev, input, async () => ({ ...answer, irreversible: true }), undefined, async (_config, question: any, evidence) => {
      if (!/about to press the button/.test(question.instructions ?? question)) return undefined;
      buttons.push(JSON.parse(evidence).button);
      return says;
    }, async () => ({}) as never);
    assert.deepEqual(decided, { ...answer, ...("value" in answer ? { value: commands[0] } : {}), irreversible: says !== false });
    assert.deepEqual(buttons, ["value" in answer ? commands[0] : "Invite"]);
  }
});

test("a job for several entries is not done while none of them was marked, unless the planning model says so again", async () => {
  const goal = "Put the invoices into a new folder", rows = ["Invoice 1", "Invoice 2"].map(label => ({ role: "AXRow", label, actions: ["select"], list: 0 })), made = { kind: "press", label: "File → New Folder", changed: true };
  const end = async (completed: object[], several: boolean, words = goal) => {
    const prompts: string[] = [], input = interactionSchema.parse({ target, goal: words, plannerKey: plannerKey(withJev), history: [], completed, controls: rows, image: "c21hbGw=" });
    const answer = await decideInteraction(withJev, input, async (_config, prompt, _signal, _json, _key, _image, form) => {
      if (form !== "interact") return {};
      prompts.push(prompt);
      return { kind: "done", reply: "All of them are in the new folder." };
    }, undefined, async (_config, question: any) => /marking several entries/.test(question.instructions ?? question) ? several : undefined, async () => ({}) as never);
    assert.deepEqual(answer, { kind: "done", reply: "All of them are in the new folder." });
    return prompts;
  };
  const twice = await end([made], true);
  assert.equal(twice.length, 2);
  assert.match(twice[1]!, /none of them was marked so far/);
  assert.equal((await end([{ kind: "select", label: "2 entries", changed: true }, made], true, goal + " Old")).length, 1);
  assert.equal((await end([made], false, "Make a new folder")).length, 1);
});
