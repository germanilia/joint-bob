// Monitors on the Control panel: a person chooses which resources to have watched and what counts as a problem with them, looks
// before anything is saved, and sees below each monitor what it watches and how that is. AWS is a stand-in (../fake-aws.ts).
import assert from "node:assert/strict";
import test, { after, afterEach, before } from "node:test";
import type { Page } from "playwright-core";
import { arrived, becomes, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

const HOME = "eu-central-1", OUTDATED = "The cluster platform runs Kubernetes 1.34, which is out of standard support", SUPPORT = "AWS charges extra for its version of Kubernetes, or will within 30 days";
let app: CostsApp, page: Page;
const at = (testid: string, on = page) => on.getByTestId(testid);
const item = (name: string, on = page) => at("aws-rules-item", on).filter({ hasText: name });
/** The newest alert that says this. */
const row = (text: string, on = page) => at("aws-alerts", on).locator(".aws-event").filter({ hasText: text }).first();
const rules = async (): Promise<any[]> => (await app.costsOf()).settings.rules;
const looks = (on = page) => at("aws-looks", on).locator(".aws-look");
/** What counts as a problem in the form: each sentence with its numbers, and whether it is ticked. */
const sentences = () => looks().evaluateAll((lines) => lines.map((line): [string, boolean] => [[...line.querySelector("span")!.childNodes].map((part) => part instanceof HTMLInputElement ? part.value : part instanceof HTMLLabelElement ? part.textContent : "").join(""), line.querySelector<HTMLInputElement>("[type=checkbox]")!.checked]));
const editorSays = (words: string) => at("aws-rules-editor").getByRole("alert").getByText(words, { exact: true }).waitFor();
const outcome = (on = page) => at("aws-rule-look-outcome", on);

async function readAgain(): Promise<void> {
  const isIdle = async () => !(await app.costsOf()).working.check;
  await becomes(isIdle, true, READING);
  await app.ask({ action: "check", accounts: [] });
  await becomes(isIdle, true, READING);
}
async function lookNow(says: string, on = page): Promise<void> {
  await rested(on);
  await at("aws-rule-look", on).click();
  await outcome(on).getByText(says, { exact: true }).waitFor();
}
async function saveForm(): Promise<void> {
  await rested(page);
  await at("aws-rules-save").click();
}

before(async () => {
  app = await startCostsApp();
  const key = await app.saveKey(app.session, "Production costs");
  await app.save({ rules: [], widgets: [{ id: "alerts", width: "full" }] }, { key });
  await becomes(async () => { const { live, working } = await app.costsOf(); return Boolean(live && !working.check); }, true, READING);
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`);
  await arrived(page);
  await openTab(page, "alerts");
});
after(async () => { await app?.close(); });
afterEach(() => page.unrouteAll({ behavior: "ignoreErrors" }));

test("a monitor of EKS is added by saying what counts as a problem, looks before it is saved, and says below its name what it watches", async () => {
  await at("aws-rules-add-monitor").click();
  assert.deepEqual([await at("aws-rule-kind").inputValue(), await at("aws-rule-type").inputValue(), await at("aws-rule-name").getAttribute("placeholder")], ["health", "eks", "EKS clusters"]);
  assert.deepEqual(await sentences(), [["AWS reports a problem with a cluster or its nodes", true], ["Pods find no machine to run on for 15 minutes", true], ["A node group has fewer machines than it wants for 15 minutes", true], ["Pods keep crashing for 15 minutes", true], ["Nodes have failed for 15 minutes", true],
    [SUPPORT, true], ["A node group is at its maximum for 60 minutes", false], ["A cluster with its machines costs more than $5 an hour for 15 minutes", false]]);
  assert.ok((await looks().nth(1).boundingBox())!.height < 40, "the number stands in its sentence");
  await lookNow("Watches 1 EKS cluster: platform. Nothing is wrong right now.");
  assert.deepEqual(await rules(), [], "nothing is saved before the person says so");
  await looks().filter({ hasText: "Pods keep crashing" }).locator("label").first().click();
  await at("aws-look-nodes").uncheck();
  await page.getByRole("spinbutton", { name: "pods find no machine to run on for … minutes" }).fill("30");
  await saveForm();
  await item("EKS clusters").waitFor();
  const [{ name, condition }] = await rules();
  assert.deepEqual([name, condition], ["EKS clusters", { kind: "health", type: "eks", names: [], checks: { problem: {}, pending: { minutes: 30 }, short: { minutes: 15 }, support: {} } }]);
  await item("EKS clusters").getByText(`Something is wrong with EKS clusters: AWS reports a problem with a cluster or its nodes; pods find no machine to run on for 30 minutes; a node group has fewer machines than it wants for 15 minutes; ${SUPPORT}.`, { exact: true }).waitFor();
  await item("EKS clusters").getByText("Watches 1 EKS cluster: platform. Nothing is wrong now.", { exact: true }).waitFor(READING);
});

test("every type has its own sentences, and what cannot be is said with the sentence it is in", async () => {
  await at("aws-rules-add-monitor").click();
  await at("aws-rule-type").selectOption("databases");
  assert.equal(await at("aws-rule-name").getAttribute("placeholder"), "RDS databases", "it needs no name of its own");
  assert.deepEqual((await sentences()).map(([words]) => words), ["AWS reports a problem with a database, such as a full disk", "Less than 5 GB is free for 15 minutes", "The CPU of a database is above 90% for 30 minutes", "A database costs more than $5 an hour for 15 minutes"]);
  await at("aws-look-space-minutes").fill("0");
  await saveForm();
  await editorSays("“less than 5 GB is free for … minutes” takes a whole number from 1 to 1,440");
  await at("aws-look-space-minutes").fill("20");
  await at("aws-rule-names").fill("orders");
  await lookNow("Watches 1 RDS database: orders. Nothing is wrong right now.");
  for (const id of ["state", "space", "cpu"]) await at(`aws-look-${id}`).uncheck();
  await saveForm();
  await editorSays("Choose at least one thing that counts as a problem");
  await at("aws-rule-type").selectOption("queues");
  await lookNow("No SQS queue was found, so there is nothing to watch yet. It begins by itself as soon as there is one.");
  await at("aws-rules-cancel").click();
  assert.equal((await rules()).length, 1);
});

test("what a monitor tells of comes with what to do, and one press leaves out the resource or that one thing", async () => {
  app.fake.account.kubernetesVersions = [{ version: "1.34", status: "EXTENDED_SUPPORT", standardUntil: "2026-12-02", extendedUntil: "2027-12-02" }];
  await readAgain();
  await row(OUTDATED).waitFor(READING);
  await item("EKS clusters").getByText("Watches 1 EKS cluster: platform. 1 problem now.", { exact: true }).waitFor();
  await row(OUTDATED).getByText("Upgrade it while you can still choose the day.").waitFor();
  assert.deepEqual(await row(OUTDATED).getByTestId("aws-step").allInnerTexts(), ["Plan the upgrade"]);
  await row(OUTDATED).getByTestId("aws-quiet").click();
  assert.deepEqual(await at("aws-quiet-choice").allInnerTexts(), ["anything about platform", `“${SUPPORT}”, for all of them`, "anything: switch this alert off"]);
  await at("aws-quiet-choice").nth(1).click();
  await row(OUTDATED).waitFor({ state: "detached" });
  assert.deepEqual(Object.keys((await rules())[0].condition.checks), ["problem", "pending", "short"]);
  await page.locator(".toast", { hasText: "Suppressed" }).getByRole("button", { name: "Undo" }).click();
  await row(OUTDATED).waitFor(READING);
  await row(OUTDATED).getByTestId("aws-quiet").click();
  await at("aws-quiet-choice").first().click();
  await row(OUTDATED).waitFor({ state: "detached" });
  assert.deepEqual((await rules())[0].condition.except, ["platform"]);
  await item("EKS clusters").getByText("No EKS cluster was found").waitFor(READING);
  await item("EKS clusters").getByTestId("aws-suppressed-entry").click();
  await row(OUTDATED).waitFor(READING);
});

test("any metric of CloudWatch can be watched by its name and its dimensions", async () => {
  app.fake.account.databaseUse.push({ region: HOME, name: "mails", metric: "Shop|QueueLength", at: () => 250 }, { region: HOME, name: "photos", metric: "Shop|QueueLength", at: () => 20 });
  await at("aws-rules-add").click();
  await at("aws-rule-kind").selectOption("metric");
  await saveForm();
  await editorSays("Give the alert a name");
  await at("aws-rule-name").fill("Queues of the shop");
  await saveForm();
  await editorSays("Fill in “Namespace”");
  for (const [field, value] of Object.entries({ namespace: "Shop", metric: "QueueLength", by: "Queue", limit: "100" })) await at(`aws-rule-${field}`).fill(value);
  await at("aws-rule-stat").selectOption("Maximum");
  await lookNow("Watches QueueLength of mails and photos.");
  assert.deepEqual((await outcome().innerText()).split("\n").filter(Boolean).slice(1), ["QueueLength of mails: 250", "You are told of it once it has lasted as long as you say above."]);
  await saveForm();
  await item("Queues of the shop").getByText("The highest value of QueueLength (Shop) is above 100 for 15 minutes.", { exact: true }).waitFor();
  await row("QueueLength of mails: 250").waitFor(READING);
  assert.equal(await row("QueueLength of photos").count(), 0);
  await row("QueueLength of mails: 250").getByTestId("aws-quiet").click();
  assert.deepEqual(await at("aws-quiet-choice").allInnerTexts(), ["anything about mails", "whatever lasts less than 30 minutes", "anything: switch this alert off"]);
  await at("aws-tune-cancel").click();
});

test("an alert that is made a monitor keeps what it told before, and a machine with an earlier version shows its alerts without monitors", async () => {
  const [, queues] = await rules(), spent = { ...queues, id: crypto.randomUUID(), name: "Spent today", condition: { kind: "spend", period: "day", usd: 0.01, service: "" } };
  await app.save({ rules: [...await rules(), spent] });
  await readAgain();
  await row("Cost today").waitFor(READING);
  await item("Spent today").getByTestId("aws-rules-edit").click();
  await at("aws-rule-kind").selectOption("health");
  await at("aws-rule-type").selectOption("groups");
  await saveForm();
  await item("Spent today").getByText("No Auto Scaling group was found").waitFor(READING);
  await row("Cost today").getByTestId("aws-quiet").click();
  assert.deepEqual(await at("aws-quiet-choice").allInnerTexts(), ["anything: switch this alert off"]);
  await at("aws-tune-cancel").click();
  await page.route("**/api/aws-costs?*", async (route) => {
    const response = await route.fetch(), body = await response.json();
    delete body.costs?.monitors;
    await route.fulfill({ response, json: body });
  });
  await page.evaluate((detail) => { dispatchEvent(new CustomEvent("aws-costs-changed", { detail })); }, app.project.id);
  await item("EKS clusters").getByText("Watches").waitFor({ state: "detached" });
  assert.equal(await item("EKS clusters").count(), 1);
});

test("on a phone the sentences fit, their fields are large enough for a finger, and all of it can be read in every theme", async () => {
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`, PHONE);
  await arrived(phone);
  await openTab(phone, "alerts");
  await item("EKS clusters", phone).getByTestId("aws-rules-edit").click();
  await lookNow(OUTDATED, phone);
  await rested(phone);
  const parts = ["[data-testid=aws-rules-editor]", "[data-testid=aws-rules]"];
  for (const [name, theme, palette] of THEMES) {
    await setTheme(phone, theme, palette);
    await coloured(phone);
    assert.deepEqual([...await auditFit(phone, parts), ...await auditContrast(phone, parts)], [], name);
  }
  for (const number of await looks(phone).locator("input[type=number]").all()) assert.ok((await number.boundingBox())!.height >= 44);
  await phone.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals], [[], []]); });
