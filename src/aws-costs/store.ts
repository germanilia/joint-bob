// What this machine keeps about the costs it follows: a board for each project, and the accounts of AWS and OpenAI on it. A board goes
// with the project, or with the person who set it up (account-keys.ts), and everything that was read goes with its account.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Analysis } from "./analysis.js";
import { costAbove, type Anomaly } from "./anomalies.js";
import type { BilledRow, ForecastDay } from "./billing.js";
import { accountSettings, type AccountSettings, type AlertRule, type AwsCostSettings, type Followed, type ReportPlan } from "./config.js";
import { DAY_MS, HOUR_MS } from "./days.js";
import type { Health } from "./health.js";
import type { RegionFailure } from "./inventory.js";
import { sampleOf, type LiveRate } from "./live.js";
import type { TrailPosition } from "./trail.js";
import type { UnitCost } from "./usage.js";

/** The kinds of data a check reads. Each succeeds or fails on its own. */
export const SOURCES = ["billing", "forecast", "detector", "resources", "scaling", "prices", "usage", "health", "activity", "security", "databases", "guardduty"] as const;
export type Source = typeof SOURCES[number];
export interface SourceStatus { at: number; error: string | null }

export interface MonitorState {
  /** Since when it is followed. Not known of an account that was added before this was kept. */
  followedAt?: number;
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
  /** The accounts it was read without, because they are on the board themselves. */
  billedWithout?: string[];
  /** The first day that was calculated here, where the bill is not read. */
  calculatedFrom?: string;
  accountNames: Record<string, string>;
  forecast: ForecastDay[];
  unitCosts: UnitCost[];
  /** When usage was last read, and when the cheap services and those that are not on the bill were last looked at, with the metrics each took. */
  usageRead?: { at: number; metrics: number };
  probed?: { at: number; metrics: number };
  /** The same of how much the databases are used. */
  databasesRead?: { at: number; metrics: number };
  /** What the monitors watch, and what is wrong there (health.ts). */
  health?: Health;
  /** When every region that is switched on was last listed, which those were, and why they could not be told. */
  sweptAt?: number;
  sweptRegions: string[];
  sweepError?: string | null;
  /** Regions the company's organization keeps closed. They are left alone for a day after `at`. */
  closed: { at: number; regions: string[] };
  /** Where usage and activity could not be read. It stands until that region is read again. */
  unread: Record<"usage" | "activity", RegionFailure[]>;
  trail: Record<string, TrailPosition>;
  /** Of an organization of OpenAI: the models its people used so far, as services, and when its keys and its audit log were last read. */
  models?: string[];
  keysReadAt?: number;
  auditReadAt?: number;
  /** Requests this feature paid AWS for in a month. */
  paid: { month: string; costExplorer: number; metrics: number };
}
export const emptyState = (followedAt?: number): MonitorState => ({ followedAt, sources: {}, billedBy: {}, accountNames: {}, forecast: [], unitCosts: [], sweptRegions: [], closed: { at: 0, regions: [] }, unread: { usage: [], activity: [] }, trail: {}, paid: { month: "", costExplorer: 0, metrics: 0 } });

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

/** The last use of an account's kill switch (kill.ts): how many had access, what was taken away, and what is still there and why. One without an end was interrupted, unless it goes on right now. */
export interface KillRun { at: number; endedAt: number | null; total: number; gone: Array<{ name: string; detail: string }>; left: Array<{ name: string; error: string }>; /** Why it ended early. */ error: string | null }

/** The last runs of what is not a check, for one account. They are kept apart from the state, which a check that runs at the same time writes as a whole. */
export interface MonitorRuns {
  /** The last reading of what people and programs do. */
  watch?: SourceStatus;
  instant?: Instant;
  kill?: KillRun;
}
/** The same for the board. */
export interface BoardRuns {
  analysis?: SourceStatus;
  /** By the report's id. */
  reports: Record<string, SourceStatus>;
}

/** Whom the work on a board is done for: the person who saved it last. The other machines it was ever saved from tell their people of alerts too. */
export interface Owner { ownerAccountId: string | null; nodeIds: string[] }
/** One account on a board. `id` is what the board calls it; which account of AWS or OpenAI that is, only its credentials tell. */
export interface Monitor extends Owner { id: string; projectId: string; settings: AccountSettings; state: MonitorState; runs: MonitorRuns; /** When the board was saved. */ updatedAt: number }
export interface Board extends Owner { projectId: string; settings: AwsCostSettings; runs: BoardRuns; createdAt: number; updatedAt: number }

/** What is kept about one account. `watch` is one entry with what is usual there (watch.ts). */
export type AccountEntryKind = "change" | "event" | "anomaly" | "suspicion" | "watch";
/** What is kept about the board. `analysis` holds the answers to questions too. A report's list entry and its content are kept apart, since lists are read often. */
export type BoardEntryKind = "alert" | "analysis" | "report" | "report-data" | "dismissed";
export type EntryKind = AccountEntryKind | BoardEntryKind;
/** `scaled`: how much of each service comes and goes by itself, within its limits (scaling.ts). */
export interface Sample { at: number; hourly: number; services: Record<string, number>; scaled?: Record<string, number> }

export function ensureAwsCostSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS aws_cost_boards (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      owner_account_id TEXT, settings TEXT NOT NULL, runs TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS aws_cost_accounts (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES aws_cost_boards(project_id) ON DELETE CASCADE,
      state TEXT NOT NULL, runs TEXT NOT NULL, live TEXT
    );
    CREATE INDEX IF NOT EXISTS aws_cost_accounts_board ON aws_cost_accounts(project_id);
    CREATE TABLE IF NOT EXISTS aws_cost_days (
      account_id TEXT NOT NULL REFERENCES aws_cost_accounts(id) ON DELETE CASCADE,
      dimension TEXT NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL,
      unblended REAL NOT NULL, amortized REAL NOT NULL, quantity REAL NOT NULL, unit TEXT NOT NULL,
      PRIMARY KEY (account_id, dimension, day, name, detail)
    );
    CREATE TABLE IF NOT EXISTS aws_cost_rates (
      account_id TEXT NOT NULL REFERENCES aws_cost_accounts(id) ON DELETE CASCADE,
      at INTEGER NOT NULL, hourly REAL NOT NULL, services TEXT NOT NULL, assumed INTEGER NOT NULL,
      PRIMARY KEY (account_id, at)
    );
    CREATE TABLE IF NOT EXISTS aws_cost_account_entries (
      owner_id TEXT NOT NULL REFERENCES aws_cost_accounts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (owner_id, kind, id)
    );
    CREATE INDEX IF NOT EXISTS aws_cost_account_entries_recent ON aws_cost_account_entries(owner_id, kind, at);
    CREATE TABLE IF NOT EXISTS aws_cost_board_entries (
      owner_id TEXT NOT NULL REFERENCES aws_cost_boards(project_id) ON DELETE CASCADE,
      kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (owner_id, kind, id)
    );
    CREATE INDEX IF NOT EXISTS aws_cost_board_entries_recent ON aws_cost_board_entries(owner_id, kind, at);
    CREATE TABLE IF NOT EXISTS aws_prices (price_key TEXT PRIMARY KEY, usd REAL, read_at INTEGER NOT NULL);
  `);
  // Up to 2.415 it was not kept from which machines a board was saved.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('aws_cost_boards') WHERE name='node_ids'").get()) db.exec("ALTER TABLE aws_cost_boards ADD COLUMN node_ids TEXT NOT NULL DEFAULT '[]'");
  // An earlier version did not tell apart what scales by itself.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('aws_cost_rates') WHERE name='scaled'").get()) db.exec("ALTER TABLE aws_cost_rates ADD COLUMN scaled TEXT");
  moveFirstMonitors(db);
  together(db, () => recountJumps(db));
}

/** Runs all of it or nothing. */
function together(db: DatabaseSync, work: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try { work(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
}

const ABOUT_ONE_ACCOUNT = ["anomaly", "suspicion", "resource", "event"];

/** Up to 2.406 a project followed one AWS account, in tables with the project's id. Each becomes a board with that account on it. */
function moveFirstMonitors(db: DatabaseSync): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='aws_cost_monitors'").get()) return;
  together(db, () => {
    for (const row of db.prepare("SELECT * FROM aws_cost_monitors").all() as Array<Record<string, string | number | null>>) {
      const { credentials, regions, tag, accounts: members, schedule, live, billingHours: hours, security, ...board } = JSON.parse(row.settings as string), { watch, instant, ...runs } = JSON.parse(row.runs as string), id = randomUUID(), projectId = row.project_id;
      const account: Followed = { id, name: (JSON.parse(row.state as string) as MonitorState).account?.id ?? "AWS account", enabled: true, credentials, regions, tag, members, scanSeconds: null, schedule, live, usageMinutes: 5, bill: { enabled: true, hours }, security: { ...security, instant: Boolean(security.instant) } };
      const settings = { ...board, accounts: [account], rules: board.rules.map((rule: AlertRule) => ({ ...rule, accounts: [] })), reports: board.reports.map((plan: ReportPlan) => ({ ...plan, accounts: [] })) } as AwsCostSettings;
      db.prepare("INSERT INTO aws_cost_boards (project_id, owner_account_id, settings, runs, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(projectId, row.owner_account_id, JSON.stringify(settings), JSON.stringify(runs), row.created_at, row.updated_at);
      db.prepare("INSERT INTO aws_cost_accounts (id, project_id, state, runs, live) VALUES (?, ?, ?, ?, ?)").run(id, projectId, row.state, JSON.stringify({ watch, instant }), row.live);
      db.prepare("INSERT INTO aws_cost_days SELECT ?, dimension, day, name, detail, unblended, amortized, quantity, unit FROM aws_cost_daily WHERE project_id=?").run(id, projectId);
      db.prepare("INSERT INTO aws_cost_rates (account_id, at, hourly, services, assumed) SELECT ?, at, hourly, services, assumed FROM aws_cost_samples WHERE project_id=?").run(id, projectId);
      db.prepare("INSERT INTO aws_cost_board_entries SELECT project_id, kind, id, at, data FROM aws_cost_entries WHERE project_id=? AND kind IN ('alert', 'analysis', 'report', 'report-data')").run(projectId);
      db.prepare("INSERT INTO aws_cost_account_entries SELECT ?, kind, id, at, data FROM aws_cost_entries WHERE project_id=? AND kind IN ('change', 'event', 'anomaly', 'suspicion', 'watch')").run(id, projectId);
      // An alert about one account names it now, and has it in front of what it is about (rules.ts).
      db.prepare("UPDATE aws_cost_board_entries SET data=json_set(data, '$.account', ?, '$.subject', ? || '/' || json_extract(data, '$.subject')) WHERE owner_id=? AND kind='alert' AND json_extract(data, '$.ruleId') IN (SELECT value FROM json_each(?))")
        .run(id, id, projectId, JSON.stringify(settings.rules.filter((rule) => ABOUT_ONE_ACCOUNT.includes(rule.condition.kind)).map((rule) => rule.id)));
    }
    for (const table of ["aws_cost_entries", "aws_cost_samples", "aws_cost_daily", "aws_cost_monitors"]) db.exec(`DROP TABLE ${table}`);
  });
}

/** Up to 2.430 a jump of the cost an hour was unusual for what it would have cost in a day, and was kept with that. One that has really cost the limit stays, with what it cost and under a name as jumps have it now, and its alerts stay with it. The others were nothing unusual. */
function recountJumps(db: DatabaseSync): void {
  for (const { projectId, settings: { accounts, anomalies: { minUsdPerDay } } } of listBoards(db)) for (const { id: account } of accounts) {
    for (const jump of readEntries<Anomaly>(db, account, "anomaly", { limit: NO_LIMIT }).filter(({ id }) => id.startsWith("live|"))) {
      const until = jump.to ?? Date.now(), impact = costAbove(readSamples(db, account, jump.from, { until }), jump.service, jump.expected, jump.from, until), id = jump.id.replace("live", "jump");
      deleteEntry(db, account, "anomaly", jump.id);
      if (impact < minUsdPerDay) continue;
      putEntry(db, account, "anomaly", id, jump.from, { ...jump, id, impact });
      db.prepare("UPDATE aws_cost_board_entries SET data=json_set(data, '$.subject', ?) WHERE owner_id=? AND kind='alert' AND json_extract(data, '$.subject')=?").run(`${account}/${id}`, projectId, `${account}/${jump.id}`);
    }
  }
}

// ---- boards and the accounts on them ----

interface BoardRow { project_id: string; owner_account_id: string | null; node_ids: string; settings: string; runs: string; created_at: number; updated_at: number }
const BOARD_COLUMNS = "project_id, owner_account_id, node_ids, settings, runs, created_at, updated_at";
const boardFrom = (row: BoardRow): Board => ({ projectId: row.project_id, ownerAccountId: row.owner_account_id, nodeIds: JSON.parse(row.node_ids) as string[], settings: JSON.parse(row.settings) as AwsCostSettings, runs: JSON.parse(row.runs) as BoardRuns, createdAt: row.created_at, updatedAt: row.updated_at });

export function getBoard(db: DatabaseSync, projectId: string): Board | undefined {
  const row = db.prepare(`SELECT ${BOARD_COLUMNS} FROM aws_cost_boards WHERE project_id=?`).get(projectId) as unknown as BoardRow | undefined;
  return row && boardFrom(row);
}
export const listBoards = (db: DatabaseSync): Board[] => (db.prepare(`SELECT ${BOARD_COLUMNS} FROM aws_cost_boards ORDER BY created_at`).all() as unknown as BoardRow[]).map(boardFrom);

/** The accounts of a board, in the order the person has them. What the AI writes can take minutes, and an account that was taken off the board meanwhile is not there any more. */
export function monitorsOf(db: DatabaseSync, { projectId, ownerAccountId, nodeIds, settings, updatedAt }: Board): Monitor[] {
  const rows = new Map((db.prepare("SELECT id, state, runs FROM aws_cost_accounts WHERE project_id=?").all(projectId) as Array<{ id: string; state: string; runs: string }>).map((row) => [row.id, row]));
  return settings.accounts.flatMap((account) => {
    const row = rows.get(account.id);
    return row ? [{ id: account.id, projectId, ownerAccountId, nodeIds, updatedAt, settings: accountSettings(settings, account), state: JSON.parse(row.state) as MonitorState, runs: JSON.parse(row.runs) as MonitorRuns }] : [];
  });
}

export function getMonitor(db: DatabaseSync, id: string): Monitor | undefined {
  const row = db.prepare("SELECT project_id FROM aws_cost_accounts WHERE id=?").get(id) as { project_id: string } | undefined;
  return row && monitorsOf(db, getBoard(db, row.project_id)!).find((monitor) => monitor.id === id);
}

/** Saves a board. It runs as whoever saved it last: the credentials and channels in it were checked for that person. What was read of accounts that are not on it any more goes. */
export function saveBoard(db: DatabaseSync, projectId: string, { ownerAccountId, nodeIds }: Owner, settings: AwsCostSettings, now = Date.now()): void {
  together(db, () => {
    db.prepare(`INSERT INTO aws_cost_boards (${BOARD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET owner_account_id=excluded.owner_account_id, node_ids=excluded.node_ids, settings=excluded.settings, updated_at=excluded.updated_at`).run(projectId, ownerAccountId, JSON.stringify(nodeIds), JSON.stringify(settings), JSON.stringify({ reports: {} }), now, now);
    const ids = JSON.stringify(settings.accounts.map((account) => account.id));
    db.prepare("DELETE FROM aws_cost_accounts WHERE project_id=? AND id NOT IN (SELECT value FROM json_each(?))").run(projectId, ids);
    db.prepare("INSERT INTO aws_cost_accounts (id, project_id, state, runs) SELECT value, ?, ?, '{}' FROM json_each(?) WHERE value NOT IN (SELECT id FROM aws_cost_accounts WHERE project_id=?)").run(projectId, JSON.stringify(emptyState(now)), ids, projectId);
  });
}

export function removeBoard(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM aws_cost_boards WHERE project_id=?").run(projectId);
}

function changeRuns<T>(db: DatabaseSync, table: "aws_cost_boards" | "aws_cost_accounts", key: "project_id" | "id", id: string, change: (runs: T) => void): void {
  const row = db.prepare(`SELECT runs FROM ${table} WHERE ${key}=?`).get(id) as { runs: string } | undefined;
  if (!row) return;
  const runs = JSON.parse(row.runs) as T;
  change(runs);
  db.prepare(`UPDATE ${table} SET runs=? WHERE ${key}=?`).run(JSON.stringify(runs), id);
}
/** Records a run of the analysis or of a scheduled report. */
export const saveBoardRun = (db: DatabaseSync, projectId: string, change: (runs: BoardRuns) => void): void => changeRuns(db, "aws_cost_boards", "project_id", projectId, change);
/** Records how watching an account went. */
export const saveRun = (db: DatabaseSync, id: string, change: (runs: MonitorRuns) => void): void => changeRuns(db, "aws_cost_accounts", "id", id, change);

export function saveState(db: DatabaseSync, id: string, state: MonitorState): void {
  db.prepare("UPDATE aws_cost_accounts SET state=? WHERE id=?").run(JSON.stringify(state), id);
}

/** Drops every reading of an account. What is left of its state is where the next check begins. */
function dropReadings(db: DatabaseSync, id: string, state: MonitorState): void {
  for (const table of ["aws_cost_days", "aws_cost_rates"]) db.prepare(`DELETE FROM ${table} WHERE account_id=?`).run(id);
  db.prepare("UPDATE aws_cost_accounts SET state=?, live=NULL WHERE id=?").run(JSON.stringify(state), id);
}

/** Forgets what an account cost so far, for settings under which it is counted in another way. */
export function forgetCosts(db: DatabaseSync, id: string): void {
  const { followedAt, account, closed, trail, paid } = getMonitor(db, id)!.state;
  dropReadings(db, id, { ...emptyState(followedAt), account, closed, trail, paid });
}

/** Forgets everything that was read so far, for settings that now point at other costs (another account or tag). What was sent and written about them stays. */
export function forgetHistory(db: DatabaseSync, id: string, followedAt = getMonitor(db, id)!.state.followedAt): void {
  db.prepare("DELETE FROM aws_cost_account_entries WHERE owner_id=?").run(id);
  dropReadings(db, id, emptyState(followedAt));
}

// ---- what an account costs ----

export function readLive(db: DatabaseSync, id: string): LiveRate | null {
  const row = db.prepare("SELECT live FROM aws_cost_accounts WHERE id=?").get(id) as { live: string | null } | undefined;
  return row?.live ? JSON.parse(row.live) as LiveRate : null;
}

const MINUTE_MS = 60_000;

/** Keeps a reading: the whole of it as the latest, its totals as one point of the history. After an hour only the last one of a minute stays. */
export function saveLive(db: DatabaseSync, id: string, live: LiveRate): void {
  db.prepare("UPDATE aws_cost_accounts SET live=? WHERE id=?").run(JSON.stringify(live), id);
  db.prepare(`DELETE FROM aws_cost_rates AS one WHERE account_id=? AND assumed=0 AND at<? AND EXISTS (
    SELECT 1 FROM aws_cost_rates WHERE account_id=one.account_id AND assumed=0 AND at>one.at AND at/${MINUTE_MS}=one.at/${MINUTE_MS})`).run(id, live.at - HOUR_MS);
  saveSample(db, id, sampleOf(live));
}

/** `assumed`: nobody read then; it is what is known about that time (costs.ts). */
export function saveSample(db: DatabaseSync, id: string, { at, hourly, services, scaled = {} }: Sample, { assumed = false } = {}): void {
  db.prepare("INSERT OR REPLACE INTO aws_cost_rates (account_id, at, hourly, services, assumed, scaled) VALUES (?, ?, ?, ?, ?, ?)").run(id, at, hourly, JSON.stringify(services), Number(assumed), Object.keys(scaled).length ? JSON.stringify(scaled) : null);
}

interface RateRow { at: number; hourly: number; services: string; scaled: string | null }
const sampleFrom = ({ at, hourly, services, scaled }: RateRow): Sample => ({ at, hourly, services: JSON.parse(services) as Record<string, number>, ...(scaled ? { scaled: JSON.parse(scaled) as Record<string, number> } : {}) });

/** What an account cost an hour at a time: by the last reading until then, or by the first one after it. */
export function rateAt(db: DatabaseSync, id: string, at: number): Sample {
  const nearest = (side: string) => db.prepare(`SELECT at, hourly, services, scaled FROM aws_cost_rates WHERE account_id=? AND assumed=0 AND ${side} LIMIT 1`).get(id, at) as unknown as RateRow | undefined;
  return sampleFrom((nearest("at<=? ORDER BY at DESC") ?? nearest("at>? ORDER BY at"))!);
}

/** What was measured, and with `assumed` also what stands in for the hours nobody read. */
export function readSamples(db: DatabaseSync, id: string, from: number, { assumed = false, until = NO_LIMIT } = {}): Sample[] {
  return (db.prepare("SELECT at, hourly, services, scaled FROM aws_cost_rates WHERE account_id=? AND at>=? AND at<=? AND assumed<=? ORDER BY at").all(id, from, until, Number(assumed)) as unknown as RateRow[]).map(sampleFrom);
}

const ROWS_PER_INSERT = 200;

/** Adds rows to the days. What a row of the same name and detail had before is kept with `add`. */
function insertDays(db: DatabaseSync, id: string, rows: BilledRow[], add: boolean): void {
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    const part = rows.slice(at, at + ROWS_PER_INSERT);
    db.prepare(`INSERT INTO aws_cost_days (account_id, dimension, day, name, detail, unblended, amortized, quantity, unit) VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
      ${add ? "ON CONFLICT DO UPDATE SET unblended=unblended+excluded.unblended, amortized=amortized+excluded.amortized, quantity=quantity+excluded.quantity" : ""}`)
      .run(...part.flatMap((row) => [id, row.dimension, row.day, row.name, row.detail, row.unblended, row.amortized, row.quantity, row.unit]));
  }
}

/** Replaces the bill of some days with what AWS says about them now. It is kept under `dimension`: an account's own part of an organization's bill is not kept where the whole is. */
export function replaceBilled(db: DatabaseSync, id: string, dimension: string, from: string, to: string, rows: BilledRow[]): void {
  together(db, () => {
    db.prepare("DELETE FROM aws_cost_days WHERE account_id=? AND dimension=? AND day>=? AND day<?").run(id, dimension, from, to);
    insertDays(db, id, rows.map((row) => ({ ...row, dimension })), false);
  });
}

/** Adds what was calculated for the time since the last reading (calculated.ts). */
export const addCalculated = (db: DatabaseSync, id: string, rows: BilledRow[]): void => together(db, () => insertDays(db, id, rows, true));

export function readBilled(db: DatabaseSync, id: string, dimension: string, from: string, to: string): BilledRow[] {
  return db.prepare("SELECT dimension, day, name, detail, unblended, amortized, quantity, unit FROM aws_cost_days WHERE account_id=? AND dimension=? AND day>=? AND day<? ORDER BY day, name, detail")
    .all(id, dimension, from, to) as unknown as BilledRow[];
}

/** The same bill without the second level: what each name cost a day. */
export function readBilledTotals(db: DatabaseSync, id: string, dimension: string, from: string, to: string): BilledRow[] {
  return (db.prepare("SELECT day, name, SUM(unblended) AS unblended, SUM(amortized) AS amortized FROM aws_cost_days WHERE account_id=? AND dimension=? AND day>=? AND day<? GROUP BY day, name ORDER BY day, name")
    .all(id, dimension, from, to) as unknown as Array<Pick<BilledRow, "day" | "name" | "unblended" | "amortized">>).map((row) => ({ dimension, detail: "", quantity: 0, unit: "", ...row }));
}

/** The first day each name was used or cost anything, as far back as the bill was read. What only this feature's own CloudWatch requests cost does not count. */
export function firstBilledDays(db: DatabaseSync, id: string, dimension: string): Array<{ name: string; day: string }> {
  return db.prepare("SELECT name, MIN(day) AS day FROM aws_cost_days WHERE account_id=? AND dimension=? AND (quantity>0 OR unblended>0) AND detail NOT LIKE '%GMD-Metrics' GROUP BY name ORDER BY name")
    .all(id, dimension) as unknown as Array<{ name: string; day: string }>;
}

// ---- what is told about it ----

/** Where the entries of a kind are, and whose they are: an account's by its id, a board's by its project. */
const placeOf = (kind: EntryKind): { table: string; owners: string } => /^(alert|analysis|report|dismissed)/.test(kind) ? { table: "aws_cost_board_entries", owners: "aws_cost_boards WHERE project_id" } : { table: "aws_cost_account_entries", owners: "aws_cost_accounts WHERE id" };

/** Keeps an entry. An analysis or a report that is finished after the costs were removed is not kept. */
export function putEntry(db: DatabaseSync, owner: string, kind: EntryKind, id: string, at: number, data: object): void {
  const { table, owners } = placeOf(kind);
  if (!db.prepare(`SELECT 1 FROM ${owners}=?`).get(owner)) return;
  db.prepare(`INSERT OR REPLACE INTO ${table} (owner_id, kind, id, at, data) VALUES (?, ?, ?, ?, ?)`).run(owner, kind, id, at, JSON.stringify(data));
}

/** For readings that must not leave any out. */
export const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** The newest entries of a kind first. */
export function readEntries<T>(db: DatabaseSync, owner: string, kind: EntryKind, { since = 0, before = Number.MAX_SAFE_INTEGER, limit = 1000 } = {}): T[] {
  return (db.prepare(`SELECT data FROM ${placeOf(kind).table} WHERE owner_id=? AND kind=? AND at>=? AND at<? ORDER BY at DESC LIMIT ?`).all(owner, kind, since, before, limit) as Array<{ data: string }>)
    .map((row) => JSON.parse(row.data) as T);
}

export function readEntry<T>(db: DatabaseSync, owner: string, kind: EntryKind, id: string): T | undefined {
  const row = db.prepare(`SELECT data FROM ${placeOf(kind).table} WHERE owner_id=? AND kind=? AND id=?`).get(owner, kind, id) as { data: string } | undefined;
  return row && JSON.parse(row.data) as T;
}

export function deleteEntry(db: DatabaseSync, owner: string, kind: EntryKind, id: string): boolean {
  return db.prepare(`DELETE FROM ${placeOf(kind).table} WHERE owner_id=? AND kind=? AND id=?`).run(owner, kind, id).changes > 0;
}

/** Drops all but the newest entries of a kind. */
export function keepNewest(db: DatabaseSync, owner: string, kind: EntryKind, count: number): void {
  const { table } = placeOf(kind), oldest = db.prepare(`SELECT at FROM ${table} WHERE owner_id=? AND kind=? ORDER BY at DESC LIMIT 1 OFFSET ?`).get(owner, kind, count - 1) as { at: number } | undefined;
  if (oldest) db.prepare(`DELETE FROM ${table} WHERE owner_id=? AND kind=? AND at<?`).run(owner, kind, oldest.at);
}

export const latestAnalysis = (db: DatabaseSync, projectId: string): Analysis | undefined => readEntries<Analysis | { reason: "question" }>(db, projectId, "analysis", { limit: 50 }).find((item): item is Analysis => item.reason !== "question");

export function readPrice(db: DatabaseSync, key: string): { usd: number | null; readAt: number } | undefined {
  const row = db.prepare("SELECT usd, read_at FROM aws_prices WHERE price_key=?").get(key) as { usd: number | null; read_at: number } | undefined;
  return row && { usd: row.usd, readAt: row.read_at };
}

/** The prices whose keys begin alike and that were read since a time, by the rest of their keys. */
export function readPrices(db: DatabaseSync, key: string, since: number): Record<string, number> {
  const rows = db.prepare("SELECT substr(price_key, ?) AS name, usd FROM aws_prices WHERE substr(price_key, 1, ?)=? AND read_at>=?").all(key.length + 1, key.length, key, since) as Array<{ name: string; usd: number }>;
  return Object.fromEntries(rows.map(({ name, usd }) => [name, usd]));
}

export function savePrice(db: DatabaseSync, key: string, usd: number | null, now: number): void {
  db.prepare("INSERT OR REPLACE INTO aws_prices (price_key, usd, read_at) VALUES (?, ?, ?)").run(key, usd, now);
}

const KEEP_DAYS: Record<EntryKind, number> = { change: 120, event: 120, anomaly: 400, suspicion: 400, watch: 120, alert: 400, analysis: 120, report: 400, "report-data": 400, dismissed: 400 };

/** What some readings of one hour have on average. */
function averaged(at: number, samples: Sample[]): Sample {
  const each = (parts: Array<Record<string, number>>): Record<string, number> => {
    const totals: Record<string, number> = {};
    for (const [name, hourly] of parts.flatMap((part) => Object.entries(part))) totals[name] = (totals[name] ?? 0) + hourly / samples.length;
    return totals;
  };
  return { at, hourly: samples.reduce((total, sample) => total + sample.hourly, 0) / samples.length, services: each(samples.map(({ services }) => services)), scaled: each(samples.map(({ scaled = {} }) => scaled)) };
}

/** Thins readings older than two days to one an hour, and drops what is past keeping. */
export function tidyHistory(db: DatabaseSync, { id, projectId }: Pick<Monitor, "id" | "projectId">, now: number): void {
  const hours = new Map<number, Sample[]>();
  for (const sample of readSamples(db, id, now - 10 * DAY_MS)) if (sample.at < now - 2 * DAY_MS) {
    const hour = Math.floor(sample.at / HOUR_MS) * HOUR_MS;
    hours.set(hour, [...(hours.get(hour) ?? []), sample]);
  }
  for (const [hour, samples] of hours) {
    if (samples.length < 2) continue;
    db.prepare("DELETE FROM aws_cost_rates WHERE account_id=? AND assumed=0 AND at>=? AND at<?").run(id, hour, hour + HOUR_MS);
    saveSample(db, id, averaged(hour, samples));
  }
  // The bill of these days is complete by then.
  db.prepare("DELETE FROM aws_cost_rates WHERE account_id=? AND assumed=1 AND at<?").run(id, now - 5 * DAY_MS);
  db.prepare("DELETE FROM aws_cost_rates WHERE account_id=? AND at<?").run(id, now - 120 * DAY_MS);
  for (const [kind, days] of Object.entries(KEEP_DAYS)) for (const owner of [id, projectId]) db.prepare(`DELETE FROM ${placeOf(kind as EntryKind).table} WHERE owner_id=? AND kind=? AND at<?`).run(owner, kind, now - days * DAY_MS);
  db.prepare("DELETE FROM aws_cost_days WHERE account_id=? AND day<?").run(id, new Date(now - 800 * DAY_MS).toISOString().slice(0, 10));
}
