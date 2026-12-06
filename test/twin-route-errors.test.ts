import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Response } from "express";
import { PeerUnreachableError } from "../src/peer-presence.js";
import { mapTwinError } from "../src/server/twins.js";

/* Repair sync with the twin offline failed the request with "fetch failed" (500) and sent an error
   report (2026-12-06). An offline twin is an answer for the person, not a server fault. */

function mapped(error: unknown): { status?: number; body?: unknown; passedOn?: unknown } {
  const result: { status?: number; body?: unknown; passedOn?: unknown } = {};
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: unknown) { result.body = body; return this; },
  } as unknown as Response;
  mapTwinError(error, response, ((passed: unknown) => { result.passedOn = passed; }) as NextFunction);
  return result;
}

test("a twin that does not answer is a 503 with a plain reason, not an unhandled error", () => {
  const relayDown = new TypeError("fetch failed", { cause: new Error("No relay can reach that machine right now") });
  const timedOut = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  for (const error of [relayDown, timedOut, new PeerUnreachableError("peer")]) {
    const result = mapped(error);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { error: "The twin did not answer. Try again when both machines are online." });
    assert.equal(result.passedOn, undefined);
  }
});

test("other failures still reach the server's error handler", () => {
  const failure = new Error("disk I/O error");
  assert.equal(mapped(failure).passedOn, failure);
});
