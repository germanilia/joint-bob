import assert from "node:assert/strict";
import { test } from "node:test";
import { dictation, withEnd, type Dictation } from "../src/bob-master/dictation.js";
import { masterSettingsSchema, resolveMasterRequest, type MacState, type Plan, type Step } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";

const told = (words?: Dictation) => words && [...(words.before ? ["before: " + words.before] : []), ...words.fields.map(({ field, value }) => field + ": " + value), ...words.after.map(order => "then: " + order)];

test("words to write down are known by how they are introduced", () => {
  for (const [words, ...written] of [
    ["All right, the subject line will be this is only a test.", "subject: This is only a test"],
    ["And the body of the email will say, hello, Dana. I want to try this out.", "text: Hello, Dana. I want to try this out."],
    ["And then start a new paragraph and say, what are your thoughts? Is it any good?", "text: \n\nWhat are your thoughts? Is it any good?"],
    ["The subject will be lunch on Friday and the body will say hi Dana, new line, are you free for lunch, new line, best Robin. Send it.",
      "subject: Lunch on Friday", "text: Hi Dana,\nAre you free for lunch\nBest Robin.", "then: Send it."],
    ["The title will be Team lunch. The location will be room five.", "title: Team lunch", "location: Room five"],
    // A line to a speech service can put them into quotation marks.
    ['The subject line will be, "This is only a test."', "subject: This is only a test"], ['And the body of the email will say, "Hello, Dana. I want to try this out." Send it.', "text: Hello, Dana. I want to try this out.", "then: Send it."],
    ['Then start a new paragraph and say , "What are your thoughts', "text: \n\nWhat are your thoughts"], ['The subject will be, "Lunch." The body will say, "Are you free?"', "subject: Lunch", "text: Are you free?"],
    ["The subject is harbour day", "subject: Harbour day"], ["So the title is team lunch and the location is room five.", "title: Team lunch", "location: Room five"],
    ["Make the subject line lunch on Friday", "subject: Lunch on Friday"], ["Set the title to eBay prices", "title: eBay prices"],
    ["In the body, write we land at nine", "text: We land at nine"], ["New paragraph.", "text: \n\n"], ["new line are you free", "text: \nAre you free"],
    // An address, written or said.
    ["So let's send the email to myself. So Robin at boats dot example.", "to: robin@boats.example"], ["Address it to Dana, dana at boats dot co dot example.", "to: dana@boats.co.example"],
    ["Send it to dana.levi@boats.example", "to: dana.levi@boats.example"], ["Compose a new email to dana at boats dot example. The subject will be lunch", "before: Compose a new email", "to: dana@boats.example", "subject: Lunch"],
    ["Write an email to Dana Levi, dana at boats dot example, and the subject will be lunch", "before: Write an email", "to: dana@boats.example", "subject: Lunch"],
    // The last words can be the beginning of the next part.
    ["The body will say hello Robin. And then start a", "text: Hello Robin."], ["The body will say hello Robin. The", "text: Hello Robin."],
  ] as string[][]) assert.deepEqual(told(dictation(words!)), written, words);
});

test("words about a text are not the text", () => {
  for (const words of ["The subject should be shorter", "Make the subject shorter", "The body should say that the build passed", "The email should say something nice about the picnic", "The subject is wrong", "The subject is too long", "The title is not right", "The location is still empty",
    "Add a new line about the meeting", "Add another paragraph that explains the plan", "The text should be in Hebrew", "The email says we owe them money, what should I do", "What does the subject say",
    "Write an email to dana at boats dot example about the harbour tour", "Send it to dana@boats.example with the photo", "Send it to dana@boats.example and tell her that we are late",
    "The meeting is at five", "Open Notes and write hello", "Make the title bold", "The email should be sent by noon", "Send the email to Dana", "Email the top ten videos to dana@boats.example",
    "Say we land at nine", "Send it.", "The body will say", "The subject line will be"]) assert.equal(dictation(words), undefined, words);
  // Right after dictated words "say" and "write" give the next ones, unless they name a job.
  for (const [words, ...written] of [["And say we land at nine", "text: We land at nine"], ["Write we take the bus. Send it.", "text: We take the bus.", "then: Send it."], ["Now go ahead and say, with love, Robin.", "text: With love, Robin."], ["Send.", "then: Send."]]) {
    assert.deepEqual(told(dictation(words!, { field: "text" })), written, words);
  }
  for (const words of ["Say that I'm late", "Say it louder", "Write a poem", "Write the rest of the story", "Write to Dana that I'm late", "Write it again", "Say hello to Dana for me", "Make it shorter", "Close Safari"]) {
    assert.equal(dictation(words, { field: "text" }), undefined, words);
  }
});

test("the next words begin the way they would be written there", () => {
  for (const [text, words, written] of [
    ["I would like to know", "What you think about boats.", "what you think about boats."], ["I would like to know", "Dana comes too.", "Dana comes too."], ["I think", "I'll be late", "I'll be late"],
    ["Hi Dana,", "Are you coming?", "Are you coming?"], ["Hi Dana, I would like to know", "Are you coming?", "are you coming?"], ["We land at nine.", "The boat is red.", "The boat is red."], ["See you there.", "Best, Robin.", "\n\nBest, Robin."],
  ]) assert.deepEqual(told(dictation(words!, { field: "text", text }, { plain: true })), ["text: " + written], text + " + " + words);
  assert.deepEqual(told(dictation("The boat is red. Send it.", { field: "text", text: "Hi." }, { plain: true })), ["text: The boat is red.", "then: Send it."]);
});

// A line to a speech service gives all of this as one phrase, a word at a time.
const breath = "Compose a new email to Dana Levi. So, dana at boats dot example. The subject will be lunch on Friday. And the body will say, hi Dana, are you free? Bring a jacket. It is windy there. "
  + "And then start a new paragraph and say, what do you think? The boat is red. Now go ahead and say, with love, Robin. Okay, go ahead and minimize Safari. Make it a bit shorter. Send it.";

test("one breath can hold several fields and orders", () => {
  const read = dictation(breath)!;
  assert.deepEqual(read.doubts, [{ text: "Hi Dana, are you free?", words: "Bring a jacket." },
    { text: "Hi Dana, are you free? Bring a jacket. It is windy there.\n\nWhat do you think? The boat is red.\n\nWith love, Robin.", words: "Okay, go ahead and minimize Safari." },
    { text: "Hi Dana, are you free? Bring a jacket. It is windy there.\n\nWhat do you think? The boat is red.\n\nWith love, Robin. Okay, go ahead and minimize Safari.", words: "Make it a bit shorter." }]);
  const orders = new Map([["Bring a jacket.", true], ["Okay, go ahead and minimize Safari.", false], ["Make it a bit shorter.", false]]);
  assert.deepEqual(told(dictation(breath, {}, { read: orders })), ["before: Compose a new email to Dana Levi.", "to: dana@boats.example", "subject: Lunch on Friday",
    "text: Hi Dana, are you free? Bring a jacket. It is windy there.\n\nWhat do you think? The boat is red.\n\nWith love, Robin.", "then: Okay, go ahead and minimize Safari.", "then: Make it a bit shorter.", "then: Send it."]);
  // While it grows no word goes into a field that turns out to be the beginning of the next part.
  const words = breath.split(" "), seen = new Set<string>();
  for (let count = 1; count <= words.length; count++) for (const line of told(dictation(words.slice(0, count).join(" "), {}, { read: orders, early: true })) ?? []) seen.add(line);
  assert.deepEqual([...seen].filter(line => /^(?:to|subject): /.test(line)), ["to: dana@boats.example", "subject: Lunch", "subject: Lunch on", "subject: Lunch on Friday"]);
  for (const line of seen) if (line.startsWith("text: ")) assert.doesNotMatch(line, /start|paragraph|the subject|go ahead and say/i);
  // A second message is no part of the first one: Bob opens and writes it after that.
  const two = "The subject will be lunch. The body will say see you at nine. Now compose another email. The subject will be dinner.";
  assert.deepEqual(told(dictation(two, {}, { read: new Map([["Now compose another email.", false]]) })),
    ["subject: Lunch", "text: See you at nine.", "then: Now compose another email. The subject will be dinner."]);
});

test("the last sentence gets the mark that a line to a speech service leaves out", () => {
  for (const [text, whole] of [
    ["Hello.\n\nWhat are your thoughts? Do you like the harbour, or do you think it is too windy", "Hello.\n\nWhat are your thoughts? Do you like the harbour, or do you think it is too windy?"],
    ["Hi Dana, are you free on Friday", "Hi Dana, are you free on Friday?"], ["How many people are coming", "How many people are coming?"], ["What about Friday", "What about Friday?"], ["Can the kids come along", "Can the kids come along?"],
    ["We land at nine", "We land at nine."], ["When you arrive, call me", "When you arrive, call me."], ["Have a nice day", "Have a nice day."], ["What you said is right", "What you said is right."], ["I wonder what time is best", "I wonder what time is best."],
    // A greeting, the end of a letter, a few words and a whole sentence stay as they are.
    ["Hi Dana", "Hi Dana"], ["See you.\n\nWith love, Robin", "See you.\n\nWith love, Robin"], ["Lunch", "Lunch"], ["The list is:", "The list is:"], ["We land at nine!", "We land at nine!"],
  ]) assert.equal(withEnd(text!), whole);
});

test("remarks between dictated words are nobody's, and a sentence about the text can be in it", () => {
  assert.deepEqual(told(dictation("All right. The subject will be Mr. Levi's visit. I think that's good. And the body will say hello Mr. Levi, thank you for coming.")),
    ["subject: Mr. Levi's visit", "text: Hello Mr. Levi, thank you for coming."]);
  const words = "The body will say we meet at nine. The location will be the harbour.", sentence = "The location will be the harbour.";
  assert.deepEqual(told(dictation(words)), ["text: We meet at nine.", "location: The harbour"]);
  assert.deepEqual(dictation(words)!.doubts, [{ text: "We meet at nine.", words: sentence }]);
  assert.deepEqual(told(dictation(words, {}, { read: new Map([[sentence, true]]) })), ["text: We meet at nine. The location will be the harbour."]);
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" }, allowAllApps: true });
// While the person speaks on, no planning model is asked.
const speaking = masterSettingsSchema.parse({ ...settings, planner: { provider: "local" } }), rules = masterSettingsSchema.parse({ ...speaking, decision: { provider: "local" } });
const mail = { id: "com.test.Mail", name: "Garden Mail", active: true }, notes = { id: "com.apple.Notes", name: "Notes", active: false };
// `next` is how sure Jev is that the words go on with the text, for all of them or for each sentence.
async function ask(words: string, mac: MacState, next: number | Record<string, number> = 0, plan?: () => Promise<Plan>) {
  const asked: string[] = [];
  const jev: AskJev = async (state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
    asked.push(id);
    return [id, question.type === "noul" ? { noul: id !== "next" ? 0 : typeof next === "number" ? next : next[(state as { words: string }).words] ?? assert.fail("asked about “" + (state as { words: string }).words + "”") } : { choice: "none" in question.criteria ? "none" : "think", confidence: 0.95, probabilities: {} }];
  }));
  const answer = await resolveMasterRequest(words, mac.rules ? rules : mac.ahead ? speaking : settings, [], { jev, rank: async () => undefined, plan: (plan ?? (() => assert.fail("asked the planning model for “" + words + "”"))) as never },
    undefined, undefined, [mail, notes], mail.id, undefined, undefined, [], undefined, undefined, { front: mail.name, browser: "com.apple.Safari", ...mac });
  return { ...answer, asked };
}
const shown = (steps?: Step[]) => steps?.map(step => step.kind === "dictate" ? [step.target, step.control, step.value].join(" ") : step.kind + " " + step.target + ("goal" in step ? " " + step.goal : ""));

test("dictated words go into the window in front, and the window's own work follows where it has no such field", async () => {
  const words = "The subject will be lunch on Friday and the body will say hi Dana, are you free. Send it.";
  const answer = await ask(words, { writing: {} });
  assert.deepEqual(shown(answer.steps), ["com.test.Mail subject Lunch on Friday", "com.test.Mail text Hi Dana, are you free.", "operate com.test.Mail Send it"]);
  assert.deepEqual(answer.fallback, { kind: "operate", target: mail.id, goal: words });
  // An app from before this says nothing about a text, and gets no step it does not know.
  const older = await ask(words, {}, 1, async () => ({ steps: [{ kind: "operate", target: mail.id, goal: words }] }));
  assert.equal(older.steps?.[0]?.kind, "operate");
});

test("the last sentence gets its mark once the person has said all of it, also from the rules alone", async () => {
  const read = async (words: string, ended?: boolean) => shown((await ask(words, { writing: { ended }, rules: true })).steps);
  assert.deepEqual(await read("The body will say we land at nine"), ["com.test.Mail text We land at nine"]);
  assert.deepEqual(await read("The body will say we land at nine", true), ["com.test.Mail text We land at nine."]);
  assert.deepEqual(await read("New paragraph, are you free", true), ["com.test.Mail text \n\nAre you free?"]);
  // An order that takes a model waits for the next words while the person speaks on, and then the full request reads all of it.
  assert.deepEqual(await read("The subject will be lunch. Make it shorter"), ["com.test.Mail subject Lunch"]);
  assert.deepEqual(await read("The subject will be lunch. Make it shorter", true), undefined);
});

test("words for a message that Bob still opens are read once it is there", async () => {
  const waiting: MacState = { writing: {}, unfinished: { request: "Compose a new email", app: "", quick: true }, ahead: true };
  const answer = await ask("The subject line will be lunch on Friday", waiting);
  assert.deepEqual([answer.steps, waiting.unfinished?.leans], [undefined, 0]);
  // Bob works in it, and those words are not about that work.
  const working: MacState = { writing: { field: "to" }, unfinished: { request: "Write to Dana that we are late", app: mail.id }, ahead: true };
  assert.deepEqual([(await ask("The body will say we meet at nine", working)).steps, working.unfinished?.leans], [undefined, 0]);
  // They stopped it, so they are written down now.
  assert.deepEqual(shown((await ask("The body will say we meet at nine", { ...working, ahead: undefined })).steps), ["com.test.Mail text We meet at nine."]);
});

test("a new email opens in the app that was named while the person says the rest", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" }, words = "In Outlook, write a new email to Dana Levi about the boat";
  const early = async (named: string[]) => (await ask(words, { have: [outlook], writing: {}, rules: true, named })).ready;
  assert.deepEqual([await early([outlook.name]), await early([])], [1, undefined]);
});

test("a sentence after dictated words goes on with the text when Jev takes it for that", async () => {
  const writing = { field: "text" as const, text: "Hi Dana, I would like to know" };
  assert.deepEqual(shown((await ask("What you think about boats.", { writing }, 0.9)).steps), ["com.test.Mail text what you think about boats."]);
  // While the person still speaks it takes more to be sure.
  const partly = await ask("What you think", { writing, ahead: true }, 0.6);
  assert.deepEqual([partly.steps, partly.asked.includes("next")], [undefined, true]);
  assert.deepEqual(shown((await ask("Search for the green door, that is the way in.", { writing }, 0.9)).steps), ["com.test.Mail text Search for the green door, that is the way in."]);
  // Something to do now is for the planning model, and an app by its name asks nobody.
  const shorter = await ask("Make it shorter", { writing }, 0.1, async () => ({ steps: [{ kind: "operate", target: mail.id, goal: "Make it shorter" }] }));
  assert.deepEqual(shown(shorter.steps), ["operate com.test.Mail Make it shorter"]);
  const opened = await ask("Open Notes", { writing }, 0.9);
  assert.deepEqual([shown(opened.steps), opened.asked.includes("next")], [["open Notes"], false]);
  // Nothing was dictated before these words.
  assert.equal((await ask("What you think about boats.", { writing: { field: "subject" } }, 0.9, async () => ({ reply: "Boats float." }))).asked.includes("next"), false);
});

test("an email is opened, filled and followed by orders in one breath", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" }, open = { writing: {}, have: [outlook], preferences: [{ key: "email-app" as const, value: "Outlook" }] };
  const plan = async (words: string, mac: MacState = {}, next: Record<string, number> = {}) => {
    const answer = await ask(words, { ...open, ...mac }, next, async () => ({ steps: [{ kind: "operate", target: mail.id, goal: "planned" }] }));
    return answer.steps?.map(step => step.kind === "menu" ? "menu " + step.control : step.kind === "dictate" ? step.control + ": " + step.value : [step.kind, step.target, "value" in step ? step.value : ""].join(" ").trim());
  };
  const start = "In Outlook, compose a new email. The subject will be lunch. And the body will say hi Dana, are you free?";
  assert.deepEqual(await plan(start), ["menu File → New → Mail", "subject: Lunch", "text: Hi Dana, are you free?"]);
  // Who gets it is entered once the words are in: that takes a look at the window.
  assert.deepEqual(await plan(start.replace("email", "email to Dana Levi")), ["menu File → New → Mail", "subject: Lunch", "text: Hi Dana, are you free?", "operate com.microsoft.Outlook"]);
  // An address that was said is enough.
  assert.deepEqual(await plan(start.replace("email.", "email to Dana Levi. So, dana at boats dot example.")),
    ["menu File → New → Mail", "to: dana@boats.example", "subject: Lunch", "text: Hi Dana, are you free?"]);
  assert.deepEqual(await plan("In Outlook, send an email to dana at boats dot example."), ["menu File → New → Mail", "to: dana@boats.example"]);
  // It is not sent before the person says so.
  assert.deepEqual(await plan(start.replace("compose a new email", "send an email to Dana Levi")), ["menu File → New → Mail", "subject: Lunch", "text: Hi Dana, are you free?", "operate com.microsoft.Outlook"]);
  // An order among the sentences is carried out, and one for whoever reads the email stays in it.
  const orders = start + " Bring a jacket. Okay, go ahead and minimize Garden Mail.";
  assert.deepEqual(await plan(orders, {}, { "Bring a jacket.": 0.9, "Okay, go ahead and minimize Garden Mail.": 0.1 }),
    ["menu File → New → Mail", "subject: Lunch", "text: Hi Dana, are you free? Bring a jacket.", "hide Garden Mail"]);
  // The rules alone leave that to Jev. An order that is not complete yet waits, and what was said before it does not.
  assert.equal(await plan(orders, { rules: true }), undefined);
  assert.deepEqual(await plan(start + " Now make it", { ahead: true }, { "Now make it": 0.3 }), await plan(start));
  assert.deepEqual(await plan("The subject will be lunch. Send it."), ["subject: Lunch", "operate com.test.Mail"]);
  // Who the message is for takes a look at its window, and what needs none does not wait for that.
  const beside = start.replace("email", "email to Dana Levi") + " Okay, go ahead and minimize Garden Mail.";
  assert.deepEqual(await plan(beside, {}, { "Okay, go ahead and minimize Garden Mail.": 0.1 }),
    ["menu File → New → Mail", "subject: Lunch", "text: Hi Dana, are you free?", "hide Garden Mail", "operate com.microsoft.Outlook"]);
});

test("an address that ends a job with more to it goes to the planning model with that job", async () => {
  const words = "Look for the invoices of May and put them into one email to robin at boats dot example", asked: string[] = [];
  const { steps } = await ask(words, { writing: {} }, 0, async () => {
    asked.push("plan");
    return { steps: [{ kind: "open", target: "Notes" }, { kind: "operate", target: mail.id, goal: words }] };
  });
  assert.deepEqual([shown(steps), asked], [["open Notes", "operate com.test.Mail " + words], ["plan"]]);
});

test("while the person speaks on, a part counts as said once words follow it", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" };
  // What Bob would begin on for the words so far.
  const begun = async (words: string) => {
    const answer = await ask(words, { writing: {}, have: [outlook], ahead: true }, { "Minimize Garden Mail.": 0.1, "Minimize Garden Mail": 0.1, "Add": 0.1 });
    return answer.steps?.slice(0, answer.ready).map(step => "control" in step && step.kind === "dictate" ? step.control + ": " + step.value : step.kind);
  };
  const start = "In Outlook, compose a new email. ";
  for (const [words, ...parts] of [
    ["Send it to dana at boats dot example", "menu"], ["Send it to dana at boats dot example. All", "menu", "to: dana@boats.example"],
    ["The subject will be the harbour", "menu"], ["The subject will be the harbour tour. And", "menu", "subject: The harbour tour"],
    ["The body will say we land", "menu"], ["The body will say we land at nine", "menu", "text: We land at nine"], ["The body will say see you. The subject", "menu", "text: See you."],
    ["The body will say we land at nine. Minimize Garden Mail", "menu", "text: We land at nine."], ["The body will say we land at nine. Minimize Garden Mail. New line", "menu", "text: We land at nine.\n", "hide"],
  ] as string[][]) assert.deepEqual(await begun(start + words), parts, words);
});

test("while the person speaks on, Jev says once which of the kept apps is meant, and once whether a sentence belongs to the text", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" }, asked: string[] = [];
  const jev: AskJev = async (_state, questions) => Object.fromEntries(Object.keys(questions).map(id => {
    asked.push(id);
    return [id, { noul: ["app0", "next"].includes(id) ? 0.9 : 0 }];
  }));
  const read = async (words: string, more: MacState = { ahead: true }) => (await resolveMasterRequest(words, more.rules ? rules : speaking, [], { jev, rank: async () => undefined, plan: (() => assert.fail("asked the planning model")) as never }, undefined, undefined,
    [mail, outlook], undefined, undefined, undefined, [], undefined, undefined,
    { front: mail.name, writing: {}, have: [outlook], preferences: [{ key: "email-app", value: "Outlook" }], ...more })).steps?.map(step => step.kind === "dictate" ? step.control + ": " + step.value : step.kind);
  assert.deepEqual(await read("Compose a new email."), ["menu"]);
  const first = "Compose a new email. The subject will be lunch. And the body will say hi Dana, are you free? Bring a jacket.";
  // The rules alone do not know it yet, and know it once Jev was asked.
  assert.equal(await read(first, { rules: true }), undefined);
  assert.deepEqual(await read(first), ["menu", "subject: Lunch", "text: Hi Dana, are you free? Bring a jacket."]);
  const questions = asked.length;
  assert.deepEqual(await read(first + " It is", { ahead: true }), ["menu", "subject: Lunch", "text: Hi Dana, are you free? Bring a jacket. It is"]);
  // Now the rules know the answers.
  assert.deepEqual(await read(first, { rules: true }), ["menu", "subject: Lunch", "text: Hi Dana, are you free? Bring a jacket."]);
  assert.deepEqual(asked, ["otherJob", "app0", "next"]);
  assert.equal(questions, asked.length);
});

test("an empty email, letter or note is all that is asked for without a word of what it says", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" };
  for (const [words, kinds] of [["In Outlook, compose a new email", "menu"], ["In Outlook, write an email", "menu"], ["In Outlook, write an email about the boat", "operate"]]) {
    const answer = await ask(words!, { have: [outlook] }, 0, async () => ({ steps: [{ kind: "operate", target: outlook.id, goal: words! }] }));
    assert.equal(answer.steps?.at(-1)?.kind, kinds, words);
  }
});

test("an email to somebody by name opens at once, and the names go in without a model", async () => {
  const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook" };
  for (const [words, people] of [["In Outlook, write an email to Dana Levi", ["Dana Levi"]], ["Compose a new email to Dana and Tom Hale in Outlook.", ["Dana", "Tom Hale"]], ["In Outlook, send an email to Dana", ["Dana"]]] as const) {
    const { steps, fallback } = await ask(words, { have: [outlook] });
    assert.deepEqual(steps?.map(step => [step.kind, step.target, "people" in step && step.people]), [["menu", outlook.id, false], ["operate", outlook.id, people]], words);
    // Where the app has no such command, the planning model does all of it.
    assert.ok(fallback?.kind === "operate" && !("people" in fallback), words);
  }
  // Who that is, or what the email says, takes a model.
  for (const words of ["In Outlook, write an email to my manager", "In Outlook, write an email to Dana about the boat", "In Outlook, write an email to Dana in English"]) {
    const { steps } = await ask(words, { have: [outlook] }, 0, async () => ({ steps: [{ kind: "operate", target: outlook.id, goal: words, people: ["Dana"] }] } as never));
    assert.deepEqual(steps?.slice(-1).map(step => [step.kind, "people" in step]), [["operate", false]], words);
  }
  const dictated = (await ask("In Outlook, write an email to Dana Levi. The subject will be lunch", { have: [outlook], writing: {} })).steps?.at(-1);
  assert.deepEqual(dictated && "people" in dictated && dictated.people, ["Dana Levi"]);
});
