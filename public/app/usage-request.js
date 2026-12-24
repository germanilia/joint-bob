/* An aborted old scope is never replayed; a single timeout may be retried safely (GET only). */
export async function requestComparison(path, fetchDays, signal, timeoutMs = 30000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetchDays(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
    } catch (error) {
      if (attempt || signal.aborted || !["TimeoutError", "AbortError"].includes(error.name)) throw error;
    }
  }
}

/**
 * How long the Costs page leaves between two full reads while transcripts refresh. A read keeps the app
 * busy, so a slow one is followed by a longer pause and the app has most of the time for other work.
 */
export function reloadPauseMs(lastReadMs) {
  return Math.max(15_000, lastReadMs * 4);
}
