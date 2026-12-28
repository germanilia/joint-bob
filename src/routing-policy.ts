import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openNodeDatabase } from "./node-database.js";
import { z } from "zod";
import { getDifficultyClassifier, listDifficultyClassifiers } from "./classifiers/registry.js";
import { DIFFICULTY_RUBRIC } from "./classifiers/typesafe.js";
import { listDiscoveredHarnesses } from "./harnesses/registry.js";
import type { HarnessModel } from "./harnesses/runtime.js";
import { resolveDataDirectory } from "./data-directory.js";
import { type ReplicationEvent } from "./replication.js";
import { piModelAllowed } from "./pi-model-policy.js";
import { currentClaudeModel, isRetiredModel } from "./retired-models.js";

/** The routing policy of the implicit legacy cluster, where every peer sees every project. */
export const LEGACY_CLUSTER_ID = "";
export const ROUTING_LEVELS = 10;
const GOOGLE_ROUTING_MODEL = /^(?:(?:google|models)\/)?(?:gemini|gemma)(?:$|[-._/])/i;
const GLM_ROUTING_MODEL = /^(?:zai\/)?glm-/i;
const SUNSETTED_GLM_MODEL = /^(?:zai\/)?glm-(?:[0-4](?:[.-]|$)|5(?:$|-|(?:\.[0-3])(?:-|$)))/i;
const OPENAI_ROUTING_MODEL = /^(?:openai\/)?(?:gpt|o[134]|codex)(?:$|[-._/])/i;
const ANTHROPIC_ROUTING_MODEL = /^(?:anthropic\/)?(?:default|haiku|sonnet|opus|fable|claude(?:$|[-._/\[])|.*[-._/]claude(?:$|[-._/\[]))/i;

export function automaticRoutingModelAllowed(provider: string | undefined, modelId: string, harness?: string): boolean {
  if (isRetiredModel(provider ?? "", modelId)) return false;
  if (harness === "antigravity") return modelId === "default" || GOOGLE_ROUTING_MODEL.test(modelId);
  if (harness === "pi") return piModelAllowed(provider, modelId) && provider === "zai" && GLM_ROUTING_MODEL.test(modelId) && !SUNSETTED_GLM_MODEL.test(modelId);
  if (harness === "codex") return (!provider || provider === "openai-codex" || provider === "openai") && OPENAI_ROUTING_MODEL.test(modelId);
  if (harness === "claude") return (!provider || provider === "claude" || provider === "anthropic") && ANTHROPIC_ROUTING_MODEL.test(modelId);
  return true;
}

/** True when the harness lists this model here. "default" is the harness's own choice and always
    runs (a signed-in Kiro lists only real model IDs); without a catalogue, validateSettings decides. */
export function routingCandidateListed(listed: Set<string> | null, provider: string, modelId: string): boolean {
  return !listed || modelId === "default" || listed.has(`${provider}\0${modelId}`);
}

const levelKeys = Array.from({ length: ROUTING_LEVELS }, (_, index) => String(index + 1));

export const routingCandidateSchema = z.object({
  provider: z.string().trim().min(1).max(200).optional(),
  modelId: z.string().trim().min(1).max(300),
  thinkingLevel: z.string().trim().min(1).max(16),
}).strict();
export type RoutingCandidate = z.infer<typeof routingCandidateSchema>;

export const routingMappingSchema = routingCandidateSchema.extend({
  description: z.string().trim().min(1).max(1000),
  /** Tried in order when the primary model cannot run on this machine. */
  fallbacks: z.array(routingCandidateSchema).max(8).optional(),
}).strict();
export type RoutingMapping = z.infer<typeof routingMappingSchema>;

export const routingCadenceSchema = z.object({
  mode: z.enum(["first-message", "every-n"]),
  n: z.number().int().min(1).max(500).optional(),
}).strict().superRefine((value, context) => {
  if (value.mode === "every-n" && value.n === undefined) context.addIssue({ code: z.ZodIssueCode.custom, message: "Every-n cadence requires n" });
  if (value.mode === "first-message" && value.n !== undefined) context.addIssue({ code: z.ZodIssueCode.custom, message: "First-message cadence cannot carry n" });
});

export const routingPolicySchema = z.object({
  enabled: z.boolean(),
  classifierId: z.string().trim().min(1).max(80),
  evalCadence: routingCadenceSchema,
  /** Number of recent user/assistant messages, including the current prompt, sent to the classifier. Optional for policies saved by older releases. */
  contextMessages: z.number().int().min(1).max(100).optional(),
  confidenceThreshold: z.number().min(0).max(1),
  harnesses: z.record(z.string().trim().min(1).max(80), z.object({
    levels: z.record(z.string().trim().regex(/^(10|[1-9])$/), routingMappingSchema.nullable()),
  }).strict()),
}).strict();
export type RoutingPolicy = z.infer<typeof routingPolicySchema>;

export interface StoredRoutingPolicy {
  clusterId: string;
  policy: RoutingPolicy;
  revision: number;
  leaderNodeId: string;
  updatedBy: string;
  updatedAt: string;
}

export class RoutingPolicyError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

interface PolicyRow { cluster_id: string; policy: string; revision: number; leader_node_id: string; updated_by: string; updated_at: string }

let database: DatabaseSync | undefined;

export function ensureRoutingPolicySchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS cluster_routing_policies(cluster_id TEXT PRIMARY KEY, policy TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), leader_node_id TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, origin_node_id TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS cluster_routing_pending(cluster_id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated_at TEXT NOT NULL,origin_node_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cluster_v2_routing_deliveries(cluster_id TEXT NOT NULL,peer_id TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(cluster_id,peer_id,revision));`);
}

export function routingPolicyDatabase(): DatabaseSync {
  if (database) return database;
  const directory = resolveDataDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = openNodeDatabase(path.join(directory, "node.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  ensureRoutingPolicySchema(db);
  database = db;
  return db;
}

/** Validates a policy against the registered harnesses and classifiers on this node. */
export function validateRoutingPolicy(policy: unknown): RoutingPolicy {
  const parsed = routingPolicySchema.parse(policy);
  // A Claude release retired after the policy was saved runs on its family alias, as saved defaults and pools do.
  // fix: saving any change refused "claude-opus-5-5 is not allowed for automatic routing" (ilia-mac-2, 2026-12-28).
  for (const mapping of Object.values(parsed.harnesses.claude?.levels ?? {})) {
    for (const candidate of mapping ? [mapping, ...(mapping.fallbacks ?? [])] : []) candidate.modelId = currentClaudeModel(candidate.modelId);
  }
  if (!getDifficultyClassifier(parsed.classifierId)) throw new RoutingPolicyError(400, `Unknown classifier: ${parsed.classifierId}`);
  for (const adapter of listDiscoveredHarnesses()) {
    const entry = parsed.harnesses[adapter.id];
    if (!entry) continue;
    for (const level of levelKeys) {
      const mapping = entry.levels[level];
      if (!mapping) continue;
      for (const candidate of [mapping, ...(mapping.fallbacks ?? [])]) {
        if (adapter.configuration?.fixedProvider && candidate.provider !== undefined && candidate.provider !== adapter.configuration.fixedProvider) {
          throw new RoutingPolicyError(400, `${adapter.label} models must use provider ${adapter.configuration.fixedProvider}`);
        }
        if (!adapter.configuration?.fixedProvider && !candidate.provider) throw new RoutingPolicyError(400, `${adapter.label} level ${level} mapping needs a provider`);
        const provider = candidate.provider ?? adapter.configuration?.fixedProvider;
        if (!automaticRoutingModelAllowed(provider, candidate.modelId, adapter.id)) throw new RoutingPolicyError(400, `${candidate.modelId} is not allowed for automatic routing`);
        if (adapter.configuration && !adapter.configuration.thinkingLevels.includes(candidate.thinkingLevel as never)) {
          throw new RoutingPolicyError(400, `${adapter.label} does not support thinking level ${candidate.thinkingLevel}`);
        }
      }
    }
  }
  for (const harnessId of Object.keys(parsed.harnesses)) {
    if (!listDiscoveredHarnesses().some((adapter) => adapter.id === harnessId)) throw new RoutingPolicyError(400, `Unknown harness: ${harnessId}`);
  }
  return parsed;
}

function parseStoredRoutingPolicy(value: unknown): RoutingPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return routingPolicySchema.parse(value);
  const candidate = { ...value } as Record<string, unknown>;
  // Releases before classifier choices used one free-form prompt and mappings had no descriptions.
  delete candidate.instructions;
  if (candidate.harnesses && typeof candidate.harnesses === "object" && !Array.isArray(candidate.harnesses)) {
    for (const harness of Object.values(candidate.harnesses)) {
      if (!harness || typeof harness !== "object" || Array.isArray(harness)) continue;
      const levels = (harness as Record<string, unknown>).levels;
      if (!levels || typeof levels !== "object" || Array.isArray(levels)) continue;
      for (const [level, mapping] of Object.entries(levels)) {
        if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) continue;
        const record = mapping as Record<string, unknown>;
        if (typeof record.description !== "string" || !record.description.trim()) record.description = DIFFICULTY_RUBRIC[Number(level) - 1];
      }
    }
  }
  return routingPolicySchema.parse(candidate);
}

function rowToStored(row: PolicyRow): StoredRoutingPolicy {
  return { clusterId: row.cluster_id, policy: parseStoredRoutingPolicy(JSON.parse(row.policy)), revision: row.revision, leaderNodeId: row.leader_node_id, updatedBy: row.updated_by, updatedAt: row.updated_at };
}

export function readRoutingPolicy(db: DatabaseSync, clusterId: string): StoredRoutingPolicy | null {
  activateAvailablePendingRoutingPolicies(db);
  const row = db.prepare("SELECT cluster_id,policy,revision,leader_node_id,updated_by,updated_at FROM cluster_routing_policies WHERE cluster_id = ?").get(clusterId) as PolicyRow | undefined;
  return row ? rowToStored(row) : null;
}

export function listRoutingPolicies(db: DatabaseSync): StoredRoutingPolicy[] {
  activateAvailablePendingRoutingPolicies(db);
  return (db.prepare("SELECT cluster_id,policy,revision,leader_node_id,updated_by,updated_at FROM cluster_routing_policies ORDER BY cluster_id").all() as unknown as PolicyRow[]).map(rowToStored);
}

export const clusterRoutingEventPayloadSchema = z.object({
  clusterId: z.string(),
  policy: routingPolicySchema.nullable(),
  revision: z.number().int().positive(),
  leaderNodeId: z.string().min(1),
  updatedBy: z.string().min(1),
  updatedAt: z.string().min(1),
  originNodeId: z.string().min(1),
}).strict();

function routingVersion(value: { updatedAt: string; originNodeId: string }): string { return `${value.updatedAt}\n${value.originNodeId}`; }

function applyRoutingPayload(db: DatabaseSync, payload: z.infer<typeof clusterRoutingEventPayloadSchema>): void {
  const existing = db.prepare("SELECT updated_at,origin_node_id FROM cluster_routing_policies WHERE cluster_id=?").get(payload.clusterId) as { updated_at: string; origin_node_id: string } | undefined;
  const pending = db.prepare("SELECT updated_at,origin_node_id FROM cluster_routing_pending WHERE cluster_id=?").get(payload.clusterId) as { updated_at: string; origin_node_id: string } | undefined;
  if (pending && routingVersion(payload) <= routingVersion({ updatedAt: pending.updated_at, originNodeId: pending.origin_node_id })) return;
  if (existing && routingVersion(payload) <= routingVersion({ updatedAt: existing.updated_at, originNodeId: existing.origin_node_id })) return;
  if (payload.policy === null) {
    db.prepare("DELETE FROM cluster_routing_policies WHERE cluster_id=?").run(payload.clusterId);
    db.prepare("DELETE FROM cluster_routing_pending WHERE cluster_id=?").run(payload.clusterId);
    return;
  }
  if (!getDifficultyClassifier(payload.policy.classifierId)) {
    db.prepare(`INSERT INTO cluster_routing_pending(cluster_id,payload,updated_at,origin_node_id) VALUES (?,?,?,?)
      ON CONFLICT(cluster_id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,origin_node_id=excluded.origin_node_id`)
      .run(payload.clusterId, JSON.stringify(payload), payload.updatedAt, payload.originNodeId);
    return;
  }
  db.prepare(`INSERT INTO cluster_routing_policies(cluster_id,policy,revision,leader_node_id,updated_by,updated_at,origin_node_id) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(cluster_id) DO UPDATE SET policy=excluded.policy,revision=excluded.revision,leader_node_id=excluded.leader_node_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at,origin_node_id=excluded.origin_node_id`)
    .run(payload.clusterId, JSON.stringify(payload.policy), payload.revision, payload.leaderNodeId, payload.updatedBy, payload.updatedAt, payload.originNodeId);
  db.prepare("DELETE FROM cluster_routing_pending WHERE cluster_id=?").run(payload.clusterId);
}

function activateAvailablePendingRoutingPolicies(db: DatabaseSync): void {
  const rows = db.prepare("SELECT payload FROM cluster_routing_pending").all() as unknown as Array<{ payload: string }>;
  for (const row of rows) {
    const payload = clusterRoutingEventPayloadSchema.parse(JSON.parse(row.payload));
    if (payload.policy && getDifficultyClassifier(payload.policy.classifierId)) {
      db.prepare("DELETE FROM cluster_routing_pending WHERE cluster_id=?").run(payload.clusterId);
      applyRoutingPayload(db, payload);
    }
  }
}

export function routingPolicyWarning(db: DatabaseSync, clusterId: string): { classifierId: string; revision: number; message: string } | null {
  activateAvailablePendingRoutingPolicies(db);
  const row = db.prepare("SELECT payload FROM cluster_routing_pending WHERE cluster_id=?").get(clusterId) as { payload: string } | undefined;
  if (!row) return null;
  const payload = clusterRoutingEventPayloadSchema.parse(JSON.parse(row.payload));
  if (!payload.policy) return null;
  return { classifierId: payload.policy.classifierId, revision: payload.revision, message: `Routing update paused: classifier ${payload.policy.classifierId} is not installed on this node. Using the previous policy.` };
}

/** Legacy replication applier. Selective clusters use signed manager snapshots. */
export function applyClusterRoutingEvent(db: DatabaseSync, event: ReplicationEvent): void {
  if (event.entityType !== "cluster.routing" || !["upsert", "delete"].includes(event.operation)) throw new Error("Unsupported routing replication event");
  const payload = clusterRoutingEventPayloadSchema.parse(event.payload);
  if ((event.operation === "upsert") !== (payload.policy !== null) || event.entityKey !== (payload.clusterId || "legacy")) throw new Error("Malformed routing replication event");
  if (payload.clusterId !== LEGACY_CLUSTER_ID && !db.prepare("SELECT 1 FROM sharing_clusters WHERE id=?").get(payload.clusterId)) return;
  applyRoutingPayload(db, payload);
}

/** True when this prompt ordinal is an evaluation point under the policy's cadence. */
export function routingEvalDue(policy: RoutingPolicy, promptOrdinal: number, lastEvalOrdinal: number | null): boolean {
  if (!policy.enabled) return false;
  if (lastEvalOrdinal === null) return true;
  if (policy.evalCadence.mode === "first-message") return false;
  return promptOrdinal - lastEvalOrdinal >= (policy.evalCadence.n ?? Number.POSITIVE_INFINITY);
}

const levelKeySchema = z.string().regex(/^(10|[1-9])$/);

export const routingDefaultsSchema = z.object({
  reviewedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().max(2000),
  sources: z.array(z.object({ id: z.string().min(1).max(20), title: z.string().min(1).max(300), url: z.string().url(), date: z.string().max(40) }).strict()).max(60),
  categories: z.array(z.object({
    level: levelKeySchema,
    description: z.string().trim().min(1).max(1000),
    /** A model scoring below this on the level is not good enough for it. */
    minimumScore: z.number().min(0).max(100),
  }).strict()).min(1).max(10),
  /** Per-harness evidence: model billing, API price and a 0–100 score per level from public evals. */
  models: z.record(z.string().min(1).max(80), z.array(z.object({
    provider: z.string().trim().min(1).max(200),
    modelId: z.string().trim().min(1).max(300),
    resolvedModelId: z.string().trim().min(1).max(300).optional(),
    billing: z.enum(["subscription", "api"]),
    /** USD per million tokens; null when the model has no public API price. */
    priceUsdPerMTok: z.object({ input: z.number().min(0), output: z.number().min(0) }).strict().nullable(),
    levels: z.record(levelKeySchema, z.object({ score: z.number().min(0).max(100), thinkingLevel: z.string().trim().min(1).max(16) }).strict()),
    evidence: z.string().max(1000),
  }).strict()).min(1).max(30)),
}).strict();
export type RoutingDefaults = z.infer<typeof routingDefaultsSchema>;
export type ScoredRoutingCandidate = { provider: string; modelId: string; thinkingLevel: string; score: number; billing: "subscription" | "api"; adequate: boolean };

/** The shipped defaults (src/routing-defaults.json), updated through releases. The path
    resolves to the package's src/ from both src/ and the compiled dist/. */
export function readRoutingDefaults(): RoutingDefaults {
  return routingDefaultsSchema.parse(JSON.parse(readFileSync(new URL("../src/routing-defaults.json", import.meta.url), "utf8")));
}

/** Input:output blended 3:1, as public price comparisons do. Unknown prices sort last. */
function blendedPrice(price: { input: number; output: number } | null): number {
  return price ? (3 * price.input + price.output) / 4 : Number.POSITIVE_INFINITY;
}

type LiveRoutingModel = HarnessModel & { harness: string; billing: "subscription" | "api" };

function releaseOf(id: string) {
  const name = id.toLowerCase().replace(/\[.*\]$|(?<=\d)-\d{8}$/g, "").replace(/^qwen(?=\d)/, "qwen-");
  const match = /^(claude-(?:opus|sonnet|haiku|fable)|gemini|gpt|glm|grok|deepseek|minimax|qwen)-[mv]?(\d+)(?:[.-](\d+))?(?:-([a-z][a-z0-9-]*))?$/.exec(name);
  if (!match) return undefined;
  const [, family, major, minor, tier] = match;
  return { family: tier ? `${family}-${tier}` : family, major: Number(major), minor: Number(minor ?? 0) };
}

function compareRelease(a: NonNullable<ReturnType<typeof releaseOf>>, b: NonNullable<ReturnType<typeof releaseOf>>) {
  return a.major - b.major || a.minor - b.minor;
}

function modelEvidence(defaults: RoutingDefaults, model: LiveRoutingModel, release: ReturnType<typeof releaseOf>) {
  const evidenceId = model.harness === "codex" ? model.resolvedModelId ?? model.id : model.id;
  const explicit = defaults.models[model.harness]?.find(entry => entry.provider === model.provider && entry.modelId === evidenceId);
  if (!release || explicit && !explicit.resolvedModelId) return explicit;
  if (!release.family.startsWith("claude-") || model.harness !== "claude" && model.harness !== "kiro") return undefined;
  // A release the table does not know yet keeps its family's newest earlier scores. Without this every new
  // Sonnet or Opus counts as inadequate and Bob Auto moves the turn to the most expensive scored tier.
  const earlier = (defaults.models.claude ?? []).flatMap(entry => {
    const resolved = entry.resolvedModelId ? releaseOf(entry.resolvedModelId) : undefined;
    return resolved && release.family === resolved.family && compareRelease(release, resolved) >= 0 ? [{ entry, resolved }] : [];
  });
  return earlier.sort((left, right) => compareRelease(right.resolved, left.resolved))[0]?.entry;
}

/** Rank only the authorized execution routes. The catalogue, not the score table, defines membership. */
export function rankAutomaticModels<T extends LiveRoutingModel>(defaults: RoutingDefaults, level: string,
  available: readonly T[], current: { harness: string; provider: string; modelId: string } | null) {
  const minimumScore = defaults.categories.find((category) => category.level === level)?.minimumScore ?? Number.POSITIVE_INFINITY;
  const releases = available.flatMap(model => {
    const id = model.resolvedModelId ?? model.id;
    const release = releaseOf(id);
    // Claude and Kiro can still offer a previous Claude release on accounts that have not received its successor.
    const claudeFallbackAllowed = (model.harness === "claude" || model.harness === "kiro") && release?.family.startsWith("claude-");
    if (!automaticRoutingModelAllowed(model.provider, id, model.harness) && !claudeFallbackAllowed) return [];
    return [{ model, release }];
  });
  const latest = new Map<string, NonNullable<ReturnType<typeof releaseOf>>>();
  for (const { release } of releases) {
    if (!release) continue;
    const previous = latest.get(release.family);
    if (!previous || compareRelease(release, previous) > 0) latest.set(release.family, release);
  }
  const currentReleases = releases.filter(({ release }) => !release || compareRelease(release, latest.get(release.family)!) === 0)
    .map(({ model, release }) => ({ model, evidence: modelEvidence(defaults, model, release), proxy: model.id === "default" || model.id === "auto" }));
  const scoredHarnesses = new Set(currentReleases.filter(({ model, proxy, evidence }) => !proxy && evidence?.levels[level]).map(({ model }) => model.harness));
  const ranked = currentReleases.map(({ model, evidence, proxy }) => {
    const sameHarness = current?.harness === model.harness;
    const sameModel = sameHarness && current.provider === model.provider && current.modelId === model.id;
    const evaluation = proxy && scoredHarnesses.has(model.harness) ? undefined : evidence?.levels[level];
    const metered = model.billing === "api";
    return { model, sameHarness, sameModel, proxy, metered,
      thinkingLevel: evaluation?.thinkingLevel, score: evaluation?.score ?? Number.NEGATIVE_INFINITY,
      adequate: evaluation !== undefined && evaluation.score >= minimumScore, price: metered ? blendedPrice(model.pricing?.rates ?? evidence?.priceUsdPerMTok ?? null) : 0 };
  });
  ranked.sort((left, right) => Number(right.adequate) - Number(left.adequate)
    || (left.adequate ? Number(left.metered) - Number(right.metered) || Number(right.sameHarness) - Number(left.sameHarness) || left.price - right.price : right.score - left.score)
    || Number(left.proxy) - Number(right.proxy) || (left.adequate ? left.score - right.score : 0)
    || Number(right.sameModel) - Number(left.sameModel) || Number(right.sameHarness) - Number(left.sameHarness)
    || Number(left.metered) - Number(right.metered) || left.price - right.price);
  return ranked.map(({ model, thinkingLevel }) => ({ ...model, thinkingLevel }));
}

/** One harness's candidates for a level: models scoring at least the level's minimum, subscription
    before API, then cheapest, then strongest. When none is good enough, the strongest come first. */
export function scoredCandidates(defaults: RoutingDefaults, harness: string, level: string): ScoredRoutingCandidate[] {
  const category = defaults.categories.find((item) => item.level === level);
  if (!category) return [];
  const scored = (defaults.models[harness] ?? []).filter((model) => automaticRoutingModelAllowed(model.provider, model.modelId, harness)).flatMap((model) => {
    const entry = model.levels[level];
    return entry ? [{ model, candidate: { provider: model.provider, modelId: model.modelId, thinkingLevel: entry.thinkingLevel, score: entry.score, billing: model.billing, adequate: entry.score >= category.minimumScore } }] : [];
  });
  const adequate = scored.filter((item) => item.candidate.adequate).sort((left, right) =>
    Number(left.model.billing === "api") - Number(right.model.billing === "api")
    || blendedPrice(left.model.priceUsdPerMTok) - blendedPrice(right.model.priceUsdPerMTok)
    || right.candidate.score - left.candidate.score);
  const ordered = adequate.length ? adequate : scored.sort((left, right) => right.candidate.score - left.candidate.score);
  return ordered.slice(0, 9).map((item) => item.candidate);
}

/** Providers a harness reaches through a subscription, from the shipped defaults. */
export function subscriptionProviders(harness: string, defaults: RoutingDefaults = readRoutingDefaults()): Set<string> {
  return new Set((defaults.models[harness] ?? []).filter((model) => model.billing === "subscription").map((model) => model.provider));
}

/** Subscription before API, keeping the configured order within each. */
export function subscriptionFirst<T extends { provider?: string }>(harness: string, candidates: T[]): T[] {
  const subscribed = subscriptionProviders(harness);
  const billedBySubscription = (candidate: T) => candidate.provider === undefined || subscribed.has(candidate.provider);
  return [...candidates.filter(billedBySubscription), ...candidates.filter((candidate) => !billedBySubscription(candidate))];
}

/** Builds the immutable Joint Bob preset from the scores in src/routing-defaults.json. Harnesses
    the file does not list stay blank. */
export function defaultRoutingPolicy(): RoutingPolicy {
  const defaults = readRoutingDefaults();
  const harnesses: RoutingPolicy["harnesses"] = {};
  for (const adapter of listDiscoveredHarnesses()) {
    if (!adapter.configuration) continue;
    const levelsMap: RoutingPolicy["harnesses"][string]["levels"] = {};
    const fixed = adapter.configuration.fixedProvider;
    for (const category of defaults.categories) {
      const candidates = scoredCandidates(defaults, adapter.id, category.level);
      if (!candidates.length) continue;
      const [first, ...rest] = candidates.map(({ provider, modelId, thinkingLevel }) => ({ ...(fixed ? {} : { provider }), modelId, thinkingLevel }));
      levelsMap[category.level] = { ...first, description: category.description, ...(rest.length ? { fallbacks: rest } : {}) };
    }
    harnesses[adapter.id] = { levels: levelsMap };
  }
  return { enabled: true, classifierId: listDifficultyClassifiers()[0]?.id ?? "typesafe", evalCadence: { mode: "every-n", n: 1 }, contextMessages: 4, confidenceThreshold: 0.3, harnesses };
}

/** What Settings shows: each level's scored candidates per harness, in the order routing tries them. */
export function routingDefaultsView() {
  const defaults = readRoutingDefaults();
  return {
    reviewedAt: defaults.reviewedAt,
    notes: defaults.notes,
    categories: defaults.categories.map((category) => ({
      level: category.level,
      description: category.description,
      candidates: Object.fromEntries(Object.keys(defaults.models).map((harness) => [harness, scoredCandidates(defaults, harness, category.level)]).filter(([, candidates]) => candidates.length)),
    })),
  };
}
