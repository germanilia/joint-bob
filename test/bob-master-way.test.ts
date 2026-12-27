import assert from "node:assert/strict";
import { test } from "node:test";
import { interactionSchema, type Interaction } from "../src/bob-master/interaction.js";
import { alongTheWay, stepOver, type Asks, type Next } from "../src/bob-master/way.js";

type Control = Interaction["controls"][number];
type Own = Extract<Next, { own: unknown }>["own"];
interface Email { from: string; about: string; day: string; folder: string }
const says = ({ from, about, day, folder }: Email) => [from, about, day, "Folder: " + folder].join(", ");

const inbox = (from: string, about: string, day: string): Email => ({ from, about, day, folder: "Inbox" });
const emails: Email[] = [
  inbox("Dana Shore", "Invoice 104", "14/12/2026"), inbox("Tom Hale", "Regatta photos", "14/12/2026"),
  // Two orders of one day that say the same, and one email that lies in two folders.
  inbox("Garden Shop", "Receipt for two lamps", "12/12/2026"), inbox("Garden Shop", "Receipt for two lamps", "12/12/2026"),
  inbox("Mira", "Harbour walk", "10/12/2026"), inbox("Ferry Office", "Bill for the crossing", "02/12/2026"), { ...inbox("Ferry Office", "Bill for the crossing", "02/12/2026"), folder: "Trips" },
  inbox("Dana Shore", "Invoice 98", "28/11/2026"), inbox("Lena", "Boat fair", "27/11/2026"), inbox("Ann", "Invoice 97", "20/11/2026"), inbox("Bo", "Invoice 96", "02/10/2026"),
];

// A made-up mail app that behaves as real ones do: a search looks in the folder in front, a small window changes that, the results come a moment later, the best of
// them stand on top once more, and only a part of the list is in view. `further` is how many entries out of view it tells of at a time, and 0 that it tells of none:
// an app of the Mac from before that says nothing of it. `offers`: the words to search for stay open in a small list of their own until something is marked. `late`: these come
// into the list once something is marked, or before it is read a second time. `slow`: how often Bob has to wait for the new email.
function gardenMail({ held = emails, page = 6, best = 2, marks = true, further = undefined as number | undefined, offers = false, late = [] as number[], slow = 0 } = {}) {
  const now = { folder: "Drafts", searching: false, everywhere: false, picking: false, loading: false, from: 0, upTo: 0, reached: 0, offering: false, arrived: false, building: 0, marked: new Set<number>(), draft: undefined as undefined | { to: string; about: number[] } };
  const rows = (): (number | string)[] => {
    const found = held.flatMap((email, id) => (now.everywhere || email.folder === now.folder) && (now.arrived || !late.includes(id)) ? [id] : []);
    return now.loading ? [] : now.searching && best && found.length ? ["Top results", ...found.slice(0, best), "All results", ...found] : found;
  };
  const number = () => now.offering ? 2 : 1;
  const row = (one: number | string, at: number): Control => typeof one === "string" ? { role: "AXRow", label: one, actions: ["press", "select"], list: number() }
    : { role: "AXRow", label: says(held[one]!), actions: ["press", "act", ...(now.marked.has(at) ? [] : ["select" as const])], ...(now.marked.has(at) ? { state: "selected" } : {}), list: number() };
  const controls = (): Control[] => {
    if (now.picking) return [{ role: "AXWindow", label: "menu", actions: [] }, { role: "AXRow", label: "Current Folder", actions: ["press"], ...(now.everywhere ? {} : { state: "selected" }) }, { role: "AXRow", label: "All Mailboxes", actions: ["press"] }];
    if (now.draft) return [{ role: "AXWindow", label: "New email", actions: [] }, { role: "AXTextField", label: "To", actions: ["set"] }, { role: "AXButton", label: "Send", actions: ["press"] }];
    const all = rows();
    return [{ role: "AXWindow", label: now.searching ? "Searching " + (now.everywhere ? "All Mailboxes" : now.folder) : now.folder, actions: [] }, { role: "AXSearchField", label: "Search", actions: ["set", "confirm"] },
      ...(now.searching ? [{ role: "AXPopUpButton", label: "Title bar → Search Scope", actions: ["press" as const] }] : []),
      ...["Inbox", "Drafts", "Sent"].map((label): Control => ({ role: "AXRow", label, actions: ["press", "select"], list: 0 })),
      ...(now.offering ? ["invoice", "invoice photo"].map((label): Control => ({ role: "AXRow", label, actions: ["select"], list: 1 })) : []),
      { role: "AXTable", label: "Message List", actions: [], state: all.length + " rows" }, ...all.slice(now.from, now.upTo || now.from + page).map((one, at) => row(one, now.from + at)),
      ...(all.length > page ? [{ role: "AXStaticText", label: "Not all entries of this window's lists are here", actions: [], ...(further === undefined ? {} : { list: number(), state: all.length + " entries" }) }] : [])];
  };
  const act = (own: Own): Interaction["completed"] => {
    const shown = controls(), label = "index" in own ? shown[own.index]!.label : "", first = shown.findIndex(({ role, list }) => role === "AXRow" && list === number());
    if (own.kind === "set") {
      if (now.draft) now.draft.to = own.value;
      else Object.assign(now, { searching: true, loading: true, from: 0, upTo: 0, offering: offers });
      return [{ kind: "set", label, changed: true, verifiedInput: own.value }, ...(own.then ?? []).map(() => ({ kind: "confirm" as const, label, changed: true }))];
    }
    if (own.kind === "press") {
      if (label === "All Mailboxes") Object.assign(now, { everywhere: true, picking: false, loading: true, from: 0 });
      if (label.endsWith("Scope")) now.picking = true;
      return [{ kind: "press", label, changed: true }];
    }
    if (own.kind === "select") {
      if (marks && !own.keep) now.marked.clear();
      if (marks) for (const index of [own.index, ...own.also]) now.marked.add(now.from + index - first);
      arrive();
      // The list stands where the last one was marked.
      if (now.upTo) Object.assign(now, { from: Math.max(0, Math.min(Math.max(...now.marked) - 2, rows().length - page)), upTo: 0 });
      now.offering = false;
      return [{ kind: "select", label, changed: marks }];
    }
    if (own.kind === "scrollUp") {
      if (!further) {
        Object.assign(now, { from: 0, upTo: 0 });
        return [{ kind: "scrollUp", label, changed: false, problem: "This list does not tell what is out of view." }];
      }
      arrive();
      Object.assign(now, { from: 0, upTo: Math.min(Math.max(further!, now.reached), rows().length) });
      return [{ kind: "scrollUp", label, changed: true }];
    }
    if (own.kind === "scrollDown" && own.whole) {
      const last = now.upTo || now.from + page;
      if (!further) return [{ kind: "scrollDown", label, changed: false, problem: "This list does not tell what is out of view." }];
      now.reached = now.upTo = Math.min(last + further, rows().length);
      return [{ kind: "scrollDown", label, changed: now.upTo > last }];
    }
    if (own.kind === "scrollDown") {
      const next = Math.min(now.from + page - 1, rows().length - page), moved = next > now.from;
      now.from = next;
      return [{ kind: "scrollDown", label, changed: moved, ...(moved ? {} : { problem: "The list is at its end." }) }];
    }
    assert.equal(own.kind, "command");
    if (own.kind === "command" && own.value === "Message → Forward") now.building = slow + 1;
    return [{ kind: "press", label: (own as { value: string }).value, changed: build() }];
  };
  const arrive = () => {
    const before = rows(), nth = (list: (number | string)[], at: number) => list.slice(0, at).filter(one => one === list[at]).length;
    now.arrived = true;
    now.marked = new Set([...now.marked].map(at => rows().findIndex((one, place, all) => one === before[at] && nth(all, place) === nth(before, at))));
  };
  const build = () => {
    if (now.building && !--now.building) now.draft = { to: "", about: [...now.marked].map(at => rows()[at] as number) };
    return !now.building;
  };
  // Whether the app has done by now what it was asked for before.
  const settle = () => {
    now.loading = false;
    return now.building > 0 && build();
  };
  // An app says how many entries are marked in all where it says what is out of view.
  const together = () => further && now.marked.size > 1 ? { marked: now.marked.size } : {};
  return { now, controls, act, rows, settle, together, commands: () => now.draft ? ["Draft → Attach…"] : ["File → New Email", "Message → Forward", "Message → Flag"] };
}

// The models as a script. What each was asked is kept.
interface Script { way?: string[] | string[][]; several?: boolean; here?: "front" | "unsaid" | "other"; worth?: boolean; placed?: boolean; copies?: boolean; whole?: boolean | ((way: string[]) => boolean); forGood?: boolean; ahead?: boolean; useful?: (way: string[]) => boolean; wants?: RegExp; not?: RegExp; from?: string; to?: string; ranked?: boolean; kind?: RegExp; mistaken?: RegExp; next?: string; works?: string; again?: boolean; open?: boolean; anew?: string; taken?: boolean }
function models(app: ReturnType<typeof gardenMail>, { way = [], several = true, here = "other", worth = false, placed = false, copies = false, whole = true, forGood, ahead, useful = () => true, wants = /send/, not, from, to, ranked, kind = /invoice|receipt|bill/i, mistaken, next = "all done", works = "none", again, open, anew = "", taken = false }: Script) {
  const asked: string[] = [], pages: string[][] = [], prompts: string[] = [];
  const ways = (Array.isArray(way[0]) ? way : [way, way]) as string[][];
  const judges: [RegExp, string, (state: { step?: string; entry?: string; way?: string[]; goal?: string; first?: string[] }, question: string) => boolean | undefined][] = [[/exactly the entries that are marked/, "taken", () => taken], [/they say `words`\. Does doing that/, "again", () => again], [/leave open which entries/, "open", () => open], [/to do it after all/, "ahead", () => ahead], [/do with the marked entries what/, "useful", ({ way }) => useful(way!)], [/Does `goal` ask the assistant to/, "asks to", ({ goal }, question) => wants.test(goal!) && question.includes("send something off")], [/marking several entries/, "several", () => several], [/worth going through that list/, "worth", () => worth], [/in which one folder/, "placed", () => placed], [/hold the same entry twice/, "copies", () => copies],
    [/Is that a mistake/, "mistaken", ({ entry }) => mistaken?.test(entry!) ?? false], [/go to the end of the job/, "whole", ({ way }) => typeof whole === "function" ? whole(way!) : whole], [/Is this list such an offer/, "offer", ({ first }) => first![0] === "invoice"], [/is not to be done/, "ruled out", ({ step }) => not?.test(step!) ?? false], [/about to press the button/, "for good", () => forGood]];
  const chooses: [RegExp, string, (state: Record<string, any>, options: Record<string, string>) => string | undefined][] = [
    [/In which step does it mark/, "marks", ({ way }) => { const at = way.findIndex((step: string) => /^\d+\. (?:Select|Mark)\b/.test(step)); return at < 0 ? "none" : "step " + (at + 1); }],
    [/Where does `goal` say/, "here", () => here], [/that are marked at that moment/, "works", () => works], [/Which of these lists of steps is the better/, "better", () => "way 2"], [/Which one holds those entries/, "holding", (_, options) => (Object.entries(options).find(([, text]) => /entries: invoice\b/.test(text)) ?? Object.entries(options).at(-1))?.[0]], [/Which step of `way` comes next/, "next", () => next],
    [/in a smaller place/, "wider", (_, options) => app.now.everywhere ? "fine" : Object.entries(options).find(([, text]) => /Scope|All Mailboxes/.test(text))?.[0] ?? "fine"]];
  const asks: Asks = {
    judge: async ({ instructions }, evidence) => { const [, name, answer] = judges.find(([about]) => about.test(instructions))!; asked.push(name); return answer(JSON.parse(evidence), instructions); },
    choose: async (state, { instructions, criteria }) => { const [, name, answer] = chooses.find(([about]) => about.test(instructions))!; asked.push(name); return answer(state, criteria as Record<string, string>); },
    plan: async (prompt, form) => {
      asked.push(form);
      prompts.push(prompt);
      if (prompt.includes("as one request that makes full sense by itself")) return { text: anew };
      if (form === "text") return { text: (ways.length > 1 ? ways.shift()! : ways[0]!).map((step, at) => (at + 1) + ". " + step).join("\n") };
      if (form === "asked") return { what: "invoices", from: from ?? "", to: to ?? "", ranked };
      const lines = prompt.split("\n").flatMap(line => /^\d+\|(.*)$/.exec(line)?.[1] ?? []);
      pages.push(lines);
      return { lines: lines.flatMap((line, at) => kind.test(line) ? [at] : []) };
    },
    commandFor: async step => app.commands().find(path => step.endsWith(path.split(" → ").at(-1)!)),
    fieldFor: async (_, text) => { const index = app.controls().findIndex(({ label }) => label === "To"); return index < 0 ? undefined : { index, people: text.includes("@") }; },
  };
  return { asks, asked, pages, prompts };
}

let made = 0;
const input = (target: string, goal: string, app: ReturnType<typeof gardenMail>, completed: Interaction["completed"], more: object = {}) =>
  interactionSchema.parse({ target, goal, appName: "Garden Mail", plannerKey: "0".repeat(64), history: [], commands: app.commands(), controls: app.controls(), completed, dayFirst: true, ...app.together(), ...more });
// Goes on for as long as Bob needs no window decision of the planning model: what it did, and how it ended.
async function work(goal: string, app: ReturnType<typeof gardenMail>, asks: Asks, more: object = {}, target = "com.example.mail" + ++made, first?: Next) {
  const completed: Interaction["completed"] = [], did: string[] = [];
  for (let turn = 0; turn < 40; turn++) {
    const next = !turn && first || await alongTheWay(input(target, goal, app, completed, more), [], asks);
    if (!next || !("own" in next) || next.own.kind === "blocked") return { next, did, completed, target };
    did.push(next.own.kind);
    if (next.own.kind !== "wait") completed.push(...app.act(next.own));
    else if (app.settle()) completed.at(-1)!.changed = true;
  }
  return assert.fail("no end: " + did.join(", "));
}
const goal = "Search my email for the invoices of December and put them into one email to robin@boats.example";
const way = ["Search for \"invoice\"", "Select all the invoices", "Choose Message → Forward", "Enter robin@boats.example in the To field"], december = { from: "2026-12-01", to: "2026-12-31" };

test("the invoices of a month go into one new email, each of them once", async () => {
  const app = gardenMail(), { asks, asked, pages, prompts } = models(app, { way, ...december }), { next, did } = await work(goal, app, asks);
  // It looked in the drafts alone at first. Both orders of a day count, and an email that is listed on top once more or lies in two folders counts once.
  assert.deepEqual(app.now.draft, { to: "robin@boats.example", about: [0, 2, 3, 5] });
  assert.deepEqual(did, ["set", "press", "press", "wait", "select", "scrollDown", "select", "scrollDown", "command", "set"]);
  assert.match((next as { over: string }).over, /^Done with these 4: “Dana Shore, Invoice 104, 14\/12\/2026, Folder: Inbox”, “Garden Shop, Receipt for two lamps, /);
  // The planning model says how it is done and which lines are invoices, each of them twice at once. The days are compared here, and nothing is asked about again.
  assert.deepEqual([asked.filter(one => one === "text").length, asked.filter(one => one === "asked").length], [2, 2]);
  assert.ok(!pages.flat().some(line => /\/1[01]\/2026/.test(line)), "a line of another month was asked about");
  assert.equal(pages.flat().filter(line => line.includes("Invoice 104")).length, 2);
  assert.match(prompts.find(prompt => prompt.includes("\"days\""))!, /"this month":"\d{4}-\d\d-01 to /);
  assert.match(prompts.find(prompt => prompt.includes("numbered lines, in English"))!, /The commands in its menus:\nFile: New Email\nMessage: Forward; Flag$/);
});

test("no entry is marked before two answers say the same days", async () => {
  const wanted = { to: "robin@boats.example", about: [0, 2, 3, 5] }, right = { what: "invoices", ...december };
  // The planning model leaves a day out, or gives another one. Without a first day every invoice before January was one of December.
  for (const [given, times] of [[[{ what: "invoices", to: december.to }, right, right], 3], [[{ ...right, from: "2025-12-01" }, right, right], 3], [[{ ...right, from: "1 December" }, { ...right, to: "" }, right, { ...right, ranked: true }, right], 5]] as const) {
    const app = gardenMail(), { asks } = models(app, { way, ...december }), answers: object[] = [...given];
    let asked = 0;
    await work(goal, app, { ...asks, plan: async (prompt, form) => form === "asked" ? answers[asked++] : asks.plan(prompt, form) });
    assert.deepEqual([app.now.draft, asked], [wanted, times]);
  }
  // A bill for September that came in December is one of December: the days go by the list, and the kind is told without them.
  const kinds: string[] = [], other = gardenMail(), told = models(other, { way, ...december }).asks;
  await work(goal, other, { ...told, plan: async (prompt, form) => {
    if (form === "entries") kinds.push(/ at once: with (.*?)\. The numbered/.exec(prompt)![1]!);
    return form === "asked" ? { ...right, what: "invoices from December" } : told.plan(prompt, form);
  } });
  assert.deepEqual([...new Set(kinds)], ["invoices"]);
  // An answer that never came is asked for again.
  const lost = gardenMail(), answering = models(lost, { way, ...december }).asks;
  let calls = 0;
  await work(goal, lost, { ...answering, plan: async (prompt, form) => {
    if (form === "asked" && !calls++) throw new Error("The model took too long.");
    return answering.plan(prompt, form);
  } });
  assert.deepEqual([lost.now.draft, calls], [wanted, 3]);
  // Where no two of them agree, nothing is marked by them.
  const app = gardenMail(), { asks } = models(app, { way, ...december });
  let asked = 0;
  const { did } = await work(goal, app, { ...asks, plan: async (prompt, form) => form === "asked" ? { ...right, from: "2026-12-0" + ++asked } : asks.plan(prompt, form) });
  assert.deepEqual([asked, did.includes("select"), app.now.draft], [6, false, undefined]);
});

test("what a search field offers is not the list that was searched", async () => {
  // The real decision model took it for that too: its words have the kind in them. Where days are asked for, the entries of the right list show some.
  const app = gardenMail({ offers: true }), { asks, asked } = models(app, { way, ...december });
  await work(goal, app, asks);
  assert.deepEqual([app.now.draft?.about, asked.includes("holding")], [[0, 2, 3, 5], false]);
  const all = gardenMail({ offers: true }), any = models(all, { way });
  await work("Put all my invoices into one email to robin@boats.example", all, any.asks);
  assert.deepEqual([all.now.draft?.about, any.asked.filter(one => one === "holding").length], [[0, 2, 3, 5, 7, 9, 10], 2]);
});

test("an entry that shows no day where the others do is left out, and the person hears of it", async () => {
  const held = [inbox("Noam", "Invoice for the sails", "not sent yet"), ...emails], left = / I left out “Noam, Invoice for the sails, not sent yet, Folder: Inbox”, for which the list shows no day\./;
  const app = gardenMail({ held }), { next } = await work(goal, app, models(app, { way, ...december }).asks);
  assert.deepEqual(app.now.draft?.about, [1, 3, 4, 6]);
  assert.match((next as { over: string }).over, left);
  // It is one of them where no day is asked for, and the person hears of it where it is all there is.
  const any = gardenMail({ held });
  await work("Put all my invoices into one email to robin@boats.example", any, models(any, { way }).asks);
  assert.deepEqual(any.now.draft?.about, [0, 1, 3, 4, 6, 8, 10, 11]);
  const none = gardenMail({ held: [held[0]!, inbox("Lena", "Boat fair", "27/11/2026")] }), { asks } = models(none, { way, ...december }), first = await work(goal, none, asks);
  const second = await alongTheWay(input(first.target, goal, none, [...first.completed, { kind: "press", label: "Refresh", changed: true }]), [], { ...asks, choose: async (state, question, least) => /comes next/.test(question.instructions) ? "step 2" : asks.choose(state, question, least) });
  assert.match((second as { own: { reply: string } }).own.reply, left);
});

test("one word that names many things is searched for as one of them", async () => {
  for (const [at, [words, typed]] of [["invoices", "invoice"], ["receipts", "receipt"], ["news", "news"], ["Harbour Club", "Harbour Club"], ["Reeds", "Reeds"], ["boat plans", "boat plan"], ["taxes", "tax"], ["addresses", "address"]].entries()) {
    const app = gardenMail(), { asks } = models(app, { way: ["Search for \"" + words + "\"", ...way.slice(1)], ...december });
    const next = await alongTheWay(input("com.example.words" + at, goal, app, []), [], asks);
    assert.equal(next && "own" in next && next.own.kind === "set" && next.own.value, typed);
  }
});

test("a list is read to its end before anybody is asked about it, where the app tells what is out of view", async () => {
  const wanted = { to: "robin@boats.example", about: [0, 2, 3, 5] };
  const app = gardenMail({ further: 4, offers: true }), { asks, pages } = models(app, { way, ...december }), { did, next } = await work(goal, app, asks);
  assert.deepEqual(app.now.draft, wanted);
  // The entry before December ends it. All of them are marked at once, and the headings and the other months are no question. Then it is read once more, from its top.
  assert.deepEqual(did, ["set", "press", "press", "wait", "scrollDown", "scrollDown", "select", "scrollUp", "command", "set"]);
  assert.deepEqual([pages.length, pages[1]], [2, pages[0]]);
  assert.ok(pages[0]!.every(line => line.includes("/12/2026")), pages[0]!.join("; "));
  assert.match((next as { over: string }).over, /^Done with these 4: /);
  // With no day to stop at it is read until nothing more comes.
  const end = gardenMail({ further: 4 }), all = await work("Put all my invoices into one email to robin@boats.example", end, models(end, { way }).asks);
  assert.deepEqual(end.now.draft?.about, [0, 2, 3, 5, 7, 9, 10]);
  assert.deepEqual(all.did.slice(4, -2), ["scrollDown", "scrollDown", "scrollDown", "scrollDown", "select", "scrollUp", "scrollDown"]);
  // Of a long list the lines are asked about in parts at once.
  const many = Array.from({ length: 150 }, (_, at) => inbox("Dana", "Invoice " + (300 - at), "14/12/2026")), long = gardenMail({ held: many, best: 0, further: 100 }), three = models(long, { way });
  await work("Put all my invoices into one email to robin@boats.example", long, three.asks);
  assert.deepEqual([three.pages.map(({ length }) => length), long.now.draft?.about.length], [[60, 60, 60, 60, 30, 30], 150]);
  // One that tells nothing is read page by page, as one is that comes from an app from before.
  const silent = gardenMail({ further: 0 }), paged = await work(goal, silent, models(silent, { way, ...december }).asks);
  assert.deepEqual(silent.now.draft, wanted);
  assert.deepEqual(paged.did, ["set", "press", "press", "wait", "scrollDown", "select", "scrollDown", "select", "scrollDown", "command", "set"]);
});

test("a list in front that holds what is meant is read and not searched", async () => {
  const goal = "Put the invoices of December in this folder into one email to robin@boats.example";
  const app = gardenMail({ further: 6 }), { asks } = models(app, { way: ["Press Command + F", ...way], here: "front", ...december });
  app.now.folder = "Inbox";
  // The person had scrolled down, so it is read from its top.
  app.now.from = 5;
  assert.deepEqual((await work(goal, app, asks)).did, ["scrollUp", "scrollDown", "select", "command", "set"]);
  assert.deepEqual(app.now.draft, { to: "robin@boats.example", about: [0, 2, 3, 5] });
  const silent = gardenMail({ further: 0 }), paged = models(silent, { way, here: "front", ...december });
  Object.assign(silent.now, { folder: "Inbox", from: 5 });
  assert.deepEqual((await work(goal, silent, paged.asks)).did, ["scrollUp", "select", "scrollDown", "command", "set"]);
  assert.deepEqual(silent.now.draft?.about, [0, 2, 3, 5]);
  // Where none of them turns up, the search is made after all.
  const drafts = gardenMail();
  assert.deepEqual((await work(goal, drafts, models(drafts, { way, here: "front", ...december }).asks)).did.slice(0, 5), ["set", "press", "press", "wait", "select"]);
  assert.deepEqual(drafts.now.draft?.about, [0, 2, 3, 5]);
  // Reading a list of thousands takes longer than a search, so nobody asks whether they are in it.
  const long = gardenMail({ held: Array.from({ length: 600 }, (_, at) => inbox("Dana", "Invoice " + (900 - at), "14/12/2026")), further: 300 }), { asks: every, asked } = models(long, { way, here: "front" });
  long.now.folder = "Inbox";
  assert.equal((await work("Put all my invoices into one email to robin@boats.example", long, every)).did[0], "set");
  assert.ok(!asked.includes("here"));
  // A goal that does not say where they are is for the list in front too, where they can be expected in it.
  for (const worth of [true, false]) {
    const front = gardenMail({ further: 6 }), { asks } = models(front, { way, here: "unsaid", worth, ...december });
    front.now.folder = "Inbox";
    assert.equal((await work(goal, front, asks)).did[0], worth ? "scrollUp" : "set");
  }
});

test("what the planning model took for one of them by mistake is left out", async () => {
  const app = gardenMail(), { asks, asked } = models(app, { way, ...december, kind: /./, mistaken: /photos|walk/ });
  await work(goal, app, asks);
  assert.deepEqual(app.now.draft?.about, [0, 2, 3, 5]);
  assert.ok(asked.includes("mistaken"));
  // The day is no question there: the model takes a file of the right month for one that is asked for.
  const seen: string[] = [], again = gardenMail(), script = models(again, { way, ...december }).asks;
  await work(goal, again, { ...script, judge: async (question, evidence, yes) => { if (/Is that a mistake/.test(question.instructions)) seen.push(JSON.parse(evidence).entry); return script.judge(question, evidence, yes); } });
  assert.deepEqual(seen, ["Dana Shore, Invoice 104, Folder: Inbox", "Garden Shop, Receipt for two lamps, Folder: Inbox", "Garden Shop, Receipt for two lamps, Folder: Inbox", "Ferry Office, Bill for the crossing, Folder: Inbox"]);
});

test("an entry that one answer leaves out is marked when the other one has it", async () => {
  // The model named eight bills of a real list and left the ninth out, and with the same list all nine in the next 20 tries.
  for (const first of [(all: { lines: number[] }) => ({ lines: all.lines.slice(0, -1) }), () => ({}), () => { throw new Error("No answer"); }]) {
    const app = gardenMail({ further: 4 }), { asks } = models(app, { way, ...december });
    let asked = 0;
    await work(goal, app, { ...asks, plan: async (prompt, form) => {
      const answer = await asks.plan(prompt, form);
      return form === "entries" && !asked++ ? first(answer as { lines: number[] }) : answer;
    } });
    assert.deepEqual([app.now.draft?.about, asked], [[0, 2, 3, 5], 2]);
  }
});

test("entries that come into a list later are found when it is read a second time", async () => {
  // The newest invoice, one of two orders that say the same, and the second copy of an email, which stands above the one that is marked by then.
  const app = gardenMail({ further: 6, best: 0, late: [0, 3, 5] }), { asks, pages } = models(app, { way, ...december }), { did } = await work(goal, app, asks);
  assert.deepEqual(app.now.draft?.about.sort(), [0, 2, 3, 6]);
  assert.deepEqual(did.slice(4), ["select", "scrollUp", "scrollDown", "select", "command", "set"]);
  // Only what is new is asked about.
  assert.deepEqual(pages.slice(2), Array(2).fill([emails[0]!, emails[3]!].map(says)));
  // None of them was in the list at first.
  const none = gardenMail({ page: 4, further: 6, best: 0, late: [0, 2, 3, 5, 6] }), end = await work(goal, none, models(none, { way, ...december }).asks);
  assert.deepEqual([end.did.slice(4), none.now.draft?.about], [["scrollUp", "scrollDown", "select", "command", "set"], [0, 2, 3, 5]]);
});

test("what is said after a job is a request of its own, and nothing of the job is done again", async () => {
  const history = [{ role: "user" as const, text: goal }, { role: "assistant" as const, text: "Worked in com.example.mail.\nDone with these 4: “Dana Shore, Invoice 104” and 3 more." }];
  const then = goal + "\nThe person then said: ", november = "Search my email for the invoices of November and put them into one email to robin@boats.example", days = { from: "2026-11-01", to: "2026-11-30" };
  // The email is made, and sending it marks no entries.
  const made = gardenMail(), sends = models(made, { way, again: false, ...december });
  assert.equal((await work(then + "Now send it", made, sends.asks, { history })).next, undefined);
  assert.deepEqual([sends.asked, sends.prompts], [["again"], []]);
  // `open` is only asked of words that were not taken for a part of the request before them.
  for (const [said, script, whole] of [[then + "I meant November", { again: true, anew: november }, november], ["Put the ones of November into one email to robin@boats.example", { open: true, anew: november }, november], [november, { open: false }, november]] as const) {
    const app = gardenMail(), { asks, prompts } = models(app, { way, ...days, ...script }), { next } = await work(said, app, asks, { history });
    assert.deepEqual([app.now.draft, "over" in next!], [{ to: "robin@boats.example", about: [7, 9] }, true], said);
    const rest = "anew" in script ? prompts.slice(1) : prompts;
    assert.ok(rest.length > 2 && rest.filter(prompt => prompt.includes("\"goal\"")).every(prompt => prompt.includes(JSON.stringify(whole)) && !prompt.includes("The person then said")), said);
  }
  // The new email was in front, and the window with the list had to come forward first: the job begins one look later, and is still what comes after the other one.
  const later = gardenMail(), after = models(later, { way, ...days, again: true, anew: november }), raised: Interaction["completed"] = [{ kind: "raise", label: "Another window → Inbox", changed: true }];
  await alongTheWay(input("com.example.raised", then + "I meant November", later, raised, { history }), [], after.asks);
  assert.ok(after.asked.includes("again") && after.prompts.slice(1).every(prompt => !prompt.includes("The person then said")));
  // Words said in the middle of the job are a part of it.
  const app = gardenMail(), { asks, asked, prompts } = models(app, { way, ...december });
  await alongTheWay(input("com.example.middle", then + "And quickly please", app, [{ kind: "press", label: "Inbox", changed: true }], { history, asked: { question: "", after: 1 } }), [], asks);
  assert.ok(asked.includes("several") && !asked.includes("again"));
  assert.ok(prompts.some(prompt => prompt.includes(JSON.stringify(goal + ". And quickly please"))) && !prompts.some(prompt => prompt.includes("The person then said")), "the pieces are not one text");
});

test("the entries that are marked are taken as they are when the person means them", async () => {
  const history = [{ role: "user" as const, text: "Search my email for invoices of December" }, { role: "assistant" as const, text: "Worked in com.example.mail.\nFound these 5: “Dana Shore, Invoice 104” and 4 more." }];
  const then = history[0]!.text + "\nThe person then said: Combine them into one email to robin@boats.example", script = { way, taken: true, again: true, anew: goal, ...december };
  // The walk is no invoice, and Bob had said it is one of the five. Two of them are out of view.
  const searched = (more: Parameters<typeof gardenMail>[0] = {}) => {
    const app = gardenMail({ best: 0, page: 4, further: 6, ...more });
    Object.assign(app.now, { everywhere: true, searching: true, marked: new Set([0, 2, 3, 4, 5]) });
    return app;
  };
  const app = searched({ slow: 1 }), { asks, asked } = models(app, script), { did, next } = await work(then, app, asks, { history });
  assert.deepEqual([did, app.now.draft], [["command", "wait", "set"], { to: "robin@boats.example", about: [0, 2, 3, 4, 5] }]);
  assert.equal((next as { over: string }).over, "Done with the 5 marked entries.");
  // Nobody has to say which days and which lines are meant.
  assert.ok(asked.includes("taken") && !asked.includes("asked") && !asked.includes("entries"));
  // A step before it took the marks away. They are set again, and where some of them were out of view the person is asked for them.
  const flags = ["Choose Message → Flag", ...way];
  for (const [page, end] of [[8, ["command", "select", "command", "set"]], [4, "The 5 entries that were marked are not marked any more. Mark them again and say “go on”."]] as const) {
    const app = searched({ page }), { asks } = models(app, { ...script, way: flags }), target = "com.example.unmarked" + page, first = await alongTheWay(input(target, then, app, [], { history }), [], asks);
    assert.equal((first as { own: { value: string } }).own.value, "Message → Flag");
    app.now.marked.clear();
    const completed: Interaction["completed"] = [{ kind: "press", label: "Message → Flag", changed: true }], second = await alongTheWay(input(target, then, app, completed, { history }), [], asks);
    if (typeof end === "string") assert.equal((second as { own: { reply: string } }).own.reply, end);
    else {
      const own = (second as { own: Extract<Own, { kind: "select" }> }).own, rows = app.controls().map(({ label }) => label);
      assert.deepEqual([own.keep, [own.index, ...own.also].map(at => rows[at])], [false, [0, 2, 3, 4, 5].map(at => says(emails[at]!))]);
    }
  }
  // One entry is marked in most windows, and nobody is asked about that.
  const one = searched(), alone = models(one, { way, ...december });
  one.now.marked = new Set([4]);
  await work(goal, one, alone.asks);
  assert.ok(!alone.asked.includes("taken"));
});

test("what is marked beside the entries that are meant is let go", async () => {
  const goal = "Put the invoices of December in this folder into one email to robin@boats.example", marked = async (places: number[], more: Parameters<typeof gardenMail>[0] = {}) => {
    const app = gardenMail({ further: 6, best: 0, ...more }), { asks } = models(app, { way, here: "front", ...december });
    Object.assign(app.now, { folder: "Inbox", marked: new Set(places) });
    return { ...await work(goal, app, asks), about: app.now.draft?.about };
  };
  // An earlier request took the walk for an invoice, and the bill was open. All that is meant is marked, and so is more.
  const mixed = await marked([0, 2, 3, 4, 5]);
  assert.deepEqual([mixed.did, mixed.about], [["scrollUp", "scrollDown", "select", "command", "set"], [0, 2, 3, 5]]);
  // Older than the first day, one is further down than Bob reads.
  const old = await marked([0, 2, 3, 5, 9], { page: 4, further: 4 });
  assert.deepEqual([old.did.slice(-3), old.about], [["select", "command", "set"], [0, 2, 3, 5]]);
  // With nothing else marked there is nothing to do.
  assert.deepEqual((await marked([0, 2, 3, 5])).did, ["scrollUp", "scrollDown", "command", "set"]);
  for (const [page, tries] of [[12, 2], [4, 1]] as const) {
    const stuck = await marked([0, 2, 3, 4, 5], { marks: false, page });
    assert.match((stuck.next as { own: { reply: string } }).own.reply, /^I could not mark these entries together: “Dana Shore, Invoice 104, /);
    assert.equal(stuck.did.filter(one => one === "select").length, tries);
  }
});

test("a job that was stopped goes on when the person says so, and after a no there is nothing left of it", async () => {
  const then = goal + "\nThe person then said: ", asked = async (words: string, before: string, script: Script) => {
    const app = gardenMail(), one = models(app, { way, ...december, ...script }), { next } = await work(then + words, app, one.asks, { history: [{ role: "user", text: goal }, { role: "assistant", text: before }] });
    return { ...one, next, draft: app.now.draft };
  };
  const on = await asked("Go on", "Worked in com.example.mail.\nDone in this app: set · Search · “invoice”\nStopped: the work was not finished.", { ahead: true, anew: goal });
  assert.deepEqual([on.draft, on.asked.slice(0, 2)], [{ to: "robin@boats.example", about: [0, 2, 3, 5] }, ["several", "ahead"]]);
  assert.equal((await asked("What went wrong?", "Stopped before it finished: the person said to stop.", { ahead: false })).next, undefined);
  // The email is there, and only its sending was refused.
  const refused = await asked("Save it as a draft", "Worked in com.example.mail.\nStopped: the person said no to “Send this email”.", { again: false });
  assert.deepEqual([refused.next, refused.asked], [undefined, ["again"]]);
  // A stopped job that is not about several entries is no list to go through.
  assert.deepEqual((await asked("Now archive the newsletters", "Stopped: Garden Mail did not answer.", { several: false, again: false })).asked, ["several", "again"]);
});

test("a command on many entries is given its time", async () => {
  const app = gardenMail({ slow: 1 }), { did, next } = await work(goal, app, models(app, { way, ...december }).asks);
  assert.deepEqual([did.slice(-3), app.now.draft], [["command", "wait", "set"], { to: "robin@boats.example", about: [0, 2, 3, 5] }]);
  assert.ok("over" in next!);
  // One that still brought nothing is a step for the planning model.
  const stuck = gardenMail({ slow: 9 });
  assert.match(((await work(goal, stuck, models(stuck, { way, ...december }).asks)).next as { step: string }).step, /^Choose Message → Forward/);
});

test("a list goes by its entries once its number is another one, and entries left to the planning model are named", async () => {
  // The words the search field offers close with the first entry that is marked, and the emails were the second list until then.
  const app = gardenMail({ offers: true }), { asks } = models(app, { way, ...december });
  assert.ok("over" in (await work(goal, app, asks)).next!);
  assert.deepEqual(app.now.draft?.about, [0, 2, 3, 5]);
  const unread = gardenMail({ further: 4 }), { next } = await work(goal, unread, { ...models(unread, { way, ...december }).asks, plan: async (prompt, form) => form === "entries" ? {} : models(unread, { way, ...december }).asks.plan(prompt, form) });
  assert.deepEqual(next, { step: "Mark the entries of the list that are “invoices” from 2026-12-01 to 2026-12-31, and no others.", last: false });
});

test("what is done to the entries themselves is done to every copy", async () => {
  const app = gardenMail({ page: 20 }), { asks } = models(app, { way: ["Search for \"invoice\"", "Select all the invoices", "Choose Message → Flag"], copies: true, ...december });
  await work("Flag the invoices of December in my email", app, asks);
  assert.deepEqual([...app.now.marked].map(at => says(held(app, at))).sort(), [emails[0]!, emails[2]!, emails[3]!, emails[5]!, emails[6]!].map(says).sort());
});
const held = (app: ReturnType<typeof gardenMail>, at: number) => emails[app.rows()[at] as number]!;

test("a list is followed down to the first day that is asked for, and no further", async () => {
  const many = Array.from({ length: 40 }, (_, at) => inbox("Dana", "Invoice " + (200 - at), String(28 - at % 28).padStart(2, "0") + (at < 28 ? "/12/2026" : "/11/2026")));
  const app = gardenMail({ held: many, best: 0 }), { asks, pages } = models(app, { way, from: "2026-12-20", to: "2026-12-31" });
  await work(goal, app, asks);
  assert.deepEqual(app.now.draft?.about, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(app.now.from < 12, "the list went on below the 20th");
  assert.equal(pages.flat().length, 18);
  // The two newest are in view from the start.
  const newest = gardenMail({ held: many, best: 0 }), two = models(newest, { way, ranked: true, kind: /Invoice (?:200|199)/ });
  assert.ok(!(await work("Put my two newest invoices into one email to robin@boats.example", newest, two.asks)).did.includes("scrollDown"));
  // They are asked about once: two answers together could name three.
  assert.equal(two.pages.length, 1);
  assert.deepEqual(newest.now.draft?.about, [0, 1]);
});

test("a search looks where the goal says, and everywhere when it names no place", async () => {
  const app = gardenMail({ held: emails.map(email => ({ ...email, folder: "Drafts" })) }), { asks, asked } = models(app, { way, placed: true, ...december });
  const { did } = await work("Put the invoices of December in my drafts into one email to robin@boats.example", app, asks);
  assert.ok(!did.includes("press") && !app.now.everywhere && app.now.draft);
  assert.equal(asked.filter(one => one === "wider").length, 1);
});

test("a search that a flow typed is only made to look everywhere, with no planning model and no waiting", async () => {
  const search = "Search my email for lamps", planned = async () => assert.fail("the planning model was asked");
  const begun = () => { const app = gardenMail(); app.act({ kind: "set", index: 1, value: "lamps", irreversible: false }); return app; };
  const app = begun(), { asks, asked } = models(app, {}), first = await work(search, app, { ...asks, plan: planned }, { everywhere: true });
  assert.deepEqual([first.did, first.next, app.now.everywhere], [["press", "press"], { over: "Done." }, true]);
  assert.ok(!asked.includes("several"));
  // Asked for again, with the drafts in front once more.
  const again = begun();
  assert.deepEqual((await work(search, again, models(again, {}).asks, { everywhere: true }, first.target)).did, ["press", "press"]);
  // It looks everywhere already, or the person named the place.
  const wide = begun();
  wide.now.everywhere = true;
  assert.deepEqual((await work(search, wide, models(wide, {}).asks, { everywhere: true })).did, []);
  const there = begun();
  assert.deepEqual((await work("Search this folder for lamps", there, models(there, { placed: true }).asks, { everywhere: true })).did, []);
});

test("a search for entries of some days marks them in what it found, and says which they are", async () => {
  const search = "Search my email for invoices from December";
  // The flow typed "invoice", and the app tells so with the first look alone.
  const found = async (days: object, words = "invoice", request = search, looks: object = {}, everywhere = false) => {
    const app = gardenMail({ further: 4, ...looks }), told = models(app, days);
    app.now.everywhere = everywhere;
    app.act({ kind: "set", index: 1, value: words, irreversible: false });
    const target = "com.example.days" + ++made, first = await alongTheWay(input(target, request, app, [], { everywhere: true, searched: words }), [], told.asks);
    return { app, ...told, ...await work(request, app, told.asks, { everywhere: true }, target, first) };
  };
  const { app, asked, did, next } = await found(december);
  assert.ok(app.now.everywhere);
  assert.deepEqual([...app.now.marked].map(at => app.rows()[at]).sort(), [0, 2, 3, 5]);
  assert.match((next as { over: string }).over, /^Found these 4: “Dana Shore, Invoice 104, /);
  // It marks them and does nothing else, and nobody is asked for a way.
  assert.ok(did.every(kind => ["press", "wait", "select", "scrollUp", "scrollDown"].includes(kind)), did.join());
  assert.ok(!asked.includes("text") && !asked.includes("several"), asked.join());
  // The app looks everywhere already, and its results come a moment after the first look. Until then only the folders are listed.
  const quick = await found(december, "invoice", search, {}, true);
  assert.deepEqual([...quick.app.now.marked].map(at => quick.app.rows()[at]).sort(), [0, 2, 3, 5]);
  assert.ok(!quick.pages.flat().some(line => ["Inbox", "Drafts", "Sent"].includes(line)), "a folder was taken for an email");
  // The words that were typed hold the days, or the days are of what the entries are about: the search stands as it is.
  for (const [days, words] of [[december, "invoice December"], [{}, "invoice"]] as const) {
    const plain = await found(days, words);
    assert.deepEqual([plain.next, plain.app.now.marked.size], [{ over: "Done." }, 0], words);
  }
  // None of that month is there, so Bob looks for them with other words.
  const others = /^None of the entries listed is one of “invoices” from 2026-12-01 to 2026-12-31\. Look for them another way/;
  assert.match(((await found(december, "invoice", search, { held: emails.slice(7) })).next as { step: string }).step, others);
  // With no results at all a folder is not taken for one.
  const nothing = await found(december, "invoice", search, { held: [] }, true);
  assert.match((nothing.next as { step: string }).step, others);
  assert.deepEqual(nothing.pages, []);
});

test("other work goes on look by look, and costs a question at most", async () => {
  const app = gardenMail(), { asks, asked } = models(app, { several: false });
  assert.equal((await work("Open the newest email from Dana", app, asks)).next, undefined);
  assert.ok(!asked.some(one => ["text", "asked", "entries"].includes(one)), "the planning model was asked for a way");
  // Nothing is listed, such as in a new email.
  app.now.draft = { to: "", about: [] };
  asked.length = 0;
  assert.equal((await work(goal, app, asks)).next, undefined);
  assert.deepEqual(asked, []);
  // A way that marks nothing is none.
  const plain = gardenMail();
  assert.equal((await work(goal, plain, models(plain, { way: ["Open the newest invoice", "Choose Message → Forward"] }).asks)).next, undefined);
});

test("the person hears when there are none, and when they cannot be marked", async () => {
  const none = gardenMail(), { asks } = models(none, { way, ...december, kind: /ticket/ }), first = await work(goal, none, asks);
  assert.match((first.next as { step: string }).step, /^None of the entries listed is one of “invoices” from 2026-12-01 to 2026-12-31\. Look for them another way/);
  const next = await alongTheWay(input(first.target, goal, none, [...first.completed, { kind: "press", label: "Refresh", changed: true }]), [], { ...asks, choose: async (state, question, least) => /comes next/.test(question.instructions) ? "step 2" : asks.choose(state, question, least) });
  assert.match((next as { own: { reply: string } }).own.reply, /What should I look for instead\?$/);
  const stiff = gardenMail({ marks: false }), end = await work(goal, stiff, models(stiff, { way, ...december }).asks);
  assert.deepEqual(end.did.slice(-2), ["select", "select"]);
  assert.match((end.next as { own: { reply: string } }).own.reply, /^I could not mark these entries together: “Dana Shore, Invoice 104/);
});

test("a step the person ruled out is left out, and a press that sends asks first", async () => {
  const draft = goal + " and leave it as a draft, don't send it", app = gardenMail(), asked = models(app, { way: [...way, "Press Send"], not: /Send/, ...december });
  const { next, did } = await work(draft, app, asked.asks);
  assert.ok("over" in next! && did.at(-1) === "set", "Send was pressed");
  assert.match((next as { over: string }).over, /Nothing is sent yet\.$/);
  // "Enter the address and send" is two steps. Only a clear no lets the press go without the question.
  for (const [forGood, irreversible] of [[true, true], [undefined, true], [false, false]] as const) {
    const app = gardenMail(), { asks } = models(app, { way: [...way.slice(0, 3), "Enter robin@boats.example in the To field and press Send"], forGood, ...december });
    let pressed: Own | undefined;
    const act = app.act;
    app.act = own => { if (app.now.draft && own.kind === "press") pressed = own; return act(own); };
    assert.ok("over" in (await work(goal.replace("put", "send"), app, asks)).next!);
    assert.deepEqual(pressed, { kind: "press", index: 2, irreversible });
  }
});

test("nothing is sent, deleted, bought or printed that the goal does not ask for", async () => {
  const sends = [...way, "Press Send"];
  for (const [said, wants, sent] of [[goal, /send/, false], [goal + " and send it", /send/, true]] as const) {
    const app = gardenMail(), { asks, asked } = models(app, { way: sends, wants, ...december }), { next, did } = await work(said, app, asks);
    assert.deepEqual([did.at(-1), (next as { over: string }).over.endsWith("Nothing is sent yet.")], sent ? ["press", false] : ["set", true], said);
    // Only the step that does something for good is asked about.
    assert.equal(asked.filter(one => one === "asks to").length, 1);
  }
  // Written as one request, "put them into one email" came out as "Send …" now and then. The person's own words count.
  const history = [{ role: "user" as const, text: "Search my email for the invoices of December" }, { role: "assistant" as const, text: "Worked in com.example.mail.\nDone in this app: set Search" }];
  for (const [words, sent] of [["put them into one email to robin@boats.example", false], ["send them to robin@boats.example in one email", true]] as const) {
    const app = gardenMail(), { asks } = models(app, { way: sends, wants: /send/i, again: true, anew: "Send the invoices of December to robin@boats.example in one email", ...december });
    const { next, did } = await work(history[0]!.text + "\nThe person then said: " + words, app, asks, { history });
    assert.deepEqual([did.at(-1), (next as { over: string }).over.endsWith("Nothing is sent yet.")], sent ? ["press", false] : ["set", true], words);
  }
  // An email that is to stay a draft is one already, and a step to save it is left out unless the person says so.
  for (const [said, ends] of [[" and leave it as a draft", "over"], [" and save it as a draft", "step"]] as const) {
    const app = gardenMail(), { next } = await work(goal + said, app, models(app, { way: [...way, "Choose File → Save as Draft"], ...december }).asks);
    assert.ok(ends in next!, said);
  }
  // Marking them, and a command that opens a box to go on in, do nothing for good, whatever words they have.
  const app = gardenMail(), { asks, asked } = models(app, { way: ["Search for \"invoice\"", "Select the invoices and order confirmations", "Choose Message → Forward", "Choose File → Print…", "Choose File → Send To → Email…"], wants: /^$/, ...december });
  const { next } = await work(goal, app, asks);
  assert.deepEqual([asked.includes("asks to"), (next as { step: string }).step], [false, "Choose File → Print…"]);
});

test("a way that does nothing with what it marked gives way to the other one", async () => {
  const empty = ["Search for \"invoice\"", "Select all the invoices", "Choose File → New Email", "Enter robin@boats.example in the To field"], useful = (way: string[]) => way.some(step => step.includes("Forward"));
  // The script takes the second of two ways for the better one.
  const app = gardenMail(), { did } = await work(goal, app, models(app, { way: [way, empty], useful, ...december }).asks);
  assert.deepEqual([app.now.draft, did.slice(-2)], [{ to: "robin@boats.example", about: [0, 2, 3, 5] }, ["command", "set"]]);
  // Where both do, the better one stands. Where neither does, two others are asked for, once, and without a good one the work goes on look by look.
  const both = gardenMail();
  assert.deepEqual((await work(goal, both, models(both, { way: [empty, way], ...december }).asks)).did.slice(-2), ["command", "set"]);
  for (const [ways, planned] of [[[empty, empty, way, way], ["command", "set"]], [[empty, empty, empty, empty], undefined]] as const) {
    const app = gardenMail(), { asks, prompts } = models(app, { way: ways.map(way => [...way]), useful, ...december }), { did } = await work(goal, app, asks), asked = prompts.filter(prompt => prompt.includes("numbered lines, in English"));
    assert.deepEqual([asked.length, asked.map(prompt => prompt.includes("left behind what was marked"))], [4, [false, false, true, true]]);
    assert.deepEqual(did.slice(-2), planned ?? []);
  }
});

test("what is entered gets its Return with it, where the field has the keyboard and nothing is sent by it", async () => {
  const last = "Enter robin@boats.example in the To field", then = [{ kind: "returnKey", index: 1, irreversible: false }];
  const typing = { actions: ["set", "returnKey"] }, named = { ...typing, more: "being renamed: Return keeps the name" };
  for (const [step, field, forGood, own] of [[last + " and press Return", typing, false, true], [last + " and press Return", typing, true, false], [last + " and press Return", typing, undefined, false], [last + " and press Return", {}, false, false],
    // Without Return an entry goes back to its old name.
    [last, named, true, true]] as const) {
    const app = gardenMail(), { asks } = models(app, { way: [...way.slice(0, 3), step], forGood, ...december }), { controls, act } = app, given: Own[] = [];
    app.controls = () => controls().map(control => control.label === "To" ? { ...control, ...field } as Control : control);
    app.act = own => { given.push(own); return act(own); };
    const { next } = await work(goal, app, asks);
    if (own) assert.deepEqual(given.at(-1), { kind: "set", index: 1, value: "robin@boats.example", people: true, irreversible: false, then });
    else assert.deepEqual(next, { step, last: true });
  }
  // The app entered the text and left the Return out: the step is not done.
  const app = gardenMail(), { asks } = models(app, { way: [...way.slice(0, 3), last + " and press Return"], forGood: false, ...december }), { controls, act } = app;
  app.controls = () => controls().map(control => control.label === "To" ? { ...control, ...typing } as Control : control);
  app.act = own => own.kind === "set" && own.then?.[0]?.kind === "returnKey" ? act(own).slice(0, 1) : act(own);
  const { next } = await work(goal, app, asks);
  assert.match("step" in next! ? next.step : "", /^Enter robin@boats\.example in the To field and press Return Done of it so far: .+ Do what is left of it/);
});

test("a field that comes up a moment later is waited for once", async () => {
  for (const [late, end] of [[1, ["command", "wait", "set"]], [9, ["command", "wait"]]] as const) {
    const app = gardenMail(), { asks } = models(app, { way, ...december });
    let still: number = late;
    const { did, next } = await work(goal, app, { ...asks, fieldFor: async (step, text) => still-- > 0 ? undefined : asks.fieldFor(step, text) });
    assert.deepEqual(did.slice(-end.length), end);
    assert.equal("step" in next!, late > 1);
  }
});

test("for a command that is switched off another way is planned at once, and what came of it is looked at", async () => {
  // Left with that step, the planning model took a command with nearly the same name.
  const off = "It is greyed out.", trying = async (left: string[], whole: boolean) => {
    const app = gardenMail(), { act } = app, { asks, prompts } = models(app, { way: [way, way, left], ...december, whole: steps => steps.at(-1)!.endsWith(left.at(-1)!) ? whole : true });
    app.act = own => own.kind === "command" && own.value === "Message → Forward" ? [{ kind: "press", label: own.value, changed: false, problem: off }] : act(own);
    return { ...await work(goal, app, asks), prompt: prompts.filter(prompt => prompt.includes("does not work here")) };
  };
  const other = await trying(["Choose File → New Email"], true);
  assert.deepEqual(other.did.slice(-2), ["command", "command"]);
  assert.match(other.prompt[0]!, /The step “Choose Message → Forward” does not work here: It is greyed out\./);
  assert.ok("step" in other.next! && other.next.last && other.next.step.startsWith("Look whether the window shows all of the goal done"));
  // One that does not do the job is no other way, and the person hears what did not work.
  assert.deepEqual((await trying(["Choose Message → Flag"], false)).next, { own: { kind: "blocked", reply: "I could not do “Message → Forward” here. " + off + " Tell me another way, or do that step yourself and say “go on”." } });
});

test("entries are marked for a command that works on them, also where the planning model gave no step for it", async () => {
  const app = gardenMail(), short = way.filter(step => !step.startsWith("Select")), { asks } = models(app, { way: short, works: "step 2", ...december });
  assert.deepEqual((await work(goal, app, asks)).did.slice(-3), ["scrollDown", "command", "set"]);
  assert.deepEqual(app.now.draft, { to: "robin@boats.example", about: [0, 2, 3, 5] });
  // A command such as "Mark All as Read" needs no marks, and the job goes on look by look.
  const all = gardenMail();
  assert.equal((await work("Mark all my emails as read", all, models(all, { way: ["Open the inbox", "Choose Message → Flag"] }).asks)).next, undefined);
});

test("a way that stops too early is gone on with once, and the better of two is taken", async () => {
  // One that ends with the marks does nothing with them.
  for (const steps of [3, 2]) {
    const app = gardenMail(), { asks, asked, prompts } = models(app, { way: [way.slice(0, 2), way.slice(0, steps), way.slice(steps)], whole: false, ...december });
    const { next } = await work(goal, app, asks);
    assert.ok("over" in next!);
    assert.equal(app.now.draft?.to, "robin@boats.example");
    assert.equal(asked.filter(one => one === "better").length, 2);
    assert.match(prompts.at(-1)!, /What `completed` lists is done already[\s\S]*Something `goal` asks for can still be left to do/);
  }
  // The planning model's word that such a last step is done does not end the job.
  const files = gardenMail(), one = models(files, { way: [...way.slice(0, 2), "Turn the invoices into one file"], whole: false, ...december });
  assert.deepEqual((await work(goal, files, one.asks)).next, { step: "Turn the invoices into one file", last: false });
});

test("what Bob cannot do by itself is one step for the planning model, and a step that does not work is planned anew once", async () => {
  const app = gardenMail(), steps = [...way.slice(0, 2), "Turn the invoices into one file", "Choose Message → Forward"], { asks } = models(app, { way: [steps, steps, ["Choose Message → Forward"]], ...december });
  const first = await work(goal, app, asks), at = (completed: Interaction["completed"]) => input(first.target, goal, app, completed);
  assert.deepEqual(first.next, { step: "Turn the invoices into one file", last: false });
  // What was done of it is told, or the planning model does its first half again.
  const half = [...first.completed, { kind: "press" as const, label: "Combine", changed: true }];
  const told = await alongTheWay(at(half), [], { ...asks, choose: async (state, question, least) => /comes next/.test(question.instructions) ? "step 3" : asks.choose(state, question, least) });
  assert.match((told as { step: string }).step, /^Turn the invoices into one file Done of it so far: press “Combine”\. Do what is left of it, or return done\.$/);
  assert.equal(await stepOver(at(half), [], asks, "Turn the invoices into one file", "There is no such command."), true);
  assert.deepEqual(await alongTheWay(at(half), [], asks), { own: { kind: "command", value: "Message → Forward", irreversible: false } });
  // One that leaves out what is to be done is no other way: for a new folder that could not be made, the model took a zip.
  const files = gardenMail(), zip = models(files, { way: [steps, steps, ["Choose Message → Flag"]], ...december, whole: way => !way.at(-1)!.includes("Flag") }), stopped = await work(goal, files, zip.asks);
  assert.equal(await stepOver(input(stopped.target, goal, files, stopped.completed), [], zip.asks, "Turn the invoices into one file", "There is no such command."), false);
  // There is no third way.
  assert.equal(await stepOver(at(half), [], asks, "Choose Message → Forward", "It is greyed out."), false);
  assert.equal(await stepOver(input("com.example.other", goal, app, []), [], asks, "Anything"), false);
});
