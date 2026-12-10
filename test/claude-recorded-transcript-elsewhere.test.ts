import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// 2026-12-10: a worktree conversation copied from the Mac to another node names the Mac's worktree folder. That node
// did not know the folder yet (its copy of the worktree was still on its way), so the listing dropped the transcript;
// with the file on disk the record was not shown as a draft either, and the move was refused as "not found".
test("a Claude transcript from a folder this node does not know is listed when the project records the conversation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-claude-recorded-"));
  process.env.PI_WEB_DATA_DIR = root;
  try {
    const sessionRoot = path.join(root, "claude-sessions");
    const { updateSettings } = await import("../src/settings.js");
    updateSettings({
      pi: { executable: "pi", configPath: path.join(root, "pi-config"), sessionPath: path.join(root, "pi-sessions") },
      claude: { executable: "claude", configPath: path.join(root, "claude-config"), sessionPath: sessionRoot },
    });
    const { claudeProjectDir } = await import("../src/session-paths.js");
    const { refreshClaudeSessions } = await import("../src/claude-service.js");
    const projectPath = path.join(root, "contigos", "project");
    const elsewhere = path.join(root, "mac", "worktrees", "a6bb1e08");
    const sessionId = randomUUID(), otherId = randomUUID();
    const line = (cwd: string, text: string) => JSON.stringify({ type: "user", cwd, timestamp: "2026-12-10T14:18:08.000Z", message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
    const file = path.join(claudeProjectDir(elsewhere, sessionRoot), `${sessionId}.jsonl`);
    const other = path.join(claudeProjectDir(elsewhere, sessionRoot), `${otherId}.jsonl`);
    const subagent = path.join(claudeProjectDir(elsewhere, sessionRoot), sessionId, "subagents", "agent-1.jsonl");
    await mkdir(path.dirname(subagent), { recursive: true });
    await writeFile(file, line(elsewhere, "Review the open pull requests"));
    await writeFile(other, line(elsewhere, "Not this project's"));
    await writeFile(subagent, line(elsewhere, "A subagent's part"));

    const project = { path: projectPath, recordSessionIds: [`claude:${sessionId}`] };
    const listed = await refreshClaudeSessions(project, [], [file, other, subagent]);
    assert.deepEqual(listed.map((session) => session.id).sort(), [sessionId, `${sessionId}/agent-1`].sort(), "the recorded conversation and its subagent, not the unrecorded one");
    assert.equal(listed.find((session) => session.id === sessionId)?.title, "[Claude] Review the open pull requests");

    assert.deepEqual(await refreshClaudeSessions({ path: projectPath }, [], [file, other]), [], "without a record, a folder the project does not know is not its");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
