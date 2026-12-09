import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settingsDatabase } from "../src/settings-store.js";
import { accessibleProviderProfile, createProviderProfile, listAccessibleProviderProfiles, setProviderProfileShared } from "../src/provider-profiles/store.js";
import {
  applySubscriptionPoolEvent, automationSelectablePool, createSubscriptionPool, ensureSubscriptionPoolSchema, getSubscriptionPool,
  listSubscriptionPools, setSubscriptionPoolAutomation, updateSubscriptionPool,
} from "../src/provider-profiles/pools.js";
import { createAutomation, webhookInputSchema } from "../src/webhooks.js";
import { adminAccountId } from "../src/ownership.js";
import { accountIdFor } from "../src/accounts.js";
import { getClusterNode } from "../src/cluster.js";

const local = await getClusterNode();

function poolEvents(poolId: string): Array<Record<string, unknown>> {
  const rows = settingsDatabase().prepare("SELECT payload FROM replication_outbox WHERE entity_type='provider.pool' AND entity_key=? ORDER BY rowid").all(poolId) as Array<{ payload: string }>;
  return rows.map(({ payload }) => JSON.parse(payload) as Record<string, unknown>);
}

// Runs first: the mark is decided once, when this process first opens its pools.
test("pools that automations already run on are marked for automation once, and twins are told", () => {
  const owner = "pool-migration-owner", db = settingsDatabase();
  const profile = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  ensureSubscriptionPoolSchema(db);
  const [used, replied, idle] = ["Used", "Auto reply", "Idle"].map((name) => {
    const id = randomUUID(), at = new Date().toISOString();
    db.prepare("INSERT INTO subscription_pools (id,owner,name,fallback_models,created_at,deleted,updated_at,origin_node_id) VALUES(?,?,?,'{}',?,0,?,?)").run(id, owner, name, at, at, local.id);
    db.prepare("INSERT INTO subscription_pool_members (pool_id,profile_id,position) VALUES(?,?,0)").run(id, profile.id);
    return id;
  });
  const target = { kind: "project" as const, projectId: "pool-migration", engine: "claude" };
  createAutomation(db, webhookInputSchema.parse({ name: "Webhook", target, creatorAccountId: owner, providerPoolId: used }));
  createAutomation(db, webhookInputSchema.parse({ name: "Schedule", target, creatorAccountId: owner, trigger: "schedule", context: "Review",
    schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
    autoRespond: { harnessId: "claude", provider: "claude", modelId: "test", thinkingLevel: "default", instructions: "Review", stopInstructions: "", maxResponses: 1, useTools: false, providerPoolId: replied } }));

  const marked = new Map(listSubscriptionPools(owner).map((pool) => [pool.id, pool.automation]));
  assert.deepEqual([marked.get(used), marked.get(replied), marked.get(idle)], [true, true, false]);
  assert.equal(poolEvents(used).at(-1)?.automation, true);
  assert.equal(poolEvents(replied).at(-1)?.automation, true);
  assert.deepEqual(poolEvents(idle), [], "an unmarked pool is not republished");
  listSubscriptionPools(owner);
  assert.equal(poolEvents(used).length, 1, "the mark is decided only once");
});

test("a pool is selectable for automations when marked or holding a profile shared for automation", () => {
  const owner = "pool-selectable-owner";
  const claude = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  const codex = createProviderProfile(owner, { label: "Codex", provider: "openai-codex" });
  const pool = createSubscriptionPool(owner, { name: "Mixed", profileIds: [claude.id, codex.id] });
  assert.equal(pool.automation, false);
  assert.equal(automationSelectablePool(pool), false);
  setProviderProfileShared(owner, codex.id, true);
  assert.equal(automationSelectablePool(getSubscriptionPool(owner, pool.id)), true, "one shared profile makes the pool selectable");
  setProviderProfileShared(owner, codex.id, false);
  const marked = setSubscriptionPoolAutomation(owner, pool.id, true);
  assert.equal(marked.automation, true);
  assert.equal(automationSelectablePool(marked), true);
  assert.equal(updateSubscriptionPool(owner, pool.id, { name: "Renamed", profileIds: [claude.id, codex.id] }).automation, true, "editing keeps the mark");
  assert.equal(poolEvents(pool.id).at(-1)?.automation, true);
  assert.equal(setSubscriptionPoolAutomation(owner, pool.id, false).automation, false);
  assert.equal("automation" in poolEvents(pool.id).at(-1)!, false, "an unmarked pool is published as before");
});

test("every profile in a pool marked for automation is available to automations", () => {
  const owner = "pool-sharing-owner", other = "pool-sharing-other";
  const profile = createProviderProfile(owner, { label: "Claude", provider: "claude" });
  const pool = createSubscriptionPool(owner, { name: "Automations", profileIds: [profile.id] });
  const available = () => listAccessibleProviderProfiles(other, "automation").some(({ id }) => id === profile.id);
  assert.equal(available(), false);
  assert.throws(() => accessibleProviderProfile(other, profile.id, "automation"), /not found or access revoked/);
  setSubscriptionPoolAutomation(owner, pool.id, true);
  assert.equal(available(), true);
  assert.equal(accessibleProviderProfile(other, profile.id, "automation").id, profile.id);
  assert.throws(() => accessibleProviderProfile(other, profile.id, "interactive"), /not found or access revoked/, "only automations gain access");
  setSubscriptionPoolAutomation(owner, pool.id, false);
  assert.equal(available(), false);
});

test("a twin's pool event carries the automation mark", async () => {
  const db = settingsDatabase();
  db.exec("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, home_node_id TEXT, role TEXT, account_id TEXT)");
  const saved = db.prepare("SELECT * FROM users").all() as Array<Record<string, unknown>>;
  db.prepare("DELETE FROM users").run();
  try {
    const admin = accountIdFor(local.id, "pool-twin-admin");
    db.prepare("INSERT INTO users (id, username, home_node_id, role, account_id) VALUES ('u-pool-twin', 'pool-twin-admin', NULL, 'admin', ?)").run(admin);
    assert.equal(adminAccountId(db), admin);
    const profile = createProviderProfile(admin, { label: "Claude", provider: "claude" });
    const twin = randomUUID(), id = randomUUID(), createdAt = new Date().toISOString();
    const event = (automation: boolean, updatedAt: string) => ({ id: randomUUID(), originNodeId: twin, entityType: "provider.pool", entityKey: id, operation: "upsert", createdAt: updatedAt,
      payload: { username: admin, id, name: "From twin", members: [{ profileId: profile.id, position: 0 }], fallbackModels: {}, createdAt, deleted: false, ...(automation ? { automation: true } : {}), updatedAt, originNodeId: twin } });
    assert.equal(applySubscriptionPoolEvent(db, event(true, new Date(Date.now() + 1000).toISOString())), true);
    assert.equal(getSubscriptionPool(admin, id).automation, true);
    assert.equal(applySubscriptionPoolEvent(db, event(false, new Date(Date.now() + 2000).toISOString())), true);
    assert.equal(getSubscriptionPool(admin, id).automation, false);
  } finally {
    db.prepare("DELETE FROM users").run();
    for (const row of saved) db.prepare(`INSERT INTO users (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row) as never[]);
  }
});
