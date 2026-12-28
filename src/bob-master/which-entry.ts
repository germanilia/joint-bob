// Which entry of a list the words mean. "Open the email from …" took the planning model three seconds, and its first move was a click on the search field, with that email at the top of
// the list. Both questions together take a fifth of a second.
import type { AskJev } from "./driver.js";
import type { JevQuestion } from "./driver-questions.js";
import type { Interaction } from "./interaction.js";
import type { Check } from "./providers.js";

const opening = /\b(?:open|show|read|view|pull up|bring up|go (?:in)?to|click|press|tap|play|pick|choose|select)\b/i;
// The name of a file, as the entry of an attached one says it: "Plan.docx, 30 KB".
export const fileName = /\.\w{2,5}(?:,? +[\d.,]+ ?(?:[KMG]B|bytes))?$/i;
// The more entries, the longer Jev takes.
const mostEntries = 40;

const whichEntry = (count: number): JevQuestion => ({ type: "choice",
  instructions: "A person asked an assistant for `goal`. The assistant works in `app`, and `entries` is a list that its window shows, from the top down. The newest message of a mailbox or a chat " +
    "stands at the top. Which entry does the assistant open or choose first for this?",
  criteria: { ...Object.fromEntries(Array.from({ length: count }, (_, at) => ["entry " + (at + 1), "`goal` is about entry " + (at + 1) + " and starts with it: its name, its sender, its subject, " +
    "its kind or its place in the list fits the words of `goal`. Where several fit alike, it is the first of them."])),
    none: "No single entry of `entries` is what `goal` names. It names something that is not in the list, several entries at once, something new, another part of the app such as a folder, a calendar, " +
      "the settings, a search, or something inside a message or a file, such as a link, or a file attached to it that is no entry of `entries` itself." },
});

const oneEntry: JevQuestion = { type: "noul",
  instructions: "A person asked an assistant for `goal`. `entries` is a list that a window of `app` shows. Is `goal` about one single entry of such a list, so that this one has to be opened, shown, " +
    "read, played or chosen for it?",
  criteria: {
    true: "`goal` names one message, chat, note, file, folder, song or the like: by who it is from, what it is about, its kind or its place in the list. What is to be done with it afterwards does " +
      "not matter. A file attached to the message that is open counts as one too, when `entries` lists that file itself.",
    false: "`goal` asks for several or for all of a kind, such as the unread messages, those with attachments or all the photos. Or for the next one or the one before, a whole album or a day. Or for " +
      "something new, a view, a list or another part of the app. Or for what is in a message or a file, such as a picture or a link, or attached to it without being an entry of `entries` itself.",
  },
};

// The same about the files attached to a message.
const oneFile: JevQuestion = { type: "noul",
  instructions: "A person asked an assistant for `goal`. A window of `app` shows the message `open`, and `entries` are the files attached to it. Is `goal` to open one of these files, and nothing else?",
  criteria: {
    true: "`goal` is about the file, the document or the picture attached to the message in view, by its kind, its name or its place. It names no message, or it names the one that is `open`.",
    false: "`goal` names another message than `open`, by who it is from or what it is about, so that this one comes first. Or it is about a message itself, about all of the files, or about a link.",
  },
};

// The entry in view to open first, by its place among the controls. All of 85 made-up requests in five apps came out right: 51 about one of the entries, one of them said wrong and one in
// Hebrew, and 34 about something else. Asked with one question only, 9 of those 34 got an entry. Words about something attached are asked about the attached files alone: among the messages
// Jev took one that has files. Of 54 such requests none got a wrong file at 0.8, and 3 that name one went to the planning model.
export async function entryMeant(words: string, { controls, appName, target }: Interaction, ask: AskJev) {
  if (!opening.test(words)) return;
  const offering = (action: "press" | "select") => controls.flatMap(({ role, actions, state }, index) => role === "AXRow" && (actions.includes(action) || state === "selected") ? [index] : []);
  const opened = offering("press"), all = opened.some(index => controls[index]!.actions.includes("press")) ? opened : offering("select");
  const attached = /\battach/i.test(words), rows = (attached ? all.filter(index => fileName.test(controls[index]!.label)) : all).slice(0, mostEntries);
  if (!rows.length) return;
  const entries = rows.map((index, at) => (at + 1) + ". " + [controls[index]!.label, controls[index]!.more].filter(Boolean).join(", ").replace(/\s+/g, " ").trim().slice(0, 200));
  // The message is the one that is marked in the list, or it has a window to itself.
  const open = controls.find(({ role, state }) => role === "AXRow" && state === "selected") ?? controls.find(({ role, actions }) => role === "AXWindow" && !actions.length);
  const { which, one } = await ask(JSON.stringify({ goal: words, app: appName ?? target, entries, ...attached ? { open: open?.label.slice(0, 200) } : {} }), { which: whichEntry(rows.length), one: attached ? oneFile : oneEntry });
  if (!which || !("choice" in which) || which.choice === "none" || which.probabilities[which.choice]! < 0.6 || !one || !("noul" in one) || one.noul < (attached ? 0.8 : 0.5)) return;
  return rows[Number(which.choice.slice("entry ".length)) - 1]!;
}

// Whether the entry that was pressed is all the words ask for. Asked twice, 34 of 35 made-up requests with their entry got 0.78 or more, and 44 that want more, something inside the entry or
// another one 0.71 or less.
export const nothingElse: Check = {
  instructions: "A person asked an assistant for `goal`. The assistant opened `entry` in a list of `app`, and the window shows it now. Is there nothing left of `goal` to do?",
  criteria: {
    true: "`goal` only asks for one thing: to open, show, view or bring up a message, a conversation, a file or another entry, or to go to it. `entry` is one that fits its words.",
    false: "`goal` asks for something else as well, such as an answer, a reply, a change, another entry or a second step. Or for something inside that entry, such as an attached file, a picture " +
      "or a link. Or `entry` is not the one that `goal` names.",
  },
};

// What to ask that about: one press since the person's words, after which the window shows more than its list in another state. Or it goes by the name of the file that was pressed:
// that one opened in an app of its own.
export function entryOpened(words: string, { completed, controls, asked, appName, target }: Interaction) {
  const last = completed.at(-1);
  if (completed.length !== (asked?.after ?? 0) + 1 || last?.kind !== "press" || !opening.test(words)) return;
  const file = last.label.replace(fileName, ""), named = file !== last.label && controls.some(({ role, label, actions }) => role === "AXWindow" && !actions.length && label.includes(file));
  if (!named && !controls.some(({ role, label }) => !["AXRow", "AXCell", "AXTable", "AXOutline"].includes(role) && last.appeared?.includes(label))) return;
  return JSON.stringify({ goal: words, app: appName ?? target, entry: last.label.replace(/\s+/g, " ").trim().slice(0, 200) });
}
