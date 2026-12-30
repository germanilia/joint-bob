import type { DatabaseSync } from "node:sqlite";
import { currentModel } from "./retired-models.js";

/** Columns holding saved model choices as JSON. History (usage, transcripts, turn records) keeps the model that ran. */
const JSON_CHOICES: Array<[table: string, column: string]> = [
  ["node_settings", "value"], ["account_settings", "payload"], ["user_preferences", "git_reviewer"], ["user_preferences", "summary_model"],
  ["queued_prompt_settings", "settings"], ["conversation_auto_responders", "config"], ["control_center_bob_settings", "settings"],
  ["assistant_teams", "settings"], ["webhooks", "model"], ["webhooks", "preferred_models"], ["webhooks", "auto_respond"],
  ["tasks", "phase_config"], ["routing_configs", "policy"], ["cluster_routing_policies", "policy"],
  ["subscription_pools", "preferred_models"], ["pool_orders", "models"],
];
/** Tables holding a choice in plain columns, beside its provider. */
const COLUMN_CHOICES = ["quick_notes", "git_review_threads"];

/** Whether this machine's model lists have a model, so a saved choice never moves to one nothing here knows. */
export type Knows = (provider: string, modelId: string) => boolean;

/** Providers whose lists can lag a release; the others name an alias or their own default. */
const LISTED_PROVIDERS = ["anthropic", "openai-codex", "openai", "github-copilot", "google", "google-vertex", "zai"];

export async function catalogueKnows(): Promise<Knows> {
  const { catalogProviderModels } = await import("./pi-service.js");
  const listed = new Map(await Promise.all(LISTED_PROVIDERS.map(async (provider) =>
    [provider, new Set((await catalogProviderModels(provider)).map((model) => model.id))] as const)));
  return (provider, modelId) => listed.get(provider)?.has(modelId) ?? true;
}

/** The replacement to save instead, when there is one this machine knows. */
function replacementFor(provider: string, modelId: string, knows: Knows) {
  const next = currentModel(provider, modelId);
  return next.modelId !== modelId && knows(next.provider, next.modelId) ? next : null;
}

/** Replaces retired models anywhere in one saved value; true when something changed. Kiro has its own model list, and
    what is saved for it does not always name a provider, so the walk remembers being inside a Kiro choice. */
function replaceIn(value: unknown, knows: Knows, kiro = false): boolean {
  if (!value || typeof value !== "object") return false;
  let changed = false;
  const record = value as Record<string, unknown>;
  const forKiro = kiro || record.harnessId === "kiro" || record.engine === "kiro";
  if (typeof record.modelId === "string") {
    const provider = typeof record.provider === "string" ? record.provider : "";
    const next = replacementFor(provider || (forKiro ? "kiro" : ""), record.modelId, knows);
    if (next) {
      record.modelId = next.modelId;
      if (provider) record.provider = next.provider;
      changed = true;
    }
  }
  for (const [key, item] of Object.entries(record)) changed = replaceIn(item, knows, forKiro || key === "kiro") || changed;
  return changed;
}

function columnsOf(db: DatabaseSync, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
}

function migrateJson(db: DatabaseSync, table: string, column: string, knows: Knows): number {
  if (!columnsOf(db, table).has(column)) return 0;
  const rows = db.prepare(`SELECT rowid AS id, ${column} AS value FROM ${table} WHERE ${column} LIKE '%modelId%'`).all() as Array<{ id: number; value: string }>;
  let changed = 0;
  for (const row of rows) {
    // Plain settings share these columns with JSON ones.
    if (!/^\s*[[{]/.test(row.value)) continue;
    const value: unknown = JSON.parse(row.value);
    if (!replaceIn(value, knows)) continue;
    db.prepare(`UPDATE ${table} SET ${column}=? WHERE rowid=?`).run(JSON.stringify(value), row.id);
    changed += 1;
  }
  return changed;
}

function migrateColumns(db: DatabaseSync, table: string, knows: Knows): number {
  if (!columnsOf(db, table).has("model_id")) return 0;
  const rows = db.prepare(`SELECT rowid AS id, provider, model_id AS modelId FROM ${table} WHERE model_id IS NOT NULL`).all() as Array<{ id: number; provider: string | null; modelId: string }>;
  let changed = 0;
  for (const row of rows) {
    const next = replacementFor(row.provider ?? "", row.modelId, knows);
    if (!next) continue;
    db.prepare(`UPDATE ${table} SET model_id=?, provider=? WHERE rowid=?`).run(next.modelId, row.provider ? next.provider : row.provider, row.id);
    changed += 1;
  }
  return changed;
}

/** A pool's backup models are saved as provider → model. */
function migrateFallbackModels(db: DatabaseSync, knows: Knows): number {
  if (!columnsOf(db, "subscription_pools").has("fallback_models")) return 0;
  const rows = db.prepare("SELECT rowid AS id, fallback_models AS value FROM subscription_pools WHERE fallback_models IS NOT NULL").all() as Array<{ id: number; value: string }>;
  let changed = 0;
  for (const row of rows) {
    const saved = JSON.parse(row.value) as Record<string, string>;
    const next = Object.fromEntries(Object.entries(saved).map(([provider, modelId]) => [provider, replacementFor(provider, modelId, knows)?.modelId ?? modelId]));
    if (JSON.stringify(next) === JSON.stringify(saved)) continue;
    db.prepare("UPDATE subscription_pools SET fallback_models=? WHERE rowid=?").run(JSON.stringify(next), row.id);
    changed += 1;
  }
  return changed;
}

/**
 * Moves every saved choice of a retired model to its replacement. A release that retires a model restarts the app, so
 * running this at startup updates the whole system; each machine does its own rows. One whose replacement this machine
 * does not list yet stays, and moves at a later start.
 */
export function migrateRetiredModels(db: DatabaseSync, knows: Knows): number {
  db.exec("BEGIN IMMEDIATE");
  try {
    let changed = migrateFallbackModels(db, knows);
    for (const [table, column] of JSON_CHOICES) changed += migrateJson(db, table, column, knows);
    for (const table of COLUMN_CHOICES) changed += migrateColumns(db, table, knows);
    db.exec("COMMIT");
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
