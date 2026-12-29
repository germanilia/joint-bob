import type { Request, Response } from "express";

/** The abort reason when the caller closes the connection. Callers sharing one transfer may see each other's. */
export class TransferCancelledError extends Error {
  constructor() { super("Transfer cancelled by the caller"); }
}

/** Aborts when the caller closes the connection before the answer is sent. */
export function takeoverSignal(response: Response): AbortSignal {
  const controller = new AbortController();
  const cancel = () => controller.abort(new TransferCancelledError());
  if (response.destroyed) cancel();
  response.once("close", () => { if (!response.writableEnded) cancel(); });
  return controller.signal;
}

/**
 * True when `error` is the caller's cancellation of the transfer: nobody is waiting for the answer, so it is only
 * logged. Any other error, even one that arrives after the caller left, stays a fault.
 */
export function callerLeftTakeover(request: Pick<Request, "method" | "path">, signal: AbortSignal, error: unknown): boolean {
  if (!signal.aborted || !(error instanceof TransferCancelledError)) return false;
  console.warn(`${request.method} ${request.path} stopped after the caller closed the request: ${error.message}`);
  return true;
}

/**
 * The error a transfer throws after cancelling its fence on the source failed. When the caller already left and the
 * source did not answer, the caller's cancellation stays the error, so it is only logged: nobody waits for the answer,
 * and the next take-ownership settles the fence. Any other cancellation failure is a fault.
 */
export function fenceCancelFailure(error: unknown, failure: unknown, sourceUnreachable: boolean): unknown {
  const reason = failure instanceof Error ? failure.message : failure;
  if (error instanceof TransferCancelledError && sourceUnreachable) {
    console.warn(`Transfer fence was not cancelled after the caller left; the next take-ownership settles it: ${reason}`);
    return error;
  }
  return new Error(`${error instanceof Error ? error.message : error}. Transfer cancellation failed: ${reason}`);
}
