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
/** An interrupted turn of `engine`, saved at `sessionPath`; `readers` stand in for the transcript readers besides Claude's. */
async function resumeThenStop(stop: (recovery: any) => Error, engine = "claude", sessionPath = "/synthetic/session.jsonl", readers: Record<string, unknown> = {}) {
  const createdAt = "2026-12-10T08:09:40.000Z";
  const prompts: string[] = [];
  // A process group that cannot exist, so the interrupted harness counts as stopped.
  const record = { id: "recovery", kind: "chat", engine, projectId: "project", cwd: "/synthetic", sessionId: "session", sessionPath,
    queuedPrompts: [], model: null, effort: null, checkpoint: { conversationId: "conversation" }, processGroupId: 2 ** 30, createdAt };
  const shared: any = { engine, projectId: "project", conversationId: "conversation", turnInFlight: 0,
    session: { id: "session", settings: () => ({ provider: "claude", modelId: "sonnet", reasoning: "medium" }), preflight: async () => {}, subscribe: () => () => {},
      prompt: async (input: { text: string }) => { prompts.push(input.text); throw stop(recovery); } } };
  const connection = { project: { id: "project" }, engine, socket: "page", shared };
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
    // A delivery the restart left unconfirmed is retried once; here the first try is the one that counts.
    retryDelivery: async (_request: string, _automation: boolean, _team: boolean, resume: () => Promise<void>) => resume(),
    checkedPrompt: async (session: { prompt: (input: unknown) => Promise<void> }, input: unknown) => session.prompt(input),
    ...readers,
  });
  await recovery.recoverPendingUpdateRuns();
  return { sent, failures, paused, failed, drained, connection, prompts };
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

// Since a75b25eca (2026-12-13) a failed recovery retires its turn instead of pausing the queue; only an explicit Stop holds it.
test("a resumed turn that fails on its own is still shown, and the queue goes on", async () => {
  const run = await resumeThenStop(() => new Error("Claude exited"));
  assert.deepEqual(run.sent, [{ type: "error", nonFatal: true, error: "Claude exited", turnFailure: { id: "failure", engine: "claude", sessionId: "session" } }]);
  assert.deepEqual(run.failures, ["Claude exited"]);
  assert.deepEqual(run.paused, []);
  assert.deepEqual(run.failed, ["Claude exited"]);
  assert.deepEqual(run.drained, [run.connection]);
});

// 2026-12-14 (home Mac): an update interrupted a Codex turn, and its recovery failed with
// "ENOENT … realpath '<app folder>/codex:/…/codex/sessions'": the checkpoint sent the Codex transcript to the Antigravity reader.
test("an interrupted Codex turn is checked against its own transcript, then resumes", async () => {
  const read: string[] = [];
  const run = await resumeThenStop(() => new Error("Codex exited"), "codex", "codex:/synthetic/codex/sessions/session.jsonl", {
    readCodexTranscript: async (file: string) => {
      read.push(file);
      return { messages: [{ role: "user", text: "push it", timestamp: "2026-12-10T08:09:40.000Z" }, { role: "toolResult", text: "pushing", timestamp: "2026-12-10T08:09:41.000Z" }] };
    },
  });
  assert.deepEqual(read, ["/synthetic/codex/sessions/session.jsonl"]);
  assert.equal(run.prompts.length, 1);
  assert.match(run.prompts[0], /after you had started answering or using tools/, "the agent had used tools, so it checks what finished first");
  assert.deepEqual(run.failed, ["Codex exited"]);
});

test("an interrupted turn of an agent the checkpoint cannot read fails with that agent's name and never resumes blind", async () => {
  const run = await resumeThenStop(() => new Error("unreachable"), "future-agent", "future-agent:/synthetic/session.jsonl");
  assert.deepEqual(run.prompts, []);
  assert.equal(run.failed.length, 1);
  assert.match(run.failed[0], /cannot read future-agent transcripts/);
});
