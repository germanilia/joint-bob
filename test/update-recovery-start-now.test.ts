import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);

/** Runs update-recovery-runs.ts with only its I/O boundaries replaced, as update-recovery-pool does. */
function load(mocks: Record<string, unknown>): any {
  const source = readFileSync(new URL("../src/server/update-recovery-runs.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports: any = {};
  vm.runInThisContext(`(function(require, exports) { ${compiled}\n})`)((name: string) => name.startsWith("node:") ? require(name)
    : new Proxy(mocks, { get(target, key: string) { if (key in target) return target[key]; throw new Error(`Unexpected boundary ${name}:${key}`); } }), exports);
  return exports;
}

/** A turn an update interrupted mid-answer resumes, and its prompt ends with `stop`. */
async function resumeThenStop(stop: (recovery: any) => Error) {
  const createdAt = "2026-12-10T08:09:40.000Z";
  // A process group that cannot exist, so the interrupted harness counts as stopped.
  const record = { id: "recovery", kind: "chat", engine: "claude", projectId: "project", cwd: "/synthetic", sessionId: "session", sessionPath: "/synthetic/session.jsonl",
    queuedPrompts: [], model: null, effort: null, checkpoint: { conversationId: "conversation" }, processGroupId: 2 ** 30, createdAt };
  const shared: any = { engine: "claude", projectId: "project", conversationId: "conversation", turnInFlight: 0,
    session: { id: "session", settings: () => ({ provider: "claude", modelId: "sonnet", reasoning: "medium" }), preflight: async () => {}, subscribe: () => () => {},
      prompt: async () => { throw stop(recovery); } } };
  const connection = { project: { id: "project" }, engine: "claude", socket: "page", shared };
  const sent: unknown[] = [], failures: string[] = [], paused: Array<[string, boolean]> = [], failed: string[] = [], drained: unknown[] = [];
  const recovery = load({
    requireLocalConversationOwner: async () => {}, getConversationRecord: async () => ({ conversationId: "conversation" }),
    promptQueuePaused: () => false, setPromptQueuePaused: (key: string, value: boolean) => paused.push([key, value]),
    resourceOwner: () => "owner", ownerAsActor: (accountId: string) => ({ accountId }), runAsAccount: async (_actor: unknown, work: () => Promise<unknown>) => work(),
    getProject: async () => ({ id: "project", type: "personal" }), getProjectLock: async () => null, listConversationSegments: async () => [],
    loadClaudeMessages: async () => [{ role: "user", text: "deploy it", timestamp: createdAt }, { role: "assistant", text: "Deploying", timestamp: createdAt }],
    listQueuedPrompts: () => [], openHarnessSession: async () => shared, trackRecoveryTools: async () => () => {}, trackRecoveryProcess: async () => () => {},
    broadcastToProject: () => {}, sendHarnessStatus: () => {}, resolveRecoverySubscriptionPool: async () => undefined, announceRecoveryConnection: async () => {},
    listPendingUpdateRecoveries: async () => [record], failUpdateRecovery: async (_id: string, error: string) => { failed.push(error); },
    recordTurnFailure: (_engine: string, _sessionId: string, error: string) => { failures.push(error); return { id: "failure" }; },
    harnessChatConnections: new Set([connection]), send: (_socket: unknown, frame: unknown) => sent.push(frame),
    drainHarnessPromptQueue: async (drainedConnection: unknown) => { drained.push(drainedConnection); },
  });
  await recovery.recoverPendingUpdateRuns();
  return { sent, failures, paused, failed, drained, connection };
}

// 2026-12-10 (phone on the home Mac): "Start now" on a queued message while an update's recovery resumed the
// turn stopped it with "Stopped to run the queued prompt you started now"; the recovery showed that as an
// error, which was reported, and paused the queue, so the message the person started did not run.
test("Start now over a resumed turn is the person's choice: no error, and the queue runs their message", async () => {
  const run = await resumeThenStop((recovery) => {
    recovery.yieldResumedTurnToPerson("project", "claude", "session");
    return new Error("Stopped to run the queued prompt you started now");
  });
  assert.deepEqual(run.sent, []);
  assert.deepEqual(run.failures, []);
  assert.deepEqual(run.paused, [], "the queue is not held behind the stopped recovery");
  assert.deepEqual(run.failed, ["Stopped to run the queued prompt you started now"]);
  assert.deepEqual(run.drained, [run.connection]);
});

test("a resumed turn that fails on its own is still shown and holds the queue", async () => {
  const run = await resumeThenStop(() => new Error("Claude exited"));
  assert.deepEqual(run.sent, [{ type: "error", nonFatal: true, error: "Claude exited", turnFailure: { id: "failure", engine: "claude", sessionId: "session" } }]);
  assert.deepEqual(run.failures, ["Claude exited"]);
  assert.deepEqual(run.paused, [["project:conversation", true]]);
  assert.deepEqual(run.failed, ["Claude exited"]);
});
