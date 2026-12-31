import { PoolAttemptFailure } from "../src/provider-profiles/pool-execution.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

// Runs the production dispatchWithProfile with its boundaries replaced, as queue-drain-wakeup does for drainLoop.
const source = ts.createSourceFile("harness-chat.ts", readFileSync(new URL("../src/server/harness-chat.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const dispatchSource = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "dispatchWithProfile")!.getText(source);
const compiled = ts.transpileModule(`${dispatchSource}\nexports.dispatchWithProfile = dispatchWithProfile;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

function fixture(promptError: string, otherTurnRunning: boolean) {
  const calls: string[] = [];
  const published: Array<Record<string, unknown>> = [];
  const session = {
    id: "session", messages: [], isBusy: () => otherTurnRunning,
    subscribe: () => () => {}, preflight: async () => {},
    prompt: async () => { throw new Error(promptError); },
  };
  const connection = { project: { id: "project" }, conversationId: "conversation", engine: "claude", cwd: "/synthetic", shared: { session, turnInFlight: 0 } };
  const queued = { id: "queued", revision: 1, promptText: "next message", messageText: "next message", attachmentPaths: [], settings: null };
  const stubs: Record<string, unknown> = {
    exports: {}, PoolAttemptFailure, retryDelivery: async (_id: string, _automation: boolean, _team: boolean, run: () => Promise<void>) => run(), fixedPrompt: session.prompt, reliabilityDatabase:()=>({prepare:()=>({run:()=>{}})}), drainStops:new Map(), turnAttempts:()=>[],
    ensureCurrentSession: async () => {}, actingAccount: () => undefined, markHarnessInput: () => {},
    teamQueuedTurn: async () => null, resolveTurnSubscriptionPool: async () => undefined, readRoutingState: () => ({ mode: "automatic" }),
    routePromptByDifficulty: async () => ({}), announceTurnConnection: async () => {}, writable: async () => {}, catchUpProjectGit: async () => {},
    queuedAttachments: async () => ({ text: "next message", images: [] }), getSettings: () => ({ digestAttachments: false }), attachmentCwd: () => "/synthetic",
    queueKey: () => "project:conversation", listQueuedPrompts: () => [queued], promptQueuePaused: () => false, beginQueuedPrompt: () => true,
    startingIds: new Set(), refreshHarnessPromptQueue: () => {}, promptStarted: () => {}, promptEnded: () => {},
    getClusterNode: async () => ({ id: "local" }), saveDifficulty: () => {}, isScheduledPromptText: () => false, authoredPromptText: (_p: string, _c: string, text: string) => text,
    promptWriter: () => undefined,
    getAutoRespond: async () => null, pausedDrains: new Set(), chatErrorMessage: (error: Error) => error.message, guardianRefused: () => false,
    claimQueuedPrompt: () => { calls.push("claim"); return true; },
    resetQueuedPromptAttempt: () => { calls.push("reset"); return true; },
    recordTurnFailure: (_engine: string, _session: string, error: string) => { calls.push(`failure: ${error}`); return { id: "failure" }; },
    publish: (_connection: unknown, frame: Record<string, unknown>) => published.push(frame),
    sendHarnessStatus: () => {},
    pauseGatewayContinue: () => {}, forgetGatewayContinue: () => {}, scheduleGatewayContinue: () => {},
  };
  // Free names resolve to the stubs, then to the real globals; anything else is a boundary this test missed.
  const scope = new Proxy(stubs, {
    has: () => true,
    get: (target, key) => {
      if (typeof key === "symbol") return undefined;
      if (key in target) return target[key];
      if (key in globalThis) return (globalThis as Record<string, unknown>)[key];
      throw new Error(`Unexpected boundary ${key}`);
    },
  });
  vm.runInThisContext(`(function(scope) { with (scope) { ${compiled} } })`)(scope);
  const dispatch = (stubs.exports as { dispatchWithProfile: (connection: unknown, queued: unknown) => Promise<void> }).dispatchWithProfile;
  return { calls, published, connection, run: () => dispatch(connection, queued) };
}

// 2026-12-04: after an update restart, a reconnecting page drained a queued message while the update
// recovery resumed the interrupted turn on the same Claude session; the message failed as "Claude session is busy".
test("a queued prompt that another turn beat to the harness stays queued without a failure", async () => {
  const run = fixture("Claude session is busy", true);
  await run.run();
  assert.deepEqual(run.calls, ["reset"]);
  assert.equal(run.published.some(frame => frame.type === "promptFailed"), false);
  assert.equal(run.connection.shared.turnInFlight, 0);
});

test("a queued prompt that fails on an idle harness still fails", async () => {
  const run = fixture("Claude prompt failed before output", false);
  await assert.rejects(run.run(), /Claude prompt failed before output/);
  assert.deepEqual(run.calls, ["reset", "failure: Claude prompt failed before output"]);
  assert.equal(run.published.some(frame => frame.type === "promptFailed"), true);
});
