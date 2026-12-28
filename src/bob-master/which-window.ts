// Which window of an app a request is done in. A small window can stand in front of the one the work is in, such as Outlook's reminders: Bob looked for invoices in the
// list of the reminders and gave up. The question takes a quarter of a second and runs beside the decision itself, so a request about the window in front is no slower.
import type { AskJev } from "./driver.js";
import type { JevQuestion } from "./driver-questions.js";
import type { Interaction } from "./interaction.js";
import { afterJob } from "./way.js";

const behind = "Another window → ";
const othersOf = ({ controls }: Interaction) => controls.flatMap(({ role, label, actions, more = "" }, index) => role === "AXWindow" && label.startsWith(behind) && actions.includes("raise") ? [{ index, title: label.slice(behind.length), holds: more }] : []);

// What the app asks in front has to be answered first, a new email opens in a window of its own, and the window Bob opened or worked in for this very request is the
// right one.
export const canBeElsewhere = (input: Interaction) => !input.box && !input.mail && !input.before?.length && !input.asked && !input.completed.length && othersOf(input).length > 0;

const whichWindow = (front: string, others: string[], after: boolean): JevQuestion => ({ type: "choice",
  instructions: "A person asked an assistant for `goal`. The app `app` has several windows open. `front` is what the one in front holds, and `others` is what the others hold. In which window does the assistant do this? " +
    "The person works in the one in front, so what does not say otherwise, such as \"make it bold\", is about that one." +
    (after ? " The assistant did `earlier` for the person right before, as `before` says, and `goal` is what the person said then." : ""),
  criteria: { front: "The window in front, “" + front + "”: it holds what `goal` is about, or `goal` goes on with what is there, or it is a main window of the app that can go there, as one with a calendar that has buttons for the mail and the contacts.",
    ...Object.fromEntries(others.map((title, at) => ["window " + (at + 1), "The window “" + title + "”: `goal` is about what `others` says is in there and not in the one in front, or the one in front is only a side window that has nothing to do with `goal`, such as reminders, settings, a small player, " +
      "an import box or a box for finding words, and this is the main one."])) },
});

// The other window the request is about, by its place in the list. Of 197 made-up requests with two to four windows 188 were right, and 180 as long as the model knew the
// others by their titles alone: "close the search" stayed in the email in front of the window with the search. Of 124 things said after a job 117 were right with the job
// apart from the words, and 84 as one request with it: "copy Dana on it" brought the list of the mail in front of the email it was about.
export async function otherWindow(input: Interaction, ask: AskJev) {
  const others = othersOf(input), front = input.controls.find(({ role, label }) => role === "AXWindow" && !label.startsWith(behind))?.label ?? "";
  const holds = input.controls.filter(({ role }) => !/^AX(?:Window|Menu)/.test(role)).map(({ label }) => label.replace(/\s+/g, " ").trim().slice(0, 60));
  const said = afterJob(input), after = said?.joined ? { earlier: said.earlier, before: said.before, goal: said.words } : undefined;
  const state = { ...after ?? { goal: input.goal }, app: input.appName ?? input.target, front: [...new Set(holds)].slice(0, 60), others: Object.fromEntries(others.map(({ holds }, at) => ["window " + (at + 1), holds])) };
  const { which } = await ask(JSON.stringify(state), { which: whichWindow(front, others.map(({ title }) => title), after !== undefined) });
  if (!which || !("choice" in which)) return;
  const likely = others.map(({ index }, at) => ({ index, sure: which.probabilities["window " + (at + 1)] ?? 0 })).sort((a, b) => b.sure - a.sure)[0]!;
  return likely.sure >= 0.22 ? likely.index : undefined;
}
