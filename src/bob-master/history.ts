import { z } from "zod";
import { maskLogText } from "../../scripts/log-masking.mjs";
import { decrypt, encrypt, settingsDatabase } from "../settings-store.js";

export const safeText = z.string().max(16_000).transform(value =>
  /\b(password|passcode|verification code|api[ _-]?key|private key|access token)\b/i.test(value)
    ? "[Sensitive text omitted]" : maskLogText(value));
// One thing that happened to a request: what Bob heard, how it read the request, each action and each wait.
// "at" counts milliseconds from the moment the request was sent, so hearing it comes before zero.
const flowEvent = z.strictObject({
  at: z.int().min(-3_600_000).max(3_600_000), kind: z.enum(["heard", "status", "route", "step", "ask", "pause", "reply"]),
  text: z.string().max(500).pipe(safeText), detail: z.string().max(2000).pipe(safeText).optional(),
  ms: z.int().nonnegative().optional(), failed: z.boolean().optional(),
});
// An ignored turn is speech Bob heard and did not act on. Its events count from the first thing Bob missed.
export const historyTurn = z.strictObject({
  id: z.uuid(), sessionId: z.uuid(), startedAt: z.iso.datetime(), durationMs: z.int().nonnegative(),
  request: safeText, result: safeText, status: z.enum(["completed", "failed", "interrupted", "ignored"]),
  error: safeText.optional(), planner: z.string().max(256), actions: z.array(z.string().max(512).pipe(safeText)).max(16),
  trace: z.array(flowEvent).max(200).optional(),
});
type Turn = z.infer<typeof historyTurn>;

function historyDatabase() {
  const db = settingsDatabase();
  db.exec('CREATE TABLE IF NOT EXISTS bob_master_turns (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, started TEXT NOT NULL, payload TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS bob_master_session ON bob_master_turns(session_id, started)');
  return db;
}

export function recordTurn(turn: Turn) {
  return historyDatabase().prepare("INSERT INTO bob_master_turns VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(turn.id, turn.sessionId, turn.startedAt, encrypt(JSON.stringify(turn))).changes === 1;
}

export function masterHistory(sessionId: string) {
  const rows = historyDatabase().prepare("SELECT payload FROM bob_master_turns WHERE session_id=? ORDER BY started, rowid")
    .all(sessionId) as {payload: string}[];
  return rows.map(row => JSON.parse(decrypt(row.payload)) as Turn);
}

// Fetch one preview per call. The order is the first recorded turn, stable while the call continues.
export function masterSessions(before: number) {
  const rows = historyDatabase().prepare(
    "SELECT min(rowid) AS position, payload, count(*) AS turns FROM bob_master_turns GROUP BY session_id HAVING min(rowid) < ? ORDER BY position DESC LIMIT 40"
  ).all(before) as { position: number; payload: string; turns: number }[];
  return rows.map(({ position, payload, turns }) => {
    const first = JSON.parse(decrypt(payload)) as Turn;
    // A call is named after its first request, not after speech Bob did not act on before it.
    const { sessionId, request, startedAt } = first.status === "ignored"
      ? masterHistory(first.sessionId).find(turn => turn.status !== "ignored") ?? first : first;
    return { sessionId, request: request.slice(0, 180), startedAt, position, turns };
  });
}

export function deleteMasterSession(sessionId: string) {
  historyDatabase().prepare("DELETE FROM bob_master_turns WHERE session_id=?").run(sessionId);
}
