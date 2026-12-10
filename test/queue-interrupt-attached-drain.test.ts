import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

// Runs the production interruptTurnForQueue and attachedDrainFailed with their boundaries replaced.
const source = ts.createSourceFile("harness-chat.ts", readFileSync(new URL("../src/server/harness-chat.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const functionText = (name: string) => source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name)!.getText(source);
const compiled = ts.transpileModule(`${functionText("interruptTurnForQueue")}\n${functionText("attachedDrainFailed")}\nexports.interruptTurnForQueue = interruptTurnForQueue;\nexports.attachedDrainFailed = attachedDrainFailed;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

function fixture() {
  const logged: string[] = [];
  const sent: unknown[] = [];
  let failTurn: (error: Error) => void = () => {};
  const drains = new Map<string, Promise<void>>();
  const connection = { project: { id: "project" }, engine: "claude", shared: { session: { id: "session", cancel: async (reason: string) => failTurn(new Error(reason)) } } };
  const stubs: Record<string, unknown> = {
    exports: {}, drains, pausedDrains: new Set<string>(), queueKey: () => "project:conversation",
    refreshHarnessPromptQueue: () => {}, sendHarnessStatus: () => {}, publish: () => {},
    chatErrorMessage: (error: Error) => error.message, chatErrorFrame: (error: Error) => ({ type: "error", error: error.message }),
    drainHarnessPromptQueue: async () => {}, promptQueueFailed: () => () => {},
    logChatFailure: (_label: string, _connection: unknown, error: Error) => logged.push(error.message),
    send: (_socket: unknown, frame: unknown) => sent.push(frame),
    require: () => ({ yieldResumedTurnToPerson: () => {} }),
  };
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
  const exported = stubs.exports as { interruptTurnForQueue: (connection: unknown, reason: string) => Promise<void>; attachedDrainFailed: (connection: unknown, socket: unknown) => (error: unknown) => void };
  // The drain an opening page started: its turn fails with the cancel reason once stopped.
  const startAttachedDrain = () => {
    const drain = new Promise<void>((_resolve, reject) => { failTurn = reject; });
    drains.set("project:conversation", drain);
    return drain.catch(exported.attachedDrainFailed(connection, "socket"));
  };
  return { logged, sent, connection, failTurn: (error: Error) => failTurn(error), startAttachedDrain, interrupt: (reason: string) => exported.interruptTurnForQueue(connection, reason) };
}

// 2026-12-08 (Mac): stopping a finished answer's background tasks to run the person's next message
// was reported as "Prompt queue failed ... Stopped its background tasks to run your next message".
test("stopping a turn to run the next queued prompt is not reported by the opening page's drain", async () => {
  const run = fixture();
  const reported = run.startAttachedDrain();
  await run.interrupt("Stopped its background tasks to run your next message");
  await reported;
  assert.deepEqual(run.logged, []);
  assert.deepEqual(run.sent, []);
});

test("a real failure of the opening page's drain is still reported", async () => {
  const run = fixture();
  const reported = run.startAttachedDrain();
  run.failTurn(new Error("Claude exited"));
  await reported;
  assert.deepEqual(run.logged, ["Claude exited"]);
  assert.deepEqual(run.sent, [{ type: "error", error: "Claude exited" }]);
});
