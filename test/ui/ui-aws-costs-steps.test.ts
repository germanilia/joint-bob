// Below everything the Control panel tells of: what to do about it, with a button for each step, which has Bob begin at once,
// and “Don't tell me again…”, with what the alert can leave out from now on. AWS is a stand-in (../fake-aws.ts), and what Bob
// answers is made up here: his side has a test of its own (../control-center-bob-about-api.test.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, before } from "node:test";
import type { Page } from "playwright-core";
import { arrived, becomes, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

interface Sent { message: string; projectId: string; about: { title: string; secretAccountIds: string[]; work?: true } }
const DAY = 86_400_000, HOME = "eu-central-1", OFFICE = "203.0.113.7", STRANGE = "198.51.100.7", TITLE = `joint_bob acts from an unknown address, ${STRANGE}`;
let app: CostsApp, page: Page, key: string, sent: Sent[];
const at = (testid: string, on = page) => on.getByTestId(testid);
/** A row of a list; the alerts that were raised are in the list of the Alerts tab. */
const row = (text: string | RegExp, list = "aws-alerts", on = page) => at(list, on).locator(".aws-event").filter({ hasText: text });
const toast = (text: string) => page.locator(".toast", { hasText: text });
const ruleNamed = async (name: string) => (await app.costsOf()).settings.rules.find((rule: { name: string }) => rule.name === name);
const choice = (words: string, on = page) => at("aws-quiet-choice", on).getByText(words, { exact: true });
/** How often it is among the alerts, the anomalies, and the alerts of the left bar. */
async function listed(): Promise<number[]> {
  const { alerts, suspicions } = await app.costsOf(), bar = await page.locator("#barAlertsList").getByTestId("bar-alert").filter({ hasText: TITLE }).count();
  return [...[alerts, suspicions].map((list: Array<{ title: string }>) => list.filter(({ title }) => title === TITLE).length), bar];
}

/** Answers for Bob, and keeps what he is sent. What was said stays in his chat, which the page reads again whenever it opens. */
async function answerForBob(on: Page): Promise<Sent[]> {
  const messages: Sent[] = [], timeline: Array<{ id: string; text: string }> = [];
  await on.route("**/api/control-center/bob/messages?*", (route) => route.fulfill({ json: { messages: timeline } }));
  await on.route("**/api/control-center/bob/message", async (route) => {
    const message = route.request().postDataJSON() as Sent, base = { importance: "fyi", projectId: message.projectId, projectName: "Internal Assistant", createdAt: new Date().toISOString(), resolvedAt: null, resolution: null, actions: [] };
    messages.push(message);
    const user = { ...base, id: randomUUID(), role: "user", text: message.message, via: null };
    const reply = { ...base, id: randomUUID(), role: "bob", text: `Answer ${messages.length}`, via: message.about.work ? "You chose this step · Internal Assistant · work" : "Decision model 97% · Internal Assistant · explain" };
    timeline.push(user, reply);
    await route.fulfill({ json: { action: "answer", projectId: message.projectId, user, reply } });
  });
  return messages;
}

before(async () => {
  app = await startCostsApp();
  const deed = (id: string, when: number, from: string) => ({ id, at: when, name: "StopInstances", source: "ec2", region: HOME, user: "joint_bob", from });
  app.fake.account.events.push(...[50, 30, 10, 3].map((days) => deed(`usual-${days}`, Date.now() - days * DAY, OFFICE)));
  key = await app.saveKey(app.session, "Production costs");
  await app.save({ monthlyBudgetUsd: 1500, widgets: [{ id: "alerts", width: "half" }, { id: "anomalies", width: "half" }] }, { key });
  const { accounts } = (await app.costsOf()).settings;
  await app.save({ accounts: accounts.map((account: any) => ({ ...account, security: { ...account.security, instant: true } })) });
  await becomes(async () => { const { accounts: [{ instant }], alerts, working } = await app.costsOf(); return Boolean(instant?.works && alerts.length && !working.check); }, true, READING);
  app.fake.happen(deed("strange", Date.now(), STRANGE));
  await becomes(async () => (await app.costsOf()).alerts.some(({ title }: { title: string }) => title === TITLE), true, READING);
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`);
  sent = await answerForBob(page);
  await arrived(page);
  await openTab(page, "alerts");
  await row(TITLE).waitFor(READING);
});
after(async () => { await app?.close(); });
afterEach(() => page.unroute("**/api/aws-costs?*"));

test("everything that is told of says what to do, with a button for each step", async () => {
  for (const [tab, lists] of [["overview", ["aws-last-alerts", "aws-anomalies"]], ["anomalies", ["aws-found"]], ["alerts", ["aws-alerts"]]] as const) {
    await openTab(page, tab);
    for (const list of lists) {
      const rows = at(list).locator(":scope > .aws-event");
      assert.ok(await rows.count(), list);
      assert.deepEqual(await rows.evaluateAll((items) => items.filter((item) => !item.querySelector(".aws-advice") || !item.querySelector("[data-testid=aws-step]")).map((item) => item.querySelector("strong")!.textContent)), [], list);
    }
  }
  await row(TITLE).getByText("What to do: Was this you or a colleague on another network? Then nothing is wrong. If not, somebody else has this key: have it locked out.").waitFor();
  assert.deepEqual(await row(TITLE).getByRole("button").allInnerTexts().then((all) => all.filter(Boolean)), ["Find out who it was", "Lock them out", "Don't tell me again…"]);
  await openTab(page, "activity");
  assert.equal(await at("aws-step").count(), 0, "the record of what happened asks for nothing");
  await openTab(page, "alerts");
});

test("a step has Bob begin at once with everything he needs, what the person was writing stays, and what they say next is their own", async () => {
  await page.getByRole("button", { name: "Ask Bob", exact: true }).click();
  await at("control-chat-input").fill("Half a sentence");
  await row(TITLE).getByText("Lock them out", { exact: true }).click();
  await becomes(async () => sent.length, 1);
  const [{ message, projectId, about }] = sent;
  assert.match(message, /^Lock them out\.\nFirst find the key .+ Do it once I agree\.$/);
  assert.deepEqual([projectId, about.title, about.secretAccountIds, about.work], [app.project.id, `the alert “${TITLE}”`, [key], true]);
  await at("control-chat").getByText("Answer 1").waitFor();
  assert.equal(await at("control-chat-input").inputValue(), "Half a sentence");
  await at("control-chat-input").fill("Yes, do it");
  await at("control-chat-send").click();
  await becomes(async () => sent.length, 2);
  assert.deepEqual([sent[1].message, sent[1].about.title, sent[1].about.work], ["Yes, do it", `the alert “${TITLE}”`, undefined], "it is about the same thing, and he finds out what they want");
  await at("control-chat-fold").click();
});

test("what somebody does not want to be told again is left out with one press, and Undo brings it back", async () => {
  await becomes(listed, [1, 1, 1]);
  const { condition } = await ruleNamed("Something suspicious");
  await row(TITLE).getByTestId("aws-quiet").click();
  assert.deepEqual(await at("aws-quiet-choice").allInnerTexts(), ["joint_bob on other networks", `anybody at ${STRANGE}`, "anything joint_bob does", "anything under “Unknown IP addresses”"]);
  assert.ok(await at("aws-quiet-choice").first().evaluate((button) => document.activeElement === button), "there is something to press, and nothing to write");
  assert.equal(await at("aws-tune-draft-words").count(), 1, "anything else is said in one's own words");
  await choice(`anybody at ${STRANGE}`).click();
  await toast(`You will not be told about anybody at ${STRANGE} any more.`).waitFor();
  await row(TITLE).waitFor({ state: "detached" });
  assert.equal(await at("aws-tune-box").count(), 0);
  assert.deepEqual((await ruleNamed("Something suspicious")).condition, { ...condition, except: [`unknown address ${STRANGE}`] });
  await becomes(listed, [0, 0, 0]);
  await rested(page);
  await toast("You will not be told about").getByText("Undo").click();
  await row(TITLE).waitFor();
  await becomes(listed, [1, 1, 1]);
  assert.deepEqual((await ruleNamed("Something suspicious")).condition, condition);
});

test("it is the same beside what was found, and the pencil's box has the choices too", async () => {
  await openTab(page, "anomalies");
  await row(TITLE, "aws-found").getByTestId("aws-tune").click();
  assert.ok(await at("aws-tune-draft-words").evaluate((input) => document.activeElement === input), "whoever wants to change it can write at once");
  await choice("joint_bob on other networks").click();
  await toast("You will not be told about joint_bob on other networks any more.").waitFor();
  await row(TITLE, "aws-found").waitFor({ state: "detached" });
  await becomes(listed, [0, 0, 0]);
  await rested(page);
  await toast("joint_bob on other networks").getByText("Undo").click();
  await row(TITLE, "aws-found").waitFor();
  await openTab(page, "alerts");
});

test("a machine with an earlier version that would go on telling says so, and nothing is changed", async () => {
  const before = await ruleNamed("Something suspicious");
  await page.route("**/api/aws-costs?*", async (route) => {
    if (!route.request().postData()?.includes('"try-alert"')) return route.fallback();
    const { alerts } = await app.costsOf();
    return route.fulfill({ json: alerts.map(({ id }: { id: string }) => ({ id, comes: true })) });
  });
  await row(TITLE).getByTestId("aws-quiet").click();
  await choice("anything joint_bob does").click();
  await toast("has an earlier version of Joint Bob, which cannot leave this out. Update it first.").waitFor();
  await choice("anything joint_bob does").and(page.locator(":enabled")).waitFor();
  assert.deepEqual([await ruleNamed("Something suspicious"), await row(TITLE).count()], [before, 1]);
  await at("aws-tune-cancel").click();
});

test("an alert about costs leaves out what costs less, or is switched off", async () => {
  const unusual = row("Unusual spending").first(), before = await ruleNamed("Unusual spending");
  await unusual.getByTestId("aws-quiet").click();
  const words = await at("aws-quiet-choice").allInnerTexts();
  assert.match(words[1], /^anything under \$[\d,]+\.00$/);
  await choice("anything: switch this alert off").click();
  await toast("The alert “Unusual spending” is switched off.").waitFor();
  assert.equal((await ruleNamed("Unusual spending")).enabled, false);
  await rested(page);
  await toast("is switched off").getByText("Undo").click();
  await becomes(() => ruleNamed("Unusual spending"), before);
});

test("on a phone the steps and the choices fit, are large enough for a finger, and can be read in every theme", async () => {
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`, PHONE), item = row(TITLE, "aws-alerts", phone);
  await item.waitFor(READING);
  await arrived(phone);
  await item.getByTestId("aws-quiet").click();
  await choice(`anybody at ${STRANGE}`, phone).waitFor();
  await rested(phone);
  assert.deepEqual(await at("aws-alerts", phone).evaluate((list) => [...list.querySelectorAll<HTMLElement>("button, input")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid)), []);
  for (const [name, theme, palette] of THEMES) {
    await setTheme(phone, theme, palette);
    await coloured(phone);
    assert.deepEqual([...await auditFit(phone, ["[data-testid=aws-alerts]"]), ...await auditContrast(phone, ["[data-testid=aws-alerts]"])], [], name);
  }
  sent = await answerForBob(phone);
  await item.getByText("Find out who it was", { exact: true }).click();
  await at("aws-costs", phone).waitFor({ state: "hidden" });
  await at("control-chat", phone).getByText("Answer 1").waitFor();
  assert.match(sent[0].message, /^Find out who it was\.\n/, "his chat is in front, with what he found");
  await phone.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals], [[], []]); });
