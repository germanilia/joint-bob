// Per-execution phase tracking and verdicts for automations with a phase plan.
// Keyed by request_id (matching automation_executions.request_id) so each run pins
// the plan version it was evaluated against, its advisory current phase while running,
// and per-phase verdicts once evaluated.
import type { DatabaseSync } from "node:sqlite";
import { parseVerdict, type PhaseVerdict } from "./automation-plan.js";

export interface AutomationRunPlanState {
  requestId: string;
  automationId: string;
  planVersion: number;
  currentPhaseId: string | null;
  currentConfidence: number | null;
  verdicts: Record<string, PhaseVerdict>;
  evaluatedAt: string | null;
  updatedAt: string;
}

const initializedDbs = new WeakSet<DatabaseSync>();

export function ensureAutomationRunPlanSchema(db: DatabaseSync): void {
  if (initializedDbs.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS automation_run_phases (
    request_id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    plan_version INTEGER NOT NULL,
    current_phase_id TEXT,
    current_confidence REAL,
    verdicts TEXT NOT NULL DEFAULT '{}',
    evaluated_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS automation_run_phases_automation ON automation_run_phases(automation_id, updated_at DESC);`);
  initializedDbs.add(db);
}

function fromRow(row: Record<string, unknown>): AutomationRunPlanState {
  const rawVerdicts = typeof row.verdicts === "string" ? JSON.parse(row.verdicts) as Record<string, unknown> : {};
  const verdicts: Record<string, PhaseVerdict> = {};
  for (const [phaseId, value] of Object.entries(rawVerdicts)) {
    const parsed = parseVerdict(value);
    if (parsed) verdicts[phaseId] = parsed;
  }
  return {
    requestId: String(row.request_id),
    automationId: String(row.automation_id),
    planVersion: Number(row.plan_version),
    currentPhaseId: typeof row.current_phase_id === "string" ? row.current_phase_id : null,
    currentConfidence: typeof row.current_confidence === "number" && Number.isFinite(row.current_confidence) ? row.current_confidence : null,
    verdicts,
    evaluatedAt: typeof row.evaluated_at === "string" ? row.evaluated_at : null,
    updatedAt: String(row.updated_at),
  };
}

export function saveAutomationRunPlanState(db: DatabaseSync, state: Omit<AutomationRunPlanState, "updatedAt"> & { updatedAt?: string }): AutomationRunPlanState {
  ensureAutomationRunPlanSchema(db);
  const updatedAt = state.updatedAt ?? new Date().toISOString();
  db.prepare(`INSERT INTO automation_run_phases (request_id, automation_id, plan_version, current_phase_id, current_confidence, verdicts, evaluated_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(request_id) DO UPDATE SET
      plan_version = excluded.plan_version,
      current_phase_id = excluded.current_phase_id,
      current_confidence = excluded.current_confidence,
      verdicts = excluded.verdicts,
      evaluated_at = COALESCE(excluded.evaluated_at, automation_run_phases.evaluated_at),
      updated_at = excluded.updated_at`)
    .run(state.requestId, state.automationId, state.planVersion, state.currentPhaseId, state.currentConfidence, JSON.stringify(state.verdicts), state.evaluatedAt, updatedAt);
  return { ...state, updatedAt };
}

export function getAutomationRunPlanState(db: DatabaseSync, requestId: string): AutomationRunPlanState | null {
  ensureAutomationRunPlanSchema(db);
  const row = db.prepare("SELECT * FROM automation_run_phases WHERE request_id = ?").get(requestId) as Record<string, unknown> | undefined;
  return row ? fromRow(row) : null;
}

export function listAutomationRunPlanStates(db: DatabaseSync, automationId: string, limit = 25): AutomationRunPlanState[] {
  ensureAutomationRunPlanSchema(db);
  const rows = db.prepare("SELECT * FROM automation_run_phases WHERE automation_id = ? ORDER BY updated_at DESC LIMIT ?").all(automationId, limit) as Array<Record<string, unknown>>;
  return rows.map(fromRow);
}

export function mapAutomationRunPlanStates(db: DatabaseSync, requestIds: string[]): Map<string, AutomationRunPlanState> {
  const result = new Map<string, AutomationRunPlanState>();
  if (!requestIds.length) return result;
  ensureAutomationRunPlanSchema(db);
  const placeholders = requestIds.map(() => "?").join(",");
  const rows = db.prepare(`SELECT * FROM automation_run_phases WHERE request_id IN (${placeholders})`).all(...requestIds) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const parsed = fromRow(row);
    result.set(parsed.requestId, parsed);
  }
  return result;
}
