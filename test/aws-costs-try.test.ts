// An alert that a person wants to change is tried before it is saved: which of the alerts that it raised would still have come?
import assert from "node:assert/strict";
import test from "node:test";
import { analysisFacts } from "../src/aws-costs/analysis.js";
import type { Anomaly } from "../src/aws-costs/anomalies.js";
import type { AlertRule } from "../src/aws-costs/config.js";
import type { ResourceChange } from "../src/aws-costs/live.js";
import { buildReport } from "../src/aws-costs/report.js";
import type { Alert } from "../src/aws-costs/rules.js";
import { factsFor, knownAccounts } from "../src/aws-costs/snapshot.js";
import { monitorsOf, putEntry } from "../src/aws-costs/store.js";
import type { Suspicion } from "../src/aws-costs/suspicions.js";
import type { TrailEvent } from "../src/aws-costs/trail.js";
import { raiseAlerts, type News } from "../src/server/aws-cost-alerts.js";
import { costCommandSchema } from "../src/server/aws-cost-commands.js";
import { NOT_UNDERSTOOD } from "../src/server/aws-cost-peers.js";
import { tryAlert, tryOnBoard, type Tried } from "../src/server/aws-cost-try.js";
import { waitingAlerts } from "../src/server/aws-cost-view.js";
import { account, DAY, HOME, HOUR, machine, MINUTE, NOW, rule, SECOND, startBoard, type TestBoard } from "./aws-costs-board.js";
import { EC2 } from "./aws-costs-sample.js";

const prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:g6.2xlarge": 3, "EUC1-BoxUsage:p5.48xlarge": 60 }, web = machine("web", "m6i.large");
type Changed = Partial<Omit<AlertRule, "condition">> & { condition?: object };

/** What a change of an alert would have made of those it raised: whether each would still have come, by what it is about. `on` is how it is tried. */
async function tried({ settings, alerts }: TestBoard, name: string, { condition, ...changes }: Changed, on: (id: string, changed: Omit<AlertRule, "id">) => Promise<Tried[]>): Promise<Record<string, boolean | null>> {
  const { id, ...now } = settings().rules.find((item) => item.name === name)!, subjects = new Map(alerts(name).map((alert) => [alert.id, alert.subject.split("/").at(-1)!]));
  return Object.fromEntries((await on(id, { ...now, ...changes, condition: { ...now.condition, ...condition } as AlertRule["condition"] })).map(({ id: alert, comes }) => [subjects.get(alert)!, comes]));
}
const inPlace = (board: TestBoard, name: string, changes: Changed) => tried(board, name, changes, (id, changed) => tryAlert(board.db, board.saved(), id, changed));

const anomaly = (id: string, service: string, impact: number, causes: string[] = []): Anomaly => ({ id, source: "live", service, region: "", from: NOW - HOUR, to: NOW, actual: 9, expected: 1, per: "hour", impact, first: false, causes });
const suspicion = (id: string, severity: Suspicion["severity"], actor: string): Suspicion => ({ id, kind: "identity", subject: actor, severity, title: `${actor} created a user`, text: "", at: NOW - HOUR, last: NOW, actor, from: "203.0.113.9", region: HOME, service: "iam", events: [] });
const started = (id: string, name: string, after: number): ResourceChange => ({ id, at: NOW, what: "started", resource: { id: name, name, kind: "instance", service: EC2, region: HOME, detail: "m6i.large" }, before: 0, after });
const created = (id: string, actor: string): TrailEvent => ({ id, at: NOW, name: "CreateUser", source: "iam", actor, region: HOME, from: "203.0.113.9", resources: ["eve"] } as unknown as TrailEvent);

/** A board with two accounts, in the first of which something of every kind happened that its alerts told of. */
async function boardWithNews(): Promise<TestBoard> {
  const board = await startBoard(NOW, [account({ instances: [web], prices }), account({ id: "222233334444", instances: [web], prices })], {
    rules: [rule("Unusual", { kind: "anomaly", minUsd: 5 }), rule("Suspicious", { kind: "suspicion", kinds: [], severity: "medium" }), rule("Started", { kind: "resource", text: "", minUsdPerHour: 0 }), rule("Done", { kind: "event", names: ["CreateUser"], actor: "" })] });
  const { db, projectId, saved, ids: [shop] } = board;
  const news: Required<Pick<News, "anomalies" | "suspicions" | "changes" | "events">> = {
    anomalies: [anomaly("jump|EC2|1", EC2, 12, ["ci-runner (m6i.large) started"]), anomaly("jump|S3|2", "Amazon Simple Storage Service", 6)], suspicions: [suspicion("identity|dana", "medium", "engineer / dana"), suspicion("identity|ci", "high", "ci-runner")],
    changes: [started("started|web", "web", 0.2), started("started|runner", "ci-runner", 2)], events: [created("event-1", "engineer / dana"), created("event-2", "ci-runner")] };
  for (const item of news.anomalies) putEntry(db, shop, "anomaly", item.id, item.from, item);
  for (const item of news.suspicions) putEntry(db, shop, "suspicion", item.id, item.last, item);
  for (const item of news.changes) putEntry(db, shop, "change", item.id, item.at, item);
  for (const item of news.events) putEntry(db, shop, "event", item.id, item.at, item);
  await raiseAlerts(db, saved(), "Shop", saved().settings.rules, { account: shop, ...news });
  assert.deepEqual(saved().settings.rules.map(({ name }) => board.alerts(name).length), [2, 2, 2, 2]);
  return { ...board, projectId };
}

test("what a change leaves out would not have come, and everything else would", async () => {
  const board = await boardWithNews(), { ids: [, build] } = board, all = (comes: boolean) => ({ "jump|EC2|1": comes, "jump|S3|2": comes });
  const names = ({ settings, alerts }: TestBoard) => Object.fromEntries(settings().rules.map(({ name }) => [name, alerts(name).map(({ subject }) => subject.split("/").at(-1))]));
  assert.deepEqual(names(board), { Unusual: ["jump|S3|2", "jump|EC2|1"], Suspicious: ["identity|ci|high", "identity|dana|medium"], Started: ["started|runner", "started|web"], Done: ["event-2", "event-1"] });
  assert.deepEqual(await inPlace(board, "Unusual", {}), all(true), "nothing was changed");
  assert.deepEqual(await inPlace(board, "Unusual", { condition: { minUsd: 10 } }), { "jump|EC2|1": true, "jump|S3|2": false });
  assert.deepEqual(await inPlace(board, "Unusual", { condition: { except: ["ci-runner"] } }), { "jump|EC2|1": false, "jump|S3|2": true });
  assert.deepEqual(await inPlace(board, "Suspicious", { condition: { except: ["ci-runner"] } }), { "identity|dana|medium": true, "identity|ci|high": false });
  assert.deepEqual(await inPlace(board, "Suspicious", { condition: { severity: "high" } }), { "identity|dana|medium": false, "identity|ci|high": true });
  assert.deepEqual(await inPlace(board, "Started", { condition: { minUsdPerHour: 1 } }), { "started|web": false, "started|runner": true });
  assert.deepEqual(await inPlace(board, "Done", { condition: { actor: "dana" } }), { "event-1": true, "event-2": false });

  assert.deepEqual(await inPlace(board, "Unusual", { enabled: false }), all(false), "switched off");
  assert.deepEqual(await inPlace(board, "Unusual", { accounts: [build] }), all(false), "only about the other account");
  assert.deepEqual(await inPlace(board, "Unusual", { condition: { kind: "spend", period: "day", usd: 0.01, service: "" } }), all(false), "it waits for something else");
  assert.deepEqual(await inPlace(board, "Unusual", { channels: { inApp: false, push: true, ntfy: null, telegram: null }, repeatHours: 4 }), all(true), "where it is told and how often changes nothing about whether it comes");
});

test("what an alert would not tell any more is not listed once that is saved, and is there again when it is taken back", async () => {
  const board = await boardWithNews(), { settings, save, db, saved } = board, { rules } = settings(), listed = (name: string) => board.alerts(name).map(({ subject }) => subject.split("/").at(-1)).sort(), all = () => rules.map(({ name }) => listed(name)), before = all();
  const without = (name: string, words: string) => ({ rules: rules.map((item) => item.name === name ? { ...item, condition: { ...item.condition, except: [words] } as AlertRule["condition"] } : item) });
  const waiting = new Map(rules.map(({ name }) => [name, board.alerts(name).map(({ id }) => id)]));
  for (const [name, words, rest] of [["Unusual", "ci-runner", "jump|S3|2"], ["Suspicious", "ci-runner New users", "identity|dana|medium"], ["Started", "ci-runner", "started|web"], ["Done", "ci-runner CreateUser", "event-1"]] as const) {
    assert.ok(await save(without(name, words)));
    assert.deepEqual([listed(name), waitingAlerts(db, saved()).filter(({ id }) => waiting.get(name)!.includes(id)).length], [[rest], 1], `${name}, on the page and in the left bar`);
  }
  await save({ rules: rules.map((item) => item.name === "Unusual" ? { ...item, condition: { kind: "anomaly", minUsd: 10 } } : item) });
  assert.deepEqual(listed("Unusual"), ["jump|EC2|1"], "less than it waits for now");
  await save({ rules: rules.map((item) => ({ ...item, accounts: [board.ids[1]] })) });
  assert.deepEqual(all(), [[], [], [], []], "it is about another account now");
  await save({ rules: rules.map((item) => item.name === "Unusual" ? { ...item, condition: { kind: "rate", usdPerHour: 1000, service: "" } } : { ...item, enabled: false }) });
  assert.deepEqual(all(), before, "one that is off, or waits for something else now, says nothing about what it told");
  await save({ rules });
  assert.deepEqual(all(), before);
});

test("what an alert suppresses is listed by itself, neither the AI nor a report brings it up, and it is back once it may be told again", async () => {
  const board = await boardWithNews(), { db, saved, save, settings } = board, { rules } = settings(), ids = (items: Array<{ id: string }>) => items.map(({ id }) => id).sort();
  function found() {
    const { anomalies, suspicions, suppressed } = board.view(), monitors = knownAccounts(monitorsOf(db, saved())), facts = analysisFacts(factsFor(db, saved(), monitors, "Shop", NOW)) as { anomalies: Array<{ id: string }>; suspicions: Array<{ id: string }>; suppressed: string[] };
    const report = buildReport(db, saved(), monitors, "Shop", { name: "Report", accounts: [], period: "last-7-days", sections: ["anomalies"] }, { id: "report", at: NOW, by: "person", analysis: null, analysisError: null });
    const listed = ids([...anomalies, ...suspicions]);
    for (const items of [[...report.anomalies, ...report.suspicions], [...facts.anomalies, ...facts.suspicions].map(({ id }) => ({ id: id.slice(id.indexOf("/") + 1) }))]) assert.deepEqual(ids(items), listed, "everybody tells of the same");
    return { listed, suppressed: [...suppressed.anomalies, ...suppressed.suspicions].map(({ id, suppressedBy }) => [id, rules.find((item) => item.id === suppressedBy)!.name]), known: facts.suppressed };
  }
  const everything = { listed: ["identity|ci", "identity|dana", "jump|EC2|1", "jump|S3|2"], suppressed: [], known: [] };
  assert.deepEqual(found(), everything);
  await save({ rules: rules.map((item) => ({ ...item, condition: { ...item.condition, except: ["ci-runner"] } as AlertRule["condition"] })) });
  assert.deepEqual(found(), { listed: ["identity|dana", "jump|S3|2"], suppressed: [["jump|EC2|1", "Unusual"], ["identity|ci", "Suspicious"]], known: [`${EC2} costs $9.00 an hour instead of about $1.00`, "ci-runner created a user"] });
  await save({ rules });
  assert.deepEqual(found(), everything);
});

test("what became worse is judged as it was when it was told", async () => {
  const board = await boardWithNews(), { db, saved, ids: [shop] } = board, worse = suspicion("identity|dana", "high", "engineer / dana");
  putEntry(db, shop, "suspicion", worse.id, NOW, worse);
  await raiseAlerts(db, saved(), "Shop", saved().settings.rules, { account: shop, suspicions: [worse] });
  assert.deepEqual(await inPlace(board, "Suspicious", { condition: { severity: "high" } }), { "identity|dana|medium": false, "identity|dana|high": true, "identity|ci|high": true });
});

test("nothing is said of what is not known any more, and a jump that was dropped for costing too little would not have come", async () => {
  const board = await boardWithNews(), { db, projectId, ids: [shop], alerts } = board, [told] = alerts("Unusual");
  db.prepare("DELETE FROM aws_cost_account_entries WHERE id='jump|S3|2'").run();
  putEntry(db, projectId, "alert", "old", NOW - DAY, { ...told, id: "old", subject: `${shop}/live|EC2|0` } satisfies Alert);
  assert.deepEqual(await inPlace(board, "Unusual", {}), { "jump|EC2|1": true, "jump|S3|2": null, "live|EC2|0": false });
});

test("a machine with an earlier version cannot try it, so it is tried on what its page shows", async () => {
  const board = await boardWithNews(), onPage = (name: string, changes: Changed) => tried(board, name, changes, (id, changed) => tryOnBoard(board.view(), id, changed));
  assert.deepEqual(await onPage("Unusual", { condition: { except: ["ci-runner"] } }), { "jump|EC2|1": false, "jump|S3|2": true });
  assert.deepEqual(await onPage("Suspicious", { condition: { severity: "high" } }), { "identity|dana|medium": false, "identity|ci|high": true });
  assert.deepEqual(await onPage("Started", { enabled: false }), { "started|web": false, "started|runner": false });
  assert.deepEqual(await onPage("Done", {}), { "event-1": null, "event-2": null }, "the page has no events");
});

test("a machine with an earlier version is known by how it refuses a word it does not know", () => {
  for (const command of [{ action: "try-alerts" }, { action: "status", since: NOW }, { action: "board", accounts: [], period: "last-5-days", watching: false }]) {
    const { error } = costCommandSchema.safeParse({ projectId: "shop", ...command });
    assert.match(error!.issues.map(({ message }) => message).join(", "), NOT_UNDERSTOOD);
  }
});

test("a jump and a high rate are tried on every reading while they went on: a higher limit can have been passed later", async () => {
  const board = await startBoard(NOW, [account({ instances: [web], prices })], { rules: [rule("Jump", { kind: "spike", usdPerHour: 2, percent: 20, minutes: 15 }), rule("Rate", { kind: "rate", usdPerHour: 3, service: "" })] }), { fake, read } = board;
  await read(20 * MINUTE);
  fake.account.instances.push(machine("ci-runner", "g6.2xlarge"));
  await read(10 * SECOND);
  await read(2 * MINUTE);
  fake.account.instances.push(machine("training", "p5.48xlarge"));
  await read(MINUTE);
  fake.account.instances = [web];
  for (let minute = 0; minute < 20; minute += 5) await read(5 * MINUTE);
  assert.deepEqual([...board.alerts("Jump"), ...board.alerts("Rate")].map(({ subject, resolvedAt }) => [subject, resolvedAt !== null]), [["spike", true], ["rate", true]]);
  const spike = async (condition: object) => (await inPlace(board, "Jump", { condition })).spike, rate = async (condition: object) => (await inPlace(board, "Rate", { condition })).rate;
  assert.deepEqual([await spike({}), await spike({ usdPerHour: 50 }), await spike({ usdPerHour: 100 }), await spike({ percent: 10_000 })], [true, true, false, false]);
  assert.deepEqual([await spike({ except: ["training"] }), await spike({ except: ["ci-runner", "training"] })], [true, false], "one of the two machines was enough");
  assert.deepEqual([await rate({}), await rate({ usdPerHour: 60 }), await rate({ usdPerHour: 65 }), await rate({ service: "Amazon Simple Storage Service" })], [true, true, false, false]);
  await read(3 * DAY);
  assert.deepEqual([await spike({ usdPerHour: 100 }), await rate({ usdPerHour: 65 })], [null, null], "only some of the readings of that time are left");
});

test("spending is tried on all that a day, a week or a month cost in the end", async () => {
  const board = await startBoard(NOW, [account({ instances: [machine("training", "p5.48xlarge")], prices })], { rules: [rule("Day", { kind: "spend", period: "day", usd: 50, service: "" }), rule("Month", { kind: "forecast", usd: 100, percentOfBudget: null })] }), { read } = board;
  await read(HOUR);
  await read(4 * HOUR);
  const [day] = board.alerts("Day");
  assert.equal(day.subject, "day 2026-11-18");
  await read(DAY);
  const of = async (condition: object) => (await inPlace(board, "Day", { condition }))["day 2026-11-18"];
  assert.deepEqual([await of({}), await of({ usd: 1_400 }), await of({ usd: 1_500 }), await of({ service: "Glue" }), await of({ period: "month", usd: 1 })], [true, true, false, false, false], "60 dollars an hour, for a whole day");
  const month = async (condition: object) => (await inPlace(board, "Month", { condition }))["month 2026-11"];
  assert.deepEqual([await month({}), await month({ usd: 200 }), await month({ usd: 1_000_000 })], [true, true, null], "the forecast of that time is not kept");
});

test("a day that went up is tried on the week before it", async () => {
  const bill = (day: string) => [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: day === "2026-11-16" ? 100 : 24, quantity: 24 }];
  const board = await startBoard(NOW - DAY, [account({ instances: [web], prices, bill })], { of: { bill: { enabled: true, hours: 8 } }, rules: [rule("Up", { kind: "increase", percent: 50, minUsd: 10, service: "" })] });
  assert.deepEqual(board.alerts("Up").map(({ subject }) => subject), ["day 2026-11-16"]);
  await board.read(DAY, { bill: true });
  const up = async (condition: object) => (await inPlace(board, "Up", { condition }))["day 2026-11-16"];
  assert.deepEqual([await up({}), await up({ percent: 300 }), await up({ percent: 400 }), await up({ minUsd: 80 }), await up({ service: "Glue" })], [true, true, false, false, false]);
});

test("an account that is read every ten seconds is tried in a moment too", async () => {
  const board = await startBoard(NOW, [account({ instances: [web], prices })], { rules: [rule("Jump", { kind: "spike", usdPerHour: 2, percent: 20, minutes: 15 })] }), { db, projectId, ids: [shop], saved, settings } = board, [{ id, name, ...jump }] = settings().rules;
  const insert = db.prepare("INSERT OR REPLACE INTO aws_cost_rates (account_id, at, hourly, services, assumed) VALUES (?, ?, ?, ?, 0)"), HOURS = 24;
  db.exec("BEGIN");
  // It costs four dollars more in the first twenty minutes of every hour.
  for (let at = NOW - HOURS * HOUR; at < NOW; at += 10 * SECOND) { const usd = at % HOUR < 20 * MINUTE ? 5 : 1; insert.run(shop, at, usd, JSON.stringify({ [EC2]: usd })); }
  for (let hour = 0; hour < HOURS; hour += 1) { const at = NOW - NOW % HOUR - hour * HOUR; putEntry(db, projectId, "alert", `jump-${hour}`, at, { id: `jump-${hour}`, ruleId: id, rule: name, subject: "spike", title: "", text: "", at, sentAt: at, resolvedAt: at + 35 * MINUTE, deliveries: [] } satisfies Alert); }
  db.exec("COMMIT");
  const began = performance.now(), verdicts = async (usdPerHour: number) => new Set((await tryAlert(db, saved(), id, { name, ...jump, condition: { ...jump.condition, usdPerHour } as AlertRule["condition"] })).map(({ comes }) => comes));
  assert.deepEqual([await verdicts(4), await verdicts(5)], [new Set([true]), new Set([false])]);
  // It takes half a second. When every reading went through the whole history it took minutes.
  assert.ok(performance.now() - began < 15_000, `${performance.now() - began} ms`);
});
