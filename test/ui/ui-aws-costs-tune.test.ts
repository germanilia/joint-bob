// The pencil beside what somebody is told about: the alert behind it is changed right there, in the person's own words, and
// tried on the alerts it raised before it is saved. AWS and the AI are stand-ins (../fake-aws.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, before } from "node:test";
import type { Page, Route } from "playwright-core";
import { arrived, becomes, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

let app: CostsApp, page: Page;
const at = (testid: string, on = page) => on.getByTestId(testid);
const box = (on = page) => at("aws-tune-box", on), words = (on = page) => at("aws-tune-draft-words", on);
/** A row of a list; the alerts that were raised are in the list of the Alerts tab. */
const row = (text: string | RegExp, list = "aws-alerts", on = page) => at(list, on).locator(".aws-event").filter({ hasText: text });
const DAY = /costs \$[\d.]+ a day instead of/, HOUR = /costs \$[\d.]+ an hour instead of/;
const ruleNamed = async (name: string) => (await app.costsOf()).settings.rules.find((rule: { name: string }) => rule.name === name);
const isFocused = (control: ReturnType<typeof at>) => control.evaluate((node) => document.activeElement === node);
/** What the rows say about the last try: the first words of each, and its verdict. */
const verdicts = (list = "aws-alerts") => at(list).locator(".aws-event:has(.aws-verdict)").evaluateAll((rows) => Object.fromEntries(rows.map((item) => [/a day|an hour|\w+ started/.exec(item.querySelector("strong")!.innerText)![0], item.querySelector<HTMLElement>(".aws-verdict")!.innerText])));

/** Has AWS read once more, after what is being read now. */
async function readAgain(): Promise<void> {
  const isIdle = async () => !(await app.costsOf()).working.check;
  await becomes(isIdle, true, READING);
  await app.ask({ action: "check", accounts: [] });
  await becomes(isIdle, true, READING);
}

/** Starts machines, each of which is told. */
async function start(...names: string[]): Promise<void> {
  for (const name of names) app.fake.account.instances.push({ region: "eu-central-1", id: `i-0${name}`, type: name === "experiment" ? "p5.48xlarge" : "m6i.large", name });
  await readAgain();
  const { alerts } = await app.costsOf();
  assert.deepEqual(names.filter((name) => !alerts.some(({ title }: { title: string }) => title.startsWith(`${name} started`))), []);
}

async function say(what: string): Promise<void> {
  await words().fill(what);
  await words().press("Enter");
}
const effect = (says: string) => at("aws-tune-effect").getByText(says, { exact: true }).waitFor();

/** Answers what the page asks to have tried in another way. */
const answerTries = (how: (route: Route) => Promise<void>) => page.route("**/api/aws-costs?*", (route) => route.request().postData()?.includes('"try-alert"') ? how(route) : route.fallback());

before(async () => {
  app = await startCostsApp();
  const key = await app.saveKey(app.session, "Production costs");
  await app.save({ monthlyBudgetUsd: 1500, widgets: [{ id: "alerts", width: "full" }] }, { key });
  await becomes(async () => { const { anomalies, alerts, working } = await app.costsOf(); return Boolean(anomalies.length && alerts.length && !working.check); }, true, READING);
  // Five dollars would take such a machine five minutes, and a cent takes it a second.
  const { rules } = (await app.costsOf()).settings, [unusual] = rules.filter(({ condition }: any) => condition.kind === "anomaly");
  await app.save({ anomalies: { minUsdPerDay: 0.01, minPercent: 1000 }, rules: [...rules.filter((rule: any) => rule !== unusual), { ...unusual, condition: { kind: "anomaly", minUsd: 0.01 } }, { ...unusual, id: randomUUID(), name: "New machines", condition: { kind: "resource", text: "", minUsdPerHour: 0 } }] });
  app.fake.account.prices["EUC1-BoxUsage:p5.48xlarge"] = 60;
  await start("experiment", "batch");
  // Spending is unusual once it has really cost that much more.
  await readAgain();
  assert.equal((await app.costsOf()).alerts.filter(({ rule }: { rule: string }) => rule === "Unusual spending").length, 2);
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`);
  await arrived(page);
  await openTab(page, "alerts");
  await row(HOUR).waitFor(READING);
});
after(async () => { await app?.close(); });
afterEach(() => page.unrouteAll({ behavior: "ignoreErrors" }));

test("the pencil of a raised alert is about the alert that raised it, whatever is being edited beside it", async () => {
  await at("aws-rules-item").filter({ hasText: "Costs jump" }).getByTestId("aws-rules-edit").click();
  await at("aws-rules-editor").waitFor();
  await row(HOUR).getByTestId("aws-tune").click();
  await box().getByText("The alert “Unusual spending”").waitFor();
  await box().getByText("Unusual spending, once it has cost $0.0100 more than usual. Tells you in Joint Bob and by push.").waitFor();
  assert.ok(await row(HOUR).evaluate((item) => item.nextElementSibling?.matches('[data-testid="aws-tune-box"]')), "it is right below");
  assert.ok(await isFocused(words()), "the person can write at once");
  assert.ok(await at("aws-tune-save").isHidden(), "nothing was changed yet");
  assert.deepEqual([await at("aws-rule-name").inputValue(), await at("aws-rules-editor").count()], ["Costs jump", 1], "what is open there stays");
  await row(/batch started/).getByTestId("aws-tune").click();
  await box().getByText("The alert “New machines”").waitFor();
  assert.equal(await box().count(), 1);
});

test("what the person says is tried on the alerts it raised, and nothing is saved before they say so", async () => {
  const { rules } = (await app.costsOf()).settings;
  await row(DAY).getByTestId("aws-tune").click();
  const asked = page.waitForRequest((request) => Boolean(request.postData()?.includes('"draft"')));
  await say("only from 5 dollars");
  const { rule, issue } = (await asked).postDataJSON();
  assert.deepEqual([rule.name, rule.condition], ["Unusual spending", { kind: "anomaly", minUsd: 0.01 }]);
  assert.match(issue, /costs \$[\d.]+ a day instead of about/, "the AI is told what “this” is");
  await box().getByText(/^Changed: Unusual spending, once it has cost \$5\.00 more than usual\. .*Check it before you save\.$/).waitFor();
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  assert.deepEqual(await verdicts(), { "a day": "It would still have come", "an hour": "It would not have come" });
  await say("and not for the experiment");
  await box().getByText(/^Changed: .*\$5\.00 more than usual, but not for experiment\./).waitFor();
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  await say("from 500 dollars");
  await effect("With this change, none of the 2 alerts it raised would have come.");
  assert.deepEqual(await verdicts(), { "a day": "It would not have come", "an hour": "It would not have come" });
  await words().fill("from 7 dollars");
  await at("aws-tune-save").click();
  await box().getByText("What you wrote is not in the alert yet. Press “Try it” first.").waitFor();
  assert.equal((await ruleNamed("Unusual spending")).condition.minUsd, 0.01);
  await rested(page);
  await at("aws-tune-draft").click();
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  await rested(page);
  await at("aws-tune-save").click();
  await box().waitFor({ state: "detached" });
  await page.locator(".toast", { hasText: "The alert “Unusual spending” is changed." }).waitFor();
  assert.deepEqual((await ruleNamed("Unusual spending")).condition, { kind: "anomaly", minUsd: 7, except: ["experiment"] });
  await at("aws-rules").getByText("Unusual spending, once it has cost $7.00 more than usual.", { exact: true }).waitFor();
  assert.deepEqual(await at("aws-rules").getByTestId("aws-suppressed-entry").allInnerTexts(), ["experiment ✕"]);
  assert.ok(await isFocused(row(DAY).getByTestId("aws-tune")), "the person goes on where they were");
  assert.deepEqual([await row(HOUR).count(), await row(DAY).count(), await verdicts()], [0, 1, {}], "what it would not tell any more is not listed");
  await app.save({ rules });
  await row(HOUR).waitFor();
});

test("it is the same beside what was found, and whoever changes nothing leaves everything as it was", async () => {
  await openTab(page, "anomalies");
  await row(DAY, "aws-found").first().getByTestId("aws-tune").click();
  await say("switch it off");
  await box().getByText(/^Changed: .*It is switched off\. Check it before you save\.$/).waitFor();
  await effect("With this change, none of the 2 alerts it raised would have come.");
  assert.deepEqual(await verdicts("aws-found"), { "a day": "Its alert would not have come", "an hour": "Its alert would not have come" });
  await at("aws-tune-cancel").click();
  await box().waitFor({ state: "detached" });
  assert.ok(await isFocused(row(DAY, "aws-found").first().getByTestId("aws-tune")));
  assert.deepEqual([await verdicts("aws-found"), (await ruleNamed("Unusual spending")).enabled], [{}, true]);
});

test("what comes in the meantime takes nothing from the person: the box stays in sight with what they write", async () => {
  await start("second", "third");
  await openTab(page, "overview");
  const list = at("aws-last-alerts").locator(".aws-event"), last = list.nth(4);
  await becomes(() => list.count(), 5);
  const title = await last.locator("strong").innerText();
  await last.getByTestId("aws-tune").click();
  await words().pressSequentially("not for the");
  await start("fourth");
  // It is on the next page of the list now, and so is what stood before it.
  await becomes(() => list.count(), (await app.costsOf()).alerts.length - 5);
  assert.equal(await box().evaluate((item) => item.previousElementSibling!.querySelector("strong")!.innerText), title);
  assert.ok(await isFocused(words()));
  await page.keyboard.type(" third");
  assert.equal(await words().inputValue(), "not for the third");
  await at("aws-tune-cancel").click();
  await openTab(page, "alerts");
});

test("an answer about earlier words is not taken for one about these, and one that does not come is told", async () => {
  await row(HOUR).getByTestId("aws-tune").click();
  let late: () => void = () => undefined, tries = 0;
  const later = new Promise<void>((resolve) => { late = resolve; });
  await answerTries(async (route) => {
    tries += 1;
    if (tries > 1) return route.fallback();
    const response = await route.fetch();
    await later;
    return route.fulfill({ response });
  });
  await say("from 500 dollars");
  await effect("Trying it on the alerts it raised…");
  await say("from 1 dollars");
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  const answered = page.waitForResponse((response) => Boolean(response.request().postData()?.includes('"minUsd":500')));
  late();
  await answered;
  await rested(page);
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  await answerTries((route) => route.fulfill({ status: 503, json: { error: "Dev node A did not answer" } }));
  await say("from 2 dollars");
  await page.locator(".toast", { hasText: "Dev node A did not answer" }).waitFor();
  await becomes(() => at("aws-tune-effect").innerText(), "");
  assert.deepEqual([await verdicts(), await at("aws-tune-save").isVisible()], [{}, true], "it can be saved all the same");
  await say("please fail");
  await page.locator(".toast", { hasText: "The model is not available" }).waitFor();
  assert.equal(await words().inputValue(), "please fail");
  await at("aws-tune-cancel").click();
  await row(HOUR).getByTestId("aws-tune").click();
  assert.equal(await words().inputValue(), "", "it starts anew");
});

test("all its settings open with what was tried, over an editor in which nothing was changed but not over another", async () => {
  const minimum = at("aws-rule-minUsd"), name = at("aws-rule-name");
  await at("aws-rules-cancel").click();
  await at("aws-rules-item").filter({ hasText: "Costs jump" }).getByTestId("aws-rules-edit").click();
  await say("from 3 dollars");
  await effect("With this change, 1 of the 2 alerts it raised would still have come.");
  await at("aws-tune-settings").click();
  await becomes(() => name.inputValue(), "Unusual spending");
  assert.deepEqual([await minimum.inputValue(), await at("aws-rule-except").inputValue(), await box().count()], ["3", "", 0]);
  await row(/batch started/).getByTestId("aws-tune").click();
  await at("aws-tune-settings").click();
  await page.locator(".toast", { hasText: "Save or cancel what you are editing here first." }).waitFor();
  assert.deepEqual([await name.inputValue(), await minimum.inputValue()], ["Unusual spending", "3"]);
  await at("aws-rules-cancel").click();
  await at("aws-rules-editor").waitFor({ state: "detached" });
  assert.equal((await ruleNamed("Unusual spending")).condition.minUsd, 0.01);
});

test("the box goes with its alert when that is deleted elsewhere", async () => {
  await row(/batch started/).getByTestId("aws-tune").click();
  await box().getByText("The alert “New machines”").waitFor();
  await app.save({ rules: (await app.costsOf()).settings.rules.filter(({ name }: { name: string }) => name !== "New machines") });
  await box().waitFor({ state: "detached", ...READING });
  await becomes(() => row(/batch started/).getByTestId("aws-tune").count(), 0);
});

test("on a phone the box fits, everything in it is large enough for a finger, and it can be read in every theme", async () => {
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`, PHONE), item = row(HOUR, "aws-alerts", phone);
  await item.waitFor(READING);
  await arrived(phone);
  await item.getByTestId("aws-tune").click();
  await words(phone).fill("from 500 dollars");
  await words(phone).press("Enter");
  await at("aws-tune-effect", phone).getByText("none of the 2 alerts it raised").waitFor();
  await rested(phone);
  assert.deepEqual(await box(phone).evaluate((element) => [...element.querySelectorAll<HTMLElement>("button, input")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid)), []);
  for (const [name, theme, palette] of THEMES) {
    await setTheme(phone, theme, palette);
    await coloured(phone);
    assert.deepEqual([...await auditFit(phone, ["[data-testid=aws-alerts]"]), ...await auditContrast(phone, ["[data-testid=aws-alerts]"])], [], name);
  }
  await phone.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals.filter((refusal) => !/^50[23] /.test(refusal))], [[], []]); });
