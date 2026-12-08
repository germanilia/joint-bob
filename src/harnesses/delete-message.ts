import type { ChatMessage } from "../types.js";
import type { HarnessSession } from "./runtime.js";

export interface HarnessMessageFallbackMatch {
  role: "user" | "assistant" | "toolResult" | "error";
  text: string;
  occurrenceFromEnd?: number;
}

export interface HarnessDeleteMessageOptions {
  sessionId: string;
  sessionPath: string;
  messageId?: string;
  match?: HarnessMessageFallbackMatch;
  live?: HarnessSession;
}

export interface HarnessDeleteMessageResult {
  file: string;
  contents: string;
  removedCount: number;
}

export type HarnessDeleteMessage = (options: HarnessDeleteMessageOptions) => HarnessDeleteMessageResult;

export class HarnessDeleteMessageError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Matches a live-streamed message that has not yet been stamped with its persisted ID. */
export function findFallbackMessageId(messages: readonly Pick<ChatMessage, "id" | "role" | "text">[], match: HarnessMessageFallbackMatch): string | undefined {
  const skip = match.occurrenceFromEnd ?? 0;
  const targetText = match.text.trim();
  let seen = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate.role !== match.role) continue;
    if (candidate.text !== match.text && candidate.text.trim() !== targetText) continue;
    if (seen === skip) return candidate.id;
    seen += 1;
  }
  return undefined;
}
