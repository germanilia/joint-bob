import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyTopicText, cleanTopic, indexText, listTopics, topicText } from "../src/control-center/memory-store.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import { encrypt } from "../src/settings-store.js";
import { masterSettingsSchema, masterStepsSchema, resolveMasterRequest } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";
import { flowCatalog, flowLibrary, learnedRoot, learnFlow, publicFlow, sharedRoot } from "../src/bob-master/flows.js";

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" } });
const withJev = masterSettingsSchema.parse({ ...settings, decision: { provider: "jev" } });
const app = { id: "org.test.Canvas", name: "Canvas", active: false };
const other = { id: "org.test.Other", name: "Other", active: false };
const local = { plan: async () => assert.fail("unexpected planner call"), rank: async () => assert.fail("unexpected ranking") };
const route = [{ kind: "set", role: "AXTextField", label: "Search" }, { kind: "press", role: "AXButton", label: "Go" }];
const task = { kind: "operate", target: app.id, goal: "In Canvas, find private-marker", value: "private-marker", route };
type Plan = NonNullable<Parameters<typeof learnFlow>[3]>;
// The planning model as a script: it gives `answer` and keeps what it was asked.
function model(answer: unknown) {
  const asked: string[] = [];
  const plan = (async (_config, prompt) => { asked.push(prompt); return answer; }) as Plan;
  return { plan, asked };
}
const unasked = (async () => assert.fail("the planning model was asked")) as Plan;
const forget = () => { for (const topic of listTopics(learnedRoot)) applyTopicText(learnedRoot, topic.name, null); };
const kept = () => flowLibrary(settings).filter(flow => flow.slots);

// A card written in Canvas: Bob pressed a button, typed two things the person named, wrote a text of its own and sent it.
const said = "In Canvas, write a card to Dana Levi about the spring fair";
const press = (label: string, irreversible = false) => ({ kind: "press", role: "AXButton", label, irreversible });
const type = (label: string, value: string, kind = "set") => ({ kind, role: "AXTextField", label, irreversible: false, value });
const card = masterStepsSchema.parse([{ kind: "operate", target: app.id, goal: said, route: [
  press("New Card"), type("To", "Dana Levi"), type("Title", "The spring fair"), type("Message", "Dear Dana, see you at the fair.", "add"), press("Send", true)] }]);
const recipient = { said: "Dana Levi", ask: "Which words name the person the card goes to, complete and with no extra words?" };
const subject = { said: "the spring fair", ask: "Which words are the subject of the card, complete and with no extra words?" };
const described = { say: "Write a card to someone about a subject", values: { recipient, subject } };

test("a request Bob worked out becomes a flow with values, kept on this Mac only", async () => {
  // Nothing of a person's flows is part of the app or of its repository.
  assert.ok(learnedRoot.startsWith(resolveDataDirectory()));
  assert.ok(!learnedRoot.startsWith(fileURLToPath(new URL("..", import.meta.url))));
  const describing = model(described);
  assert.deepEqual(await learnFlow(said, card, settings, describing.plan), { learned: described.say });
  // The planning model is told the request and what Bob did, and nothing else.
  assert.equal(describing.asked.length, 1);
  const sent = JSON.parse(describing.asked[0].slice(describing.asked[0].lastIndexOf("\n") + 1));
  assert.deepEqual(Object.keys(sent), ["request", "steps"]);
  assert.deepEqual(sent.steps[0].actions.slice(0, 2), [{ press: "New Card" }, { set: "To", typed: "Dana Levi" }]);
  const topics = listTopics(learnedRoot);
  assert.equal(topics.length, 1);
  assert.equal(readFileSync(join(learnedRoot, "INDEX.md"), "utf8"), indexText(topics));
  // The topic says in the open only what kind of flow it is. Its body is encrypted, and letters of a cipher mean nothing.
  assert.deepEqual(topics.map(topic => topic.description), ["#app #press #set Learned flow"]);
  assert.doesNotMatch(topics[0].body, /Dana Levi|spring fair|New Card|AXTextField/);
  const [flow] = kept();
  assert.equal(flow.name, described.say);
  assert.deepEqual(flow.slots, { recipient: recipient.ask, subject: subject.ask });
  // The words of each value gave way to its place. The route ends before the text Bob composed, and so before Send.
  assert.deepEqual(flow.steps, [{ kind: "operate", target: app.id, goal: "In Canvas, write a card to {{recipient}} about {{subject}}", partial: true,
    route: [press("New Card"), type("To", "{{recipient}}"), type("Title", "{{^subject}}")] }]);
  assert.doesNotMatch(JSON.stringify(flow), /Dana|spring/);
  assert.deepEqual(flowCatalog(settings, "card"), [{ title: app.id + " · " + described.say + " with <recipient>, <subject>", tags: ["app", "press", "set"], source: "This Mac" }]);
  // A request the flow answered is nothing new, and no model is asked: the Mac app hands the task back as it came.
  const again = masterStepsSchema.parse([{ kind: "operate", target: app.id, goal: "write Tom Baker a card", partial: true, route: [
    press("New Card"), type("To", "Tom Baker"), type("Title", "Hello")] }]);
  assert.deepEqual(await learnFlow("write Tom Baker a card", again, settings, unasked), {});
  // Worked out anew, the same request leaves the same to keep: the flow stays as Bob has it.
  assert.deepEqual(await learnFlow(said, card, settings, model({ ...described, say: "Send somebody a card" }).plan), {});
  assert.deepEqual(kept().map(flow => flow.name), [described.say]);
  assert.equal(listTopics(learnedRoot).length, 1);
  assert.equal(flowLibrary({ ...settings, learnFlows: false }).some(flow => flow.slots), false);
  // The planning model points at part of what Bob typed: "spring fair" for the title "The spring fair", which the
  // person said too. What was typed is the value, so the same flow is kept and not a shorter one.
  forget();
  const pointed = { ...described, values: { recipient, subject: { ...subject, said: "spring fair" } } };
  assert.deepEqual(await learnFlow(said, card, settings, model(pointed).plan), { learned: described.say });
  assert.deepEqual(kept().map(flow => flow.steps), [flow.steps]);
});

// Jev as a script: the option wanted per question, by its id or by the words Jev reads.
function jev(...turns: Record<string, string | number>[]): AskJev {
  let calls = 0;
  return async (_state, questions) => {
    const wanted = turns[calls++] ?? {};
    return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const want = wanted[id];
      if (question.type === "noul") return [id, { noul: Number(want ?? 0) }];
      const choice = want === undefined ? "none" in question.criteria ? "none" : "think"
        : Object.keys(question.criteria).find(option => option === want || question.criteria[option] === want);
      assert.ok(choice, id + ": no option for " + want);
      return [id, { choice, confidence: 0.95, probabilities: { [choice]: 0.95 } }];
    }));
  };
}

test("a flow Bob learned runs for a new request, with the words Jev or the planning model read for it", async () => {
  const memory = flowLibrary(settings), id = "learned-" + memory.findIndex(flow => flow.slots);
  const request = "in canvas, send a card to Tom Baker about the summer picnic";
  const filled = [{ kind: "operate", target: app.id, goal: request, partial: true,
    route: [press("New Card"), type("To", "Tom Baker"), type("Title", "The summer picnic")] }];
  const ask = (config: typeof settings, services: Parameters<typeof resolveMasterRequest>[3], apps = [app, other], notes?: string[]) =>
    resolveMasterRequest(request, config, [], services, undefined, undefined, apps, undefined, undefined, undefined, memory, name => notes?.push(name), undefined, { front: "Finder" });
  // Jev picks the flow among what Bob knows, says that it fits, and reads each value in the request.
  const notes: string[] = [];
  const picked = jev({ routine: "In Canvas: " + described.say, ["fits." + id]: 0.9, ["flow." + id + ".recipient"]: "Tom Baker", ["flow." + id + ".subject"]: "the summer picnic" },
    { finished: 0.95 });
  assert.deepEqual((await ask(withJev, { ...local, jev: picked }, undefined, notes)).steps, filled);
  assert.equal(notes.at(-1), "A flow Bob learned, chosen by Jev: " + described.say);
  // Such a flow goes on with the whole request in its window. The planning model may add that work once more, and it is done once.
  const again = jev({ routine: "In Canvas: " + described.say, ["fits." + id]: 0.9, ["flow." + id + ".recipient"]: "Tom Baker", ["flow." + id + ".subject"]: "the summer picnic" }, { family: "think" });
  const twice = async () => ({ steps: [{ kind: "operate", target: app.id, goal: "Send the card" }] });
  assert.deepEqual((await ask(withJev, { ...local, jev: again, plan: twice as typeof local.plan })).steps, filled);
  // Without Jev the planning model names the flow and copies the values from the request.
  const named = { steps: [{ kind: "flow", id, values: { recipient: "Tom Baker", subject: "the summer picnic" } }] };
  let prompt = "";
  const plan = (answer: unknown) => ({ ...local, plan: (async (_config, text) => { prompt = text; return answer; }) as typeof local.plan });
  assert.deepEqual((await ask(settings, plan(named))).steps, filled);
  assert.match(prompt, new RegExp('"flows":\\[\\{"id":"' + id + '","does":"In Canvas: ' + described.say + '"'));
  // The model may open the app before the flow.
  const opened = { kind: "open", target: "Canvas" };
  assert.deepEqual((await ask(settings, plan({ steps: [opened, ...named.steps] }))).steps, [opened, ...filled]);
  // A value the person did not say is left out, and the flow serves as far as the other values go.
  assert.deepEqual((await ask(settings, plan({ steps: [{ kind: "flow", id, values: { recipient: "Tom Baker", subject: "the winter gala" } }] }))).steps,
    [{ ...filled[0], route: filled[0].route.slice(0, 2) }]);
  // A flow that is not offered, another app beside the flow, or no flow at all: Bob works in the window.
  const inWindow = [{ kind: "operate", target: app.id, goal: request }];
  for (const answer of [{ steps: [{ kind: "open", target: "Other" }, ...named.steps] },
    { steps: [{ kind: "flow", id: "learned-99", values: {} }] }, { steps: inWindow }, { reply: "Which card?" }]) {
    assert.deepEqual((await ask(settings, plan(answer))).steps, inWindow);
  }
  // Jev sees that no flow learned in the app is meant: the work there starts, and the planning model has nothing to say.
  const unfit = (fits: number) => jev({ family: "inside", within: 0.9, ["fits." + id]: fits });
  assert.deepEqual((await ask(withJev, { ...local, jev: unfit(0.33) })).steps, inWindow);
  assert.deepEqual((await ask(withJev, { ...plan(named), jev: unfit(0.54) })).steps, filled);
  // An app this Mac lacks, or one Bob may not work in, offers none of the flows Bob learned in it.
  for (const [config, apps] of [[settings, [other]], [{ ...settings, allowAllApps: false, allowedApps: [other.id] }, [app, other]]] as const) {
    prompt = "";
    await ask(config, plan({ steps: [{ kind: "open", target: "Other" }] }), [...apps]);
    assert.match(prompt, /"request":"in canvas, send a card/);
    assert.doesNotMatch(prompt, /"id":"learned-/);
  }
});

test("a command on the way Bob learned is no step of its own beside it", async () => {
  const editor = { id: "com.apple.TextEdit", name: "TextEdit", active: false }, request = "write two lines about the tide in a new TextEdit document";
  const route = [{ kind: "inspectMenu", role: "AXMenuBarItem", label: "File" }, { ...press("File → New"), role: "AXMenuItem" }];
  const learned = { name: "Write a text in a new document", slots: {}, steps: masterStepsSchema.parse([{ kind: "operate", target: editor.id, goal: request, partial: true, route }]) };
  const planned = async (...order: string[]) => {
    const plan = (async (_config, prompt) => {
      const built = /"id":"([^"]+)","does":"[^"]*Create a new document"/.exec(prompt)![1];
      const steps = { way: { kind: "flow", id: "learned-0", values: {} }, new: { kind: "flow", id: built, values: {} }, work: { kind: "operate", target: editor.id, goal: request }, open: { kind: "open", target: "TextEdit" } };
      return { steps: order.map(name => steps[name as keyof typeof steps]) };
    }) as typeof local.plan;
    return (await resolveMasterRequest(request, settings, [], { ...local, plan }, undefined, undefined, [editor, other], undefined, undefined, undefined, [learned], undefined, undefined, { front: "Finder" })).steps;
  };
  // The model gives the parts of that way again, measured with gemini-4-live: the text stood in two documents, or an empty one was left over.
  for (const order of [["way", "new", "work"], ["way", "open", "work"], ["way", "open", "new", "open", "work"], ["way", "new"], ["new", "way"], ["way", "work"], ["way", "open", "way"]]) {
    assert.deepEqual(await planned(...order), learned.steps, order.join(", "));
  }
  assert.deepEqual((await planned("open", "way", "open", "work"))!.map(step => step.kind), ["open", "operate"]);
});

test("only what is right for another request is kept, and every word of it is checked", async () => {
  const learn = (answer: unknown, request = said, steps = card) => learnFlow(request, steps, settings, model(answer).plan);
  const operate = (goal: string, ...actions: object[]) => masterStepsSchema.parse([{ kind: "operate", target: other.id, goal, route: actions }]);
  forget();
  // The name of a flow holds no word of a value.
  assert.match((await learn({ ...described, say: "Write a card to Dana Levi" })).notLearned!, /name of the flow/);
  // A value is words the person said. What the model names in other words, or inside a longer value, takes none
  // and is a detail Bob went by: a text Bob typed for it is a text of Bob's own, and the route ends before it. With
  // no value left that an action carries, nothing of the route can be told from that detail.
  assert.match((await learn({ ...described, values: { recipient: { ...recipient, said: "Tom Baker" } } })).notLearned!, /None of the way/);
  assert.deepEqual(await learn({ ...described, values: { recipient: { ...recipient, said: "Tom Baker" }, subject } }), { learned: described.say });
  assert.deepEqual(kept().map(flow => [flow.slots, flow.steps]), [[{}, [{ kind: "operate", target: app.id, goal: said, partial: true, route: [press("New Card")] }]]]);
  forget();
  assert.deepEqual(await learn({ ...described, values: { recipient, first: { ...recipient, said: "Dana" }, subject } }), { learned: described.say });
  assert.deepEqual(kept().map(flow => flow.slots), [{ recipient: recipient.ask, subject: subject.ask }]);
  forget();
  assert.match((await learn({ skip: true })).notLearned!, /nothing to repeat/);
  assert.match((await learn({ say: "Write a card", steps: [] })).notLearned!, /did not describe/);
  assert.match((await learn({ ...described, values: { Recipient: recipient } })).notLearned!, /did not describe/);
  // With no value named, the first thing Bob typed is a text of its own: only the press before it is kept.
  assert.deepEqual(await learn({ say: "Start a card" }), { learned: "Start a card" });
  assert.deepEqual(kept().map(flow => [flow.slots, flow.steps]), [[{}, [{ kind: "operate", target: app.id, goal: said, partial: true, route: [press("New Card")] }]]]);
  // A search that a built-in flow makes look everywhere is made that way each time: there is nothing to learn, and no model is asked.
  const everywhere = [{ ...operate("search my email for the ferry", press("Search Scope"))[0], everywhere: true }] as typeof card;
  assert.deepEqual(await learnFlow("search my email for the ferry", everywhere, settings, async () => assert.fail("The planner was asked about a search")), {});
  // A route that begins with what cannot be repeated leaves nothing to keep, and neither does a run without a route.
  const sending = operate("send the card", press("Send", true), press("Close"));
  assert.match((await learn({ say: "Send a card" }, "send the card", sending)).notLearned!, /None of the way/);
  const typed = operate("say hello there", type("Message", "Hello there, how are you?"));
  assert.match((await learn({ say: "Write a greeting" }, "say hello there", typed)).notLearned!, /None of the way/);
  assert.deepEqual(await learnFlow("open the board", masterStepsSchema.parse([{ kind: "operate", target: other.id, goal: "open the board" }]), settings, unasked), {});
  assert.match((await learnFlow("send the card", sending, { ...settings, planner: { provider: "local" } }, unasked)).notLearned!, /planning model/);
  // A control named after a value is found by that value the next time: its name gives way to the value's place.
  // A value no step puts to work is not asked for.
  const find = "find Dana Levi in Haifa";
  const found = operate(find, type("Search", "dana levi"), press("Dana Levi, 3 cards"), press("Open"));
  assert.deepEqual(await learn({ say: "Find a person", values: { person: { said: "Dana Levi", ask: "Who is to be found?" }, city: { said: "Haifa", ask: "Which city?" } } }, find, found),
    { learned: "Find a person" });
  const person = kept().find(flow => flow.name === "Find a person")!;
  assert.deepEqual(person.slots, { person: "Who is to be found?" });
  // After Bob typed the name, what carries it is one of the results: which one is right is decided in the window.
  assert.deepEqual(person.steps, [{ kind: "operate", target: other.id, goal: "find {{person}} in Haifa", partial: true, route: [type("Search", "{{person}}")] }]);
  assert.doesNotMatch(JSON.stringify(person), /Dana|3 cards/);
  // With every detail carried, the route is kept whole, also through a row that a value names.
  const row = (label: string) => ({ kind: "press", role: "AXRow", label, irreversible: false });
  const folder = { said: "Invoices", ask: "Which folder?" };
  assert.deepEqual(await learn({ say: "Open a folder", values: { folder } }, "open the Invoices folder", operate("open the Invoices folder", row("Folders → Invoices, 12 items"), press("Open"))),
    { learned: "Open a folder" });
  const named = { ...row("{{folder}}"), named: true };
  assert.deepEqual(kept().find(flow => flow.name === "Open a folder")!.steps, [{ kind: "operate", target: other.id, goal: "open the {{folder}} folder", route: [named, press("Open")] }]);
  // A value names a control by whole words: "Al" is not in "All Files", so that press stays what it is.
  const files = "show the files of Al";
  assert.deepEqual(await learn({ say: "Show the files of a person", values: { owner: { said: "Al", ask: "Whose files?" } } }, files,
    operate(files, press("All Files"), row("People → Al"), press("Open"))), { learned: "Show the files of a person" });
  assert.deepEqual(kept().find(flow => flow.name === "Show the files of a person")!.steps, [{ kind: "operate", target: other.id, goal: "show the files of {{owner}}",
    route: [press("All Files"), { ...row("{{owner}}"), named: true }, press("Open")] }]);
  // The flow answered another request, and the row it found carries that request's words. Nothing is new in such a
  // run, and no model is asked.
  const receipts = { ...named, label: "Receipts" };
  assert.deepEqual(await learnFlow("open the Receipts folder", operate("open the Receipts folder", receipts, press("Open")), settings, unasked), {});
  // The words of the next request find their entry by themselves, so a flow that only presses it is not kept.
  assert.deepEqual(await learn({ say: "Open a folder by its name", values: { folder: { said: "Receipts", ask: "Which folder is it?" } } }, "bring up Receipts", operate("bring up Receipts", receipts)), {});
  // A window that was open just then is no way for the next request, whoever it was named after.
  const tides = "open the letter about the tides", letter = { kind: "raise", role: "AXWindow", label: "Another window → Re: the tides", irreversible: false };
  assert.match((await learn({ say: "Open a letter by its topic", values: { topic: { said: "the tides", ask: "What is it about?" } } }, tides, operate(tides, letter, press("Print")))).notLearned!, /None of the way/);
  // Worked out anew with no value named for it, a control that was found by a value ends the route.
  assert.match((await learn({ say: "Open a folder and rename it" }, "open Receipts and rename it", operate("open Receipts and rename it", receipts, press("Rename")))).notLearned!, /None of the way/);
  // A press that a detail of the request decided is right for this request only. The route ends before a press the
  // planning model names for the detail, and before one named with a word of the detail.
  const day = { said: "next Friday", ask: "Which day?" };
  const week = operate("what is on next Friday", press("Calendar"), press("Following"), press("Day"));
  assert.match((await learn({ say: "Check the calendar for a day", values: { day } }, "what is on next Friday", week)).notLearned!, /None of the way/);
  const lunch = { said: "Team Lunch", ask: "Which event?" };
  const moved = (...actions: object[]) => operate("open Team Lunch on next Friday", ...actions, { ...row("Fri → Team Lunch") }, press("Open"));
  for (const [values, actions] of [[{ event: lunch, day: { ...day, by: [{ press: "Following" }] } }, [press("Calendar"), press("Following")]],
    [{ event: lunch, day }, [press("Calendar"), press("Next Week")]]] as const) {
    forget();
    assert.deepEqual(await learn({ say: "Open an event", values }, "open Team Lunch on next Friday", moved(...actions)), { learned: "Open an event" });
    // No action that is left carries the event, so it is not asked for and the goal keeps the person's words.
    assert.deepEqual(kept()[0].steps, [{ kind: "operate", target: other.id, goal: "open Team Lunch on next Friday", partial: true, route: [press("Calendar")] }]);
    assert.deepEqual(kept()[0].slots, {});
  }
  // Something that cannot be taken back is never kept, whatever it is named after.
  const removed = operate("remove Dana Levi", press("People"), { ...press("Dana Levi, 3 cards", true) });
  assert.deepEqual(await learn({ say: "Remove a person", values: { person: { said: "Dana Levi", ask: "Who is to be removed?" } } }, "remove Dana Levi", removed), { learned: "Remove a person" });
  assert.deepEqual(kept().find(flow => flow.name === "Remove a person")!.steps, [{ kind: "operate", target: other.id, goal: "remove Dana Levi", partial: true, route: [press("People")] }]);
  // Something listed in the window, such as a row or a link, is no control of the app. The route ends before Bob
  // picks one, whatever the planning model says of it, unless a value or the name of the flow names it.
  const flag = "flag the newest invoice";
  assert.match((await learn({ say: "Flag the newest invoice" }, flag, operate(flag, row("ACME, INV 2291, due Friday"), press("Flag")))).notLearned!, /None of the way/);
  const drafts = "show my drafts and open the last one";
  assert.deepEqual(await learn({ say: "Show the drafts and open the last one" }, drafts,
    operate(drafts, row("Mailboxes → Drafts"), press("Sort"), row("Untitled, yesterday"), press("Open"))), { learned: "Show the drafts and open the last one" });
  assert.deepEqual(kept().find(flow => flow.name.startsWith("Show the drafts"))!.steps,
    [{ kind: "operate", target: other.id, goal: drafts, partial: true, route: [row("Mailboxes → Drafts"), press("Sort")] }]);
  // Bob keeps its work in windows, with the app, the command, the text or the page that work starts from. An app's
  // own link carries words of its request, and no model is asked about such a run.
  const play = { kind: "operate", target: other.id, goal: "play it", route: [press("Play")] };
  const after = (...first: object[]) => masterStepsSchema.parse([...first, play]);
  assert.match((await learnFlow("play the beatles", after({ kind: "link", target: other.id, value: "spotify:search:the%20beatles" }), settings, unasked)).notLearned!,
    /step of another kind/);
  const milk = after({ kind: "type", target: other.id, value: "milk", control: "Edit → Find" });
  assert.match((await learn({ say: "Find something and play it" }, "find milk and play it", milk)).notLearned!, /text Bob typed holds words/);
  const song = { said: "milk", ask: "What is looked for?" };
  assert.deepEqual(await learn({ say: "Find something and play it", values: { song } }, "find milk and play it", milk), { learned: "Find something and play it" });
  assert.deepEqual(kept().find(flow => flow.name === "Find something and play it")!.steps[0], { kind: "type", target: other.id, value: "{{song}}", control: "Edit → Find" });
  // A step beside the windows, such as the volume, is no part of the way into that work. A shortcut is.
  assert.deepEqual(await learn({ say: "Play it in a new window" }, "make it louder and play it in a new window",
    after({ kind: "volume", target: "output", value: "up" }, { kind: "keys", target: other.id, value: "cmd+n" })), { learned: "Play it in a new window" });
  assert.deepEqual(kept().find(flow => flow.name === "Play it in a new window")!.steps, masterStepsSchema.parse([{ kind: "keys", target: other.id, value: "cmd+n" }, play]));
  // A place read off a picture is found anew each time: the way up to it is kept.
  assert.deepEqual(await learn({ say: "Pin the board and colour it" }, "pin the board and colour it", operate("pin the board and colour it", press("Pin"),
    { kind: "click", role: "Sight", label: "the round button" }, press("Colour"))), { learned: "Pin the board and colour it" });
  assert.deepEqual(kept().find(flow => flow.name === "Pin the board and colour it")!.steps,
    [{ kind: "operate", target: other.id, goal: "pin the board and colour it", partial: true, route: [press("Pin")] }]);
  // A long job is kept in full, up to the most actions Bob takes in one window.
  const buttons = Array.from({ length: 40 }, (_, index) => press("Step " + index));
  assert.deepEqual(await learn({ say: "Set the board up" }, "set the board up", operate("set the board up", ...buttons)), { learned: "Set the board up" });
  assert.deepEqual(kept().find(flow => flow.name === "Set the board up")!.steps, operate("set the board up", ...buttons));
  // A menu command named after a value belongs to this request, and so does a page whose address holds its words:
  // a search for words that are no place, or a path with words the person said that the name of the flow lacks.
  const recent = "open budget plan from the recent files and play it";
  assert.match((await learn({ say: "Play a recent file", values: { file: { said: "budget plan", ask: "Which file?" } } }, recent,
    after({ kind: "menu", target: other.id, control: "File → Open Recent → Budget Plan" }))).notLearned!, /menu command/);
  const kites = "search for red kites and play the first one";
  const results = after({ kind: "browser", target: "https://www.google.com/search?q=red+kites" });
  assert.match((await learn({ say: "Search the web and play the first result" }, kites, results)).notLearned!, /address of a page/);
  const whose = "open the page of Dana Levi and play it";
  assert.match((await learn({ say: "Open the page of a person and play it" }, whose, after({ kind: "browser", target: "https://example.org/people/Dana_Levi#page" }))).notLearned!,
    /address of a page/);
  // With the words named as a value, the address takes a place for them, and the menu command an app always has stays.
  const query = { said: "red kites", ask: "What is searched for?" };
  assert.deepEqual(await learn({ say: "Search the web for something and play the first result", values: { query } }, kites,
    masterStepsSchema.parse([{ kind: "open", target: "Other" }, { kind: "menu", target: other.id, control: "File → New Window" }, ...results])),
    { learned: "Search the web for something and play the first result" });
  const searching = kept().find(flow => flow.name.startsWith("Search the web"))!;
  assert.deepEqual(searching.steps.slice(0, 3), [{ kind: "open", target: "Other" }, { kind: "menu", target: other.id, control: "File → New Window" },
    { kind: "browser", target: "https://www.google.com/search?q=%7B%7Bquery%7D%7D" }]);
  assert.deepEqual(searching.slots, { query: query.ask });
  // Such a flow cannot begin without its value. A model that names it with none has given no plan, and the person is
  // not told to "run" a flow they never named: Bob works in the window the request names.
  const library = flowLibrary(settings), bare = { steps: [{ kind: "flow", id: "learned-" + library.indexOf(searching), values: {} }] };
  const told: string[] = [], inOther = "in other, play the first result of a web search";
  const without = await resolveMasterRequest(inOther, settings, [], { ...local, plan: (async () => bare) as typeof local.plan }, undefined, undefined, [app, other],
    undefined, undefined, undefined, library, name => told.push(name), undefined, { front: "Finder" });
  assert.deepEqual(without.steps, [{ kind: "operate", target: other.id, goal: inOther }]);
  assert.match(told.join("\n"), /named no flow: The model could not turn that request into a supported action/);
  // Words that already look like a place are never taken for one.
  const braces = operate("type {{name}} here", press("New"), type("Title", "{{name}}"));
  assert.match((await learn({ say: "Type a name" }, "type {{name}} here", braces)).notLearned!, /marks a place/);
  // A route that ran to its end with nothing but values is kept whole, and a task that typed one text is read the same.
  const single = masterStepsSchema.parse([{ ...task, target: other.id, goal: "look for red kites", value: "red kites", route: route.map(action => ({ ...action, irreversible: false })) }]);
  assert.deepEqual(await learn({ say: "Search the board for something", values: { query: { said: "red kites", ask: "What is searched for?" } } }, "look for red kites", single),
    { learned: "Search the board for something" });
  assert.deepEqual(kept().find(flow => flow.slots?.query)!.steps, [{ kind: "operate", target: other.id, goal: "look for {{query}}",
    route: [{ ...route[0], irreversible: false, value: "{{query}}" }, { ...route[1], irreversible: false }] }]);
});

test("the way through a web page is kept for its website", async () => {
  forget();
  const safari = { id: "com.apple.Safari", name: "Safari", active: false, browser: true };
  const request = "write to Dana Levi about the spring fair";
  const page = (site: string) => masterStepsSchema.parse([{ kind: "browser", target: "https://" + site + "/compose" },
    { kind: "operate", target: safari.id, site, goal: request, route: [type("To", "Dana Levi"), type("Subject", "The spring fair"), type("Message", "Dear Dana, see you there.", "add")] }]);
  const message = { say: "Write a message to someone about a subject", values: { recipient, subject } };
  assert.deepEqual(await learnFlow(request, page("mail.example"), settings, model(message).plan), { learned: message.say });
  const way = (site: string) => [{ kind: "browser", target: "https://" + site + "/compose" }, { kind: "operate", target: safari.id, site,
    goal: "write to {{recipient}} about {{subject}}", partial: true, route: [type("To", "{{recipient}}"), type("Subject", "{{^subject}}")] }];
  assert.deepEqual(kept().map(flow => flow.steps), [way("mail.example")]);
  // The same controls on another website are another flow, and a run the flow answered is nothing new.
  assert.deepEqual(await learnFlow(request, page("post.example"), settings, model(message).plan), { learned: message.say });
  assert.deepEqual(kept().map(flow => flow.steps).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [way("mail.example"), way("post.example")]);
  const answered = masterStepsSchema.parse([way("mail.example")[0], { ...way("mail.example")[1], goal: "write to Tom Baker about lunch",
    route: [type("To", "Tom Baker"), type("Subject", "Lunch")] }]);
  assert.deepEqual(await learnFlow("write to Tom Baker about lunch", answered, settings, unasked), {});
  // The planning model is told the website each flow belongs to, and the flow it names runs with the new words. The
  // same work given again beside the flow does not take the flow's way through the page from it.
  const memory = flowLibrary(settings), index = memory.findIndex(flow => flow.steps.some(step => step.kind === "operate" && step.site === "mail.example"));
  let prompt = "";
  const named = { steps: [{ kind: "flow", id: "learned-" + index, values: { recipient: "Tom Baker", subject: "lunch" } }] };
  const plan = { ...local, plan: (async (_config: unknown, text: string) => { prompt = text; return named; }) as typeof local.plan };
  const asked = "in safari, write to Tom Baker about lunch";
  const result = await resolveMasterRequest(asked, settings, [], plan, undefined, undefined, [app, safari], undefined, undefined, undefined, memory, undefined, undefined, { front: "Finder" });
  assert.match(prompt, new RegExp('"id":"learned-' + index + '","does":"In Safari, on mail\\.example: ' + message.say + '"'));
  const filled = [way("mail.example")[0], { ...way("mail.example")[1], goal: asked, route: [type("To", "Tom Baker"), type("Subject", "Lunch")] }];
  assert.deepEqual(result.steps, filled);
  named.steps.push({ kind: "operate", target: safari.id, goal: "write it" } as never);
  const beside = await resolveMasterRequest(asked, settings, [], plan, undefined, undefined, [app, safari], undefined, undefined, undefined, memory, undefined, undefined, { front: "Finder" });
  assert.deepEqual(beside.steps, filled);
  // The planning model is told that Bob goes on in the window after such a flow, so the flow serves as far as its
  // values go. A value the request does not name, an empty one, or one of words the person did not say is left out:
  // the way through the page ends before the first action that needs it.
  assert.match(prompt, /"then":"Bob goes on in the same window with the whole request"/);
  assert.match(prompt, /leave that value out, and Bob follows the flow as far as its values go/);
  const { route: _route, partial: _partial, ...work } = { ...way("mail.example")[1], goal: asked };
  for (const [values, steps] of [[{ recipient: "Tom Baker" }, [{ ...work, partial: true, route: [type("To", "Tom Baker")] }]],
    [{ recipient: "Tom Baker", subject: "" }, [{ ...work, partial: true, route: [type("To", "Tom Baker")] }]],
    [{ recipient: "Tom Baker", subject: "the weather" }, [{ ...work, partial: true, route: [type("To", "Tom Baker")] }]],
    [{ subject: "lunch" }, [work]], [{}, [work]]] as const) {
    named.steps = [{ kind: "flow", id: "learned-" + index, values }] as never;
    const part = await resolveMasterRequest(asked, settings, [], plan, undefined, undefined, [app, safari], undefined, undefined, undefined, memory, undefined, undefined, { front: "Finder" });
    assert.deepEqual(part.steps, [way("mail.example")[0], ...steps], JSON.stringify(values));
  }
});

test("the work that links went into is learned, and a later request takes its links into it", async () => {
  forget();
  const excel = { id: "com.microsoft.Excel", name: "Excel", active: false }, safari = { id: "com.apple.Safari", name: "Safari", active: false, browser: true };
  const asked = "search youtube for canal boats, take the top five links and write a card to Dana Levi with them in Canvas";
  const search = { kind: "browser", target: "https://www.youtube.com/results?search_query=canal+boats" };
  const work = { kind: "operate", target: app.id, goal: asked, route: [press("New Card"), type("To", "Dana Levi"), type("Message", "Canal walk\nhttps://www.youtube.com/watch?v=abc", "add")] };
  const run = masterStepsSchema.parse([search, { kind: "exportLinks", target: app.id, goal: asked, limit: 5, pageOrder: true }, work]);
  // The planning model is told of the work the links went into. It names what the search went by as well, which is no
  // detail of that work and does not shorten the way through the window.
  const query = { said: "canal boats", ask: "What is searched for?" }, count = { said: "the top five links", ask: "How many links?" };
  const describing = model({ say: "Write a card to someone", values: { query, count, recipient } });
  assert.deepEqual(await learnFlow(asked, run, settings, describing.plan), { learned: "Write a card to someone" });
  assert.deepEqual(JSON.parse(describing.asked[0].split("\n").at(-1)!).steps.map((step: object) => Object.keys(step)), [["workedIn", "actions"]]);
  const [flow] = kept();
  assert.deepEqual(flow.steps, [{ ...work, goal: asked.replace("Dana Levi", "{{recipient}}"), partial: true, route: [press("New Card"), type("To", "{{recipient}}")] }]);
  // The flow stands for the work in the app beside the collect whose links go there.
  const memory = flowLibrary(settings);
  const known = { kind: "flow", id: "learned-" + memory.findIndex(flow => flow.slots), values: { recipient: "Tom Baker" } };
  const next = "Tom Baker wants to see red kites, so get him a canvas card with three good youtube videos";
  const collect = { kind: "collect", site: "youtube", query: "red kites", app: app.id, order: "shown", count: 3 };
  const way = { kind: "operate", target: app.id, goal: next, partial: true, route: [press("New Card"), type("To", "Tom Baker")] };
  const planned = await resolveMasterRequest(next, withJev, [], { ...local, jev: jev({ family: "think" }), plan: (async () => ({ steps: [collect, known] })) as typeof local.plan },
    undefined, undefined, [app, safari], undefined, undefined, undefined, memory, undefined, undefined, { front: "Finder", browser: safari.id });
  assert.deepEqual(planned.steps!.map(step => [step.kind, step.target]), [["browser", "https://www.youtube.com/results?search_query=red+kites"], ["exportLinks", app.id], ["operate", app.id]]);
  assert.deepEqual(planned.steps![2], way);
  // Nothing is new in a run that took its links into the way Bob knows.
  assert.deepEqual(await learnFlow(next, planned.steps!, settings, unasked), {});
  // The model at times gives the links themselves as a value. They are a text of Bob's own, so the way up to them stays.
  const note = "find the three newest videos about sourdough on youtube and put them in a new card";
  const items = { said: "Canal walk https://www.youtube.com/watch?v=abc", ask: "Which words name the content, complete and with no extra words?" };
  const about = { said: "sourdough", ask: "What is searched for?" }, order = { said: "three newest", ask: "Which videos?" }, day = { said: "tomorrow", ask: "Which day?" };
  const bread = { ...search, target: "https://www.youtube.com/results?search_query=sourdough" };
  const noted = (goal: string, ...first: object[]) => masterStepsSchema.parse([bread, { kind: "exportLinks", target: app.id, goal, limit: 3, rankByDate: true },
    { ...work, goal, route: [...first, press("Blank Card"), work.route[2]] }]);
  const start = "Start a card with some content";
  assert.deepEqual(await learnFlow(note, noted(note), settings, model({ say: start, values: { items, about, order } }).plan), { learned: start });
  assert.deepEqual(kept().find(flow => flow.name === start)!.steps, [{ ...work, goal: note, partial: true, route: [press("Blank Card")] }]);
  // A detail that is not the search's still ends the way: "Next" was right for tomorrow only.
  const later = note + " for tomorrow";
  assert.match((await learnFlow(later, noted(later, press("Next")), settings, model({ say: start, values: { items, about, order, day } }).plan)).notLearned!, /None of the way/);
  // A folder that is called like the search is right for this request only, and so is a press the planning model puts
  // down to words such as "the last list", which could also say which links to take.
  const folder = { said: "Sourdough", ask: "Which folder?" }, last = { said: "the last list", ask: "Which list?", by: ["Groceries"] };
  const filed = noted(note + " in my Sourdough folder", press("New Card"), { ...press("Sourdough"), role: "AXMenuItem" });
  await learnFlow(note + " in my Sourdough folder", filed, settings, model({ say: "Start a card in a folder", values: { items, about, order, folder } }).plan);
  assert.doesNotMatch(JSON.stringify(kept().find(flow => flow.name === "Start a card in a folder")!.steps[0]), /"label":"Sourdough"/);
  const listed = noted(note + " on the last list", press("All Lists"), press("Groceries"));
  await learnFlow(note + " on the last list", listed, settings, model({ say: "Start a card on a list", values: { items, about, order, last } }).plan);
  const cards = kept().find(flow => flow.name === "Start a card on a list");
  assert.doesNotMatch(JSON.stringify(cards ?? ""), /Groceries/);
  // Links in a table leave no work in a window to learn, and are kept as the search they are.
  assert.deepEqual(await learnFlow("put these in excel", masterStepsSchema.parse([{ kind: "exportLinks", target: excel.id, goal: "put these in excel" }]), settings, unasked), {});
});

test("the newest way to do a job takes the place of the one Bob kept", async () => {
  forget();
  await learnFlow(said, card, settings, model(described).plan);
  const [first] = listTopics(learnedRoot);
  // The app changed: the same job now goes through other controls.
  const changed = masterStepsSchema.parse([{ kind: "operate", target: app.id, goal: said, route: [press("Compose"), type("Recipient", "Dana Levi")] }]);
  const describing = model({ ...described, same: "known-1" });
  assert.deepEqual(await learnFlow(said, changed, settings, describing.plan), { learned: described.say });
  assert.match(describing.asked[0], /"known":\[\{"id":"known-1","does":"Write a card to someone about a subject"\}\]/);
  const topics = listTopics(learnedRoot);
  assert.equal(topics.length, 1);
  assert.notEqual(topics[0].name, first.name);
  assert.deepEqual(kept()[0].steps, [{ kind: "operate", target: app.id, goal: "In Canvas, write a card to {{recipient}} about the spring fair",
    route: [press("Compose"), type("Recipient", "{{recipient}}")] }]);
  // A job in another app, or one the model does not call the same, is kept beside it.
  const elsewhere = masterStepsSchema.parse([{ kind: "operate", target: other.id, goal: "pin the board", route: [press("Pin")] }]);
  const beside = model({ say: "Pin the board", same: "known-7" });
  assert.deepEqual(await learnFlow("pin the board", elsewhere, settings, beside.plan), { learned: "Pin the board" });
  assert.doesNotMatch(beside.asked[0], /"known"/);
  assert.equal(listTopics(learnedRoot).length, 2);
});

test("a flow kept before Bob described what it learned still runs for a new value in its app", async () => {
  forget();
  // The topics of earlier versions hold a list of steps with one value.
  const steps = [{ ...task, value: "{{input}}", goal: "In Canvas, find {{input}}" }];
  applyTopicText(learnedRoot, "flow-earlier", topicText(cleanTopic("flow-earlier", { description: "#app #set #press App input", body: encrypt(JSON.stringify(steps)) })));
  const memory = flowLibrary(settings);
  const plan = (text: string) => resolveMasterRequest(text, settings, [], local, undefined, undefined, [app, other], undefined, undefined, undefined, memory);
  for (const phrase of ["In Canvas, find cherries", "Search for cherries in Canvas", "Look for cherries in Canvas"]) {
    assert.deepEqual((await plan(phrase)).steps, [{ ...task, value: "cherries", goal: phrase, route }]);
  }
  for (const phrase of ["In Other, find cherries", "In Canvas, find cherries and then delete them"]) {
    const result = await plan(phrase);
    assert.ok(result.steps?.[0].kind === "operate" && !result.steps[0].route);
  }
  assert.equal(publicFlow(masterStepsSchema.parse([task])), undefined);
  assert.ok(flowCatalog(settings, "Canvas").every(flow => flow.source === "This Mac"));
  assert.ok(flowCatalog(settings, "press").length);
  // A run through the same controls is the flow Bob already has.
  assert.deepEqual(await learnFlow("In Canvas, find pears", masterStepsSchema.parse([{ ...task, value: "pears", goal: "In Canvas, find pears" }]), settings, unasked), {});
  assert.equal(listTopics(learnedRoot).length, 1);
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
  // A search that fills a spreadsheet is named from a closed vocabulary: no model is asked, and none of its words is kept.
  assert.deepEqual(await learnFlow("research private-marker", sample("private-marker"), settings, unasked), { learned: "YouTube 37 links Excel" });
  assert.deepEqual(await learnFlow("research pottery", sample("pottery"), settings, unasked), {});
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
  // An action that holds the text it typed is no shared recipe.
  assert.equal(publicFlow(masterStepsSchema.parse([{ ...task, route: [{ ...route[0], value: "private-marker" }] }])), undefined);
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
  await learnFlow("the newest five about personal-marker", steps, settings, unasked);
  const memory = flowLibrary(settings);
  const result = await resolveMasterRequest("Run YouTube 5 newest Excel with pottery", settings, [], local, undefined, undefined, [excel], undefined, undefined, undefined, memory);
  assert.equal(result.steps?.[0].target, "https://www.youtube.com/results?search_query=pottery");
  assert.ok(result.steps?.[1].kind === "exportLinks" && result.steps[1].rankByDate && result.steps[1].limit === 5);
  assert.equal(publicFlow(steps)?.name, "youtube-newest-excel");
  assert.doesNotMatch(JSON.stringify(publicFlow(steps)), /personal-marker/);
});
