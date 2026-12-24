import { ModelOutput } from "./output.js";
import { keepCodexCatalogue } from "../harnesses/codex/models.js";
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

function account(accountId?: string) {
  if (accountId) return accountId;
  const id = adminAccountId();
  if (!id) throw new Error("Bob Master needs the node administrator's connections.");
  return id;
}

export function masterSources(accountId?: string) {
  const id = account(accountId);
  return [
    ...listAccessibleProviderProfiles(id, "interactive").map(profile => ({ type: "connection" as const, id: profile.id, label: profile.label })),
    ...listSubscriptionPools(id).map(pool => ({ type: "pool" as const, id: pool.id, label: pool.name })),
  ];
}

function sourceProfiles(id: string, source: MasterSource) {
  if (source.type === "connection") return [accessibleProviderProfile(id, source.id, "interactive")];
  const pool = getSubscriptionPool(id, source.id);
  return pool.members.map(member => accessibleProviderProfile(id, member.profileId, "interactive"));
}

export async function masterSourceModels(source: MasterSource, accountId?: string): Promise<MasterModelChoice[]> {
  const models = new Map<string, MasterModelChoice>();
  const catalogues = await automationProfileCatalogues(sourceProfiles(account(accountId), source));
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
  start: (onText: (answer: string) => void, signal: AbortSignal) => Promise<{ answer: string }>, signal?: AbortSignal, output = new ModelOutput(),
) {
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  active.throwIfAborted();

  try {
    return await new Promise<unknown>((resolve, reject) => {
      let settled = false;
      active.addEventListener("abort", () => reject(active.reason), { once: true });
      function consume(text: string, final = false) {
        if (settled || active.aborted) return;
        try {
          const value = final ? output.finish(text) : output.read(text);
          if (value === undefined) return;
          settled = true;
          resolve(value);
        } catch (error) {
          settled = true;
          reject(error);
        }
      }
      start(consume, active).then(result => consume(result.answer, true), reject);
    });
  } finally {
    stop.abort();
  }
}

export async function runMasterModel(source: MasterSource, selected: Pick<MasterModelChoice, "harnessId" | "provider" | "id">, prompt: string, signal?: AbortSignal, thinkingLevel?: string, output?: ModelOutput, accountId?: string) {
  const id = account(accountId);
  // The turn validates the selected settings and pool. Avoid probing every member's model catalogue per action.
  const profiles = sourceProfiles(id, source);
  if (!profiles.some(profile => (profile.provider === "openai-codex" ? "pi" : profile.provider) === selected.harnessId)) {
    throw new Error("The selected harness is unavailable on this connection or pool.");
  }
  signal?.throwIfAborted();
  const pool = source.type === "pool" ? getSubscriptionPool(id, source.id) : undefined;
  return streamMasterAnswer((onText, active) => keepCodexCatalogue(() => withAutomationProfile({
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
  }))), signal, output);
}

/** Runs a connection or pool model and returns its raw text answer (used by Bob chat for non-JSON assistant replies). */
export async function runMasterText(
  source: MasterSource,
  selected: Pick<MasterModelChoice, "harnessId" | "provider" | "id">,
  args: { instructions: string; material: string; question?: string; cwd?: string; projectId?: string; readOnlyTools?: boolean; images?: Array<{ type: "image"; mimeType: string; data: string }> },
  signal?: AbortSignal,
  thinkingLevel?: string,
  accountId?: string,
): Promise<string> {
  const id = account(accountId);
  const profiles = sourceProfiles(id, source);
  if (!profiles.some(profile => (profile.provider === "openai-codex" ? "pi" : profile.provider) === selected.harnessId)) {
    throw new Error("The selected harness is unavailable on this connection or pool.");
  }
  signal?.throwIfAborted();
  const pool = source.type === "pool" ? getSubscriptionPool(id, source.id) : undefined;
  const result = await keepCodexCatalogue(() => withAutomationProfile({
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
    projectId: args.projectId ?? LEARNING_AGENT_SCOPE,
    cwd: args.cwd ?? getSettings().projects.homePath,
    harnessId: selected.harnessId,
    provider: selected.provider,
    modelId: selected.id,
    thinkingLevel: thinkingLevel ?? "",
    selection: { scope: "context", label: "Bob" },
    diff: args.material,
    question: args.question ?? "",
    instructions: args.instructions,
    images: args.images,
    readOnlyTools: args.readOnlyTools,
    signal,
    switchPoolHarness: Boolean(pool?.preferredModels?.length),
  })));
  return result.answer;
}
