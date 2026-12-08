import path from "node:path";
import { findFallbackMessageId, HarnessDeleteMessageError, type HarnessDeleteMessageOptions, type HarnessDeleteMessageResult } from "../delete-message.js";
import { jsonl, transcript, type ForkEntry } from "../fork-history.js";
import { antigravitySessionFilePath } from "./storage.js";

function indexAntigravityMessages(sessionId: string, records: ForkEntry[]) {
  const indexed: Array<{ id: string; lineIndex: number; role: string; text: string }> = [];
  for (let index = 1; index < records.length; index += 1) {
    const record = records[index];
    if (record.type === "message" && (record.role === "user" || record.role === "assistant") && typeof record.text === "string") {
      indexed.push({ id: `${sessionId}:${index}`, lineIndex: index, role: record.role, text: record.text });
    } else if (record.type === "tool" && typeof record.text === "string") {
      indexed.push({ id: `${sessionId}:${index}`, lineIndex: index, role: "toolResult", text: record.text });
    }
  }
  return indexed;
}

export function deleteAntigravityMessage(options: HarnessDeleteMessageOptions): HarnessDeleteMessageResult {
  const filePath = path.resolve(options.sessionPath.replace(/^antigravity:/, ""));
  if (filePath !== path.resolve(antigravitySessionFilePath(options.sessionId))) {
    throw new HarnessDeleteMessageError(409, "Google Antigravity transcript is outside its alias root");
  }
  let records: ForkEntry[];
  try { records = transcript(filePath); }
  catch (error) { throw new HarnessDeleteMessageError(409, error instanceof Error ? error.message : "Conversation transcript is incomplete or invalid"); }
  const header = records[0];
  if (header?.type !== "joint-bob-antigravity" || header.version !== 1 || header.id !== options.sessionId) {
    throw new HarnessDeleteMessageError(409, "Invalid Google Antigravity transcript header");
  }

  const indexed = indexAntigravityMessages(options.sessionId, records);
  const targetId = options.messageId ?? (options.match ? findFallbackMessageId(indexed, options.match) : undefined);
  const target = targetId ? indexed.find((item) => item.id === targetId) : undefined;
  if (!target) throw new HarnessDeleteMessageError(404, "Message not found in conversation");

  // Drop stale native session records so Antigravity starts a fresh native session seeded only with remaining messages.
  const kept = records.slice(1).filter((record, offset) => {
    const lineIndex = offset + 1;
    if (lineIndex === target.lineIndex) return false;
    return record.type !== "native-session" && record.type !== "handoff-completed";
  });
  const hasRemainingMessages = kept.some((record) => record.type === "message" || record.type === "tool");
  const updatedHeader: ForkEntry = { ...header, nativeSessionId: null, handoffPending: hasRemainingMessages };
  return { file: filePath, contents: jsonl([updatedHeader, ...kept]), removedCount: 1 };
}
