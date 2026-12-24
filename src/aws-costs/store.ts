// What this machine keeps about the AWS costs it follows. A project's row goes with the project, or with the person who
// set the costs up (account-keys.ts), and everything that was read goes with the row.
import type { DatabaseSync } from "node:sqlite";
import type { Analysis } from "./analysis.js";
import type { BilledRow, ForecastDay } from "./billing.js";
import type { AwsCostSettings } from "./config.js";
import { DAY_MS, HOUR_MS } from "./days.js";
import type { RegionFailure } from "./inventory.js";
import type { LiveRate } from "./live.js";
import type { TrailPosition } from "./trail.js";
import type { UnitCost } from "./usage.js";

/** The kinds of data a check reads. Each succeeds or fails on its own. */
export const SOURCES = ["billing", "forecast", "detector", "resources", "prices", "usage", "activity", "security", "databases", "guardduty"] as const;
export type Source = typeof SOURCES[number];
export interface SourceStatus { at: number; error: string | null }

export interface MonitorState {
  account?: { id: string; arn: string };
  check?: { at: number; ms: number; error: string | null };
  sources: Partial<Record<Source, SourceStatus>>;
  /** Since when every check has failed as a whole, and whether the person was told. */
  failing?: { since: number; told: boolean };
  /** When the bill was last read, and the dimensions it is known by, each with its first day. */
  billedAt?: number;
  /** How many times in a row it could not be read since. */
  billingFailures?: number;
  billedBy: Record<string, string>;
  /** The day whose first reading went back to the start of the month. */
  fullReadOn?: string;
  accountNames: Record<string, string>;
  forecast: ForecastDay[];
  unitCosts: UnitCost[];
  /** When usage was last read, and when the cheap services and those that are not on the bill were last looked at, with the metrics each took. */
  usageRead?: { at: number; metrics: number };
  probed?: { at: number; metrics: number };
  /** The same of how much the databases are used. */
  databasesRead?: { at: number; metrics: number };
  /** When every region that is switched on was last listed, which those were, and why they could not be told. */
  sweptAt?: number;
  sweptRegions: string[];
  sweepError?: string | null;
  /** Regions the company's organization keeps closed. They are left alone for a day after `at`. */
  closed: { at: number; regions: string[] };
  /** Where usage and activity could not be read. It stands until that region is read again. */
  unread: Record<"usage" | "activity", RegionFailure[]>;
  trail: Record<string, TrailPosition>;
  /** Requests this feature paid AWS for in a month. */
  paid: { month: string; costExplorer: number; metrics: number };
}
export const emptyState = (): MonitorState => ({ sources: {}, billedBy: {}, accountNames: {}, forecast: [], unitCosts: [], sweptRegions: [], closed: { at: 0, regions: [] }, unread: { usage: [], activity: [] }, trail: {}, paid: { month: "", costExplorer: 0, metrics: 0 } });

/** Whether the bill is an organization's. Of its other accounts only the bill is known: nothing in them can be listed. */
export const severalAccounts = (state: MonitorState): boolean => Object.keys(state.accountNames).length > 1;

/** What was made in the account so that its events come at once (instant.ts), and how well that works. */
export interface Instant {
  /** What all of it is called. */
  name: string;
  accountId: string;
  /** Where there is a rule and a queue, and why there is none elsewhere. */
  regions: string[];
  failures: RegionFailure[];
  /** Whether the trail is Joint Bob's too, because the account had none that records everything. */
  ownTrail: boolean;
  /** When it was last set up or put in order, and why that failed. */
  at: number;
  error: string | null;
  /** The last try: how long a change of Joint Bob's own took to arrive from the last region; null when it did not from one of them. */
  tried?: { at: number; ms: number | null };
}

/** The last runs of what is not a check. They are kept apart from the state, which a check that runs at the same time writes as a whole. */
export interface MonitorRuns {
  analysis?: SourceStatus;
  /** By the report's id. */
  reports: Record<string, SourceStatus>;
  /** The last reading of what people and programs do. */
  watch?: SourceStatus;
  instant?: Instant;
}

export interface Monitor { projectId: string; ownerAccountId: string | null; settings: AwsCostSettings; state: MonitorState; runs: MonitorRuns; createdAt: number; updatedAt: number }

/** `watch` is one entry with what is usual in the account (watch.ts). `analysis` holds the answers to questions too. A report's list entry and its content are kept apart, since lists are read often. */
export type EntryKind = "change" | "event" | "anomaly" | "suspicion" | "watch" | "alert" | "analysis" | "report" | "report-data";
export interface Sample { at: number; hourly: number; services: Record<string, number> }

export function ensureAwsCostSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS aws_cost_monitors (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      owner_account_id TEXT, settings TEXT NOT NULL, state TEXT NOT NULL, runs TEXT NOT NULL, live TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS aws_cost_daily (
      project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
      dimension TEXT NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL,
      unblended REAL NOT NULL, amortized REAL NOT NULL, quantity REAL NOT NULL, unit TEXT NOT NULL,
      PRIMARY KEY (project_id, dimension, day, name, detail)
    );
    CREATE TABLE IF NOT EXISTS aws_cost_samples (
      project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
      at INTEGER NOT NULL, hourly REAL NOT NULL, services TEXT NOT NULL, assumed INTEGER NOT NULL,
      PRIMARY KEY (project_id, at)
    );
    CREATE TABLE IF NOT EXISTS aws_cost_entries (
      project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
      kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (project_id, kind, id)
    );
    CREATE INDEX IF NOT EXISTS aws_cost_entries_recent ON aws_cost_entries(project_id, kind, at);
    CREATE TABLE IF NOT EXISTS aws_prices (price_key TEXT PRIMARY KEY, usd REAL, read_at INTEGER NOT NULL);
  `);
}

interface MonitorRow { project_id: string; owner_account_id: string | null; settings: string; state: string; runs: string; created_at: number; updated_at: number }
const MONITOR_COLUMNS = "project_id, owner_account_id, settings, state, runs, created_at, updated_at";
const fromRow = (row: MonitorRow): Monitor => ({ projectId: row.project_id, ownerAccountId: row.owner_account_id, settings: JSON.parse(row.settings) as AwsCostSettings,
  state: JSON.parse(row.state) as MonitorState, runs: JSON.parse(row.runs) as MonitorRuns, createdAt: row.created_at, updatedAt: row.updated_at });

export function getMonitor(db: DatabaseSync, projectId: string): Monitor | undefined {
  const row = db.prepare(`SELECT ${MONITOR_COLUMNS} FROM aws_cost_monitors WHERE project_id=?`).get(projectId) as unknown as MonitorRow | undefined;
  return row && fromRow(row);
}

export function listMonitors(db: DatabaseSync): Monitor[] {
  return (db.prepare(`SELECT ${MONITOR_COLUMNS} FROM aws_cost_monitors ORDER BY created_at`).all() as unknown as MonitorRow[]).map(fromRow);
}

/** Saves the settings. It runs as whoever saved it last: the credentials and channels in it were checked for that person. */
export function saveSettings(db: DatabaseSync, projectId: string, ownerAccountId: string | null, settings: AwsCostSettings, now = Date.now()): void {
  db.prepare(`INSERT INTO aws_cost_monitors (project_id, owner_account_id, settings, state, runs, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET owner_account_id=excluded.owner_account_id, settings=excluded.settings, updated_at=excluded.updated_at`).run(projectId, ownerAccountId, JSON.stringify(settings), JSON.stringify(emptyState()), JSON.stringify({ reports: {} }), now, now);
}

/** Records a run of the analysis or of a scheduled report. */
export function saveRun(db: DatabaseSync, projectId: string, change: (runs: MonitorRuns) => void): void {
  const row = db.prepare("SELECT runs FROM aws_cost_monitors WHERE project_id=?").get(projectId) as { runs: string } | undefined;
  if (!row) return;
  const runs = JSON.parse(row.runs) as MonitorRuns;
  change(runs);
  db.prepare("UPDATE aws_cost_monitors SET runs=? WHERE project_id=?").run(JSON.stringify(runs), projectId);
}

export function saveState(db: DatabaseSync, projectId: string, state: MonitorState): void {
  db.prepare("UPDATE aws_cost_monitors SET state=? WHERE project_id=?").run(JSON.stringify(state), projectId);
}

/** Forgets what was read so far, for settings that now point at other costs (another account or tag). What was sent and written about them stays. */
export function forgetHistory(db: DatabaseSync, projectId: string): void {
  for (const table of ["aws_cost_daily", "aws_cost_samples"]) db.prepare(`DELETE FROM ${table} WHERE project_id=?`).run(projectId);
  db.prepare("DELETE FROM aws_cost_entries WHERE project_id=? AND kind IN ('change', 'event', 'anomaly', 'suspicion', 'watch')").run(projectId);
  db.prepare("UPDATE aws_cost_monitors SET state=?, live=NULL WHERE project_id=?").run(JSON.stringify(emptyState()), projectId);
}

export function removeMonitor(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM aws_cost_monitors WHERE project_id=?").run(projectId);
}

export function readLive(db: DatabaseSync, projectId: string): LiveRate | null {
  const row = db.prepare("SELECT live FROM aws_cost_monitors WHERE project_id=?").get(projectId) as { live: string | null } | undefined;
  return row?.live ? JSON.parse(row.live) as LiveRate : null;
}

/** Keeps a reading: the whole of it as the latest, its totals as one point of the history. */
export function saveLive(db: DatabaseSync, projectId: string, live: LiveRate): void {
  db.prepare("UPDATE aws_cost_monitors SET live=? WHERE project_id=?").run(JSON.stringify(live), projectId);
  saveSample(db, projectId, { at: live.at, hourly: live.hourly, services: Object.fromEntries(live.services.map((rate) => [rate.service, rate.hourly])) });
}

/** `assumed`: nobody read then; it is what is known about that time (costs.ts). */
export function saveSample(db: DatabaseSync, projectId: string, { at, hourly, services }: Sample, { assumed = false } = {}): void {
  db.prepare("INSERT OR REPLACE INTO aws_cost_samples (project_id, at, hourly, services, assumed) VALUES (?, ?, ?, ?, ?)").run(projectId, at, hourly, JSON.stringify(services), Number(assumed));
}

/** What was measured, and with `assumed` also what stands in for the hours nobody read. */
export function readSamples(db: DatabaseSync, projectId: string, from: number, { assumed = false } = {}): Sample[] {
  return (db.prepare("SELECT at, hourly, services FROM aws_cost_samples WHERE project_id=? AND at>=? AND assumed<=? ORDER BY at").all(projectId, from, Number(assumed)) as Array<{ at: number; hourly: number; services: string }>)
    .map((row) => ({ at: row.at, hourly: row.hourly, services: JSON.parse(row.services) as Record<string, number> }));
}

const ROWS_PER_INSERT = 200;

/** Replaces the bill of some days with what AWS says about them now. */
export function replaceBilled(db: DatabaseSync, projectId: string, dimension: string, from: string, to: string, rows: BilledRow[]): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM aws_cost_daily WHERE project_id=? AND dimension=? AND day>=? AND day<?").run(projectId, dimension, from, to);
    for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
      const part = rows.slice(at, at + ROWS_PER_INSERT);
      db.prepare(`INSERT INTO aws_cost_daily (project_id, dimension, day, name, detail, unblended, amortized, quantity, unit) VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`)
        .run(...part.flatMap((row) => [projectId, dimension, row.day, row.name, row.detail, row.unblended, row.amortized, row.quantity, row.unit]));
    }
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function readBilled(db: DatabaseSync, projectId: string, dimension: string, from: string, to: string): BilledRow[] {
  return db.prepare("SELECT dimension, day, name, detail, unblended, amortized, quantity, unit FROM aws_cost_daily WHERE project_id=? AND dimension=? AND day>=? AND day<? ORDER BY day, name, detail")
    .all(projectId, dimension, from, to) as unknown as BilledRow[];
}

/** The same bill without the second level: what each name cost a day. */
export function readBilledTotals(db: DatabaseSync, projectId: string, dimension: string, from: string, to: string): BilledRow[] {
  return (db.prepare("SELECT day, name, SUM(unblended) AS unblended, SUM(amortized) AS amortized FROM aws_cost_daily WHERE project_id=? AND dimension=? AND day>=? AND day<? GROUP BY day, name ORDER BY day, name")
    .all(projectId, dimension, from, to) as unknown as Array<Pick<BilledRow, "day" | "name" | "unblended" | "amortized">>).map((row) => ({ dimension, detail: "", quantity: 0, unit: "", ...row }));
}

/** The first day each name was used or cost anything, as far back as the bill was read. What only this feature's own CloudWatch requests cost does not count. */
export function firstBilledDays(db: DatabaseSync, projectId: string, dimension: string): Array<{ name: string; day: string }> {
  return db.prepare("SELECT name, MIN(day) AS day FROM aws_cost_daily WHERE project_id=? AND dimension=? AND (quantity>0 OR unblended>0) AND detail NOT LIKE '%GMD-Metrics' GROUP BY name ORDER BY name")
    .all(projectId, dimension) as unknown as Array<{ name: string; day: string }>;
}

/** Keeps an entry. An analysis or a report that is finished after the costs were removed is not kept. */
export function putEntry(db: DatabaseSync, projectId: string, kind: EntryKind, id: string, at: number, data: object): void {
  if (!db.prepare("SELECT 1 FROM aws_cost_monitors WHERE project_id=?").get(projectId)) return;
  db.prepare("INSERT OR REPLACE INTO aws_cost_entries (project_id, kind, id, at, data) VALUES (?, ?, ?, ?, ?)").run(projectId, kind, id, at, JSON.stringify(data));
}

/** For readings that must not leave any out. */
export const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** The newest entries of a kind first. */
export function readEntries<T>(db: DatabaseSync, projectId: string, kind: EntryKind, { since = 0, before = Number.MAX_SAFE_INTEGER, limit = 1000 } = {}): T[] {
  return (db.prepare("SELECT data FROM aws_cost_entries WHERE project_id=? AND kind=? AND at>=? AND at<? ORDER BY at DESC LIMIT ?").all(projectId, kind, since, before, limit) as Array<{ data: string }>)
    .map((row) => JSON.parse(row.data) as T);
}

export function readEntry<T>(db: DatabaseSync, projectId: string, kind: EntryKind, id: string): T | undefined {
  const row = db.prepare("SELECT data FROM aws_cost_entries WHERE project_id=? AND kind=? AND id=?").get(projectId, kind, id) as { data: string } | undefined;
  return row && JSON.parse(row.data) as T;
}

export function deleteEntry(db: DatabaseSync, projectId: string, kind: EntryKind, id: string): boolean {
  return db.prepare("DELETE FROM aws_cost_entries WHERE project_id=? AND kind=? AND id=?").run(projectId, kind, id).changes > 0;
}

/** Drops all but the newest entries of a kind. */
export function keepNewest(db: DatabaseSync, projectId: string, kind: EntryKind, count: number): void {
  const oldest = db.prepare("SELECT at FROM aws_cost_entries WHERE project_id=? AND kind=? ORDER BY at DESC LIMIT 1 OFFSET ?").get(projectId, kind, count - 1) as { at: number } | undefined;
  if (oldest) db.prepare("DELETE FROM aws_cost_entries WHERE project_id=? AND kind=? AND at<?").run(projectId, kind, oldest.at);
}

export const latestAnalysis = (db: DatabaseSync, projectId: string): Analysis | undefined => readEntries<Analysis | { reason: "question" }>(db, projectId, "analysis", { limit: 50 }).find((item): item is Analysis => item.reason !== "question");

export function readPrice(db: DatabaseSync, key: string): { usd: number | null; readAt: number } | undefined {
  const row = db.prepare("SELECT usd, read_at FROM aws_prices WHERE price_key=?").get(key) as { usd: number | null; read_at: number } | undefined;
  return row && { usd: row.usd, readAt: row.read_at };
}

export function savePrice(db: DatabaseSync, key: string, usd: number | null, now: number): void {
  db.prepare("INSERT OR REPLACE INTO aws_prices (price_key, usd, read_at) VALUES (?, ?, ?)").run(key, usd, now);
}

const KEEP_DAYS: Record<EntryKind, number> = { change: 120, event: 120, anomaly: 400, suspicion: 400, watch: 120, alert: 400, analysis: 120, report: 400, "report-data": 400 };

/** Thins readings older than two days to one an hour, and drops what is past keeping. */
export function tidyHistory(db: DatabaseSync, projectId: string, now: number): void {
  const hours = new Map<number, Sample[]>();
  for (const sample of readSamples(db, projectId, now - 10 * DAY_MS)) if (sample.at < now - 2 * DAY_MS) {
    const hour = Math.floor(sample.at / HOUR_MS) * HOUR_MS;
    hours.set(hour, [...(hours.get(hour) ?? []), sample]);
  }
  for (const [hour, samples] of hours) {
    if (samples.length < 2) continue;
    const services: Record<string, number> = {};
    for (const sample of samples) for (const [name, hourly] of Object.entries(sample.services)) services[name] = (services[name] ?? 0) + hourly / samples.length;
    db.prepare("DELETE FROM aws_cost_samples WHERE project_id=? AND assumed=0 AND at>=? AND at<?").run(projectId, hour, hour + HOUR_MS);
    saveSample(db, projectId, { at: hour, hourly: samples.reduce((total, sample) => total + sample.hourly, 0) / samples.length, services });
  }
  // The bill of these days is complete by then.
  db.prepare("DELETE FROM aws_cost_samples WHERE project_id=? AND assumed=1 AND at<?").run(projectId, now - 5 * DAY_MS);
  db.prepare("DELETE FROM aws_cost_samples WHERE project_id=? AND at<?").run(projectId, now - 120 * DAY_MS);
  for (const [kind, days] of Object.entries(KEEP_DAYS)) db.prepare("DELETE FROM aws_cost_entries WHERE project_id=? AND kind=? AND at<?").run(projectId, kind, now - days * DAY_MS);
  db.prepare("DELETE FROM aws_cost_daily WHERE project_id=? AND day<?").run(projectId, new Date(now - 800 * DAY_MS).toISOString().slice(0, 10));
}
