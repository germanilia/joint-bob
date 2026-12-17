import { LEARNING_AGENT_SCOPE } from "../internal-sessions.js";
import { adminAccountId } from "../ownership.js";
import { withAutomationProfile } from "../provider-profiles/context.js";
import { getSubscriptionPool, listSubscriptionPools } from "../provider-profiles/pools.js";
import { accessibleProviderProfile, listAccessibleProviderProfiles } from "../provider-profiles/store.js";
import { automationProfileCatalogues } from "../server/automation-model-catalog.js";
import { runGitReview } from "../server/git-review-run.js";
import { getSettings } from "../settings.js";
import type { HarnessId } from "../types.js";

export type MasterSource = { type: "connection" | "pool"; id: string };
export type MasterModelChoice = { harnessId: HarnessId; provider: string; id: string; label: string; thinkingLevels: string[] };

function account() {
  const id = adminAccountId();
  if (!id) throw new Error("Bob Master needs the node administrator's connections.");
  return id;
}

export function masterSources() {
  const id = account();
  return [
    ...listAccessibleProviderProfiles(id, "interactive").map(profile => ({ type: "connection", id: profile.id, label: profile.label })),
    ...listSubscriptionPools(id).map(pool => ({ type: "pool", id: pool.id, label: pool.name })),
  ];
}

function sourceProfiles(id: string, source: MasterSource) {
  if (source.type === "connection") return [accessibleProviderProfile(id, source.id, "interactive")];
  const pool = getSubscriptionPool(id, source.id);
  return pool.members.map(member => accessibleProviderProfile(id, member.profileId, "interactive"));
}

export async function masterSourceModels(source: MasterSource): Promise<MasterModelChoice[]> {
  const models = new Map<string, MasterModelChoice>();
  const catalogues = await automationProfileCatalogues(sourceProfiles(account(), source));
  for (const { harness, models: offered } of catalogues) {
    for (const model of offered) {
      models.set(JSON.stringify([harness.id, model.provider, model.id]), {
        harnessId: harness.id, provider: model.provider, id: model.id,
        label: model.providerLabel ? `${model.label} · ${model.providerLabel}` : model.label,
        thinkingLevels: model.thinkingLevels,
      });
    }
  }
  return [...models.values()];
}

// Harnesses can keep a turn open after the JSON is complete. Only consume text deltas.
export async function streamMasterAnswer(
  start: (onText: (answer: string) => void, signal: AbortSignal) => Promise<{ answer: string }>, signal?: AbortSignal,
) {
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  active.throwIfAborted();

  const parse = (text: string) => JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  try {
    return await new Promise<unknown>((resolve, reject) => {
      active.addEventListener("abort", () => reject(active.reason), { once: true });
      start(text => {
        if (!text.trimEnd().endsWith("}")) return;
        try { resolve(parse(text)); }
        catch (error) { if (!(error instanceof SyntaxError)) reject(error); }
      }, active).then(result => {
        try { resolve(parse(result.answer)); }
        catch { reject(new Error("The selected model did not return a readable action. Try a shorter command.")); }
      }, reject);
    });
  } finally {
    stop.abort();
  }
}

export async function runMasterModel(source: MasterSource, selected: Pick<MasterModelChoice, "harnessId" | "provider" | "id">, prompt: string, signal?: AbortSignal, thinkingLevel?: string) {
  const id = account();
  // The turn validates the selected settings and pool. Avoid probing every member's model catalogue per action.
  const profiles = sourceProfiles(id, source);
  if (!profiles.some(profile => (profile.provider === "openai-codex" ? "pi" : profile.provider) === selected.harnessId)) {
    throw new Error("The selected harness is unavailable on this connection or pool.");
  }
  signal?.throwIfAborted();
  const pool = source.type === "pool" ? getSubscriptionPool(id, source.id) : undefined;
  return streamMasterAnswer((onText, active) => withAutomationProfile({
    usage: "interactive",
    accountId: id, profileId: source.type === "connection" ? source.id : null,
    poolId: source.type === "pool" ? source.id : null,
    ...(pool?.preferredModels?.length ? {
      preferredModels: [{
        provider: selected.harnessId === "codex" ? "codex" : selected.provider,
        modelId: selected.id,
      }, ...pool.preferredModels.filter(model =>
        model.modelId !== selected.id || model.provider !== selected.provider)],
    } : {}),
  }, () => runGitReview({
    projectId: LEARNING_AGENT_SCOPE, cwd: getSettings().projects.homePath, harnessId: selected.harnessId,
    provider: selected.provider, modelId: selected.id, thinkingLevel: thinkingLevel ?? "",
    selection: { scope: "context", label: "Bob Master" }, diff: "", question: "", instructions: prompt, onText, signal: active, switchPoolHarness: Boolean(pool?.preferredModels?.length),
  })), signal);
}
