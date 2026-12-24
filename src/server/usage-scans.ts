import type { Response } from "express";

/** The browser closed the request or stopped waiting for it, so nobody would read the answer. */
export class UsageAskerGone extends Error {}

const LONG_SCAN_MS = 50;
const AFTER_LONG_SCAN_MS = 25;
let line: Promise<unknown> = Promise.resolve();
/** Requests pile up during a long scan and get time to be answered; after a short one, one pass of the event loop will do. */
const rest = (heldMs: number): Promise<void> => new Promise((resolve) => {
  if (heldMs < LONG_SCAN_MS) setImmediate(resolve); else setTimeout(resolve, AFTER_LONG_SCAN_MS);
});

/**
 * A usage scan holds the server's one thread while its query runs, and the Costs page asks for seven
 * parts at once. Back to back they stopped a Mac's whole app for minutes (2026-12-24): each round took
 * longer than the page waited, and the server went on with rounds nobody was waiting for. So scans
 * stand in one line, other requests are answered between two, and one whose asker has gone is skipped.
 */
export function usageScan<T>(response: Pick<Response, "destroyed">, scan: () => T): Promise<T> {
  let startedAt = 0;
  const result = line.then(() => {
    startedAt = performance.now();
    if (response.destroyed) throw new UsageAskerGone("The usage request was closed");
    return scan();
  });
  const next = () => rest(performance.now() - startedAt);
  line = result.then(next, next);
  return result;
}
