/**
 * Paces a refresh that change notices start. The first notice after a quiet spell runs it at once (after `firstMs`); notices
 * within `gapMs` of the last run fold into one run at the end of the gap. A notice is always followed by a run that starts
 * after it, so nothing is missed; only the count drops. On 2026-12-12 each open page read the board, the running list and the
 * conversation list once or twice a second while conversations ran (every notice started a read), and each read built lists
 * for every project. A click calls the refresh itself, not this.
 */
export function paced(run, gapMs, firstMs = 0) {
  let timer = null;
  let lastAt = -Infinity;
  return function schedule() {
    if (timer) return;
    const wait = Math.max(firstMs, lastAt + gapMs - Date.now());
    timer = setTimeout(() => {
      timer = null;
      lastAt = Date.now();
      run();
    }, wait);
  };
}

/** How long an open, untouched tab keeps background polling before pausing until the person returns. */
export const IDLE_POLL_PAUSE_MS = 5 * 60_000;

export function createPageActivity({
  idleMs = IDLE_POLL_PAUSE_MS,
  now = () => Date.now(),
  isHidden = () => typeof document !== "undefined" && Boolean(document.hidden),
} = {}) {
  let lastInputAt = now();
  let paused = isHidden();
  const wakeListeners = new Set();

  function active() {
    if (isHidden() || now() - lastInputAt >= idleMs) {
      paused = true;
      return false;
    }
    return true;
  }

  function noteActivity() {
    const wasPaused = paused || now() - lastInputAt >= idleMs;
    lastInputAt = now();
    if (isHidden()) {
      paused = true;
      return;
    }
    paused = false;
    if (wasPaused) for (const listener of [...wakeListeners]) listener();
  }

  function noteVisibility() {
    if (isHidden()) {
      paused = true;
      return;
    }
    noteActivity();
  }

  function onWake(listener) {
    wakeListeners.add(listener);
    return () => wakeListeners.delete(listener);
  }

  return { active, noteActivity, noteVisibility, onWake };
}

const defaultPageActivity = createPageActivity();

if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.addEventListener("visibilitychange", defaultPageActivity.noteVisibility);
  window.addEventListener("focus", defaultPageActivity.noteActivity);
  for (const eventName of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(eventName, defaultPageActivity.noteActivity, { passive: true, capture: true });
  }
}

export function pageActive() {
  return defaultPageActivity.active();
}

export function onPageWake(listener) {
  return defaultPageActivity.onWake(listener);
}
