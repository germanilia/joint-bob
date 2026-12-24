// A board with several AWS accounts: what is added up, what is kept apart, and what must not count twice.
import assert from "node:assert/strict";
import test from "node:test";
import type { Alert } from "../src/aws-costs/rules.js";
import { readEntries } from "../src/aws-costs/store.js";
import { costActivity, costBreakdown } from "../src/server/aws-cost-view.js";
import { account, HOME, machine, MINUTE, NOW, rule, startBoard, type TestBoard } from "./aws-costs-board.js";
import { buildAccount, EC2, sampleAccount } from "./aws-costs-sample.js";

const prices = { "EUC1-BoxUsage:m6i.large": 1, "EUC1-BoxUsage:c7g.xlarge": 2, "EUC1-BoxUsage:p5.48xlarge": 60 }, BUILD = "777788889999", BILL = { bill: { enabled: true, hours: 8 } };
const shopAccount = (more = {}) => account({ instances: [machine("web", "m6i.large")], prices, ...more }), otherAccount = (more = {}) => account({ id: BUILD, instances: [machine("build", "c7g.xlarge")], prices, ...more });
const near = (actual: number, expected: number, what?: string): void => assert.ok(Math.abs(actual - expected) < 0.01, `${what ?? "the sum"}: ${actual} instead of ${expected}`);

test("the accounts of a board are added up, and those that are picked are shown on their own, without the budget of all", async () => {
  const { ids: [shop, build], view, change, db, saved } = await startBoard(NOW, [sampleAccount(NOW), buildAccount(NOW)], { of: BILL, monthlyBudgetUsd: 1500 });
  const all = view(), [first, second] = [shop, build].map((id) => view([id]));
  assert.deepEqual(all.accounts.map(({ name, awsId, check }) => [name, awsId, check!.error]), [["Shop", "111122223333", null], ["Build", BUILD, null]]);
  for (const [what, of] of Object.entries<(costs: typeof all) => number>({ services: ({ services }) => services.total, regions: ({ regions }) => regions.total, live: ({ live }) => live!.hourly, spent: ({ forecast }) => forecast.spent, forecast: ({ forecast }) => forecast.total, resources: ({ live }) => live!.resourceCount }))
    near(of(all), of(first) + of(second), what);
  assert.deepEqual(all.byAccount.rows.map(({ name }) => name).filter((name) => /\d/.test(name)).sort(), ["Build (777788889999)", "Sandbox (444455556666)", "Shop (111122223333)"]);
  assert.deepEqual([second.picked, second.live!.resources.map(({ name, account: on }) => [name, on]), second.byAccount.rows.map(({ name }) => name)], [[build], [["build-a", build], ["build-b", build], ["build-cache", build]], ["Build (777788889999)"]]);
  assert.deepEqual([all, view([build, shop]), first, second].map(({ forecast }) => forecast.budget), [1500, 1500, null, null]);
  assert.deepEqual(costBreakdown(db, saved(), { accounts: [build], period: "last-30-days" }, "usage").rows.map(({ name }) => name), second.services.rows.map(({ name }) => name));
  assert.deepEqual([costActivity(db, saved(), [build], "event", 0).items.length, costActivity(db, saved(), [], "event", 0).items.every((item) => item.type === "event" && item.event.account === shop)], [0, true]);
  await change(build, { enabled: false });
  const without = view();
  assert.deepEqual([without.picked, without.forecast.budget], [[shop], 1500], "one that is switched off is not there, and the budget is that of the others");
  near(without.live!.hourly, first.live!.hourly);
});

test("an alert about one account is not raised for another, and one about all of them takes them together", async () => {
  const { ids: [shop, build], fake, save, read, alerts } = await startBoard(NOW, [shopAccount(), otherAccount()]);
  const rate = (usdPerHour: number) => ({ kind: "rate" as const, usdPerHour, service: "" }), starts = { kind: "resource" as const, text: "", minUsdPerHour: 0.5 };
  await save({ rules: [rule("Shop", rate(1.5), [shop]), rule("Build", rate(1.5), [build]), rule("Both", rate(2.5)), rule("New in Shop", starts, [shop]), rule("New", starts)] });
  for (const id of [shop, build]) await read(MINUTE, { id });
  assert.deepEqual(["Shop", "Build", "Both"].map((name) => alerts(name).map(({ title }) => title)), [[], ["AWS cost is $2.00 an hour now"], ["AWS cost is $3.00 an hour now"]]);
  for (const each of [fake.account, fake.others[0]]) each.instances.push(machine("trial", "m6i.large"));
  for (const id of [shop, build]) await read(MINUTE, { id });
  assert.deepEqual(alerts("New in Shop").map(({ account: on, text }) => [on, text.split("\n").at(-1)]), [[shop, "AWS account: Shop"]]);
  assert.deepEqual(alerts("New").map(({ account: on, text }) => [on, text.split("\n").at(-1)]), [[build, "AWS account: Build"], [shop, "AWS account: Shop"]], "the same thing in two accounts is two things");
});

/** What the machine of the first account costs, as billed. */
const web = (day: string) => day >= "2026-11-18" ? [] : [{ service: EC2, usage: "EUC1-BoxUsage:m6i.large", region: HOME, usd: 24, quantity: 24 }];
/** The bill of the other one: a job, which costs much more from a day on, for some days. */
const jobs = (from: string, days = 1) => (day: string) => day >= "2026-11-18" ? [] : [{ service: "AWS Glue", usage: "EUC1-ETL-DPU-Hour", region: HOME, usd: day >= from && Date.parse(day) < Date.parse(from) + days * 86_400_000 ? 90 : 2, quantity: 1 }];

test("unusual spending in one account is not over because another one was read", async () => {
  const { ids: [shop, build], fake, read, view, alerts } = await startBoard(NOW, [shopAccount({ bill: web }), otherAccount({ instances: [], bill: jobs("2026-11-15", 3) })], { of: BILL, rules: [rule("Unusual", { kind: "anomaly", minUsd: 5 })] });
  const open = () => alerts("Unusual").map(({ account: on, resolvedAt }) => [on, resolvedAt === null]);
  assert.deepEqual([view([build]).anomalies.map(({ service, to }) => [service, to]), open()], [[["AWS Glue", null]], [[build, true]]]);
  await read(MINUTE, { id: shop, bill: true });
  assert.deepEqual(open(), [[build, true]]);
  fake.others[0].bill = jobs("2026-11-15");
  await read(MINUTE, { id: build, bill: true });
  assert.deepEqual(open(), [[build, false]]);
});

const rowsOf = ({ db }: TestBoard, id: string): number[] => [["aws_cost_accounts", "id"], ["aws_cost_days", "account_id"], ["aws_cost_rates", "account_id"], ["aws_cost_account_entries", "owner_id"]].map(([table, column]) => db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=?`).all(id).length);

test("an account that is taken off the board takes what was read of it along, and its alerts are over", async () => {
  const board = await startBoard(NOW, [shopAccount({ bill: web }), otherAccount({ bill: jobs("2026-11-15", 3) })], { of: BILL, rules: [rule("Unusual", { kind: "anomaly", minUsd: 5 })] }), { ids: [shop, build], view, save, settings } = board;
  const alerts = () => readEntries<Alert>(board.db, board.projectId, "alert").map(({ account: on, resolvedAt }) => [on, resolvedAt]);
  assert.deepEqual([rowsOf(board, build).every((count) => count > 0), alerts()], [true, [[build, null]]]);
  await save({ accounts: settings().accounts.filter(({ id }) => id === shop) });
  assert.deepEqual([rowsOf(board, build), alerts(), view().alerts, view().accounts.map(({ id }) => id), view().live!.hourly], [[0, 0, 0, 0], [[build, NOW]], [], [shop], 1]);
});

test("one AWS account is on a board once, also when only parts of it are followed by their tags", async () => {
  const { fake, view, save, settings, follow } = await startBoard(NOW, [shopAccount()]);
  const again = follow("Shop again", fake.account), errors = () => view().accounts.map(({ check }) => check!.error);
  const refused = [null, 'These credentials belong to AWS account 111122223333, which is on this board already as "Shop". So that nothing counts twice, it is not read here.'];
  await save({ accounts: [...settings().accounts, again] });
  assert.deepEqual(errors(), refused);
  assert.deepEqual([view().live!.hourly, view([again.id]).live], [1, null]);
  fake.account.tagged = [`arn:aws:ec2:${HOME}:111122223333:instance/i-0web`];
  await save({ accounts: [settings().accounts[0], again].map((item, index) => ({ ...item, tag: { key: "team", values: [["web", "data"][index]] } })) });
  assert.deepEqual(errors(), refused);
  assert.equal(view().live!.hourly, 1);
});

test("what an organization's bill says of an account that is on the board itself is not counted there again", async () => {
  const SANDBOX = "444455556666", sample = sampleAccount(NOW), sandbox = account({ id: SANDBOX, bill: (day) => sample.bill(day).filter((line) => line.account === SANDBOX).map(({ account: _, ...line }) => line) });
  const { fake, ids: [shop], view, save, read, settings, follow } = await startBoard(NOW, [sample], { of: BILL }), october = (picked: string[] = []) => view(picked, "last-month").byAccount, usd = (name: string) => october().rows.find((row) => row.name === `${name} (${SANDBOX})`)?.usd;
  const { total } = october(), part = usd("Sandbox")!;
  assert.ok(part > 50);
  fake.others.push(sandbox);
  await save({ accounts: [...settings().accounts, follow("Trials", sandbox)] });
  await read(MINUTE);
  assert.deepEqual([october().rows.length, usd("Sandbox")], [2, undefined]);
  near(october().total, total);
  near(usd("Trials")!, part);
  near(october([shop]).total, total - part);
  await save({ accounts: settings().accounts.slice(0, 1) });
  await read(MINUTE);
  near(usd("Sandbox")!, part, "taken off the board, the organization has it again");
});
