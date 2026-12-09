import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

// Runs the production prompt-queue failure path (promptQueueFailed and what it calls) with its boundaries replaced.
const source = ts.createSourceFile("harness-chat.ts", readFileSync(new URL("../src/server/harness-chat.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const functionText = (name: string) => source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name)!.getText(source);
const names = ["expectedChatFailure", "chatErrorFrame", "logChatFailure", "promptQueueFailed"];
const compiled = ts.transpileModule(`${names.map(functionText).join("\n")}\nexports.promptQueueFailed = promptQueueFailed;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

class StoppedForUpdateError extends Error {}

function fixture() {
  const published: unknown[] = [];
  const stubs: Record<string, unknown> = {
    exports: {}, StoppedForUpdateError,
    ConversationBusyError: class extends Error {}, AssignmentStoppedError: class extends Error {}, ModelUnavailableError: class extends Error {},
    QueuedPromptEditorError: class extends Error {}, ConversationOwnershipError: class extends Error {}, UpdatePreparingError: class extends Error {}, QueuedPromptChangedError: class extends Error {},
    // None of the other expected refusals apply.
    guardianRefused: () => false, relayGaveNoAnswer: () => false, profileSignInRejected: () => false, usageLimitReached: () => false,
    pausedDrains: new Set<string>(), queueKey: () => "project:conversation",
    chatErrorMessage: (error: Error) => error.message,
    publish: (_connection: unknown, frame: unknown) => published.push(frame),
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
  const { promptQueueFailed } = stubs.exports as { promptQueueFailed: (connection: unknown) => (error: unknown) => void };
  const connection = { engine: "claude", shared: { session: { id: "conversation" } } };
  return { published, fail: (error: Error) => promptQueueFailed(connection)(error) };
}

function capturingErrors(action: () => void): unknown[][] {
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try { action(); } finally { console.error = consoleError; }
  return logged;
}

// fix: client report "Joint Bob stopped Claude to install an update" (ilia-mac-2.local 2.366.40, 2026-12-09).
test("a turn the node stopped to install an update is a warning, not an error report", () => {
  const run = fixture();
  const logged = capturingErrors(() => run.fail(new StoppedForUpdateError("Joint Bob stopped Claude to install an update")));
  assert.deepEqual(run.published, [{ type: "error", error: "Joint Bob stopped Claude to install an update", warning: true }]);
  assert.deepEqual(logged, [], "a turn the update stopped must not reach the error reports");
});

test("any other failure of a queued turn is still an error report", () => {
  const run = fixture();
  const logged = capturingErrors(() => run.fail(new Error("Claude exited")));
  assert.deepEqual(run.published, [{ type: "error", error: "Claude exited" }]);
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], "Prompt queue failed in claude:conversation");
});
