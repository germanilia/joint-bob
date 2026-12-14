import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { preferredModelsSchema, legacyModels, type PreferredModel } from "./preferred-models.js";
import { z } from "zod";
import { settingsDatabase } from "../settings-store.js";
import { enqueueReplicationEvent, type ReplicationEvent } from "../replication.js";
import { adminAccountId } from "../ownership.js";
import { replaceAutomationPool } from "../webhooks.js";
import { replaceAutoResponderPool } from "../conversation-auto-respond.js";
import type { HarnessId } from "../types.js";
import { ensureClusterSubscriptionPoolSchema, poolMemberCompatible } from "./pool-sharing.js";
import {
  accessibleProviderProfile,
  ensureProviderProfileSchema,
  listSubscriptionSelections,
  matchingSelection,
  onlyOwnProfile,
  poolChoiceSchema,
  profileProviderSchema,
  providerProfile,
  setPoolChoice,
  subscriptionOwner,
  syncPoolChoices,
  type ProfileProvider,
  type ProfileScope,
  type ProfileSelection,
  type ProfileUsage,
  type ProviderProfile,
} from "./store.js";

const fallbackModelsSchema = z.object({
  codex: z.string().trim().min(1).max(200).optional(),
  claude: z.string().trim().min(1).max(200).optional(),
  // Retained for pools saved before model choices became harness-scoped.
  "openai-codex": z.string().trim().min(1).max(200).optional(),
  pi: z.string().trim().min(1).max(500).optional(),
}).strict().default({});
const poolInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  profileIds: z.array(z.string().uuid()).min(1),
  preferredModels: preferredModelsSchema.optional(),
  fallbackModels: fallbackModelsSchema,
}).strict().superRefine(({ profileIds }, ctx) => {
  if (new Set(profileIds).size !== profileIds.length) ctx.addIssue({ code: "custom", message: "Pool profiles must be unique" });
});
const memberSchema = z.object({ profileId: z.string().uuid(), position: z.number().int().nonnegative() }).strict();
const poolEventSchema = z.object({
  username: z.string().regex(/^[0-9a-f]{32}$/),
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  members: z.array(memberSchema),
  preferredModels: preferredModelsSchema.optional(),
  fallbackModels: fallbackModelsSchema,
  createdAt: z.string().datetime(),
  deleted: z.boolean(),
  // Sent only when set, so machines that predate the field keep accepting every other pool.
  automation: z.literal(true).optional(),
  updatedAt: z.string().datetime(),
  originNodeId: z.string().min(1).max(100),
}).strict().superRefine(({ members }, ctx) => {
  const positions = members.map(({ position }) => position);
  if (new Set(positions).size !== positions.length || positions.some((position) => position >= members.length)) {
    ctx.addIssue({ code: "custom", message: "Pool member positions must be unique and consecutive" });
  }
  if (new Set(members.map(({ profileId }) => profileId)).size !== members.length) {
    ctx.addIssue({ code: "custom", message: "Pool profiles must be unique" });
  }
});

type PoolStamp = { updatedAt: string; originNodeId: string };
export interface SubscriptionPool {
  id: string;
  owner: string;
  name: string;
  members: Array<{ profileId: string; position: number }>;
  preferredModels?: PreferredModel[];
  fallbackModels: Partial<Record<string, string>>;
  /** Marked for automation: automations may run on it, and its profiles count as shared for automation. */
  automation: boolean;
  createdAt: string;
  updatedAt: string;
}
export type SubscriptionChoice =
  | { kind: "profile"; profile: ProviderProfile; source: ProfileSelection["scope"] }
  | { kind: "pool"; pool: SubscriptionPool; source: ProfileSelection["scope"] }
  | { kind: "machine"; source: ProfileSelection["scope"] };

let prepared: DatabaseSync | undefined;
export function ensureSubscriptionPoolSchema(db: DatabaseSync): void {
  ensureProviderProfileSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS subscription_pools (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, fallback_models TEXT NOT NULL,
    created_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, origin_node_id TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS subscription_pool_members (
    pool_id TEXT NOT NULL, profile_id TEXT NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY(pool_id,profile_id), UNIQUE(pool_id,position)
  );`);
  db.exec("CREATE TABLE IF NOT EXISTS pool_orders(owner TEXT,scope TEXT,scope_id TEXT,pool TEXT,models TEXT,PRIMARY KEY(owner,scope,scope_id))");
  const fields = db.prepare("PRAGMA table_info(subscription_pools)").all();
  if (!fields.some(field => field.name === "preferred_models")) {
    db.exec("ALTER TABLE subscription_pools ADD COLUMN preferred_models TEXT");
  }
  for (const row of db.prepare("SELECT id,fallback_models FROM subscription_pools WHERE preferred_models IS NULL").all()) {
    db.prepare("UPDATE subscription_pools SET preferred_models=? WHERE id=?").run(JSON.stringify(legacyModels(fallbackModels(String(row.fallback_models)))), row.id);
  }
  // NULL until markAutomationPools has decided it once on this machine.
  const columns = db.prepare("PRAGMA table_info(subscription_pools)").all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === "automation")) db.exec("ALTER TABLE subscription_pools ADD COLUMN automation INTEGER");
}
function database(): DatabaseSync {
  const db = settingsDatabase();
  if (prepared === db) return db;
  ensureSubscriptionPoolSchema(db);
  // Until this node has an identity, the pools wait to be marked and the check runs again.
  if (markAutomationPools(db)) prepared = db;
  return db;
}
/**
 * Once, when pools gain the automation mark: the pools that automations already run on are
 * marked, so they keep running. The mark is published so twins agree on it.
 */
function markAutomationPools(db: DatabaseSync): boolean {
  const pending = db.prepare("SELECT * FROM subscription_pools WHERE automation IS NULL AND deleted=0").all() as Array<Record<string, unknown>>;
  if (pending.length) {
    const node = db.prepare("SELECT id FROM cluster_node WHERE singleton=1").get() as { id: string } | undefined;
    if (!node) return false;
    const used = automationPoolIds(db);
    transaction(db, () => {
      for (const row of pending) {
        if (used.has(String(row.id))) writePool(db, { ...poolFromRow(db, row), automation: true }, false, stamp(db, node.id));
        else db.prepare("UPDATE subscription_pools SET automation=0 WHERE id=?").run(String(row.id));
      }
    });
  }
  db.exec("UPDATE subscription_pools SET automation=0 WHERE automation IS NULL");
  return true;
}
/** Pools that automations (webhooks and schedules) or their auto replies are set to run on. */
function automationPoolIds(db: DatabaseSync): Set<string> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='webhooks'").get()) return new Set();
  const rows = db.prepare("SELECT provider_pool_id AS pool, json_extract(auto_respond, '$.providerPoolId') AS reply FROM webhooks").all() as Array<{ pool: string | null; reply: string | null }>;
  return new Set(rows.flatMap(({ pool, reply }) => [pool, reply]).filter((id): id is string => Boolean(id)));
}
function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("SAVEPOINT subscription_pool_write");
  try { const result = work(); db.exec("RELEASE subscription_pool_write"); return result; }
  catch (error) { db.exec("ROLLBACK TO subscription_pool_write; RELEASE subscription_pool_write"); throw error; }
}
function origin(db: DatabaseSync): string {
  const node = db.prepare("SELECT id FROM cluster_node WHERE singleton=1").get() as { id: string } | undefined;
  if (!node) throw new Error("Subscription pools require a node identity");
  return node.id;
}
function stamp(db: DatabaseSync, originNodeId: string): PoolStamp {
  const latest = db.prepare("SELECT max(updated_at) AS at FROM subscription_pools").get() as { at: string | null };
  const now = new Date().toISOString();
  return { updatedAt: latest.at && latest.at >= now ? new Date(Date.parse(latest.at) + 1).toISOString() : now, originNodeId };
}
function newer(candidate: PoolStamp, held: { updated_at: string; origin_node_id: string } | undefined): boolean {
  return !held || candidate.updatedAt > held.updated_at || candidate.updatedAt === held.updated_at && candidate.originNodeId > held.origin_node_id;
}
function fallbackModels(value: string): Partial<Record<string, string>> {
  return fallbackModelsSchema.parse(JSON.parse(value));
}
function poolFromRow(db: DatabaseSync, row: Record<string, unknown>): SubscriptionPool {
  const members = (db.prepare("SELECT profile_id AS profileId,position FROM subscription_pool_members WHERE pool_id=? ORDER BY position").all(String(row.id)) as Array<{ profileId: string; position: number }>).map(({ profileId, position }) => ({ profileId, position }));
  return {
    id: String(row.id), owner: String(row.owner), name: String(row.name), members,
    preferredModels: preferredModelsSchema.parse(JSON.parse(String(row.preferred_models))),
    fallbackModels: fallbackModels(String(row.fallback_models)), automation: row.automation === 1, createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}
function writePool(db: DatabaseSync, pool: SubscriptionPool, deleted: boolean, at: PoolStamp, publish = true): void {
  db.prepare(`INSERT INTO subscription_pools (id,owner,name,fallback_models,created_at,deleted,updated_at,origin_node_id,automation) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,fallback_models=excluded.fallback_models,deleted=excluded.deleted,updated_at=excluded.updated_at,origin_node_id=excluded.origin_node_id,automation=excluded.automation`)
    .run(pool.id, pool.owner, pool.name, JSON.stringify(pool.fallbackModels), pool.createdAt, deleted ? 1 : 0, at.updatedAt, at.originNodeId, pool.automation ? 1 : 0);
  db.prepare("UPDATE subscription_pools SET preferred_models=? WHERE id=?").run(JSON.stringify(pool.preferredModels ?? legacyModels(pool.fallbackModels)), pool.id);
  db.prepare("DELETE FROM subscription_pool_members WHERE pool_id=?").run(pool.id);
  if (!deleted) {
    const insert = db.prepare("INSERT INTO subscription_pool_members (pool_id,profile_id,position) VALUES(?,?,?)");
    for (const member of pool.members) insert.run(pool.id, member.profileId, member.position);
  }
  if (deleted) {
    ensureClusterSubscriptionPoolSchema(db);
    db.prepare("DELETE FROM cluster_subscription_pool_grants WHERE pool_id=? AND account_id=?").run(pool.id, pool.owner);
  }
  if (!publish) return;
  enqueueReplicationEvent(db, { originNodeId: at.originNodeId, entityType: "provider.pool", entityKey: pool.id, operation: "upsert",
    payload: { username: pool.owner, id: pool.id, name: pool.name, members: pool.members, preferredModels: pool.preferredModels, fallbackModels: pool.fallbackModels, createdAt: pool.createdAt, deleted, ...(pool.automation ? { automation: true } : {}), ...at } });
}
function poolProfiles(owner: string, profileIds: string[]): ProviderProfile[] {
  return profileIds.map((id) => providerProfile(owner, id));
}
function poolFromInput(owner: string, id: string, input: unknown, automation: boolean, createdAt: string, updatedAt: string): SubscriptionPool {
  const parsed = poolInputSchema.parse(input);
  poolProfiles(owner, parsed.profileIds);
  return {
    id, owner, name: parsed.name,
    members: parsed.profileIds.map((profileId, position) => ({ profileId, position })),
    preferredModels: parsed.preferredModels ?? legacyModels(parsed.fallbackModels),
    fallbackModels: parsed.preferredModels ? {} : parsed.fallbackModels,
    automation, createdAt, updatedAt,
  };
}

export function createSubscriptionPool(owner: string, input: unknown): SubscriptionPool {
  const db = database();
  const now = new Date().toISOString();
  const at = stamp(db, origin(db));
  const pool = poolFromInput(owner, randomUUID(), input, false, now, at.updatedAt);
  transaction(db, () => writePool(db, pool, false, at));
  return getSubscriptionPool(owner, pool.id);
}
export function getSubscriptionPool(owner: string, id: string): SubscriptionPool {
  const db = database();
  const row = db.prepare("SELECT * FROM subscription_pools WHERE owner=? AND id=? AND deleted=0").get(owner, id) as Record<string, unknown> | undefined;
  if (!row) throw new Error("Subscription pool not found on this node");
  return poolFromRow(db, row);
}
export function listSubscriptionPools(owner: string): SubscriptionPool[] {
  const db = database();
  const rows = db.prepare("SELECT * FROM subscription_pools WHERE owner=? AND deleted=0 ORDER BY created_at,rowid").all(owner) as Array<Record<string, unknown>>;
  return rows.map((row) => poolFromRow(db, row));
}
export function poolsWithoutProfile(owner: string, profileId: string): SubscriptionPool[] {
  return listSubscriptionPools(owner).filter((pool) => pool.members.some((member) => member.profileId === profileId)).map((pool) => ({
    ...pool,
    members: pool.members.filter((member) => member.profileId !== profileId).map((member, position) => ({ ...member, position })),
  }));
}

/** Runs inside the profile deletion transaction. */
export function removeProfileFromPools(owner: string, profileId: string): void {
  const db = database();
  for (const pool of poolsWithoutProfile(owner, profileId)) {
    writePool(db, pool, false, stamp(db, origin(db)));
    syncPoolChoices(owner, pool.id, poolProviders(owner, pool));
  }
}

export function updateSubscriptionPool(owner: string, id: string, input: unknown): SubscriptionPool {
  const previous = getSubscriptionPool(owner, id);
  const db = database();
  const at = stamp(db, origin(db));
  const updated = poolFromInput(owner, id, input, previous.automation, previous.createdAt, at.updatedAt);
  if (input && typeof input === "object" && !("preferredModels" in input) && !("fallbackModels" in input)) {
    updated.preferredModels = previous.preferredModels;
    updated.fallbackModels = previous.fallbackModels;
  }
  transaction(db, () => {
    writePool(db, updated, false, at);
    syncPoolChoices(owner, id, poolProviders(owner, updated));
  });
  return getSubscriptionPool(owner, id);
}
/** Marks or unmarks a pool for automation. An automation left on an unmarked pool stops with a reason at its next run. */
export function setSubscriptionPoolAutomation(owner: string, id: string, automation: boolean): SubscriptionPool {
  const pool = getSubscriptionPool(owner, id), db = database();
  transaction(db, () => writePool(db, { ...pool, automation }, false, stamp(db, origin(db))));
  return getSubscriptionPool(owner, id);
}
/** An automation may run on a pool marked for automation, or on one holding a profile shared for automation. */
export function automationSelectablePool(pool: SubscriptionPool): boolean {
  return pool.automation || poolProfiles(pool.owner, pool.members.map(({ profileId }) => profileId)).some((profile) => profile.shared);
}
function replaceAutomationPoolChoices(db: DatabaseSync, owner: string, poolId: string): void {
  const rows = db.prepare(`SELECT pools.id, profiles.provider FROM subscription_pools pools
    JOIN subscription_pool_members members ON members.pool_id=pools.id
    JOIN provider_profiles profiles ON profiles.id=members.profile_id AND profiles.owner=pools.owner
    WHERE pools.owner=? AND pools.deleted=0 AND profiles.deleted=0 ORDER BY pools.created_at, pools.rowid`).all(owner) as Array<{ id: string; provider: ProfileProvider }>;
  const providersByPool = new Map<string, Set<ProfileProvider>>();
  for (const { id, provider } of rows) {
    if (!providersByPool.has(id)) providersByPool.set(id, new Set());
    providersByPool.get(id)!.add(provider);
  }
  const previous = providersByPool.get(poolId);
  providersByPool.delete(poolId);
  const replacementFor = (engine: string | null): string | null => {
    for (const [id, providers] of providersByPool) {
      // A webhook can leave its harness automatic. Only substitute a pool with the same provider coverage or better.
      const compatible = engine ? [...providers].some((provider) => poolMemberCompatible(engine as HarnessId, provider))
        : previous && [...previous].every((provider) => providers.has(provider));
      if (compatible) return id;
    }
    return null;
  };
  replaceAutomationPool(db, owner, poolId, replacementFor);
  replaceAutoResponderPool(db, owner, poolId, replacementFor);
}

export function deleteSubscriptionPool(owner: string, id: string): void {
  const pool = getSubscriptionPool(owner, id), db = database();
  transaction(db, () => {
    syncPoolChoices(owner, id, []);
    replaceAutomationPoolChoices(db, owner, id);
    writePool(db, pool, true, stamp(db, origin(db)));
  });
}
/** Assigns a pool to a scope, or clears the scope's pool when `poolId` is null. No provider is chosen: the pool's profiles decide. */
export function setSubscriptionPoolChoice(owner: string, input: unknown): void {
  const choice = poolChoiceSchema.parse(input);
  const providers = choice.poolId ? poolProviders(owner, getSubscriptionPool(owner, choice.poolId)) : [];
  setPoolChoice(owner, choice, providers);
  const db=database();
  if (choice.poolId && choice.preferredModels?.length) db.prepare("INSERT OR REPLACE INTO pool_orders VALUES(?,?,?,?,?)")
    .run(owner,choice.scope,choice.scopeId,choice.poolId,JSON.stringify(choice.preferredModels));
  else db.prepare("DELETE FROM pool_orders WHERE owner=? AND scope=? AND scope_id=?").run(owner,choice.scope,choice.scopeId);
}
/** The providers a pool covers: the providers of its own profiles. */
function poolProviders(owner: string, pool: SubscriptionPool): ProfileProvider[] {
  return [...new Set(poolProfiles(owner, pool.members.map(({ profileId }) => profileId)).map(({ provider }) => provider))];
}
export function resolveSubscriptionChoice(owner: string, provider: ProfileProvider, scope: ProfileScope, usage: ProfileUsage = "interactive"): SubscriptionChoice | undefined {
  owner = subscriptionOwner(owner, scope.projectId);
  const selectedProvider = profileProviderSchema.parse(provider);
  // A pool assigned to a scope is saved once per provider its profiles cover (setSubscriptionPoolChoice, and
  // syncPoolChoices when members change), so only this provider's rows apply. A pool without a Claude profile
  // never takes a Claude turn: it walked its Pi and Antigravity members and left the conversation on Antigravity.
  // fix: "whatever I select it switches back to Antigravity" (Personal pool on the personal workspace, Mac, 2026-12-14).
  const match = matchingSelection(listSubscriptionSelections(owner).filter(entry => entry.provider === selectedProvider), scope);
  if (match?.entry.poolId) {
    const pool=getSubscriptionPool(owner, match.entry.poolId);
    const order=database().prepare("SELECT models FROM pool_orders WHERE owner=? AND scope=? AND scope_id=? AND pool=?").get(owner,match.source,match.entry.scopeId,pool.id);
    if (order) {pool.preferredModels=preferredModelsSchema.parse(JSON.parse(String(order.models)));pool.fallbackModels={};}
    return {kind:"pool",pool,source:match.source};
  }
  if (match?.entry.profileId) return { kind: "profile", profile: accessibleProviderProfile(owner, match.entry.profileId, usage), source: match.source };
  if (match?.entry.machine) return { kind: "machine", source: match.source };
  const only = onlyOwnProfile(owner, profileProviderSchema.parse(provider));
  return only ? { kind: "profile", profile: only, source: "default" } : undefined;
}
/**
 * An automation whose creator has no profile or pool for the turn runs on a pool of this node's
 * administrator: the one chosen for the project's cluster (or its project, workspace or default),
 * else the administrator's first pool holding one of the turn's providers.
 */
export function automationFallbackPool(providers: readonly ProfileProvider[], scope: ProfileScope): SubscriptionPool | undefined {
  const admin = adminAccountId(database());
  if (!admin) return undefined;
  const chosen = matchingSelection(listSubscriptionSelections(admin).filter((entry) => entry.poolId && providers.includes(entry.provider)), scope);
  if (chosen) return getSubscriptionPool(admin, chosen.entry.poolId!);
  return listSubscriptionPools(admin).find((pool) => poolProviders(admin, pool).some((provider) => providers.includes(provider)));
}
export function poolCandidates(pool: SubscriptionPool, preferredProvider: ProfileProvider): ProviderProfile[] {
  const current = getSubscriptionPool(pool.owner, pool.id);
  const provider = profileProviderSchema.parse(preferredProvider);
  const profiles = poolProfiles(current.owner, current.members.map(({ profileId }) => profileId));
  return [...profiles.filter((profile) => profile.provider === provider), ...profiles.filter((profile) => profile.provider !== provider)];
}

function replicatedPool(db: DatabaseSync, event: ReplicationEvent) {
  const parsed = poolEventSchema.safeParse(event.payload);
  if (!parsed.success || event.operation !== "upsert" || parsed.data.originNodeId !== event.originNodeId || event.entityKey !== parsed.data.id || parsed.data.username !== adminAccountId(db)) return undefined;
  ensureSubscriptionPoolSchema(db);
  const value = parsed.data;
  const held = db.prepare("SELECT owner,updated_at,origin_node_id FROM subscription_pools WHERE id=?").get(value.id) as { owner: string; updated_at: string; origin_node_id: string } | undefined;
  if (held && held.owner !== value.username) return undefined;
  return { value, isNew: newer(value, held) };
}

/** Before applying a twin's pool deletion, its local host must clear any cluster that still uses it. */
export function replicatedPoolDeletionId(db: DatabaseSync, event: ReplicationEvent): string | undefined {
  const pool = replicatedPool(db, event);
  if (pool?.isNew && pool.value.deleted) return pool.value.id;
}

export function applySubscriptionPoolEvent(db: DatabaseSync, event: ReplicationEvent): boolean {
  const replicated = replicatedPool(db, event);
  if (!replicated) return false;
  const { value, isNew } = replicated;
  if (!isNew) return true;
  const pool: SubscriptionPool = {
    id: value.id, owner: value.username, name: value.name,
    members: value.members.map(({ profileId, position }) => ({ profileId, position })),
    preferredModels: value.preferredModels ?? (db.prepare("SELECT preferred_models FROM subscription_pools WHERE id=?").get(value.id)?.preferred_models
      ? preferredModelsSchema.parse(JSON.parse(String(db.prepare("SELECT preferred_models FROM subscription_pools WHERE id=?").get(value.id)!.preferred_models))) : legacyModels(value.fallbackModels)),
    fallbackModels: value.fallbackModels, automation: value.automation === true, createdAt: value.createdAt, updatedAt: value.updatedAt,
  };
  transaction(db, () => {
    if (value.deleted) {
      // Also clear choices made here before this twin received the deletion. Keep their stamps.
      db.prepare("UPDATE provider_profile_selections SET pool_id='' WHERE owner=? AND pool_id=?").run(pool.owner, pool.id);
      replaceAutomationPoolChoices(db, pool.owner, pool.id);
    }
    writePool(db, pool, value.deleted, value, false);
  });
  return true;
}
