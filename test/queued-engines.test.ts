function fixtureAnswer(session: unknown) {
  const { listeners } = session as { listeners: Set<(event: Record<string, unknown>) => void> };
  for (const listener of listeners) listener({ type: "assistantFinal", text: "Fixture response" });
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import test, { before, after } from "node:test";
import type { Server } from "node:http";
import type WebSocket from "ws";
import type { HarnessSession } from "../src/harnesses/runtime.js";
import { configure, environment, gatedClaude, openChat, signInPiApp, startServer, stopServer, temporaryRoot, waitFor, type Fixture } from "./queued-prompt-harness.js";
import { waitForAssertion } from "./async-assertion.js";

type TestPiSession = HarnessSession & { handle: { session: any } };

let root: string;
let previous: NodeJS.ProcessEnv;
let server: Server;
let baseUrl: string;
let fixture: Fixture;
const sockets: WebSocket[] = [];

async function waitForChatSession(opened: ReturnType<typeof openChat>): Promise<void> {
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const { harnessChatConnections } = await import("../src/server/harness-chat.js");
  // Tests patch live sessions, so a wire snapshot alone is not their precondition.
  await waitFor(opened.messages, () => {
    const ready = opened.messages.find((frame) => frame.type === "ready");
    if (!ready) return false;
    const shared = [...harnessSessions.values()].find((candidate) =>
      candidate.projectId === fixture.projectId && candidate.engine === ready.engine && candidate.session.id === ready.sessionId);
    return Boolean(shared && [...harnessChatConnections].some((connection) => connection.shared === shared));
  });
}

before(async () => {
  root = await temporaryRoot("joint-bob-queued-engines-");
  previous = { ...process.env };
  Object.assign(process.env, environment(root), { PI_CODING_AGENT_DIR: path.join(root, "pi"), JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log"), JOINT_BOB_TEST_ENGINE_HOLD_DIR: path.join(root, "hold") });
  await mkdir(path.join(root, "pi"));
  await mkdir(path.join(root, "hold"));
  // A provider package supplies the protocol; the credential comes from the app profile (signInPiApp).
  const providerPackage = path.join(root, "queue-provider-package");
  await mkdir(path.join(providerPackage, "extensions"), { recursive: true });
  await writeFile(path.join(providerPackage, "extensions", "provider.ts"), `export default pi => pi.registerProvider("queue-provider", {
    baseUrl: "http://127.0.0.1:1", api: "openai-completions",
    models: [{ id: "queue-reasoner", name: "Queue reasoner", reasoning: true, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
  });`);
  await writeFile(path.join(root, "pi", "settings.json"), JSON.stringify({ packages: [providerPackage] }));
  const settings = await import("../src/settings.js");
  settings.updateSettings({ pi: { executable: "", configPath: path.join(root, "pi"), sessionPath: path.join(root, "pi", "sessions") }, claude: { executable: "", configPath: path.join(root, "claude"), sessionPath: path.join(root, "claude", "projects") } });
  const defaults = settings.getSettings();
  settings.updateSettings({ ...defaults, conversationDefaults: { ...defaults.conversationDefaults, pi: { provider: "queue-provider", modelId: "queue-reasoner", thinkingLevel: "medium" } } });
  const started = await startServer();
  server = started.server;
  baseUrl = started.baseUrl;
  fixture = await configure(baseUrl, root, await gatedClaude(root));
  await signInPiApp({ "queue-provider": { type: "api_key", key: "test-key" } });
});

after(async () => {
  for (const socket of sockets) socket.terminate();
  await stopServer(server);
  process.env = previous;
  await rm(root, { recursive: true, force: true });
});

test("chat fixture readiness waits for registration beyond the ready snapshot", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const sessionId = opened.messages.find((frame) => frame.type === "ready")!.sessionId;
  let inspected = false;
  const values = harnessSessions.values.bind(harnessSessions);
  // Keep the real ready frame, but gate visibility of its runtime registration.
  const registration = context.mock.method(harnessSessions, "values", function* () {
    for (const shared of values()) if (shared.session.id !== sessionId) yield shared;
    inspected = true;
  });
  let completed = false;
  const waiting = waitForChatSession(opened).then(() => { completed = true; });
  try {
    await waitFor(opened.messages, () => inspected || completed);
    assert.equal(completed, false, "ready snapshot must not release tests before registration");
    assert.equal(inspected, true);
  } finally {
    registration.mock.restore();
    await waiting;
  }
  assert.equal(completed, true);
});

test("Pi app queue dispatches Claude and Pi overrides FIFO, then inherits active settings", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  opened.socket.send(JSON.stringify({ type: "prompt", message: "first" }));
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"));
  const selections = [
    { message: "claude next", queueSettings: { provider: "claude", modelId: "haiku", reasoning: "high" } },
    { message: "pi next", queueSettings: { provider: "queue-provider", modelId: "queue-reasoner", reasoning: "low" } },
    { message: "inherit last", queueSettings: null },
  ];
  for (const selection of selections) opened.socket.send(JSON.stringify({ type: "prompt", ...selection }));
  await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "userMessage" && frame.queued).length === 4);
  await writeFile(path.join(root, "hold", "pi.release"), "");
  await writeFile(path.join(root, "hold", "claude.release"), "");
  await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "agent_end").length === 4);
  assert.deepEqual((await readFile(path.join(root, "engine.log"), "utf8")).trim().split("\n").map((line) => line.split(":")[0]), ["pi", "claude", "pi", "pi"]);
  const statuses = opened.messages.filter((frame) => frame.type === "status").map((frame) => frame.status as { model: { id: string }; thinkingLevel: string });
  assert.equal(statuses.at(-1)!.model.id, "queue-reasoner");
  assert.equal(statuses.at(-1)!.thinkingLevel, "low");
  assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
});

for (const failFirst of [false, true]) test(`update recovery starts every conversation independently and releases queues after ${failFirst ? "failure" : "success"}`, async (context) => {
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const { saveUpdateRecoveries, listPendingUpdateRecoveries } = await import("../src/update-recovery.js");
  const { recoverPendingUpdateRuns } = await import("../src/server/update-recovery-runs.js");
  const release = Promise.withResolvers<void>();
  const opened: ReturnType<typeof openChat>[] = [];
  for (let index = 0; index < 2; index += 1) {
    const chat = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    opened.push(chat);
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some((frame) => frame.type === "ready"));
  }
  const shared = await waitForAssertion(async () => {
    const sessions = opened.map((chat) => [...harnessSessions.values()].find((candidate) => candidate.session.id === chat.messages.find((frame) => frame.type === "ready")!.sessionId)!);
    assert.ok(sessions.every(Boolean), "both ready conversations must have registered harness sessions");
    return sessions;
  }, 5_000);
  const calls: string[][] = [[], []];
  shared.forEach((session, index) => context.mock.method(session.session, "prompt", async (input) => {
    calls[index].push(input.text);
    await release.promise;
    if (failFirst && index === 0 && calls[index].length === 1) throw new Error("Fixture recovery failed");
    input.onStarted?.(); fixtureAnswer(session.session);
  }));
  await saveUpdateRecoveries(shared.map((session) => ({
    id: randomUUID(), kind: "chat", engine: "pi", projectId: fixture.projectId, cwd: session.cwd,
    sessionId: session.session.id, sessionPath: session.session.file!,
    queuedPrompts: ["saved follow-up"], model: null, effort: null, createdAt: new Date().toISOString(),
  })));
  const recovering = recoverPendingUpdateRuns();
  try {
    await waitFor(opened[0].messages, () => calls.every((prompts) => prompts.length === 1), 1_500);
    const response = await fetch(`${baseUrl}/api/projects/${fixture.projectId}/sessions`, { headers: { Cookie: fixture.cookie } });
    const { sessions } = await response.json() as { sessions: Array<{ id: string; running: boolean }> };
    for (const session of shared) assert.equal(sessions.find((row) => row.id === session.session.id)?.running, true, "recovery is running even between SDK streaming events");
    opened[0].socket.send(JSON.stringify({ type: "prompt", message: "arrived during recovery" }));
    await waitFor(opened[0].messages, () => opened[0].messages.some((frame) => frame.type === "userMessage" && frame.queued));
    assert.equal(opened[0].messages.some((frame) => frame.type === "promptStarted"), false, "incoming prompt must not race recovery");
    release.resolve();
    await recovering;
    await waitFor(opened[0].messages, () => opened[0].messages.some((frame) => frame.type === "promptCompleted"), 1_500);
    assert.equal(calls[0].includes("saved follow-up"), !failFirst);
    assert.equal(calls[1][1], "saved follow-up", "another conversation's failure must not cancel recovery");
    assert.deepEqual(await listPendingUpdateRecoveries(), []);
  } finally { release.resolve(); await recovering; }
});

for (const beforeStart of [false, true]) test(`Stop holds the Pi queue ${beforeStart ? "before" : "after"} acknowledgement until explicit resume`, async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
  const session = shared.session;
  let releaseFirst!: () => void;
  const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let promptCount = 0;
  context.mock.method(session, "prompt", async (input) => {
    promptCount += 1;
    if (!beforeStart || promptCount > 1) { input.onStarted?.(); fixtureAnswer(session); }
    if (promptCount === 1) {
      await firstTurn;
      throw new Error("Pi turn aborted");
    }
  });
  context.mock.method(session, "cancel", async () => { releaseFirst(); });
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    const { harnessChatConnections, handleHarnessChatMessage, drainHarnessPromptQueue } = await import("../src/server/harness-chat.js");
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared)!;
    opened.socket.send(JSON.stringify({ type: "prompt", message: "stop this" }));
    await waitFor(opened.messages, () => promptCount === 1);
    opened.socket.send(JSON.stringify({ type: "prompt", message: "run next" }));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "userMessage" && frame.queued).length === 2);
    const inFlight = drainHarnessPromptQueue(connection).catch(() => {});
    await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "abort" })));
    await inFlight;
    await drainHarnessPromptQueue(connection);
    assert.equal(promptCount, 1, "Stop must neither retry the interrupted prompt nor start the next one");
    assert.equal(shared.turnInFlight, 0);
    const queued = listQueuedPrompts(`${fixture.projectId}:${sessionId}`);
    assert.deepEqual(queued.map((prompt) => prompt.messageText), beforeStart ? ["stop this", "run next"] : ["run next"]);
    assert.deepEqual(opened.messages.filter((frame) => ["error", "promptFailed"].includes(String(frame.type))), []);
    // Editing must not silently resume execution.
    const next = queued.at(-1)!;
    await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "editQueuedPrompt", queueId: next.id, queueRevision: next.revision, message: "run next edited" })));
    await drainHarnessPromptQueue(connection);
    assert.equal(promptCount, 1);
    if (beforeStart) {
      const forced = listQueuedPrompts(`${fixture.projectId}:${sessionId}`).at(-1)!;
      await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: forced.id, queueRevision: forced.revision })));
    } else {
      await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "prompt", message: "resume now" })));
    }
    await drainHarnessPromptQueue(connection);
    assert.equal(promptCount, 3, "explicit resume releases the preserved queue");
    assert.deepEqual(listQueuedPrompts(`${fixture.projectId}:${sessionId}`), []);
  } finally { releaseFirst(); process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

test("force starting a queued Pi prompt hides the canceled turn error", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
  const firstTurn = Promise.withResolvers<void>();
  const forcedTurn = Promise.withResolvers<void>();
  const prompts: string[] = [];
  context.mock.method(shared.session, "prompt", async (input) => {
    prompts.push(input.text);
    input.onStarted?.(); fixtureAnswer(shared.session);
    if (input.text === "current") {
      await firstTurn.promise;
      throw new Error("Turn prefix summarization failed: This operation was aborted");
    }
    if (input.text === "force me") await forcedTurn.promise;
  });
  context.mock.method(shared.session, "cancel", async () => firstTurn.resolve());
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "current" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"));
    opened.socket.send(JSON.stringify({ type: "prompt", message: "later" }));
    opened.socket.send(JSON.stringify({ type: "prompt", message: "force me" }));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "userMessage" && frame.queued).length === 3);
    const forced = opened.messages.find((frame) => frame.type === "userMessage" && frame.text === "force me")!;
    opened.socket.send(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: forced.queueId, queueRevision: forced.revision }));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "promptStarted").length === 2, 1_500);
    assert.deepEqual(prompts, ["current", "force me"]);
    assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
  } finally {
    firstTurn.resolve();
    forcedTurn.resolve();
    process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog;
  }
});

test("force start hides errors from canceled Pi auto-compaction", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
  const compacting = Promise.withResolvers<void>();
  let rejectCompaction!: (error: Error) => void;
  const prompts: string[] = [];
  context.mock.method(shared.session, "status", () => ({ contextUsage: { percent: 90 } }));
  context.mock.method(shared.session, "compact", async () => {
    compacting.resolve();
    await new Promise<void>((_resolve, reject) => { rejectCompaction = reject; });
  });
  context.mock.method(shared.session, "prompt", async (input) => { prompts.push(input.text); input.onStarted?.(); fixtureAnswer(shared.session); });
  context.mock.method(shared.session, "cancel", async () => {
    rejectCompaction(new Error("Turn prefix summarization failed: This operation was aborted"));
  });
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "run me" }));
    await compacting.promise;
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued));
    const queued = opened.messages.find((frame) => frame.type === "userMessage" && frame.text === "run me")!;
    opened.socket.send(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: queued.queueId, queueRevision: queued.revision }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"));
    assert.deepEqual(prompts, ["run me"]);
    assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

// fix: an update restart left a person's "yes" starting; the drain asked to edit or cancel it, but Edit and Force start were refused (homeserver, 2026-11-27).
for (const action of ["editQueuedPrompt", "forceStartQueuedPrompt"] as const) {
  test(`${action} runs a prompt whose start a restart cut off`, async (context) => {
    const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    sockets.push(opened.socket);
    await waitForChatSession(opened);
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const { harnessSessions } = await import("../src/server/harness-sessions.js");
    const { harnessChatConnections, handleHarnessChatMessage, drainHarnessPromptQueue } = await import("../src/server/harness-chat.js");
    const { beginQueuedPrompt, enqueuePrompt, listQueuedPrompts } = await import("../src/prompt-queue.js");
    const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
    const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared)!;
    const prompts: string[] = [];
    context.mock.method(shared.session, "prompt", async (input) => { prompts.push(input.text); input.onStarted?.(); fixtureAnswer(shared.session); });
    const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
    delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
    try {
      const key = `${fixture.projectId}:${sessionId}`;
      // The process stopped between beginQueuedPrompt and the claim, so no dispatch here owns the start.
      const queued = enqueuePrompt(key, "yes", "yes", { messageText: "yes", promptSuffix: "", displaySuffix: "", attachmentPaths: [] });
      assert.ok(beginQueuedPrompt(queued.id, queued.revision));
      await drainHarnessPromptQueue(connection);
      assert.deepEqual(prompts, []);
      const interrupted = listQueuedPrompts(key)[0];
      assert.equal(interrupted.dispatchState, "starting", "waits for an explicit retry instead of replaying the message");
      await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: action, queueId: interrupted.id, queueRevision: interrupted.revision, message: "yes" })));
      await drainHarnessPromptQueue(connection);
      assert.deepEqual(prompts, ["yes"]);
      assert.deepEqual(listQueuedPrompts(key), []);
    } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
  });
}

// fix: a restart cut off a team Chief's automation prompt; nobody watches that conversation, so it blocked every later turn (Contigos, 2026-12-08).
test("an automation prompt whose start a restart cut off is retired, not replayed, and the queue moves on", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const { harnessChatConnections, drainHarnessPromptQueue } = await import("../src/server/harness-chat.js");
  const { beginQueuedPrompt, enqueuePrompt, listQueuedPrompts } = await import("../src/prompt-queue.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
  const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared)!;
  const prompts: string[] = [];
  context.mock.method(shared.session, "prompt", async (input) => { prompts.push(input.text); input.onStarted?.(); fixtureAnswer(shared.session); });
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    const key = `${fixture.projectId}:${sessionId}`;
    const { getClusterNode } = await import("../src/cluster.js");
    const automationProfile = { accountId: "automation-owner", profileId: null, nodeId: (await getClusterNode()).id };
    const cutOff = enqueuePrompt(key, "first report", "first report", { messageText: "first report", promptSuffix: "", displaySuffix: "", attachmentPaths: [], automationProfile });
    assert.ok(beginQueuedPrompt(cutOff.id, cutOff.revision));
    enqueuePrompt(key, "second report", "second report", { messageText: "second report", promptSuffix: "", displaySuffix: "", attachmentPaths: [] });
    await drainHarnessPromptQueue(connection);
    assert.equal(prompts.length, 1, "only the waiting prompt runs");
    assert.match(prompts[0], /second report/);
    assert.ok(!prompts.some((text) => text.includes("first report")), "the uncertain start is never replayed");
    assert.deepEqual(listQueuedPrompts(key), []);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

// fix: a second tap on a phone reached a message that was already edited and started or deleted; the refusal said "refresh and try again" and left the old bubble on the page (homeserver, 2026-11-28).
for (const action of ["editQueuedPrompt", "cancelQueuedPrompt"] as const) {
  test(`a repeated ${action} is refused with the current queue for the page`, async (context) => {
    const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    sockets.push(opened.socket);
    await waitForChatSession(opened);
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const { harnessSessions } = await import("../src/server/harness-sessions.js");
    const { harnessChatConnections, handleHarnessChatMessage, drainHarnessPromptQueue } = await import("../src/server/harness-chat.js");
    const { enqueuePrompt, listQueuedPrompts } = await import("../src/prompt-queue.js");
    const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
    const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared)!;
    context.mock.method(shared.session, "prompt", async (input) => { input.onStarted?.(); fixtureAnswer(shared.session); });
    const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
    delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
    try {
      const key = `${fixture.projectId}:${sessionId}`;
      const queued = enqueuePrompt(key, "first", "first", { messageText: "first", promptSuffix: "", displaySuffix: "", attachmentPaths: [] });
      const tap = Buffer.from(JSON.stringify({ type: action, queueId: queued.id, queueRevision: queued.revision, ...(action === "editQueuedPrompt" ? { message: "first, edited" } : {}) }));
      await handleHarnessChatMessage(connection, tap);
      await drainHarnessPromptQueue(connection);
      assert.deepEqual(listQueuedPrompts(key), []);
      const seen = opened.messages.length;
      await assert.rejects(handleHarnessChatMessage(connection, tap), /Its status has been updated; try again if it is still queued/);
      await waitFor(opened.messages, () => opened.messages.slice(seen).some((frame) => frame.type === "queuedPrompts" && Array.isArray(frame.prompts) && frame.prompts.length === 0));
    } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
  });
}

for (const outcome of ["cancelled", "started", "cancel-failed"] as const) {
  test(`force starting an in-flight Pi queue entry handles ${outcome} without duplicate dispatch`, async (context) => {
    const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    sockets.push(opened.socket);
    await waitForChatSession(opened);
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const { harnessSessions } = await import("../src/server/harness-sessions.js");
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
    const release = Promise.withResolvers<void>();
    let attempts = 0;
    let cancellations = 0;
    context.mock.method(shared.session, "prompt", async (input) => {
      attempts += 1;
      if (attempts === 1) {
        await release.promise;
        if (outcome === "cancelled") throw new Error("Start aborted");
      }
      input.onStarted?.(); fixtureAnswer(shared.session);
    });
    context.mock.method(shared.session, "cancel", async () => {
      cancellations += 1;
      if (outcome === "cancel-failed") throw new Error("Could not stop harness");
      // Returning from cancel does not mean the in-flight dispatch has settled.
    });
    const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
    delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
    try {
      opened.socket.send(JSON.stringify({ type: "prompt", message: "continue until done" }));
      await waitFor(opened.messages, () => attempts === 1);
      const queued = listQueuedPrompts(`${fixture.projectId}:${sessionId}`)[0];
      assert.equal(queued.dispatchState, "starting");
      assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false);
      await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "queuedPrompts"
        && (frame.prompts as Array<{ id: string; starting?: boolean }>).some((prompt) => prompt.id === queued.id && prompt.starting)), 1_500);
      const acknowledgement = opened.messages.find((frame) => frame.type === "userMessage" && frame.queued)!;
      // An attached page has the pre-start revision; a reconnect has the stored revision.
      const queueRevision = outcome === "cancelled" ? acknowledgement.revision : queued.revision;
      opened.socket.send(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: queued.id, queueRevision }));
      await waitFor(opened.messages, () => cancellations > 0 || opened.messages.some((frame) => frame.type === "error"));
      assert.equal(cancellations, 1, "Force start must cancel an in-flight start instead of rejecting it as incomplete");
      assert.equal(attempts, 1, "no retry before the original dispatch settles");
      assert.equal(listQueuedPrompts(`${fixture.projectId}:${sessionId}`)[0].dispatchState, "starting", "do not reset a live start");
      if (outcome === "cancel-failed") {
        await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "error"));
        assert.match(String(opened.messages.find((frame) => frame.type === "error")!.error), /Could not stop harness/);
      }
      release.resolve();
      await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptCompleted"));
      assert.equal(attempts, outcome === "cancelled" ? 2 : 1);
      assert.equal(opened.messages.filter((frame) => frame.type === "promptStarted").length, 1, "a started prompt must never replay");
      assert.deepEqual(listQueuedPrompts(`${fixture.projectId}:${sessionId}`), []);
      if (outcome !== "cancel-failed") assert.deepEqual(opened.messages.filter((frame) => ["error", "promptFailed"].includes(String(frame.type))), []);
    } finally {
      release.resolve();
      await waitFor(opened.messages, () => shared.turnInFlight === 0);
      process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog;
    }
  });
}

test("Stop terminates Claude and holds the next message until force start", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  const nextGate = `${process.env.JOINT_BOB_FAKE_GATE}.run after stop`;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "stop claude" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"));
    opened.socket.send(JSON.stringify({ type: "prompt", message: "run after stop" }));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "userMessage" && frame.queued).length === 2);
    const { harnessChatConnections, handleHarnessChatMessage, drainHarnessPromptQueue } = await import("../src/server/harness-chat.js");
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const connection = [...harnessChatConnections].find((candidate) => candidate.shared.session.id === sessionId)!;
    await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "stop" })));
    await drainHarnessPromptQueue(connection);
    assert.equal(connection.shared.session.status().isStreaming, false);
    const queued = listQueuedPrompts(`${fixture.projectId}:${sessionId}`);
    assert.deepEqual(queued.map((prompt) => prompt.messageText), ["run after stop"]);
    assert.equal(opened.messages.filter((frame) => frame.type === "promptStarted").length, 1);
    assert.deepEqual(opened.messages.filter((frame) => ["error", "promptFailed"].includes(String(frame.type))), []);
    const reopened = openChat(baseUrl, fixture.cookie, fixture.projectId, connection.shared.session.file!);
    sockets.push(reopened.socket);
    await waitForChatSession(reopened);
    await drainHarnessPromptQueue(connection);
    assert.deepEqual(listQueuedPrompts(`${fixture.projectId}:${sessionId}`).map((prompt) => prompt.messageText), ["run after stop"], "reconnect must preserve the pause");
    await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: queued[0].id, queueRevision: queued[0].revision })));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "promptStarted").length === 2, 3_000);
    await writeFile(nextGate, "");
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptCompleted"));
  } finally { await writeFile(nextGate, ""); process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

test("a message waits for a Claude answer but not for the background tasks that outlive it", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const gate = process.env.JOINT_BOB_FAKE_GATE;
  // The real Claude runtime runs against the fake CLI, not the stub.
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    const started = () => opened.messages.filter((frame) => frame.type === "promptStarted").length;
    const answered = () => opened.messages.filter((frame) => frame.type === "status" && (frame.status as { backgroundRunning?: boolean }).backgroundRunning).length;
    // Queued before the answer: it starts once the answer is out, though the process lingers.
    await writeFile(`${gate}.after one`, "");
    opened.socket.send(JSON.stringify({ type: "prompt", message: "linger one" }));
    await waitFor(opened.messages, () => started() === 1);
    opened.socket.send(JSON.stringify({ type: "prompt", message: "after one" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued && frame.text === "after one"));
    await writeFile(`${gate}.linger one`, "");
    await waitFor(opened.messages, () => started() === 2, 5_000);
    // Queued after the answer, while only the background task runs.
    await writeFile(`${gate}.after two`, "");
    opened.socket.send(JSON.stringify({ type: "prompt", message: "linger two" }));
    await waitFor(opened.messages, () => started() === 3);
    const before = answered();
    await writeFile(`${gate}.linger two`, "");
    await waitFor(opened.messages, () => answered() > before, 5_000);
    opened.socket.send(JSON.stringify({ type: "prompt", message: "after two" }));
    await waitFor(opened.messages, () => started() === 4, 5_000);
    assert.deepEqual(opened.messages.filter((frame) => ["error", "promptFailed"].includes(String(frame.type))), []);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

test("queue transfer fence includes an enqueue awaiting attachment persistence", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const persisting = new Promise<void>((resolve) => { entered = resolve; });
  const original = fs.writeFile;
  const mocked = context.mock.method(fs, "writeFile", async (...args: Parameters<typeof fs.writeFile>) => {
    if (String(args[0]).includes(".joint-bob-attachments")) { entered(); await gate; }
    return original(...args);
  });
  syncBuiltinESMExports();
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "pending write", images: [{ name: "held.png", mimeType: "image/png", data: "aGVsbG8=" }] }));
    await persisting;
    const { harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
    assert.equal(harnessPromptQueueIsDraining(`${fixture.projectId}:${sessionId}`), true, "transfer must reject an enqueue that can still commit after its snapshot");
  } finally { release(); mocked.mock.restore(); syncBuiltinESMExports(); }
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"));
});

test("Pi queue resumes after update recovery finishes", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  // The ready frame is sent while the session is still being registered, so on a loaded
  // machine the map can be a moment behind it.
  const shared = await waitForAssertion(async () => {
    const candidate = [...harnessSessions.values()].find((entry) => entry.session.id === sessionId);
    assert.ok(candidate, `session ${sessionId} was never registered`);
    return candidate;
  }, 30_000);
  const sessionPath = shared.session.file!;
  let release!: () => void;
  let started!: () => void;
  let promptCount = 0;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const recoveryStarted = new Promise<void>((resolve) => { started = resolve; });
  context.mock.method(shared.session, "prompt", async (input) => {
    promptCount += 1;
    if (promptCount === 1) {
      started();
      await gate;
      return;
    }
    input.onStarted?.(); fixtureAnswer(shared.session);
  });
  const { saveUpdateRecoveries } = await import("../src/update-recovery.js");
  const { recoverPendingUpdateRuns } = await import("../src/server/update-recovery-runs.js");
  await saveUpdateRecoveries([{
    id: randomUUID(), kind: "chat", engine: "pi", projectId: fixture.projectId,
    cwd: path.join(root, "project"), sessionId, sessionPath,
    queuedPrompts: [], model: null, effort: null, createdAt: new Date().toISOString(),
  }]);
  const priorInvalidations = opened.messages.filter((frame) => frame.type === "sessionsChanged").length;
  const recovery = recoverPendingUpdateRuns();
  try {
    await recoveryStarted;
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "sessionsChanged").length > priorInvalidations);
    const sessionsResponse = await fetch(`${baseUrl}/api/projects/${fixture.projectId}/sessions`, { headers: { Cookie: fixture.cookie } });
    const sessionsBody = await sessionsResponse.json() as { sessions: Array<{ id: string; running: boolean }> };
    assert.equal(sessionsBody.sessions.find((session) => session.id === sessionId)?.running, true, "update recovery must appear in the running list");
    opened.socket.send(JSON.stringify({ type: "prompt", message: "after recovery" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued));
  } finally {
    release();
    await recovery;
  }
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"), 1_500);
});

// 2026-12-04: a page reconnecting after an update drained its queue before recovery resumed the interrupted
// turn; both started the same session, and the queued message failed with "Claude session is busy".
test("a queued message waits for the turn an update interrupted, then runs after it", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const ready = opened.messages.find((frame) => frame.type === "ready")!;
  const sessionId = String(ready.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const { harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.projectId === fixture.projectId && candidate.session.id === sessionId)!;
  const prompts: string[] = [];
  context.mock.method(shared.session, "prompt", async (input) => {
    prompts.push(input.text);
    input.onStarted?.(); fixtureAnswer(shared.session);
  });
  const { saveUpdateRecoveries } = await import("../src/update-recovery.js");
  const { recoverPendingUpdateRuns } = await import("../src/server/update-recovery-runs.js");
  const { updateContinuationPrompt } = await import("../src/server/state.js");
  await saveUpdateRecoveries([{
    id: randomUUID(), kind: "chat", engine: "pi", projectId: fixture.projectId, cwd: shared.cwd, sessionId,
    sessionPath: shared.session.file!, queuedPrompts: [], model: null, effort: null, createdAt: new Date().toISOString(),
  }]);
  opened.socket.send(JSON.stringify({ type: "prompt", message: "queued before recovery" }));
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued));
  await waitForAssertion(async () => assert.equal(harnessPromptQueueIsDraining(`${fixture.projectId}:${String(ready.conversationId)}`), false), 5_000);
  assert.deepEqual(prompts, [], "the queue must not start while the interrupted turn waits to resume");
  await recoverPendingUpdateRuns();
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptCompleted"), 15_000);
  assert.deepEqual(prompts, [updateContinuationPrompt, "queued before recovery"]);
  assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
});

test("successful Pi extension commands without agent_start are consumed once", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
  const native = (shared.session as TestPiSession).handle.session;
  let calls = 0;
  context.mock.method(native, "prompt", async () => { if (++calls > 1) throw new Error("extension repeated"); });
  const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "/extension-command" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => ["promptStarted", "error"].includes(String(frame.type))));
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    assert.deepEqual(listQueuedPrompts(`${fixture.projectId}:${sessionId}`), [], "completed extension must not remain starting or repeat");
    assert.equal(calls, 1);
    assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = log; }
});

for (const operation of ["compact", "reload"] as const) {
  test(`Pi queue resumes after ${operation} completes`, async (context) => {
    const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    sockets.push(opened.socket);
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const { harnessSessions } = await import("../src/server/harness-sessions.js");
    const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
    const native = (shared.session as TestPiSession).handle.session;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let busy = false;
    if (operation === "compact") context.mock.getter(native, "isCompacting", () => busy);
    context.mock.method(native, operation, async () => {
      busy = true; entered();
      try { await gate; } finally { busy = false; }
    });
    const { handleHarnessChatMessage, harnessChatConnections, harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
    const connection = [...harnessChatConnections].find((candidate) => candidate.shared === shared)!;
    const completion = operation === "compact"
      ? handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "compact" })))
      : (await import("../src/server/realtime.js")).reloadSharedSkills();
    try {
      await started;
      opened.socket.send(JSON.stringify({ type: "prompt", message: `queued during ${operation}` }));
      await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued));
      await waitFor(opened.messages, () => !harnessPromptQueueIsDraining(`${fixture.projectId}:${sessionId}`));
      assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false, "busy session must retain queue");
    } finally { release(); await completion; }
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"), 1500);
    assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
  });
}

test("skills changed during a busy turn are reloaded before the next message", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId)!;
  const session = shared.session;
  const firstTurn = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const order: string[] = [];
  let prompts = 0, busy = false;
  context.mock.method(session, "prompt", async (input) => {
    order.push(`prompt ${++prompts}`);
    input.onStarted?.(); fixtureAnswer(session);
    if (prompts > 1) return;
    busy = true; entered.resolve();
    try { await firstTurn.promise; } finally { busy = false; }
  });
  context.mock.method(session, "isBusy", () => busy);
  context.mock.method(session, "reload", async () => { order.push("reload"); });
  const engineLog = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  const deadline = (label: string) => new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(label)), 5000).unref());
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "long turn" }));
    await Promise.race([entered.promise, deadline("the first turn never started")]);
    const { reloadSharedSkills } = await import("../src/server/realtime.js");
    const result = await Promise.race([reloadSharedSkills(), deadline("reloadSharedSkills waited on the busy turn")]);
    assert.ok(result.skipped >= 1, "a busy session is not reloaded mid-turn");
    assert.equal(shared.skillsStale, true);
    assert.deepEqual(order, ["prompt 1"]);
    firstTurn.resolve();
    opened.socket.send(JSON.stringify({ type: "prompt", message: "next message" }));
    await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "promptStarted").length === 2, 3000);
    assert.deepEqual(order, ["prompt 1", "reload", "prompt 2"], "the reload runs before the next message starts");
    assert.equal(shared.skillsStale, false);
  } finally { firstTurn.resolve(); process.env.JOINT_BOB_TEST_ENGINE_LOG = engineLog; }
});

for (const stage of ["turn", "preflight"] as const) {
  test(`update fence stops an existing drain after awaiting ${stage}`, async (context) => {
    const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
    sockets.push(opened.socket);
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
    const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
    const { flags } = await import("../src/server/state.js");
    const { harnessSessions } = await import("../src/server/harness-sessions.js");
    const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
    const native = (shared.session as TestPiSession).handle.session;
    const { harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
    const { listQueuedPrompts, clearQueuedPrompts } = await import("../src/prompt-queue.js");
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const prompt = context.mock.method(native, "prompt", async () => { if (stage === "turn") { entered(); await gate; } });
    if (stage === "preflight") {
      const runtime = native.modelRuntime;
      const auth = runtime.getAuth.bind(runtime);
      context.mock.method(runtime, "getAuth", async (model: Parameters<typeof auth>[0]) => { entered(); await gate; return auth(model); });
    }
    const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
    delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
    const errors = context.mock.method(console, "error");
    try {
      opened.socket.send(JSON.stringify({ type: "prompt", message: "first" }));
      await started;
      if (stage === "turn") opened.socket.send(JSON.stringify({ type: "prompt", message: "must remain queued" }));
      await waitFor(opened.messages, () => opened.messages.filter((frame) => frame.type === "userMessage" && frame.queued).length === (stage === "turn" ? 2 : 1));
      flags.updatePreparing = true;
      release();
      await waitFor(opened.messages, () => !harnessPromptQueueIsDraining(`${fixture.projectId}:${sessionId}`));
      assert.equal(prompt.mock.callCount(), stage === "turn" ? 1 : 0, "no new turn may start behind the update fence");
      assert.equal(listQueuedPrompts(`${fixture.projectId}:${sessionId}`).length, 1, "undispatched prompt stays durable for restart");
      assert.deepEqual(errors.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes("failed in")), [], "the update fence is not a chat failure");
    } finally {
      release(); flags.updatePreparing = false; process.env.JOINT_BOB_TEST_ENGINE_LOG = log;
      clearQueuedPrompts(`${fixture.projectId}:${sessionId}`);
    }
  });
}

test("a turn the inactivity watchdog stopped is not a chat failure", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions, reapInactiveHarnessSessions } = await import("../src/server/harness-sessions.js");
  const { TURN_INACTIVITY_TIMEOUT_MS } = await import("../src/conversation-watchdog.js");
  const { harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
  const native = (shared.session as TestPiSession).handle.session;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  // A command that hangs until the watchdog aborts the turn.
  context.mock.method(native, "prompt", async () => { entered(); await gate; throw new Error("This operation was aborted"); });
  const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  const errors = context.mock.method(console, "error");
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "run a command that hangs" }));
    await started;
    // Sessions earlier tests left open count as having a live shell, so this sweep stops only this one.
    const others = [...harnessSessions.values()].filter((candidate) => candidate !== shared).map((candidate) => JSON.stringify([candidate.projectId, candidate.conversationId]));
    const stopped = await reapInactiveHarnessSessions(Date.now() + TURN_INACTIVITY_TIMEOUT_MS + 60_000, new Set(others));
    assert.ok(stopped.some((turn) => turn.shared === shared), "the watchdog stops the silent turn");
    release();
    await waitFor(opened.messages, () => !harnessPromptQueueIsDraining(`${fixture.projectId}:${sessionId}`));
    assert.deepEqual(errors.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes("failed in")), [], "the watchdog stop is not a chat failure");
    assert.equal(opened.messages.some((frame) => frame.type === "error"), false, "the page gets no error for it");
  } finally {
    release(); process.env.JOINT_BOB_TEST_ENGINE_LOG = log;
  }
});

test("update fence cancels Claude dispatch held in transcript localization", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessChatConnections, harnessPromptQueueIsDraining } = await import("../src/server/harness-chat.js");
  const connection = [...harnessChatConnections].find((candidate) => candidate.shared.session.id === sessionId && candidate.engine === "claude")!;
  const { claudeSessionFilePath } = await import("../src/claude-service.js");
  const localPath = claudeSessionFilePath(connection.cwd, sessionId);
  await mkdir(path.dirname(localPath), { recursive: true });
  await writeFile(localPath, "");
  (connection.shared.session as HarnessSession & { nativeFile: string }).nativeFile = path.join(root, "foreign", `${sessionId}.jsonl`);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const access = fs.access;
  const mocked = context.mock.method(fs, "access", async (...args: Parameters<typeof access>) => {
    if (args[0] === localPath) { entered(); await gate; }
    return access(...args);
  });
  syncBuiltinESMExports();
  const { flags } = await import("../src/server/state.js");
  const { listQueuedPrompts, clearQueuedPrompts } = await import("../src/prompt-queue.js");
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "must not start after preparation" }));
    await started;
    flags.updatePreparing = true; release();
    await waitFor(opened.messages, () => !harnessPromptQueueIsDraining(`${fixture.projectId}:${sessionId}`));
    assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false, "localization await must not cross the update fence");
    assert.equal(listQueuedPrompts(`${fixture.projectId}:${sessionId}`)[0].dispatchState, "pending");
  } finally {
    release(); flags.updatePreparing = false; mocked.mock.restore(); syncBuiltinESMExports();
    clearQueuedPrompts(`${fixture.projectId}:${sessionId}`);
  }
});

test("Claude queue resumes after compaction completes", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  await rm(path.join(root, "hold", "claude.release"), { force: true });
  try {
    opened.socket.send(JSON.stringify({ type: "compact" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "status" && (frame.status as { isCompacting: boolean }).isCompacting));
    opened.socket.send(JSON.stringify({ type: "prompt", message: "after compact" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.queued));
    assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false);
  } finally { await writeFile(path.join(root, "hold", "claude.release"), ""); }
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "promptStarted"), 1500);
});

test("Claude compact after Stop runs instead of failing as a stopped turn", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitForChatSession(opened);
  await writeFile(path.join(root, "hold", "claude.release"), "");
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessChatConnections, handleHarnessChatMessage } = await import("../src/server/harness-chat.js");
  const { promptQueuePaused } = await import("../src/prompt-queue.js");
  const connection = [...harnessChatConnections].find((candidate) => candidate.shared.session.id === sessionId)!;
  await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "stop" })));
  assert.equal(promptQueuePaused(`${fixture.projectId}:${sessionId}`), true);
  // fix: the Compact button right after Stop failed with "You stopped the turn" (homeserver, 2026-11-29).
  await handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "compact", message: "after stop" })));
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "userMessage" && frame.text === "/compact after stop"));
  assert.equal(promptQueuePaused(`${fixture.projectId}:${sessionId}`), false);
});

test("Claude restart reopens the same conversation with a fresh harness session", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { findHarnessSession } = await import("../src/server/harness-sessions.js");
  const before = findHarnessSession(fixture.projectId, "claude", sessionId)!;
  opened.socket.send(JSON.stringify({ type: "restart" }));
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "restarted" || frame.type === "error"));
  assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), []);
  const after = findHarnessSession(fixture.projectId, "claude", sessionId)!;
  assert.ok(after && after !== before, "a new harness session replaces the old one");
  assert.equal(after.session.id, sessionId);
  assert.ok(after.clients.size > 0, "the socket is attached to the reopened session");
});

test("Pi queued authenticated override replaces an unauthenticated current model", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
  const session = (shared.session as TestPiSession).handle.session;
  let selected = { ...session.model!, id: "unavailable-current-model" };
  context.mock.getter(session, "model", () => selected);
  context.mock.method(session, "setModel", async (model: typeof selected) => { selected = model; });
  const getAuth = session.modelRuntime.getAuth.bind(session.modelRuntime);
  context.mock.method(session.modelRuntime, "getAuth", async (model: typeof selected) => model.id === "unavailable-current-model" ? undefined : getAuth(model));
  const prompt = context.mock.method(session, "prompt", async () => undefined);
  const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "use authenticated replacement", queueSettings: { provider: "queue-provider", modelId: "queue-reasoner", reasoning: "low" } }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => ["promptStarted", "error"].includes(String(frame.type))));
    assert.deepEqual(opened.messages.filter((frame) => frame.type === "error"), [], "current model auth must not block override");
    assert.equal(prompt.mock.callCount(), 1);
    assert.equal(selected.id, "queue-reasoner");
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = log; }
});

test("Claude process failure after spawn but before init leaves queue pending", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "claude:new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const executable = path.join(root, "failing-claude.mjs");
  await writeFile(executable, '#!/usr/bin/env node\nif (process.argv[2] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }\nprocess.exit(1);\n');
  await chmod(executable, 0o755);
  const { updateSettings, getSettings } = await import("../src/settings.js");
  const saved = getSettings();
  updateSettings({ ...saved, claude: { ...saved.claude, executable } });
  const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    opened.socket.send(JSON.stringify({ type: "prompt", message: "keep after startup failure" }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "error"));
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    const pending = listQueuedPrompts(`${fixture.projectId}:${sessionId}`);
    assert.equal(pending.length, 1, "spawn alone must not consume queued prompt");
    assert.equal(pending[0].dispatchState, "pending");
    const snapshots = opened.messages.filter((frame) => frame.type === "queuedPrompts")
      .flatMap((frame) => frame.prompts as Array<{ id: string; starting: boolean }>).filter((prompt) => prompt.id === pending[0].id);
    assert.equal(snapshots.some((prompt) => prompt.starting), true, "startup is visible before acknowledgement");
    assert.equal(snapshots.at(-1)?.starting, false, "a failed start clears its live placement");
    assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = log; updateSettings(saved); }
});

test("queue cancellation rejects replicated attachment paths outside attachment storage", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  await waitForChatSession(opened);
  const victim = path.join(root, "must-not-delete.txt");
  await writeFile(victim, "retained");
  const { enqueuePrompt } = await import("../src/prompt-queue.js");
  const { harnessChatConnections } = await import("../src/server/harness-chat.js");
  const author = [...harnessChatConnections].find((connection) => connection.shared.session.id === sessionId)!.author;
  const queued = enqueuePrompt(`${fixture.projectId}:${sessionId}`, "cancel", "cancel", { author, messageText: "cancel", promptSuffix: "", displaySuffix: "", attachmentPaths: [victim] });
  opened.socket.send(JSON.stringify({ type: "cancelQueuedPrompt", queueId: queued.id, queueRevision: queued.revision }));
  await waitFor(opened.messages, () => opened.messages.some((frame) => ["error", "queuedPromptCancelled"].includes(String(frame.type))));
  assert.equal(await readFile(victim, "utf8"), "retained", "untrusted replicated path must never be unlinked");
  assert.match(String(opened.messages.find((frame) => frame.type === "error")?.error), /Queued attachment path is invalid/);
});

test("queue cancellation deletes a stored attachment queued under another folder's path", async () => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  await waitForChatSession(opened);
  const { enqueuePrompt } = await import("../src/prompt-queue.js");
  const { harnessChatConnections } = await import("../src/server/harness-chat.js");
  const connection = [...harnessChatConnections].find((candidate) => candidate.shared.session.id === sessionId)!;
  const name = `${Date.now()}-00000000-0000-4000-8000-000000000000-moved.txt`;
  const stored = path.join(connection.project.path, ".joint-bob-attachments", name);
  await mkdir(path.dirname(stored), { recursive: true });
  await writeFile(stored, "queued before the move");
  // The path the prompt was queued with: an older worktree, or the same project on another node.
  const queuedPath = path.join(root, "elsewhere", ".joint-bob-attachments", name);
  const queued = enqueuePrompt(`${fixture.projectId}:${sessionId}`, "cancel", "cancel", { author: connection.author, messageText: "cancel", promptSuffix: "", displaySuffix: "", attachmentPaths: [queuedPath] });
  opened.socket.send(JSON.stringify({ type: "cancelQueuedPrompt", queueId: queued.id, queueRevision: queued.revision }));
  await waitFor(opened.messages, () => opened.messages.some((frame) => ["error", "queuedPromptCancelled"].includes(String(frame.type))));
  assert.equal(opened.messages.some((frame) => frame.type === "error"), false, String(opened.messages.find((frame) => frame.type === "error")?.error));
  await assert.rejects(readFile(stored), { code: "ENOENT" });
});

test("Pi receives native image bytes and a pre-start SDK rejection retains the queued row", async (context) => {
  const opened = openChat(baseUrl, fixture.cookie, fixture.projectId, "new");
  sockets.push(opened.socket);
  await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "ready"));
  const sessionId = String(opened.messages.find((frame) => frame.type === "ready")!.sessionId);
  const { harnessSessions } = await import("../src/server/harness-sessions.js");
  const shared = [...harnessSessions.values()].find((candidate) => candidate.session.id === sessionId && candidate.engine === "pi")!;
  const native = (shared.session as TestPiSession).handle.session;
  let delivered: unknown;
  context.mock.method(native, "prompt", async (_text: string, options: unknown) => { delivered = options; throw new Error("SDK rejected before agent_start"); });
  const log = process.env.JOINT_BOB_TEST_ENGINE_LOG;
  delete process.env.JOINT_BOB_TEST_ENGINE_LOG;
  try {
    const data = Buffer.from("native image bytes").toString("base64");
    opened.socket.send(JSON.stringify({ type: "prompt", message: "inspect image", images: [{ name: "image.png", mimeType: "image/png", data }] }));
    await waitFor(opened.messages, () => opened.messages.some((frame) => frame.type === "error"));
    assert.deepEqual(delivered, { images: [{ type: "image", mimeType: "image/png", data }] });
    assert.match(String(opened.messages.find((frame) => frame.type === "error")!.error), /SDK rejected before agent_start/);
    const { listQueuedPrompts } = await import("../src/prompt-queue.js");
    const pending = listQueuedPrompts(`${fixture.projectId}:${sessionId}`);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].images[0].mimeType, "image/png");
    assert.equal(opened.messages.some((frame) => frame.type === "promptStarted"), false);
    const { listTurnFailures } = await import("../src/turn-failures.js");
    assert.match(listTurnFailures("pi", sessionId).at(-1)!.error, /SDK rejected before agent_start/);
    const response = await fetch(`${baseUrl}/api/projects/${fixture.projectId}/sessions`, { headers: { cookie: fixture.cookie } });
    assert.equal(response.status, 200);
    const { sessions } = await response.json() as { sessions: Array<{ id: string; pendingPromptCount: number; promptStartError: string }> };
    const listed = sessions.find((session) => session.id === sessionId)!;
    assert.equal(listed.pendingPromptCount, 1);
    assert.match(listed.promptStartError, /SDK rejected before agent_start/);
  } finally { process.env.JOINT_BOB_TEST_ENGINE_LOG = log; }
});
