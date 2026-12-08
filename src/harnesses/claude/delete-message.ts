import { blockText, claudeMessageText, isClaudeLocalCommandMessage } from "../../claude-service.js";
import { stripHandoffEnvelope } from "../../handoff-context.js";
import { findFallbackMessageId, HarnessDeleteMessageError, type HarnessDeleteMessageOptions, type HarnessDeleteMessageResult } from "../delete-message.js";
import { jsonl, transcript, type ForkEntry } from "../fork-history.js";

type IndexedClaudeMessage =
  | { id: string; kind: "record"; lineIndex: number; role: "user" | "assistant" | "error"; text: string }
  | { id: string; kind: "tool_result"; lineIndex: number; blockIndex: number; toolUseId: string; role: "toolResult"; text: string };

function asRecord(value: unknown): ForkEntry {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as ForkEntry) : {};
}

function indexClaudeMessages(entries: ForkEntry[]): IndexedClaudeMessage[] {
  const indexed: IndexedClaudeMessage[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const record = entries[index];
    if (typeof record.type === "string" && record.type !== "user" && record.type !== "assistant") continue;
    if (record.isCompactSummary === true) continue;
    if (record.isApiErrorMessage === true) {
      indexed.push({ id: String(index), kind: "record", lineIndex: index, role: "error", text: claudeMessageText(record) });
      continue;
    }
    const message = asRecord(record.message);
    if (Array.isArray(message.content)) {
      for (let blockIndex = 0; blockIndex < message.content.length; blockIndex += 1) {
        const block = asRecord(message.content[blockIndex]);
        if (block.type !== "tool_result") continue;
        const result = blockText(block.content);
        if (!result.trim()) continue;
        indexed.push({
          id: `${index}:${indexed.length}`,
          kind: "tool_result",
          lineIndex: index,
          blockIndex,
          toolUseId: String(block.tool_use_id ?? ""),
          role: "toolResult",
          text: result,
        });
      }
    }
    const text = claudeMessageText(record);
    const role = message.role === "user" ? "user" : "assistant";
    if (!text.trim() || (role === "user" && isClaudeLocalCommandMessage(text))) continue;
    indexed.push({
      id: String(index),
      kind: "record",
      lineIndex: index,
      role,
      text: role === "user" ? stripHandoffEnvelope(text) : text,
    });
  }
  return indexed;
}

function hasRemainingClaudeContent(content: unknown[]): boolean {
  return content.some((block) => {
    const item = asRecord(block);
    if (item.type === "tool_use" || item.type === "tool_result" || item.type === "image") return true;
    if (item.type === "text" && typeof item.text === "string" && item.text.trim().length > 0) return true;
    return false;
  });
}

export function deleteClaudeMessage(options: HarnessDeleteMessageOptions): HarnessDeleteMessageResult {
  const filePath = options.sessionPath.replace(/^claude:/, "");
  let raw: ForkEntry[];
  try { raw = transcript(filePath); }
  catch (error) { throw new HarnessDeleteMessageError(409, error instanceof Error ? error.message : "Conversation transcript is incomplete or invalid"); }

  const entries: ForkEntry[] = structuredClone(raw);
  const indexed = indexClaudeMessages(entries);
  const targetId = options.messageId ?? (options.match ? findFallbackMessageId(indexed, options.match) : undefined);
  const target = targetId ? indexed.find((item) => item.id === targetId) : undefined;
  if (!target) throw new HarnessDeleteMessageError(404, "Message not found in conversation");

  const removeIndices = new Set<number>();
  if (target.kind === "tool_result") {
    const userMessage = asRecord(entries[target.lineIndex].message);
    if (Array.isArray(userMessage.content)) {
      const remaining = userMessage.content.filter((_, blockIndex) => blockIndex !== target.blockIndex);
      if (hasRemainingClaudeContent(remaining)) userMessage.content = remaining;
      else removeIndices.add(target.lineIndex);
    } else {
      removeIndices.add(target.lineIndex);
    }
    if (target.toolUseId) {
      entries.forEach((entry, index) => {
        const message = asRecord(entry.message);
        if (message.role !== "assistant" || !Array.isArray(message.content)) return;
        const remaining = message.content.filter((block) => {
          const item = asRecord(block);
          return !(item.type === "tool_use" && item.id === target.toolUseId);
        });
        if (remaining.length === message.content.length) return;
        if (hasRemainingClaudeContent(remaining)) message.content = remaining;
        else removeIndices.add(index);
      });
    }
  } else {
    removeIndices.add(target.lineIndex);
    if (target.role === "assistant") {
      const assistantMessage = asRecord(entries[target.lineIndex].message);
      const toolUseIds = new Set(
        (Array.isArray(assistantMessage.content) ? assistantMessage.content : [])
          .map(asRecord)
          .filter((block) => block.type === "tool_use" && typeof block.id === "string")
          .map((block) => block.id as string),
      );
      if (toolUseIds.size) {
        entries.forEach((entry, index) => {
          const message = asRecord(entry.message);
          if (message.role !== "user" || !Array.isArray(message.content)) return;
          const remaining = message.content.filter((block) => {
            const item = asRecord(block);
            return !(item.type === "tool_result" && typeof item.tool_use_id === "string" && toolUseIds.has(item.tool_use_id));
          });
          if (remaining.length === message.content.length) return;
          if (hasRemainingClaudeContent(remaining)) message.content = remaining;
          else removeIndices.add(index);
        });
      }
    }
  }

  const removedUuids = new Set<string>();
  const parentOf = new Map<string, string | null>();
  entries.forEach((entry, index) => {
    if (typeof entry.uuid === "string") {
      parentOf.set(entry.uuid, typeof entry.parentUuid === "string" ? entry.parentUuid : null);
      if (removeIndices.has(index)) removedUuids.add(entry.uuid);
    }
  });
  const survivingParent = (uuid: string | null): string | null => {
    let cursor = uuid;
    const seen = new Set<string>();
    while (cursor && removedUuids.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    return cursor ?? null;
  };

  const kept: ForkEntry[] = [];
  entries.forEach((entry, index) => {
    if (removeIndices.has(index)) return;
    if (typeof entry.parentUuid === "string" && removedUuids.has(entry.parentUuid)) {
      entry.parentUuid = survivingParent(entry.parentUuid);
    }
    kept.push(entry);
  });

  return { file: filePath, contents: kept.length ? jsonl(kept) : "", removedCount: Math.max(1, removeIndices.size) };
}
