import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

// Runs the production dispatchWithProfile with its boundaries replaced, as queue-displaced-prompt does.
const source = ts.createSourceFile("harness-chat.ts", readFileSync(new URL("../src/server/harness-chat.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const dispatchSource = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "dispatchWithProfile")!.getText(source);
const compiled = ts.transpileModule(`${dispatchSource}\nexports.dispatchWithProfile = dispatchWithProfile;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

class AssignmentStoppedError extends Error {}
class UnassignedTeamPromptError extends Error {}

function fixture(refusal: Error, prompt: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const published: Array<Record<string, unknown>> = [];
  const session = {
    id: "session", messages: [], isBusy: () => false, subscribe: () => () => {}, preflight: async () => {},
    prompt: async () => { calls.push("prompt"); },
  };
  const connection = { project: { id: "project" }, conversationId: "conversation", engine: "pi", cwd: "/synthetic", shared: { session, turnInFlight: 0 } };
  const queued = { id: "stale-team-prompt", revision: 1, requestId: "request", promptText: "team work", messageText: "team work", settings: null, ...prompt };
  const stubs: Record<string, unknown> = {
    exports: {}, AssignmentStoppedError, UnassignedTeamPromptError, startingIds: new Set(),
    ensureCurrentSession: async () => {}, actingAccount: () => undefined, markHarnessInput: () => {},
    teamQueuedTurn: async () => { throw refusal; },
    writable: async () => { calls.push("writable"); }, queueKey: () => "project:conversation", readRoutingState: () => ({ mode: "automatic" }),
    claimQueuedPrompt: (id: string) => { calls.push(`claim ${id}`); return true; },
    refreshHarnessPromptQueue: () => { calls.push("refresh"); },
    chatErrorMessage: (error: Error) => error.message,
    publish: (_connection: unknown, frame: Record<string, unknown>) => published.push(frame),
    getClusterNode: async () => ({ id: "local" }), saveDifficulty: () => {}, isScheduledPromptText: () => false,
    sendHarnessStatus: () => {},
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

// fix: "Team chief turn failed Error: Team assignment stopped without a result" (Contigos 2.366.37, 2026-12-09).
// A restart left a team prompt queued whose work the ledger had already stopped. Each drain refused it and broadcast the
// refusal, which ended the next team turn waiting in the same conversation (a /retry) with the stale prompt's error.
test("a queued team prompt whose work stopped is retired and only its own waiter hears why", async () => {
  const run = fixture(new AssignmentStoppedError("Team assignment stopped without a result"));
  await run.run();
  assert.deepEqual(run.calls, ["writable", "claim stale-team-prompt", "refresh"], "the prompt leaves the queue without reaching the harness");
  assert.deepEqual(run.published, [{ type: "promptFailed", queueId: "stale-team-prompt", error: "Team assignment stopped without a result" }]);
  assert.equal(run.connection.shared.turnInFlight, 0);
});

// fix: "Team release_manager turn failed Error: Team conversation requires a live assignment" (Contigos 2.366.39, 2026-12-09).
// A member armed a conversation wait and ended its turn. The wait result, queued like a system event, has no team assignment,
// so every drain refused it, left it at the head of the queue and broadcast the refusal, which ended the next team turn there.
test("a prompt no team work issued is retired from a team conversation and only its own waiter hears why", async () => {
  const run = fixture(new UnassignedTeamPromptError("Team conversation requires a live assignment"), { id: "wait-result", requestId: "wait-result", systemEventId: "wait-result", waitResult: true, messageText: null });
  await run.run();
  assert.deepEqual(run.calls, ["writable", "claim wait-result", "refresh"], "the prompt leaves the queue without reaching the harness");
  assert.deepEqual(run.published, [{ type: "promptFailed", queueId: "wait-result", error: "Team conversation requires a live assignment" }]);
  assert.equal(run.connection.shared.turnInFlight, 0);
});

test("any other team refusal still fails the queued prompt and keeps it", async () => {
  const run = fixture(new Error("Invalid or stale team assignment"));
  await assert.rejects(run.run(), /Invalid or stale team assignment/);
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.published, []);
  assert.equal(run.connection.shared.turnInFlight, 0);
});
