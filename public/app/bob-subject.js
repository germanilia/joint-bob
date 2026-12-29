// What the person asks Bob about: one item of a page, such as an alert on a project's Control panel. It is named over his
// message box and goes with every message, until the person takes it away, asks about another one or opens another page.
import { currentScreen } from "./current-screen.js";
import { elements } from "./elements.js";
import { openBobChat } from "./spotlight.js";

const QUESTION = "What is this, and what should I do about it?";
const chip = document.createElement("div"), name = document.createElement("button"), remove = document.createElement("button");
chip.className = "bob-about";
chip.dataset.testid = "bob-about";
chip.hidden = true;
Object.assign(name, { type: "button", dir: "auto", title: "Back to it" });
name.dataset.testid = "bob-about-open";
Object.assign(remove, { type: "button", textContent: "✕", title: "Do not ask about this any more" });
remove.setAttribute("aria-label", remove.title);
remove.dataset.testid = "bob-about-remove";
chip.append(name, remove);
elements.controlChatAttachments.before(chip);

let subject = null, screen = "";
/** What goes with a message to Bob now, or null. */
export const bobSubject = () => subject;

function choose(next) {
  subject = next;
  chip.hidden = !subject;
  name.textContent = subject ? `About ${subject.title}` : "";
}

/**
 * Opens Bob's chat about an item: its `title`, the `projectId` it belongs to, what the page knows about it as `data` (JSON), the
 * ids of the accounts in Secrets that reach it, and `open()`, which goes back to its page. `tune` is what of it the page changes the way the person says, as
 * `{ label, run(words) }`, or null. A question is in the box, to be sent or typed over; what they had typed before stays. With an
 * `order`, which is what a button of the page says is to be done, Bob begins at once (control-chat.js).
 */
export function askBobAbout({ order = "", ...next }) {
  const input = elements.controlChatInput, typed = input.value === QUESTION ? "" : input.value;
  openBobChat(typed || (order ? "" : QUESTION));
  if (!typed) input.select();
  screen = currentScreen().text;
  choose(next);
  window.dispatchEvent(new CustomEvent("bob-subject-chosen", { detail: next }));
  if (order) window.dispatchEvent(new CustomEvent("bob-order", { detail: { order, about: next } }));
}

name.addEventListener("click", () => subject.open());
remove.addEventListener("click", () => {
  choose(null);
  elements.controlChatInput.focus();
});
// Another page is about something else. The page that says it changed has not always got its new title yet.
for (const event of ["app-view-changed", "control-view-changed", "bob-chat-opened", "aws-costs-page"]) window.addEventListener(event, () => setTimeout(() => { if (subject && currentScreen().text !== screen) choose(null); }));
