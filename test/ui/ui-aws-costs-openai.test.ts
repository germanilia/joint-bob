// An organization of OpenAI beside an AWS account on a project's Control panel, and the kill switch of both, in a browser. AWS
// and OpenAI are stand-ins (../fake-aws.ts, ../fake-openai.ts), so what a switch takes away was never anybody's.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { Locator, Page, Route } from "playwright-core";
import { OPENAI_KEY } from "../aws-costs-sample.js";
import { api } from "../dev-nodes.js";
import { usersIn } from "../fake-iam.js";
import { arrived, becomes, coloured, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";
import { auditContrast, auditFit, setTheme, THEMES } from "./left-column-audit.js";

let app: CostsApp, page: Page;
const at = (testid: string, on = page) => on.getByTestId(testid);
/** An account in the list of the settings, and one on the overview. */
const listed = (name: string, on = page) => at("aws-followed-item", on).filter({ hasText: name });
const row = (name: string, on = page) => at("aws-account-row", on).filter({ hasText: name });
const savedAccount = async (name: string) => (await app.costsOf()).settings.accounts.find((account: { name: string }) => account.name === name);

/** The names in a list of the kill switch's box: of those who go, or of those in a part that is opened. */
const namesIn = (list: Locator) => list.locator("strong").allInnerTexts();
const going = (on = page) => namesIn(at("aws-kill-body", on).locator(":scope > .aws-targets"));
async function opened(part: string, on = page): Promise<string[]> {
  await at(part, on).click();
  return namesIn(at("aws-kill-body", on).locator("details[open] .aws-targets"));
}
const heading = (name: string, on = page) => at("aws-kill-body", on).getByRole("heading", { name, exact: true }).waitFor(READING);
const says = (words: string | RegExp) => at("aws-kill-body").getByText(words, { exact: true }).waitFor(READING);

/** What a switch did lies over the page until somebody closes it. */
async function closeNotices(): Promise<void> {
  for (const notice of await at("toast-close-button").all()) await notice.click();
  await page.locator(".toast").first().waitFor({ state: "detached" });
}

before(async () => {
  app = await startCostsApp();
  app.fake.account.users = [
    { name: "joint-bob-costs", has: { keys: ["AKIASAMPLE"] } }, { name: "dana", password: true, signedIn: "2026-12-24", has: { keys: ["AKIADANA"], groups: ["engineers"] } },
    { name: "ci", has: { keys: ["AKIACI"] } }, { name: "deploy-bot", has: { keys: ["AKIADEPLOY"] } },
  ];
  // AWS lists whoever was deleted once more, so the switch is at work for some seconds.
  app.fake.account.lateLists = 1;
  await app.save({}, { key: await app.saveKey(app.session, "Shop") });
  page = await app.enter(`/?projectId=${app.project.id}&awsCosts=settings`);
  await listed("Production").waitFor(READING);
});
after(async () => { await app?.close(); });

test("an organization of OpenAI is added beside AWS by pasting an admin key, which is tried first and kept in Secrets", async () => {
  const key = at("aws-choice-key"), add = at("aws-choice-add"), problems = at("aws-choice-problems");
  await at("aws-followed-add").click();
  await at("aws-choice-service-openai").click();
  assert.deepEqual([await key.getAttribute("type"), await at("aws-choice-credentials").isVisible(), await at("aws-choice-often").isVisible()], ["password", false, false], "no admin key is in Secrets yet, and nothing of AWS is asked");
  for (const [typed, problem] of [["sk-proj-0123456789", "This is no whole admin key of OpenAI. One begins with sk-admin-"], ["sk-admin-nobody-0123456789", "This key does not work: Incorrect API key provided."]]) {
    await key.fill(typed);
    await add.click();
    await problems.getByText(problem).waitFor();
    await rested(page);
  }
  assert.equal(app.refusals.splice(0).length, 2);
  await key.fill(OPENAI_KEY);
  await add.click();
  await listed("OpenAI").filter({ hasText: "OpenAI, Shop · OpenAI admin key (admin key in Secrets)" }).filter({ hasText: "Read every minute, the bill every ten minutes." }).waitFor(READING);
  const { service, credentials } = await savedAccount("OpenAI"), { accounts } = (await api<any>(app.node, app.session, "GET", "/secrets")).body;
  assert.deepEqual(accounts.filter(({ provider }: any) => provider === "openai").map(({ id, label }: any) => [id, label]), [[credentials.accountId, "OpenAI admin key"]]);
  assert.equal(service, "openai");

  await at("aws-followed-add").click();
  assert.equal(await key.inputValue(), "", "the key does not stay in the form");
  await at("aws-choice-name").fill("Once more");
  await key.fill(OPENAI_KEY);
  await add.click();
  await problems.getByText("Once more is the organization org-shop of OpenAI, and so is OpenAI. Its costs would be counted twice.").waitFor();
  await at("aws-followed-add").click();
});

test("AWS and OpenAI are on one board, together and each alone", async () => {
  await openTab(page, "overview");
  await row("OpenAI").filter({ hasText: "OpenAI, Shop · Every minute" }).filter({ hasText: /\$[\d.]+\$[\d,.]+\$[\d,.]+$/ }).waitFor(READING);
  await openTab(page, "breakdown");
  const services = at("aws-breakdown-row"), only = async (name: string) => { await at("aws-filter").getByRole("button", { name }).click(); };
  for (const name of ["OpenAI gpt-6.3-astra", "OpenAI web search", "Amazon Elastic Compute Cloud"]) await services.filter({ hasText: name }).first().waitFor();
  await only("OpenAI");
  await becomes(async () => { const names = await services.allInnerTexts(); return names.length > 0 && names.every((name) => name.startsWith("OpenAI ")); }, true);
  await only("OpenAI");
  await services.filter({ hasText: "Amazon Elastic Compute Cloud" }).first().waitFor();
});

test("an organization is changed in place: only what OpenAI has is asked, its access is tried, and it can be narrowed to some projects", async () => {
  const editor = at("aws-followed-editor"), edit = () => listed("OpenAI").getByTestId("aws-followed-edit").click();
  const save = async () => { await at("aws-followed-save").click(); await editor.waitFor({ state: "hidden" }); };
  const models = async () => (await app.costsOf()).services.rows.map(({ name }: { name: string }) => name).filter((name: string) => name.startsWith("OpenAI ")).sort();
  await openTab(page, "settings");
  await edit();
  assert.deepEqual(await Promise.all(["aws-often", "aws-bill", "aws-usage-minutes", "aws-security-instant", "aws-region-mode", "aws-tag-key", "aws-role-arn"].map((id) => editor.getByTestId(id).isVisible())), [true, ...Array(6).fill(false)]);
  const access = at("aws-credentials"), whoGetsIt = editor.getByText("Kept in Secrets on Dev node A. No conversation gets it unless you ask Bob about this account.", { exact: true });
  assert.equal(await whoGetsIt.isVisible(), false, "a key that was in Secrets before can be attached to conversations");
  await access.selectOption({ label: "A new admin key…" });
  await whoGetsIt.waitFor();
  await access.selectOption({ label: "OpenAI admin key (admin key in Secrets)" });
  await at("aws-test-access").click();
  await at("aws-access").getByText("The organization Shop (org-shop)").waitFor();
  assert.deepEqual(await at("aws-access").locator("li span").allInnerTexts(), ["The bill", "What the models are used for right now", "The API keys", "The audit log"]);
  const all = await models();
  assert.ok(all.includes("OpenAI gpt-6.3-astra") && all.includes("OpenAI gpt-6.3-mini"));
  await at("aws-members").fill("proj_search");
  await save();
  await becomes(models, ["OpenAI gpt-6.3-mini", "OpenAI web search"], READING);
  await edit();
  await at("aws-members").fill("");
  await save();
  await becomes(models, all, READING);
});

test("each account gets a kill switch of its own in its settings, and the button for it only then", async () => {
  assert.equal(await at("aws-kill").count(), 0);
  for (const [name, title, stays] of [["Production", "Kill switch: delete all IAM users", "deploy-bot"], ["OpenAI", "Kill switch: revoke all API keys", "Production"]]) {
    await listed(name).getByTestId("aws-followed-edit").click();
    await at("aws-followed-editor").getByText(title, { exact: true }).waitFor();
    assert.equal(await at("aws-kill-keep").isVisible(), false, "nothing more is asked until it is switched on");
    await at("aws-kill-on").check();
    await at("aws-kill-keep").fill(`${stays}\n\nghost\n`);
    await at("aws-followed-save").click();
    await listed(name).getByTestId("aws-kill").waitFor(READING);
  }
  const [shop, openAi] = await Promise.all(["Production", "OpenAI"].map(savedAccount));
  assert.deepEqual([shop.kill, openAi.kill], [{ credentials: null, keep: ["deploy-bot", "ghost"] }, { credentials: null, keep: ["Production", "ghost"] }]);
});

test("the box of a switch shows who goes and who stays, fits, and can be read on a phone and a desktop", async () => {
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=settings`, PHONE);
  await listed("OpenAI", phone).waitFor(READING);
  await arrived(phone);
  await openTab(page, "overview");
  await Promise.all([row("Production").getByTestId("aws-kill"), listed("Production", phone).getByTestId("aws-kill")].map((button) => button.click()));
  for (const on of [page, phone]) {
    await heading("Delete 2 IAM users", on);
    await at("aws-kill-body", on).getByText("On the list of those that stay, but found nowhere: ghost").waitFor();
    assert.deepEqual([await going(on), await opened("aws-kill-stays", on)], [["dana", "ci"], ["joint-bob-costs", "deploy-bot"]]);
    await at("aws-kill-confirm", on).fill("Production");
  }
  const small = await phone.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-testid=aws-kill-box] :is(button, input, summary)")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid));
  assert.deepEqual(small, [], "controls a finger cannot hit");
  for (const [name, theme, palette] of THEMES.filter(([id]) => id === "light" || id === "dark")) {
    const found = await Promise.all([page, phone].map(async (on) => { await setTheme(on, theme, palette); await coloured(on); return [...await auditFit(on, ["[data-testid=aws-kill-box] form"]), ...await auditContrast(on, ["[data-testid=aws-kill-box]"])]; }));
    assert.deepEqual(found, [[], []], name);
  }
  await phone.context().close();
  await setTheme(page, "", "");
  await at("aws-kill-close").click();
});

test("the switch of an AWS account wants its name, tells how far it is while it works, and what is gone in the end", async () => {
  const use = at("aws-kill-use"), name = at("aws-kill-confirm");
  await row("Production").getByTestId("aws-kill").click();
  await heading("Delete 2 IAM users");
  assert.deepEqual([await name.inputValue(), await use.isDisabled()], ["", true], "what was typed before does not count");
  await name.fill("production");
  await page.keyboard.press("Enter");
  assert.deepEqual([await use.isDisabled(), usersIn(app.fake.account).length], [true, 4], "it has to be the very name");
  await name.fill("Production");
  await use.click();
  await says(/^\d of 2 IAM users deleted so far\. You can close this, and it goes on\.$/);
  await at("aws-kill-close").click();
  await row("Production").getByTestId("aws-kill").filter({ hasText: "Kill switch at work…" }).click();
  await says("2 of 2 IAM users deleted.");
  assert.deepEqual([(await opened("aws-kill-gone")).sort(), usersIn(app.fake.account)], [["ci", "dana"], ["joint-bob-costs", "deploy-bot"]]);
  await page.locator(".toast").filter({ hasText: "the kill switch of Production was used. 2 of 2 IAM users deleted." }).waitFor();
  await at("aws-kill-again").click();
  await heading("There is no IAM user to delete");
  await says(/^Used last on .+: 2 of 2 IAM users deleted\.$/);
  assert.deepEqual([await use.isVisible(), await name.isVisible()], [false, false]);
  await at("aws-kill-close").click();
});

test("the switch of an organization revokes its keys, and says before what its admin key may not do and after what is left", async () => {
  const { organization, refused } = app.openAi, open = () => row("OpenAI").getByTestId("aws-kill").click();
  const use = async () => { await at("aws-kill-confirm").fill("OpenAI"); await page.keyboard.press("Enter"); };
  refused.add("DELETE");
  await open();
  await heading("Revoke 3 API keys");
  await at("aws-kill-body").getByText("What it gets in with may not do all of this, so something will be left: ").waitFor();
  await use();
  await says("0 of 3 API keys revoked.");
  await heading("Still there");
  assert.deepEqual((await going()).sort(), ["Dana's scripts", "Noam's laptop", "Search in production"]);
  refused.clear();
  await rested(page);
  await at("aws-kill-again").click();
  await heading("Revoke 3 API keys");
  await use();
  await says("3 of 3 API keys revoked.");
  assert.deepEqual([organization.adminKeys.map(({ name }) => name), organization.projects.map(({ keys }) => keys.map(({ name }) => name))], [["Joint Bob"], [["Production"], []]]);
  await at("aws-kill-close").click();
});

test("the box closes when somebody takes the switch away meanwhile", async () => {
  await row("OpenAI").getByTestId("aws-kill").click();
  await heading("There is no API key to revoke");
  const { accounts } = (await app.costsOf()).settings;
  await app.save({ accounts: accounts.map(({ kill, ...account }: any) => account) });
  await at("aws-kill-box").waitFor({ state: "hidden" });
  await at("aws-kill").first().waitFor({ state: "detached" });
});

test("the forms for OpenAI fit and can be read on a phone and a desktop", async () => {
  await closeNotices();
  const phone = await app.enter(`/?projectId=${app.project.id}&awsCosts=settings`, PHONE);
  await listed("OpenAI", phone).waitFor(READING);
  await arrived(phone);
  await openTab(page, "settings");
  for (const on of [page, phone]) {
    await listed("OpenAI", on).getByTestId("aws-followed-edit").click();
    await at("aws-kill-on", on).check();
    await at("aws-kill-credentials", on).selectOption({ label: "A new admin key…" });
    await at("aws-kill-key", on).waitFor();
    await at("aws-followed-editor", on).getByText("Kept in Secrets on Dev node A. No conversation gets it.", { exact: true }).waitFor();
    await at("aws-followed-add", on).click();
    await at("aws-choice-service-openai", on).click();
  }
  const small = await phone.evaluate(() => [...document.querySelectorAll<HTMLElement>("#awsCosts :is(button, select, summary, input:not([type=checkbox]))")].filter((control) => control.checkVisibility() && control.getBoundingClientRect().height < 43.5).map((control) => control.dataset.testid ?? control.textContent));
  assert.deepEqual(small, [], "controls a finger cannot hit");
  for (const [name, theme, palette] of THEMES.filter(([id]) => id === "light" || id === "dark")) {
    const found = await Promise.all([page, phone].map(async (on) => { await setTheme(on, theme, palette); await coloured(on); return [...await auditFit(on, ["#awsCosts .aws-body"]), ...await auditContrast(on, ["#awsCosts"])]; }));
    assert.deepEqual(found, [[], []], name);
  }
  await phone.context().close();
  await setTheme(page, "", "");
  await at("aws-followed-cancel").click();
  await at("aws-followed-add").click();
});

test("a machine with an earlier version is offered what it knows, and nothing it would refuse", async () => {
  const { as, own, person } = await app.member("bea"), older = await app.enter("/", undefined, person), sent: any[] = [];
  await app.save({}, { projectId: own, key: await app.saveKey(as, "The shop's key"), as });
  const jump = { id: "live|Amazon EC2|1", source: "live", service: "Amazon EC2", region: "", from: Date.now() - 900_000, to: Date.now() - 60_000, actual: 2.62, expected: 0.78, per: "hour", impact: 44.16, first: false, causes: [] };
  /** Answers as that version did, and keeps what it is asked to save. Of a jump it said what it would cost in a day. */
  await older.route("**/api/aws-costs?*", async (route: Route) => {
    const body = route.request().postDataJSON();
    if (body?.action === "save") sent.push(...body.settings.accounts);
    const response = await route.fetch(), answer = await response.json();
    for (const name of ["openAiKeys", "openAiAccount", "killPolicy"]) delete answer[name];
    for (const account of answer.costs?.accounts ?? []) for (const name of ["service", "title", "kill"]) delete account[name];
    answer.costs?.anomalies?.push({ ...jump, account: answer.costs.accounts[0].id });
    await route.fulfill({ response, json: answer });
  });
  await older.goto(`${app.node.url}/?projectId=${own}&awsCosts=settings`);
  await listed("Production", older).waitFor(READING);
  await at("aws-followed-add", older).click();
  await older.getByText("Dev node A runs an older Joint Bob, which only follows AWS accounts. Update it to add OpenAI.").waitFor();
  assert.equal(await at("aws-choice-service", older).isVisible(), false);
  await listed("Production", older).getByTestId("aws-followed-edit").click();
  await older.getByText("Dev node A runs an older Joint Bob, which has none yet. Update it to set one up here.").waitFor();
  await at("aws-account-name", older).fill("The shop");
  await at("aws-followed-save", older).click();
  await listed("The shop", older).waitFor();
  assert.deepEqual(sent.map((account) => [account.name, "service" in account, "kill" in account]), [["The shop", false, false]]);
  await openTab(older, "anomalies");
  await at("aws-found", older).getByText("$44.16 more a day").waitFor(READING);
  await older.context().close();
});

test("no page had an error", () => { assert.deepEqual([app.errors, app.refusals], [[], []]); });
