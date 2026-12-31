import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { withGuardianBypass } from "../src/guardian/bypass.js";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/server/harness-chat.ts", import.meta.url), "utf8");
// Execute the production attach and dispatch functions, replacing only their I/O boundaries.
const compiled = ts.transpileModule(source + "\nexport { dispatch };", { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function fixture(overrides: Record<string, any> = {}) {
  const metadataRead = gate(), metadataRelease = gate(), preflightEntered = gate(), preflightRelease = gate(), startEntered = gate(), startRelease = gate(), started = gate(), finish = gate();
  let holdMetadata = false, holdPreflight = false, holdStart = false, metadataHeld = false;
  let historyReads = 0, executions = 0, claims = 0;
  let scheduled = false, backgroundBusy = false;
  const priorMessages: any[] = [], segments: any[] = [];
  const messages: any[] = [];
  const queued: any = { id: "durable-note", revision: 1, dispatchState: "pending", displayText: "Saved quick note", promptText: "Saved quick note", messageText: "Saved quick note", images: [], attachmentPaths: [], createdAt: "2026-01-01T00:00:00.000Z" };
  let queue = [queued];
  const shared: any = {
    clients: new Set(), liveEvents: [], turnInFlight: 0, scheduledTurn: false,
    session: {
      id: "conversation", messages, status: () => ({}), settings: () => ({}), isBusy: () => shared.turnInFlight > 0,
      // A dispatch watches the session for the answer while a message waits behind it.
      subscribe: () => () => {},
      preflight: async () => { preflightEntered.release(); if (holdPreflight) await preflightRelease.promise; },
      prompt: async ({ beforeStart, onStarted }: any) => {
        executions++;
        startEntered.release();
        if (holdStart) await startRelease.promise;
        await beforeStart();
        messages.push({ id: "user-1", role: "user", text: queued.promptText, timestamp: queued.createdAt });
        shared.turnStartedAt = queued.createdAt;
        shared.liveEvents = [{ type: "agent_start" }];
        onStarted();
        started.release();
        await finish.promise;
        shared.liveEvents = [];
        shared.turnStartedAt = undefined;
      },
    },
  };
  const frames: any[] = [];
  const listeners = new Map<string, (raw?: Buffer) => void>();
  const socket = { on: (type: string, listener: (raw?: Buffer) => void) => listeners.set(type, listener), readyState: 1, frames };
  const options: any = { socket, project: { id: "project" }, engine: "pi", sessionId: "conversation", conversationId: "conversation", cwd: "/synthetic", accountIds: [], readOnly: false, ownership: {}, autoStartPrompt: null };
  const mocks: Record<string, any> = {
    retryDelivery: (_request: string, _automation: boolean, _team: boolean, run: () => Promise<void>) => run(),
    reliabilityDatabase: () => ({ prepare: () => ({ run() {} }) }),
    fixedPrompt: (session: any, input: any) => session.prompt(input),
    latestPoolAttempts: () => [], turnAttempts: () => [],
    resourceOwner: () => undefined, flags: {}, getProjectLock: async () => null,
    withoutAutomationProfile: (action: () => any) => action(),
    runAsAccount: (_account: unknown, action: () => any) => action(), actingAccount: () => undefined,
    runWithAutomationProfile: (_assignment: unknown, action: () => any) => action(),
    queuedSettingsSchema: { parse: (value: any) => value }, socketMessageSchema: { parse: (value: any) => value },
    getConversationRecord: async () => ({ conversationId: "conversation", ...(scheduled ? { cronTaskId: "schedule" } : {}) }),
    getClusterNode: async () => ({ id: "local" }),
    findHarnessSession: () => shared, openHarnessSession: async () => shared,
    attachHarnessClient: (s: any, client: any) => s.clients.add(client),
    detachHarnessClient: (s: any, client: any) => s.clients.delete(client),
    measureOperation: (_: string, action: () => any) => action(),
    readQueueSettings: () => null,
    readRoutingState: () => ({ mode: "auto", scope: null }),
    conversationTranscriptPayload: async (_p: any, _e: any, _s: any, _l: any, history: any[]) => { historyReads++; return { messages: structuredClone([...priorMessages, ...history]), segments }; },
    historyBeforeLiveTurn: (history: any[]) => shared.liveEvents.length && shared.turnStartedAt ? history.filter(m => m.role === "user") : history,
    buildHandoffContext: () => "prior segment context",
    scheduledReportMessages: (history: any[], idle: boolean) => idle ? history : [],
    attachMessageAuthors: (_p: any, _c: any, history: any[]) => history,
    attachAutoReplies: async (_p: any, _c: any, history: any[]) => history,
    // The automatic responder wrote nothing in this conversation.
    autoReplyOf: () => undefined,
    listTurnFailures: () => [], withTurnFailures: (history: any[]) => history,
    harnessSessionBusy: () => shared.turnInFlight > 0 || backgroundBusy,
    harnessStatus: (s: typeof shared) => s.session.status(),
    conversationWaitActive: () => false, conversationWaitView: () => undefined,
    getConversationGoal: async () => {
      if (holdMetadata && !metadataHeld) { metadataHeld = true; metadataRead.release(); await metadataRelease.promise; }
      return undefined;
    },
    getAutoRespond: async () => undefined,
    activeRoutingConfig: () => null, routingConfigDatabase: () => ({}),
    // No cluster subscription pool is assigned to the project.
    clusterV2Database: async () => ({}), clusterOfAssistantsProject: () => undefined, memberClusterSubscriptionPools: () => [], poolMemberCompatible: (engine: string, provider: string) => engine === "claude" ? provider === "claude" : engine === "pi", resolveClusterSubscriptionPools: () => [],
    // No profile is chosen, so a turn shows this machine's own sign-in.
    projectProviderProfile: async () => undefined,
    summaryPolicyNow: async () => ({ updates: "manual", writer: { source: "automatic" }, from: { kind: "node" } }),
    summaryPolicyView: () => ({ updates: "manual", writer: "automatic", from: "this machine" }),
    storedDigest: () => undefined, requestDigestQuietly: () => {}, conversationLiveModel: () => ({ harnessId: "pi" }),
    getSettings: () => ({ conversationCommands: [], digestAttachments: false }),
    // Naming the conversation after a turn is its own job (conversation-naming.ts); here nobody's labels and nothing to name.
    personalSettings: () => ({ conversationLabels: [] }), nameConversationAfterTurn: async () => false,
    listConversationSegments: async () => [],
    send: (client: any, frame: any) => { if (client.readyState === 1) client.frames.push(structuredClone(frame)); },
    promptQueuePaused: () => false,
    listQueuedPrompts: () => queue,
    assertQueuedPromptEditor: () => {}, takesOverQueuedPrompt: () => false,
    isScheduledPromptText: () => false,
    requireLocalConversationOwner: async () => {}, markHarnessInput: () => {},
    catchUpGitHead: async () => {}, genericSecretEnvironment: () => ({}),
    queuedAttachments: async () => ({ text: queued.promptText, images: [] }),
    beginQueuedPrompt: () => { queued.dispatchState = "starting"; return true; },
    claimQueuedPrompt: () => { claims++; queue = []; return true; },
    saveDifficulty: () => {}, authoredPromptText: (_p: any, _c: any, text: string) => text,
    sendHarnessStatus: () => {},
    // No turn here fails with a gateway error, so nothing is continued.
    pauseGatewayContinue: () => {}, forgetGatewayContinue: () => {}, scheduleGatewayContinue: () => {},
    // No Guardian review is open on the conversation.
    withGuardianBypass, onGuardianEvent: () => () => {}, pendingGuardianReviews: () => [], decideGuardianReview: () => false, cancelGuardianReviews: () => {},
    DEFAULT_AUTO_RESPOND_INSTRUCTIONS: "", DEFAULT_AUTO_RESPOND_STOP_INSTRUCTIONS: "",
    // This attachment fixture is an ordinary personal conversation, not a team assignment.
    teamQueuedTurn: async () => undefined, teamConversation: async () => undefined, AssignmentStoppedError: class extends Error {},
    // Asking other assistants isn't part of attaching to a conversation.
    JOINT_BOB_AGENT_TOOL_NAMES: [], promptStarted: () => {}, promptEnded: () => {},
    // An ordinary public conversation: nothing about it is kept private.
    // An ordinary project, without AI-DLC.
    hasProjectAidlcConfig: () => false,
    hasAssessment: () => false,
    conversationPrivacy: () => undefined, keepConversationPrivate: () => {}, privateAttachmentCwd: (sessionId: string) => `/private/${sessionId}`,
    ...overrides,
  };
  const exports: any = {};
  vm.runInThisContext(`(function(require, exports) { ${compiled}\n})`)((name: string) => name.startsWith("node:") || name === "ws" ? require(name) : new Proxy(mocks, { get(target, key: string) { if (key in target) return target[key]; throw new Error(`Unexpected boundary ${name}:${key}`); } }), exports);
  const connection = { ...options, shared };
  return { shared, queued, frames, exports, options, connection, metadataRead, metadataRelease, preflightEntered, preflightRelease, startEntered, startRelease, started, finish,
    holdMetadata: () => { holdMetadata = true; }, holdPreflight: () => { holdPreflight = true; }, holdStart: () => { holdStart = true; }, historyReads: () => historyReads,
    executions: () => executions, claims: () => claims,
    addPriorSegment: () => { priorMessages.push({ role: "assistant", text: "prior reply" }); segments.push({ sessionId: "prior" }, { sessionId: "conversation" }); },
    scheduledReport: () => { scheduled = true; backgroundBusy = true; messages.push({ role: "assistant", text: "terminal report" }); },
    finishBackground: () => { backgroundBusy = false; },
    closeSocket: () => { socket.readyState = 3; listeners.get("close")?.(); },
    // A command arriving on the attached socket, answered the way the page sees it.
    receive: (frame: unknown) => listeners.get("message")!(Buffer.from(JSON.stringify(frame))),
  };
}
test("execution-only attach skips browser history before accepting a scheduled prompt", async () => {
  const f = fixture({
    conversationTranscriptPayload: async () => { throw new Error("A scheduled controller must not load browser history"); },
  });
  f.options.controlOnly = true;
  f.shared.session.messages.push({ role: "assistant", text: "Prior monitor report" });
  await f.exports.attachHarnessChat(f.options);
  const ready = f.frames.find(frame => frame.type === "ready");
  assert.ok(ready, "a reused monitor must become ready without preparing its historical reports");
  assert.deepEqual(ready.messages, []);
  assert.equal(f.shared.session.messages.length, 1, "execution context stays intact");
  f.closeSocket();
});

test("execution-only attach still imports prior segments for an empty switched session", async () => {
  const f = fixture();
  f.options.controlOnly = true;
  f.addPriorSegment();
  await f.exports.attachHarnessChat(f.options);
  const connection = [...f.exports.harnessChatConnections][0];
  assert.equal(connection.handoffContext, "prior segment context");
  assert.ok(f.frames.some(frame => frame.type === "ready"));
  f.closeSocket();
});

for (const peerReadOnly of [true, false]) test(`read-only attach ${peerReadOnly ? "blocks" : "allows"} summary runs when peer run access is ${peerReadOnly ? "denied" : "allowed"}`, async () => {
  let summaryRequests = 0;
  const f = fixture({
    summaryPolicyNow: async () => ({ updates: "each-message", writer: { source: "automatic" }, from: { kind: "node" } }),
    storedDigest: () => ({ summary: "Existing summary", turns: 1, messages: 2 }),
    requestDigestQuietly: () => { summaryRequests++; },
  });
  f.options.readOnly = true;
  f.options.peerReadOnly = peerReadOnly;
  await f.exports.attachHarnessChat(f.options);
  assert.equal(summaryRequests, peerReadOnly ? 0 : 1, "opening a denied peer's history must not request a summary agent");
  const connection = [...f.exports.harnessChatConnections][0];
  const refresh = f.exports.handleHarnessChatMessage(connection, Buffer.from(JSON.stringify({ type: "refreshDigest" })));
  if (peerReadOnly) await assert.rejects(refresh, /This node does not accept runs from other nodes/);
  else await refresh;
  assert.equal(summaryRequests, peerReadOnly ? 0 : 2, "manual refresh must obey run permission too");
  assert.equal(f.frames.find(frame => frame.type === "ready").digest.summary, "Existing summary", "stored summaries remain viewable");
  f.closeSocket();
});

// A Pi session keeps a model picked on a pool for the next attempt without signing in; even if that fails, the conversation opens.
for (const pooled of [true, false]) test(`opening saved model settings ${pooled ? "shows a pooled Pi pick without blocking the open" : "configures an individual profile"}`, async () => {
  const saved = { harnessId: "pi", provider: "anthropic", modelId: "saved-model", reasoning: "high" };
  let configured = 0;
  const f = fixture({
    readQueueSettings: () => saved,
    actingAccount: () => ({ accountId: "viewer" }),
    projectClusterIds: () => [],
    resolveSubscriptionChoice: () => pooled ? { kind: "pool", pool: { id: "pool", name: "Pool", fallbackModels: {} } } : undefined,
    poolCandidates: () => [],
  });
  f.shared.session.settings = () => ({ provider: "anthropic", modelId: "old-model", reasoning: "high" });
  f.shared.session.configure = async () => {
    configured++;
    if (pooled) throw new Error("Selected subscription pool requires pool-aware execution");
  };
  await f.exports.attachHarnessChat(f.options);
  assert.equal(configured, 1);
  assert.ok(f.frames.some(frame => frame.type === "ready"));
  f.closeSocket();
});

for (const homeNodeId of [null, "phone-node"]) test(`opening through a peer restores the ${homeNodeId ? "project owner's" : "twin user's"} pool context`, async () => {
  const { actingAccount, runAsAccount } = await import("../src/account-context.js");
  const accountId = homeNodeId ? "project-owner" : "viewer";
  let openedAs: string | undefined;
  const f = fixture({
    actingAccount, runAsAccount,
    ownerAsActor: (id: string) => ({ accountId: id, username: id, role: "member", homeNodeId: null, isRemoteLogin: false }),
    resourceOwner: () => "project-owner",
    openHarnessSession: async () => {
      openedAs = actingAccount()?.accountId;
      assert.equal(openedAs, accountId, "startup must resolve the same pool account as a turn, before setting the saved model");
      return f.shared;
    },
  });
  f.options.author = { accountId: "viewer", username: "viewer", homeNodeId };
  try {
    await runAsAccount(undefined, () => f.exports.attachHarnessChat(f.options));
    assert.equal(openedAs, accountId);
    assert.ok(f.frames.some(frame => frame.type === "ready"));
    assert.equal(f.executions(), 0, "opening a conversation must not replay its queued work");
  } finally { f.closeSocket(); }
});

function visiblePromptCount(frames: any[]): number {
  // Same identity rules as socket.js: ready replaces history, queue snapshots retain IDs,
  // promptStarted clears the queued mark without removing the user bubble.
  let history = 0;
  const queued = new Set<string>();
  for (const frame of frames) {
    if (frame.type === "ready") { history = frame.messages.filter((m: any) => m.role === "user").length; queued.clear(); }
    if (frame.type === "queuedPrompts") {
      const ids = new Set<string>(frame.prompts.map((p: any) => p.id));
      for (const id of queued) if (!ids.has(id)) queued.delete(id);
      for (const id of ids) queued.add(id);
    }
    if (frame.type === "promptStarted" && queued.delete(frame.queueId)) history++;
  }
  return history + queued.size;
}

test("attach rebuilds empty history when a durable quick note starts during metadata reads", async () => {
  const f = fixture();
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  assert.equal(f.historyReads(), 1);
  assert.equal(f.shared.session.messages.length, 0, "attach captured the empty pre-start history");
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.started.promise;
  assert.equal(f.shared.session.messages.length, 1, "runtime persisted user before onStarted");
  f.metadataRelease.release();
  try {
    await attach;
    const ready = f.frames.find(frame => frame.type === "ready");
    assert.equal(ready.messages.filter((m: any) => m.role === "user").length, 1, "ready must not lose the user whose durable queue entry was claimed during attach");
    assert.equal(visiblePromptCount(f.frames), 1, "ready plus queue/replay must contain exactly one user");
  } finally { f.finish.release(); await dispatch; }
});

for (const phase of ["preflight", "starting"] as const) test(`attach keeps durable prompt during ${phase} until onStarted`, async () => {
  const f = fixture();
  if (phase === "preflight") f.holdPreflight();
  else f.holdStart();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await (phase === "preflight" ? f.preflightEntered.promise : f.startEntered.promise);
  assert.equal(f.queued.dispatchState, phase === "preflight" ? "pending" : "starting");
  try {
    await f.exports.attachHarnessChat(f.options);
    assert.equal(visiblePromptCount(f.frames), 1, "starting but unclaimed durable prompt must survive reconnect");
    f.exports.refreshHarnessPromptQueue(f.connection);
    assert.equal(visiblePromptCount(f.frames), 1, "repeated queue snapshots preserve the existing bubble by queue ID");
    f.preflightRelease.release();
    f.startRelease.release();
    await f.started.promise;
    assert.equal(visiblePromptCount(f.frames), 1, "onStarted must retain exactly one prompt");
  } finally { f.preflightRelease.release(); f.startRelease.release(); f.finish.release(); await dispatch; }
});

test("visible starting prompt remains fenced against mutation and duplicate dispatch", async () => {
  const f = fixture();
  f.holdStart();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.startEntered.promise;
  try {
    await f.exports.attachHarnessChat(f.options);
    assert.equal(visiblePromptCount(f.frames), 1);
    for (const type of ["editQueuedPrompt", "cancelQueuedPrompt", "swapQueuedPrompts", "mergeQueuedPrompts"]) {
      await assert.rejects(f.exports.handleHarnessChatMessage(f.connection, Buffer.from(JSON.stringify({
        type, queueId: f.queued.id, queueRevision: 1, message: "changed", queueItems: [{ id: f.queued.id, revision: 1 }],
      }))), type === "cancelQueuedPrompt" ? /Queued prompt is already starting; use Stop/ : /Queued (prompts?|message).*changed/, `${type} must not mutate an in-flight start`);
    }
    await assert.rejects(f.exports.dispatch(f.connection, f.queued), /start is uncertain/);
    assert.equal(f.claims(), 0, "no false claim while runtime start is held");
    assert.equal(f.executions(), 1);
    assert.equal(f.queued.promptText, "Saved quick note");
    f.startRelease.release();
    await f.started.promise;
    assert.equal(f.claims(), 1);
    assert.equal(f.executions(), 1);
    assert.equal(visiblePromptCount(f.frames), 1);
  } finally { f.startRelease.release(); f.finish.release(); await dispatch; }
});

test("deleting a prompt that has just started is a warning for the page, not a logged fault", async () => {
  // The failure handler tells these refusals apart from faults by class.
  const f = fixture({ ConversationOwnershipError: class extends Error {}, QueuedPromptEditorError: class extends Error {}, chatErrorMessage: (error: Error) => error.message });
  f.holdStart();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.startEntered.promise;
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("Chat command failed in ")) logged.push(args);
    else consoleError(...args);
  };
  try {
    await f.exports.attachHarnessChat(f.options);
    // The page still showed the prompt as queued when the person tapped Delete.
    f.receive({ type: "cancelQueuedPrompt", queueId: f.queued.id, queueRevision: 1 });
    for (let turn = 0; turn < 100 && !f.frames.some(frame => frame.type === "error"); turn++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.frames.filter(frame => frame.type === "error"), [{ type: "error", error: "Queued prompt is already starting; use Stop to end its turn", warning: true }]);
    assert.deepEqual(logged, [], "a correct refusal must not reach the error reports");
  } finally {
    console.error = consoleError;
    f.startRelease.release(); f.finish.release(); await dispatch;
  }
});

test("deleting a queued prompt the page showed with an old status is a warning for the page, not a logged fault", async () => {
  const f = fixture({
    ConversationOwnershipError: class extends Error {}, QueuedPromptEditorError: class extends Error {}, chatErrorMessage: (error: Error) => error.message,
    // A first tap on Delete already removed it, so the store refuses the second one.
    cancelQueuedPrompt: () => null,
  });
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("Chat command failed in ")) logged.push(args);
    else consoleError(...args);
  };
  try {
    await f.exports.attachHarnessChat(f.options);
    f.receive({ type: "cancelQueuedPrompt", queueId: f.queued.id, queueRevision: 1 });
    for (let turn = 0; turn < 100 && !f.frames.some(frame => frame.type === "error"); turn++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.frames.filter(frame => frame.type === "error"), [{ type: "error", error: "Queued message changed. Its status has been updated; try again if it is still queued.", warning: true }]);
    assert.deepEqual(logged, [], "a correct refusal must not reach the error reports");
  } finally {
    console.error = consoleError;
  }
});

test("a write fenced by an ownership conflict is a warning beside the ownership banner, not an error report", async () => {
  class ConversationOwnershipError extends Error {
    constructor(readonly ownership: unknown) { super("Conversation ownership is conflicted; writes are fenced"); }
  }
  // Two machines claim the conversation at the same epoch, so this node refuses every write.
  const conflict = { engine: "pi", sessionId: "conversation", ownerNodeId: "local", epoch: 1, status: "conflict", transferToNodeId: "peer" };
  const f = fixture({
    ConversationOwnershipError, QueuedPromptEditorError: class extends Error {}, chatErrorMessage: (error: Error) => error.message,
    requireLocalConversationOwner: async () => { throw new ConversationOwnershipError(conflict); },
    describeConversationOwner: async () => ({ nodeId: "peer", nodeName: "Homeserver", status: "conflict" }),
    // A plain message, not a goal command.
    parseBobGoalCommand: () => null,
  });
  await f.exports.attachHarnessChat(f.options);
  f.receive({ type: "prompt", message: "Continue" });
  for (let turn = 0; turn < 100 && !f.frames.some(frame => frame.type === "ownership"); turn++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.frames.filter(frame => frame.type === "error"), [{ type: "error", error: "Conversation ownership is conflicted; writes are fenced", warning: true }]);
  assert.deepEqual(f.frames.filter(frame => frame.type === "ownership"), [{ type: "ownership", ownership: { nodeId: "peer", nodeName: "Homeserver", status: "conflict" } }]);
  f.closeSocket();
});

test("a prompt sent while the node prepares an update is a warning, not an error report", async () => {
  const f = fixture({
    // The node began preparing to restart before the page heard it is restarting.
    flags: { updatePreparing: true },
    ConversationOwnershipError: class extends Error {}, QueuedPromptEditorError: class extends Error {}, chatErrorMessage: (error: Error) => error.message,
    parseBobGoalCommand: () => null,
    // None of the other expected refusals apply.
    guardianRefused: () => false, relayGaveNoAnswer: () => false, profileSignInRejected: () => false, usageLimitReached: () => false,
  });
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("Chat command failed in ")) logged.push(args);
    else consoleError(...args);
  };
  try {
    await f.exports.attachHarnessChat(f.options);
    f.receive({ type: "prompt", message: "Continue" });
    for (let turn = 0; turn < 100 && !f.frames.some(frame => frame.type === "error"); turn++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.frames.filter(frame => frame.type === "error"), [{ type: "error", error: "Joint Bob is restarting for an update; send this again once it reconnects", warning: true }]);
    assert.deepEqual(logged, [], "the update fence must not reach the error reports");
  } finally {
    console.error = consoleError;
    f.closeSocket();
  }
});

test("already attached client keeps one prompt through starting and claim", async () => {
  const f = fixture();
  await f.exports.attachHarnessChat(f.options);
  assert.equal(visiblePromptCount(f.frames), 1);
  f.holdStart();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.startEntered.promise;
  try {
    f.exports.refreshHarnessPromptQueue(f.connection);
    assert.equal(visiblePromptCount(f.frames), 1);
    f.startRelease.release();
    await f.started.promise;
    assert.equal(visiblePromptCount(f.frames), 1);
    assert.equal(f.frames.filter(frame => frame.type === "promptStarted").length, 1);
  } finally { f.startRelease.release(); f.finish.release(); await dispatch; }
});

test("a turn without a pool says which sign-in it uses while it runs, then forgets it", async () => {
  const f = fixture();
  await f.exports.attachHarnessChat(f.options);
  f.holdStart();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.startEntered.promise;
  try {
    assert.deepEqual(f.frames.find(frame => frame.type === "turnConnection"), { type: "turnConnection", queueId: f.queued.id, profile: { label: "this machine's sign-in" } });
    assert.deepEqual(f.connection.shared.turnConnection, { profile: { label: "this machine's sign-in" } }, "a page that opens mid-turn reads it from ready");
  } finally { f.startRelease.release(); f.finish.release(); await dispatch; }
  assert.equal(f.connection.shared.turnConnection, null, "cleared once the turn ends");
});

test("attach rebuilds when the turn completes before ready", async () => {
  const f = fixture();
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.started.promise;
  f.finish.release();
  await dispatch;
  f.metadataRelease.release();
  await attach;
  assert.equal(visiblePromptCount(f.frames), 1);
  assert.equal(f.frames.find(frame => frame.type === "ready").messages.length, 1);
});

test("discarded empty-segment snapshot cannot retain stale handoff context", async () => {
  const f = fixture();
  f.addPriorSegment();
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.started.promise;
  f.metadataRelease.release();
  try {
    await attach;
    const attached = [...f.exports.harnessChatConnections].find((c: any) => c.socket === f.options.socket) as any;
    assert.equal(attached.handoffContext, null, "a discarded empty snapshot must not prepend prior context to the next user turn");
    assert.equal(visiblePromptCount(f.frames), 1);
  } finally { f.finish.release(); await dispatch; }
});

test("background work finishing during attach reveals the terminal scheduled report", async () => {
  const f = fixture();
  f.scheduledReport();
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  f.finishBackground();
  f.metadataRelease.release();
  await attach;
  assert.deepEqual(f.frames.find(frame => frame.type === "ready").messages, [{ role: "assistant", text: "terminal report" }]);
  assert.equal(f.historyReads(), 2, "busy transition must rebuild scheduled projection without turn or input changes");
});

test("disconnect during metadata reads cleans up without retrying a changed snapshot", async () => {
  const f = fixture();
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  f.closeSocket();
  f.shared.session.messages.push({ role: "user", text: "arrived after disconnect" });
  f.metadataRelease.release();
  await attach;
  assert.equal(f.historyReads(), 1, "closed clients must not restart snapshot work");
  assert.equal(f.shared.clients.size, 0, "closed socket must leave the shared session");
  assert.equal(f.exports.harnessChatConnections.size, 0, "closed connection must leave the broadcast set");
  assert.equal(f.frames.some(frame => frame.type === "ready"), false);
});

test("assistant deltas during metadata reads do not restart or block attach", async () => {
  const f = fixture();
  const dispatch = f.exports.dispatch(f.connection, f.queued);
  await f.started.promise;
  f.holdMetadata();
  const attach = f.exports.attachHarnessChat(f.options);
  await f.metadataRead.promise;
  const subscribedBeforeSnapshot = f.shared.clients.has(f.options.socket);
  f.shared.liveEvents.push({ type: "textDelta", text: "still running" });
  f.shared.session.messages.push({ id: "assistant-1", role: "assistant", text: "still running" });
  f.metadataRelease.release();
  try {
    await attach;
    assert.equal(subscribedBeforeSnapshot, false, "an opening socket must not receive runtime events before its snapshot");
    assert.equal(f.historyReads(), 1, "assistant stream alone must not invalidate history");
    assert.equal(visiblePromptCount(f.frames), 1);
    const readyIndex = f.frames.findIndex(frame => frame.type === "ready");
    assert.equal(f.frames[readyIndex].liveReplayCount, 2);
    assert.deepEqual(f.frames.slice(readyIndex + 1, readyIndex + 3), [
      { type: "agent_start" },
      { type: "textDelta", text: "still running" },
    ]);
  } finally { f.finish.release(); await dispatch; }
});
