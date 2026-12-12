export type ViewerPoint = { x: number; y: number };

// A slow browser needs the newest position, not a backlog of stale moves.
export function viewerDrag() {
  let point: ViewerPoint | null = null;
  let ended = false;
  let cancelled = false;
  let wake: (() => void) | undefined;
  const timer = setTimeout(() => cancel(), 30_000);
  timer.unref();

  function cancel() {
    cancelled = ended = true;
    point = null;
    clearTimeout(timer);
    wake?.();
  }

  return {
    cancel,
    get ended() { return ended; },
    get cancelled() { return cancelled; },
    put(next: ViewerPoint, end: boolean) {
      if (ended) return;
      point = next;
      ended = end;
      wake?.();
    },
    async next() {
      if (!point && !ended) await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
      const next = point;
      point = null;
      return next;
    },
  };
}
