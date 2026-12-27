import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { resolveDataDirectory } from "../src/data-directory.js";
import { masterSettingsSchema, ownApps, resolveMasterRequest, saveMasterSettings, masterSettings } from "../src/bob-master/core.js";
import { decideInteraction, interactionSchema, plannerKey } from "../src/bob-master/interaction.js";
import { aboutMemory, answerMemory, memoryModel, readMemories, recall, reviewMemory, memoryCommand, toRemember } from "../src/bob-master/memory.js";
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
  // What to remember stands before these words, in this request or in the one before.
  for (const text of ["Remember this", "Bob, please remember that.", "Keep that in mind", "Don't forget it, please", "I prefer blue. Remember that"]) {
    assert.equal(memoryCommand(text), true, text);
  }
  for (const text of ["Forget it", "Forget that, open Notes", "My notes are open, find the latest entry", "Remember this as morning", "Type remember to post the package", "Show me my emails in Outlook"]) {
    assert.equal(memoryCommand(text), false, text);
  }
});

test("\"remember that\" keeps what the person said before it, in the same request or the last one", async () => {
  const notes = { key: "notes-app", value: "Paper Planner" };
  const services = (changes: unknown[], words?: RegExp) => ({
    jev: async (_: unknown, questions: object) => {
      assert.deepEqual(Object.keys(questions), ["fact0"], "The person asked for it, so nobody has to say whether it lasts");
      return { fact0: { noul: 0.3 } };
    },
    plan: async (_: unknown, prompt: string) => { if (words) assert.match(prompt, words); return { changes }; },
  });
  const answer = (words: string, before: string | undefined, changes: unknown[], said?: RegExp) => answerMemory(words, before, settings, undefined, services(changes, said));
  assert.equal(await answer("Remember that", "Switch to that one. My notes are in Paper Planner", [notes], /"candidates":\["Switch to that one\. My notes are in Paper Planner"\]/),
    "Remembered. Notes app: Paper Planner.");
  assert.deepEqual(readMemories(settings), [notes]);
  // What it holds already is no change, and Bob says so.
  assert.equal(await answer("I write my notes in Paper Planner. Keep that in mind.", undefined, [notes], /"candidates":\["I write my notes in Paper Planner"\]/),
    "I know that already. Notes app: Paper Planner.");
  assert.match(await answer("Remember this", "Play some music", []) ?? "", /nothing lasting.*Remember that as/);
  assert.match(await answer("Remember this", undefined, []) ?? "", /^What should I remember\?/);
  assert.match(await answer("Remember that my code is a secret", undefined, []) ?? "", /^Nothing changed/);
  assert.equal(await answer("Forget where my notes are", undefined, [{ key: "notes-app", value: null }]), "Forgotten. Notes app.");
  assert.deepEqual(readMemories(settings), []);
  assert.deepEqual(toRemember("Open Notes. This is where I plan, so remember that"), { rest: "Open Notes. This is where I plan", asked: true });
  assert.deepEqual(toRemember("Help me remember this"), { rest: "Help me remember this", asked: false });
});

test("a fact Bob keeps is known, or forgotten, with no memory model", async () => {
  const seat = { key: "seat-on-trains", value: "by the window" }, aunt = { key: "aunt-birthday", value: "the second of June" };
  const services = (yes: string[]) => ({
    jev: async (_: unknown, questions: Record<string, { instructions: string }>) => Object.fromEntries(Object.entries(questions).map(([id, { instructions }]) => [id, { noul: yes.some(words => instructions.includes(words)) ? 0.9 : 0.1 }])),
    plan: async (): Promise<unknown> => assert.fail("the memory model was asked"),
  });
  const keep = { ...services([]), plan: async () => ({ changes: [{ key: seat.key, value: seat.value }, { key: aunt.key, value: aunt.value }] }) };
  await answerMemory("Remember that I sit by the window on trains, and that my aunt's birthday is the second of June", undefined, settings, undefined, keep);
  assert.deepEqual(readMemories(settings), [seat, aunt]);
  assert.equal(await answerMemory("Remember that I like the window on a train", undefined, settings, undefined, services(["seat on trains"])), "I know that already. Seat on trains: by the window.");
  assert.equal(await aboutMemory("Forget my aunt's birthday", settings, services(["aunt birthday"]).jev), true);
  assert.equal(await aboutMemory("Forget the last line", settings, services([]).jev), false);
  assert.equal(await answerMemory("Forget my aunt's birthday", undefined, settings, undefined, services(["aunt birthday"])), "Forgotten. Aunt birthday.");
  assert.deepEqual(readMemories(settings), [seat]);
  // With something new in it the memory model reads the request.
  const moved = { ...services(["seat on trains"]), plan: async () => ({ changes: [{ key: seat.key, value: "the aisle" }] }) };
  assert.equal(await answerMemory("Forget the window on trains, I like the aisle", undefined, settings, undefined, moved), "Remembered. Seat on trains: the aisle.");
});

test("a question about the person is answered with the fact Jev says it asks for", async () => {
  const kept = [{ key: "seat-on-trains", value: "by the window" }, { key: "aunt-birthday", value: "the second of June" }];
  const jev: AskJev = async (state, questions) => {
    assert.deepEqual(state, { words: "Which seat do I like on a train" });
    assert.match(questions.fact1.instructions, /aunt birthday: the second of June/);
    return { fact0: { noul: 0.96 }, fact1: { noul: 0.04 } };
  };
  assert.equal(await recall("Which seat do I like on a train", kept, jev), "Seat on trains: by the window.");
  const none: AskJev = async () => assert.fail("Not a question about the person");
  assert.equal(await recall("What do you know about me", kept, none), "What I remember about you. Seat on trains: by the window. Aunt birthday: the second of June.");
  assert.match(await recall("What do you remember about me", [], none) ?? "", /^Nothing yet/);
  assert.equal(await recall("Which trains go to the sea", kept, none), undefined);
  assert.equal(await recall("Open my notes", kept, none), undefined);
  assert.equal(await recall("When is my next meeting", kept, async () => ({ fact0: { noul: 0.02 }, fact1: { noul: 0.05 } })), undefined);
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
  assert.deepEqual((await plan("Open my email app", both)).steps?.map(step => [step.kind, step.target, "control" in step && step.control]), [["menu", have[0].id, "View → Go To → Mail"]]);
  assert.equal((await plan("View my emails", both)).steps?.at(-1)?.target, have[0].id);
  assert.equal((await plan("View my emails in Outlook", both, [apple])).steps?.at(-1)?.kind, "menu");
  assert.equal((await plan("Show emails in Microsoft Outlook", both, [apple])).steps?.at(-1)?.kind, "menu");
  assert.deepEqual((await plan("View my emails", both, [apple])).steps, [{ kind: "open", target: have[1].name }]);
  assert.equal((await plan("View my emails in Apple Mail", both)).steps?.at(-1)?.target, have[1].id);
  assert.notEqual((await plan("View my emails", [have[1].id])).steps?.at(-1)?.target, have[0].id);
  assert.notEqual((await plan("View my emails", both, [])).steps?.at(-1)?.target, have[0].id);
});

const system = [["Calendar", "com.apple.iCal"], ["Mail", "com.apple.mail"], ["Notes", "com.apple.Notes"]].map(([name, id]) => ({ name, id }));
const usual = [outlook, { key: "calendar-app", value: "Microsoft Outlook" }], online = [{ key: "email-app", value: "Gmail" }, { key: "calendar-app", value: "Google Calendar" }];

test("the calendar is the app the person uses, not the one of macOS that is called so", () => {
  const left = (text: string, preferences = usual, front = "TextEdit") =>
    ownApps({ text, front, have: [...system, have[0]], systemApps: system, named: ["Calendar"] }, preferences).have!.map(app => app.name).join(", ");
  const all = "Calendar, Mail, Notes, Microsoft Outlook";
  assert.equal(left("open my calendar"), "Notes, Microsoft Outlook");
  assert.equal(left("open my calendar", online), "Notes, Microsoft Outlook");
  assert.deepEqual(ownApps({ text: "open my calendar", have: [...system, have[0]], systemApps: system, named: ["Calendar", "Notes"] }, usual).named, ["Notes"]);
  // The words say whose it is, it is in front, or it is the one the person uses. One that is not on this Mac takes no other's place.
  assert.equal(left("open Apple Calendar"), all);
  assert.equal(left("add an event tomorrow", usual, "Calendar"), "Calendar, Notes, Microsoft Outlook");
  assert.equal(left("open my mail", [apple]), all);
  assert.equal(left("open my calendar", [{ key: "calendar-app", value: "Paper Planner" }]), all);
});

// What the person uses for an app or a website by the kept preferences. Jev says which kind of app a request is for. `page` is the address
// in front, and `opened` the one Bob opened last.
async function forUsual(text: string, preferences: typeof usual, kind = "", page?: string, opened?: string, otherJob = 0.02, steps?: object[]) {
  const told = ownApps({ text, front: "TextEdit", have: [...system, have[0]], systemApps: system }, preferences);
  const plan = await resolveMasterRequest(text, { ...settings, allowAllApps: true }, [], {
    plan: async () => steps ? { steps } : assert.fail("asked the planning model for “" + text + "”"), rank: async () => undefined,
    jev: async state => {
      const { defaults } = state as { defaults?: string[] };
      if (!kind || !defaults) throw new Error("No other decisions");
      return { otherJob: { noul: otherJob }, ...Object.fromEntries(defaults.map((name, index) => ["app" + index, { noul: name.startsWith(kind) ? 0.95 : 0.02 }])) };
    },
  }, undefined, opened ? { kind: "browser", target: opened } : undefined, [], undefined, undefined, undefined, [], undefined, undefined,
  { ...told, browser: "com.apple.Safari", preferences, ...(page ? { site: new URL(page).hostname } : {}) });
  return plan.steps?.map(step => [step.kind, "control" in step ? step.control : step.target].join(" "));
}

test("what is called a calendar or mail opens in the app the person uses, at that view of it", async () => {
  for (const text of ["open my calendar", "Open calendar.", "show me my calendar", "open the calendar app"]) assert.deepEqual(await forUsual(text, usual), ["menu View → Go To → Calendar"], text);
  for (const text of ["open mail", "go to my mail", "open my email"]) assert.deepEqual(await forUsual(text, usual), ["menu View → Go To → Mail"], text);
  assert.deepEqual(await forUsual("open my notes", usual), ["open Notes"]);
  assert.deepEqual(await forUsual("in my calendar, create an event tomorrow at ten called standup", usual, "calendar"), ["menu File → New → Event", "operate com.microsoft.Outlook"]);
});

test("with the app the person uses in front, Jev need not be as sure that a request is for it", async () => {
  const words = "Put the invoices of May into one email to robin@boats.example", planned: string[] = [];
  const ask = async (active: boolean, sure: number) => (await resolveMasterRequest(words, { ...settings, allowAllApps: true }, [], {
    plan: async () => { planned.push("plan"); return { steps: [{ kind: "open", target: "Notes" }] }; }, rank: async () => undefined,
    jev: async (_state, questions) => {
      if (!("otherJob" in questions)) throw new Error("No other decisions");
      return { otherJob: { noul: 0.05 }, app0: { noul: sure }, app1: { noul: 0.2 } };
    },
  }, undefined, undefined, [{ ...have[0]!, active }, { name: "Notes", id: "com.apple.Notes", active: !active }], undefined, undefined, undefined, [], undefined, undefined, { front: active ? "Microsoft Outlook" : "Notes", preferences: usual })).steps?.map(step => step.kind + " " + step.target);
  assert.deepEqual(await ask(true, 0.8), ["operate com.microsoft.Outlook"]);
  assert.deepEqual(planned, []);
  assert.deepEqual(await ask(false, 0.9), ["operate com.microsoft.Outlook"]);
  for (const [active, sure] of [[false, 0.8], [true, 0.7]] as const) assert.deepEqual(await ask(active, sure), ["open Notes"], sure + (active ? " in front" : ""));
  assert.equal(planned.length, 2);
});

test("a job beside the one in the app the person uses is not left out", async () => {
  // The rules read both.
  const calendar = "menu View → Go To → Calendar";
  assert.deepEqual(await forUsual("open the wifi settings and then open my calendar", usual, "calendar"), ["settings com.apple.wifi-settings-extension", calendar]);
  assert.deepEqual(await forUsual("turn the volume down and go to my email", usual, "email"), ["volume output", "menu View → Go To → Mail"]);
  // Jev says that there is another job, and the planning model gets all of it. It names the app alone, which opens at what they asked to see.
  const both = "open my calendar and play some jazz", plan = [{ kind: "open", target: "Microsoft Outlook" }, { kind: "open", target: "Notes" }];
  assert.deepEqual(await forUsual(both, usual, "calendar", undefined, undefined, 0.9, plan), [calendar, "open Notes"]);
  assert.deepEqual(await forUsual(both, usual, "calendar", undefined, undefined, 0.3), ["operate com.microsoft.Outlook"]);
});

test("a website can be what the person uses for their mail or their calendar", async () => {
  assert.deepEqual(await forUsual("open my email", online), ["browser https://mail.google.com/"]);
  assert.deepEqual(await forUsual("open calendar", online), ["browser https://calendar.google.com/"]);
  assert.deepEqual(await forUsual("check my mail", online), ["browser https://mail.google.com/", "operate com.apple.Safari"]);
  assert.deepEqual(await forUsual("send Dana an email about the trip", online, "email"), ["browser https://mail.google.com/", "operate com.apple.Safari"]);
  assert.deepEqual(await forUsual("in my calendar, create an event tomorrow at ten called standup", online, "calendar"),
    ["browser https://calendar.google.com/calendar/u/0/r/eventedit", "operate com.apple.Safari"]);
});

test("what is in front does it after words such as from there, and once Bob has opened it", async () => {
  const gmail = "https://mail.google.com/", compose = ["browser https://mail.google.com/mail/u/0/#inbox?compose=new"], outlookMail = ["menu File → New → Mail"];
  assert.deepEqual(await forUsual("And from there, compose a new email.", usual, "email", gmail), compose);
  assert.deepEqual(await forUsual("Compose a new email.", usual, "email", gmail, gmail), compose);
  assert.deepEqual(await forUsual("Write an email to Dana", usual, "email", gmail, gmail), [...compose, "operate com.apple.Safari"]);
  // A page Bob has no flow for is worked in.
  assert.deepEqual(await forUsual("From there, compose a new email.", usual, "email", "https://letters.example/"), ["operate com.apple.Safari"]);
  // Nobody pointed at the page, or it is no page at all.
  assert.deepEqual(await forUsual("Compose a new email.", usual, "email", gmail), outlookMail);
  assert.deepEqual(await forUsual("Compose a new email.", usual, "email", gmail, "https://letters.example/"), outlookMail);
  assert.deepEqual(await forUsual("From there, compose a new email.", usual, "email"), outlookMail);
  assert.deepEqual(await forUsual("From there, open Notes.", usual), ["open Notes"]);
});

test("a search in my email looks through all the mail of the app the person uses for it", async () => {
  // Jev reads the words: what is searched for is `what`, and that is all of the request.
  const search = async (text: string, what: string, preferences = usual, own: object = {}, time = "dated") => {
    const told = ownApps({ text, front: "TextEdit", have: [...system, have[0]], systemApps: system }, preferences);
    const { steps } = await resolveMasterRequest(text, { ...settings, allowAllApps: true, ...own }, [], {
      plan: async () => ({ steps: [{ kind: "operate", target: have[0].id, goal: text }] }), rank: async () => undefined,
      jev: async (_, questions) => {
        if (!("fits" in questions || "time" in questions)) throw new Error("No other decisions");
        return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
          if (question.type === "noul") return [id, { noul: id === "fits" ? 0.98 : 0.02 }];
          if (id === "time") return [id, { choice: time, probabilities: { dated: 0.1, event: 0.1, name: 0.1, [time]: 0.8 } }];
          const option = Object.entries(question.criteria).find(([, words]) => words === what || words === "“" + what + "”")?.[0] ?? Object.keys(question.criteria)[0]!;
          return [id, { choice: option, confidence: 0.97, probabilities: { [option]: 0.97 } }];
        }));
      },
    }, undefined, undefined, [], undefined, undefined, undefined, [], undefined, undefined, { ...told, browser: "com.apple.Safari", preferences });
    return steps?.map(step => [step.kind, step.kind === "type" ? step.value : "control" in step ? step.control : step.target, ...(step.kind === "operate" && step.everywhere ? ["everywhere"] : [])].join(" "));
  };
  const found = (what: string) => ["menu View → Go To → Mail", "type " + what, "operate com.microsoft.Outlook everywhere"];
  for (const [text, what] of [["Search my email for harbour lamps", "harbour lamps"], ["look for harbour lamps in my email", "harbour lamps"], ["search my inbox for Robin Ashe", "Robin Ashe"]]) {
    assert.deepEqual(await search(text!, what!), found(what!), text);
  }
  // On a website the address of its page holds the words, and that looks through all of it.
  assert.deepEqual(await search("Search my email for harbour lamps", "harbour lamps", online), ["browser https://mail.google.com/mail/u/0/#search/harbour%20lamps"]);
  // No email of last month has these words in it. The entries are picked by their days, so only what they are is typed, unless the days belong to what they are about.
  for (const [text, what, typed] of [["Search my email for invoices from last month", "invoices from last month", "invoice"], ["look for the receipts from May 3 in my email", "receipts from May 3", "receipt"]]) {
    assert.deepEqual(await search(text!, what!), found(typed!), text);
  }
  assert.deepEqual(await search("Search my email for the trip in May", "the trip in May", usual, {}, "event"), found("the trip in May"));
  // No search of the mail: nothing but a day to search for, more to do, the calendar in the same app, and a place that is none of the person's apps.
  for (const text of ["Search my email for the newest invoices", "Search my email for everything from last month", "Search my calendar for the dentist", "Search the garage for the lamps"]) {
    assert.ok(!(await search(text, "invoices"))?.some(step => step.startsWith("type ") || step.endsWith("everywhere")), text);
  }
  // Without the decision model or a planning model the search is all Bob does.
  for (const own of [{ decision: { provider: "local" } }, { planner: { provider: "local" } }]) {
    assert.deepEqual(await search("Search my email for harbour lamps", "harbour lamps", usual, masterSettingsSchema.parse({ ...settings, allowAllApps: true, ...own })), found("harbour lamps").slice(0, 2), JSON.stringify(own));
  }
});
