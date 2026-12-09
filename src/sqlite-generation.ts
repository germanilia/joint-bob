import { DatabaseSync, type StatementSync } from "node:sqlite";
import { allApart, compileApart, execApart, getApart, watchStatements } from "./sqlite-statements.js";

/* Answers that are read far more often than they change (a project's row, who may see it, a setting)
   are kept until a table they were read from changes.

   Which tables an answer was read from is not declared by its caller; it is seen. While the answer
   is worked out, every statement that runs is noted (sqlite-statements.ts tells of each), and
   SQLite's own plan of each statement (EXPLAIN) names the tables and indexes it opens. So nobody
   keeps a list of tables that could fall behind the code: an answer depends on exactly what it read.

   That a table changed is counted by SQLite itself: each table an answer was read from gets three
   triggers that add one to its row in write_generations on every insert, update and delete, made
   the first time such an answer is kept. A trigger runs inside the write, on any connection and in
   any process, and a rollback takes its count back with the write. An answer is served while every
   table it read has the count it had when the answer was worked out, and the schema is unchanged.

   Before, any write to the database ended every answer. A busy node writes several times a second
   to tables no answer reads (request nonces, leases, peer activity), so on the homeserver the
   sharing lookups were worked out again about a hundred thousand queries a minute.

   Whether anything changed at all is still told first by SQLite's counters: total_changes (this
   connection's writes), PRAGMA data_version (other connections' commits) and PRAGMA schema_version.
   While they stand still nothing is compared; once they move, the table counts are read once and
   each answer compares its own tables when it is next asked. The counts are read before anything
   an answer reads, so a write that lands in between makes the answer look changed, never unchanged.

   Several connections to one database file share its counts. An answer read partly through another
   connection to the same file (the settings module has its own) is followed by the tables of both,
   unless that connection had a transaction open, whose rows this one cannot see and which may be
   rolled back: then the answer is not kept.

   An answer whose reads cannot all be placed in tables of its database file (another file's
   statements, a virtual table, a pragma that is not about the schema, a table its triggers cannot
   be made on) is kept as before: until the next write of any kind. So is every answer on a
   database other than SQLite's own (the PostgreSQL adapter), which gives the counters but no plan.

   Nothing is kept while the connection is inside a transaction: what a transaction reads may be
   rolled back, and a rollback moves total_changes forward, not back, so neither the counts nor the
   plan read inside one are kept for later.

   An answer worked out while another one is uses the outer one's reading of the counters when it is
   on the same connection, and the outer answer takes over the tables, the time span and the fate of
   the inner one: built on an answer that is not kept, it is not kept either.

   A database that cannot give the counters (a closed one) keeps nothing: every call computes. */

/** The table of counts, and the names its triggers start with. */
const COUNTERS = "write_generations";
const TRIGGER = "write_generation:";
const OPERATIONS = ["insert", "update", "delete"] as const;
/** Answers kept per connection before all of them go: bounds memory on a node with many projects and peers. */
const MAX_ENTRIES = 40_000;
/** Statements whose tables are remembered per connection and schema. */
const MAX_EXPLAINED = 4_096;
/** A busy database: the triggers are tried again after this long; meanwhile answers are kept until any write. */
const RETRY_BUSY_MS = 2_000;
const RETRY_FAILED_MS = 60_000;
/** Table-valued functions that read their arguments or the schema, never rows. */
const SCHEMA_FUNCTIONS = /\b(?:json_each|json_tree|pragma_(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|schema_version))\b/gi;
const SCHEMA_PRAGMA = /^\s*PRAGMA\s+(?:\w+\.)?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|schema_version)\b/i;
/** SQL functions whose answer is the connection's state, not a table's. */
const STATE_FUNCTIONS = /\b(?:changes|total_changes|last_insert_rowid)\s*\(/i;
/** OP_Open*'s P5 flag for a P2 that names a register, not a root page. */
const P2_IS_REGISTER = 0x10;
const SCHEMA_ROWS = "SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master";

interface View { stamp: string; schema: number; counts: ReadonlyMap<string, number> | undefined }
interface Plan {
  schema: number;
  /** The root page of every table and index, and the table it belongs to. */
  pages: ReadonlyMap<number, string>;
  /** Tables whose three triggers are in place. */
  watched: ReadonlySet<string>;
  virtualTables: readonly string[];
  counts: StatementSync | undefined;
  /** Statement → the tables it opens; null when they cannot all be told. */
  explained: Map<string, readonly string[] | null>;
}
interface Basis {
  /** Each table it was read from and its count then; undefined: kept only until the next write of any kind. */
  tables: ReadonlyArray<readonly [string, number]> | undefined;
  schema: number;
  /** The reading of the counters it was last found true at. */
  checked: string;
}
interface Entry extends Basis { value: unknown; from: number; until: number }
interface Connection {
  native: boolean;
  /** The database file, when this is SQLite's own connection to one: connections to one file share its counts. */
  file: string | null;
  changes: StatementSync; version: StatementSync; schemaVersion: StatementSync;
  view: View | undefined;
  plan: Plan | undefined;
  entries: Map<string, Entry>;
  /** False once the triggers could not be made for a reason that does not pass (a read-only connection). */
  installable: boolean;
  retryAt: number;
  /** Schema versions that differ from an earlier one only by triggers this module made, and that earlier one: shared by the file's connections. */
  sameSchema: Map<number, number>;
}
/** An answer being worked out: its connection, the reading of the counters it rests on, what it read, and the span of time it holds for. */
interface Reading {
  db: DatabaseSync; connection: Connection; view: View;
  statements: Set<string>;
  /** Statements run through other connections to the same file. */
  elsewhere: Map<DatabaseSync, Set<string>>;
  tables: Set<string>;
  unscoped: boolean;
  from: number; until: number;
  /** Answers asked for beneath it that read tables with no triggers yet: kept once the outermost answer has made them. */
  pending: Pending[];
}
interface Pending { connection: Connection; key: string; value: unknown; tables: readonly string[]; from: number; until: number }

const connections = new WeakMap<DatabaseSync, Connection | null>();
const sameSchemaByFile = new Map<string, Map<number, number>>();
let reading: Reading | undefined;
/** Above zero while this module reads SQLite's counters, which are not part of any answer. */
let internal = 0;
const tally = { served: 0, computed: 0, keptByTables: 0, keptUntilAnyWrite: 0, notKept: 0, tablesWatched: 0 };

function connectionOf(db: DatabaseSync): Connection | null {
  const held = connections.get(db);
  if (held !== undefined) return held;
  let made: Connection | null;
  try {
    // Without it a transaction cannot be told from none, and an answer read inside one that rolls back would be kept.
    if (typeof (db as { isTransaction?: unknown }).isTransaction !== "boolean") throw new Error("This runtime does not say whether a transaction is open");
    // The PostgreSQL adapter gives the counters through its own prepare, and no plan.
    const native = db instanceof DatabaseSync;
    const compile = (sql: string): StatementSync => native ? compileApart(db, sql) : (db as { prepare(sql: string): StatementSync }).prepare(sql);
    let file: string | null = null;
    if (native) { try { const location = db.location(); if (typeof location === "string" && location !== "") file = location; } catch { /* closed */ } }
    let sameSchema = file === null ? undefined : sameSchemaByFile.get(file);
    if (!sameSchema) { sameSchema = new Map(); if (file !== null) sameSchemaByFile.set(file, sameSchema); }
    made = {
      sameSchema, native, file, changes: compile("SELECT total_changes() AS c"), version: compile("PRAGMA data_version"), schemaVersion: compile("PRAGMA schema_version"),
      view: undefined, plan: undefined, entries: new Map(), installable: native, retryAt: 0,
    };
    // Asked once now: a backend without them fails here and is never asked again.
    if (stampOf(made) === undefined) made = null;
  } catch { made = null; }
  connections.set(db, made);
  return made;
}

const sameFile = (left: Connection, right: Connection): boolean => left === right || (left.file !== null && left.file === right.file);
/**
 * Whether two schema versions have the same tables. Making triggers moves SQLite's schema counter
 * but changes no table, so an answer kept before holds after. A change by anyone else counts.
 */
const sameTables = (connection: Connection, left: number, right: number): boolean =>
  left === right || (connection.sameSchema.get(left) ?? left) === (connection.sameSchema.get(right) ?? right);

/** The connection's write stamp, or undefined when it cannot be read (closed database, another backend). */
function stampOf(connection: Connection): { stamp: string; schema: number } | undefined {
  internal++;
  try {
    const changes = (connection.changes.get() as { c: number | bigint }).c;
    const version = (connection.version.get() as { data_version: number | bigint }).data_version;
    const schema = (connection.schemaVersion.get() as { schema_version: number | bigint }).schema_version;
    if (changes === undefined || version === undefined || schema === undefined) return undefined;
    return { stamp: `${changes}:${version}:${schema}`, schema: Number(schema) };
  } catch { return undefined; } finally { internal--; }
}
const schemaNow = (connection: Connection): number => Number((getApart(connection.schemaVersion) as { schema_version: number | bigint }).schema_version);

function viewOf(db: DatabaseSync, connection: Connection): View | undefined {
  const now = stampOf(connection);
  if (!now) return undefined;
  const held = connection.view;
  if (held?.stamp === now.stamp) return held;
  const view: View = { stamp: now.stamp, schema: now.schema, counts: undefined };
  // A rollback leaves the stamp where the transaction's writes put it: what was read under it inside one is not reused.
  if (db.isTransaction === false) connection.view = view;
  return view;
}

interface SchemaRow { type: string; name: string; tbl_name: string; rootpage: number | bigint | null; sql: string | null }
const schemaRows = (db: DatabaseSync): SchemaRow[] => allApart(compileApart(db, SCHEMA_ROWS)) as SchemaRow[];

/** Tables that have all three triggers, each on the table its name says. */
function watchedIn(rows: readonly SchemaRow[]): Set<string> {
  const watched = new Set<string>();
  if (!rows.some((row) => row.type === "table" && row.name === COUNTERS)) return watched;
  const triggers = new Map<string, string>();
  for (const row of rows) if (row.type === "trigger" && row.name.startsWith(TRIGGER)) triggers.set(row.name, row.tbl_name);
  for (const row of rows) {
    if (row.type === "table" && OPERATIONS.every((operation) => triggers.get(`${TRIGGER}${row.name}:${operation}`) === row.name)) watched.add(row.name);
  }
  return watched;
}

/** What the schema says, for the schema `schema`; undefined when the schema is another by now or cannot be read. */
function planOf(db: DatabaseSync, connection: Connection, schema: number): Plan | undefined {
  if (connection.plan?.schema === schema) return connection.plan;
  if (!connection.native) return undefined;
  try {
    if (schemaNow(connection) !== schema) return undefined;
    const rows = schemaRows(db);
    if (schemaNow(connection) !== schema) return undefined;
    const pages = new Map<number, string>();
    for (const row of rows) if (Number(row.rootpage ?? 0) > 0) pages.set(Number(row.rootpage), row.tbl_name);
    const plan: Plan = {
      schema, pages, watched: watchedIn(rows),
      virtualTables: rows.filter((row) => row.type === "table" && /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql ?? "")).map((row) => row.name),
      counts: rows.some((row) => row.type === "table" && row.name === COUNTERS) ? compileApart(db, `SELECT name, generation FROM ${COUNTERS}`) : undefined,
      explained: connection.plan && sameTables(connection, connection.plan.schema, schema) ? connection.plan.explained : new Map(),
    };
    // A rollback can put the schema counter back with other tables: a plan read inside a transaction is not kept.
    if (db.isTransaction === false) connection.plan = plan;
    return plan;
  } catch { return undefined; }
}

function readCounts(statement: StatementSync): Map<string, number> {
  return new Map((allApart(statement) as Array<{ name: string; generation: number | bigint }>).map((row) => [row.name, Number(row.generation)]));
}

/** Each watched table's count at `view`, read once per view; undefined when they cannot be read. */
function countsOf(db: DatabaseSync, connection: Connection, view: View): ReadonlyMap<string, number> | undefined {
  if (view.counts) return view.counts;
  const plan = planOf(db, connection, view.schema);
  if (!plan) return undefined;
  try { view.counts = plan.counts ? readCounts(plan.counts) : new Map(); }
  catch { return undefined; }
  return view.counts;
}

/** The tables `sql` opens, or null when they cannot all be told. */
function tablesRead(db: DatabaseSync, plan: Plan, sql: string): readonly string[] | null {
  const known = plan.explained.get(sql);
  if (known !== undefined) return known;
  let found: readonly string[] | null = null;
  if ((!/^\s*PRAGMA\b/i.test(sql) || SCHEMA_PRAGMA.test(sql)) && !STATE_FUNCTIONS.test(sql)) {
    try {
      const steps = allApart(compileApart(db, `EXPLAIN ${sql}`)) as Array<{ opcode: string; p2: number | bigint; p3: number | bigint; p5: number | bigint }>;
      const tables = new Set<string>();
      let virtual = 0, placed = true;
      for (const step of steps) {
        if (step.opcode === "OpenRead" || step.opcode === "OpenWrite" || step.opcode === "ReopenIdx") {
          // Another database (temp, attached), or a root page held in a register: not placed.
          if (Number(step.p3) !== 0 || (Number(step.p5) & P2_IS_REGISTER) !== 0) { placed = false; break; }
          const page = Number(step.p2);
          // sqlite_master: the schema counter answers for it.
          if (page === 1) continue;
          const table = plan.pages.get(page);
          if (table === undefined || table.startsWith("sqlite_") || table === COUNTERS) { placed = false; break; }
          tables.add(table);
        } else if (step.opcode === "VOpen") virtual++;
      }
      if (placed && virtual > 0) {
        const named = sql.match(SCHEMA_FUNCTIONS)?.length ?? 0;
        const mentions = (name: string): boolean => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(sql);
        if (named < virtual || plan.virtualTables.some(mentions)) placed = false;
      }
      if (placed) found = [...tables];
    } catch { found = null; }
  }
  if (db.isTransaction === false) {
    if (plan.explained.size >= MAX_EXPLAINED) plan.explained.clear();
    plan.explained.set(sql, found);
  }
  return found;
}

/**
 * Places what `mine` ran in tables: adds them to `mine.tables`, and marks it unscoped when a
 * statement cannot be placed. The tables that were placed count even then: they are given their
 * triggers, so the answers read from them alone are kept the next time.
 */
function place(mine: Reading): void {
  const placeIn = (db: DatabaseSync, connection: Connection | null, statements: Iterable<string>): void => {
    const plan = connection ? planOf(db, connection, mine.view.schema) : undefined;
    if (!plan) { mine.unscoped = true; return; }
    for (const sql of statements) {
      const read = tablesRead(db, plan, sql);
      if (read === null) mine.unscoped = true;
      else for (const table of read) mine.tables.add(table);
    }
  };
  if (mine.statements.size) placeIn(mine.db, mine.connection, mine.statements);
  for (const [db, statements] of mine.elsewhere) placeIn(db, connectionOf(db), statements);
}

function note(db: DatabaseSync | undefined, sql: string | undefined): void {
  const current = reading;
  if (current === undefined || internal > 0) return;
  if (db === undefined || sql === undefined) { current.unscoped = true; return; }
  if (db === current.db) { current.statements.add(sql); return; }
  const other = connectionOf(db);
  if (!other || !sameFile(current.connection, other)) { current.unscoped = true; return; }
  // Another connection's open transaction shows rows this one cannot see, which may be rolled back.
  if (db.isTransaction !== false) { current.until = -Infinity; return; }
  let statements = current.elsewhere.get(db);
  if (!statements) current.elsewhere.set(db, statements = new Set());
  statements.add(sql);
}

function narrow(target: Reading, from: number, until: number): void {
  if (from > target.from) target.from = from;
  if (until < target.until) target.until = until;
}

/** Whether `outer` can be followed by what an answer on `db` was read from: the same connection, or another to the same file with no transaction open. */
function sharesCounts(outer: Reading, db: DatabaseSync, connection: Connection): boolean {
  return outer.db === db || (sameFile(outer.connection, connection) && db.isTransaction === false);
}

/** Gives `outer` what an answer it asked for was read from: its tables, whether they are all of it, and its span. */
function handOver(outer: Reading, db: DatabaseSync, connection: Connection, tables: Iterable<string>, unscoped: boolean, from: number, until: number): void {
  // An answer of another file's connection says nothing this connection's counts follow.
  if (!sharesCounts(outer, db, connection)) { outer.until = -Infinity; return; }
  for (const table of tables) outer.tables.add(table);
  if (unscoped) outer.unscoped = true;
  narrow(outer, from, until);
}

function holds(db: DatabaseSync, connection: Connection, view: View, entry: Entry): boolean {
  if (entry.from !== -Infinity || entry.until !== Infinity) {
    const now = Date.now();
    if (now < entry.from || now >= entry.until) return false;
  }
  if (entry.checked === view.stamp) return true;
  if (entry.tables === undefined || !sameTables(connection, entry.schema, view.schema)) return false;
  const counts = countsOf(db, connection, view);
  if (!counts) return false;
  for (const [table, count] of entry.tables) if ((counts.get(table) ?? 0) !== count) return false;
  if (db.isTransaction === false) entry.checked = view.stamp;
  return true;
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
/**
 * The script that gives `tables` their triggers. A trigger keeps its name when its table is renamed,
 * so a name can be held by another table's trigger, which counts under a name that is no longer its
 * table's: that one is dropped first (the renamed table gets its own when it is read).
 */
function triggersScript(tables: readonly string[], rows: readonly SchemaRow[]): string {
  const held = new Map(rows.filter((row) => row.type === "trigger").map((row) => [row.name, row.tbl_name]));
  const lines = [`CREATE TABLE IF NOT EXISTS ${COUNTERS}(name TEXT PRIMARY KEY, generation INTEGER NOT NULL) WITHOUT ROWID;`];
  for (const table of tables) {
    lines.push(`INSERT OR IGNORE INTO ${COUNTERS}(name, generation) VALUES (${literal(table)}, 0);`);
    for (const operation of OPERATIONS) {
      const name = `${TRIGGER}${table}:${operation}`;
      if (held.has(name) && held.get(name) !== table) lines.push(`DROP TRIGGER ${ident(name)};`);
      lines.push(`CREATE TRIGGER IF NOT EXISTS ${ident(name)} AFTER ${operation.toUpperCase()} ON ${ident(table)}
  BEGIN INSERT INTO ${COUNTERS}(name, generation) VALUES (${literal(table)}, 1) ON CONFLICT(name) DO UPDATE SET generation = generation + 1; END;`);
    }
  }
  return lines.join("\n");
}

/** What making triggers found: whether nothing was written since the view, the counts and schema then, and which tables are watched. */
interface Watched { unchanged: boolean; counts: ReadonlyMap<string, number>; schema: number; watched: ReadonlySet<string> }

/**
 * Makes the triggers of `missing`, in a write transaction that waits for no one and no disk flush.
 * Undefined when they cannot be made now: another connection is writing (tried again after a
 * moment), or the database cannot be written (never again on this connection).
 */
function watch(db: DatabaseSync, connection: Connection, view: View, missing: readonly string[]): Watched | undefined {
  if (!connection.installable || Date.now() < connection.retryAt) return undefined;
  const pragma = (name: string): number => Number(Object.values((getApart(compileApart(db, `PRAGMA ${name}`)) ?? {}) as Record<string, unknown>)[0]);
  let timeout: number | undefined, synchronous: number | undefined;
  try {
    timeout = pragma("busy_timeout");
    synchronous = pragma("synchronous");
    execApart(db, "PRAGMA busy_timeout = 0");
    // Lost to a power cut, the triggers are made again the next time; meanwhile nothing is kept by them.
    if (synchronous > 1) execApart(db, "PRAGMA synchronous = NORMAL");
    execApart(db, "BEGIN IMMEDIATE");
    let found: Watched;
    try {
      // Read under the write lock: equal to the view, nothing was written since the answer began.
      const before = schemaNow(connection);
      const stamp = `${(getApart(connection.changes) as { c: number }).c}:${(getApart(connection.version) as { data_version: number }).data_version}:${before}`;
      execApart(db, triggersScript(missing, schemaRows(db)));
      found = {
        unchanged: stamp === view.stamp, watched: watchedIn(schemaRows(db)),
        counts: readCounts(compileApart(db, `SELECT name, generation FROM ${COUNTERS}`)), schema: schemaNow(connection),
      };
      execApart(db, "COMMIT");
      // Under the write lock nobody else changed the schema in between.
      connection.sameSchema.set(found.schema, connection.sameSchema.get(before) ?? before);
    } catch (error) {
      try { execApart(db, "ROLLBACK"); } catch { /* the failure is handled below */ }
      throw error;
    }
    tally.tablesWatched += missing.length;
    // Not expected after the script: tried again later rather than on every answer meanwhile.
    if (missing.some((table) => !found.watched.has(table))) connection.retryAt = Date.now() + RETRY_FAILED_MS;
    return found;
  } catch (error) {
    const code = Number((error as { errcode?: unknown }).errcode) & 0xff;
    // Busy or locked: another writer holds the database. Read-only: it never will be this connection's.
    if (code === 5 || code === 6) connection.retryAt = Date.now() + RETRY_BUSY_MS;
    else if (code === 8) connection.installable = false;
    else connection.retryAt = Date.now() + RETRY_FAILED_MS;
    return undefined;
  } finally {
    try {
      if (timeout !== undefined && Number.isFinite(timeout)) execApart(db, `PRAGMA busy_timeout = ${timeout}`);
      if (synchronous !== undefined && synchronous > 1) execApart(db, `PRAGMA synchronous = ${synchronous}`);
    } catch { /* a closed connection */ }
  }
}

/**
 * Ends `mine`: hands what it read to the answer that asked for it, gives the tables it read their
 * triggers when it is the outermost answer on its file, and keeps its own answer when `key` names one.
 */
function settle(mine: Reading, outer: Reading | undefined, key: string | undefined, result: { value: unknown } | undefined): void {
  const { db, connection, view } = mine;
  const transaction = db.isTransaction !== false;
  if (!transaction) place(mine);
  // A promise goes on reading after it is returned, where no statement is seen: kept only until any write, as before.
  if (result && typeof (result.value as { then?: unknown } | null)?.then === "function") mine.unscoped = true;
  const tables = [...mine.tables];
  if (outer) handOver(outer, db, connection, tables, mine.unscoped || transaction, mine.from, mine.until);
  const untilAnyWrite: Basis = { tables: undefined, schema: view.schema, checked: view.stamp };
  const kept = !transaction && mine.until !== -Infinity;
  let basis: Basis | undefined;
  const plan = transaction ? undefined : planOf(db, connection, view.schema), counts = view.counts;
  if (!plan || !counts) basis = kept ? untilAnyWrite : undefined;
  else {
    const missing = tables.filter((table) => !plan.watched.has(table));
    if (missing.length === 0) {
      basis = !kept ? undefined : mine.unscoped ? untilAnyWrite : { tables: tables.map((table) => [table, counts.get(table) ?? 0] as const), schema: view.schema, checked: view.stamp };
    } else if (outer && sharesCounts(outer, db, connection)) {
      // The outermost answer makes the triggers for everything read beneath it, and keeps this one then.
      if (kept && !mine.unscoped && key !== undefined && result) outer.pending.push({ connection, key, value: result.value, tables, from: mine.from, until: mine.until });
      outer.pending.push(...mine.pending);
      mine.pending = [];
      return;
    } else {
      const made = watch(db, connection, view, missing);
      if (!made) basis = kept ? untilAnyWrite : undefined;
      // The triggers moved the counters: an answer kept until any write would never be served.
      else if (!kept || mine.unscoped || !made.unchanged || tables.some((table) => !made.watched.has(table))) basis = undefined;
      else basis = { tables: tables.map((table) => [table, made.counts.get(table) ?? 0] as const), schema: made.schema, checked: "" };
      // Nothing was written since this answer began, so neither since those beneath it began: they are kept by the counts read with the triggers.
      for (const below of mine.pending) {
        if (made?.unchanged && below.tables.every((table) => made.watched.has(table))) {
          keep(below.connection, below.key, { tables: below.tables.map((table) => [table, made.counts.get(table) ?? 0] as const), schema: made.schema, checked: "" }, below.value, below.from, below.until);
        } else { below.connection.entries.delete(below.key); tally.notKept++; }
      }
      mine.pending = [];
    }
  }
  // Only an answer that made no triggers gets here with answers beneath it waiting: they wait in vain.
  for (const below of mine.pending) { below.connection.entries.delete(below.key); tally.notKept++; }
  if (key === undefined || !result) return;
  if (!basis) { connection.entries.delete(key); tally.notKept++; return; }
  keep(connection, key, basis, result.value, mine.from, mine.until);
}

function keep(connection: Connection, key: string, basis: Basis, value: unknown, from: number, until: number): void {
  if (basis.tables) tally.keptByTables++; else tally.keptUntilAnyWrite++;
  if (connection.entries.size >= MAX_ENTRIES) connection.entries.clear();
  connection.entries.set(key, { ...basis, value, from, until });
}

function workOut<T>(db: DatabaseSync, connection: Connection, view: View, outer: Reading | undefined, key: string | undefined, compute: () => T): T {
  // The counts are read before anything the answer reads, so it is never older than they say.
  if (db.isTransaction === false) countsOf(db, connection, view);
  const mine: Reading = { db, connection, view, statements: new Set(), elsewhere: new Map(), tables: new Set(), unscoped: false, from: -Infinity, until: Infinity, pending: [] };
  const watching = outer === undefined;
  const replaced = watching ? watchStatements(note) : undefined;
  reading = mine;
  let result: { value: T } | undefined;
  try {
    result = { value: compute() };
    return result.value;
  } finally {
    reading = outer;
    if (watching) watchStatements(replaced);
    try { settle(mine, outer, key, result); }
    catch { if (key !== undefined) connection.entries.delete(key); if (outer) outer.until = -Infinity; }
  }
}

/**
 * `compute()`'s answer for `key`, kept until a table it was read from changes. `key` must name the
 * function and every argument the answer depends on. The answer must depend on the database alone:
 * nothing read from the clock (see `answerHoldsBetween`), the environment, or another database. What
 * is returned is the very object that was kept, so callers must not change it.
 */
export function untilNextWrite<T>(db: DatabaseSync, key: string, compute: () => T): T {
  const connection = connectionOf(db);
  const outer = reading;
  if (!connection) { if (outer) outer.until = -Infinity; return compute(); }
  // On the outer answer's connection, its reading of the counters stands for this one too.
  const view = outer?.db === db ? outer.view : viewOf(db, connection);
  if (!view) { if (outer) outer.until = -Infinity; return compute(); }
  const kept = connection.entries.get(key);
  if (kept !== undefined && holds(db, connection, view, kept)) {
    tally.served++;
    if (outer) handOver(outer, db, connection, kept.tables?.map(([table]) => table) ?? [], kept.tables === undefined, kept.from, kept.until);
    return kept.value as T;
  }
  tally.computed++;
  return workOut(db, connection, view, outer, key, compute);
}

/**
 * Runs `read` as one answer on `db` that is not kept itself: the answers it asks for share one
 * reading of the counters. For a function that asks for several in a row. `read` only reads.
 */
export function asOneRead<T>(db: DatabaseSync, read: () => T): T {
  const outer = reading;
  if (outer?.db === db) return read();
  const connection = connectionOf(db);
  const view = connection ? viewOf(db, connection) : undefined;
  if (!connection || !view) { if (outer) outer.until = -Infinity; return read(); }
  return workOut(db, connection, view, outer, undefined, read);
}

/** Whether an answer is being worked out: a read that only matters to one can skip its extra work otherwise. */
export function answerUnderWay(): boolean {
  return reading !== undefined;
}

/** For an answer that rests on what no write announces: it, and any answer built on it, is worked out every time. */
export function answerIsNotKept(): void {
  if (reading) reading.until = -Infinity;
}

/** For an answer that the clock changes: it is served only from `from` until before `until`. */
export function answerHoldsBetween(from: number, until: number): void {
  if (reading) narrow(reading, from, until);
}

/** Tests: how many answers a connection holds now. */
export function keptAnswers(db: DatabaseSync): number {
  return connections.get(db)?.entries.size ?? 0;
}

/** Since this process started: answers served, worked out, kept by their tables, kept until any write, not kept; and tables given triggers. */
export function keptAnswerCounts(): typeof tally {
  return { ...tally };
}
