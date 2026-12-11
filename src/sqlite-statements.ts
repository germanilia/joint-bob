import { DatabaseSync, StatementSync } from "node:sqlite";

/**
 * Keeps each connection's compiled statements.
 *
 * Queries in this codebase call `db.prepare` where they run, so SQLite parsed and planned
 * the same text again on every call: on a busy node that was a seventh of all CPU time.
 * Importing this module makes `prepare` return the statement it compiled earlier for the
 * same text on the same connection.
 *
 * Sharing is safe for `get`, `all` and `run`, which finish and reset the statement before
 * they return. `iterate` keeps its statement open between rows, so it compiles its own.
 * SQLite recompiles a kept statement by itself when the schema changes under it.
 *
 * A connection keeps at most MAX_STATEMENTS and drops the one used longest ago. Each use is
 * numbered, and the lowest number is looked for only when a statement has to go. Moving the
 * statement to the end of the map on every use instead cost up to 0.6 microseconds a call
 * once a connection held a couple of hundred statements, tens of thousands of times a second.
 */
const MAX_STATEMENTS = 256;
interface Kept { statement: StatementSync; used: number }
const statements = new WeakMap<DatabaseSync, { kept: Map<string, Kept>; uses: number }>();
const origins = new WeakMap<StatementSync, { db: DatabaseSync; sql: string }>();
const prepare = DatabaseSync.prototype.prepare;
const close = DatabaseSync.prototype.close;
const iterate = StatementSync.prototype.iterate;

function usedLongestAgo(kept: Map<string, Kept>): string {
  let oldest = "", used = Infinity;
  for (const [sql, entry] of kept) if (entry.used < used) { oldest = sql; used = entry.used; }
  return oldest;
}

DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string): StatementSync {
  if (typeof sql !== "string") return prepare.call(this, sql);
  let own = statements.get(this);
  if (!own) statements.set(this, own = { kept: new Map(), uses: 0 });
  let entry = own.kept.get(sql);
  if (!entry) {
    const statement = prepare.call(this, sql);
    origins.set(statement, { db: this, sql });
    if (own.kept.size >= MAX_STATEMENTS) own.kept.delete(usedLongestAgo(own.kept));
    own.kept.set(sql, entry = { statement, used: 0 });
  }
  entry.used = ++own.uses;
  return entry.statement;
};

StatementSync.prototype.iterate = function (this: StatementSync, ...parameters: unknown[]) {
  if (watcher !== undefined) tell(this);
  const origin = origins.get(this);
  return Reflect.apply(iterate, origin ? prepare.call(origin.db, origin.sql) : this, parameters);
} as StatementSync["iterate"];

/**
 * Told of every statement that runs while it is set: its connection (undefined when the
 * statement was compiled some other way) and its text. sqlite-generation.ts sets it while it
 * works out an answer it may keep, to learn which tables that answer was read from. Unset, a
 * run costs one comparison more.
 */
type StatementWatcher = (db: DatabaseSync | undefined, sql: string | undefined) => void;
let watcher: StatementWatcher | undefined;
/** Sets the watcher, or none, and returns the one it replaces. */
export function watchStatements(next: StatementWatcher | undefined): StatementWatcher | undefined {
  const previous = watcher;
  watcher = next;
  return previous;
}
function tell(statement: StatementSync): void {
  const origin = origins.get(statement);
  let sql = origin?.sql;
  if (sql === undefined) { try { sql = statement.sourceSQL; } catch { /* finalized: the run fails on its own */ } }
  watcher?.(origin?.db, sql);
}

/**
 * Told of every get, all, run or exec that took `slowMs` or more, with its text (the server's performance log sets
 * it, slow-queries.ts names the statement). It is timed here, on the statements themselves: 2.368.4 timed them by
 * handing callers a wrapper around the database instead, and the wrapper was not the connection the statements
 * reported, so every answer sqlite-generation.ts keeps until its tables change was worked out again on each call.
 * Unset, a run costs one comparison more.
 */
type SlowWatcher = (sql: string, durationMs: number) => void;
let slowWatcher: SlowWatcher | undefined;
let slowMs = Infinity;
/** Sets the slow-statement watcher, or none. */
export function watchSlowStatements(next: SlowWatcher | undefined, thresholdMs: number): void {
  slowWatcher = next;
  slowMs = next ? thresholdMs : Infinity;
}
function sqlOf(statement: StatementSync): string {
  const origin = origins.get(statement);
  if (origin) return origin.sql;
  try { return statement.sourceSQL; } catch { return ""; }
}
function timed(method: (...parameters: unknown[]) => unknown, statement: StatementSync, parameters: unknown[]): unknown {
  if (slowWatcher === undefined) return Reflect.apply(method, statement, parameters);
  const started = performance.now();
  try { return Reflect.apply(method, statement, parameters); } finally {
    const durationMs = performance.now() - started;
    if (durationMs >= slowMs) slowWatcher?.(sqlOf(statement), durationMs);
  }
}

const get = StatementSync.prototype.get, all = StatementSync.prototype.all, run = StatementSync.prototype.run;
StatementSync.prototype.get = function (this: StatementSync, ...parameters: unknown[]) {
  if (watcher !== undefined) tell(this);
  return timed(get as (...parameters: unknown[]) => unknown, this, parameters);
} as StatementSync["get"];
StatementSync.prototype.all = function (this: StatementSync, ...parameters: unknown[]) {
  if (watcher !== undefined) tell(this);
  return timed(all as (...parameters: unknown[]) => unknown, this, parameters);
} as StatementSync["all"];
StatementSync.prototype.run = function (this: StatementSync, ...parameters: unknown[]) {
  if (watcher !== undefined) tell(this);
  return timed(run as (...parameters: unknown[]) => unknown, this, parameters);
} as StatementSync["run"];

/** Compiles `sql` apart from the statements callers share, unseen by anyone counting `prepare`: for bookkeeping that is not the caller's query. */
export function compileApart(db: DatabaseSync, sql: string): StatementSync {
  return prepare.call(db, sql);
}
/** Runs a statement compiled apart, unseen by the watcher and by anyone counting runs. */
export function allApart(statement: StatementSync): unknown[] {
  return Reflect.apply(all, statement, []) as unknown[];
}
export function getApart(statement: StatementSync): unknown {
  return Reflect.apply(get, statement, []);
}

// Closing finalizes every statement of the connection; a reopened one must compile afresh.
DatabaseSync.prototype.close = function (this: DatabaseSync): void {
  statements.delete(this);
  ensured.delete(this);
  close.call(this);
};

/**
 * Runs a "make sure these tables exist" script once per connection and schema.
 *
 * Some fifty helpers run `CREATE TABLE IF NOT EXISTS …` each time they are called, many of
 * them on every request, so SQLite parsed the same scripts thousands of times a minute to
 * learn again that nothing was missing. A script made only of `CREATE TABLE` and
 * `CREATE INDEX` statements with `IF NOT EXISTS` changes nothing unless the schema changed
 * since it last ran, and SQLite counts schema changes (`PRAGMA schema_version`, which any
 * connection's change advances). Such a script is skipped while that count stands still.
 *
 * Inside a transaction it always runs and is not remembered: a rollback can return the count
 * to a value seen before with the tables gone. Any other script runs as it always did.
 *
 * The count is asked from SQLite on every such call, because another process can change the
 * schema at any moment and nothing cheaper says so. That question is nearly all a skipped
 * script costs (about 1.4 of 1.6 microseconds), so its statement is compiled once per
 * connection and kept here, apart from the statements callers share. A caller that runs its
 * script once per connection (a WeakSet) does not come here at all.
 */
const exec = DatabaseSync.prototype.exec;
const ONLY_ENSURES = /^CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)\s+IF\s+NOT\s+EXISTS\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:\(|ON\b)/i;
const ensuring = new Map<string, boolean>();
const ensured = new WeakMap<DatabaseSync, { ran: Map<string, number>; version: StatementSync }>();

function schemaVersion(version: StatementSync): number {
  return Number((version.get() as { schema_version: number | bigint }).schema_version);
}

function onlyEnsures(sql: string): boolean {
  let known = ensuring.get(sql);
  if (known === undefined) {
    const parts = sql.split(";").map((part) => part.trim()).filter(Boolean);
    known = parts.length > 0 && parts.every((part) => ONLY_ENSURES.test(part));
    if (ensuring.size >= 1024) ensuring.clear();
    ensuring.set(sql, known);
  }
  return known;
}

function timedExec(db: DatabaseSync, sql: string): void {
  if (slowWatcher === undefined) { exec.call(db, sql); return; }
  const started = performance.now();
  try { exec.call(db, sql); } finally {
    const durationMs = performance.now() - started;
    if (durationMs >= slowMs) slowWatcher?.(typeof sql === "string" ? sql : "", durationMs);
  }
}

DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string): void {
  if (typeof sql !== "string" || this.isTransaction !== false || !onlyEnsures(sql)) { timedExec(this, sql); return; }
  let own = ensured.get(this);
  if (!own) {
    ensured.set(this, own = { ran: new Map(), version: prepare.call(this, "PRAGMA schema_version") });
    // A watcher is told whose statement it is, like any other.
    origins.set(own.version, { db: this, sql: "PRAGMA schema_version" });
  }
  const seen = own.ran.get(sql);
  if (seen !== undefined && seen === schemaVersion(own.version)) { scripts.skipped++; return; }
  scripts.ran++;
  timedExec(this, sql);
  own.ran.set(sql, schemaVersion(own.version));
};

/** Runs `sql` as written, unseen by anyone counting `exec`: for bookkeeping that is not the caller's. */
export function execApart(db: DatabaseSync, sql: string): void {
  exec.call(db, sql);
}

const scripts = { ran: 0, skipped: 0 };
/** How many such scripts were run and how many were skipped, since this process started. */
export function ensureScriptCounts(): { ran: number; skipped: number } { return { ...scripts }; }

/**
 * Runs `write` without making its commit wait for the disk.
 *
 * Connections run with synchronous=FULL, so every commit waits for the disk to confirm the
 * write, and node:sqlite waits on the event loop: about 18 ms per commit on the homeserver,
 * where the replay nonce of every signed peer request alone took a tenth of the server's time.
 * In WAL mode synchronous=NORMAL never corrupts the database; a power cut or OS crash can only
 * lose the last commits, and the next FULL commit makes them durable too. So this is only for
 * rows that are cheap to lose: rewritten within seconds, or a cache that is fetched again.
 * Inside a transaction the caller's commit decides, so `write` runs unchanged.
 */
export function withoutDiskFlush<T>(db: DatabaseSync, write: () => T): T {
  if (db.isTransaction) return write();
  const level = Number((db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous);
  if (level <= 1) return write();
  db.prepare("PRAGMA synchronous = NORMAL").run();
  try { return write(); }
  finally { db.prepare(`PRAGMA synchronous = ${level}`).run(); }
}
