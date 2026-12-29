// A person closing the page mid-transfer cancels the take-ownership request; only that cancellation is a quiet
// warning. Any other failure of a transfer, including one that arrives after the caller left, still reaches the error handler.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Response } from "express";
import { callerLeftTakeover, fenceCancelFailure, takeoverSignal, TransferCancelledError } from "../src/server/takeover-cancel.js";

const request = { method: "POST", path: "/api/projects/p1/sessions/take-ownership" };

/** A response that closes before it has finished, as when the caller disconnects. */
function disconnectedResponse() {
  const response = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
  return { response, disconnect: () => { response.destroyed = true; response.emit("close"); } };
}

function captureWarnings(): { lines: string[]; restore: () => void } {
  const lines: string[] = [], original = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.join(" ")); };
  return { lines, restore: () => { console.warn = original; } };
}

test("the caller closing the request aborts the transfer, and only that cancellation is a quiet warning", () => {
  const { response, disconnect } = disconnectedResponse();
  const signal = takeoverSignal(response as unknown as Response);
  assert.equal(signal.aborted, false);
  disconnect();
  assert.ok(signal.aborted);
  assert.ok(signal.reason instanceof TransferCancelledError);

  const warnings = captureWarnings();
  try {
    // What the transfer throws when it notices the abort (signal.throwIfAborted()).
    assert.equal(callerLeftTakeover(request, signal, signal.reason), true);
    // Callers sharing one transfer may receive another caller's cancellation.
    assert.equal(callerLeftTakeover(request, signal, new TransferCancelledError()), true);
  } finally { warnings.restore(); }
  assert.equal(warnings.lines.length, 2);
  assert.match(warnings.lines[0], /POST \/api\/projects\/p1\/sessions\/take-ownership stopped after the caller closed the request: Transfer cancelled by the caller/);
});

test("an unrelated error after the caller left is not swallowed", () => {
  const { response, disconnect } = disconnectedResponse();
  const signal = takeoverSignal(response as unknown as Response);
  disconnect();
  const warnings = captureWarnings();
  try {
    assert.equal(callerLeftTakeover(request, signal, new Error("SQLITE_BUSY: database is locked")), false);
    assert.equal(callerLeftTakeover(request, signal, new Error("Transfer cancelled by the caller")), false, "only the cancellation the caller caused counts");
    assert.equal(callerLeftTakeover(request, signal, "boom"), false);
  } finally { warnings.restore(); }
  assert.deepEqual(warnings.lines, []);
});

test("a cancellation error without a disconnect is not swallowed, and a finished response never aborts", () => {
  const { response } = disconnectedResponse();
  const signal = takeoverSignal(response as unknown as Response);
  assert.equal(callerLeftTakeover(request, signal, new TransferCancelledError()), false);
  response.writableEnded = true;
  response.emit("close");
  assert.equal(signal.aborted, false, "closing after the answer was sent is not a cancellation");
});

test("a fence cancellation that cannot reach the source after the caller left keeps the caller's cancellation", () => {
  const { response, disconnect } = disconnectedResponse();
  const signal = takeoverSignal(response as unknown as Response);
  disconnect();
  const warnings = captureWarnings();
  let thrown: unknown;
  try {
    thrown = fenceCancelFailure(signal.reason, new TypeError("fetch failed"), true);
    assert.equal(thrown, signal.reason);
    assert.equal(callerLeftTakeover(request, signal, thrown), true);
  } finally { warnings.restore(); }
  assert.match(warnings.lines[0], /Transfer fence was not cancelled after the caller left.*fetch failed/);
});

test("other fence cancellation failures stay faults", () => {
  const refused = fenceCancelFailure(new TransferCancelledError(), new Error("Could not cancel transfer (403)"), false);
  assert.ok(!(refused instanceof TransferCancelledError));
  assert.equal((refused as Error).message, "Transfer cancelled by the caller. Transfer cancellation failed: Could not cancel transfer (403)");
  const stayed = fenceCancelFailure(new Error("Owner did not answer"), new TypeError("fetch failed"), true);
  assert.equal((stayed as Error).message, "Owner did not answer. Transfer cancellation failed: fetch failed");
});
