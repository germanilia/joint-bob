/**
 * Which agents were installed and signed in on this node at the last check. Checking runs
 * each agent's command-line tool, so src/background-agent.ts keeps the answer here and
 * refreshes it in the background. This module imports nothing, so settings can read it.
 */
/** The model Full Auto picks for Joint Bob's own work, from what the ready agents offer. */
export interface AutomaticPick { harnessId: string; provider: string; modelId: string; thinkingLevel: string }
interface Readiness { ready: string[]; at: number; automatic?: AutomaticPick }
let known: Readiness | undefined;

export function knownReadyHarnesses(): Readiness | undefined {
  return known;
}

export function rememberReadyHarnesses(ready: string[], at = Date.now(), automatic?: AutomaticPick): void {
  known = { ready: [...ready], at, automatic };
}

export function forgetReadyHarnesses(): void {
  known = undefined;
}
