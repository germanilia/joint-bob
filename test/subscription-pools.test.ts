import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsDatabase } from "../src/settings-store.js";
import { accessibleProviderProfile, createProviderProfile, deleteProviderProfile, listAccessibleProviderProfiles, profileSelectionSchema, providerProfile, setProviderProfileSelection, setProviderProfileShared } from "../src/provider-profiles/store.js";
import { automationFallbackPool } from "../src/provider-profiles/pools.js";
import { createAutomation, getWebhook, webhookInputSchema } from "../src/webhooks.js";
import { enableAutoRespond, getAutoRespond } from "../src/conversation-auto-respond.js";
import { adminAccountId } from "../src/ownership.js";
import { accountIdFor } from "../src/accounts.js";
import { replicatedEntityTypes } from "../src/replication.js";
import { EVENT_SCOPES } from "../src/server/replication-v2.js";
import * as profileService from "../src/provider-profiles/service.js";
import { getClusterNode } from "../src/cluster.js";

await getClusterNode();

type Pool = {
  id: string;
  owner: string;
  name: string;
  members: Array<{ profileId: string; position: number }>;
  fallbackModels: Record<string, string>;
};
type PoolApi = {
  createSubscriptionPool?: (owner: string, input: unknown) => Pool;
  updateSubscriptionPool?: (owner: string, id: string, input: unknown) => Pool;
  deleteSubscriptionPool?: (owner: string, id: string) => void;
  getSubscriptionPool?: (owner: string, id: string) => Pool;
  listSubscriptionPools?: (owner: string) => Pool[];
  setSubscriptionPoolChoice?: (owner: string, input: unknown) => void;
  resolveSubscriptionChoice?: (owner: string, provider: string, scope: { projectId: string; workspaceId: string; conversationId?: string }) => unknown;
  poolCandidates?: (pool: Pool, preferredProvider: string) => Array<{ id: string; provider: string }>;
};
const poolApi = profileService as unknown as PoolApi;
function required<T>(value: T | undefined): T {
  assert.equal(typeof value, "function", "subscription pool API is missing");
  return value!;
}

const scope = { projectId: "pool-project", workspaceId: "pool-workspace", conversationId: "pool-conversation" };
const selection = (choice: { profileId?: string | null; poolId?: string | null }) => ({ provider: "claude", scope: "default", scopeId: "", profileId: null, ...choice });

test("pool selections accept a pool ID without a profile ID", () => {
  const poolId = "00000000-0000-4000-8000-000000000001";
  assert.equal(profileSelectionSchema.safeParse({ provider: "claude", scope: "default", scopeId: "", profileId: null, poolId }).success, true);
});

test("pool CRUD preserves order, owner, and provider-specific fallback models", () => {
  const create = required(poolApi.createSubscriptionPool);
  const update = required(poolApi.updateSubscriptionPool);
  const get = required(poolApi.getSubscriptionPool);
  const list = required(poolApi.listSubscriptionPools);
  const aliceClaude = createProviderProfile("pool-alice", { label: "Claude A", provider: "claude" });
  const aliceCodex = createProviderProfile("pool-alice", { label: "Codex", provider: "openai-codex" });
  const pool = create("pool-alice", { name: "Primary", profileIds: [aliceClaude.id, aliceCodex.id], fallbackModels: { "openai-codex": "gpt-5-codex" } });

  assert.equal(pool.owner, "pool-alice");
  assert.equal(pool.name, "Primary");
  assert.deepEqual(pool.members, [{ profileId: aliceClaude.id, position: 0 }, { profileId: aliceCodex.id, position: 1 }]);
  assert.deepEqual(pool.fallbackModels, { "openai-codex": "gpt-5-codex" });
  assert.equal(get("pool-alice", pool.id).id, pool.id);
  assert.deepEqual(list("pool-alice").map(({ id }) => id), [pool.id]);
  assert.deepEqual(list("pool-bob"), []);
  assert.throws(() => get("pool-bob", pool.id), /not found/i);

  const updated = update("pool-alice", pool.id, { name: "Backup", profileIds: [aliceCodex.id, aliceClaude.id], fallbackModels: { claude: "claude-sonnet-4" } });
  assert.equal(updated.name, "Backup");
  assert.deepEqual(updated.members, [{ profileId: aliceCodex.id, position: 0 }, { profileId: aliceClaude.id, position: 1 }]);
  assert.deepEqual(updated.fallbackModels, { claude: "claude-sonnet-4" });
  deleteProviderProfile("pool-alice", aliceCodex.id);
  assert.deepEqual(get("pool-alice", pool.id).members, [{ profileId: aliceClaude.id, position: 0 }]);
  assert.deepEqual(get("pool-alice", pool.id).fallbackModels, { claude: "claude-sonnet-4" });
});

test("pool harness models are optional and Pi's one model survives saving", () => {
  const claude = createProviderProfile("pool-models", { label: "Claude", provider: "claude" });
  const codex = createProviderProfile("pool-models", { label: "ChatGPT", provider: "openai-codex" });
  const pool = poolApi.createSubscriptionPool("pool-models", { name: "Mixed", profileIds: [claude.id, codex.id] });
  assert.deepEqual(pool.fallbackModels, {});
  const updated = poolApi.updateSubscriptionPool("pool-models", pool.id, { name: "Mixed", profileIds: [claude.id, codex.id], fallbackModels: { pi: "openai-codex/gpt-picked", claude: "opus" } });
  assert.deepEqual(poolApi.getSubscriptionPool("pool-models", updated.id).fallbackModels, { pi: "openai-codex/gpt-picked", claude: "opus" });
});

test("pool creation rejects empty, duplicate, foreign, or nonexistent profiles", () => {
  const create = required(poolApi.createSubscriptionPool);
  const alice = createProviderProfile("pool-validation", { label: "Owned", provider: "claude" });
  const foreign = createProviderProfile("pool-other", { label: "Private", provider: "claude" });
  assert.throws(() => create("pool-validation", { name: "Empty", profileIds: [] }), /profile|empty/i);
  assert.throws(() => create("pool-validation", { name: "Duplicate", profileIds: [alice.id, alice.id] }), /unique/i);
  assert.throws(() => create("pool-validation", { name: "Foreign", profileIds: [foreign.id] }), /not found|owner|profile/i);
  assert.throws(() => create("pool-validation", { name: "Missing", profileIds: ["00000000-0000-4000-8000-000000000099"] }), /not found|profile/i);
  assert.throws(() => create("pool-validation", { name: " ", profileIds: [alice.id] }), /too small|name/i);
  assert.throws(() => create("pool-validation", { name: "Bad model", profileIds: [alice.id], fallbackModels: { claude: " " } }), /too small|claude/i);
  assert.throws(() => create("pool-validation", { name: "Bad provider", profileIds: [alice.id], fallbackModels: { unknown: "model" } }), /unknown|unrecognized/i);
});

test("a pool member can be shared for automation and stays usable by its owner", () => {
  const create = required(poolApi.createSubscriptionPool);
  const candidates = required(poolApi.poolCandidates);
  const profile = createProviderProfile("pool-private", { label: "Private", provider: "claude" });
  const pool = create("pool-private", { name: "Private pool", profileIds: [profile.id] });
  setProviderProfileShared("pool-private", profile.id, true);
  assert.equal(providerProfile("pool-private", profile.id).shared, true);
  assert.deepEqual(candidates(pool, "claude").map(({ id }) => id), [profile.id]);
  assert.equal(accessibleProviderProfile("pool-private", profile.id, "interactive").id, profile.id);
  assert.deepEqual(listAccessibleProviderProfiles("pool-private", "interactive").map(({ id }) => id), [profile.id]);
  assert.throws(() => accessibleProviderProfile("pool-stranger", profile.id, "interactive"), /not found/i);
  const shared = createProviderProfile("pool-private", { label: "Shared first", provider: "openai-codex" });
  setProviderProfileShared("pool-private", shared.id, true);
  assert.equal(create("pool-private", { name: "Shared pool", profileIds: [shared.id] }).members[0].profileId, shared.id);
});

test("automations with nothing of their own fall back to the administrator's cluster pool, else a pool on the node", async () => {
  const db = settingsDatabase();
  db.exec("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, home_node_id TEXT, role TEXT, account_id TEXT)");
  const saved = db.prepare("SELECT * FROM users").all() as Array<Record<string, unknown>>;
  db.prepare("DELETE FROM users").run();
  try {
    const admin = accountIdFor((await getClusterNode()).id, "fallback-admin");
    db.prepare("INSERT INTO users (id, username, home_node_id, role, account_id) VALUES ('u-fallback', 'fallback-admin', NULL, 'admin', ?)").run(admin);
    assert.equal(adminAccountId(db), admin);
    const clusterScope = { ...scope, clusterIds: ["cluster-a"] };
    assert.equal(automationFallbackPool(["claude"], clusterScope), undefined);
    const codex = createProviderProfile(admin, { label: "Codex", provider: "openai-codex" });
    const claude = createProviderProfile(admin, { label: "Claude", provider: "claude" });
    const codexPool = poolApi.createSubscriptionPool!(admin, { name: "Codex pool", profileIds: [codex.id] });
    const first = poolApi.createSubscriptionPool!(admin, { name: "First Claude", profileIds: [claude.id] });
    const second = poolApi.createSubscriptionPool!(admin, { name: "Cluster Claude", profileIds: [claude.id] });
    assert.equal(automationFallbackPool(["claude"], clusterScope)?.id, first.id);
    assert.equal(automationFallbackPool(["openai-codex"], clusterScope)?.id, codexPool.id);
    poolApi.setSubscriptionPoolChoice!(admin, { scope: "cluster", scopeId: "cluster-a", poolId: second.id });
    assert.equal(automationFallbackPool(["claude"], clusterScope)?.id, second.id);
    assert.equal(automationFallbackPool(["claude"], { ...scope, clusterIds: ["cluster-b"] })?.id, first.id);
    poolApi.setSubscriptionPoolChoice!(admin, { scope: "cluster", scopeId: "cluster-a", poolId: null });
  } finally {
    db.prepare("DELETE FROM users").run();
    const insert = db.prepare("INSERT INTO users (id, username, home_node_id, role, account_id) VALUES (?,?,?,?,?)");
    for (const row of saved) insert.run(row.id as string, row.username as string, row.home_node_id as string | null, row.role as string | null, row.account_id as string | null);
  }
});

test("pool candidates try the preferred provider first and preserve order within each provider", () => {
  const create = required(poolApi.createSubscriptionPool);
  const candidates = required(poolApi.poolCandidates);
  const claudeFirst = createProviderProfile("pool-order", { label: "Claude first", provider: "claude" });
  const codex = createProviderProfile("pool-order", { label: "Codex", provider: "openai-codex" });
  const claudeSecond = createProviderProfile("pool-order", { label: "Claude second", provider: "claude" });
  const pool = create("pool-order", { name: "Mixed", profileIds: [claudeFirst.id, codex.id, claudeSecond.id] });

  assert.deepEqual(candidates(pool, "openai-codex").map(({ id }) => id), [codex.id, claudeFirst.id, claudeSecond.id]);
  assert.deepEqual(candidates(pool, "claude").map(({ id }) => id), [claudeFirst.id, claudeSecond.id, codex.id]);
});

test("pool selection follows scope precedence and blocks another user's pool ID", () => {
  const create = required(poolApi.createSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const resolve = required(poolApi.resolveSubscriptionChoice);
  const claude = createProviderProfile("pool-scope", { label: "Claude", provider: "claude" });
  const codex = createProviderProfile("pool-scope", { label: "Codex", provider: "openai-codex" });
  const pool = create("pool-scope", { name: "Scope", profileIds: [claude.id, codex.id] });

  setPoolChoice("pool-scope", { scope: "default", scopeId: "", poolId: pool.id });
  assert.deepEqual(resolve("pool-scope", "claude", scope), { kind: "pool", pool, source: "default" });
  setProviderProfileSelection("pool-scope", { provider: "claude", scope: "project", scopeId: scope.projectId, profileId: claude.id });
  assert.deepEqual(resolve("pool-scope", "claude", scope), { kind: "profile", profile: claude, source: "project" });
  setPoolChoice("pool-scope", { scope: "conversation", scopeId: JSON.stringify([scope.projectId, scope.conversationId]), poolId: pool.id });
  assert.deepEqual(resolve("pool-scope", "claude", scope), { kind: "pool", pool, source: "conversation" });
  assert.equal(resolve("another-user", "claude", scope), undefined);
  assert.throws(() => setPoolChoice("another-user", { scope: "default", scopeId: "", poolId: pool.id }), /not found|owner|pool/i);
});

test("deleting an assigned pool clears its choices and keeps the next matching choice and member profiles", () => {
  const owner = "pool-delete";
  const create = required(poolApi.createSubscriptionPool);
  const remove = required(poolApi.deleteSubscriptionPool);
  const get = required(poolApi.getSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const resolve = required(poolApi.resolveSubscriptionChoice);
  const claude = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  const codex = createProviderProfile(owner, { label: "Codex", provider: "openai-codex" });
  const pool = create(owner, { name: "Selected", profileIds: [claude.id, codex.id] });
  const fallback = create(owner, { name: "Fallback", profileIds: [claude.id] });
  setPoolChoice(owner, { scope: "default", scopeId: "", poolId: fallback.id });
  for (const [level, scopeId] of [["workspace", scope.workspaceId], ["project", scope.projectId]]) {
    setPoolChoice(owner, { scope: level, scopeId, poolId: pool.id });
  }
  assert.throws(() => remove("someone-else", pool.id), /not found/i);
  remove(owner, pool.id);
  assert.throws(() => get(owner, pool.id), /not found/i);
  assert.deepEqual(resolve(owner, "claude", scope), { kind: "pool", pool: fallback, source: "default" });
  assert.deepEqual(resolve(owner, "openai-codex", scope), { kind: "profile", profile: codex, source: "default" });
  assert.equal(providerProfile(owner, claude.id).id, claude.id);
});

test("automations and responders move to a compatible pool or pause when the last one is deleted", async () => {
  const owner = "automation-pool-delete", db = settingsDatabase();
  const create = required(poolApi.createSubscriptionPool), remove = required(poolApi.deleteSubscriptionPool);
  const claude = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  const codex = createProviderProfile(owner, { label: "Codex", provider: "openai-codex" });
  const original = create(owner, { name: "Original", profileIds: [claude.id] });
  create(owner, { name: "Incompatible", profileIds: [codex.id] });
  const replacement = create(owner, { name: "Replacement", profileIds: [claude.id] });
  const autoRespond = { harnessId: "claude", provider: "claude", modelId: "test", thinkingLevel: "default" as const,
    instructions: "Review", stopInstructions: "", maxResponses: 2, useTools: false, providerPoolId: original.id };
  const target = { kind: "project" as const, projectId: "deletion-test", engine: "claude" };
  const webhook = createAutomation(db, webhookInputSchema.parse({ name: "Webhook", target, creatorAccountId: owner, providerPoolId: original.id })).webhook;
  const scheduled = createAutomation(db, webhookInputSchema.parse({ name: "Schedule", target, creatorAccountId: owner, trigger: "schedule", context: "Run review",
    schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" }, autoRespond })).webhook;
  await enableAutoRespond(target.projectId, "responder", autoRespond, null, owner);

  remove(owner, original.id);
  assert.equal(getWebhook(db, webhook.id)?.providerPoolId, replacement.id);
  assert.equal(getWebhook(db, webhook.id)?.enabled, true);
  assert.equal(getWebhook(db, scheduled.id)?.autoRespond?.providerPoolId, replacement.id);
  assert.equal(getWebhook(db, scheduled.id)?.nextRun, scheduled.nextRun);
  assert.equal((await getAutoRespond(target.projectId, "responder"))?.providerPoolId, replacement.id);

  remove(owner, replacement.id);
  assert.equal(getWebhook(db, webhook.id)?.providerPoolId, null);
  assert.equal(getWebhook(db, webhook.id)?.enabled, false);
  assert.equal(getWebhook(db, scheduled.id)?.autoRespond?.providerPoolId, null);
  assert.equal(getWebhook(db, scheduled.id)?.enabled, false);
  const stopped = await getAutoRespond(target.projectId, "responder");
  assert.equal(stopped?.providerPoolId, null);
  assert.equal(stopped?.status, "stopped");
  assert.match(stopped?.stopReason ?? "", /pool.*deleted/i);
});

test("a pool assignment covers every provider its profiles use, and clearing it clears them all", () => {
  const create = required(poolApi.createSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const resolve = required(poolApi.resolveSubscriptionChoice);
  const claude = createProviderProfile("pool-fan", { label: "Claude", provider: "claude" });
  const codex = createProviderProfile("pool-fan", { label: "Codex", provider: "openai-codex" });
  const pool = create("pool-fan", { name: "Both", profileIds: [claude.id, codex.id] });

  setPoolChoice("pool-fan", { scope: "workspace", scopeId: scope.workspaceId, poolId: pool.id });
  assert.deepEqual(resolve("pool-fan", "claude", scope), { kind: "pool", pool, source: "workspace" });
  assert.deepEqual(resolve("pool-fan", "openai-codex", scope), { kind: "pool", pool, source: "workspace" });
  setPoolChoice("pool-fan", { scope: "workspace", scopeId: scope.workspaceId, poolId: null });
  assert.notEqual((resolve("pool-fan", "claude", scope) as { kind?: string } | undefined)?.kind, "pool");
  assert.notEqual((resolve("pool-fan", "openai-codex", scope) as { kind?: string } | undefined)?.kind, "pool");
});

test("a workspace pool takes only the providers it has profiles for, until a profile of another one joins", () => {
  const owner = "pool-cover";
  const create = required(poolApi.createSubscriptionPool);
  const update = required(poolApi.updateSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const resolve = required(poolApi.resolveSubscriptionChoice);
  const claude = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  const codex = createProviderProfile(owner, { label: "Codex", provider: "openai-codex" });
  setProviderProfileSelection(owner, { provider: "claude", scope: "default", scopeId: "", profileId: claude.id });
  const pool = create(owner, { name: "Personal", profileIds: [codex.id] });
  setPoolChoice(owner, { scope: "workspace", scopeId: scope.workspaceId, poolId: pool.id });

  // A Claude turn stays on Claude's own choice: the pool has no Claude profile to run it.
  assert.deepEqual(resolve(owner, "claude", scope), { kind: "profile", profile: claude, source: "default" });
  assert.deepEqual(resolve(owner, "openai-codex", scope), { kind: "pool", pool, source: "workspace" });

  const joined = update(owner, pool.id, { name: "Personal", profileIds: [codex.id, claude.id] });
  assert.deepEqual(resolve(owner, "claude", scope), { kind: "pool", pool: joined, source: "workspace" });
});

test("editing a pool's profiles moves its assignments with them", () => {
  const create = required(poolApi.createSubscriptionPool);
  const update = required(poolApi.updateSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const resolve = required(poolApi.resolveSubscriptionChoice);
  const claude = createProviderProfile("pool-edit", { label: "Claude", provider: "claude" });
  const codex = createProviderProfile("pool-edit", { label: "Codex", provider: "openai-codex" });
  const pool = create("pool-edit", { name: "Edited", profileIds: [claude.id] });
  setPoolChoice("pool-edit", { scope: "default", scopeId: "", poolId: pool.id });

  const edited = update("pool-edit", pool.id, { name: "Edited", profileIds: [codex.id] });
  assert.deepEqual(resolve("pool-edit", "openai-codex", scope), { kind: "pool", pool: edited, source: "default" });
  assert.notEqual((resolve("pool-edit", "claude", scope) as { kind?: string } | undefined)?.kind, "pool");
});

test("pool metadata and selections replicate only through twin-scoped event types without credentials", () => {
  const owner = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const createProfile = createProviderProfile(owner, { label: "Sync", provider: "claude" });
  const create = required(poolApi.createSubscriptionPool);
  const setPoolChoice = required(poolApi.setSubscriptionPoolChoice);
  const pool = create(owner, { name: "Shared only with twins", profileIds: [createProfile.id] });
  setPoolChoice(owner, { scope: "default", scopeId: "", poolId: pool.id });

  const selectionKey = JSON.stringify([owner, "claude", "default", ""]);
  const rows = settingsDatabase().prepare("SELECT entity_type AS entityType,entity_key AS entityKey,payload FROM replication_outbox WHERE entity_key=? OR entity_key=?").all(pool.id, selectionKey) as Array<{ entityType: string; entityKey: string; payload: string }>;
  const events = rows.map((row) => ({ type: row.entityType, payload: JSON.parse(row.payload) as Record<string, unknown> }));
  const poolEvent = events.find(({ type }) => type === "provider.pool");
  const selectionEvent = events.find(({ type }) => type === "provider.poolSelection");
  assert.ok(poolEvent);
  assert.ok(selectionEvent);
  assert.deepEqual(Object.keys(poolEvent.payload).sort(), ["createdAt", "deleted", "fallbackModels", "id", "members", "name", "originNodeId", "preferredModels", "updatedAt", "username"]);
  assert.deepEqual(Object.keys(selectionEvent.payload).sort(), ["originNodeId", "poolId", "provider", "scope", "scopeId", "updatedAt", "username"]);
  assert.equal(selectionEvent.payload.poolId, pool.id);
  assert.equal(EVENT_SCOPES["provider.pool"], "twins-only");
  assert.equal(EVENT_SCOPES["provider.poolSelection"], "twins-only");
  assert.ok(replicatedEntityTypes().includes("provider.pool"));
  assert.ok(replicatedEntityTypes().includes("provider.poolSelection"));
});

test("native Codex and ChatGPT via Pi retain separate pool assignments and model choices", async () => {
  const owner = "native-codex-owner";
  const native = createProviderProfile(owner, { label: "Native", provider: "codex" });
  const pi = createProviderProfile(owner, { label: "Pi", provider: "openai-codex" });
  const pool = required(poolApi.createSubscriptionPool)(owner, { name: "Mixed", profileIds: [pi.id, native.id], fallbackModels: { codex: "gpt-test" } });
  required(poolApi.setSubscriptionPoolChoice)(owner, { scope: "default", scopeId: "", poolId: pool.id });
  const scope = { projectId: "project", workspaceId: "workspace" };
  assert.deepEqual(required(poolApi.resolveSubscriptionChoice)(owner, "codex", scope), { kind: "pool", pool, source: "default" });
  const { poolMemberCompatible } = await import("../src/provider-profiles/pool-sharing.js");
  assert.equal(poolMemberCompatible("codex", native.provider), true);
  assert.equal(poolMemberCompatible("codex", pi.provider), false);
  assert.equal(poolMemberCompatible("pi", native.provider), false);
  assert.equal(poolMemberCompatible("codex", native.provider, false), false);
  assert.throws(() => setProviderProfileShared(owner, native.id, true));
});
