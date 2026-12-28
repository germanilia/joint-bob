// Up to 2.406 a project followed one AWS account. What that version kept becomes a board with this account on it, when the
// machine starts for the first time after the update.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Anomaly } from "../src/aws-costs/anomalies.js";
import { awsCostSettingsSchema } from "../src/aws-costs/config.js";
import { reportHtml } from "../src/aws-costs/report-page.js";
import type { Report } from "../src/aws-costs/report.js";
import { applyRules, type Alert, type RuleInput } from "../src/aws-costs/rules.js";
import { emptyState, ensureAwsCostSchema, getBoard, monitorsOf, putEntry, readBilled, readEntries, readEntry, readLive, readSamples } from "../src/aws-costs/store.js";
import { of } from "../src/aws-costs/together.js";
import type { AccountEntryKind } from "../src/aws-costs/store.js";

/** The tables as 2.406 made them. */
const TABLES = `
  CREATE TABLE projects (id TEXT PRIMARY KEY);
  CREATE TABLE aws_cost_monitors (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    owner_account_id TEXT, settings TEXT NOT NULL, state TEXT NOT NULL, runs TEXT NOT NULL, live TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE aws_cost_daily (
    project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
    dimension TEXT NOT NULL, day TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL,
    unblended REAL NOT NULL, amortized REAL NOT NULL, quantity REAL NOT NULL, unit TEXT NOT NULL,
    PRIMARY KEY (project_id, dimension, day, name, detail)
  );
  CREATE TABLE aws_cost_samples (
    project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
    at INTEGER NOT NULL, hourly REAL NOT NULL, services TEXT NOT NULL, assumed INTEGER NOT NULL,
    PRIMARY KEY (project_id, at)
  );
  CREATE TABLE aws_cost_entries (
    project_id TEXT NOT NULL REFERENCES aws_cost_monitors(project_id) ON DELETE CASCADE,
    kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (project_id, kind, id)
  );
  CREATE INDEX aws_cost_entries_recent ON aws_cost_entries(project_id, kind, at);
  CREATE TABLE aws_prices (price_key TEXT PRIMARY KEY, usd REAL, read_at INTEGER NOT NULL);`;
const AT = Date.parse("2026-12-20T10:00:00Z"), HOUR = 3_600_000;

const uuid = (digit: number): string => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`, channels = { inApp: true, push: true, ntfy: null, telegram: null };
const minutely = { frequency: "minutely", intervalMinutes: 5, hour: 0, minute: 0, weekday: 0, timezone: "Asia/Jerusalem" }, daily = { ...minutely, frequency: "daily", hour: 8 };
const rule = (digit: number, name: string, condition: object) => ({ id: uuid(digit), name, enabled: true, condition, channels, repeatHours: null });
/** Settings that 2.404 saved: it did not know instant events yet. */
const SETTINGS = {
  enabled: true, credentials: { kind: "instance-role" }, regions: { mode: "chosen", chosen: ["eu-central-1"] }, tag: { key: "app", values: ["shop"] }, accounts: ["111122223333"], schedule: minutely, live: true, billingHours: 6, costBasis: "amortized", includeCredits: true,
  monthlyBudgetUsd: 500, breakdownTags: ["team"], anomalies: { minUsdPerDay: 5, minPercent: 40 }, security: { enabled: true, expected: ["ci-*"] }, analysis: { enabled: true, schedule: daily, onAnomaly: true, instructions: "Mind the training machines." },
  rules: [rule(1, "Unusual spending", { kind: "anomaly", minUsd: 5 }), rule(2, "Something suspicious", { kind: "suspicion", kinds: [], severity: "medium" }), rule(3, "Forecast over budget", { kind: "forecast", usd: null, percentOfBudget: 100 })],
  reports: [{ id: uuid(4), name: "Weekly costs", period: "last-7-days", sections: ["services"], enabled: true, schedule: { ...daily, frequency: "weekly", weekday: 1 }, channels }], widgets: [{ id: "month", width: "full" }, { id: "accounts", width: "half" }],
};

const anomaly = { id: "daily|AWS Glue", source: "daily", service: "AWS Glue", region: "", from: AT - 30 * HOUR, to: null, actual: 52, expected: 1, per: "day", impact: 51, first: false, causes: ["EUC1-ETL-DPU-Hour"] };
const suspicion = { id: "identity|dana", kind: "identity", subject: "engineer / dana", severity: "medium", title: "engineer / dana created the user eve", text: "", at: AT - HOUR, last: AT - HOUR, actor: "engineer / dana", from: "", region: "us-east-1", service: "iam", events: [] };
/** What somebody did is over as soon as it is told. */
const alert = (digit: number, on: number, subject: string, resolvedAt: number | null = null) => ({ id: uuid(digit), ruleId: uuid(on), rule: SETTINGS.rules[on - 1].name, subject, title: subject, text: "", at: AT - HOUR, sentAt: AT - HOUR, resolvedAt, deliveries: [{ channel: "inApp", status: "sent" }] });
const change = { id: "started|web", at: AT - HOUR, what: "started", resource: { id: "i-0web", name: "web", kind: "instance", service: "EC2", region: "eu-central-1", detail: "m6i.large" }, before: 0, after: 0.115, actor: "engineer / dana" };
const breakdown = { dimension: "usage", from: "2026-12-14", to: "2026-12-20", days: ["2026-12-14"], total: 12.5, previousTotal: null, incompleteFrom: "2026-12-19", rows: [{ name: "AWS Glue", usd: 12.5, share: 1, previous: null, days: [12.5], details: [] }] };
const forecast = { month: "2026-12", spent: 200, today: 3, daily: 4, total: 310, low: 300, high: 320, budget: 500, budgetReachedOn: null, source: "own" };
const report = { id: uuid(5), at: AT, name: "This week", by: "person", period: "last-7-days", from: "2026-12-14", to: "2026-12-20", total: 12.5, project: "Shop", account: "111122223333", sections: ["services", "changes", "anomalies"], previousTotal: null, open: 0, forecast, ranked: ["AWS Glue"],
  services: breakdown, regions: null, accounts: null, anomalies: [anomaly], suspicions: [suspicion], changes: [change], resources: [], idle: [], alerts: [], analysis: null, analysisError: null };
const { id: reportId, at, name, by, period, from, to, total } = report;
const ENTRIES: Record<string, Array<{ id: string }>> = { change: [change], event: [{ id: "event-1" }], anomaly: [anomaly], suspicion: [suspicion], watch: [{ id: "watch" }], alert: [alert(6, 1, anomaly.id), alert(7, 2, `${suspicion.id}|medium`, AT - HOUR), alert(8, 3, "month 2026-12")], analysis: [{ id: "analysis-1" }],
  report: [{ id: reportId, at, name, by, period, from, to, total } as { id: string }], "report-data": [report] };

/** A database of 2.406 with a project whose costs are followed, and one that was only just set up. */
function oldDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:"), state = { ...emptyState(), account: { id: "111122223333", arn: "arn:aws:iam::111122223333:role/costs" }, billedAt: AT, billedBy: { usage: "2026-10-01" }, check: { at: AT, ms: 900, error: null } };
  db.exec(`PRAGMA foreign_keys=ON; ${TABLES}`);
  const add = (project: string, settings: object, more: { state: object; runs: object; live: object | null }) => {
    db.prepare("INSERT INTO projects (id) VALUES (?)").run(project);
    db.prepare("INSERT INTO aws_cost_monitors VALUES (?, 'person-1', ?, ?, ?, ?, 1, 2)").run(project, JSON.stringify(settings), JSON.stringify(more.state), JSON.stringify(more.runs), more.live && JSON.stringify(more.live));
  };
  add("shop", SETTINGS, { state, runs: { analysis: { at: AT, error: null }, reports: { [uuid(4)]: { at: AT, error: null } }, watch: { at: AT, error: null }, instant: { name: "joint-bob-events-1a2b3c4d" } }, live: { at: AT, hourly: 2, services: [], resources: [], usage: [], regions: ["eu-central-1"], failures: [] } });
  add("new", { ...SETTINGS, security: { enabled: true, instant: true, expected: [] }, rules: [], reports: [] }, { state: emptyState(), runs: { reports: {} }, live: null });
  db.prepare("INSERT INTO aws_cost_daily VALUES ('shop', 'usage', '2026-12-18', 'AWS Glue', 'EUC1-ETL-DPU-Hour', 1.5, 1.4, 3, 'DPU-Hour')").run();
  db.prepare("INSERT INTO aws_cost_samples VALUES ('shop', ?, 1, '{}', 1), ('shop', ?, 2, '{}', 0)").run(AT - HOUR, AT);
  for (const [kind, items] of Object.entries(ENTRIES)) for (const item of items) db.prepare("INSERT INTO aws_cost_entries VALUES ('shop', ?, ?, ?, ?)").run(kind, item.id, AT, JSON.stringify(item));
  return db;
}
const tables = (db: DatabaseSync): string[] => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'aws_cost%' ORDER BY name").all() as Array<{ name: string }>).map((table) => table.name);
const everything = (db: DatabaseSync): object => Object.fromEntries(tables(db).map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]));

test("what 2.406 followed is a board with one account after the update, with its bill, schedule, history, alerts and reports", () => {
  const db = oldDatabase();
  ensureAwsCostSchema(db);
  const board = getBoard(db, "shop")!, { settings } = board, [{ id, state, runs }] = monitorsOf(db, board), [account, ...others] = settings.accounts;
  assert.deepEqual([settings, others], [awsCostSettingsSchema.parse(settings), []], "settings the page can save as they are");
  assert.deepEqual(account, { id, name: "111122223333", enabled: true, credentials: SETTINGS.credentials, regions: SETTINGS.regions, tag: SETTINGS.tag, members: ["111122223333"], scanSeconds: null, schedule: minutely, live: true, usageMinutes: 5,
    bill: { enabled: true, hours: 6 }, security: { enabled: true, instant: false, expected: ["ci-*"] } });
  assert.deepEqual([settings.monthlyBudgetUsd, settings.costBasis, settings.breakdownTags, settings.analysis, settings.widgets], [500, "amortized", ["team"], SETTINGS.analysis, SETTINGS.widgets]);
  assert.deepEqual([settings.rules, settings.reports], [SETTINGS.rules.map((item) => ({ ...item, accounts: [] })), SETTINGS.reports.map((item) => ({ ...item, accounts: [] }))], "each is about every account");
  assert.deepEqual([board.ownerAccountId, board.createdAt, board.updatedAt, board.runs], ["person-1", 1, 2, { analysis: { at: AT, error: null }, reports: { [uuid(4)]: { at: AT, error: null } } }]);
  assert.deepEqual([state.billedBy, runs], [{ usage: "2026-10-01" }, { watch: { at: AT, error: null }, instant: { name: "joint-bob-events-1a2b3c4d" } }]);
  assert.deepEqual([readBilled(db, id, "usage", "2026-12-01", "2026-12-31").map(({ day, name: service, amortized }) => [day, service, amortized]), readSamples(db, id, 0, { assumed: true }).map(({ hourly }) => hourly), readLive(db, id)!.hourly], [[["2026-12-18", "AWS Glue", 1.4]], [1, 2], 2]);
  for (const kind of ["change", "event", "anomaly", "suspicion", "watch"] as AccountEntryKind[]) assert.deepEqual(readEntries(db, id, kind), ENTRIES[kind], kind);
  assert.deepEqual([readEntries(db, "shop", "analysis"), readEntries(db, "shop", "report")], [ENTRIES.analysis, ENTRIES.report]);
  assert.match(reportHtml(readEntry<Report>(db, "shop", "report-data", reportId)!), /Shop, AWS account 111122223333\..*AWS Glue.*web started/s);

  // What was told before is not told again now that alerts name the account.
  const raised = readEntries<Alert>(db, "shop", "alert");
  assert.deepEqual(new Map(raised.map(({ subject, account: about }) => [subject, about])), new Map([[`${id}/${anomaly.id}`, id], [`${id}/${suspicion.id}|medium`, id], ["month 2026-12", undefined]]));
  const input = { now: AT, names: {}, anomalies: of(id, [anomaly]), suspicions: of(id, [suspicion]) } as unknown as RuleInput;
  assert.deepEqual(applyRules(settings.rules.slice(0, 2), input, raised, () => "new"), { send: [], resolved: [] });

  const [never] = monitorsOf(db, getBoard(db, "new")!);
  assert.deepEqual([never.settings.name, never.settings.security.instant, never.state.check, readLive(db, never.id)], ["AWS account", true, undefined, null], "one that was not read yet");
});

test("the first tables are gone after that, a second start changes nothing, and a move that fails leaves them as they were", () => {
  const db = oldDatabase();
  ensureAwsCostSchema(db);
  assert.deepEqual(tables(db), ["aws_cost_account_entries", "aws_cost_accounts", "aws_cost_board_entries", "aws_cost_boards", "aws_cost_days", "aws_cost_rates"]);
  const kept = everything(db);
  ensureAwsCostSchema(db);
  assert.deepEqual(everything(db), kept);
  db.prepare("DELETE FROM projects").run();
  assert.deepEqual(Object.values(everything(db)).flat(), [], "all of it goes with its projects");

  const damaged = oldDatabase(), before = everything(damaged);
  damaged.prepare("UPDATE aws_cost_monitors SET runs='{' WHERE project_id='new'").run();
  assert.throws(() => ensureAwsCostSchema(damaged));
  assert.deepEqual([damaged.prepare("SELECT project_id FROM aws_cost_monitors").all().length, damaged.prepare("SELECT * FROM aws_cost_entries").all(), getBoard(damaged, "shop")], [2, (before as Record<string, object[]>).aws_cost_entries, undefined]);
});

test("a jump that was kept with what it would have cost in a day stays with its alert when it really cost the limit, and is gone when it did not", () => {
  const db = oldDatabase();
  ensureAwsCostSchema(db);
  const [{ id: account }] = monitorsOf(db, getBoard(db, "shop")!), from = AT - 10 * HOUR, insert = db.prepare("INSERT INTO aws_cost_rates (account_id, at, hourly, services, assumed) VALUES (?, ?, ?, ?, 0)");
  // EC2 cost two dollars an hour more than usual for six hours, and S3 as much for half an hour. Each was told for what it would have cost in a day.
  for (const [hour, EC2, S3] of [[0, 3, 3], [0.5, 3, 1], [6, 1, 1]]) insert.run(account, from + hour * HOUR, EC2 + S3, JSON.stringify({ EC2, S3 }));
  for (const [service, hours] of [["EC2", 6], ["S3", 0.5]] as const) {
    putEntry(db, account, "anomaly", `live|${service}|1`, from, { ...anomaly, id: `live|${service}|1`, source: "live", service, from, to: from + hours * HOUR, actual: 3, expected: 1, per: "hour", impact: 48 });
    putEntry(db, "shop", "alert", service, from, { ...alert(9, 1, `${account}/live|${service}|1`, AT), id: service, account });
  }
  ensureAwsCostSchema(db);
  const left = () => [readEntries<Anomaly>(db, account, "anomaly").map(({ id, impact }) => [id, impact]).sort(), ["EC2", "S3"].map((id) => readEntry<Alert>(db, "shop", "alert", id)!.subject)], wanted = [[[anomaly.id, 51], ["jump|EC2|1", 12]], [`${account}/jump|EC2|1`, `${account}/live|S3|1`]];
  assert.deepEqual(left(), wanted);
  ensureAwsCostSchema(db);
  assert.deepEqual(left(), wanted, "a second start changes nothing");
});
