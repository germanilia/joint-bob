import { limitUntil, modelResult, reliabilityDatabase, turnAttempts } from "../src/provider-profiles/pool-health.js";
import { retryDelivery, fixedPrompt, runOrderedPool } from "../src/server/ordered-pool.js";
import { alertEpisode } from "../src/provider-profiles/pool-health.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { decodeAuthor, encodeAuthor } from "../src/message-authors.js";
import { assertQueuedPromptEditor, QueuedPromptEditorError } from "../src/prompt-queue.js";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { actingAccount, asNode, runAsAccount } from "../src/account-context.js";
import { automationProfileContext, poolProfileContext, withAutomationProfile, withPoolProfile, withoutAutomationProfile } from "../src/provider-profiles/context.js";
import { PoolAttemptFailure, classifyPoolAttemptFailure, usageLimitReached, memberModelLadder, resolvePoolModelSettings, resolvePoolSwitchModel, runOnModels, runPoolAttempts } from "../src/provider-profiles/pool-execution.js";
import { ConversationOwnershipError } from "../src/conversation-ownership.js";
import { isBobsOwnPrompt } from "../src/control-center/review-check.js";
import { withGuardianBypass } from "../src/guardian/bypass.js";
import { poolMemberCompatible } from "../src/provider-profiles/pool-sharing.js";
import { piModelAllowed } from "../src/pi-model-policy.js";
import { socketMessageSchema } from "../src/server/schemas.js";
import { BudgetExceededError } from "../src/budgets.js";

const require = createRequire(import.meta.url);
function load(file: string, dependencies: Record<string, any>, extra = ""): any {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports: any = {};
  vm.runInThisContext(`(function(require, exports) { ${compiled}\n${extra}\n})`)(
    (name: string) => name.startsWith("node:") || name === "ws" || name === "zod" ? require(name) : dependencies, exports);
  return exports;
}
const actor = (accountId: string) => ({ accountId, username: accountId, role: "member" as const, isRemoteLogin: false, homeNodeId: null });
const author = (accountId: string, homeNodeId: string | null = null) => ({ accountId, username: accountId, email: null, homeNodeId });

/** Cross the real signed-socket identity boundary without opening a listener or an agent. */
async function bobPromptAuthor(accountId: string) {
  let url: URL | undefined;
  const dependencies: Record<string, any> = {
    actingAccount, runAsAccount, encodeAuthor,
    server: { address: () => ({ port: 1234 }) }, getClusterNode: async () => ({ id: "node" }),
    runtimeSocketHeaders: async () => ({}), personalContinuationAllowed: async () => true, registerBobAction: () => {},
    authSessionEvents: new EventEmitter(), webSocketServer: new EventEmitter(), onPhonePolicyChanged: () => {},
    clusterV2Database: async () => ({}), isTrustedTwin: () => false,
  };
  const socket = load("server/conversation-prompt.ts", dependencies, "exports.localChatSocket = localChatSocket;");
  dependencies.queueConversationPrompt = async (options: any) => { url = (await socket.localChatSocket(options)).url; };
  const review = load("server/control-center-review-check.ts", dependencies, "exports.push = push;");
  await review.push(actor(accountId), { projectId: "project", conversationId: "conversation", sessionId: "conversation", engine: "claude" }, "Work remains");
  assert.ok(url);
  assert.equal(url.searchParams.has("automationProfile"), false, "Bob's push stays editable, not an automation-owned prompt");
  const receiver = load("server/chat-socket.ts", dependencies, "exports.peerAuthor = peerAuthor;");
  const decoded = decodeAuthor(url.searchParams.get("author"));
  assert.ok(decoded, "the signed socket carries a valid author");
  return receiver.peerAuthor("node", decoded);
}

type Selection = "profile" | "pool" | "relay-pool";
function fixture(selection: Selection, failure?: string) {
  const calls: Array<{ account: string | undefined; profile: string; text: string }> = [], events: any[] = [];
  const lookups: any[] = [];
  const profiles = ["first", "second"].map(id => ({ id, profileId: id, provider: "claude", label: id }));
  const pool = { id: "pool", name: "configured-pool", fallbackModels: {}, members: profiles };
  const queued: any = { id: "queued", dispatchState: "pending", revision: 1, promptText: "Do the work", displayText: "Do the work", images: [], attachmentPaths: [], settings: null, author: author("writer") };
  let queue = [queued], completed = false, blocked = "", restored = 0;
  let settings = { provider: "claude", modelId: "opus", reasoning: "high" };
  const listeners = new Set<(event: any) => void>();
  const selectedProfile = () => {
    const member = poolProfileContext();
    if (member) return member.profileId;
    const automation = automationProfileContext();
    if (automation?.profileId) return automation.profileId;
    if (selection !== "profile") throw new Error("Selected subscription pool requires pool-aware execution");
    return `${automation?.accountId ?? actingAccount()?.accountId}-profile`;
  };
  const session: any = {
    id: "conversation", messages: [], isBusy: () => false, status: () => ({}), settings: () => settings,
    configure: async (value: typeof settings) => { selectedProfile(); settings = value; },
    preflight: async () => { selectedProfile(); },
    subscribe: (listener: (event: any) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    checkpointPoolAttempt: async () => ({}), restorePoolAttempt: async () => { restored++; },
    prompt: async (input: any) => {
      await input.beforeStart?.();
      const profile = selectedProfile();
      calls.push({ account: automationProfileContext()?.accountId ?? actingAccount()?.accountId, profile, text: input.text });
      if (failure) throw new Error(failure);
      if (profile === "first") throw new Error("You've hit your 5-hour limit");
      input.onStarted?.();
      session.messages.push({ role: "assistant", text: "Finished.\nBOB_GOAL_COMPLETE" });
    },
  };
  const shared: any = { engine: "claude", projectId: "project", conversationId: "conversation", session, turnInFlight: 0, clients: new Set() };
  const connection: any = { engine: "claude", project: { id: "project", type: "workspace" }, conversationId: "conversation", cwd: "/synthetic", shared, author: author("viewer"), socket: {}, readOnly: false };
  const dependencies: Record<string, any> = {
    // An ordinary public conversation: nothing about it is kept private.
    conversationPrivacy: () => undefined, keepConversationPrivate: () => {}, privateAttachmentCwd: (sessionId: string) => `/private/${sessionId}`,
    withGuardianBypass, flags: {}, onGuardianEvent: () => {}, actingAccount, asNode, runAsAccount, withPoolProfile, withoutAutomationProfile, automationProfileContext,
    runPoolAttempts, runOnModels, memberModelLadder, PoolAttemptFailure, classifyPoolAttemptFailure, usageLimitReached, resolvePoolModelSettings, resolvePoolSwitchModel, ConversationOwnershipError, QueuedPromptEditorError, piModelAllowed,
    listHarnessModels: async () => [{ provider: "claude", id: "opus", thinkingLevels: ["high"] }],
    nearestReasoning: (_levels: string[], reasoning: string) => reasoning,
    ownerAsActor: actor, resourceOwner: () => "project-owner",
    runWithAutomationProfile: (input: any, work: () => any) => withAutomationProfile({ accountId: input.creatorAccountId, profileId: input.providerProfileId }, work),
    retryDelivery, fixedPrompt, reliabilityDatabase, turnAttempts, limitUntil, drainStops:new Map(), alertEpisode, poolMemberCompatible, getClusterNode: async () => ({ id: "node", name: "Execution Mac" }), clusterV2Database: async () => ({}), projectClusterIds: () => ["cluster"],
    getSharingCluster: () => ({ name: "Contigos" }),
    getMembershipSnapshot: () => ({ body: { members: [{ nodeId: "node", name: "Homeserver" }] } }),
    getProject: async () => connection.project,
    clusterOfAssistantsProject: () => undefined, memberClusterSubscriptionPools: () => [], resolveClusterSubscriptionPools: () => selection === "relay-pool" ? [{ poolId: "pool", poolOwnerNodeId: "node", clusterId: "cluster", manifest: pool }] : [],
    resolveSubscriptionChoice: (account: string, provider: string, scope: any, usage: string) => {
      lookups.push({ account, provider, scope, usage });
      return selection === "pool" ? { kind: "pool", pool } : undefined;
    },
    poolCandidates: () => profiles, automationFallbackPool: () => undefined, projectProviderProfile: async () => ({ label: selectedProfile() }),
    automationSelectablePool: (selected: { automation?: boolean }) => selected.automation === true,
    conversationWaitActive: () => false, getAutoRespond: async () => undefined, findHarnessSession: () => shared,
    teamQueuedTurn: async () => undefined, teamConversation: async () => undefined, AssignmentStoppedError: class extends Error {}, StoppedForUpdateError: class extends Error {},
    getSettings: () => ({ digestAttachments: false, conversationDefaults: { claude: { provider: "claude", modelId: "opus", thinkingLevel: "high" } } }), markHarnessInput: () => {},
    activeRoutingConfig: () => null, routingConfigDatabase: () => ({}), readQueueSettings: () => null,
    readRoutingState: () => ({ mode: "auto", scope: null }), setRoutingMode: () => {}, assertAllocationRecovery: async () => {},
    prepareConversationAllocation: async (_connection: unknown, _queued: unknown, ownerId: string) => {
      assert.equal(ownerId, queued.automationProfile?.accountId ?? actingAccount()?.accountId, "allocation follows the paying actor, not the project owner");
      return null;
    },
    getProjectLock: async () => undefined, conversationBelongsToDoneTask: async () => false,
    claudeSessionFilePath: () => "/synthetic/conversation.jsonl",
    beginTurnRecovery: async () => () => {}, trackRecoveryTools: async () => () => {},
    completeUpdateRecovery: async () => {}, failUpdateRecovery: async () => {}, BudgetExceededError,
    requireLocalConversationOwner: async () => {}, listConversationSegments: async () => [],
    catchUpGitHead: async () => {}, genericSecretEnvironment: () => ({}),
    queuedAttachments: async () => ({ text: queued.promptText, images: [] }),
    promptQueuePaused: () => false, guardianRefused: () => false, relayGaveNoAnswer: () => false, profileSignInRejected: () => false,
    listQueuedPrompts: () => queue, beginQueuedPrompt: () => true,
    claimQueuedPrompt: () => { queue = []; return true; }, resetQueuedPromptAttempt: () => {},
    queuedSettingsSchema: { parse: (value: unknown) => value },
    promptStarted: () => {}, promptEnded: () => {}, saveDifficulty: () => {}, recordQueueSettings: () => {},
    authoredPromptText: (_project: string, _conversation: string, text: string) => text,
    recordMessageAuthor: () => {}, personalAssistantSettings: async () => undefined,
    // The automatic responder wrote none of these prompts.
    autoReplyOf: () => undefined, isBobsOwnPrompt,
    isScheduledPromptText: () => false, internalTaskPrompt: (_event: string, text: string) => text,
    send: (_socket: unknown, event: unknown) => { events.push(event); }, sendHarnessStatus: () => {}, broadcastToProject: () => {}, pauseGatewayContinue: () => {}, forgetGatewayContinue: () => {}, scheduleGatewayContinue: () => {},
    chatErrorMessage: (error: Error) => error.message, recordTurnFailure: () => ({ id: "recorded-failure" }),
    getHarnessRuntime: async () => ({ validateSettings: async () => {} }),
    getConversationGoal: async () => ({ status: "active", createdAt: "2026-11-05T00:00:00Z" }),
    goalPrompt: () => "Joint Bob goal: finish the work", goalStatusMessage: () => "Completed",
    recordConversationGoalResponse: async () => { completed = true; return { status: "completed" }; },
    blockConversationGoal: async (_project: string, _conversation: string, _at: string, error: string) => { blocked = error; return { status: "blocked" }; },
  };
  const exports = load("server/harness-chat.ts", dependencies, "exports.dispatch = dispatch; exports.runGoalTurn = runGoalTurn; exports.drainLoop = drainLoop; exports.announceTurnConnection = announceTurnConnection; exports.automaticPoolCatalogue = automaticPoolCatalogue; exports.applyAutomaticModel = (connection, models, level, defaults) => applyAutomaticModel(connection, rankPromptModels(connection, models, level, defaults, false));");
  Object.assign(dependencies, { resolveSubscriptionPool: exports.resolveSubscriptionPool, promptOnSubscriptionPool: exports.promptOnSubscriptionPool });
  Object.assign(dependencies, load("server/background-turn.ts", dependencies));
  exports.harnessChatConnections.add(connection);
  return { exports, dependencies, connection, shared, queued, calls, events, lookups, restored: () => restored, completed: () => completed, blocked: () => blocked };
}

test("pool attribution names the host and sharing cluster through member failover", async () => {
  const f = fixture("relay-pool");
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  const connections = f.events.filter(event => event.type === "turnConnection");
  assert.equal(connections.length, 2);
  for (const event of connections) {
    assert.deepEqual(event.pool, { name: "configured-pool", nodeName: "Homeserver", clusterName: "Contigos" });
  }
  assert.deepEqual(connections.map(event => event.profile.label), ["first", "second"]);
});

test("personal pool attribution names the local host without claiming cluster sharing", async () => {
  const f = fixture("pool");
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  const event = f.events.find(event => event.type === "turnConnection");
  assert.equal(event.pool.nodeName, "Execution Mac");
  assert.equal(event.pool.clusterName, undefined);
});

test("a manually pinned turn cannot queue an automatic stronger-model recovery", async () => {
  const f = fixture("profile");
  f.queued.settings = { harnessId: "claude", provider: "claude", modelId: "opus", reasoning: "high" };
  f.dependencies.prepareConversationAllocation = async () => ({ notice: "Pinned", attempt: { identity: { harness: "claude", provider: "claude", modelId: "opus", reasoning: "high" }, assessment: { complexity: 4, confidence: 1 } } });
  f.dependencies.getHarnessRuntime = async () => ({ validateSettings: async () => {}, readiness: async () => [] });
  f.dependencies.completeAllocationAttempt = async () => 0.1;
  f.dependencies.releaseAllocationAttempt = () => {};
  f.dependencies.harnessSessionBusy = () => false;
  let recoveries = 0;
  f.dependencies.nextAllocationRecovery = async () => { recoveries++; return null; };
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.equal(recoveries, 0, "manual per-turn settings also pin recovery");
});

for (const selection of ["profile", "pool", "relay-pool"] as const) {
  for (const origin of ["human", "bob-continuation", "remote-human", "automation-inherited", "automation-explicit", "internal-completion"] as const) {
    const title = selection === "relay-pool" && origin === "automation-explicit"
      ? "automation-explicit queued turn is refused when the project requires a relay-pool"
      : `${origin} queued turn uses its configured ${selection}, not the draining viewer's account`;
    test(title, async () => {
      const f = fixture(selection);
      const writer = origin === "bob-continuation" ? "a".repeat(32) : "writer";
      if (origin === "bob-continuation") {
        f.queued.author = await bobPromptAuthor(writer);
        f.connection.author = f.queued.author;
        assert.deepEqual(f.queued.author, author(writer), "Bob retains the local member's identity, not the project's owner");
        assert.doesNotThrow(() => assertQueuedPromptEditor(f.queued, writer));
        assert.throws(() => assertQueuedPromptEditor(f.queued, "unrelated-viewer"), (error) => error instanceof QueuedPromptEditorError && /Only the prompt's author/.test(error.message));
      }
      if (origin === "remote-human") f.queued.author = author("remote-writer", "remote-node");
      if (origin.startsWith("automation")) f.queued.automationProfile = { accountId: "creator", profileId: origin === "automation-explicit" ? "pinned-profile" : null, nodeId: "node" };
      if (origin === "internal-completion") f.queued.systemEventId = "completion";
      const seenTurnAccounts: Array<string | null | undefined> = [];
      const originalPrompt = f.shared.session.prompt;
      f.shared.session.prompt = async (input: any) => {
        seenTurnAccounts.push(f.shared.turnAccountId);
        return originalPrompt(input);
      };
      const run = () => runAsAccount(actor("unrelated-viewer"), () => withAutomationProfile({ accountId: "unrelated-job", profileId: "wrong-profile" }, () => f.exports.dispatch(f.connection, f.queued)));
      if (selection === "relay-pool" && origin === "automation-explicit") {
        await assert.rejects(run, /This project requires a cluster subscription pool; an automation cannot use a standalone profile here/);
        assert.equal(f.calls.length, 0);
        assert.equal(f.shared.turnInFlight, 0);
        assert.equal(f.shared.turnAccountId, null);
        assert.equal(automationProfileContext(), undefined);
        assert.equal(poolProfileContext(), undefined);
        return;
      }
      await run();
      const account = origin.startsWith("automation") ? "creator" : origin === "remote-human" ? "project-owner" : writer;
      const pooled = selection === "relay-pool" || (selection === "pool" && origin !== "automation-explicit");
      assert.deepEqual(f.calls.map(call => call.account), pooled ? [account, account] : [account]);
      assert.ok(seenTurnAccounts.length > 0 && seenTurnAccounts.every(seen => seen === account), `expected turnAccountId=${account} during ${origin} turn, saw ${JSON.stringify(seenTurnAccounts)}`);
      assert.deepEqual(f.calls.map(call => call.profile), pooled ? ["first", "second"] : [origin === "automation-explicit" ? "pinned-profile" : `${account}-profile`]);
      assert.equal(f.restored(), pooled ? 1 : 0);
      assert.equal(f.shared.turnInFlight, 0);
      assert.equal(f.shared.turnAccountId, null);
      if (origin !== "internal-completion") assert.ok(f.events.some(event => event.type === "promptCompleted"));
      assert.equal(automationProfileContext(), undefined);
      assert.equal(poolProfileContext(), undefined);
    });
  }
  test(`goal continuation uses the conversation author's ${selection}`, async () => {
    const f = fixture(selection);
    f.connection.author = author("writer");
    assert.equal(await runAsAccount(actor("unrelated-viewer"), () => f.exports.runGoalTurn(f.connection)), true);
    assert.deepEqual(f.calls.map(call => call.account), selection === "profile" ? ["writer"] : ["writer", "writer"]);
    assert.deepEqual(f.calls.map(call => call.profile), selection === "profile" ? ["writer-profile"] : ["first", "second"]);
    assert.equal(f.completed(), true);
    assert.equal(f.shared.turnInFlight, 0);
  });
}

test("local signed sockets preserve explicit authors and automation assignments without inventing a user", async () => {
  const dependency = { actingAccount, encodeAuthor, server: { address: () => ({ port: 1234 }) },
    getClusterNode: async () => ({ id: "node" }), runtimeSocketHeaders: async () => ({}) };
  const socket = load("server/conversation-prompt.ts", dependency, "exports.localChatSocket = localChatSocket;");
  const options = { projectId: "project", sessionId: "conversation", engine: "claude", label: "test" };
  const explicit = author("b".repeat(32));
  const explicitSocket = await runAsAccount(actor("a".repeat(32)), () => socket.localChatSocket({ ...options, author: explicit }));
  assert.deepEqual(decodeAuthor(explicitSocket.url.searchParams.get("author")), explicit);
  const automationProfile = { accountId: "b".repeat(32), profileId: "pinned" };
  const automated = await runAsAccount(actor("a".repeat(32)), () => socket.localChatSocket({ ...options, automationProfile }));
  assert.equal(automated.url.searchParams.has("author"), false);
  assert.deepEqual(JSON.parse(automated.url.searchParams.get("automationProfile")), automationProfile);
  const system = await asNode(() => socket.localChatSocket(options));
  assert.equal(system.url.searchParams.has("author"), false);
});

test("signed authors remain local only for this node and trusted twins", async () => {
  const dependency = { authSessionEvents: new EventEmitter(), webSocketServer: new EventEmitter(), onPhonePolicyChanged: () => {},
    clusterV2Database: async () => ({}), getClusterNode: async () => ({ id: "node" }),
    isTrustedTwin: (_db: unknown, _local: string, peer: string) => peer === "twin" };
  const receiver = load("server/chat-socket.ts", dependency, "exports.peerAuthor = peerAuthor;");
  const person = author("a".repeat(32));
  assert.deepEqual(await receiver.peerAuthor("node", person), person);
  assert.deepEqual(await receiver.peerAuthor("twin", person), person);
  assert.deepEqual(await receiver.peerAuthor("teammate", person), { ...person, homeNodeId: "teammate" });
  const visitor = { ...person, homeNodeId: "visitor-home" };
  assert.deepEqual(await receiver.peerAuthor("node", visitor), visitor);
});

test("model and reasoning picks from a relayed socket configure the session as its author", async () => {
  const f = fixture("profile");
  f.dependencies.socketMessageSchema = socketMessageSchema;
  f.shared.session.status = () => ({ availableThinkingLevels: ["high"], thinkingLevel: "high" });
  const configured: Array<string | undefined> = [];
  const configure = f.shared.session.configure;
  f.shared.session.configure = async (value: unknown) => { configured.push(actingAccount()?.accountId); return configure(value); };
  // A socket another node relays names its person only as the author; no account acts for its messages here.
  for (const message of [{ type: "setModel", provider: "claude", modelId: "opus", level: "high" }, { type: "setThinking", level: "high" }, { type: "cycleThinking" }, { type: "cycleModel" }]) {
    await asNode(() => f.exports.handleHarnessChatMessage(f.connection, Buffer.from(JSON.stringify(message))));
  }
  assert.deepEqual(configured, ["viewer", "viewer", "viewer", "viewer"], "the person's subscriptions decide the model, not this machine's own sign-in");
});

test("a pool turn restores saved settings on its first member and uses the default after switching", async () => {
  const f = fixture("pool");
  const saved = { harnessId: "claude", provider: "claude", modelId: "saved-model", reasoning: "high" };
  f.dependencies.readQueueSettings = () => saved;
  await f.exports.dispatch(f.connection, f.queued);
  assert.equal(f.shared.session.settings().modelId, "opus");
  assert.deepEqual(f.calls.map(call => call.profile), ["first", "second"]);
});

test("a compaction failure cannot strand the next queued prompt", async () => {
  const f = fixture("pool");
  Object.assign(f.dependencies, {
    getSettings: () => ({ autoCompactThreshold: 70, conversationDefaults: { claude: { provider: "claude", modelId: "opus", thinkingLevel: "high" } } }),
    getConversationGoal: async () => undefined,
    compactHarnessSession: async (_shared: unknown, compact: () => Promise<void>) => compact(),
    harnessTurnBusy: () => false, updateRecoveryPending: async () => false,
  });
  f.shared.session.status = () => ({ contextUsage: { percent: 90 } });
  f.shared.session.compact = async () => { throw new Error("Summarization failed"); };
  await f.exports.drainLoop(f.connection);
  assert.deepEqual(f.calls.map(call => call.profile), ["first", "second"]);
  assert.ok(f.events.some(event => event.type === "error" && event.nonFatal === true && /Summarization failed/.test(event.error)));
  assert.ok(f.events.some(event => event.type === "promptCompleted" && event.queueId === f.queued.id));
  assert.equal(f.dependencies.listQueuedPrompts().length, 0);
  assert.equal(f.shared.turnInFlight, 0);
});

test("an automation bound to another node cannot run here", async () => {
  const f = fixture("pool");
  f.queued.automationProfile = { accountId: "creator", profileId: null, nodeId: "other-node" };
  await assert.rejects(f.exports.dispatch(f.connection, f.queued), /another execution node/);
  assert.deepEqual(f.calls, []);
});

test("a generic pool failure is surfaced without account fallback or a stuck busy counter", async () => {
  const f = fixture("pool", "Invalid request");
  await assert.rejects(f.exports.dispatch(f.connection, f.queued), /Invalid request/);
  assert.deepEqual(f.calls.map(call => call.profile), ["first"]);
  assert.equal(f.shared.turnInFlight, 0);
  assert.ok(f.events.some(event => event.type === "promptFailed" && event.error === "Invalid request"));
});

test("a routed model runs on the first pool member and the default runs after switching", async () => {
  const f = fixture("pool");
  let saved: any = null;
  const routed: any[] = [];
  const policy = { id: "config", revision: 1, policy: { classifierId: "typesafe", confidenceThreshold: 0.5, contextMessages: 10,
    harnesses: { claude: { levels: { "7": { provider: "claude", modelId: "routed-model", thinkingLevel: "high", description: "Hard work" } } } } } };
  Object.assign(f.dependencies, {
    activeRoutingConfig: () => policy, bumpRoutingPromptCount: () => 1, routingEvalDue: () => true, recordRoutingEval: () => {},
    readRoutingState: () => ({ mode: "auto", lastEvalOrdinal: null, configId: "config", configRevision: 1 }),
    classifyForRouting: async () => ({ classification: { level: 7, score: 7, confidence: 0.9 }, source: "local" }),
    systemAiSettings: () => ({ decision: { model: "typesafe" }, routing: { enabled: true, shareWithRelay: false } }), DEFAULT_ROUTING_CONFIG_ID: "default-config",
    automaticRoutingModelAllowed: () => true, routingCandidateListed: () => true, getHarness: () => ({ configuration: {} }),
    readQueueSettings: () => saved, recordQueueSettings: (_key: string, value: unknown) => { saved = value; },
    getHarnessRuntime: async () => ({ validateSettings: async (value: any) => { routed.push(value.modelId); } }),
  });
  await f.exports.dispatch(f.connection, f.queued);
  assert.deepEqual(routed, ["routed-model"]);
  assert.ok(f.events.some(event => event.type === "promptRouted" && event.mapped === true && event.modelId === "routed-model"));
  // The fixture's configure throws outside a member, so the routed model was switched to inside one.
  assert.equal(f.shared.session.settings().modelId, "opus");
  assert.deepEqual(f.calls.map(call => call.profile), ["first", "second"]);
  assert.equal(saved.modelId, "opus", "saved queue settings reflect the model that completed the turn");
});

test("a pool turn falls back to the next routed model when the first cannot run here", async () => {
  const f = fixture("pool");
  let saved: any = null;
  const tried: string[] = [];
  const policy = { id: "config", revision: 1, policy: { classifierId: "typesafe", confidenceThreshold: 0.5, contextMessages: 10,
    harnesses: { claude: { levels: { "7": { provider: "claude", modelId: "missing-model", thinkingLevel: "medium", description: "Hard work",
      fallbacks: [{ provider: "claude", modelId: "fallback-model", thinkingLevel: "high" }] } } } } } };
  Object.assign(f.dependencies, {
    activeRoutingConfig: () => policy, bumpRoutingPromptCount: () => 1, routingEvalDue: () => true, recordRoutingEval: () => {},
    readRoutingState: () => ({ mode: "auto", lastEvalOrdinal: null, configId: "config", configRevision: 1 }),
    classifyForRouting: async () => ({ classification: { level: 7, score: 7, confidence: 0.9 }, source: "local" }),
    systemAiSettings: () => ({ decision: { model: "typesafe" }, routing: { enabled: true, shareWithRelay: false } }), DEFAULT_ROUTING_CONFIG_ID: "default-config",
    automaticRoutingModelAllowed: () => true, routingCandidateListed: () => true, getHarness: () => ({ configuration: {} }),
    readQueueSettings: () => saved, recordQueueSettings: (_key: string, value: unknown) => { saved = value; },
    getHarnessRuntime: async () => ({ validateSettings: async (value: any) => {
      tried.push(value.modelId);
      if (value.modelId === "missing-model") throw new Error("Model not found");
    } }),
  });
  await f.exports.dispatch(f.connection, f.queued);
  assert.deepEqual(tried, ["missing-model", "fallback-model"]);
  assert.ok(f.events.some(event => event.type === "promptRouted" && event.mapped === true && event.modelId === "fallback-model" && event.candidateIndex === 1));
});

test("a pool tries the routed models its members hold before one none of them holds", async () => {
  const f = fixture("pool");
  f.connection.engine = "pi";
  f.shared.engine = "pi";
  let session = { provider: "openai-codex", modelId: "gpt-current", reasoning: "medium" };
  f.shared.session.settings = () => session;
  f.shared.session.configure = async (value: typeof session) => { session = value; };
  let saved: any = null;
  const members = [{ id: "claude-account", profileId: "claude-account", provider: "claude", label: "claude-account" },
    { id: "codex-account", profileId: "codex-account", provider: "openai-codex", label: "codex-account" }];
  const policy = { id: "config", revision: 1, policy: { classifierId: "typesafe", confidenceThreshold: 0.5, contextMessages: 10,
    harnesses: { pi: { levels: { "4": { provider: "zai", modelId: "glm-flash", thinkingLevel: "high", description: "Small change",
      fallbacks: [{ provider: "openai-codex", modelId: "gpt-terra", thinkingLevel: "low" }] } } } } } };
  Object.assign(f.dependencies, {
    poolCandidates: () => members,
    listHarnessModels: async () => [{ provider: "anthropic", id: "claude-first-listed", thinkingLevels: ["low", "medium"] },
      { provider: "openai-codex", id: "gpt-default", thinkingLevels: ["low", "medium"] }, { provider: "openai-codex", id: "gpt-terra", thinkingLevels: ["low"] }],
    getSettings: () => ({ digestAttachments: false, conversationDefaults: { pi: { provider: "openai-codex", modelId: "gpt-default", thinkingLevel: "medium" } } }),
    activeRoutingConfig: () => policy, bumpRoutingPromptCount: () => 1, routingEvalDue: () => true, recordRoutingEval: () => {},
    readRoutingState: () => ({ mode: "auto", lastEvalOrdinal: null, configId: "config", configRevision: 1 }),
    classifyForRouting: async () => ({ classification: { level: 4, score: 4, confidence: 0.9 }, source: "local" }),
    systemAiSettings: () => ({ decision: { model: "typesafe" }, routing: { enabled: true, shareWithRelay: false } }), DEFAULT_ROUTING_CONFIG_ID: "default-config",
    automaticRoutingModelAllowed: () => true, routingCandidateListed: () => true, getHarness: () => ({ configuration: {} }),
    readQueueSettings: () => saved, recordQueueSettings: (_key: string, value: any) => { saved = { harnessId: "pi", ...value }; },
  });
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.deepEqual(f.calls.map(call => call.profile), ["codex-account"]);
  assert.deepEqual({ provider: session.provider, modelId: session.modelId, reasoning: session.reasoning }, { provider: "openai-codex", modelId: "gpt-terra", reasoning: "low" });
  assert.ok(f.events.some(event => event.type === "promptRouted" && event.mapped === true && event.modelId === "gpt-terra"));
});

test("a Pi turn skips a pool's Claude member and switches to a Codex member this node has no sign-in for from Pi's catalog", async () => {
  // As on a Mac whose Contigos cluster pool holds Claude and Codex on another node: Pi runs no Claude model,
  // and this node's Pi lists no Codex models.
  const f = fixture("pool");
  f.connection.engine = "pi";
  f.shared.engine = "pi";
  let session = { provider: "zai", modelId: "glm-current", reasoning: "medium" };
  f.shared.session.settings = () => session;
  f.shared.session.configure = async (value: typeof session) => { session = value; };
  const catalogs: string[] = [];
  Object.assign(f.dependencies, {
    poolCandidates: () => [{ id: "claude-account", profileId: "claude-account", provider: "claude", label: "claude-account" },
      { id: "codex-account", profileId: "codex-account", provider: "openai-codex", label: "codex-account" }],
    listHarnessModels: async () => [{ provider: "zai", id: "glm-current", thinkingLevels: ["medium"] }],
    catalogProviderModels: async (provider: string) => { catalogs.push(provider); return [{ provider: "openai-codex", id: "gpt-catalog", thinkingLevels: ["medium"] }]; },
    getSettings: () => ({ digestAttachments: false, conversationDefaults: { pi: { provider: "zai", modelId: "glm-current", thinkingLevel: "medium" } } }),
  });
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.deepEqual(catalogs, ["openai-codex"]);
  assert.deepEqual(f.calls.map(call => call.profile), ["codex-account"]);
  assert.deepEqual({ provider: session.provider, modelId: session.modelId }, { provider: "openai-codex", modelId: "gpt-catalog" });
});

test("a Pi turn never selects a personal or cluster pool whose only members are Claude accounts", async () => {
  for (const selection of ["pool", "relay-pool"] as const) {
    const f = fixture(selection);
    const request = { provider: "zai", projectId: "project", workspaceId: "workspace", conversationId: "conversation",
      accountId: "writer", usage: "interactive" as const, fixedProfile: false };
    assert.equal(await f.exports.resolveSubscriptionPool({ ...request, engine: "pi" }), undefined, selection);
    assert.ok(await f.exports.resolveSubscriptionPool({ ...request, engine: "claude", provider: "claude" }), selection);
  }
});

test("an Antigravity turn in a cluster with only Claude/Codex pool subscriptions falls back to the local Antigravity subscription", async () => {
  const f = fixture("relay-pool");
  f.connection.engine = "antigravity";
  f.shared.engine = "antigravity";
  f.shared.session.settings = () => ({ provider: "antigravity", modelId: "default", reasoning: "medium" });
  f.dependencies.resolveSubscriptionChoice = (account: string, provider: string, scope: any, usage: string) => {
    f.lookups.push({ account, provider, scope, usage });
    return { kind: "profile", profile: { id: "local-antigravity", label: "Local Antigravity", provider: "antigravity" }, source: "default" };
  };
  f.dependencies.projectProviderProfile = async (_projectId: string, _conversationId: string, provider: string, engine: string) => {
    assert.equal(provider, "antigravity");
    assert.equal(engine, "antigravity");
    return { id: "local-antigravity", label: "Local Antigravity", provider: "antigravity" };
  };
  f.shared.session.preflight = async () => {};
  f.shared.session.prompt = async (input: any) => {
    await input.beforeStart?.();
    f.calls.push({ account: actingAccount()?.accountId, profile: "local-antigravity", text: input.text });
    input.onStarted?.();
    f.shared.session.messages.push({ role: "assistant", text: "Done.\nBOB_GOAL_COMPLETE" });
  };
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.deepEqual(f.calls.map(call => call.profile), ["local-antigravity"]);
  assert.equal(f.events.find(event => event.type === "turnConnection")?.profile?.label, "Local Antigravity");
});

test("a turn Bob Auto moved off its queued agent's pool names the sign-in it now runs on", async () => {
  // As on Ilia's Mac (2026-12-10): the message was queued on Claude, whose choice is a pool, and Bob Auto routed it to Kiro,
  // which has none. Naming the turn's sign-in looked up Claude's pool outside a pool attempt and failed the message with
  // "Selected subscription pool requires pool-aware execution".
  const f = fixture("pool");
  f.queued.settings = { harnessId: "claude", provider: "claude", modelId: "opus", reasoning: "high" };
  f.connection.engine = "kiro";
  f.shared.session.settings = () => ({ provider: "kiro", modelId: "auto", reasoning: "medium" });
  f.dependencies.projectProviderProfile = async (_projectId: string, _conversationId: string, provider: string, engine: string) => {
    if (engine !== "kiro" || provider !== "kiro") throw new Error("Selected subscription pool requires pool-aware execution");
    return undefined;
  };
  await runAsAccount(actor("writer"), () => f.exports.announceTurnConnection(f.connection, f.queued));
  assert.deepEqual(f.events.find(event => event.type === "turnConnection"), { type: "turnConnection", queueId: "queued", profile: { label: "this machine's sign-in" } });
});

test("Bob Auto hands a failed Pi prompt to Antigravity from the selected pool", async () => {
  const f = fixture("pool", "Weekly/Monthly Limit Exhausted");
  const initial = { provider: "zai", modelId: "glm-5.4", reasoning: "high" };
  const pi = { provider: "zai", id: "glm-5.4", billing: "subscription", thinkingLevels: ["high"] };
  const gemini = { provider: "antigravity", id: "gemini-4-neon", billing: "subscription", thinkingLevels: ["medium"] };
  const fallback = { profileId: "auto-antigravity", provider: "antigravity", label: "Antigravity", poolId: "auto" };
  const pool = { id: "auto", name: "Auto", fallbackModels: {}, sameProviderOnly: false };
  const inputs: unknown[] = [];
  let emit: (event: unknown) => void;
  const destination = {
    messages: [], settings: () => ({}), configure: async () => {}, preflight: async () => {},
    subscribe(listener: typeof emit) { emit = listener; return () => {}; },
    async prompt(input: unknown) {
      inputs.push([poolProfileContext()?.profileId, input]);
      emit({ type: "assistantFinal", text: "Answered" });
    },
  };
  f.connection.engine = "pi";
  f.shared.session.settings = () => initial;
  Object.assign(f.dependencies, {
    rankAutomaticModels: (_defaults: unknown, _level: string, models: unknown[]) => models,
    runOrderedPool,
    localProviderProfile: () => undefined,
    nativeSubscriptionModels: async () => [gemini],
    piProfileRoutingModels: async () => [pi],
  });
  const primary = await f.exports.automaticPoolCatalogue(f.connection, {
    ...pool, harnessId: "pi", candidates: [{ profileId: "auto-pi", provider: "pi", label: "Pi", poolId: pool.id }],
  }, "zai", "node", false);
  const foreign = await f.exports.automaticPoolCatalogue(f.connection, {
    ...pool, id: "outside", harnessId: "antigravity",
    candidates: [{ ...fallback, profileId: "outside-antigravity", poolId: "outside" }],
  }, "antigravity", "node", false);
  const alternate = await f.exports.automaticPoolCatalogue(f.connection, {
    ...pool, harnessId: "antigravity", candidates: [fallback],
  }, "antigravity", "node", false);

  const route = await f.exports.applyAutomaticModel(f.connection, [...primary, ...foreign, ...alternate], 8, {});
  const input = { text: "Original prompt", images: [{ type: "image", data: "fixture", mimeType: "image/png" }] };
  await f.exports.promptOnSubscriptionPool(f.shared.session, route.pool, route.settings, () => initial, input, () => {}, {
    request: "auto-failover",
    change: async (engine: string) => {
      assert.equal(engine, "antigravity");
      return { session: destination, context: "" };
    },
  });
  assert.deepEqual(f.calls.map(call => call.profile), ["auto-pi"]);
  assert.deepEqual(inputs, [["auto-antigravity", input]]);
  const attempts = turnAttempts("auto-failover");
  assert.deepEqual(attempts.map(attempt => attempt.reason), ["started", "quota", "started", "success"]);
  assert.deepEqual(JSON.parse(String(attempts[0].preferences)), [
    { provider: "zai", modelId: "glm-5.4" }, { provider: "antigravity", modelId: "gemini-4-neon" },
  ]);
});

test("Bob Auto passes over a model every member of its pool has used up", async () => {
  // As on Contigos (2026-12-15): Z.ai's weekly limit stamped GLM-5.4 until the 20th, and routing still chose it first.
  const f = fixture("pool");
  const pool = { id: "auto-spent", name: "Auto", fallbackModels: {}, sameProviderOnly: false, harnessId: "pi" };
  const zai = { profileId: "spent-zai", provider: "pi", label: "zai", poolId: pool.id };
  const codex = { profileId: "ready-codex", provider: "pi", label: "codex", poolId: pool.id };
  const glm = { provider: "zai", id: "glm-5.4", billing: "subscription", thinkingLevels: ["high"], harness: "pi", pool: { ...pool, candidates: [zai] } };
  const astra = { provider: "openai-codex", id: "gpt-6-astra", billing: "subscription", thinkingLevels: ["high"], harness: "pi", pool: { ...pool, candidates: [codex] } };
  modelResult(zai, { provider: "zai", modelId: "glm-5.4" }, "quota",
    '429: {"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at 2099-12-20 02:58:43"}');
  f.connection.engine = "pi";
  f.shared.session.settings = () => ({ provider: "zai", modelId: "glm-5.4", reasoning: "high" });
  Object.assign(f.dependencies, { rankAutomaticModels: (_defaults: unknown, _level: string, models: unknown[]) => models });

  const route = await f.exports.applyAutomaticModel(f.connection, [glm, astra], 8, {});
  assert.equal(route.settings.modelId, "gpt-6-astra");
  assert.deepEqual(route.pool.routedModels.map((model: { modelId: string }) => model.modelId), ["gpt-6-astra", "glm-5.4"],
    "the spent model stays in the order, last, for when its limit resets");
});

test("only an automation's own pool marked for automations takes the place of its project's mandatory cluster pool", async () => {
  // As on Contigos (2026-12-09): "GH AI Tasks" runs Kiro on its own pool in a project whose cluster pool holds only Pi,
  // Claude and Codex members. The owner decided automations may run on pools marked for automations instead of the cluster pool.
  const f = fixture("relay-pool");
  const ownPool = { id: "own-pool", name: "own-pool", fallbackModels: {}, automation: false, members: [{ id: "kiro-account", profileId: "kiro-account", provider: "kiro", label: "kiro-account" }] };
  Object.assign(f.dependencies, { getSubscriptionPool: (_account: string, id: string) => (assert.equal(id, "own-pool"), ownPool), poolCandidates: (pool: typeof ownPool) => pool.members });
  const request = { projectId: "project", workspaceId: "workspace", conversationId: "conversation", accountId: "creator", usage: "automation" as const, fixedProfile: false, poolId: "own-pool" };
  for (const engine of ["kiro", "claude"]) {
    await assert.rejects(f.exports.resolveSubscriptionPool({ ...request, engine, provider: engine }), /Pool "own-pool" is not available for automations/, engine);
  }
  ownPool.automation = true;
  const kiro = await f.exports.resolveSubscriptionPool({ ...request, engine: "kiro", provider: "kiro" });
  assert.equal(kiro?.id, "own-pool");
  assert.deepEqual(kiro?.candidates.map((member: { profileId: string }) => member.profileId), ["kiro-account"]);
  // The marked pool has no Claude member: the run never moves to the cluster pool's accounts.
  assert.equal(await f.exports.resolveSubscriptionPool({ ...request, engine: "claude", provider: "claude" }), undefined);
  // A conversation naming another pool still runs only on the cluster pool.
  await assert.rejects(f.exports.resolveSubscriptionPool({ ...request, usage: "interactive", engine: "claude", provider: "claude" }), /This project requires its cluster subscription pool; the automation selected a different pool/);
});

test("a Pi pool turn with Claude settings saved before Claude left Pi runs on the model the session opened on", async () => {
  // Uses the real Pi model policy and model switch: the turn used to fail with "Model unavailable in Pi: anthropic/claude-sonnet-5-5".
  const { selectPiSessionModel } = load("pi-session-core.ts", { piModelAllowed });
  const f = fixture("pool");
  f.connection.engine = "pi";
  f.shared.engine = "pi";
  let session = { provider: "openai-codex", modelId: "gpt-6.2-sol", reasoning: "medium" };
  // The Pi runtime's configure inside a pool attempt: no catalog check, straight to the real model switch.
  const piSession: any = { modelRuntime: { getRegisteredNativeProvider: () => undefined, getModel: (provider: string, id: string) => ({ provider, id }) }, setModel: async () => {} };
  f.shared.session.settings = () => session;
  f.shared.session.configure = async (value: typeof session) => { await selectPiSessionModel(piSession, value.provider, value.modelId); session = value; };
  const real = (models: any[]) => models.filter((model) => piModelAllowed(model.provider, model.id));
  Object.assign(f.dependencies, {
    readQueueSettings: () => ({ harnessId: "pi", provider: "anthropic", modelId: "claude-sonnet-5-5", reasoning: "medium" }),
    poolCandidates: () => [{ id: "claude-account", profileId: "claude-account", provider: "claude", label: "claude-account" }, { id: "codex-account", profileId: "codex-account", provider: "openai-codex", label: "codex-account" }],
    listHarnessModels: async () => real([{ provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevels: ["medium"] }, { provider: "anthropic", id: "claude-sonnet-5-5", thinkingLevels: ["medium"] }]),
    catalogProviderModels: async () => real([{ provider: "anthropic", id: "claude-sonnet-5-5", thinkingLevels: ["medium"] }]),
    getSettings: () => ({ digestAttachments: false, conversationDefaults: { pi: { provider: "openai-codex", modelId: "gpt-6.2-sol", thinkingLevel: "medium" } } }),
  });
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.deepEqual(f.calls.map(call => call.profile), ["codex-account"]);
  assert.deepEqual({ provider: session.provider, modelId: session.modelId }, { provider: "openai-codex", modelId: "gpt-6.2-sol" });
});

test("a Pi pool member taking over a Z.ai turn keeps the turn's model instead of a Codex default its profile cannot run", async () => {
  // As on 2026-12-09: Z.ai answered 429 "Insufficient balance", and the next Pi member ("zai", Z.ai key only) was switched to
  // the conversation's openai-codex default, which its profile refused with "Configure openai-codex in Pi profile zai".
  const f = fixture("pool");
  f.connection.engine = "pi";
  f.shared.engine = "pi";
  const holdings: Record<string, string[]> = { "glm-key": ["zai/glm-5.4"], zai: ["zai/glm-5.4", "zai/glm-5-turbo"] };
  let session = { provider: "zai", modelId: "glm-5.4", reasoning: "high" };
  const configured: string[] = [];
  f.shared.session.settings = () => session;
  // The Pi runtime's credential boundary: a Pi profile runs only providers it holds.
  f.shared.session.configure = async (value: typeof session) => {
    const member = poolProfileContext()!;
    configured.push(`${member.profileId}:${value.provider}/${value.modelId}`);
    if (!holdings[member.profileId].some((key) => key.startsWith(`${value.provider}/`))) {
      throw classifyPoolAttemptFailure(Object.assign(new Error(`Configure ${value.provider} in Pi profile ${member.label} on this node. No other account was used.`), { status: 401 }), false);
    }
    session = value;
  };
  f.shared.session.prompt = async (input: any) => {
    await input.beforeStart?.();
    const member = poolProfileContext()!.profileId;
    f.calls.push({ account: actingAccount()?.accountId, profile: member, text: input.text });
    if (member === "glm-key") throw Object.assign(new Error('429: {"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}'), { status: 429 });
    input.onStarted?.();
    f.shared.session.messages.push({ role: "assistant", text: "Finished.\nBOB_GOAL_COMPLETE" });
  };
  const members = ["glm-key", "zai"].map((id) => ({ id, profileId: id, label: id, provider: "pi", profile: { id, provider: "pi" } }));
  Object.assign(f.dependencies, {
    poolCandidates: () => members,
    piProfileModelKeys: async (profile: { id: string }) => new Set(holdings[profile.id] ?? []),
    localProviderProfile: () => undefined,
    listHarnessModels: async () => [{ provider: "openai-codex", id: "gpt-6-astra", thinkingLevels: ["high"] },
      { provider: "zai", id: "glm-5-turbo", thinkingLevels: ["high"] }, { provider: "zai", id: "glm-5.4", thinkingLevels: ["high"] }],
    getSettings: () => ({ digestAttachments: false, conversationDefaults: { pi: { provider: "openai-codex", modelId: "gpt-6-astra", thinkingLevel: "high" } } }),
  });
  await runAsAccount(actor("writer"), () => f.exports.dispatch(f.connection, f.queued));
  assert.deepEqual(f.calls.map((call) => call.profile), ["glm-key", "zai"]);
  assert.deepEqual(configured, ["glm-key:zai/glm-5.4", "zai:zai/glm-5.4"]);
  assert.deepEqual({ provider: session.provider, modelId: session.modelId }, { provider: "zai", modelId: "glm-5.4" });
});
