// A project's AWS costs with several AWS accounts in a browser: chosen together, seen together or one at a time, each read at
// its own pace, and told of within seconds. AWS is a stand-in with two accounts (../fake-aws.ts, ../aws-costs-sample.ts).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { Page } from "playwright-core";
import { dollars } from "../../public/app/aws-cost-charts.js";
import { api } from "../dev-nodes.js";
import { becomes, openTab, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";

const ROLE = "arn:aws:iam::777788889999:role/joint-bob", ROLE_NAME = "joint-bob in 777788889999", HOME = "eu-central-1";
let app: CostsApp, page: Page;
const at = (testid: string) => page.getByTestId(testid);
const settings = async () => (await app.costsOf()).settings;
const chip = (name: string) => at("aws-filter").getByRole("button", { name });
/** What some accounts cost an hour together, by their names. */
const hourlyOf = async (...names: string[]): Promise<number> => (await app.costsOf()).accounts.filter(({ name }: { name: string }) => names.includes(name)).reduce((total: number, { hourly }: { hourly: number }) => total + hourly, 0);
/** Waits until the page says what these accounts cost now. A reading in between can change that. */
const showsRateOf = (...names: string[]) => becomes(async () => { const wanted = `${dollars(await hourlyOf(...names))} an hour`, shown = await at("aws-live-rate").innerText(); return shown === wanted || { shown, wanted }; }, true);

before(async () => {
  app = await startCostsApp();
  await app.attach(await app.saveKey(app.session, "Shop"));
  await app.saveKey(app.session, "Build key", "AKIABUILD");
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=overview`);
});
after(async () => { await app?.close(); });

test("the keys of the project are offered first, and everything else on the machine only when it is asked for", async () => {
  const own = at("aws-choice").getByRole("group", { name: "AWS accounts to follow" }), others = at("aws-other-ways"), build = page.getByRole("checkbox", { name: "Build key" });
  await own.waitFor();
  assert.deepEqual([await own.getByRole("checkbox").count(), await own.getByRole("checkbox", { name: "Shop" }).isChecked(), await build.isVisible()], [1, true, false], "the only one is chosen already");
  assert.equal(await others.innerText(), "Others on Dev node A (2)");
  await others.click();
  const rest = at("aws-choice").getByRole("group", { name: "Not attached to this project" }).getByRole("checkbox");
  assert.deepEqual([await rest.count(), await build.isChecked()], [2, false]);
});

test("several accounts are chosen at once: by a key in Secrets, and by a role in another account", async () => {
  await page.getByRole("checkbox", { name: "Build key" }).check();
  await at("aws-roles").click();
  await at("aws-role-arns").fill(ROLE);
  await at("aws-choice").getByTestId("aws-role-external").fill("another-one");
  await at("aws-choice-often").selectOption("30");
  await at("aws-choice-add").click();
  await at("aws-choice-problems").getByText(`${ROLE_NAME}: `).filter({ hasText: "not authorized to perform: sts:AssumeRole" }).waitFor();
  assert.equal(app.refusals.splice(0).length, 1);
  await at("aws-choice").getByTestId("aws-role-external").fill("costs-of-build");
  await rested(page);
  await at("aws-choice-add").click();
  await at("aws-choice-problems").getByText(`${ROLE_NAME} is AWS account 777788889999, and so is Build key. Its costs would be counted twice.`).waitFor();
  await page.getByRole("checkbox", { name: "Build key" }).uncheck();
  await rested(page);
  await at("aws-choice-add").click();
  for (const name of ["Shop", ROLE_NAME]) await at("aws-account-row").filter({ hasText: new RegExp(`^${name}✓Read .+ ago\\.\\d{12} · Every 30 seconds\\$`) }).waitFor(READING);
  assert.deepEqual((await settings()).accounts.map(({ name, scanSeconds, credentials: { kind, roleArn } }: any) => [name, scanSeconds, kind, roleArn]), [["Shop", 30, "account", undefined], [ROLE_NAME, 30, "role", ROLE]]);
});

test("the page is about all accounts or about those that are chosen, and remembers the choice", async () => {
  const machines = at("aws-panel-resources");
  assert.ok(await hourlyOf("Shop") > 0 && await hourlyOf(ROLE_NAME) > 0);
  await showsRateOf("Shop", ROLE_NAME);
  await chip("Shop").click();
  await showsRateOf("Shop");
  assert.deepEqual([await chip("Shop").getAttribute("aria-pressed"), await chip("All accounts").getAttribute("aria-pressed"), await machines.getByText("build-a").count()], ["true", "false", 0]);
  await page.reload();
  await showsRateOf("Shop");
  await chip("Shop").click();
  await showsRateOf("Shop", ROLE_NAME);
  await at("aws-account-only").filter({ hasText: ROLE_NAME }).click();
  await showsRateOf(ROLE_NAME);
  await machines.getByText("build-a").waitFor();
  assert.equal(await machines.getByText("training-gpu").count(), 0);
  await openTab(page, "breakdown");
  await at("aws-breakdown-row").first().waitFor();
  assert.equal(await at("aws-breakdown-row").filter({ hasText: "Bedrock" }).count(), 0);
  await chip("All accounts").click();
  await at("aws-breakdown-row").filter({ hasText: "Bedrock" }).waitFor();
  await openTab(page, "overview");
});

test("a GPU machine somebody starts in one of the accounts is told within seconds, with what it costs and where", async () => {
  await becomes(async () => (await app.costsOf()).accounts.map(({ instant }: any) => instant?.works), [true, true], READING);
  const [build] = app.fake.others, id = "i-0f00d000000000001", before = await hourlyOf(ROLE_NAME), since = Date.now();
  build.prices["EUC1-BoxUsage:g5.12xlarge"] = 7.09;
  build.instances.push({ region: HOME, id, type: "g5.12xlarge", name: "experiment" });
  app.fake.happen({ id: "gpu-start", at: since, name: "RunInstances", source: "ec2", region: HOME, user: "dana", role: "engineer", request: { instanceType: "g5.12xlarge" }, response: { instancesSet: { items: [{ instanceId: id, instanceType: "g5.12xlarge" }] } } }, build);
  const notice = page.locator(".toast");
  // Both are told at once, and which of them comes first depends on what AWS answers sooner.
  await notice.filter({ hasText: "engineer / dana started a GPU machine, g5.12xlarge: $7.09 an hour" }).filter({ hasText: "Costs jumped to" }).filter({ hasText: "Before that: " }).waitFor({ timeout: 15_000 });
  await notice.getByRole("button", { name: "Show" }).click();
  const raised = at("aws-alerts").getByRole("listitem");
  await raised.filter({ hasText: /engineer \/ dana started a GPU machine.*told \d+ s after it happened.*joint-bob in 777788889999/ }).waitFor();
  assert.match(await raised.filter({ hasText: "Costs jumped to" }).innerText(), /experiment \(g5\.12xlarge.*\) in eu-central-1 started: \+\$7\.09 an hour, by engineer \/ dana, in joint-bob in 777788889999/);
  await openTab(page, "overview");
  await at("aws-account-row").filter({ hasText: `${ROLE_NAME}` }).filter({ hasText: dollars(before + 7.09) }).waitFor();
});

test("an account is read at its own pace, and paused on its own", async () => {
  const row = (name: string) => at("aws-followed-item").filter({ hasText: name });
  await openTab(page, "settings");
  assert.equal(await at("aws-filter").isVisible(), false, "the settings are about all accounts");
  await row(ROLE_NAME).getByTestId("aws-followed-edit").click();
  await at("aws-account-name").fill("Build");
  await at("aws-often").selectOption("300");
  await at("aws-followed-save").click();
  await row("Build").filter({ hasText: "Read every 5 minutes." }).waitFor();
  await row("Shop").filter({ hasText: "Read every 30 seconds." }).waitFor();
  await row("Build").getByTestId("aws-followed-enabled").uncheck();
  await openTab(page, "overview");
  await at("aws-account-row").filter({ hasText: /^BuildiPaused\. Read .+\./ }).waitFor();
  assert.deepEqual((await settings()).accounts.map(({ name, enabled, scanSeconds }: any) => [name, enabled, scanSeconds]), [["Shop", true, 30], ["Build", false, 300]]);
});

test("an alert is about one of the accounts, and is switched off with it when the account leaves the board", async () => {
  await openTab(page, "alerts");
  await at("aws-rules-add").click();
  await at("aws-rule-name").fill("Builds jump");
  await at("aws-rule-kind").selectOption("spike");
  await at("aws-rule-usdPerHour").fill("2");
  await at("aws-rule-percent").fill("50");
  await at("aws-rule-minutes").fill("30");
  await at("aws-rules-editor").getByRole("checkbox", { name: "Build", exact: true }).check();
  await at("aws-rules-save").click();
  await at("aws-rules-item").filter({ hasText: "The cost right now jumps by $2.00 an hour or more, and by 50% or more, within 30 minutes." }).filter({ hasText: "Only in Build." }).waitFor();
  const saved = await settings(), { accounts: [, build], rules } = saved, rule = rules.at(-1);
  assert.deepEqual([rule.accounts, rule.condition], [[build.id], { kind: "spike", usdPerHour: 2, percent: 50, minutes: 30 }]);

  await openTab(page, "settings");
  await at("aws-followed-item").filter({ hasText: "Build" }).getByTestId("aws-followed-edit").click();
  await at("aws-followed-delete").click();
  await rested(page);
  // The machine acts at once, but its answers are slow, and nobody waits for them before they open another view.
  const slow = Promise.withResolvers<void>();
  await page.route("**/api/aws-costs?*", async (route) => { const response = await route.fetch(); await slow.promise; await route.fulfill({ response }); });
  await at("aws-followed-delete").click();
  await becomes(async () => (await settings()).accounts.length, 1);
  const now = await settings();
  assert.deepEqual([now.rules.at(-1).enabled, now.rules.at(-1).accounts], [false, []]);
  await openTab(page, "overview");
  slow.resolve();
  // With one account there is nothing to choose.
  await at("aws-filter").waitFor({ state: "hidden" });
  await openTab(page, "settings");
  assert.deepEqual([await at("aws-followed-item").count(), await at("aws-followed-editor").count()], [1, 0]);
});

test("an account whose key was deleted can still be changed, and gets another key without being added anew", async () => {
  const key = (await settings()).accounts[0].credentials.accountId, account = async () => { const { name, scanSeconds, credentials } = (await settings()).accounts[0]; return [name, scanSeconds, credentials.accountId]; };
  assert.equal((await api(app.node, app.session, "DELETE", `/secrets/accounts/${key}`)).status, 200);
  await app.attach(await app.saveKey(app.session, "New shop key"));
  await rested(page);
  await at("aws-check").click();
  await at("aws-fix-access").click(READING);
  await at("aws-followed-editor").waitFor();
  assert.equal(await at("aws-credentials").locator("option:checked").innerText(), "Keep what it has now");
  await at("aws-often").selectOption("60");
  await at("aws-followed-save").click();
  await at("aws-followed-item").filter({ hasText: "Read every minute." }).filter({ hasText: "an access key that is not available here" }).waitFor();
  assert.deepEqual(await account(), ["Shop", 60, key]);

  await at("aws-followed-add").click();
  const choice = at("aws-choice").getByRole("group", { name: "AWS accounts to follow" }).getByRole("checkbox", { name: "New shop key" });
  assert.equal(await choice.isChecked(), false, "nothing is added without being chosen");
  await at("aws-choice").getByText("Shop cannot be read. What you choose here for the same account replaces what it gets in with").waitFor();
  await choice.check();
  await at("aws-choice-add").click();
  await at("aws-followed-item").filter({ hasText: "New shop key (access key in Secrets)" }).waitFor(READING);
  const [name, seconds, now] = await account();
  assert.deepEqual([name, seconds, now === key, (await settings()).accounts.length], ["Shop", 60, false, 1]);
  await at("aws-fix-access").waitFor({ state: "hidden", ...READING });
  assert.deepEqual([app.errors, app.refusals], [[], []], "no page had an error");
});
