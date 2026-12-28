// Beside everything on the Control panel: Bob's button, which opens his chat about that very thing, and has the alert behind it
// changed as the person says. The pencil beside it has a test of its own (ui-aws-costs-tune.test.ts). AWS and the AI are stand-ins
// (../fake-aws.ts). What Bob answers is made up here: his side has a test of its own (../control-center-bob-about-api.test.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Page } from "playwright-core";
import { projectNamed } from "../dev-nodes.js";
import { arrived, becomes, openTab, PHONE, READING, rested, startCostsApp, TIMEZONE, type CostsApp } from "./aws-costs-app.js";

interface About { title: string; data: string; secretAccountIds: string[]; tune: string | null }
interface Sent { message: string; projectId?: string; about?: About }
/** What a button hands to Bob's chat. */
interface Subject extends Omit<About, "tune"> { projectId: string; tune: { label: string } | null }
const QUESTION = "What is this, and what should I do about it?", SUSPICIOUS = "the alert “Something suspicious”";
/** The board of `app.project` has two accounts, each with a key of its own; `other` is a project that is not set up. Bea has a project of her own. */
let app: CostsApp, page: Page, sent: Sent[], other: string, production: string, build: string, bea: Awaited<ReturnType<CostsApp["member"]>>;
const at = (testid: string, on = page) => on.getByTestId(testid);
const found = (text: string, on = page) => at("aws-found", on).locator(".aws-event").filter({ hasText: text });
const ruleNamed = async (name: string) => (await app.costsOf()).settings.rules.find((rule: { name: string }) => rule.name === name);

/** Answers for Bob, and keeps what he is sent. He has an alert changed when the message says how. */
async function answerForBob(on: Page): Promise<Sent[]> {
  const messages: Sent[] = [];
  await on.route("**/api/control-center/bob/message", async (route) => {
    const message = route.request().postDataJSON() as Sent, base = { importance: "fyi", projectId: message.projectId, projectName: "Internal Assistant", createdAt: new Date().toISOString(), resolvedAt: null, resolution: null, actions: [] };
    messages.push(message);
    await route.fulfill({ json: { action: "answer", projectId: message.projectId, user: { ...base, id: randomUUID(), role: "user", text: message.message, via: null }, reply: { ...base, id: randomUUID(), role: "bob", text: `Answer ${messages.length}`, via: "made up" }, ...(/not for/.test(message.message) ? { screen: { tune: message.message } } : {}) } });
  });
  return messages;
}

async function say(words: string, on = page): Promise<Sent> {
  const messages = sent.length;
  await at("control-chat-input", on).fill(words);
  await at("control-chat-send", on).click();
  await becomes(async () => sent.length, messages + 1);
  await at("control-chat-send", on).and(on.locator(":enabled")).waitFor();
  return sent[messages];
}

/** Presses every button of Bob in the view that is open, and gives what each hands over. */
const pressAll = (on = page) => on.evaluate(() => {
  const handed: any[] = [], pressed = new AbortController();
  window.addEventListener("bob-subject-chosen", (event) => { const { open, tune, ...subject } = (event as CustomEvent).detail; handed.push({ ...subject, tune: tune && { label: tune.label } }); }, { signal: pressed.signal });
  for (const button of document.querySelectorAll<HTMLElement>("#awsCosts [data-testid^=aws-ask-bob]")) if (button.checkVisibility()) button.click();
  pressed.abort();
  return handed;
}) as Promise<Subject[]>;

before(async () => {
  app = await startCostsApp();
  other = projectNamed(app.node, "Joint Bob").id;
  production = await app.saveKey(app.session, "Production costs");
  build = await app.saveKey(app.session, "Build key", "AKIABUILD");
  const { account } = await app.ask({ action: "options", projectId: app.project.id, timezone: TIMEZONE });
  const followed = (name: string, accountId: string) => ({ id: randomUUID(), name, ...account, credentials: { kind: "account", accountId }, scanSeconds: 300, bill: { enabled: true, hours: 8 }, security: { ...account.security, instant: false } });
  await app.save({ accounts: [followed("Production", production), followed("Build", build)], monthlyBudgetUsd: 1500 }, { key: production });
  bea = await app.member("bea");
  await app.save({}, { projectId: bea.own, key: await app.saveKey(bea.as, "The shop's key"), as: bea.as });
  const boardOf = async (projectId: string, as = app.session) => (await app.ask({ action: "board", projectId, accounts: [], period: "last-7-days", watching: false }, as)).costs;
  await becomes(async () => { const { anomalies, suspicions, analyses, working } = await boardOf(app.project.id); return Boolean(anomalies.length && suspicions.length && analyses.length && !working.check); }, true, READING);
  await becomes(async () => (await boardOf(bea.own, bea.as)).suspicions.length > 0, true, READING);
  await app.ask({ action: "create-report", content: { name: "Costs of the team", accounts: [], period: "last-7-days", sections: ["summary", "services"] } });
  await becomes(async () => (await app.costsOf()).reports.length, 1, READING);
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=anomalies`);
  sent = await answerForBob(page);
  await found("opened SSH").waitFor(READING);
});
after(async () => { await app?.close(); });

test("Bob is asked about one item: what the page knows about it, its project and the key of its account go along, until the person takes it away", async () => {
  await found("opened SSH").getByTestId("aws-ask-bob").click();
  const input = at("control-chat-input"), chip = at("bob-about");
  await chip.waitFor();
  assert.equal(await input.inputValue(), QUESTION);
  assert.deepEqual(await input.evaluate((box: HTMLTextAreaElement) => [document.activeElement === box, box.selectionStart, box.selectionEnd]), [true, 0, QUESTION.length], "typing replaces the question");
  assert.match(await chip.innerText(), /^About the suspicion “engineer \/ noam opened SSH \(22\)/);
  await at("control-chat-send").click();
  await becomes(async () => sent.length, 1);
  const [{ message, projectId, about }] = sent, data = JSON.parse(about!.data);
  assert.deepEqual([message, projectId, about!.secretAccountIds, about!.tune], [QUESTION, app.project.id, [production], SUSPICIOUS]);
  assert.deepEqual([data.what_they_look_at.account, data.what_they_look_at.kind], ["Production", "public"]);
  assert.deepEqual([data.alert_behind_it.name, data.alert_behind_it.condition.severity], ["Something suspicious", "medium"], "he knows what the alert waits for");
  assert.match(data.what_they_look_at.at, /^\d{4}-\d\d-\d\d \d?\d:\d\d:\d\d /, "a time is in words, not in milliseconds");
  assert.deepEqual(data.accounts.map(({ name, get_in }: Record<string, string>) => [name, get_in]), [["Production", `with the AWS key of the secret account ${production}`]]);
  assert.equal(data.right_now.hourly, Number(((await app.costsOf()).live.hourly as number).toPrecision(6)), "and how things are besides");

  assert.equal((await say("And who is that?")).about?.title, about!.title, "the next message is about it too");
  await at("bob-about-remove").click();
  await chip.waitFor({ state: "hidden" });
  const plain = await say("Thank you very much");
  assert.deepEqual([plain.about, plain.projectId], [undefined, app.project.id]);
});

test("everything on the page has the button, and all of it fits in a message", async () => {
  const buttons: Record<string, number> = {};
  for (const tab of ["overview", "breakdown", "anomalies", "activity", "reports", "alerts", "settings"]) {
    await openTab(page, tab);
    const bare = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#awsCosts .aws-panel > header, #awsCosts .aws-event, #awsCosts [data-testid=aws-report], #awsCosts [data-testid$=-item]")].filter((item) => item.checkVisibility() && !item.querySelector("[data-testid^=aws-ask-bob]")).map((item) => item.innerText.split("\n")[0]));
    assert.deepEqual(bare, [], `${tab}: without the button`);
    const handed = await pressAll();
    buttons[tab] = handed.length;
    for (const { title, projectId, data, secretAccountIds } of handed) {
      assert.equal(projectId, app.project.id, title);
      assert.ok(title && title.length <= 300 && data.length <= 60_000, `${title}: ${data.length} characters`);
      assert.ok(JSON.parse(data).what_they_look_at && secretAccountIds.length && secretAccountIds.every((id) => [production, build].includes(id)), title);
    }
    assert.equal(new Set(handed.map(({ title, data }) => `${title}${data}`)).size, handed.length, `${tab}: each is about something else`);
  }
  assert.ok(Object.values(buttons).every((count) => count > 0), JSON.stringify(buttons));
});

test("a panel is about the accounts that are shown, and only their keys go along", async () => {
  await openTab(page, "overview");
  const keysOf = async () => { const [{ secretAccountIds }] = (await pressAll()).filter(({ title }) => title === "the panel “Right now”"); return secretAccountIds; };
  assert.deepEqual(await keysOf(), [production, build]);
  const chip = at("aws-filter").getByRole("button", { name: "Build" });
  await rested(page);
  await chip.click();
  await at("aws-filter").locator('[aria-pressed="true"]').filter({ hasText: "Build" }).waitFor();
  await becomes(keysOf, [build]);
  await rested(page);
  await at("aws-filter").getByRole("button", { name: "All" }).click();
  await becomes(keysOf, [production, build]);
});

test("in the form with all its settings, the alert behind an item is changed in the person's own words too", async () => {
  await openTab(page, "anomalies");
  await found("opened SSH").getByTestId("aws-tune").click();
  await at("aws-tune-settings").click();
  const editor = at("aws-rules-editor"), words = at("aws-rule-draft-words");
  await editor.getByText(/^“This” is: engineer \/ noam opened SSH/).waitFor();
  assert.equal(await at("aws-tab-alerts").getAttribute("aria-pressed"), "true");
  assert.equal(await at("aws-rule-name").inputValue(), "Something suspicious");
  assert.ok(await words.evaluate((box) => document.activeElement === box), "the person can write at once");
  await words.fill("not for the ci-runner");
  await at("aws-rules-save").click();
  await editor.getByText("What you wrote is not in the alert yet. Press “Change it” first.").waitFor();
  const asked = page.waitForRequest((request) => request.url().includes("/api/aws-costs") && Boolean(request.postData()?.includes('"draft"')));
  await at("aws-rule-draft").click();
  const { rule, issue } = (await asked).postDataJSON();
  assert.deepEqual([rule.name, rule.condition.kind], ["Something suspicious", "suspicion"]);
  assert.match(issue, /^engineer \/ noam opened SSH[\s\S]+By engineer \/ noam/, "the AI is told what “this” is");
  await becomes(() => at("aws-rule-except").inputValue(), "ci-runner");
  await editor.getByText(/^Now: .*, but not for ci-runner\. .*Check it before you save\.$/).waitFor();
  assert.equal((await ruleNamed("Something suspicious")).condition.except, undefined, "nothing is saved before the person says so");
  await rested(page);
  await at("aws-rules-save").click();
  await editor.waitFor({ state: "detached" });
  assert.deepEqual((await ruleNamed("Something suspicious")).condition.except, ["ci-runner"]);
  await at("aws-rules").getByText(/but not for ci-runner/).waitFor();
});

test("what the person tells Bob about an item is put into its alert, to be checked and saved", async () => {
  await openTab(page, "anomalies");
  await found("AWS Glue").getByTestId("aws-ask-bob").click();
  const { about } = await say("only from 30 dollars, and not for the nightly-batch");
  assert.equal(about?.tune, "the alert “Unusual spending”");
  await becomes(() => at("aws-rule-name").inputValue(), "Unusual spending");
  await becomes(() => at("aws-rule-except").inputValue(), "nightly-batch");
  assert.equal(await at("aws-rule-minUsd").inputValue(), "30");
  assert.ok(await at("control-chat-input").isVisible(), "Bob stays in view");
  assert.equal((await ruleNamed("Unusual spending")).condition.minUsd, 5);
  // Something else that is to be changed does not push this aside.
  await openTab(page, "anomalies");
  await openTab(page, "alerts");
  await rested(page);
  await at("aws-rules-cancel").click();
  await at("aws-rules-editor").waitFor({ state: "detached" });
  assert.equal((await ruleNamed("Unusual spending")).condition.except, undefined);
});

test("what the AI said leads to what it is told to pay attention to", async () => {
  await openTab(page, "overview");
  const instructions = at("aws-analysis-instructions"), finding = at("aws-panel-analysis").locator(".aws-event").filter({ hasText: "training-gpu runs since this morning" });
  await finding.getByTestId("aws-tune").click();
  await becomes(() => instructions.inputValue(), "About “training-gpu runs since this morning”: ");
  assert.ok(await instructions.evaluate((box) => document.activeElement === box));
  await page.keyboard.type("Dana trains until Friday, that is expected.");
  await rested(page);
  await at("aws-settings-save").click();
  await becomes(async () => (await app.costsOf()).settings.analysis.instructions, "About “training-gpu runs since this morning”: Dana trains until Friday, that is expected.");
});

test("the page makes room for Bob's window, and what he is asked about stays where it was", async () => {
  await openTab(page, "overview");
  await at("control-chat-fold").click();
  const button = at("aws-panel-analysis").getByTestId("aws-ask-bob-panel"), chat = at("control-chat");
  const top = async () => Math.round((await button.boundingBox())!.y / 4), before = await top();
  await button.click();
  await chat.waitFor();
  const { x } = (await chat.boundingBox())!;
  await becomes(top, before);
  const covered = await page.locator("#awsCosts .aws-panel").evaluateAll((panels, left) => panels.filter((panel) => panel.getBoundingClientRect().right > left).length, x);
  assert.equal(covered, 0, "panels under his window");
  await at("control-chat-fold").click();
  await chat.waitFor({ state: "hidden" });
  await becomes(top, before);
});

test("Bob's window keeps to the project of the page, also when the app is in another one", async () => {
  const choose = async (name: string) => {
    await at("aws-project").click();
    await at("aws-project-search").fill(name);
    await page.keyboard.press("Enter");
    await page.locator("#awsCostsTitle", { hasText: name }).waitFor();
  };
  await choose("Joint Bob");
  await page.getByRole("button", { name: "Ask Bob", exact: true }).click();
  await becomes(() => at("control-chat-project").inputValue(), other);
  await choose("Internal Assistant");
  await becomes(() => at("control-chat-project").inputValue(), app.project.id);
});

test("Bob's window opens over the page when his own page is behind it, and his page is there again afterwards", async () => {
  await page.goto(`${app.node.url}/?projectId=${app.project.id}`);
  await page.getByRole("button", { name: "Ask Bob", exact: true }).click();
  await at("bob-open-page").click();
  const onHisPage = () => page.evaluate(() => document.body.classList.contains("bob-chat-page"));
  await becomes(onHisPage, true);
  await page.evaluate(async (id) => { const { openProjectCosts } = await import("/app/aws-costs-open.js" as string); await openProjectCosts(id, "anomalies"); }, app.project.id);
  await arrived(page);
  await found("opened SSH").getByTestId("aws-ask-bob").click();
  await at("bob-about").waitFor();
  assert.deepEqual([await at("bob-sees").innerText(), await at("control-chat-project").inputValue()], ["Bob sees: Control panel · Internal Assistant", app.project.id]);
  await rested(page);
  await at("aws-close").click();
  await becomes(onHisPage, true);
  assert.ok(await at("bob-about").isHidden(), "his page is not about the item any more");
});

test("on a phone Bob comes to the front, the item leads back to the page, and every button is large enough for a finger", async () => {
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=anomalies`, PHONE), costs = at("aws-costs", phone), item = found("opened SSH", phone);
  sent = await answerForBob(phone);
  await item.waitFor(READING);
  await arrived(phone);
  const small = () => phone.evaluate(() => [...document.querySelectorAll<HTMLElement>("#awsCosts .aws-icon-button, #awsCosts .aws-ask-bob, .bob-about button")].filter((button) => button.checkVisibility()).map((button) => ({ name: button.title || button.innerText, ...button.getBoundingClientRect().toJSON() })).filter(({ width, height }) => Math.min(width, height) < 43.5));
  assert.deepEqual(await small(), []);
  await item.getByTestId("aws-ask-bob").click();
  await costs.waitFor({ state: "hidden" });
  await at("bob-about", phone).waitFor();
  assert.deepEqual(await small(), []);
  assert.equal((await say("Who is that?", phone)).about?.tune, SUSPICIOUS);
  await at("bob-about-open", phone).click();
  await found("opened SSH", phone).waitFor();
  // The round button does the same as in the rest of the app: his page is in front, not behind this one.
  await arrived(phone);
  await phone.getByRole("button", { name: "Ask Bob", exact: true }).click();
  await costs.waitFor({ state: "hidden" });
  await at("control-chat-input", phone).waitFor();
  await phone.context().close();
});

test("someone who may only look can ask Bob, but gets no key, no way in and nothing to change", async () => {
  const { own, person } = bea;
  app.giveAway(own);
  const reader = await app.enter(`/?projectId=${own}&awsCosts=anomalies`, undefined, person);
  await found("opened SSH", reader).waitFor(READING);
  assert.equal(await at("aws-tune", reader).count(), 0);
  const handed = await pressAll(reader);
  assert.ok(handed.length > 1);
  for (const { title, projectId, data, secretAccountIds, tune } of handed) {
    assert.deepEqual([projectId, secretAccountIds, tune], [own, [], null], title);
    assert.ok(!data.includes("get_in"), title);
  }
  await reader.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals], [[], []]); });
