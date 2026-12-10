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
