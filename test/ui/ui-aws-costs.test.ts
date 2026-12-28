// A project's AWS costs in a browser: set up from the project's menu, kept current while the page is open, arranged, and
// read with the pointer, with the keyboard and on a phone. AWS and the AI are stand-ins (../fake-aws.ts).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { Page } from "playwright-core";
import { arrived, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { api } from "../dev-nodes.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

let app: CostsApp, page: Page;
const text = (testid: string) => page.getByTestId(testid).innerText();
const tab = (id: string, on = page) => openTab(on, id);

before(async () => {
  app = await startCostsApp();
  await app.saveKey(app.session, "Production costs");
  page = await app.enter("/");
});
after(async () => { await app?.close(); });

/** The page is about another project now. */
const isAbout = (name: string) => page.locator("#awsCostsTitle", { hasText: name }).waitFor();

/** Chooses another project at the top of the page. */
async function chooseProject(name: string): Promise<void> {
  await page.getByTestId("aws-project").click();
  await page.getByTestId("aws-project-search").fill(name);
  await page.keyboard.press("Enter");
  await isAbout(name);
}

test("the Control panel is one click away before any costs are followed, and every project can be chosen on it", async () => {
  const place = page.getByTestId("control-panel-button"), key = page.getByRole("checkbox", { name: "Production costs" });
  const leave = async () => { await page.keyboard.press("Escape"); await page.getByTestId("aws-costs").waitFor({ state: "hidden" }); };
  await page.route("**/api/projects", async (route) => { await page.waitForTimeout(1_500); await route.continue(); }, { times: 1 });
  await page.reload();
  await place.click();
  assert.equal(await page.getByTestId("aws-costs").isVisible(), false, "the projects are still being read");
  await key.waitFor();
  assert.equal(await place.getAttribute("aria-pressed"), "true");
  await page.getByTestId("aws-project").click();
  const { body } = await api<any>(app.node, app.session, "GET", "/projects");
  assert.deepEqual((await page.getByTestId("aws-project-option").allInnerTexts()).sort(), body.projects.map(({ name }: any) => name).sort());
  await page.keyboard.press("Escape");
  assert.equal(await page.getByTestId("aws-costs").isVisible(), true, "Escape closes the list, not the page");
  await chooseProject("Internal Assistant");
  await key.check();
  await chooseProject("Infra Scripts");
  assert.equal(await key.isChecked(), false);
  await chooseProject("Internal Assistant");
  assert.equal(await key.isChecked(), true, "what was ticked for a project stays with it");
  await key.uncheck();
  await chooseProject("Infra Scripts");
  await leave();
  assert.equal(await place.getAttribute("aria-pressed"), "false");
  await place.click();
  assert.equal(await text("aws-project"), "Infra Scripts", "the link opens the project that was open last");
  await leave();
});

test("costs are set up from the project's menu: what there is to get in with is tried, and what was ticked stays", async () => {
  const way = (name: string) => page.getByRole("checkbox", { name }), start = page.getByTestId("aws-choice-add"), problems = page.getByTestId("aws-choice-problems");
  const openFromMenu = async () => {
    await page.locator(`[data-project-id="${app.project.id}"]`).getByTestId("project-menu-button").first().click();
    await page.getByTestId("project-aws-costs-button").click();
    await page.getByTestId("aws-choice").waitFor();
  };
  await openFromMenu();
  assert.deepEqual(await Promise.all(["aws-tab-overview", "aws-refresh", "aws-check"].map((id) => page.getByTestId(id).isVisible())), [false, false, false], "there is nothing else to look at yet");
  await start.click();
  await problems.getByText("Choose at least one AWS account").waitFor();
  await way("Production costs").check();
  await way("Role of Dev node A").check();
  await page.keyboard.press("Escape");
  await page.getByTestId("aws-costs").waitFor({ state: "hidden" });
  await openFromMenu();
  await rested(page);
  await start.click();
  await problems.getByText("Role of Dev node A is AWS account 111122223333, and so is Production costs. Its costs would be counted twice.").waitFor();
  assert.equal(await app.ask({ action: "status" }), null, "nothing is followed while something is wrong");
  await way("Role of Dev node A").uncheck();
  await rested(page);
  await start.click();
  await page.getByTestId("aws-forecast-total").filter({ hasText: /^\$[\d,.]+$/ }).waitFor(READING);
  await page.getByTestId("aws-account-row").filter({ hasText: /^Production costs✓Read .+ ago\.111122223333 · Every minute/ }).waitFor(READING);
  await page.getByTestId("aws-analysis-headline").filter({ hasText: "The month is heading for" }).waitFor(READING);
  const [{ security, scanSeconds, bill }] = (await app.costsOf()).settings.accounts;
  assert.deepEqual([security.instant, scanSeconds, bill.enabled], [true, 60, false]);
});

test("what a project that is set up spent is beside its name in the left bar, one click from its page, and it comes first in the list on it", async () => {
  const place = page.getByTestId("control-panel-button"), amount = page.getByTestId("bar-project-costs"), choice = page.getByTestId("aws-project-option");
  const leave = async () => { await page.keyboard.press("Escape"); await page.getByTestId("aws-costs").waitFor({ state: "hidden" }); };
  await leave();
  await page.getByTestId("workspace-projects-button").click();
  await amount.filter({ hasText: /^\$[\d,.]+$/ }).click();
  await page.getByTestId("aws-forecast-total").waitFor();
  assert.equal(await amount.count(), 1);
  assert.match((await amount.getAttribute("aria-label"))!, /^Internal Assistant, Control panel: \$[\d,.]+ this month$/);
  assert.equal(await place.getAttribute("aria-pressed"), "true");
  // The page's code is loaded now and opens it at once: the click that opens the page does not close it.
  for (const way of [amount, place]) {
    await leave();
    await way.click();
    await page.waitForTimeout(500);
    assert.equal(await page.getByTestId("aws-forecast-total").isVisible(), true);
  }
  await page.getByTestId("aws-project").click();
  assert.match(await choice.first().innerText(), /^Internal Assistant\s+\$[\d,]+ this month$/);
  await choice.filter({ hasText: "Infra Scripts" }).click();
  await isAbout("Infra Scripts");
  await page.getByTestId("aws-choice").waitFor();
  await page.getByTestId("aws-project").click();
  await choice.first().click();
  await isAbout("Internal Assistant");
  assert.equal(await page.getByTestId("aws-forecast-total").isVisible(), true, "what was read of a project is there at once");
});

test("an account is changed in place: its access is tried, and its name, its pace and its bill are saved", async () => {
  const editor = page.getByTestId("aws-followed-editor");
  await page.getByTestId("aws-change-accounts").click();
  await page.getByTestId("aws-followed-edit").click();
  assert.equal(await page.getByTestId("aws-settings-save").isVisible(), false, "the editor has a Save of its own");
  await page.getByTestId("aws-bill").check();
  await editor.getByText("About $3.90 a month").waitFor();
  await page.getByTestId("aws-test-access").click();
  await page.getByTestId("aws-access").getByText("AWS account 111122223333").waitFor();
  assert.match(await text("aws-access"), /The bill \(Cost Explorer\).*Activity \(CloudTrail\).*were tried in eu-central-1\./s);
  await page.getByTestId("aws-account-name").fill("Production");
  await page.getByTestId("aws-often").selectOption("30");
  await page.getByTestId("aws-followed-save").click();
  await page.getByTestId("aws-followed-item").filter({ hasText: /Production111122223333 · Production costs \(access key in Secrets\)Read every 30 seconds, the bill every 8 hours\./ }).waitFor();
  await tab("overview");
  await page.getByTestId("aws-panel-month").getByText("The days to come are AWS's own forecast.").waitFor(READING);
  assert.match(await text("aws-panel-month"), /Last month\s+\$[\d,]+/);
  await page.getByTestId("aws-set-budget").click();
  await page.getByTestId("aws-budget").fill("1500");
  await page.getByTestId("aws-settings-save").click();
  await page.locator(".toast", { hasText: "Settings saved" }).waitFor();
  await tab("overview");
  assert.match(await text("aws-budget-state"), /the \$1,500 budget/);
  const saved = await app.ask({ action: "status" });
  assert.deepEqual([saved.account, saved.accounts, saved.budget], ["111122223333", 1, 1500]);
});

test("a chart is read with the pointer, with the arrow keys and as a table", async () => {
  await tab("overview");
  const chart = page.getByTestId("aws-daily-chart"), tip = page.getByTestId("aws-panel-daily").locator(".aws-tip"), { width, height } = (await chart.boundingBox())!;
  await chart.hover({ position: { x: width / 2, y: height / 2 } });
  await tip.waitFor();
  assert.match(await tip.innerText(), /^[A-Z][a-z]{2} \d+: \$\d+\.\d\d/);
  assert.deepEqual(await tip.evaluate((box) => [...box.querySelectorAll("*")].filter((part) => part.getBoundingClientRect().right > box.getBoundingClientRect().right).map((part) => part.textContent)), [], "long names stay in the box");
  await chart.focus();
  await page.keyboard.press("Home");
  const first = await tip.innerText();
  await page.keyboard.press("ArrowRight");
  assert.notEqual(await tip.innerText(), first);
  await page.keyboard.press("Escape");
  assert.deepEqual([await tip.isVisible(), await chart.isVisible()], [false, true], "Escape closes what the chart says, not the page");
  await page.getByTestId("aws-daily-chart-table").click();
  assert.equal(await page.getByRole("region", { name: "Cost a day by service, as a table" }).locator("tbody tr").count(), 30);
  assert.equal(await chart.isVisible(), false);
  await page.getByTestId("aws-daily-chart-table").click();
});

test("the panels are arranged by the person, and a link opens the page as they left it", async () => {
  const shown = () => page.locator("#awsCosts .aws-grid > section").evaluateAll((panels) => panels.map((panel) => (panel as HTMLElement).dataset.testid!.replace("aws-panel-", "")));
  const [month, watched, live, ...rest] = await shown();
  await page.getByTestId("aws-arrange").click();
  await page.getByTestId("aws-hide-regions").click();
  await page.getByTestId("aws-add-alerts").click();
  await page.getByTestId(`aws-earlier-${live}`).click();
  await page.getByTestId(`aws-earlier-${live}`).click();
  await page.getByTestId("aws-width-alerts").click();
  await page.getByTestId("aws-arrange-save").click();
  await page.getByTestId("aws-arrange").waitFor();
  const wanted = [live, month, watched, ...rest.filter((id) => id !== "regions"), "alerts"];
  assert.deepEqual(await shown(), wanted);
  await page.goto(`${app.node.url}/?projectId=${app.project.id}&awsCosts=overview`);
  await page.getByTestId("aws-forecast-total").waitFor();
  assert.deepEqual(await shown(), wanted);
  assert.match(await page.getByTestId("aws-panel-alerts").getAttribute("class") ?? "", /\bfull\b/);
});

test("alerts are put into words or chosen, and one that is raised reaches the open page with the new rate", async () => {
  const rule = (words: string) => page.getByTestId("aws-rules-item").filter({ hasText: words }).waitFor();
  await tab("alerts");
  await page.getByTestId("aws-rules-add").click();
  await page.getByTestId("aws-rule-draft-words").fill("Tell me when EC2 costs more than 50 dollars a day");
  await page.getByTestId("aws-rule-draft").click();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[data-testid="aws-rule-name"]')?.value === "EC2 over $50 a day");
  await page.getByTestId("aws-rules-save").click();
  await rule("Spending for Elastic Compute Cloud today reaches $50.00");
  await page.getByTestId("aws-rules-add").click();
  await page.getByTestId("aws-rule-kind").selectOption("resource");
  await page.getByTestId("aws-rule-text").fill("p5");
  await page.getByTestId("aws-rules-save").click();
  await page.getByText("Give the alert a name").waitFor();
  await page.getByTestId("aws-rule-name").fill("Big machines");
  await page.getByTestId("aws-rules-save").click();
  await rule("Something new runs that matches “p5”");
  await tab("overview");
  assert.match(await text("aws-live-rate"), /^\$\d\.\d\d an hour$/);
  // Five dollars would take such a machine five minutes, and a cent takes it a second.
  const { rules } = (await app.costsOf()).settings;
  await app.save({ anomalies: { minUsdPerDay: 0.01, minPercent: 1000 }, rules: rules.map((item: any) => item.condition.kind === "anomaly" ? { ...item, condition: { kind: "anomaly", minUsd: 0.01 } } : item) });
  app.fake.account.instances.push({ region: "eu-central-1", id: "i-0big", type: "p5.48xlarge", name: "experiment" });
  app.fake.account.prices["EUC1-BoxUsage:p5.48xlarge"] = 60;
  await app.ask({ action: "check", accounts: [] });
  const raised = page.locator(".toast", { hasText: "an hour" });
  await raised.waitFor(READING);
  await page.getByTestId("aws-live-rate").filter({ hasText: /^\$6\d\.\d\d an hour$/ }).waitFor();
  // Spending is unusual once it has really cost that much more. That is told in the same notice, which stays until somebody takes it away.
  await page.locator('[data-testid="aws-check"]:enabled').waitFor(READING);
  await app.ask({ action: "check", accounts: [] });
  await raised.filter({ hasText: /an hour instead of about .* more so far.* Before that: / }).waitFor(READING);
  await raised.getByRole("button", { name: "Show" }).click();
  await page.getByTestId("aws-alerts").getByText("experiment started: +$60.00 an hour").waitFor();
  await page.getByTestId("aws-alerts").getByText(/Costs jumped to \$6\d\.\d\d an hour/).waitFor();
  assert.equal(await page.getByTestId("aws-tab-alerts").getAttribute("aria-pressed"), "true");
  // The left bar has it too, and leads to that very alert.
  await tab("overview");
  await page.getByTestId("foot-alerts").click();
  const listed = page.getByTestId("foot-alerts-list").getByTestId("bar-alert").filter({ hasText: "experiment started" });
  assert.match(await listed.innerText(), /Internal Assistant/);
  await listed.click();
  await page.locator('[data-testid="aws-alerts"] .pointed').getByText("experiment started").waitFor();
  await listed.waitFor({ state: "detached" });
  // The list is shortened without leaving the page.
  if (!await page.getByTestId("foot-alerts-list").isVisible()) await page.getByTestId("foot-alerts").click();
  const jumped = page.getByTestId("foot-alerts-list").locator(".bar-alert", { hasText: "Costs jumped" });
  await jumped.getByTestId("bar-alert-close").click();
  await jumped.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  assert.equal(await page.getByTestId("aws-tab-alerts").isVisible(), true);
});

test("everything that is told has its date and time, and can be dismissed and put back", async () => {
  await tab("overview");
  const TIME = /\b\d{1,2}\b.* \d{2}:\d{2}/, findings = page.locator(".aws-analysis .aws-event"), first = findings.first(), count = await findings.count(), title = await first.locator("strong").innerText();
  assert.match(await first.locator("small").innerText(), /Jan 2|2 Jan/, "the AI found when it happened");
  for (const words of await page.locator(".aws-analysis .aws-event:not(:first-child) small, [data-testid=aws-changes] small, [data-testid=aws-last-alerts] .aws-event small:first-of-type").allInnerTexts()) assert.match(words, TIME);
  const items = page.locator(".aws-panel .aws-event:visible"), buttons = items.getByTestId("aws-dismiss");
  assert.equal(await buttons.count(), await items.count());
  if (process.env.JOINT_BOB_TEST_SHOT) { await first.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.JOINT_BOB_TEST_SHOT}-dismiss.png` }); }
  await first.getByTestId("aws-dismiss").click();
  await findings.filter({ hasText: title }).waitFor({ state: "detached" });
  assert.equal(await findings.count(), count - 1);
  await page.locator(".toast", { hasText: `Dismissed “${title}”` }).getByRole("button", { name: "Undo" }).click();
  await findings.filter({ hasText: title }).waitFor();
});

test("what looks suspicious is listed with who did it, from where and what happened, and can be told of on its own", async () => {
  await tab("overview");
  await page.getByTestId("aws-anomalies").getByText("acts from an unknown address").waitFor();
  await page.getByTestId("aws-anomalies-more").click();
  const found = page.getByTestId("aws-found"), listed = (words: string) => found.locator(".aws-event", { hasText: words }).count(), theft = found.getByRole("listitem").filter({ has: page.locator("strong", { hasText: "engineer / noam read 5 secrets for the first time" }) });
  assert.match(await theft.innerText(), /secretsmanager · eu-central-1 · from 185\.220\.101\.4\n+Somebody may be collecting .*\n+The AI: secrets: explained by the stand-in\.\n+5 events/);
  await theft.getByText("5 events").click();
  await theft.getByText("GetSecretValue prod/payments").waitFor();
  assert.equal(await listed("AWS Glue"), 1);
  await page.getByTestId("aws-found-only-security").click();
  assert.deepEqual([await listed("AWS Glue"), await listed("First use of rekognition"), await theft.count()], [0, 0, 1]);
  await page.getByTestId("aws-found-only-cost").click();
  assert.deepEqual([await listed("AWS Glue"), await listed("First use of rekognition"), await theft.count()], [1, 1, 0]);

  await tab("alerts");
  await page.getByTestId("aws-rules-add").click();
  await page.getByTestId("aws-rule-name").fill("Databases");
  await page.getByTestId("aws-rule-kind").selectOption("suspicion");
  await page.getByTestId("aws-rule-severity").selectOption("high");
  await page.getByTestId("aws-rule-suspicion-database").check();
  await page.getByTestId("aws-rules-save").click();
  await page.getByTestId("aws-rules-item").filter({ hasText: "Something suspicious that is serious, of these kinds: Databases" }).waitFor();
});

/** Opens the editor of the only account, and saves it. */
const editAccount = async () => { await tab("settings"); await rested(page); await page.getByTestId("aws-followed-edit").click(); }, saveAccount = async () => { await rested(page); await page.getByTestId("aws-followed-save").click(); };
const accountSaved = () => page.getByTestId("aws-followed-editor").waitFor({ state: "detached" });

test("the look for suspicious activity is told whom to expect, and says when it is switched off", async () => {
  const security = async () => (await app.costsOf()).settings.accounts[0].security;
  await editAccount();
  await page.getByTestId("aws-security-expected").fill("terraform, 203.0.113.0/40");
  await saveAccount();
  await page.locator(".toast", { hasText: "A range of addresses looks like" }).waitFor();
  assert.equal(app.refusals.splice(0).length, 1);
  await page.getByTestId("aws-security-expected").fill("terraform, 203.0.113.0/24");
  await saveAccount();
  await accountSaved();
  assert.deepEqual(await security(), { enabled: true, instant: true, expected: ["terraform", "203.0.113.0/24"] });
  await editAccount();
  await page.getByTestId("aws-security-on").uncheck();
  await saveAccount();
  await accountSaved();
  await tab("anomalies");
  await page.getByTestId("aws-security-settings").click();
  await page.getByTestId("aws-security-on").check();
  await saveAccount();
  await accountSaved();
  await tab("anomalies");
  await page.getByTestId("aws-security-off").waitFor({ state: "hidden" });
  assert.equal((await security()).enabled, true);
});

test("what happens is told within seconds: the settings say how well that works, and what stays in AWS when it is switched off", async () => {
  const account = page.getByTestId("aws-followed-item"), works = account.filter({ hasText: /What happens in \d+ regions is here mostly within ten seconds\./ });
  await tab("settings");
  await works.waitFor(READING);
  await tab("anomalies");
  assert.equal(await text("aws-security-delay"), "What people and programs do is here mostly within ten seconds.");
  app.fake.refused.add("sqs:* in eu-west-1");
  await app.ask({ action: "set-up-instant", account: (await app.costsOf()).accounts[0].id });
  await tab("settings");
  await account.filter({ hasText: /From 1 region it comes later\. eu-west-1: .*not authorized to perform: sqs:/ }).waitFor(READING);
  app.fake.refused.clear();
  await editAccount();
  await page.getByTestId("aws-instant-again").click();
  await page.getByTestId("aws-followed-cancel").click();
  await account.filter({ hasText: "it comes later" }).waitFor({ state: "detached", ...READING });

  await editAccount();
  await page.getByTestId("aws-followed-editor").getByTestId("aws-security-instant").uncheck();
  app.fake.refused.add("events:DeleteRule in eu-west-1");
  await saveAccount();
  await page.locator(".toast", { hasText: /This is still in AWS\. joint-bob-events-[0-9a-f]{8} in AWS account 111122223333: the rule and the queue in eu-west-1/ }).waitFor();
  app.fake.refused.clear();
  await app.save({ monthlyBudgetUsd: 1500 });
  assert.equal(app.fake.made.empty(), true, "the next save removes the rest");
  await tab("anomalies");
  await page.getByTestId("aws-security-delay").filter({ hasText: "one to three minutes after it happened" }).waitFor();
  await page.getByTestId("aws-security-instant-settings").click();
  await page.getByTestId("aws-followed-editor").waitFor();
  await page.getByTestId("aws-followed-cancel").click();
});

test("events to be told of are ticked in a list or named, and one that comes says how long after it happened", async () => {
  const editor = page.getByTestId("aws-rules-editor");
  await tab("alerts");
  await page.getByTestId("aws-rules-add-events").click();
  await page.getByTestId("aws-rules-save").click();
  await editor.getByText("Choose what has to happen").waitFor();
  await page.getByTestId("aws-events-0").click();
  await editor.getByLabel("A role is created").check();
  await page.getByTestId("aws-events-3").click();
  await editor.getByLabel("A bucket is created").check();
  await page.getByTestId("aws-rule-names").fill("states:CreateStateMachine");
  await page.getByTestId("aws-rules-save").click();
  const rule = page.getByTestId("aws-rules-item").filter({ hasText: "One of these is done: A role is created; A bucket is created; states:CreateStateMachine." });
  await rule.waitFor();
  assert.deepEqual((await app.costsOf()).settings.rules.at(-1).condition, { kind: "event", names: ["iam:CreateRole", "s3:CreateBucket", "states:CreateStateMachine"], actor: "" });
  await rule.getByTestId("aws-rules-edit").click();
  assert.deepEqual([await editor.getByLabel("A role is created").isChecked(), await page.getByTestId("aws-rule-names").inputValue()], [true, "states:CreateStateMachine"]);
  assert.deepEqual(await editor.locator("details").evaluateAll((groups) => groups.map((group) => (group as HTMLDetailsElement).open)), [true, false, false, true, false, false, false, false], "a group with something chosen is open");
  await page.getByTestId("aws-rules-cancel").click();
});

test("a service leads to what it is made of, and the bill opens up by region too", async () => {
  await tab("overview");
  await page.getByTestId("aws-ranked-services").getByRole("button").first().click();
  await page.locator("#awsCosts .aws-part").first().waitFor();
  assert.match(await text("aws-breakdown"), /EUC1-BoxUsage/);
  await page.getByTestId("aws-dimension-region").click();
  await page.getByTestId("aws-breakdown-row").filter({ hasText: "eu-central-1" }).waitFor();
  await page.getByTestId("aws-period").selectOption("last-7-days");
  await page.getByTestId("aws-breakdown-total").filter({ hasText: /last 7 days/i }).waitFor();
  await tab("activity");
  await page.getByTestId("aws-activity-only-event").click();
  await page.getByTestId("aws-activity").getByText("engineer / dana: RunInstances").waitFor();
});

test("a report is made, opens as a page of its own and downloads as a table", async () => {
  await tab("reports");
  await page.getByTestId("aws-report-name").fill("Costs of the team");
  await page.getByTestId("aws-report-make").click();
  const report = page.getByTestId("aws-report").filter({ hasText: "Costs of the team" });
  await report.waitFor();
  const [opened] = await Promise.all([page.context().waitForEvent("page"), report.getByTestId("aws-report-open").click()]);
  await opened.getByRole("heading", { name: "Costs of the team" }).waitFor();
  assert.ok(await opened.locator("svg").count() >= 2, "its charts are drawn");
  await opened.close();
  const [download] = await Promise.all([page.waitForEvent("download"), report.getByTestId("aws-report-csv").click()]);
  assert.match(download.suggestedFilename(), /^Costs-of-the-team-.*\.csv$/);
});

test("Settings lists the projects whose costs are followed, and opens them", async () => {
  await page.getByTestId("aws-close").click();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-aws-costs").click();
  const row = page.getByTestId("aws-cost-project-row").filter({ hasText: app.project.name });
  await row.waitFor();
  assert.match(await row.innerText(), /\$[\d,.]+ this month, heading for \$[\d,]+ with a budget of \$1,500\. Account 111122223333\./);
  await row.getByTestId("aws-cost-project-open").click();
  await page.getByTestId("aws-costs").waitFor();
  await page.locator("#settingsDialog").waitFor({ state: "hidden" });
});

/** Every view, with the longest form of it open. */
const VIEWS: Record<string, (on: Page) => Promise<void>> = {
  overview: async () => undefined, activity: async () => undefined,
  breakdown: async (on) => { await on.locator("#awsCosts .aws-open").first().click(); },
  anomalies: async (on) => { await on.getByTestId("aws-found").locator("summary").first().click(); await on.getByTestId("aws-looked").click(); },
  alerts: async (on) => { await on.getByTestId("aws-rules-edit").nth(1).click(); },
  reports: async (on) => { await on.getByTestId("aws-plans-add").click(); },
  settings: async (on) => {
    await on.getByTestId("aws-followed-edit").click();
    await on.getByTestId("aws-followed-editor").getByTestId("aws-security-instant").check();
    await on.getByTestId("aws-kill-on").check();
    await on.getByTestId("aws-followed-add").click();
    // What is in a closed part has no colours to measure.
    for (const part of await on.locator("#awsCosts summary").all()) await part.click();
  },
};

test("Bob knows the page and is in reach on it, and another place takes its room", async () => {
  await tab("overview");
  await page.getByRole("button", { name: "Ask Bob", exact: true }).click();
  assert.equal(await text("bob-sees"), "Bob sees: Control panel · Internal Assistant");
  await page.getByTestId("control-chat-input").fill("open the costs page");
  await page.keyboard.press("Enter");
  await page.getByTestId("usage-dialog").waitFor();
  await page.getByTestId("aws-costs").waitFor({ state: "hidden" });
  await page.getByTestId("control-chat-input").fill("open control panel");
  await page.keyboard.press("Enter");
  await page.getByTestId("aws-forecast-total").waitFor();
  await page.goto(`${app.node.url}/?projectId=${app.project.id}&awsCosts=overview`);
  await page.getByTestId("aws-forecast-total").waitFor();

  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=overview`, PHONE);
  await phone.getByTestId("aws-forecast-total").waitFor();
  await tab("settings", phone);
  const [save, bob] = await Promise.all([phone.getByTestId("aws-settings-save"), phone.getByTestId("aws-costs").getByRole("button", { name: "Ask Bob", exact: true })].map(async (control) => (await control.boundingBox())!));
  assert.ok(save.x + save.width <= bob.x, "Bob's button does not cover Save");
  await phone.context().close();
});

test("everything fits and can be read on a phone and a desktop, in every theme", async () => {
  const phone = await app.enter("/", PHONE);
  await phone.getByTestId("bar-project-costs").waitFor({ state: "attached" });
  await phone.getByTestId("focus-controls-button").tap();
  await phone.getByTestId("focus-control-panel").tap();
  await phone.getByTestId("aws-forecast-total").waitFor();
  await arrived(phone);
  const { x, y, width, height } = (await phone.getByTestId("aws-costs").boundingBox())!;
  assert.deepEqual([x, y, width, height], [0, 0, PHONE.viewport.width, PHONE.viewport.height], "a phone gets the whole screen");
  for (const [view, open] of Object.entries(VIEWS)) {
    await Promise.all([page, phone].map(async (on) => { await tab(view, on); await open(on); }));
    const small = await phone.evaluate(() => [...document.querySelectorAll<HTMLElement>("#awsCosts :is(button, a, select, summary, input:not([type=checkbox]))")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid ?? control.textContent));
    assert.deepEqual(small, [], `${view}: controls a finger cannot hit`);
    for (const [name, theme, palette] of view === "overview" ? THEMES : THEMES.filter(([id]) => id === "light" || id === "dark")) {
      const found = await Promise.all([page, phone].map(async (on) => { await setTheme(on, theme, palette); await coloured(on); return [...await auditFit(on, ["#awsCosts .aws-body"]), ...await auditContrast(on, ["#awsCosts"])]; }));
      assert.deepEqual(found, [[], []], `${view} in ${name}`);
    }
  }
  await phone.context().close();
});

test("someone who did not set the costs up sees them, and nothing to change them with", async () => {
  const { as, own, person } = await app.member("bea");
  await app.save({}, { projectId: own, key: await app.saveKey(as, "The shop's key"), as });
  app.giveAway(own);
  const reader = await app.enter(`/?projectId=${own}&awsCosts=overview`, undefined, person);
  await reader.getByTestId("aws-forecast-total").filter({ hasText: "$" }).waitFor(READING);
  const visible = async (...ids: string[]) => Promise.all(ids.map((id) => reader.getByTestId(id).first().isVisible()));
  assert.deepEqual(await visible("aws-tab-settings", "aws-arrange", "aws-check", "aws-analyse", "aws-question", "aws-set-budget", "aws-change-accounts"), Array(7).fill(false));
  await tab("alerts", reader);
  await reader.getByTestId("aws-rules-item").first().waitFor();
  assert.deepEqual(await visible("aws-rules-add", "aws-rules-add-events", "aws-rules-edit"), [false, false, false]);
  assert.equal(await reader.getByTestId("aws-rules-enabled").first().isDisabled(), true);
  await tab("reports", reader);
  assert.deepEqual(await visible("aws-report-make", "aws-plans-add"), [false, false]);
  await reader.context().close();
});

test("stopping forgets everything and leads back to the start", async () => {
  await tab("settings");
  await page.getByTestId("aws-remove").click();
  assert.notEqual(await app.ask({ action: "status" }), null, "it asks once more");
  await page.getByTestId("aws-remove").click();
  await page.getByTestId("aws-tab-overview").waitFor({ state: "hidden" });
  await page.getByTestId("aws-choice").waitFor();
  assert.equal(await app.ask({ action: "status" }), null);
  await page.getByTestId("bar-project-costs").waitFor({ state: "detached" });
  assert.deepEqual([app.errors, app.refusals], [[], []], "no page had an error");
});
