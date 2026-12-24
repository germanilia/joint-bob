import type { HarnessModel, HarnessModelSettings } from "../harnesses/runtime.js";
import type { HarnessId } from "../types.js";
import type { ProfileProvider } from "./store.js";
import { currentClaudeModel } from "../retired-models.js";

export type PoolFailureReason = "quota" | "rate" | "empty" | "auth" | "model" | "unavailable" | "other";

export class PoolAttemptFailure extends Error {
  constructor(readonly reason: PoolFailureReason, readonly started: boolean, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PoolAttemptFailure";
  }
}

export function orderPoolCandidates<C extends { provider: ProfileProvider }>(
  candidates: readonly C[], preferredProvider?: ProfileProvider, sameProviderOnly = false,
): C[] {
  const eligible = sameProviderOnly && preferredProvider
    ? candidates.filter((candidate) => candidate.provider === preferredProvider)
    : [...candidates];
  if (!preferredProvider) return eligible;
  return [
    ...eligible.filter((candidate) => candidate.provider === preferredProvider),
    ...eligible.filter((candidate) => candidate.provider !== preferredProvider),
  ];
}

export interface PoolClassifierModelMapping { provider: string; modelId: string; reasoning?: string }

function profileProviderForModel(provider: string): ProfileProvider | undefined {
  if (provider === "anthropic" || provider === "claude") return "claude";
  if (provider === "kiro") return "kiro";
  if (provider === "antigravity") return "antigravity";
  return provider === "openai-codex" ? provider : undefined;
}

export function resolvePoolModelSettings(engine: HarnessId, candidateProvider: ProfileProvider, initial: HarnessModelSettings,
  mapping?: PoolClassifierModelMapping, fallbackModel?: string): HarnessModelSettings {
  if (engine === "codex" && candidateProvider === "codex" && initial.provider === "openai-codex") return initial;
  if (candidateProvider === "pi" && engine === "pi") return initial;
  if (profileProviderForModel(initial.provider) === candidateProvider) return initial;
  if (engine !== "pi") throw new Error("This harness cannot switch providers while using a subscription pool");
  if (mapping && profileProviderForModel(mapping.provider) === candidateProvider) {
    return { ...initial, provider: candidateProvider === "claude" ? "anthropic" : candidateProvider,
      modelId: mapping.modelId, reasoning: mapping.reasoning ?? initial.reasoning };
  }
  if (!fallbackModel) throw new Error(`Configure a fallback model for ${candidateProvider} in this pool before cross-provider failover`);
  // The turn keeps its effort; promptOnSubscriptionPool moves it to the nearest one the fallback model offers.
  return { ...initial, provider: candidateProvider === "claude" ? "anthropic" : candidateProvider, modelId: fallbackModel };
}

/** A single harness choice is optional; an incompatible or removed model uses the destination's default. */
export function resolvePoolSwitchModel(candidate: ProfileProvider, initial: HarnessModelSettings, selected: string | undefined,
  models: HarnessModel[], defaults: { provider: string; modelId: string; thinkingLevel: string }): HarnessModelSettings {
  const compatible = models.filter((model) => candidate === "pi" || candidate === "codex" && model.provider === "openai-codex" || model.provider === candidate || candidate === "claude" && model.provider === "anthropic");
  const chosen = selected ? compatible.find((model) => selected === `${model.provider}/${model.id}` || selected === model.id) : undefined;
  const model = chosen ?? compatible.find((model) => model.provider === defaults.provider && model.id === defaults.modelId) ?? compatible[0];
  if (!model) throw new Error(`No compatible default model for ${candidate}`);
  return { ...initial, provider: model.provider, modelId: model.id, reasoning: chosen ? initial.reasoning : defaults.thinkingLevel };
}

export function resetTime(message: string, provider: string): number | undefined {
  const match = /(?:reset(?:s| time)?|until|retry|available|try again)[^\d]{0,30}(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)(?:\s*(Z|[+-]\d\d:?\d\d))?/i.exec(message);
  if (!match) return;
  const time = Date.parse(match[1] + "T" + match[2] + (match[3] ?? (provider === "zai" ? "+08:00" : "Z")));
  if (Number.isFinite(time)) return time;
}

const SUBSCRIPTION_USAGE_LIMIT = /usage limit|weekly\/monthly limit exhausted|hit your [\w'’ -]*limit|insufficient_quota|quota[_ -]?(?:exceeded|exhausted)/i;

export function classifyPoolAttemptFailure(error: unknown, started: boolean): PoolAttemptFailure | undefined {
  if (error instanceof PoolAttemptFailure) {
    return new PoolAttemptFailure(error.reason, started || error.started, error.message, { cause: error });
  }
  if (!(error instanceof Error)) return undefined;
  const details = error as Error & { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = details.status ?? details.statusCode;
  const code = String(details.code ?? "").toLowerCase();
  const message = `${code} ${error.message}`.toLowerCase();
  // Claude reports a subscription limit as "You've hit your 5-hour limit" with the code rate_limit.
  const reason: PoolFailureReason | undefined = SUBSCRIPTION_USAGE_LIMIT.test(message) || /\b1308\b|insufficient balance|billing_error/.test(message)
    ? "quota"
    : /\b(?:model[_ -]not[_ -]found|model unavailable|model (?:is )?not available|problem with the selected model)\b/.test(message) ? "model"
    : status === 401 || status === 403 || /invalid_grant|authentication[_ -]?(?:error|failed)|unauthorized|token (?:expired|revoked)|authentication token has expired|sign[- ]in required|sign in to .* (?:again|on this node)|sign in on this node|sign in to native codex/.test(message)
      ? "auth"
      : /\bauth\b/.test(message) ? "auth"
    : status === 429 || /\b(?:1302|429)\b|rate[_ -]?limit|too many requests/.test(message) ? "rate"
    : /econnreset|econnrefused|etimedout|enotfound|fetch failed|network error|profile .*deleted|profile not found|not authorized this profile|removed this profile|service unavailable|not signed in|configure .* in pi profile/.test(message) ? "unavailable"
    : undefined;
  return reason ? new PoolAttemptFailure(reason, started, error.message, { cause: error }) : undefined;
}

export function canTryAnotherModel(failure: PoolAttemptFailure | undefined): boolean {
  return Boolean(failure && !failure.started && (failure.reason === "model" || failure.reason === "rate" || failure.reason === "quota"));
}

/** Whether an account ran out of its plan's usage (not a per-model rate limit): the person is told, it is not a fault. */
export function usageLimitReached(error: unknown): boolean {
  const failure = classifyPoolAttemptFailure(error, false);
  return failure?.reason === "quota" && SUBSCRIPTION_USAGE_LIMIT.test(failure.message);
}

/** A failure the next pool member can take over from: quota or sign-in at any point, an unusable member before it starts. */
function handsOver(failure: PoolAttemptFailure): boolean {
  return failure.started ? failure.reason === "quota" || failure.reason === "rate" || failure.reason === "auth" : ["quota", "auth", "model", "unavailable", "rate", "empty"].includes(failure.reason);
}

/**
 * A token the member's sign-in has since replaced: the relay proxy's answer to a placeholder it no longer knows
 * (relay-proxy.ts), or Anthropic's to an access token revoked while a turn held it. Claude answers the latter
 * as "Failed to authenticate: OAuth token revoked" (API: "OAuth access token has been revoked").
 * fix: a Claude turn that waited 20 minutes on a background task failed that way, and the next turn 12 s later ran
 * on the profile's current token (Contigos, 2026-12-09).
 */
const STALE_TOKEN = /unknown or expired relay proxy token|oauth (?:access )?token (?:has been )?revoked/i;

/**
 * Runs a turn on each pool member in turn until one finishes it. A member that fails before
 * starting is rolled back to the last checkpoint and the next one gets the same prompt. A member
 * that runs out of quota or sign-in mid-turn keeps the work it did: the next member is told to
 * continue (`continuing`), so nothing already done is replayed.
 */
export async function runPoolAttempts<T, C extends { provider: ProfileProvider }>(
  candidates: readonly C[],
  preferredProvider: ProfileProvider | undefined,
  attempt: (candidate: C, continuing: boolean) => Promise<T>,
  checkpoint: () => Promise<() => Promise<void>>,
  sameProviderOnly = false,
): Promise<T> {
  const ordered = orderPoolCandidates(candidates, preferredProvider, sameProviderOnly);
  if (!ordered.length) throw new Error("No compatible subscription profile is available in this pool");
  let restore = await checkpoint();
  let continuing = false;
  let staleTokenRetried = -1;
  for (let index = 0; index < ordered.length; index += 1) {
    try { return await attempt(ordered[index], continuing); }
    catch (error) {
      const failure = classifyPoolAttemptFailure(error, false);
      if (!failure || !handsOver(failure)) throw error;
      // A service restart wipes the relay proxy's placeholder tokens, and a refreshed sign-in replaces a held one; the member
      // itself is fine, so its next attempt reads its current token. One that is still refused then fails the turn.
      const staleToken = STALE_TOKEN.test(failure.message) && staleTokenRetried !== index;
      if (index === ordered.length - 1 && !staleToken) throw failure;
      if (failure.started) {
        continuing = true;
        restore = await checkpoint();
      } else await restore();
      if (staleToken) {
        staleTokenRetried = index;
        index -= 1;
      }
    }
  }
  throw new Error("Subscription pool attempts ended unexpectedly");
}

/** Claude families, strongest first. Haiku is left out: a turn reaches it only when someone picks it. */
const CLAUDE_LADDER_FAMILIES = ["fable", "opus", "sonnet"];

/** Strongest first: by family, then the newer version ("claude-fable-5-2" before "claude-fable-5"; a date suffix is no version). */
function claudeLadderOrder(left: string, right: string): number {
  const rank = (id: string) => {
    const name = id.replace(/\[.*\]$/, "");
    const family = CLAUDE_LADDER_FAMILIES.findIndex((entry) => name.includes(entry));
    const version = /(\d+)(?:-(\d{1,2}))?(?=\D|$)/.exec(name);
    return { family: family < 0 ? CLAUDE_LADDER_FAMILIES.length : family, version: version ? Number(version[1]) + Number(version[2] ?? 0) / 100 : 0 };
  };
  const a = rank(left);
  const b = rank(right);
  return a.family - b.family || b.version - a.version;
}

/**
 * The models one pool member may answer with, in the order they are tried when one is rate-limited before it answers: the
 * chosen one, the pool's fallback model for the member, then the member's other models strongest first. Haiku is never added:
 * a turn that has run out of stronger models goes on to the next member instead. Only Claude limits each model on its own, so
 * only a Claude member has more than one; another provider's limit is the account's, and the next member is the way on.
 * fix: a Fable turn went Fable 5 → 5.1 → 5.2 → Haiku 4.5 in list order, past Opus, Sonnet and the pool's fallback Opus 5.5
 * (homeserver, 2026-11-15).
 */
export function memberModelLadder(candidate: ProfileProvider, first: { provider: string; modelId: string }, models: HarnessModel[],
  fallbackModel?: string, limit = 4): string[] {
  if (candidate !== "claude") return [first.modelId];
  const claude = models.filter((model) => (model.provider === "anthropic" || model.provider === "claude") && model.id !== first.modelId);
  // A fallback saved on a retired release ("claude-opus-5-5") is the family's current model, which the list still has.
  const saved = fallbackModel?.replace(/^(?:claude|anthropic)\//, "");
  const fallback = saved ? (claude.find((model) => model.id === saved) ?? claude.find((model) => model.id === currentClaudeModel(saved)))?.id : undefined;
  const others = claude.map((model) => model.id).filter((id) => id !== fallback && !/haiku/i.test(id)).sort(claudeLadderOrder);
  return [first.modelId, ...(fallback ? [fallback] : []), ...others].slice(0, limit);
}

/**
 * A limit on how fast one model may be called ("would exceed your account's rate limit"), which another model does not share.
 * A usage limit ("You've hit your 5-hour limit", an exhausted quota) is the whole subscription's: the next member takes over.
 */
function modelRateLimited(failure: PoolAttemptFailure): boolean {
  const message = failure.message.toLowerCase();
  return failure.reason === "rate" || failure.reason === "quota" && /rate[_ -]?limit|too many requests|429/.test(message) && !SUBSCRIPTION_USAGE_LIMIT.test(message) && !/quota|billing/.test(message);
}

/**
 * Runs one member's attempt on each model of its ladder until one answers. A model rejection or per-model rate limit before output moves to
 * the next model (the state is rolled back first); anything else, or a limit on the last model, goes on as the member's failure.
 */
export async function runOnModels<T>(models: readonly string[], attempt: (modelId: string) => Promise<T>, restore: () => Promise<void>): Promise<T> {
  for (const [index, modelId] of models.entries()) {
    try { return await attempt(modelId); }
    catch (error) {
      const failure = classifyPoolAttemptFailure(error, false);
      if (!failure || !(failure.reason === "model" || modelRateLimited(failure)) || failure.started || index === models.length - 1) throw error;
      console.warn(`Pool model ${modelId} was rejected; trying ${models[index + 1]}`);
      await restore();
    }
  }
  throw new Error("A pool member has no model to try");
}
