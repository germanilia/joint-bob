import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeSessionFilePath, loadClaudeMessages } from "../src/claude-service.js";
import { deleteAntigravityMessage } from "../src/harnesses/antigravity/delete-message.js";
import { antigravitySessionFilePath, readAntigravitySession } from "../src/harnesses/antigravity/storage.js";
import { deleteClaudeMessage } from "../src/harnesses/claude/delete-message.js";
import { HarnessDeleteMessageError } from "../src/harnesses/delete-message.js";
import { deleteKiroMessage } from "../src/harnesses/kiro/delete-message.js";
import { kiroSessionFilePath, readKiroSession } from "../src/harnesses/kiro/storage.js";
import { deletePiMessage } from "../src/harnesses/pi/delete-message.js";
import { loadPiMessages } from "../src/pi-service.js";
import { deleteLocalConversationMessage } from "../src/server/conversation-delete-message.js";
import { getSettings, updateSettings } from "../src/settings.js";
import { addProject } from "../src/store.js";

function toJsonl(entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function fromJsonl(contents: string): Array<Record<string, unknown>> {
  return contents.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("Pi delete removes a middle message and re-links parentId chain", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pi-delete-msg-"));
  try {
    const file = path.join(dir, "2026-01-01T00-00-00-000Z_pi-sess.jsonl");
    const entries = [
      { type: "session", version: 3, id: "pi-sess", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir },
      { type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "first" }] } },
      { type: "message", id: "m2", parentId: "m1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "reply 1" }] } },
      { type: "message", id: "m3", parentId: "m2", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "second" }] } },
      { type: "message", id: "m4", parentId: "m3", timestamp: "2026-01-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "reply 2" }] } },
    ];
    await writeFile(file, toJsonl(entries));
    const before = await loadPiMessages(file);
    const middle = before.find((m) => m.text === "reply 1")!;
    const result = deletePiMessage({ sessionId: "pi-sess", sessionPath: file, messageId: middle.id });
    assert.equal(result.removedCount, 1);
    await writeFile(file, result.contents);

    const parsed = fromJsonl(result.contents);
    const m3 = parsed.find((entry) => entry.id === "m3")!;
    assert.equal(m3.parentId, "m1", "child of deleted entry re-links to its parent");

    const after = await loadPiMessages(file);
    assert.deepEqual(after.map((m) => m.text), ["first", "second", "reply 2"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Pi delete drops orphaned toolResult when assistant toolCall message is deleted and strips toolCall when toolResult is deleted", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pi-delete-tool-"));
  try {
    const file = path.join(dir, "2026-01-01T00-00-00-000Z_pi-tool.jsonl");
    const entries = [
      { type: "session", version: 3, id: "pi-tool", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir },
      { type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "run ls" }] } },
      { type: "message", id: "m2", parentId: "m1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "checking" }, { type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "ls" } }] } },
      { type: "message", id: "m3", parentId: "m2", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "toolResult", toolCallId: "tc-1", toolName: "bash", content: [{ type: "text", text: "README.md" }] } },
      { type: "message", id: "m4", parentId: "m3", timestamp: "2026-01-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "all done" }] } },
    ];
    await writeFile(file, toJsonl(entries));

    // Delete the toolResult first: assistant prose "checking" stays, toolCall block is stripped.
    const loaded = await loadPiMessages(file);
    const toolMsg = loaded.find((m) => m.role === "toolResult")!;
    const afterToolDelete = deletePiMessage({ sessionId: "pi-tool", sessionPath: file, messageId: toolMsg.id });
    const parsedAfterTool = fromJsonl(afterToolDelete.contents);
    const m2After = parsedAfterTool.find((entry) => entry.id === "m2")!;
    assert.deepEqual((m2After.message as { content: unknown[] }).content, [{ type: "text", text: "checking" }]);
    assert.equal(parsedAfterTool.find((entry) => entry.id === "m4")!.parentId, "m2");

    // Reset and delete the assistant message that has the toolCall: orphaned toolResult is also dropped.
    await writeFile(file, toJsonl(entries));
    const assistantWithTool = loaded.find((m) => m.text === "checking")!;
    const afterAssistantDelete = deletePiMessage({ sessionId: "pi-tool", sessionPath: file, messageId: assistantWithTool.id });
    assert.equal(afterAssistantDelete.removedCount, 2);
    const parsedAfterAssistant = fromJsonl(afterAssistantDelete.contents);
    assert.deepEqual(parsedAfterAssistant.map((entry) => entry.id), ["pi-tool", "m1", "m4"]);
    assert.equal(parsedAfterAssistant.find((entry) => entry.id === "m4")!.parentId, "m1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Claude delete removes messages, re-links parentUuid, and cleans paired tool_use/tool_result blocks", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "claude-delete-msg-"));
  const previous = getSettings();
  try {
    const configPath = path.join(dir, ".claude");
    const projectPath = path.join(dir, "proj");
    await mkdir(projectPath, { recursive: true });
    updateSettings({ runtimes: { ...previous.runtimes, claude: { ...previous.runtimes.claude, configPath } } });

    const sessionId = "11111111-1111-4111-8111-111111111111";
    const file = claudeSessionFilePath(projectPath, sessionId);
    await mkdir(path.dirname(file), { recursive: true });
    const entries = [
      { type: "user", uuid: "u1", parentUuid: null, sessionId, cwd: projectPath, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "hello" } },
      { type: "assistant", uuid: "a1", parentUuid: "u1", sessionId, cwd: projectPath, timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "running tool" }, { type: "tool_use", id: "tu-1", name: "Bash", input: { command: "pwd" } }] } },
      { type: "user", uuid: "u2", parentUuid: "a1", sessionId, cwd: projectPath, timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-1", content: "/tmp/proj" }] } },
      { type: "assistant", uuid: "a2", parentUuid: "u2", sessionId, cwd: projectPath, timestamp: "2026-01-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "final answer" }] } },
    ];
    await writeFile(file, toJsonl(entries));

    // Delete the toolResult: removes u2 and strips tool_use from a1 while keeping "running tool"
    const before = await loadClaudeMessages(`claude:${file}`);
    const toolMsg = before.find((m) => m.role === "toolResult")!;
    const afterTool = deleteClaudeMessage({ sessionId, sessionPath: `claude:${file}`, messageId: toolMsg.id });
    await writeFile(file, afterTool.contents);
    const parsed = fromJsonl(afterTool.contents);
    assert.equal(parsed.find((e) => e.uuid === "a2")!.parentUuid, "a1");
    assert.deepEqual((parsed.find((e) => e.uuid === "a1")!.message as { content: unknown[] }).content, [{ type: "text", text: "running tool" }]);
    const loadedAfterTool = await loadClaudeMessages(`claude:${file}`);
    assert.deepEqual(loadedAfterTool.map((m) => m.text), ["hello", "running tool", "final answer"]);

    // Now delete "running tool" via fallback match
    const afterProse = deleteClaudeMessage({ sessionId, sessionPath: `claude:${file}`, match: { role: "assistant", text: "running tool" } });
    await writeFile(file, afterProse.contents);
    const loadedAfterProse = await loadClaudeMessages(`claude:${file}`);
    assert.deepEqual(loadedAfterProse.map((m) => m.text), ["hello", "final answer"]);
    assert.equal(fromJsonl(afterProse.contents).find((e) => e.uuid === "a2")!.parentUuid, "u1");
  } finally {
    updateSettings({ runtimes: previous.runtimes });
    await rm(dir, { recursive: true, force: true });
  }
});

test("Kiro delete removes message, resets native session, and sets handoffPending based on remaining messages", async () => {
  const sessionId = "kiro-delete-test";
  const file = kiroSessionFilePath(sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const records = [
      { type: "joint-bob-kiro", version: 1, id: sessionId, cwd: "/tmp/project", nativeSessionId: "native-1", modelId: "default", reasoning: "low", timestamp: "2026-01-01T00:00:00.000Z" },
      { type: "native-session", id: "native-2", timestamp: "2026-01-01T00:00:00.500Z" },
      { type: "message", role: "user", text: "keep me", timestamp: "2026-01-01T00:00:01.000Z" },
      { type: "message", role: "assistant", text: "delete me", timestamp: "2026-01-01T00:00:02.000Z" },
      { type: "handoff-completed", timestamp: "2026-01-01T00:00:02.500Z" },
    ];
    await writeFile(file, toJsonl(records));
    const before = await readKiroSession(file);
    const target = before.messages.find((m) => m.text === "delete me")!;

    const result = deleteKiroMessage({ sessionId, sessionPath: `kiro:${file}`, messageId: target.id });
    await writeFile(file, result.contents);
    const after = await readKiroSession(file);
    assert.equal(after.nativeSessionId, null);
    assert.equal(after.handoffPending, true);
    assert.deepEqual(after.messages.map((m) => m.text), ["keep me"]);

    // Deleting the last message clears handoffPending
    const second = deleteKiroMessage({ sessionId, sessionPath: `kiro:${file}`, messageId: after.messages[0].id });
    await writeFile(file, second.contents);
    const empty = await readKiroSession(file);
    assert.equal(empty.nativeSessionId, null);
    assert.equal(empty.handoffPending, false);
    assert.deepEqual(empty.messages, []);
  } finally {
    await rm(file, { force: true });
  }
});

test("Antigravity delete removes message and resets native session for clean handoff", async () => {
  const sessionId = "agy-delete-test";
  const file = antigravitySessionFilePath(sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const records = [
      { type: "joint-bob-antigravity", version: 1, id: sessionId, cwd: "/tmp/project", nativeSessionId: "agy-native-1", modelId: "gemini-3", reasoning: "medium", timestamp: "2026-01-01T00:00:00.000Z" },
      { type: "native-session", id: "agy-native-2", timestamp: "2026-01-01T00:00:00.500Z" },
      { type: "message", role: "user", text: "first", timestamp: "2026-01-01T00:00:01.000Z" },
      { type: "tool", toolName: "read_file", text: "contents", timestamp: "2026-01-01T00:00:01.500Z" },
      { type: "message", role: "assistant", text: "second", timestamp: "2026-01-01T00:00:02.000Z" },
    ];
    await writeFile(file, toJsonl(records));
    const before = await readAntigravitySession(file);
    const tool = before.messages.find((m) => m.role === "toolResult")!;

    const result = deleteAntigravityMessage({ sessionId, sessionPath: `antigravity:${file}`, messageId: tool.id });
    await writeFile(file, result.contents);
    const after = await readAntigravitySession(file);
    assert.equal(after.nativeSessionId, null);
    assert.equal(after.handoffPending, true);
    assert.deepEqual(after.messages.map((m) => m.text), ["first", "second"]);
  } finally {
    await rm(file, { force: true });
  }
});

test("deleteLocalConversationMessage rewrites persisted transcript and rejects unknown messageId", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "server-delete-msg-"));
  const previous = getSettings();
  try {
    const kiroRoot = path.join(dir, "kiro-sessions");
    updateSettings({ runtimes: { ...previous.runtimes, kiro: { ...previous.runtimes.kiro, sessionPath: kiroRoot } } });
    const project = await addProject("Delete Msg Project", dir);
    const sessionId = "kiro_server_delete";
    const file = kiroSessionFilePath(sessionId);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, toJsonl([
      { type: "joint-bob-kiro", version: 1, id: sessionId, cwd: dir, nativeSessionId: "native-x", modelId: "default", reasoning: "low", timestamp: "2026-01-01T00:00:00.000Z" },
      { type: "message", role: "user", text: "one", timestamp: "2026-01-01T00:00:01.000Z" },
      { type: "message", role: "assistant", text: "two", timestamp: "2026-01-01T00:00:02.000Z" },
      { type: "message", role: "user", text: "three", timestamp: "2026-01-01T00:00:03.000Z" },
    ]));

    const before = await readKiroSession(file);
    const target = before.messages.find((m) => m.text === "two")!;
    const result = await deleteLocalConversationMessage(project, { engine: "kiro", sessionId, messageId: target.id });
    assert.equal(result.removedCount, 1);

    const after = await readKiroSession(file);
    assert.deepEqual(after.messages.map((m) => m.text), ["one", "three"]);
    assert.equal(after.nativeSessionId, null);
    assert.equal(after.handoffPending, true);

    await assert.rejects(
      () => deleteLocalConversationMessage(project, { engine: "kiro", sessionId, messageId: "kiro_server_delete:999" }),
      (error: unknown) => error instanceof HarnessDeleteMessageError && error.status === 404,
    );
    assert.ok((await readFile(file, "utf8")).includes("three"));
  } finally {
    updateSettings({ runtimes: previous.runtimes });
    await rm(dir, { recursive: true, force: true });
  }
});
