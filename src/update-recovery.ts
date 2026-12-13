import { promises as fs } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { resolveDataDirectory } from "./data-directory.js";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openNodeDatabase } from "./node-database.js";
import { z } from "zod";
import type { HarnessModelSettings } from "./harnesses/runtime.js";
import type { HarnessId } from "./types.js";
import { queuedAutomationProfileSchema } from "./prompt-queue.js";

const dataDir = resolveDataDirectory();
const databasePath = path.join(dataDir, "node.db");
let databasePromise: Promise<DatabaseSync> | undefined;

export type UpdateRecoveryEngine = HarnessId;
/** "task" rows were written by the removed project board. */
export type UpdateRecoveryKind = "chat" | "task";
export interface UpdateRecoveryRecord {
  id: string;
  kind: UpdateRecoveryKind;
  engine: UpdateRecoveryEngine;
  projectId: string;
  cwd: string;
  sessionId: string;
  sessionPath: string;
  queuedPrompts: string[];
  model: string | null;
  effort: string | null;
  settings?: HarnessModelSettings;
  /** The account the interrupted turn acted as; its subscription choice (a pool) applies on recovery. */
  accountId?: string | null;
  /** Present on turns recorded before dispatch, not legacy update snapshots. */
  checkpoint?: z.infer<typeof checkpointSchema>;
  toolStarted?: boolean;
  processGroupId?: number;
  createdAt: string;
}

async function recoveryDatabase(): Promise<DatabaseSync> {
  if (databasePromise) return databasePromise;
  databasePromise = (async () => {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const db = openNodeDatabase(databasePath);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    db.exec(`CREATE TABLE IF NOT EXISTS update_recoveries (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, engine TEXT NOT NULL, project_id TEXT NOT NULL,
      cwd TEXT NOT NULL, session_id TEXT NOT NULL, session_path TEXT NOT NULL, task_id TEXT,
      phase TEXT, queued_prompts TEXT NOT NULL, model TEXT, effort TEXT, status TEXT NOT NULL,
      last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, settings TEXT
    )`);
    const columns = db.prepare("PRAGMA table_info(update_recoveries)").all() as unknown as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "settings")) db.exec("ALTER TABLE update_recoveries ADD COLUMN settings TEXT");
    if (!columns.some((column) => column.name === "account_id")) db.exec("ALTER TABLE update_recoveries ADD COLUMN account_id TEXT");
    if (!columns.some((column) => column.name === "checkpoint")) db.exec("ALTER TABLE update_recoveries ADD COLUMN checkpoint TEXT");
    if (!columns.some((column) => column.name === "process_group_id")) db.exec("ALTER TABLE update_recoveries ADD COLUMN process_group_id INTEGER");
    if (!columns.some((column) => column.name === "tool_started")) db.exec("ALTER TABLE update_recoveries ADD COLUMN tool_started INTEGER NOT NULL DEFAULT 0");
    if (!columns.some((column) => column.name === "assistant_response")) db.exec("ALTER TABLE update_recoveries ADD COLUMN assistant_response TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS update_recoveries_request ON update_recoveries(project_id, json_extract(checkpoint, '$.conversationId'), json_extract(checkpoint, '$.requestId'))");
    return db;
  })();
  return databasePromise;
}

function insertRecovery(db: DatabaseSync, record: UpdateRecoveryRecord, status: "active" | "pending"): void {
  db.prepare(`INSERT INTO update_recoveries (id, kind, engine, project_id, cwd, session_id, session_path, queued_prompts, model, effort, settings, account_id, checkpoint, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(record.id, record.kind, record.engine, record.projectId, record.cwd, record.sessionId, record.sessionPath, JSON.stringify(record.queuedPrompts), record.model, record.effort, record.settings ? JSON.stringify(record.settings) : null, record.accountId ?? null, record.checkpoint ? JSON.stringify(record.checkpoint) : null, status, record.createdAt, record.createdAt);
}

export async function beginTurnRecovery(record: UpdateRecoveryRecord): Promise<(pid: number, processGroup?: boolean) => void> {
  const db = await recoveryDatabase();
  // A queued prompt starts again after an earlier attempt settled: it failed before the harness took it, or a restart cut
  // its start off and the recovery finished. The new attempt replaces that record; a live (active or pending) one still refuses.
  // fix: "UNIQUE constraint failed: update_recoveries.id" on every retry of that prompt (ilia-mac-2.local 2.366.47, 2026-12-09).
  db.prepare("DELETE FROM update_recoveries WHERE id=? AND status IN ('completed','failed')").run(record.id);
  insertRecovery(db, record, "active");
  return trackRecoveryProcess(record.id);
}

/** The harness saves the child identity synchronously before delivering the prompt. */
export async function moveTurnRecovery(id:string, engine:HarnessId, sessionId:string, path:string, settings:HarnessModelSettings) {
  const db = await recoveryDatabase();
  db.prepare("UPDATE update_recoveries SET engine=?, session_id=?, session_path=?, settings=?, process_group_id=NULL WHERE id=? AND status='active'")
    .run(engine,sessionId,path,JSON.stringify(settings),id);
}

export async function trackRecoveryProcess(id: string): Promise<(pid: number, processGroup?: boolean) => void> {
  const db = await recoveryDatabase();
  const update = db.prepare("UPDATE update_recoveries SET process_group_id=? WHERE id=? AND status IN ('active','pending')");
  // A negative stored value identifies a single worker, not a detached process group.
  return (pid, processGroup = true) => { if (!update.run(processGroup ? pid : -pid, id).changes) throw new Error("Turn recovery record not found"); };
}

export async function trackRecoveryTools(id: string): Promise<() => void> {
  const db = await recoveryDatabase();
  const update = db.prepare("UPDATE update_recoveries SET tool_started=1 WHERE id=? AND status IN ('active','pending')");
  return () => { update.run(id); };
}

/** Only called before accepting connections, when no local dispatch can own these rows. */
export async function recoverInterruptedTurns(): Promise<void> {
  const db = await recoveryDatabase();
  db.prepare("UPDATE update_recoveries SET status = 'pending' WHERE status = 'active'").run();
  db.prepare("DELETE FROM update_recoveries WHERE status IN ('completed','failed') AND updated_at < ?").run(new Date(Date.now() - 7 * 86_400_000).toISOString());
}

export async function activeTurnRecovery(projectId: string, engine: HarnessId, sessionId: string): Promise<boolean> {
  const db = await recoveryDatabase();
  return Boolean(db.prepare("SELECT 1 FROM update_recoveries WHERE status = 'active' AND project_id=? AND engine=? AND session_id=?").get(projectId, engine, sessionId));
}

export async function saveUpdateRecoveries(records: UpdateRecoveryRecord[]): Promise<void> {
  const db = await recoveryDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM update_recoveries WHERE status = 'pending'").run();
    for (const record of records) insertRecovery(db, record, "pending");
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

const recoverySettingsSchema = z.object({
  provider: z.string().min(1), modelId: z.string().min(1), reasoning: z.string(), enabledTools: z.array(z.string()).optional(),
}).strict();
const checkpointSchema = z.object({
  conversationId: z.string(), requestId: z.string().optional(), automationProfile: queuedAutomationProfileSchema.optional(),
  assistant: z.object({ id: z.string(), accountId: z.string(), team: z.boolean(), authorAccountId: z.string().optional() }).optional(),
});
interface RecoveryRow { id: string; kind: UpdateRecoveryKind; engine: UpdateRecoveryEngine; project_id: string; cwd: string; session_id: string; session_path: string; queued_prompts: string; model: string | null; effort: string | null; settings: string | null; account_id: string | null; checkpoint: string | null; process_group_id: number | null; tool_started: number; created_at: string; }
export async function listPendingUpdateRecoveries(): Promise<UpdateRecoveryRecord[]> {
  const db = await recoveryDatabase();
  const rows = db.prepare("SELECT * FROM update_recoveries WHERE status = 'pending' ORDER BY created_at, id").all() as unknown as RecoveryRow[];
  return rows.map((row) => ({ id: row.id, kind: row.kind, engine: row.engine, projectId: row.project_id, cwd: row.cwd, sessionId: row.session_id, sessionPath: row.session_path, queuedPrompts: JSON.parse(row.queued_prompts) as string[], model: row.model, effort: row.effort, ...(row.settings ? { settings: recoverySettingsSchema.parse(JSON.parse(row.settings)) } : {}), ...(row.account_id ? { accountId: row.account_id } : {}), ...(row.checkpoint ? { checkpoint: checkpointSchema.parse(JSON.parse(row.checkpoint)) } : {}), ...(row.process_group_id === null ? {} : { processGroupId: row.process_group_id }), ...(row.tool_started ? { toolStarted: true } : {}), createdAt: row.created_at }));
}

/** Whether an update interrupted this conversation's turn and its recovery has not finished yet. */
export async function updateRecoveryPending(projectId: string, engine: HarnessId, sessionId: string): Promise<boolean> {
  const db = await recoveryDatabase();
  return db.prepare("SELECT 1 FROM update_recoveries WHERE status = 'pending' AND project_id = ? AND engine = ? AND session_id = ? LIMIT 1").get(projectId, engine, sessionId) !== undefined;
}

export interface TurnRecoveryOutcome { status: "active" | "pending" | "completed" | "failed"; error: string | null }
export async function turnRecoveryOutcome(projectId: string, conversationId: string, requestId: string): Promise<TurnRecoveryOutcome | undefined> {
  const db = await recoveryDatabase();
  return db.prepare(`SELECT status, last_error error FROM update_recoveries WHERE project_id=?
    AND json_extract(checkpoint, '$.conversationId')=? AND json_extract(checkpoint, '$.requestId')=? ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, conversationId, requestId) as TurnRecoveryOutcome | undefined;
}

export async function requestRecoveryTarget(projectId: string, requestId: string): Promise<{ conversationId: string; sessionId: string; engine: HarnessId } | undefined> {
  const db = await recoveryDatabase();
  return db.prepare(`SELECT json_extract(checkpoint, '$.conversationId') conversationId, session_id sessionId, engine
    FROM update_recoveries WHERE project_id=? AND json_extract(checkpoint, '$.requestId')=? ORDER BY created_at DESC LIMIT 1`)
    .get(projectId, requestId) as { conversationId: string; sessionId: string; engine: HarnessId } | undefined;
}

export async function waitForTurnRecovery(projectId: string, conversationId: string, requestId: string): Promise<TurnRecoveryOutcome | undefined> {
  const startDeadline = Date.now() + 30_000;
  for (;;) {
    const outcome = await turnRecoveryOutcome(projectId, conversationId, requestId);
    if (outcome?.status === "completed" || outcome?.status === "failed" || !outcome && Date.now() >= startDeadline) return outcome;
    await delay(500);
  }
}

export async function settledAssistantRecoveries(): Promise<Array<{ checkpoint: NonNullable<UpdateRecoveryRecord["checkpoint"]>; response: string | null; error: string | null }>> {
  const db = await recoveryDatabase();
  const rows = db.prepare(`SELECT checkpoint, assistant_response response, last_error error FROM update_recoveries
    WHERE status IN ('completed','failed') AND json_type(checkpoint, '$.assistant')='object'`).all() as Array<{ checkpoint: string; response: string | null; error: string | null }>;
  return rows.map(row => ({ ...row, checkpoint: checkpointSchema.parse(JSON.parse(row.checkpoint)) }));
}

export async function completeUpdateRecovery(id: string, assistantResponse?: string): Promise<void> {
  const db = await recoveryDatabase();
  if (db.prepare(`UPDATE update_recoveries SET status='completed', last_error=NULL, assistant_response=?, updated_at=? WHERE id=? AND json_extract(checkpoint, '$.requestId') IS NOT NULL`).run(assistantResponse ?? null, new Date().toISOString(), id).changes) return;
  const result = db.prepare("DELETE FROM update_recoveries WHERE id = ?").run(id);
  if (!result.changes) throw new Error("Update recovery record not found");
}
/** The budget guard denied the prompt before it reached the harness. The queue entry can still run later. */
export async function discardBudgetRefusedRecovery(id: string): Promise<void> {
  const db = await recoveryDatabase();
  if (!db.prepare("DELETE FROM update_recoveries WHERE id=? AND status='active' AND process_group_id IS NULL AND tool_started=0").run(id).changes) {
    throw new Error("Cannot discard a recovery that may have dispatched");
  }
}

export async function failUpdateRecovery(id: string, error: string): Promise<void> {
  const db = await recoveryDatabase();
  const result = db.prepare("UPDATE update_recoveries SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?").run(error, new Date().toISOString(), id);
  if (!result.changes) throw new Error("Update recovery record not found");
}
