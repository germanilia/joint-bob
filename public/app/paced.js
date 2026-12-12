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
