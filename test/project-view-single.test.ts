import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeProjectDir } from "../src/session-paths.js";
import { watchSlowStatements } from "../src/sqlite-statements.js";

test("projectView queries usage only for the requested project, and loadBoard skips per-conversation usage queries", async () => {
  const root = os.homedir();
  const { settingsDatabase } = await import("../src/settings-store.js");
  settingsDatabase();
  const { addProject } = await import("../src/store.js");
  const { projectView } = await import("../src/server/projects.js");
  const { clearUsageTotalsCache, saveUsageEvent } = await import("../src/usage-ledger.js");
  const { loadBoard } = await import("../src/server/control-center-board.js");
  const { resetSharedProjectListings } = await import("../src/session-listing-revisions.js");

  const alphaDir = path.join(root, "projects", "alpha");
  const betaDir = path.join(root, "projects", "beta");
  await mkdir(alphaDir, { recursive: true });
  await mkdir(betaDir, { recursive: true });

  const alpha = await addProject("Alpha", alphaDir);
  const beta = await addProject("Beta", betaDir);

  const claudeDir = claudeProjectDir(alphaDir, path.join(root, ".claude", "projects"));
  await mkdir(claudeDir, { recursive: true });
  const now = new Date().toISOString();
  await writeFile(
    path.join(claudeDir, "conv-1.jsonl"),
    `${JSON.stringify({ type: "user", cwd: alphaDir, sessionId: "conv-1", timestamp: now, message: { role: "user", content: "Hello" } })}\n` +
    `${JSON.stringify({ type: "assistant", cwd: alphaDir, sessionId: "conv-1", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "Done" }] } })}\n`,
  );

  saveUsageEvent({
    turnId: "t-alpha",
    projectId: alpha.id,
    conversationId: "conv-1",
    sessionId: "conv-1",
    engine: "claude",
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    occurredAt: now,
    usageStatus: "reported",
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    cacheWriteUnknown: 0,
    reasoning: 0,
    id: "event-alpha",
    requestId: null,
    pricing: null,
    difficultyLevel: null,
    difficultyConfidence: null,
    difficultyStatus: "not-classified",
    apiCostUsd: 0.01,
    toolCalls: 0,
    toolErrors: 0,
  }, "node-1");

  const countUsageSelects = async <T>(fn: () => Promise<T>): Promise<{ result: T; usageSelects: number }> => {
    let usageSelects = 0;
    watchSlowStatements((sql) => {
      if (/SELECT[\s\S]*FROM model_usage_events\b/.test(sql)) usageSelects += 1;
    }, 0);
    try {
      const result = await fn();
      return { result, usageSelects };
    } finally {
      watchSlowStatements(undefined, Infinity);
    }
  };

  clearUsageTotalsCache();
  const singleRun = await countUsageSelects(() => projectView(beta));
  assert.equal(singleRun.result.id, beta.id);
  assert.equal(singleRun.result.name, "Beta");
  assert.equal(singleRun.usageSelects, 1, "projectView must query model_usage_events only for the requested project");

  clearUsageTotalsCache();
  resetSharedProjectListings();
  const { createAdministrator, authenticate } = await import("../src/auth.js");
  const password = crypto.randomUUID();
  createAdministrator("admin", password, false);
  const session = authenticate("admin", password);
  assert.ok("userId" in session);
  const boardRun = await countUsageSelects(() => loadBoard(
    session,
    { earlier: true, othersMachines: true },
  ));
  const totalListed = boardRun.result.cards.length + (boardRun.result.earlier?.length ?? 0);
  assert.equal(totalListed, 1, "board lists the conversation");
  assert.equal(boardRun.usageSelects, 0, "loadBoard must not run per-conversation model_usage_events queries");
});
