// A project's AWS costs on another machine, in a browser: from a laptop they are set up on a server of the same cluster, which
// belongs to somebody else, or moved there, and the laptop shows them and is told of alerts. AWS is a stand-in with two accounts.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { Page } from "playwright-core";
import { makeCluster, saveKey, shareKey, shareProject, standIns, type Machine } from "../aws-costs-cluster.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "../dev-nodes.js";
import { becomes, openTab, pressAll, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";

let app: CostsApp, root: string, child: ChildProcess, laptop: Machine, server: Machine, page: Page;
const at = (testid: string) => page.getByTestId(testid);
const ask = async ({ node, session }: Machine, body: object) => (await api<any>(node, session, "POST", "/aws-costs", { projectId: app.project.id, ...body })).body;
const costsOn = async (machine: Machine) => (await ask(machine, { action: "board", accounts: [], period: "last-7-days", watching: false })).costs;
/** The accounts that a machine reads: what they are called, which AWS accounts they are, what is wrong, and whether events come at once. */
const accountsOn = async (machine: Machine) => (await costsOn(machine))?.accounts.map(({ name, awsId, check, instant }: any) => [name, awsId, check?.error, instant?.works]).sort() ?? null;
const BOTH = [["Build", "777788889999", null, true], ["Shop", "111122223333", null, true]];
/** Whether other people's machines may change something on the server. */
const allow = async (automations: boolean) => assert.equal((await api(server.node, server.session, "PUT", "/settings", { runnerAccess: { conversations: true, automations } })).status, 200);
/** What everything is called that Joint Bob has made in the first AWS account. */
const made = () => [...new Set([...[...app.fake.made.rules.keys(), ...app.fake.made.queues.keys()].map((key) => key.split("/")[1]), ...app.fake.made.trails.map(({ name }) => name)])];
/** Has somebody make a user, of which the page has to tell at once. */
function createUser(userName: string): void { app.fake.happen({ id: `made-${userName}`, at: Date.now(), name: "CreateUser", source: "iam", region: "us-east-1", user: "dana", role: "engineer", request: { userName } }); }
const isTold = (userName: string) => page.locator(".toast").filter({ hasText: `engineer / dana created the user ${userName}` }).waitFor({ timeout: 15_000 });

before(async () => {
  [app, root] = await Promise.all([startCostsApp(), mkdtemp(path.join(os.tmpdir(), "joint-bob-aws-costs-server-"))]);
  const environment = await seedDevEnvironment(root, 1, { username: "maya" }), [node] = environment.nodes;
  child = await startDevNode(environment, node, standIns(app.fake));
  server = { node, session: await signIn(environment, node) };
  laptop = { node: app.node, session: app.session };
  assert.equal((await api(node, server.session, "PUT", "/cluster/node", { name: "Server", url: node.url })).status, 200);
  const clusterId = await makeCluster(server, laptop);
  await shareProject(laptop, clusterId, app.project.id, server);
  for (const [label, key] of [["Shop", "AKIASAMPLE"], ["Build", "AKIABUILD"]]) await shareKey(server, clusterId, await saveKey(server, label, key), laptop);
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=overview`);
});
after(async () => {
  await app?.close();
  if (child) await stopDevNode(child);
  await rm(root, { recursive: true, force: true });
});

/** Ticks both keys that the cluster shares. */
async function tickBoth(): Promise<void> { for (const name of ["Shop", "Build"]) await at("aws-choice").getByRole("group", { name: "AWS accounts to follow" }).getByRole("checkbox", { name }).check(); }

test("the form asks which machine reads the costs, and offers every key that the cluster shares", async () => {
  await at("aws-start").waitFor(READING);
  const machines = at("aws-start-machine").getByRole("option");
  assert.deepEqual(await machines.allInnerTexts(), [`${laptop.node.name} (this machine)`, "Server"]);
  assert.equal(await at("aws-machine").isVisible(), false, "it is asked once");
  const keys = at("aws-choice").getByRole("group", { name: "AWS accounts to follow" }).getByRole("checkbox");
  assert.deepEqual([await keys.count(), await keys.nth(0).isChecked(), await keys.nth(1).isChecked()], [2, false, false], "a cluster can have many projects, so the person says which keys are for this one");
});

test("a machine that takes no work from others says what it needs", async () => {
  await allow(false);
  await at("aws-start-machine").selectOption(server.node.nodeId);
  await page.getByText("Server does not follow the costs of Internal Assistant, and does not let you set them up from here.").waitFor(READING);
  await allow(true);
  await at("aws-machine").selectOption(laptop.node.nodeId);
  await at("aws-start").waitFor(READING);
});

test("they are set up on the server from the laptop, which shows them and is told of alerts at once", async () => {
  await at("aws-start-machine").selectOption(server.node.nodeId);
  await page.waitForFunction((id) => document.querySelector<HTMLSelectElement>('[data-testid="aws-start-machine"]')?.value === id, server.node.nodeId, READING);
  assert.equal(await at("aws-other-ways").isVisible(), false, "nothing else of the server is offered");
  await tickBoth();
  await at("aws-choice-add").click();
  await at("aws-account-row").filter({ hasText: "Build" }).waitFor(READING);
  assert.equal(await at("aws-machine").inputValue(), server.node.nodeId);
  await becomes(() => accountsOn(server), BOTH, READING);
  assert.equal(await costsOn(laptop), null);
  createUser("eve");
  await isTold("eve");
  await page.reload();
  await at("aws-account-row").filter({ hasText: "Shop" }).waitFor(READING);
  assert.equal(await at("aws-machine").inputValue(), server.node.nodeId, "the page opens where the costs are");
});

test("the app's settings name the machine that hosts the costs of a project, and lead to the settings of the costs, which are changed from here", async () => {
  await at("aws-close").click();
  await at("settings-open-button").click();
  await at("settings-tab-aws-costs").click();
  await at("aws-cost-project-host").getByText("Host: Server", { exact: true }).waitFor();
  await at("aws-cost-project-settings").click();
  await at("aws-host").waitFor(READING);
  assert.deepEqual([await at("aws-host").inputValue(), await at("aws-host").isEnabled()], [server.node.nodeId, true]);
  await at("aws-budget").fill("640");
  await at("aws-settings-save").click();
  await page.locator(".toast").filter({ hasText: "Settings saved" }).waitFor();
  assert.equal((await costsOn(server)).settings.monthlyBudgetUsd, 640);
});

test("a server that lets others only look is shown with everything it reads, with the reason, and with nothing to change", async () => {
  await allow(false);
  const reader = await app.enter(`/?projectId=${app.project.id}&awsCosts=settings`), on = (testid: string) => reader.getByTestId(testid);
  await on("aws-host").waitFor(READING);
  assert.deepEqual([await on("aws-host").inputValue(), await on("aws-host").isDisabled(), await on("aws-settings").locator("button, input, select, textarea").count()], [server.node.nodeId, true, 1]);
  await reader.getByText("From here you can only look, because Server takes no changes from this machine.").waitFor();
  for (const [view, shown, ...hidden] of [
    ["overview", "aws-forecast-total", "aws-arrange", "aws-check", "aws-analyse", "aws-question", "aws-set-budget", "aws-change-accounts"],
    ["alerts", "aws-rules-item", "aws-rules-add", "aws-rules-add-events", "aws-rules-edit", "aws-quiet"], ["reports", "aws-tab-reports", "aws-report-make", "aws-plans-add"], ["anomalies", "aws-found", "aws-tune", "aws-dismiss", "aws-quiet"],
  ]) {
    await openTab(reader, view);
    await on(shown).first().waitFor(READING);
    assert.deepEqual(await Promise.all(hidden.map((testid) => on(testid).first().isVisible())), hidden.map(() => false), view);
  }
  const handed = await pressAll(reader);
  assert.ok(handed.length > 1);
  for (const { title, projectId, data, secretAccountIds, tune } of handed) {
    assert.deepEqual([projectId, secretAccountIds, tune], [app.project.id, [], null], title);
    assert.ok(!data.includes("get_in"), title);
  }
  await reader.context().close();
  await allow(true);
});

test("costs whose keys were deleted move from the laptop to the server with everything that was set up, and leave nothing behind", async () => {
  await ask(server, { action: "remove" });
  assert.deepEqual(made(), []);
  const keys = await Promise.all([saveKey(laptop, "Old shop", "AKIASAMPLE"), saveKey(laptop, "Old build", "AKIABUILD")]), { defaults, account } = await ask(laptop, { action: "options", timezone: "UTC" });
  const accounts = ["Shop", "Build"].map((name, index) => ({ ...account, id: crypto.randomUUID(), name, credentials: { kind: "account", accountId: keys[index] } }));
  await ask(laptop, { action: "save", settings: { ...defaults, accounts, monthlyBudgetUsd: 900, rules: [{ ...defaults.rules[0], name: "In the shop", accounts: [accounts[0].id] }] }, replaces: null });
  await becomes(() => accountsOn(laptop), BOTH, READING);
  const [before] = made();
  for (const id of keys) assert.equal((await api(laptop.node, laptop.session, "DELETE", `/secrets/accounts/${id}`)).status, 200);
  await ask(laptop, { action: "check", accounts: [] });
  await page.reload();
  await at("aws-fix-access").nth(1).waitFor(READING);
  assert.equal(await at("aws-machine").inputValue(), laptop.node.nodeId);

  await openTab(page, "settings");
  await at("aws-host").selectOption(server.node.nodeId);
  await page.getByRole("heading", { name: "Move these costs to Server" }).waitFor(READING);
  await rested(page);
  await tickBoth();
  await page.getByRole("button", { name: "Move to Server" }).click();
  await at("aws-followed-item").filter({ hasText: "Build" }).waitFor(READING);
  assert.equal(await at("aws-host").inputValue(), server.node.nodeId, "the settings stay open, those on the server now");
  await openTab(page, "overview");
  await at("aws-account-row").filter({ hasText: "Build" }).waitFor(READING);
  await becomes(() => accountsOn(server), BOTH, READING);
  assert.equal(await costsOn(laptop), null);
  const { settings } = await costsOn(server);
  assert.deepEqual([settings.monthlyBudgetUsd, settings.rules.map(({ name, accounts: about }: any) => [name, about]), settings.accounts.map(({ id }: any) => id)], [900, [["In the shop", [accounts[0].id]]], accounts.map(({ id }) => id)]);
  assert.deepEqual([made().length, made().includes(before)], [1, false], "what the laptop made is gone, and the server has its own");
  assert.equal(await page.locator(".toast").filter({ hasText: "This is still in AWS" }).count(), 0);
  const listed = page.waitForResponse((response) => response.url().endsWith("/api/aws-costs/projects"));
  await at("aws-close").click();
  assert.deepEqual((await (await listed).json()).projects.map(({ projectId }: any) => projectId), [app.project.id]);
  await at("workspace-projects-button").click();
  await at("bar-project-costs").filter({ hasText: /^\$[\d,.]+$/ }).click();
  await at("aws-account-row").first().waitFor(READING);
  createUser("mallory");
  await isTold("mallory");
  assert.deepEqual([app.errors, app.refusals], [[], []], "no page had an error");
});
