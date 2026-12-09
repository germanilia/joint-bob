import assert from "node:assert/strict";
import test from "node:test";
import { armAutoCompactAfterPrompt, autoCompactBetweenTurns } from "../src/server/harness-chat.js";
import { COMPACTION_INACTIVITY_TIMEOUT_MS } from "../src/conversation-watchdog.js";
import { harnessSessionKey, harnessSessions, reapInactiveHarnessSessions, type SharedHarnessSession } from "../src/server/harness-sessions.js";
import { createAgentSession, SessionManager, SettingsManager } from "../src/pi-sdk.js";
import { createSessionModelRuntime } from "../src/provider-profiles/pi.js";
import { withPoolProfile } from "../src/provider-profiles/context.js";
import { PiSession } from "../src/harnesses/pi/runtime.js";

let sessions = 0;

function sharedSession(percent: number, compact: () => Promise<void>, id = `session-${++sessions}`): SharedHarnessSession {
  const session = {
    id,
    status: () => ({ contextUsage: { percent } }),
    isBusy: () => false,
    compact,
  };
  return { session, turnInFlight: 0, clients: new Set() } as unknown as SharedHarnessSession;
}

test("auto compact runs once at the configured threshold and rearms after a prompt", async () => {
  let compactions = 0;
  const shared = sharedSession(70, async () => {
    assert.equal(shared.turnInFlight, 1, "compaction is published as in-flight work");
    compactions += 1;
  });

  assert.equal(await autoCompactBetweenTurns(shared, 70), true);
  assert.equal(await autoCompactBetweenTurns(shared, 70), false, "stale usage must not compact in a loop");
  armAutoCompactAfterPrompt(shared.session);
  assert.equal(await autoCompactBetweenTurns(shared, 70), true);
  assert.equal(compactions, 2);
});

test("auto compact stays disabled below threshold, when configured off, and during work", async () => {
  let compactions = 0;
  const shared = sharedSession(69, async () => { compactions += 1; });

  assert.equal(await autoCompactBetweenTurns(shared, 70), false);
  assert.equal(await autoCompactBetweenTurns(shared, null), false);
  shared.turnInFlight = 1;
  assert.equal(await autoCompactBetweenTurns(shared, 1), false);
  shared.turnInFlight = 0;
  shared.session.isBusy = () => true;
  assert.equal(await autoCompactBetweenTurns(shared, 1), false);
  assert.equal(compactions, 0);
});

test("a failed auto compact is attempted once per turn, not on every wake-up", async () => {
  let compactions = 0;
  const shared = sharedSession(90, async () => {
    compactions += 1;
    throw new Error("Summarization failed: usage limit reached");
  });

  await assert.rejects(autoCompactBetweenTurns(shared, 70), /usage limit reached/);
  assert.equal(await autoCompactBetweenTurns(shared, 70), false, "a failed compaction must not retry on the next poll");
  assert.equal(shared.turnInFlight, 0, "a failed compaction releases its in-flight slot");
  armAutoCompactAfterPrompt(shared.session);
  await assert.rejects(autoCompactBetweenTurns(shared, 70), /usage limit reached/);
  assert.equal(compactions, 2);
});

test("a reopened session does not retry a compaction its conversation already attempted", async () => {
  let compactions = 0;
  const first = sharedSession(90, async () => { compactions += 1; throw new Error("Compaction cancelled"); }, "reopened");
  await assert.rejects(autoCompactBetweenTurns(first, 70), /cancelled/);

  const reopened = sharedSession(90, async () => { compactions += 1; }, "reopened");
  assert.equal(await autoCompactBetweenTurns(reopened, 70), false, "a fresh session object must not restart the loop");
  armAutoCompactAfterPrompt(reopened.session);
  assert.equal(await autoCompactBetweenTurns(reopened, 70), true);
  assert.equal(compactions, 2);
});

test("the watchdog lets a silent compaction run past the turn timeout and releases one that never settles", async () => {
  const cancelled: string[] = [];
  const shared = sharedSession(90, () => new Promise<void>(() => {}), "silent-compaction");
  Object.assign(shared, { engine: "pi", projectId: "project", conversationId: "silent-compaction", lastActivityAt: 0, clients: new Set() });
  Object.assign(shared.session, { cancel: async () => { cancelled.push(shared.session.id); }, status: () => ({ contextUsage: { percent: 90 } }) });
  harnessSessions.set(harnessSessionKey("project", "pi", shared.session.id), shared);
  try {
    const compaction = autoCompactBetweenTurns(shared, 70);
    const startedAt = shared.lastActivityAt;
    assert.ok(startedAt > 0, "compaction counts as input for the watchdog");

    await reapInactiveHarnessSessions(startedAt + COMPACTION_INACTIVITY_TIMEOUT_MS);
    assert.deepEqual(cancelled, [], "a compaction is not stopped at the timeout boundary");
    assert.equal(shared.turnInFlight, 1);

    await reapInactiveHarnessSessions(startedAt + COMPACTION_INACTIVITY_TIMEOUT_MS + 1);
    assert.deepEqual(cancelled, ["silent-compaction"]);
    await assert.rejects(compaction, /Compaction stopped after 30 minutes/);
    assert.equal(shared.turnInFlight, 0, "an unresponsive compaction no longer holds the turn slot");
    assert.equal(shared.compaction, undefined);
  } finally {
    harnessSessions.clear();
  }
});

test("a Pi model picked on a pool that cannot hold the conversation is never asked to summarize it", async () => {
  // The conversation, last measured at 300,000 tokens, fits the session's glm-5.3 (1,000,000-token window) but not
  // glm-5-turbo (about 200,000), picked while the conversation runs on a pool. compact() applies the pick inside the member's
  // attempt before it summarizes, so its usage must be measured against the pick, not the model the session still runs.
  // fix: "Summarization failed: generation hit the token cap" on glm-5-turbo (joint-bob-contigos, 2026-12-09).
  let pinned = false;
  const runtime = await createSessionModelRuntime(async (provider) => pinned && provider === "zai" ? { type: "api_key" as const, key: "fixture-profile-zai" } : undefined,
    async () => pinned ? [{ providerId: "zai", type: "api_key" as const }] : [], () => pinned);
  const { session } = await createAgentSession({ modelRuntime: runtime, model: runtime.getModel("zai", "glm-5.3"),
    sessionManager: SessionManager.inMemory(), settingsManager: SettingsManager.inMemory(), noTools: "all" });
  const sessionWindow = runtime.getModel("zai", "glm-5.3")!.contextWindow;
  const pickWindow = runtime.getModel("zai", "glm-5-turbo")!.contextWindow;
  assert.ok(pickWindow < 300_000 && 300_000 < sessionWindow, "the conversation fits the session's model but not the pick");
  session.sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "Earlier work" }], timestamp: Date.now() } as never);
  session.sessionManager.appendMessage({ role: "assistant", content: [{ type: "text", text: "Done." }], api: "openai-completions", provider: "zai", model: "glm-5.3",
    usage: { input: 300_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 300_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", timestamp: Date.now() } as never);
  // Every summary request goes through the session's compact(); record the model it would be sent to instead of calling Z.ai.
  const summarizedOn: string[] = [];
  session.compact = (async () => { summarizedOn.push(`${session.model?.provider}/${session.model?.id}`); }) as never;
  const handle = { session, safeguardsEnabled: true, dispose: () => session.dispose(), modelFromPool: async () => true,
    withModelProfile: async <T>(_provider: string, work: () => Promise<T>) => {
      if (!pinned) throw new Error("Selected cluster subscription pool requires pool-aware execution");
      return work();
    } };
  const harness = new PiSession({ projectId: "fixture", cwd: process.cwd(), sessionId: session.sessionId }, handle as never);
  const member = { profileId: "member", provider: "pi" as const, label: "zai", poolId: "pool" };
  // As compactConversation runs a pool's compaction: inside the member's attempt, where its sign-in is available.
  const compactOnMember = () => withPoolProfile(member, async () => { pinned = true; try { await harness.compact(); } finally { pinned = false; } });
  const shared = { engine: "pi", session: harness, turnInFlight: 0, clients: new Set() } as unknown as SharedHarnessSession;
  try {
    assert.deepEqual(harness.status().contextUsage, { usedTokens: 300_000, contextWindow: sessionWindow, percent: Math.round(30_000_000 / sessionWindow) }, "measured on the session's model");
    await harness.configure({ provider: "zai", modelId: "glm-5-turbo", reasoning: "medium" });
    assert.equal(session.model?.id, "glm-5.3", "the pick waits for a member's attempt");

    const outcome = await autoCompactBetweenTurns(shared, 20, compactOnMember).then((compacted) => compacted, (error: unknown) => error);
    assert.deepEqual(summarizedOn, [], "no summary is requested from the pick");
    assert.ok(String(outcome).includes(`larger than zai/glm-5-turbo's ${pickWindow.toLocaleString("en-US")}-token context window`), String(outcome));
    assert.deepEqual(harness.status().contextUsage, { usedTokens: 300_000, contextWindow: pickWindow, percent: Math.round(30_000_000 / pickWindow) }, "the picker's usage is the pick's");
    assert.equal(session.model?.id, "glm-5.3", "the pick was not applied");
    assert.equal(shared.turnInFlight, 0);
  } finally { harness.dispose(); }
});
