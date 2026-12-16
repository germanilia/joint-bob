import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ensureAutomationExecutionSchema } from "../automation-executions.js";
import { NO_MORE_RUNS, type Schedule } from "../schedule.js";
import { getWebhook, transferredWebhook, WebhookError, type Webhook } from "../webhooks.js";

export const externalScopes = z.enum([
  "automations:read", "automations:toggle", "instructions:read", "instructions:write", "executions:read", "machine:read", "snapshot:read",
]);
export const grantsSchema = z.array(z.object({
  id: z.string().min(1).max(120),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  projectId: z.string().min(1).max(240),
  scopes: z.array(externalScopes).min(1),
  snapshotFile: z.string().startsWith("/").optional(),
}).strict()).refine(grants => new Set(grants.map(grant => grant.sha256)).size === grants.length, "Each key needs a unique hash");
export type ExternalGrant = z.infer<typeof grantsSchema>[number];

export const editSchema = z.object({
  enabled: z.boolean().optional(),
  instructions: z.string().trim().min(1).max(100_000).optional(),
  actor: z.object({ id: z.string().min(1).max(240), name: z.string().trim().min(1).max(240) }).strict().optional(),
}).strict().refine(edit => edit.enabled !== undefined || edit.instructions !== undefined, "Choose an automation change");
export type ExternalEdit = z.infer<typeof editSchema>;

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function scheduleLabel(schedule: Schedule | null): string | null {
  if (!schedule) return null;
  const clock = [schedule.hour, schedule.minute].map(value => String(value).padStart(2, "0")).join(":");
  switch (schedule.frequency) {
    case "minutely": return `every ${schedule.intervalMinutes} minutes`;
    case "hourly": return `every ${schedule.intervalHours ?? 1} hours (${schedule.timezone})`;
    default: return `${schedule.frequency} at ${clock} (${schedule.timezone})`;
  }
}

export function automationRevision(hook: Webhook): string {
  const { receivedCount, lastReceivedAt, nextRun, ...settings } = hook;
  return digest(JSON.stringify(settings));
}

export function externalAutomation(grant: ExternalGrant, hook: Webhook) {
  return {
    id: hook.id, name: hook.name, trigger: hook.trigger, mode: hook.executionMode, enabled: hook.enabled,
    schedule: scheduleLabel(hook.schedule),
    nextRunAt: hook.enabled && hook.nextRun !== null && hook.nextRun < NO_MORE_RUNS ? new Date(hook.nextRun).toISOString() : null,
    canToggle: grant.scopes.includes("automations:toggle"),
    canEditInstructions: hook.executionMode === "agent" && grant.scopes.includes("instructions:write"),
    model: hook.model?.modelId ?? null, revision: automationRevision(hook),
    ...(hook.executionMode === "agent" && grant.scopes.includes("instructions:read") ? { instructions: hook.context } : {}),
  };
}

export function externalAutomationForEdit(db: DatabaseSync, grant: ExternalGrant, id: string): Webhook {
  const hook = getWebhook(db, id);
  if (!hook || hook.target.projectId !== grant.projectId || hook.reply || transferredWebhook(db, id)) {
    throw new WebhookError(404, "Automation not found");
  }
  return hook;
}

const timestamp = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const cursorSchema = z.tuple([timestamp, z.uuid()]);
export const executionQuery = z.object({
  since: timestamp.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).optional(),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "interrupted"]).optional(),
}).strict();

function decodeCursor(cursor: string): [string, string] {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new WebhookError(400, "Invalid execution cursor");
  }
}

export function externalExecutions(db: DatabaseSync, grant: ExternalGrant, query: z.infer<typeof executionQuery>) {
  ensureAutomationExecutionSchema(db);
  const since = query.since ?? new Date(Date.now() - 30 * 86_400_000).toISOString();
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const executions = db.prepare(`SELECT id, source_name automation, source_id automationId, status,
      accepted_at acceptedAt, started_at startedAt, finished_at finishedAt,
      substr(error, 1, 1000) error
    FROM automation_executions WHERE project_id = ? AND accepted_at >= ?
      ${cursor ? "AND (accepted_at, id) < (?, ?)" : ""}
      ${query.status ? "AND status = ?" : ""}
    ORDER BY accepted_at DESC, id DESC LIMIT ?`).all(
    grant.projectId, since, ...(cursor ?? []), ...(query.status ? [query.status] : []), query.limit + 1,
  );
  const more = executions.length > query.limit;
  if (more) executions.pop();
  const last = executions.at(-1);
  const nextCursor = more && last ? Buffer.from(JSON.stringify([last.acceptedAt, last.id])).toString("base64url") : null;
  return { executions, nextCursor };
}

export function externalStatistics(db: DatabaseSync, projectId: string) {
  ensureAutomationExecutionSchema(db);
  const start = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const executions = db.prepare(`SELECT status, count(*) count
    FROM automation_executions WHERE project_id = ? AND (accepted_at >= ? OR status IN ('queued', 'running'))
    GROUP BY status`).all(projectId, start);
  return { since: start, executions };
}

function ensureChanges(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS external_automation_changes (
    project_id TEXT NOT NULL, integration_id TEXT NOT NULL, request_key TEXT NOT NULL,
    fingerprint TEXT NOT NULL, actor_id TEXT, applied_at TEXT NOT NULL,
    change_json TEXT NOT NULL, automation_json TEXT NOT NULL,
    PRIMARY KEY(project_id, integration_id, request_key));
    CREATE INDEX IF NOT EXISTS external_automation_changes_date ON external_automation_changes(project_id, applied_at DESC);`);
}

export function externalChanges(db: DatabaseSync, projectId: string): unknown[] {
  ensureChanges(db);
  return db.prepare("SELECT change_json FROM external_automation_changes WHERE project_id = ? ORDER BY applied_at DESC, rowid DESC LIMIT 50")
    .all(projectId).map(row => JSON.parse(String(row.change_json)));
}

export function editReplay(db: DatabaseSync, grant: ExternalGrant, key: string, fingerprint: string) {
  ensureChanges(db);
  const row = db.prepare("SELECT fingerprint, change_json, automation_json FROM external_automation_changes WHERE project_id=? AND integration_id=? AND request_key=?")
    .get(grant.projectId, grant.id, key);
  if (!row) return;
  if (row.fingerprint !== fingerprint) throw new WebhookError(409, "Idempotency key already used");
  const automation: Omit<ReturnType<typeof externalAutomation>, "instructions"> = JSON.parse(String(row.automation_json));
  automation.canToggle = grant.scopes.includes("automations:toggle");
  automation.canEditInstructions = automation.mode === "agent" && grant.scopes.includes("instructions:write");
  return { automation, change: JSON.parse(String(row.change_json)) };
}

export function recordExternalChange(
  db: DatabaseSync, grant: ExternalGrant, key: string, fingerprint: string, edit: ExternalEdit,
  changeId: string, requestedAt: string, saved: Webhook,
) {
  const appliedAt = new Date().toISOString();
  const change = {
    id: changeId, automation: saved.name, by: edit.actor?.name ?? grant.id,
    requestedAt, appliedAt, status: "applied", reason: null,
    changed: [edit.instructions !== undefined ? "instructions" : null, edit.enabled !== undefined ? "enabled" : null].filter(Boolean),
  };
  // The replay keeps the exact revision without retaining previous instruction text.
  const { instructions: _instructions, ...automation } = externalAutomation(grant, saved);
  db.prepare(`INSERT INTO external_automation_changes
    (project_id,integration_id,request_key,fingerprint,actor_id,applied_at,change_json,automation_json)
    VALUES (?,?,?,?,?,?,?,?)`).run(grant.projectId, grant.id, key, fingerprint, edit.actor?.id ?? null,
    appliedAt, JSON.stringify(change), JSON.stringify(automation));
  return { automation, change };
}
