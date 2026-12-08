import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { migrateSessionEntries } from "../../pi-sdk.js";
import { simplifyTranscriptEntries } from "../../pi-service.js";
import { findFallbackMessageId, HarnessDeleteMessageError, type HarnessDeleteMessageOptions, type HarnessDeleteMessageResult } from "../delete-message.js";
import { jsonl, transcript, type ForkEntry } from "../fork-history.js";
import { piForkEntries } from "./runtime.js";

function asRecord(value: unknown): ForkEntry {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as ForkEntry) : {};
}

function hasRemainingPiAssistantContent(content: unknown[]): boolean {
  return content.some((block) => {
    const item = asRecord(block);
    if (item.type === "toolCall") return true;
    if (item.type === "image") return true;
    if (item.type === "text" && typeof item.text === "string" && item.text.trim().length > 0) return true;
    return false;
  });
}

function resolvePiTargetIndex(entries: ForkEntry[], options: HarnessDeleteMessageOptions): number {
  let id = options.messageId;
  if (!id && options.match) {
    id = findFallbackMessageId(simplifyTranscriptEntries(entries), options.match);
  }
  if (!id || !/^\d+$/.test(id)) throw new HarnessDeleteMessageError(404, "Message not found in conversation");
  const index = Number(id);
  if (options.live) {
    const branch = piForkEntries(options.live) as ForkEntry[];
    const branchEntry = branch[index];
    if (branchEntry && typeof branchEntry.id === "string") {
      const fileIndex = entries.findIndex((entry) => entry.id === branchEntry.id);
      if (fileIndex >= 0) return fileIndex;
    }
  }
  if (index < 0 || index >= entries.length) throw new HarnessDeleteMessageError(404, "Message not found in conversation");
  return index;
}

export function deletePiMessage(options: HarnessDeleteMessageOptions): HarnessDeleteMessageResult {
  let raw: ForkEntry[];
  try { raw = transcript(options.sessionPath); }
  catch (error) { throw new HarnessDeleteMessageError(409, error instanceof Error ? error.message : "Conversation transcript is incomplete or invalid"); }
  const entries: ForkEntry[] = structuredClone(raw);
  migrateSessionEntries(entries as unknown as FileEntry[]);
  const targetIndex = resolvePiTargetIndex(entries, options);
  const target = entries[targetIndex];
  const targetMessage = asRecord(target?.message);
  const role = String(targetMessage.role ?? "");
  if (target?.type !== "message" || !["user", "assistant", "toolResult"].includes(role)) {
    throw new HarnessDeleteMessageError(404, "Message not found in conversation");
  }

  const removeIndices = new Set<number>([targetIndex]);
  if (role === "assistant" && Array.isArray(targetMessage.content)) {
    const toolCallIds = new Set(
      targetMessage.content
        .map(asRecord)
        .filter((block) => block.type === "toolCall" && typeof block.id === "string")
        .map((block) => block.id as string),
    );
    if (toolCallIds.size) {
      entries.forEach((entry, index) => {
        if (entry.type !== "message") return;
        const message = asRecord(entry.message);
        if (message.role === "toolResult" && typeof message.toolCallId === "string" && toolCallIds.has(message.toolCallId)) {
          removeIndices.add(index);
        }
      });
    }
  } else if (role === "toolResult" && typeof targetMessage.toolCallId === "string") {
    const toolCallId = targetMessage.toolCallId;
    entries.forEach((entry, index) => {
      if (entry.type !== "message") return;
      const message = asRecord(entry.message);
      if (message.role !== "assistant" || !Array.isArray(message.content)) return;
      const filtered = message.content.filter((block) => {
        const item = asRecord(block);
        return !(item.type === "toolCall" && item.id === toolCallId);
      });
      if (filtered.length === message.content.length) return;
      if (hasRemainingPiAssistantContent(filtered)) message.content = filtered;
      else removeIndices.add(index);
    });
  }

  const removedIds = new Set<string>();
  const parentOf = new Map<string, string | null>();
  entries.forEach((entry, index) => {
    if (typeof entry.id === "string") {
      parentOf.set(entry.id, typeof entry.parentId === "string" ? entry.parentId : null);
      if (removeIndices.has(index)) removedIds.add(entry.id);
    }
  });
  const survivingParent = (id: string | null): string | null => {
    let cursor = id;
    const seen = new Set<string>();
    while (cursor && removedIds.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    return cursor ?? null;
  };

  const kept: ForkEntry[] = [];
  entries.forEach((entry, index) => {
    if (removeIndices.has(index)) return;
    if (typeof entry.parentId === "string" && removedIds.has(entry.parentId)) {
      entry.parentId = survivingParent(entry.parentId);
    }
    kept.push(entry);
  });

  return { file: options.sessionPath, contents: jsonl(kept), removedCount: removeIndices.size };
}
