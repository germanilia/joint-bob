import { forgetReadyHarnesses, knownReadyHarnesses, rememberReadyHarnesses, type AutomaticPick } from "./harness-readiness.js";
import { getHarnessRuntime, listHarnessModels } from "./harnesses.js";
import { listDiscoveredHarnesses } from "./harnesses/registry.js";
import { rankAutomaticModels, readRoutingDefaults } from "./routing-policy.js";
import { backgroundAgentNow, type ResolvedBackgroundAgent } from "./settings.js";
import type { HarnessId } from "./types.js";

/**
 * Joint Bob's own background work (Bob, summaries' fallback, titles, icons, knowledge
 * cleanup, the sync check and dashboards by default) runs on the background agent chosen in
 * Settings → Conversations, or automatically on the model Full Auto picks among the agents
 * signed in here. Whether an agent is signed in is answered by its command-line tool, so
 * the answer is kept for ten minutes and refreshed in the background when someone asks
 * after that; nothing polls.
 */
const READINESS_MAX_AGE_MS = 10 * 60_000;
let refreshing: Promise<string[]> | undefined;

async function harnessReady(id: string): Promise<boolean> {
  try {
    const runtime = await getHarnessRuntime(id as HarnessId);
    if ((await runtime.readiness(process.cwd())).length) return false;
    return !(await runtime.signInProblems()).length;
  } catch {
    return false;
  }
}

/** Background work is routine: the middle of routing's ten levels. */
const BACKGROUND_LEVEL = "5";

/** Full Auto's pick among the ready agents' models; none when routing supports none of them. */
async function automaticPick(ready: string[]): Promise<AutomaticPick | undefined> {
  const models = await Promise.all(ready.map(async (id) => {
    try {
      return (await listHarnessModels(id as HarnessId)).map((model) => ({ ...model, harness: id, billing: "subscription" as const }));
    } catch (error) {
      console.warn(`Full Auto cannot list ${id} models`, error instanceof Error ? error.message : error);
      return [];
    }
  }));
  const [best] = rankAutomaticModels(readRoutingDefaults(), BACKGROUND_LEVEL, models.flat(), null);
  if (!best) return undefined;
  const thinkingLevel = [best.thinkingLevel, "medium"].find((level) => level && best.thinkingLevels.includes(level)) ?? best.thinkingLevels[0];
  return { harnessId: best.harness, provider: best.provider, modelId: best.id, thinkingLevel };
}

/** Asks every agent that can run here whether it is installed and signed in; one check at a time. */
export function refreshHarnessReadiness(): Promise<string[]> {
  refreshing ??= (async () => {
    try {
      const candidates = listDiscoveredHarnesses().filter((adapter) => adapter.runtime);
      const answers = await Promise.all(candidates.map(async (adapter) => (await harnessReady(adapter.id)) ? adapter.id : undefined));
      const ready = answers.filter((id): id is string => Boolean(id));
      rememberReadyHarnesses(ready, Date.now(), await automaticPick(ready));
      return ready;
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

function readinessStale(): boolean {
  const known = knownReadyHarnesses();
  return !known || Date.now() - known.at > READINESS_MAX_AGE_MS;
}

/** The background agent now, from the last sign-in check; a stale check is refreshed for next time. */
export function backgroundAgent(): ResolvedBackgroundAgent {
  if (readinessStale()) void refreshHarnessReadiness().catch(() => undefined);
  return backgroundAgentNow();
}

/** The background agent after a sign-in check no older than ten minutes. */
export async function currentBackgroundAgent(): Promise<ResolvedBackgroundAgent> {
  if (readinessStale()) await refreshHarnessReadiness().catch(() => undefined);
  return backgroundAgentNow();
}

/** Full Auto's pick, whatever the background agent is set to; the background agent when routing supports no model here. */
export async function fullAutoAgent(): Promise<AutomaticPick> {
  if (readinessStale()) await refreshHarnessReadiness().catch(() => undefined);
  return knownReadyHarnesses()?.automatic ?? backgroundAgentNow();
}

/** Settings changed what an agent can do (paths, sign-in, Kiro on or off): check again. */
export function forgetHarnessReadiness(): void {
  forgetReadyHarnesses();
}

/** Who runs a piece of background work: its own choice when it has one, else the background agent. */
export interface AgentChoice { harnessId: HarnessId; provider: string; modelId: string; thinkingLevel: string }
export function agentFor(choice: { harnessId?: string; provider?: string; modelId?: string; thinkingLevel?: string } | undefined): AgentChoice {
  if (choice?.harnessId) return { harnessId: choice.harnessId as HarnessId, provider: choice.provider ?? "", modelId: choice.modelId ?? "", thinkingLevel: choice.thinkingLevel ?? "" };
  const { harnessId, provider, modelId, thinkingLevel } = backgroundAgent();
  return { harnessId: harnessId as HarnessId, provider, modelId, thinkingLevel };
}
