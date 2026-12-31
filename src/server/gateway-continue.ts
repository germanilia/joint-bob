/**
 * A turn cut short by a gateway error (502, 503 or 504) is continued for the person, at most twice in a row.
 * Held in memory: an update or restart drops a waiting continue, and the person sends it themselves.
 */
let delaysMs = [60_000, 180_000];
const conversations = new Map<string, { used: number; timer?: NodeJS.Timeout }>();

/** Calls `send` after the next delay when `error` is a gateway error and this conversation has a continue left. */
export function scheduleGatewayContinue(key: string, error: string, send: (status: string) => void): void {
  const status = /\bAPI Error: (50[234])\b/.exec(error)?.[1];
  const used = conversations.get(key)?.used ?? 0;
  const delay = delaysMs[used];
  if (!status || delay === undefined) return;
  clearTimeout(conversations.get(key)?.timer);
  const timer = setTimeout(() => send(status), delay);
  timer.unref();
  conversations.set(key, { used: used + 1, timer });
}

/** Another turn is starting: a waiting continue is not sent behind it. */
export function pauseGatewayContinue(key: string): void {
  clearTimeout(conversations.get(key)?.timer);
}

/** A turn completed, or the person wrote or pressed Stop: nothing is waiting and both continues are available again. */
export function forgetGatewayContinue(key: string): void {
  pauseGatewayContinue(key);
  conversations.delete(key);
}

export function gatewayContinueDelaysForTests(delays: number[]): () => void {
  const previous = delaysMs;
  delaysMs = delays;
  return () => { delaysMs = previous; conversations.clear(); };
}
