import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type WebSocket from "ws";
import { getClusterNode } from "../src/cluster.js";
import { ensureConversationRecord } from "../src/conversation-records.js";
import { GuardianRefusal } from "../src/guardian/reviews.js";
import { getHarnessRuntime } from "../src/harnesses.js";
import { kiroSessionFilePath } from "../src/harnesses/kiro/storage.js";
import type { HarnessEvent, HarnessSession } from "../src/harnesses/runtime.js";
import { cancelQueuedPrompt, enqueuePrompt, enqueueSystemPrompt, listQueuedPrompts } from "../src/prompt-queue.js";
import { PoolAttemptFailure } from "../src/provider-profiles/pool-execution.js";
import { ProfileSignInRejected } from "../src/provider-profiles/service.js";
import { addProject } from "../src/store.js";
import { attachHarnessClient, detachHarnessClient, disposeHarnessSession, harnessSessionKey, harnessSessions, openHarnessSession, refreshHarnessTranscripts } from "../src/server/harness-sessions.js";
import { BACKGROUND_COMPLETION_RETRY_MS, drainHarnessPromptQueue, handleHarnessChatMessage, harnessChatConnections, type HarnessChatConnection } from "../src/server/harness-chat.js";
import { claimConversationLocally } from "../src/server/sessions-helpers.js";

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  return { promise: new Promise<void>((yes, no) => { resolve = yes; reject = no; }), resolve, reject };
}

function fakeSocket(events: Array<Record<string, unknown>>): WebSocket {
  return { OPEN: 1, readyState: 1, send: (value: string) => events.push(JSON.parse(value) as Record<string, unknown>) } as unknown as WebSocket;
}

function fakeHarnessSession(id: string, file: string, preflight: Promise<void>, onEntered: () => void): HarnessSession {
  const listeners = new Set<(event: HarnessEvent) => void>();
  return {
    id, file, messages: [],
    status: () => ({ isStreaming: false, isCompacting: false, availableThinkingLevels: ["medium"], thinkingLevel: "medium" }),
    isBusy: () => false,
    settings: () => ({ provider: "kiro", modelId: "default", reasoning: "medium" }),
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    preflight: () => { onEntered(); return preflight; },
    prompt: async ({ onStarted }) => { onStarted?.(); for (const event of [{ type: "agent_start" }, { type: "textDelta", text: "streamed" }, { type: "agent_end" }]) for (const listener of listeners) listener(event); },
    configure: async () => {}, tools: () => [], setTools: async () => {}, compact: async () => {}, rename: async () => {}, reload: async () => {}, setSafeguards: async () => {}, cancel: async () => {}, stopForUpdate: async () => {}, dispose: () => { listeners.clear(); },
  } as HarnessSession;
}

async function setup(context: test.TestContext, preflight: Promise<void>, onEntered: () => void) {
  const id = crypto.randomUUID();
  const project = await addProject(`preflight-${id}`, path.join(process.env.HOME!, `project-${id}`), { writeInstructions: false });
  const local = await getClusterNode();
  await ensureConversationRecord(project.id, "kiro", id, local.id);
  await claimConversationLocally("kiro", id, local.id);
  const file = `kiro:${kiroSessionFilePath(id)}`;
  const runtime = await getHarnessRuntime("kiro");
  context.mock.method(runtime, "open", async () => fakeHarnessSession(id, file, preflight, onEntered));
  context.mock.method(runtime, "readiness", async () => []);
  const shared = await openHarnessSession("kiro", { projectId: project.id, cwd: project.path, sessionId: id, conversationId: id, accountIds: [] });
  const events: Array<Record<string, unknown>> = [];
  const socket = fakeSocket(events);
  const connection: HarnessChatConnection = { socket, project, taskId: null, cwd: project.path, engine: "kiro", shared, handoffContext: null, accountIds: [], readOnly: false, conversationId: id };
  harnessChatConnections.add(connection);
  attachHarnessClient(shared, socket);
  const queued = enqueuePrompt(`${project.id}:${id}`, "hello", "hello", { messageText: "hello", promptSuffix: "", displaySuffix: "", attachmentPaths: [], settings: { harnessId: "kiro", provider: "kiro", modelId: "default", reasoning: "medium" } });
  return { project, id, file, shared, socket, connection, queued, events };
}

function cleanup(fixture: Awaited<ReturnType<typeof setup>>): void {
  harnessChatConnections.delete(fixture.connection);
  fixture.connection.shared.clients.delete(fixture.socket);
  const queued = listQueuedPrompts(`${fixture.project.id}:${fixture.id}`)[0];
  if (queued) cancelQueuedPrompt(`${fixture.project.id}:${fixture.id}`, queued.id, queued.revision);
  const current = harnessSessions.get(harnessSessionKey(fixture.project.id, "kiro", fixture.id));
  if (current && current.turnInFlight === 0) disposeHarnessSession(current);
}

test("Stop during preflight prevents a late start and leaves the queue intact", async (context) => {
  const gate = deferred();
  const entered = deferred();
  const fixture = await setup(context, gate.promise, entered.resolve);
  context.mock.method(fixture.shared.session, "cancel", async () => { gate.resolve(); });
  try {
    const drain = drainHarnessPromptQueue(fixture.connection);
    await entered.promise;
    await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "stop" })));
    await drain;
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(fixture.events.some(event => event.type === "promptStarted"), false);
    assert.equal(fixture.events.some(event => event.type === "stopped"), true);
    assert.equal(fixture.shared.turnInFlight, 0);
    assert.deepEqual(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).map(prompt => prompt.messageText), ["hello"]);
  } finally { gate.resolve(); cleanup(fixture); }
});

test("a relay out of reach is a warning for the page, not a logged fault, and keeps the message queued", async (context) => {
  const logged: unknown[][] = [];
  context.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  for (const { cause, warning } of [{ cause: new TypeError("fetch failed"), warning: true }, { cause: new Error("Cluster membership is missing"), warning: false }]) {
    const failure = new PoolAttemptFailure("unavailable", false, "The relay holding claude has not answered for 5 minutes", { cause });
    const preflight = Promise.reject(new PoolAttemptFailure("unavailable", false, failure.message, { cause: failure }));
    preflight.catch(() => {});
    const fixture = await setup(context, preflight, () => {});
    try {
      logged.length = 0;
      await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "setSafeguards", safeguardsEnabled: true })));
      for (let turn = 0; turn < 200 && !fixture.events.some((event) => event.type === "error"); turn++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(fixture.events.filter((event) => event.type === "error"), [{ type: "error", error: failure.message, ...(warning ? { warning } : {}) }]);
      assert.equal(logged.length, warning ? 0 : 1, "only another cause reaches the error reports");
      assert.deepEqual(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).map((prompt) => prompt.messageText), ["hello"]);
    } finally { cleanup(fixture); }
  }
});

test("a sign-in the provider refused is a warning for the page, not a logged fault, and keeps the message queued", async (context) => {
  const logged: unknown[][] = [];
  context.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const rejected = new ProfileSignInRejected("Sign in to work again on this node. No other account was used.");
  for (const failure of [rejected, new PoolAttemptFailure("auth", false, rejected.message, { cause: rejected })]) {
    const preflight = Promise.reject(failure);
    preflight.catch(() => {});
    const fixture = await setup(context, preflight, () => {});
    try {
      await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "setSafeguards", safeguardsEnabled: true })));
      for (let turn = 0; turn < 200 && !fixture.events.some((event) => event.type === "error"); turn++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(fixture.events.filter((event) => event.type === "error"), [{ type: "error", error: rejected.message, warning: true }]);
      assert.equal(logged.length, 0);
      assert.deepEqual(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).map((prompt) => prompt.messageText), ["hello"]);
    } finally { cleanup(fixture); }
  }
});

test("a used-up usage limit is a warning for the page, not a logged fault; a model's rate limit is still reported", async (context) => {
  const logged: unknown[][] = [];
  context.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const usage = "You have hit your ChatGPT usage limit (pro plan). Try again in ~5389 min.";
  const spend = "You've hit your org's monthly spend limit · ask your admin to raise it";
  const rate = "429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"This request would exceed your account's rate limit\"}}";
  for (const { message, warning } of [{ message: usage, warning: true }, { message: spend, warning: true }, { message: rate, warning: false }]) {
    const preflight = Promise.reject(new PoolAttemptFailure("quota", false, message, { cause: new Error(message) }));
    preflight.catch(() => {});
    const fixture = await setup(context, preflight, () => {});
    try {
      logged.length = 0;
      await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "setSafeguards", safeguardsEnabled: true })));
      for (let turn = 0; turn < 200 && !fixture.events.some((event) => event.type === "error"); turn++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(fixture.events.filter((event) => event.type === "error"), [{ type: "error", error: message, ...(warning ? { warning } : {}) }]);
      assert.equal(logged.length, warning ? 0 : 1);
    } finally { cleanup(fixture); }
  }
});

test("a message Guardian withheld is a warning for the page, not a logged fault, and stays queued", async (context) => {
  const logged: unknown[][] = [];
  context.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const refusal = new GuardianRefusal("Guardian could not check this content (the user's message), so it was blocked. This machine: Jev unavailable: no key");
  for (const failure of [refusal, new PoolAttemptFailure("quota", false, refusal.message, { cause: refusal })]) {
    const fixture = await setup(context, Promise.resolve(), () => {});
    context.mock.method(fixture.shared.session, "prompt", async () => { throw failure; });
    try {
      await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "setSafeguards", safeguardsEnabled: true })));
      for (let turn = 0; turn < 200 && !fixture.events.some((event) => event.type === "error"); turn++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(fixture.events.filter((event) => event.type === "error"), [{ type: "error", error: refusal.message, warning: true }]);
      assert.equal(fixture.events.find((event) => event.type === "promptFailed")?.error, refusal.message, "the reason stays on the queued message");
      assert.equal(logged.length, 0);
      assert.deepEqual(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).map((prompt) => prompt.messageText), ["hello"]);
    } finally { cleanup(fixture); }
  }
});

test("preflight pins a shared session against transcript refresh", async (context) => {
  const gate = deferred();
  let enteredResolve!: () => void;
  const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
  const fixture = await setup(context, gate.promise, enteredResolve);
  try {
    const drain = drainHarnessPromptQueue(fixture.connection);
    await entered;
    refreshHarnessTranscripts(fixture.project.id, [fixture.file.replace(/^kiro:/, "")]);
    gate.resolve();
    await drain;
    assert.equal(harnessSessions.get(harnessSessionKey(fixture.project.id, "kiro", fixture.id)), fixture.shared);
    assert.ok(fixture.events.some((event) => event.type === "textDelta" && event.text === "streamed"), "textDelta was not delivered");
    assert.equal(fixture.shared.turnInFlight, 0);
    assert.ok(fixture.events.some((event) => event.type === "promptCompleted"));
  } finally { gate.resolve(); cleanup(fixture); }
});

test("promptCompleted is announced only after the turn has fully ended", async (context) => {
  const fixture = await setup(context, Promise.resolve(), () => {});
  try {
    let busyAtCompletion: boolean | undefined;
    const send = fixture.socket.send.bind(fixture.socket);
    fixture.socket.send = ((value: string) => {
      if ((JSON.parse(value) as { type?: string }).type === "promptCompleted") busyAtCompletion = fixture.shared.turnInFlight > 0;
      send(value);
    }) as WebSocket["send"];
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(busyAtCompletion, false);
  } finally { cleanup(fixture); }
});

test("a transcript the open itself rewrites is not an outside change; one changed later still is", async (context) => {
  const id = crypto.randomUUID();
  const project = await addProject(`rewrite-${id}`, path.join(process.env.HOME!, `project-${id}`), { writeInstructions: false });
  const local = await getClusterNode();
  await ensureConversationRecord(project.id, "kiro", id, local.id);
  await claimConversationLocally("kiro", id, local.id);
  const file = path.join(process.env.HOME!, `${id}.jsonl`);
  await writeFile(file, "old format\n");
  const runtime = await getHarnessRuntime("kiro");
  context.mock.method(runtime, "open", async () => {
    await writeFile(file, "migrated format, as Pi rewrites one on open\n");
    return fakeHarnessSession(id, file, Promise.resolve(), () => {});
  });
  const key = harnessSessionKey(project.id, "kiro", id);
  const shared = await openHarnessSession("kiro", { projectId: project.id, cwd: project.path, sessionId: id, sessionPath: file, conversationId: id, accountIds: [] });
  try {
    refreshHarnessTranscripts(project.id, [file]);
    assert.equal(harnessSessions.get(key), shared, "the watcher reporting this node's own rewrite must not reconnect the page");
    shared.lastLocalEventAt = 0;
    refreshHarnessTranscripts(project.id, [file]);
    assert.equal(harnessSessions.has(key), false, "a change after the open still reloads the conversation");
  } finally { if (harnessSessions.get(key) === shared) disposeHarnessSession(shared); }
});

test("queued prompt rebinds after idle transcript invalidation", async (context) => {
  const fixture = await setup(context, Promise.resolve(), () => {});
  const old = fixture.shared;
  try {
    refreshHarnessTranscripts(fixture.project.id, [fixture.file.replace(/^kiro:/, "")]);
    assert.ok(fixture.events.some((event) => event.type === "sessionFileChanged"));
    assert.equal(harnessSessions.has(harnessSessionKey(fixture.project.id, "kiro", fixture.id)), false);

    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(fixture.events.filter((event) => event.type === "textDelta" && event.text === "streamed").length, 1, "textDelta was not delivered exactly once");
    assert.notEqual(fixture.connection.shared, old);
    assert.equal(harnessSessions.get(harnessSessionKey(fixture.project.id, "kiro", fixture.id)), fixture.connection.shared);
    assert.equal(fixture.events.filter((event) => event.type === "promptStarted").length, 1);
    assert.equal(fixture.events.filter((event) => event.type === "promptCompleted").length, 1);
    assert.equal(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).length, 0);
    assert.equal(old.clients.has(fixture.socket), false);

    detachHarnessClient(old, fixture.socket);
    disposeHarnessSession(old);
    assert.equal(old.idleTimer, null);
    assert.equal(harnessSessions.get(harnessSessionKey(fixture.project.id, "kiro", fixture.id)), fixture.connection.shared);
  } finally { cleanup(fixture); }
});

test("closed client is not attached when queued prompt rebinds", async (context) => {
  const fixture = await setup(context, Promise.resolve(), () => {});
  try {
    refreshHarnessTranscripts(fixture.project.id, [fixture.file.replace(/^kiro:/, "")]);
    const drain = drainHarnessPromptQueue(fixture.connection);
    Object.defineProperty(fixture.socket, "readyState", { value: 3 });
    await drain;

    assert.equal(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`).length, 0);
    assert.equal(fixture.connection.shared.clients.size, 0);
    assert.notEqual(fixture.connection.shared.idleTimer, null);
  } finally { cleanup(fixture); }
});

test("auto compact wakes after a detached conversation becomes idle", async (context) => {
  const fixture = await setup(context, Promise.resolve(), () => {});
  const session = fixture.shared.session;
  let busy = false;
  let percent = 0;
  let compactions = 0;
  let notifyIdle: (() => void) | undefined;
  const originalPrompt = session.prompt.bind(session);
  const originalSubscribe = session.subscribe.bind(session);
  session.subscribe = (listener) => {
    notifyIdle = () => listener({ type: "status" });
    return originalSubscribe(listener);
  };
  session.prompt = async (input) => { await originalPrompt(input); busy = true; percent = 90; };
  session.isBusy = () => busy;
  session.status = () => ({ contextUsage: { usedTokens: percent, contextWindow: 100, percent } }) as ReturnType<HarnessSession["status"]>;
  const compacted = deferred();
  session.compact = async () => { compactions++; percent = 0; compacted.resolve(); };
  try {
    fixture.shared.clients.delete(fixture.socket);
    harnessChatConnections.delete(fixture.connection);
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(compactions, 0, "harness is still busy after the prompt returns");
    busy = false;
    notifyIdle?.();
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([compacted.promise, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("idle wake did not compact")), 2_000); })]);
    } finally { clearTimeout(timeout); }
    assert.equal(compactions, 1);
    assert.equal(fixture.shared.clients.size, 0);
  } finally { cleanup(fixture); }
});

test("rejected preflight releases its pin without starting the queued prompt", async (context) => {
  const gate = deferred();
  let enteredResolve!: () => void;
  const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
  const fixture = await setup(context, gate.promise, enteredResolve);
  try {
    const drain = drainHarnessPromptQueue(fixture.connection);
    await entered;
    gate.reject(new Error("preflight rejected"));
    await assert.rejects(drain, /preflight rejected/);
    assert.equal(fixture.shared.turnInFlight, 0);
    assert.equal(listQueuedPrompts(`${fixture.project.id}:${fixture.id}`)[0]?.dispatchState, "pending");
    assert.equal(fixture.events.some((event) => event.type === "promptStarted" || event.type === "promptFailed"), false);
  } finally { gate.resolve(); cleanup(fixture); }
});

test("a background completion that failed before starting waits before its next attempt, unless the person writes", async (context) => {
  const warned: unknown[][] = [];
  context.mock.method(console, "warn", (...args: unknown[]) => { warned.push(args); });
  let attempts = 0;
  const preflight = Promise.reject(new Error("Claude is signed out on this machine"));
  preflight.catch(() => {});
  const fixture = await setup(context, preflight, () => { attempts += 1; });
  const key = `${fixture.project.id}:${fixture.id}`;
  try {
    cancelQueuedPrompt(key, fixture.queued.id, fixture.queued.revision);
    enqueueSystemPrompt(key, crypto.randomUUID(), "Background task ended with status completed.");
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(attempts, 1);
    // Wake-ups arrive every second or so while anything runs on the machine.
    await drainHarnessPromptQueue(fixture.connection);
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(attempts, 1, "a wake-up right after the failure leaves it queued without another sign-in check");
    assert.equal(fixture.events.filter((event) => event.type === "error").length, 1);
    assert.equal(warned.length, 1);
    const failedAt = Date.now();
    context.mock.method(Date, "now", () => failedAt + BACKGROUND_COMPLETION_RETRY_MS);
    await drainHarnessPromptQueue(fixture.connection);
    assert.equal(attempts, 2, "it is tried again once the wait is over");
    await handleHarnessChatMessage(fixture.connection, Buffer.from(JSON.stringify({ type: "prompt", message: "signed in now" })));
    for (let turn = 0; turn < 200 && attempts < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(attempts, 3, "the person's message tries it again at once");
    assert.deepEqual(listQueuedPrompts(key).map((prompt) => prompt.messageText ?? prompt.promptText), ["Background task ended with status completed.", "signed in now"]);
  } finally {
    for (const prompt of listQueuedPrompts(key)) cancelQueuedPrompt(key, prompt.id);
    cleanup(fixture);
  }
});
