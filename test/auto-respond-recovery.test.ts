import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { enableAutoRespond, getAutoRespond, recordAutoResponse, stopAutoRespond } from "../src/conversation-auto-respond.js";
import { ensureConversationRecord } from "../src/conversation-records.js";
import { observeAutoResponder } from "../src/server/auto-respond-recovery.js";
import { server, webSocketServer as ws } from "../src/server/state.js";

test("the observer stays attached while the conversation's auto reply is active, instead of opening it again every few seconds", { timeout: 16_000 }, async () => {
  const projectId = randomUUID();
  const conversationId = randomUUID();
  const local = await getClusterNode();
  await ensureConversationRecord(projectId, "pi", conversationId, local.id);
  const decision = await enableAutoRespond(projectId, conversationId, {
    harnessId: "pi", provider: "openai-codex", modelId: "fixture", thinkingLevel: "low",
    instructions: "Check the work.", stopInstructions: "Stop when verified.", maxResponses: 2, useTools: false,
  }, null, "fixture-account");
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  let connections = 0, letGo = 0;
  const first = Promise.withResolvers<void>();
  const onConnection = (socket: import("ws").WebSocket) => {
    connections++;
    socket.on("close", () => { letGo++; });
    // A control-only ready, as versions before this one sent it: no auto reply state.
    socket.send(JSON.stringify({ type: "ready", messages: [] }));
    first.resolve();
  };
  ws.on("connection", onConnection);
  const recovery = observeAutoResponder(decision);
  try {
    await first.promise;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(letGo, 0, "the observer keeps its socket: letting go meant opening the whole conversation again five seconds later");
    assert.equal(connections, 1);
  } finally {
    await stopAutoRespond(projectId, conversationId, "user-stopped", "fixture finished");
    for (const socket of ws.clients) socket.terminate();
    await recovery;
    ws.off("connection", onConnection);
    // The next test listens again on the same server and socket server.
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("restart follows active webhook responders through a lost review or missing receipt without resending", { timeout: 10_000 }, async () => {
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { createAutomationExecution, automationRunOf } = await import("../src/automation-executions.js");
  const { recoverWebhookRuns } = await import("../src/server/automation-recovery.js");
  const { automationGate } = await import("../src/server/automation-gate.js");
  const { beginTurnRecovery, failUpdateRecovery } = await import("../src/update-recovery.js");
  const db = await clusterV2Database();
  const owner = (await getClusterNode()).id;
  const projectId = randomUUID();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  const ids = [randomUUID(), randomUUID()];
  for (const id of ids) {
    await ensureConversationRecord(projectId, "antigravity", id, owner);
    await enableAutoRespond(projectId, id, {
      harnessId: "pi", provider: "zai", modelId: "fixture", thinkingLevel: "low",
      instructions: "Check the work.", stopInstructions: "Stop when verified.", maxResponses: 2, useTools: true,
    }, null, "creator", id, id);
    createAutomationExecution(db, { id, requestId: id, sourceKind: "webhook", sourceId: "issues", sourceName: "Issues", ownerNodeId: owner,
      projectId, workspaceId: null, engine: "pi", sessionId: null, tags: [], status: "queued", error: null, acceptedAt: earlier, startedAt: null, finishedAt: null });
  }
  const id = ids[0];
  await beginTurnRecovery({ id, kind: "chat", engine: "antigravity", projectId, cwd: "/tmp", sessionId: id, sessionPath: "", queuedPrompts: [],
    model: null, effort: null, checkpoint: { conversationId: id, requestId: id }, createdAt: earlier });
  await failUpdateRecovery(id, "Scheduled conversation activity not found");
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  let prompts = 0;
  const connected = (socket: import("ws").WebSocket) => {
    socket.on("message", () => { prompts++; });
    socket.send(JSON.stringify({ type: "ready", messages: [] }));
  };
  ws.on("connection", connected);
  try {
    await recoverWebhookRuns();
    for (let i = 0; i < 50 && ws.clients.size < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(automationGate.counts().running, 2);
    assert.equal(ws.clients.size, 2);
    for (const run of ids) {
      assert.equal(automationRunOf(db, run)?.status, "running");
      assert.equal(automationRunOf(db, run)?.sessionId, run);
    }
    assert.equal(prompts, 0);
  } finally {
    for (const run of ids) await stopAutoRespond(projectId, run, "responder-failed", "fixture failure");
    for (const socket of ws.clients) socket.terminate();
    ws.off("connection", connected);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  for (let i = 0; i < 50 && automationGate.counts().running; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(automationGate.counts().running, 0);
  for (const run of ids) assert.equal(automationRunOf(db, run)?.status, "failed");
});

test("a timed out recovery socket cannot invalidate a decision already running on another connection", { timeout: 16_000 }, async context => {
  const projectId = randomUUID();
  const conversationId = randomUUID();
  const local = await getClusterNode();
  await ensureConversationRecord(projectId, "pi", conversationId, local.id);
  const decision = await enableAutoRespond(projectId, conversationId, {
    harnessId: "pi", provider: "openai-codex", modelId: "fixture", thinkingLevel: "low",
    instructions: "Check the work.", stopInstructions: "Stop when verified.", maxResponses: 2, useTools: false,
  }, null, "fixture-account");
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  let connections = 0;
  const reattached = Promise.withResolvers<void>();
  ws.on("connection", socket => {
    if (++connections === 2) {
      socket.send(JSON.stringify({ type: "ready", autoRespond: { status: "active" } }));
      reattached.resolve();
    }
    // The first connection opens, but never reports ready.
  });
  const nativeSetTimeout = globalThis.setTimeout;
  context.mock.method(globalThis, "setTimeout", ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => nativeSetTimeout(callback, ms === 30_000 ? 100 : ms, ...args)) as typeof setTimeout);
  const recovery = observeAutoResponder(decision);
  try {
    await reattached.promise;
    const current = await getAutoRespond(projectId, conversationId);
    assert.equal(current?.retry, null, "observer transport errors are not decision failures");
    assert.equal((await recordAutoResponse(projectId, conversationId, decision.revision, "last-answer"))?.responses, 1);
  } finally {
    await stopAutoRespond(projectId, conversationId, "user-stopped", "fixture finished");
    for (const socket of ws.clients) socket.terminate();
    await Promise.all([recovery, new Promise<void>(resolve => ws.close(() => resolve())), new Promise<void>(resolve => server.close(() => resolve()))]);
  }
});
