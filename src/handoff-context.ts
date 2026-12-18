import { isScheduledPromptText } from "./scheduled-prompt.js";
import type { ChatMessage } from "./types.js";

const HANDOFF_MESSAGE_LIMIT = 30;
const HANDOFF_CHARACTER_LIMIT = 8000;
const HANDOFF_CLOSING = "Continue the work seamlessly. The user's next message follows.";

export function buildHandoffContext(transcript: ChatMessage[], sourcePath?: string): string {
  // A long tool run can push the automation request entirely out of the tail.
  // Keep that turn intact, including the boundary around untrusted webhook data.
  let lastUser = transcript.length - 1;
  while (lastUser >= 0) {
    const message = transcript[lastUser];
    if (message.role === "user" && !/^A service (?:update|restart) interrupted this turn[. ]/.test(message.text)) break;
    lastUser--;
  }
  const request = transcript[lastUser]?.text;
  const automation = request && (isScheduledPromptText(request) || /(?:^|\n\n)\[Joint Bob webhook: /.test(request));
  const recent = automation ? transcript.slice(lastUser + 1).slice(-HANDOFF_MESSAGE_LIMIT) : transcript.slice(-HANDOFF_MESSAGE_LIMIT);
  const fullText = recent.map((message) => `${message.role}: ${message.text}`).join("\n\n");
  const joined = fullText.slice(-HANDOFF_CHARACTER_LIMIT);
  const notice: string[] = [];
  const count = automation ? transcript.length - lastUser - 1 : transcript.length;
  if (recent.length < count) notice.push(`This conversation was truncated to the last ${recent.length} of ${count} messages.`);
  if (joined.length < fullText.length) notice.push(`The included messages were also truncated to the last ${HANDOFF_CHARACTER_LIMIT.toLocaleString("en-US")} characters.`);
  if (notice.length && sourcePath) notice.push(`Earlier messages are available at ${sourcePath.replace(/^[^:]+:(?=\/)/, "")}. Read that transcript if more context is needed.`);
  return [
    "Context handoff: you are continuing a conversation that was previously handled by another coding agent in this same project.",
    ...notice,
    ...(automation ? ["Original automation request for this turn (continue unfinished work only, check for completed side effects first):", request, ""] : []),
    "Recent transcript between the user and the previous agent:",
    "",
    joined,
    "",
    HANDOFF_CLOSING,
    "---",
    "",
  ].join("\n");
}

const HANDOFF_ENVELOPE_PREFIX = "Context handoff:";

export function stripHandoffEnvelope(text: string): string {
  const start = text.startsWith(HANDOFF_ENVELOPE_PREFIX) ? 0 : text.indexOf(`\n${HANDOFF_ENVELOPE_PREFIX}`);
  if (start === -1) return text;
  // Instructions and payloads can themselves contain Markdown rules.
  const closing = text.lastIndexOf(HANDOFF_CLOSING + "\n---\n");
  const separator = text.indexOf("\n---\n", Math.max(start, closing));
  return separator === -1 ? text : text.slice(separator + "\n---\n".length);
}
