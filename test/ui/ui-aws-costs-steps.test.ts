// Below everything the Control panel tells of: what to do about it, with a button for each step, which has Bob open a
// conversation at once, and “Suppress…”, with what the alert can leave out from now on. What is suppressed stands by itself, and
// is told again with one press. AWS is a stand-in (../fake-aws.ts), and what Bob answers is made up here: his side has a test of
// its own (../control-center-bob-about-api.test.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, before } from "node:test";
import type { Page, Route } from "playwright-core";
import { arrived, becomes, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

interface Sent { message: string; projectId: string; about: { title: string; secretAccountIds: string[]; work?: true } }
const DAY = 86_400_000, HOME = "eu-central-1", OFFICE = "203.0.113.7", STRANGE = "198.51.100.7", TITLE = `joint_bob acts from an unknown address, ${STRANGE}`;
const ADDRESS = `unknown address ${STRANGE}`, SWITCH_OFF = "anything: switch this alert off", SUSPICIOUS = "Something suspicious";
let app: CostsApp, page: Page, key: string, sent: Sent[];
const at = (testid: string, on = page) => on.getByTestId(testid);
/** A row of a list; the alerts that were raised are in the list of the Alerts tab. */
const row = (text: string | RegExp, list = "aws-alerts", on = page) => at(list, on).locator(".aws-event").filter({ hasText: text });
const toast = (text: string) => page.locator(".toast", { hasText: text });
const ruleNamed = async (name: string) => (await app.costsOf()).settings.rules.find((rule: { name: string }) => rule.name === name);
const choice = (words: string, on = page) => at("aws-quiet-choice", on).getByText(words, { exact: true });
const only = (what: "all" | "suppressed") => at(`aws-found-only-${what}`);
/** What an alert suppresses, on its row among the alerts that are set up. */
const chips = (name = SUSPICIOUS) => at("aws-rules-item").filter({ hasText: name }).getByTestId("aws-suppressed-entry");
/** How often it is among the alerts, the anomalies, the alerts of the left bar, and what is suppressed. */
async function listed(): Promise<number[]> {
  const { alerts, suspicions, suppressed } = await app.costsOf(), bar = await page.locator("#barAlertsList").getByTestId("bar-alert").filter({ hasText: TITLE }).count(), those = (list: Array<{ title: string }>) => list.filter(({ title }) => title === TITLE).length;
  return [those(alerts), those(suspicions), bar, those(suppressed.suspicions)];
}
const TOLD = [1, 1, 1, 0], SUPPRESSED = [0, 0, 0, 1];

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
  assert.deepEqual(await row(TITLE).getByRole("button").allInnerTexts().then((all) => all.filter(Boolean)), ["Find out who it was", "Lock them out", "Suppress…"]);
  assert.match(await row(TITLE).locator(".aws-actions").innerText(), /^Open a conversation:\s+Find out who it was/, "it is said what the buttons do");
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

test("while a conversation opens it says so, and when it cannot be opened it says why and does not go on waiting", async () => {
  let isWorking = true, reads = 0, refuse = () => {};
  const refused = new Promise<void>((resolve) => { refuse = resolve; }), reason = "The conversation did not open within 2 minutes, so nothing was sent";
  // What the page reads meanwhile has the message among those that Bob works on.
  const messages = async (route: Route) => { reads += 1; await route.fulfill({ json: { messages: [], working: isWorking ? [{ id: "request", text: "Lock them out.", startedAt: Date.now() }] : [] } }); };
  const message = async (route: Route) => { await refused; isWorking = false; await route.fulfill({ status: 500, json: { error: reason } }); };
  await page.route("**/api/control-center/bob/messages?*", messages);
  await page.route("**/api/control-center/bob/message", message);
  await row(TITLE).getByText("Lock them out", { exact: true }).click();
  const chat = at("control-chat"), waiting = at("control-chat-pending");
  await waiting.getByText("Opening a conversation: Lock them out.", { exact: true }).waitFor();
  await becomes(async () => reads > 0, true);
  refuse();
  await chat.getByText(reason, { exact: true }).waitFor();
  await waiting.waitFor({ state: "detached" });
  await page.unroute("**/api/control-center/bob/messages?*", messages);
  await page.unroute("**/api/control-center/bob/message", message);
  assert.equal(app.refusals.splice(0).length, 1);
  await at("control-chat-input").fill("");
  await at("control-chat-fold").click();
});

test("what somebody does not want to be told again is suppressed with one press, by its address or by more, and Undo brings it back", async () => {
  await becomes(listed, TOLD);
  const { condition } = await ruleNamed(SUSPICIOUS);
  await row(TITLE).getByTestId("aws-quiet").click();
  assert.deepEqual(await at("aws-quiet-choice").allInnerTexts(), [`the ${ADDRESS}`, "unknown addresses of joint_bob", `anything from ${STRANGE}`, "anything joint_bob does", "anything under “Unknown IP addresses”", SWITCH_OFF]);
  assert.ok(await at("aws-quiet-choice").first().evaluate((button) => document.activeElement === button), "there is something to press, and nothing to write");
  assert.equal(await at("aws-tune-draft-words").count(), 1, "anything else is said in one's own words");
  await choice(`the ${ADDRESS}`).click();
  await toast(`Suppressed: the ${ADDRESS}.`).waitFor();
  await row(TITLE).waitFor({ state: "detached" });
  assert.equal(await at("aws-tune-box").count(), 0);
  assert.deepEqual((await ruleNamed(SUSPICIOUS)).condition, { ...condition, except: [ADDRESS] });
  await becomes(listed, SUPPRESSED);
  assert.deepEqual(await chips().allInnerTexts(), [`${ADDRESS} ✕`], "the alert says what it leaves out");
  await rested(page);
  await toast("Suppressed: ").getByText("Undo").click();
  await row(TITLE).waitFor();
  await becomes(listed, TOLD);
  assert.deepEqual([(await ruleNamed(SUSPICIOUS)).condition, await chips().count()], [condition, 0]);
});

test("what is suppressed stands by itself among the anomalies, and is told again from there or from its alert", async () => {
  await openTab(page, "anomalies");
  assert.ok(await only("suppressed").isHidden(), "nothing is suppressed");
  await row(TITLE, "aws-found").getByTestId("aws-quiet").click();
  await choice("unknown addresses of joint_bob").click();
  await row(TITLE, "aws-found").waitFor({ state: "detached" });
  await only("suppressed").click();
  const suppressed = row(TITLE, "aws-found");
  await suppressed.waitFor();
  assert.equal(await at("aws-found").locator(":scope > .aws-event").count(), 1);
  assert.equal(await suppressed.getByTestId("aws-quiet").innerText(), "Tell me again…");
  await suppressed.getByTestId("aws-quiet").click();
  const entry = at("aws-tune-box").getByRole("button", { name: "Tell me about “joint_bob unknown address” again" });
  assert.ok(await entry.evaluate((button) => document.activeElement === button), "there is something to press");
  assert.equal(await at("aws-quiet-choice").first().innerText(), `the ${ADDRESS}`);
  assert.equal(await choice("unknown addresses of joint_bob").count(), 0, "that is suppressed already");
  await rested(page);
  await entry.click();
  await toast("“joint_bob unknown address” is not suppressed any more.").waitFor();
  await page.getByText("Nothing that was found is suppressed.").waitFor();
  await becomes(listed, TOLD);
  await rested(page);
  await toast("is not suppressed any more").getByText("Undo").click();
  await suppressed.waitFor();
  await becomes(listed, SUPPRESSED);
  await openTab(page, "alerts");
  await rested(page);
  await chips().click();
  await chips().waitFor({ state: "detached" });
  await row(TITLE).waitFor();
  await openTab(page, "anomalies");
  await only("all").click();
  await suppressed.waitFor();
  assert.ok(await only("suppressed").isHidden());
  await openTab(page, "alerts");
});

test("an alert about something suspicious can be switched off right there: nothing more is told, and what was found stays in sight", async () => {
  const before = await ruleNamed(SUSPICIOUS), found = async () => (await app.costsOf()).suspicions.map(({ title }: { title: string }) => title).sort(), all = await found();
  await row(TITLE).getByTestId("aws-quiet").click();
  await choice(SWITCH_OFF).click();
  await toast(`The alert “${SUSPICIOUS}” is switched off.`).waitFor();
  await row(TITLE).waitFor({ state: "detached" });
  assert.deepEqual(await ruleNamed(SUSPICIOUS), { ...before, enabled: false });
  assert.deepEqual(await found(), all.filter((title: string) => title !== TITLE), "only this one is put away");
  await rested(page);
  await toast("is switched off").getByText("Undo").click();
  await row(TITLE).waitFor();
  await becomes(listed, TOLD);
  assert.deepEqual([await ruleNamed(SUSPICIOUS), await found()], [before, all]);
});

test("it is the same beside what was found, and the pencil's box has the choices too", async () => {
  await openTab(page, "anomalies");
  await row(TITLE, "aws-found").getByTestId("aws-tune").click();
  assert.ok(await at("aws-tune-draft-words").evaluate((input) => document.activeElement === input), "whoever wants to change it can write at once");
  await choice(`anything from ${STRANGE}`).click();
  await toast(`Suppressed: anything from ${STRANGE}.`).waitFor();
  await row(TITLE, "aws-found").waitFor({ state: "detached" });
  await becomes(listed, SUPPRESSED);
  await rested(page);
  await toast(`anything from ${STRANGE}`).getByText("Undo").click();
  await row(TITLE, "aws-found").waitFor();
  await openTab(page, "alerts");
});

test("a machine with an earlier version that would go on telling says so, and nothing is changed", async () => {
  const before = await ruleNamed(SUSPICIOUS);
  await page.route("**/api/aws-costs?*", async (route) => {
    if (!route.request().postData()?.includes('"try-alert"')) return route.fallback();
    const { alerts } = await app.costsOf();
    return route.fulfill({ json: alerts.map(({ id }: { id: string }) => ({ id, comes: true })) });
  });
  await row(TITLE).getByTestId("aws-quiet").click();
  await choice("anything joint_bob does").click();
  await toast("has an earlier version of Joint Bob, which cannot leave this out. Update it first.").waitFor();
  await choice("anything joint_bob does").and(page.locator(":enabled")).waitFor();
  assert.deepEqual([await ruleNamed(SUSPICIOUS), await row(TITLE).count()], [before, 1]);
  await at("aws-tune-cancel").click();
});

test("an alert about costs leaves out what costs less, or is switched off", async () => {
  const unusual = row("Unusual spending").first(), before = await ruleNamed("Unusual spending");
  await unusual.getByTestId("aws-quiet").click();
  const words = await at("aws-quiet-choice").allInnerTexts();
  assert.match(words[1], /^anything under \$[\d,]+\.00$/);
  await choice(SWITCH_OFF).click();
  await toast("The alert “Unusual spending” is switched off.").waitFor();
  assert.equal((await ruleNamed("Unusual spending")).enabled, false);
  await rested(page);
  await toast("is switched off").getByText("Undo").click();
  await becomes(() => ruleNamed("Unusual spending"), before);
});

test("on a phone the steps and the choices fit, are large enough for a finger, and can be read in every theme", async () => {
  const { rules } = (await app.costsOf()).settings, leaves = ["ci-runner", `unknown address of somebody with a very long name on another network, ${OFFICE}`];
  await app.save({ rules: rules.map((rule: any) => rule.name === SUSPICIOUS ? { ...rule, condition: { ...rule.condition, except: leaves } } : rule) });
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=alerts`, PHONE), item = row(TITLE, "aws-alerts", phone), lists = ["[data-testid=aws-alerts]", "[data-testid=aws-rules]"];
  await item.waitFor(READING);
  await arrived(phone);
  await item.getByTestId("aws-quiet").click();
  await choice(`the ${ADDRESS}`, phone).waitFor();
  await rested(phone);
  for (const place of ["aws-tune-box", "aws-rules"]) assert.equal(await at(place, phone).getByTestId("aws-suppressed-entry").count(), leaves.length, `${place} says what is suppressed`);
  for (const list of lists) assert.deepEqual(await phone.locator(list).evaluate((node) => [...node.querySelectorAll<HTMLElement>("button, input:not([type=checkbox])")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid)), []);
  for (const [name, theme, palette] of THEMES) {
    await setTheme(phone, theme, palette);
    await coloured(phone);
    assert.deepEqual([...await auditFit(phone, lists), ...await auditContrast(phone, lists)], [], name);
  }
  sent = await answerForBob(phone);
  await item.getByText("Find out who it was", { exact: true }).click();
  await at("aws-costs", phone).waitFor({ state: "hidden" });
  await at("control-chat", phone).getByText("Answer 1").waitFor();
  assert.match(sent[0].message, /^Find out who it was\.\n/, "his chat is in front, with what he found");
  await phone.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals], [[], []]); });
