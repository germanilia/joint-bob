import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarRequest, dayComesFirst, dayIn, daysAround, namesTime, withoutDay, withoutPeriod, periodIn, periodOf } from "../src/bob-master/calendar.js";
import { masterSettingsSchema, resolveMasterRequest, type MacState, type Step } from "../src/bob-master/core.js";
import type { AskJev } from "../src/bob-master/driver.js";

// A Friday, in a week that began on Sunday the 20th.
const now = new Date(2026, 11, 25, 9);
const told = (period?: { view: string; date: string }) => period && period.view + " " + period.date;

test("a day, a week or a month is read from the words for it", () => {
  for (const [words, period] of [
    ["next week", "week 2027-01-01"], ["the week of the 17th", "week 2027-01-17"], ["next week, starting the 28th", "week 2026-12-28"],
    ["the week of the twenty-ninth of January", "week 2027-01-29"], ["the week that starts the 8th in February", "week 2027-02-08"],
    ["the week after next", "week 2027-01-08"], ["in two weeks", "week 2027-01-08"], ["a week from now", "week 2027-01-01"], ["last week", "week 2026-12-18"],
    ["tomorrow", "day 2026-12-26"], ["the day after tomorrow", "day 2026-12-27"], ["three days ago", "day 2026-12-22"],
    ["Wednesday", "day 2026-12-30"], ["this Wednesday", "day 2026-12-23"], ["last Wednesday", "day 2026-12-23"], ["Wednesday of next week", "day 2026-12-30"], ["Friday", "day 2026-12-25"],
    ["Wednesday the 30th", "day 2026-12-30"], ["the 23rd", "day 2026-12-23"], ["the 13th", "day 2027-01-13"], ["the 31st", "day 2026-12-31"],
    ["January 3rd 2027", "day 2027-01-03"], ["3 January", "day 2027-01-03"], ["November 10", "day 2026-11-10"], ["August 15", "day 2027-08-15"],
    ["January", "month 2027-01-01"], ["next month", "month 2027-01-01"], ["last December", "month 2025-12-01"],
  ]) assert.equal(told(periodOf(words, 1, now)), period, words);
  // Half a date, no date, two days, and more than a date.
  for (const words of ["the week of", "the 45th", "31 February", "two weeks", "next year", "tomorrow to Thursday", "next week's weather", "the second meeting", "Wednesday the 3rd"]) {
    assert.equal(periodOf(words, 1, now), undefined, words);
  }
  // Where the week begins on Monday, Sunday is its last day.
  assert.deepEqual([1, 2].map(first => told(periodOf("Sunday next week", first, now))), ["day 2026-12-27", "day 2027-01-03"]);
});

test("a request to see a part of the calendar holds nothing else", () => {
  const read = (words: string) => calendarRequest(words, ["paper planner"], 1, now);
  for (const [words, period, about, asks] of [
    ["show me what we have booked next week", "week 2027-01-01", true, false], ["show the meetings we have tomorrow", "day 2026-12-26", true, false],
    ["go to the week of the 17th", "week 2027-01-17", false, false], ["display in Paper Planner the week from the 17th", "week 2027-01-17", false, false],
    ["what do I have tomorrow", "day 2026-12-26", true, true], ["am I free tomorrow", "day 2026-12-26", true, true],
    ["what meetings do I have in two weeks", "week 2027-01-08", true, true], ["how does my week look", "week 2026-12-25", true, true], ["take me to next month", "month 2027-01-01", false, false],
    ["this is the wrong month and show what we have in February", "month 2027-02-01", true, false], ["No, that's the wrong week and go to January 5th", "day 2027-01-05", false, false],
    ["what's my next meeting", "day 2026-12-25", true, true], ["when is the first call tomorrow", "day 2026-12-26", true, true], ["how many meetings do we have on Monday", "day 2026-12-28", true, true],
    ["what time is my last meeting on Sunday", "day 2026-12-27", true, true],
  ] as const) {
    const found = read(words);
    assert.deepEqual([told(found?.period), found?.about, found?.asks], [period, about, asks], words);
  }
  assert.deepEqual(["open the 3rd", "go to January 3rd"].map(words => read(words)?.bare), [true, false]);
  for (const words of ["show me next week's weather", "what time is it today", "show me today's news", "accept the meeting I have on Wednesday", "create a meeting tomorrow",
    "remind me tomorrow", "find flights next week", "show me the calendar", "go to the week of", "open my next meeting", "open the first meeting tomorrow", "when is the next train"]) assert.equal(read(words), undefined, words);
});

test("the day a longer request is about is the first one it names", () => {
  for (const [words, period] of [
    ["accept the meeting I have on Wednesday and leave no note", "day 2026-12-30"], ["cancel the appointment next week on Monday", "day 2026-12-28"],
    ["move my meeting tomorrow to Thursday", "day 2026-12-26"], ["open the invite from Mira for January 5th", "day 2027-01-05"],
    ["accept the meeting on Wednesday with no comment", "day 2026-12-30"], ["I have a meeting on the 6th. No, the 13th. Accept it", undefined], ["accept the one on Monday, sorry, on Tuesday", undefined],
    ["accept the second meeting", undefined], ["you may accept it", undefined], ["delete the first event", undefined],
  ]) assert.equal(told(periodIn(words!, 1, now)), period, words);
});

const settings = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "fixture" }, decision: { provider: "jev" }, allowAllApps: true });
const outlook = { id: "com.microsoft.Outlook", name: "Microsoft Outlook", active: false }, apple = { id: "com.apple.iCal", name: "Calendar", active: false };
const editor = { id: "com.apple.TextEdit", name: "TextEdit", active: true };
const own = [{ key: "calendar-app" as const, value: "Microsoft Outlook" }];
// Jev that finds nothing, except for what a test gives it.
const jev = (answers: Record<string, number | string> = {}): AskJev => async (_state, questions) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
  const answer = Object.entries(answers).find(([part]) => id.includes(part))?.[1];
  return [id, question.type === "noul" ? { noul: typeof answer === "number" ? answer : 0 }
    : { choice: typeof answer === "string" ? answer : "none" in question.criteria ? "none" : "think", confidence: 0.95, probabilities: {} }];
}));
async function ask(words: string, mac: MacState = {}, plan?: () => Promise<unknown>) {
  const apps = [outlook, apple, editor].map(app => ({ ...app, active: app.name === (mac.front ?? "TextEdit") }));
  return resolveMasterRequest(words, settings, [], { jev: jev(), rank: async () => undefined, plan: (plan ?? (() => assert.fail("asked the planning model for “" + words + "”"))) as never },
    undefined, undefined, apps, apps.find(app => app.active)?.id, undefined, undefined, [], undefined, undefined,
    { front: "TextEdit", weekStart: 1, have: [{ name: outlook.name, id: outlook.id }], ...mac });
}
const shown = (steps?: Step[]) => steps?.map(step => step.kind === "calendar" ? [step.target, step.view, step.value].join(" ") : step.kind === "browser" ? step.target : step.kind + " " + step.target);

test("the calendar turns to the day by the commands of the app the person uses", async () => {
  const day = periodOf("the 17th")!.date, week = periodOf("next week")!.date;
  const plan = await ask("go to the week of the 17th in my calendar", { preferences: own });
  assert.deepEqual(shown(plan.steps), ["com.microsoft.Outlook week " + day]);
  assert.deepEqual(plan.steps![0].kind === "calendar" && [plan.steps![0].calendar.show, plan.steps![0].calendar.next], [["View → Go To → Calendar"], ["View → Next"]]);
  assert.deepEqual(shown((await ask("Yeah, can you show us the meetings we have next week", { preferences: own })).steps), ["com.microsoft.Outlook week " + week]);
  // Named, in front, or the one every Mac has.
  assert.deepEqual(shown((await ask("show me next week in Outlook")).steps), ["com.microsoft.Outlook week " + week]);
  assert.deepEqual(shown((await ask("go to next week", { front: "Calendar" })).steps), ["com.apple.iCal week " + week]);
  assert.deepEqual(shown((await ask("show me my schedule for next week")).steps), ["com.apple.iCal week " + week]);
  // A question also gets an answer from what is there.
  assert.deepEqual(shown((await ask("what do I have tomorrow", { preferences: own })).steps), ["com.microsoft.Outlook day " + periodOf("tomorrow")!.date, "operate com.microsoft.Outlook"]);
});

test("a calendar in the browser opens at the day by its address", async () => {
  const [year, month, day] = periodOf("tomorrow")!.date.split("-");
  const plan = await ask("show me tomorrow in Google Calendar", { browser: "com.apple.Safari" });
  assert.deepEqual(shown(plan.steps), [`https://calendar.google.com/calendar/u/0/r/day/${year}/${month}/${day}`]);
});

test("words that need no calendar, and a Mac app that cannot turn one, go on as before", async () => {
  // "Go to next week" with no calendar in front, and an app that does not say when a week begins.
  for (const [words, mac] of [["go to next week", {}], ["show me my schedule for next week", { weekStart: undefined }]] as const) {
    assert.equal((await ask(words, mac, async () => ({ reply: "Okay." }))).steps?.some(step => step.kind === "calendar") ?? false, false, words);
  }
});

test("an event on a day is looked for with that day in view", async () => {
  const goal = "accept the meeting I have on Wednesday with a short note";
  const work = async () => ({ steps: [{ kind: "operate", target: outlook.id, goal }] });
  assert.deepEqual(shown((await ask(goal, { preferences: own, front: "Microsoft Outlook" }, work)).steps), ["com.microsoft.Outlook day " + periodOf("Wednesday")!.date, "operate com.microsoft.Outlook"]);
  // A question about a part of a day, and one that names no day.
  for (const [asked, day] of [["am I free on Thursday afternoon", "Thursday"], ["do I have anything after five on Sunday", "Sunday"], ["what's my next meeting", "today"]]) {
    const plan = await ask(asked, { preferences: own, front: "Microsoft Outlook" }, async () => ({ steps: [{ kind: "operate", target: outlook.id, goal: asked }] }));
    assert.deepEqual(shown(plan.steps), ["com.microsoft.Outlook day " + periodOf(day)!.date, "operate com.microsoft.Outlook"], asked);
  }
  // Mail and new events are no events of the calendar yet.
  const mail = "reply to the email about the meeting on Wednesday";
  const reply = async () => ({ steps: [{ kind: "operate", target: outlook.id, goal: mail }] });
  assert.deepEqual(shown((await ask(mail, { preferences: own, front: "Microsoft Outlook" }, reply)).steps), ["operate com.microsoft.Outlook"]);
  const from = "do I have anything from Dana since Monday";
  assert.deepEqual(shown((await ask(from, { preferences: own, front: "Microsoft Outlook" }, async () => ({ steps: [{ kind: "operate", target: outlook.id, goal: from }] }))).steps), ["operate com.microsoft.Outlook"]);
});

test("the planning model gives no calendar step of its own", async () => {
  const step = { kind: "calendar", target: apple.id, value: "2027-01-03", view: "day", calendar: { today: ["View → Today"], next: ["View → Next"], previous: ["View → Previous"], day: ["View → Day"], week: ["View → Week"], month: ["View → Month"] } };
  const answer = await ask("turn the pages of the planner", {}, async () => ({ steps: [step] })).catch((error: Error) => ({ steps: undefined, reply: error.message }));
  assert.equal(answer.steps?.some(found => found.kind === "calendar") ?? false, false);
});

test("a correction takes back what it corrects, and praise before a request is no part of it", async () => {
  const front = { preferences: own, front: "Microsoft Outlook" };
  const week = "com.microsoft.Outlook week " + periodOf("the week of the 17th")!.date;
  for (const words of ["Nice. I want you to decline. No, take me to the week of the 17th", "Oh, sorry, show me the week of the 17th", ".Okay, so in my schedule, can you open the week of the 17th", "Great. Now can you bring up the week of the 17th"]) {
    assert.deepEqual(shown((await ask(words, front)).steps), [week], words);
  }
  // Words that lean on the ones before them keep both, and a model reads them.
  const read: string[] = [];
  await ask("Send it to Dana. No, send it to Mira", front, async () => { read.push("asked"); return { reply: "Okay." }; });
  assert.deepEqual(read, ["asked"]);
});

test("the day an entry of a list shows is read in the forms apps write it in", () => {
  // A Friday, the 25th of December.
  for (const [text, day] of [
    ["Dana, Invoice 104, 14/12/2026", "2026-12-14"], ["Dana, Invoice 104, 03/12/2026, 10:15", "2026-12-03"], ["Invoice 104 · 14.12.26", "2026-12-14"], ["2026-12-09, notes", "2026-12-09"],
    ["Dana, Invoice 104, Dec 9", "2026-12-09"], ["Dana, 9 December 2025, Invoice", "2025-12-09"], ["Mon, 21 Dec", "2026-12-21"],
    // Without its year it is the last one that was: nobody has mail of the days to come.
    ["Dana, 28 December, Invoice", "2025-12-28"], ["Dana, Jan 3, Invoice", "2026-01-03"],
    ["Dana, Yesterday, Invoice", "2026-12-24"], ["Dana, Wednesday, Invoice", "2026-12-23"], ["Dana, Friday, Invoice", "2026-12-25"], ["Dana, 09:12, Invoice", "2026-12-25"],
    // The date that stands by itself counts, and not the one a subject speaks of.
    ["Dana, Your trip on 03/01/2027 is booked, 14/12/2026", "2026-12-14"], ["Dana, The boats of 2 May, Yesterday", "2026-12-24"],
  ] as const) assert.equal(dayIn(text, true, now), day, text);
  for (const text of ["Dana, Invoice 104", "Order 12-345-678", "31/02/2026", "Version 2.10.4", "Friday market"]) assert.equal(dayIn(text, true, now), undefined, text);
  assert.equal(dayIn("Dana, 03/12/2026", false, now), "2026-03-12");
  // Outlook puts more spaces before it. Read as none, an email of today had the day of its subject, or no day at all.
  assert.equal(dayIn("     Robin Ashe, Invoice of 12/10/2026,     15:58, Folder: Trips,   Has files", true, now), "2026-12-25");
  assert.equal(dayIn(" Unread,    Garden Shop, Invoice of 12/10/2026,     24/12/2026, Thank you", true, now), "2026-12-24");
  // What an entry is can be told without its day.
  for (const [text, rest] of [["Invoice Boat Yard.txt · 19 Oct 2026 at 9:05 · 61 bytes", "Invoice Boat Yard.txt · 61 bytes"], ["Dana, Invoice 104, 14/12/2026, 10:15", "Dana, Invoice 104"], ["Dana, Yesterday, The boats of 2 May", "Dana, The boats of 2 May"], ["Harbour plan", "Harbour plan"]] as const)
    assert.equal(withoutDay(text), rest);
  // Another date of the list says which number is the day, and else this Mac does.
  assert.deepEqual([dayComesFirst(["03/12/2026", "14/12/2026"], false), dayComesFirst(["03/12/2026", "12/14/2026"], true), dayComesFirst(["03/12/2026"], false), dayComesFirst(["03/12/2026"])], [true, false, false, true]);
});

test("a model is told the days a request can mean, and does not reckon them out", () => {
  const { today, yesterday, "this month": month, "last month": before, "last fourteen days": days } = daysAround(new Date(2027, 0, 3, 9));
  assert.deepEqual([today, yesterday, month, before], ["Sunday 2027-01-03", "2027-01-02", "2027-01-01 to 2027-01-31", "2026-12-01 to 2026-12-31"]);
  assert.match(days, /^Sunday 2027-01-03, Saturday 2027-01-02, Friday 2027-01-01, Thursday 2026-12-31,/);
  assert.equal(days.split(", ").length, 14);
});

test("what a request is about is told without the days it gives", () => {
  for (const [what, rest] of [["invoices", "invoices"], ["invoices from October", "invoices"], ["October's invoices", "invoices"], ["October 2026 invoices", "invoices"], ["receipts from October to December", "receipts"], ["invoices sent in September 2026", "invoices"],
    ["invoices from the 16th of December", "invoices"], ["emails from Dana from last month", "emails from Dana"], ["receipts of the third quarter", "receipts"], ["bills for the last seven days", "bills"], ["notes for Monday", "notes"],
    ["emails from Dana last week", "emails from Dana"], ["photos yesterday", "photos"], ["receipts between the first and the tenth of October", "receipts"], ["bills from the sixteenth of December", "bills"], ["letters from Ann from two days ago", "letters from Ann"],
    ["statements from the summer of 2025", "statements"], ["invoices from 12/10", "invoices"], ["invoices from 2026-10-12", "invoices"], ["reminders sent on Friday", "reminders"], ["emails about October invoices", "emails about invoices"], ["songs about May Hale", "songs about May Hale"],
    ["emails from Dana", "emails from Dana"], ["letters from May Hale", "letters from May Hale"], ["contacts from the fair", "contacts from the fair"], ["songs about the sea", "songs about the sea"]] as const) assert.equal(withoutPeriod(what), rest);
});

test("a request that names a time is told from one that does not", () => {
  for (const text of ["Search my email for invoices from October", "find the photos of last weekend", "receipts from 12/10", "what came on Friday", "bills since 2024"]) assert.ok(namesTime(text), text);
  for (const text of ["Search my email for invoices", "find the photos of the harbour", "put these two into one email", "invoice 104"]) assert.ok(!namesTime(text), text);
});
