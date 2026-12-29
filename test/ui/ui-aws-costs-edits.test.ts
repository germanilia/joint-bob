// What a person changes and reads on the page of a project's AWS costs while something else happens: another machine is chosen,
// a reading fails, the settings are changed elsewhere, an answer is slow. AWS and the AI are stand-ins (../fake-aws.ts).
import assert from "node:assert/strict";
import test, { after, afterEach, before } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { Page, Request, Route } from "playwright-core";
import { projectNamed } from "../dev-nodes.js";
import { arrived, becomes, openTab, PHONE, READING, rested, startCostsApp, type CostsApp } from "./aws-costs-app.js";

/** The costs of `first` and `second` are followed; `third` is not set up. */
let app: CostsApp, page: Page, first: string, second: string, third: string;
const at = (testid: string) => page.getByTestId(testid);
const unread = () => at("aws-notices").getByText("The costs could not be read");
const settingsOf = async (projectId = first) => (await app.costsOf(projectId)).settings;

before(async () => {
  app = await startCostsApp();
  [first, second, third] = ["Internal Assistant", "Joint Bob", "Infra Scripts"].map((name) => projectNamed(app.node, name).id);
  const key = await app.saveKey(app.session, "Production costs");
  await app.save({ monthlyBudgetUsd: 1500 }, { key });
  await app.save({ monthlyBudgetUsd: 900 }, { projectId: second, key });
  page = await app.enter("/");
});
after(async () => { await app?.close(); });
afterEach(() => page.unrouteAll({ behavior: "ignoreErrors" }));

/** Opens a project's costs the way a link in a notification does. */
async function open(projectId: string, tab: string): Promise<void> {
  await page.goto(`${app.node.url}/?projectId=${projectId}&awsCosts=${tab}`);
  await page.locator(`[data-testid="aws-tab-${tab}"][aria-pressed="true"]`).waitFor();
}

/** What a request of the page asks for. */
function asked(request: Request): { action?: string; nodeId?: string } {
  const { pathname, searchParams } = new URL(request.url());
  return pathname === "/api/aws-costs" ? { ...JSON.parse(searchParams.get("command") ?? request.postData()!), nodeId: searchParams.get("nodeId") ?? undefined } : {};
}

/** Answers what `wanted` names in another way, until the function it gives back is called or the test ends. */
async function answer(wanted: { action: string; nodeId?: string }, how: (route: Route) => Promise<void>): Promise<() => void> {
  let going = true;
  const matches = (request: Request) => Object.entries({ nodeId: undefined, ...wanted }).every(([key, value]) => asked(request)[key as "action"] === value);
  await page.route("**/api/aws-costs?*", (route) => going && matches(route.request()) ? how(route) : route.fallback());
  return () => { going = false; };
}
const refuse = (route: Route) => route.fulfill({ status: 503, json: { error: "It is off" } });
/** Lets the server act at once, and keeps its answer back until `ready`. */
const late = (ready: Promise<void>) => async (route: Route) => {
  const response = await route.fetch();
  await ready;
  await route.fulfill({ response });
};

/** The machine says that the costs of a project changed. */
const announce = (projectId = first) => page.evaluate((detail) => { dispatchEvent(new CustomEvent("aws-costs-changed", { detail })); }, projectId);

/** Has the page read the costs again, and waits until it shows what it got: that AWS was read `minutes` ago, and what `change` did. */
async function readAgain(minutes: number, change: (costs: any) => void = () => undefined): Promise<void> {
  const stop = await answer({ action: "board" }, async (route) => {
    const response = await route.fetch(), body = await response.json();
    body.costs.accounts[0].check.at = Date.now() - minutes * 60_000;
    change(body.costs);
    await route.fulfill({ response, json: body });
  });
  await announce();
  await at("aws-status").filter({ hasText: `Read ${minutes} min ago` }).waitFor();
  stop();
}

test("the costs of two machines are never mixed up, even when an answer comes late or not at all", async () => {
  const other = { id: "22222222-2222-4222-8222-222222222222", name: "Homeserver", local: false, via: "33333333-3333-4333-8333-333333333333", costs: {}, error: null }, budget = at("aws-budget-state"), machine = at("aws-machine"), through = new Set<string | null>();
  await page.route("**/api/aws-costs/machines?*", async (route) => {
    const response = await route.fetch(), { machines } = await response.json();
    await route.fulfill({ response, json: { machines: [...machines, other] } });
  });
  // The other machine is this one too, with the costs of another project.
  await page.route(`**/api/aws-costs?*nodeId=${other.id}*`, async (route) => {
    const url = new URL(route.request().url()), { nodeId, ...command } = asked(route.request()), body = JSON.stringify({ ...command, projectId: second }), reads = url.searchParams.has("command");
    through.add(url.searchParams.get("via"));
    url.searchParams.delete("nodeId");
    if (reads) url.searchParams.set("command", body);
    await route.continue(reads ? { url: url.href } : { url: url.href, postData: body });
  });
  await open(first, "overview");
  await budget.filter({ hasText: "$1,500" }).waitFor(READING);
  const local = await machine.inputValue(), slow = Promise.withResolvers<void>(), stop = await answer({ action: "board" }, late(slow.promise));
  const [waiting] = await Promise.all([page.waitForRequest((request) => asked(request).action === "board"), at("aws-period").selectOption("last-7-days")]);
  await machine.selectOption(other.id);
  await budget.filter({ hasText: "$900" }).waitFor(READING);
  slow.resolve();
  await (await waiting.response())!.finished();
  await pause(200);
  assert.match(await budget.innerText(), /\$900/, "what the first machine answers late does not show as the second one's");
  stop();

  await openTab(page, "alerts");
  await at("aws-rules-enabled").first().click();
  await becomes(async () => (await settingsOf(second)).rules[0].enabled, false);
  const { rules, monthlyBudgetUsd } = await settingsOf();
  assert.deepEqual([rules[0].enabled, monthlyBudgetUsd, (await settingsOf(second)).monthlyBudgetUsd], [true, 1500, 900]);
  assert.deepEqual([...through], [other.via], "a machine without a line of its own is asked through the one that knows it");

  await machine.selectOption(local);
  await openTab(page, "overview");
  await budget.filter({ hasText: "$1,500" }).waitFor();
  await answer({ action: "board", nodeId: other.id }, refuse);
  await machine.selectOption(other.id);
  await unread().filter({ hasText: "It is off" }).waitFor();
  assert.deepEqual([await budget.count(), await page.locator(".toast", { hasText: "It is off" }).count()], [0, 0], "nothing of the first machine is left, and it is said once");
});

test("the form that sets the costs up stays, with what was chosen, when a reading fails", async () => {
  await page.goto(`${app.node.url}/?projectId=${third}&awsCosts=overview`);
  const key = page.getByRole("checkbox", { name: "Production costs" });
  await key.check();
  const stop = await answer({ action: "board" }, refuse);
  await announce(third);
  await unread().waitFor();
  assert.deepEqual([await key.isChecked(), await at("aws-choice-add").isVisible()], [true, true]);
  stop();
  await announce(third);
  await unread().waitFor({ state: "detached" });
  assert.equal(await key.isChecked(), true);
});

test("alerts switched right after each other are all saved, and a change made elsewhere is told and not undone", async () => {
  await open(first, "alerts");
  const switches = at("aws-rules-enabled"), state = async () => { const { monthlyBudgetUsd, rules } = await settingsOf(); return [monthlyBudgetUsd, ...rules.map((rule: { enabled: boolean }) => rule.enabled)]; };
  const slow = Promise.withResolvers<void>(), stop = await answer({ action: "save" }, late(slow.promise));
  await switches.first().click();
  await switches.nth(1).click();
  slow.resolve();
  await page.waitForResponse((response) => asked(response.request()).action === "save" && !response.request().postDataJSON().settings.rules[1].enabled);
  assert.deepEqual(await state(), [1500, false, false, true, true]);
  stop();
  await readAgain(20);

  // The page does not know yet that the budget is another one.
  const told = Promise.withResolvers<void>(), stopReading = await answer({ action: "board" }, async (route) => { await told.promise; await route.fallback(); });
  await app.save({ monthlyBudgetUsd: 2000 });
  await switches.first().click();
  await page.locator(".toast", { hasText: "These settings were changed somewhere else in the meantime" }).waitFor();
  told.resolve();
  await becomes(() => switches.first().isChecked(), false);
  assert.deepEqual(await state(), [2000, false, false, true, true]);
  stopReading();
  await rested(page);
  await switches.first().click();
  await becomes(state, [2000, true, false, true, true]);
});

test("saved settings stay in the form when the costs cannot be read right after", async () => {
  await open(first, "settings");
  const budget = at("aws-budget"), save = at("aws-settings-save");
  await budget.fill("1700");
  const stop = await answer({ action: "board" }, refuse);
  await save.click();
  await page.locator(".toast", { hasText: "Settings saved" }).waitFor();
  await unread().waitFor();
  assert.equal(await budget.inputValue(), "1700");
  stop();
  await announce();
  await unread().waitFor({ state: "detached" });
  assert.equal(await budget.inputValue(), "1700");
  await at("aws-unusual-percent").fill("45");
  await rested(page);
  await save.click();
  await becomes(async () => { const { monthlyBudgetUsd, anomalies } = await settingsOf(); return [monthlyBudgetUsd, anomalies.minPercent]; }, [1700, 45]);
});

test("a value that cannot be saved is said with the name of its field, and nothing is lost", async () => {
  const saved = await settingsOf(), problem = at("aws-settings-problem");
  await open(first, "settings");
  const refused: Array<[field: string, typed: string, words: string]> = [
    ["aws-unusual-percent", "12.5", "“And this percent more” takes a whole number from 1 to 10,000"], ["aws-breakdown-tags", "env, team, owner, stage", "“Also break down by these tags” takes up to 3"],
    // A number that is not finished has no value, like an empty field, which means no budget.
    ["aws-budget", "15e", "“Monthly budget (USD)” takes a number from 0.01 to 1,000,000,000"],
  ];
  for (const [field, typed, words] of refused) {
    const control = at(field).first(), was = await control.inputValue();
    await control.fill("");
    await control.pressSequentially(typed);
    await at("aws-settings-save").click();
    assert.equal(await problem.innerText(), words);
    await control.fill("");
    await control.fill(was);
  }
  await at("aws-followed-edit").click();
  await at("aws-often").selectOption({ label: "On a schedule…" });
  await at("aws-schedule-change").click();
  await at("aws-followed-editor").getByTestId("automation-interval-minutes").fill("2000");
  await at("aws-followed-save").click();
  await at("aws-followed-editor").getByText("“Repeat every (minutes)” takes a whole number from 1 to 1,440").waitFor();
  await at("aws-followed-cancel").click();
  await openTab(page, "alerts");
  await at("aws-rules-add").click();
  await at("aws-rule-name").fill("Sizes");
  await at("aws-rule-kind").selectOption("question");
  await at("aws-rule-text").fill("Why?");
  await at("aws-rules-save").click();
  await at("aws-rules-editor").getByText("Write out the question").waitFor();
  await at("aws-rule-text").fill("Did anything change its size?");
  await at("aws-rule-repeat").fill("1000");
  await at("aws-rules-save").click();
  await at("aws-rules-editor").getByText("“Say it again every … hours while it goes on” takes a whole number from 1 to 720").waitFor();
  assert.deepEqual(await settingsOf(), saved);
});

test("a reading leaves alone what the person is in the middle of", async () => {
  await app.ask({ action: "create-report", content: { name: "The week", accounts: [], period: "last-7-days", sections: ["services"] } });
  await open(first, "reports");
  const remove = at("aws-report-delete");
  await remove.focus();
  await page.keyboard.press("Enter");
  assert.equal(await remove.innerText(), "Delete it?");
  await readAgain(20);
  assert.equal(await remove.innerText(), "Delete it?", "it still asks once more");
  await openTab(page, "overview");
  const service = at("aws-ranked-services").getByRole("button").nth(1);
  await service.focus();
  await readAgain(30, (costs) => { costs.services.rows[1].usd = 12_345; });
  assert.match(await service.innerText(), /\$12,345\.00/);
  assert.equal(await service.evaluate((button) => button === document.activeElement), true, "the keyboard is where it was");
});

test("when something happened is told to the second, in the reader's own time and in UTC, and when they were told if that was later", async () => {
  // Half an hour after midnight in Jerusalem, which is the day before in UTC; and noon.
  const midnight = Date.parse("2026-03-01T22:30:05Z"), noon = midnight + 12 * 3_600_000, last = noon + 90_000;
  const alert = (title: string, times: object) => ({ id: title, ruleId: "", rule: "Suspicious", subject: title, title, text: "", at: midnight, sentAt: midnight, resolvedAt: midnight, deliveries: [], ...times });
  await answer({ action: "board" }, async (route) => {
    const response = await route.fetch(), body = await response.json(), account = body.costs.settings.accounts[0].id;
    body.costs.alerts = [alert("At once", { happenedAt: midnight, at: midnight + 15_000 }), alert("Later", { happenedAt: midnight, at: midnight + 2 * 3_600_000 }), alert("Goes on", { resolvedAt: null })];
    body.costs.suspicions = [{ id: "address", account, kind: "address", severity: "low", title: "Dana works from elsewhere", text: "", explanation: null, actor: "dana", at: noon, last, day: null, from: "", region: "", service: "", count: 2, events: [{ at: noon, text: "StartSession" }, { at: last, text: "GetSecretValue" }] }];
    await route.fulfill({ response, json: body });
  });
  /** Safari puts an “at” where Chrome has a comma, and both have narrow spaces. */
  const words = async (list: string, parts: string) => (await at(list).locator(parts).allInnerTexts()).map((text) => text.replace(/\s/g, " ").replaceAll(" at ", ", "));
  await open(first, "alerts");
  await at("aws-alerts").getByText("Goes on").waitFor();
  assert.deepEqual(await words("aws-alerts", "small"), [
    "Mar 2, 12:30:05 AM (Mar 1, 10:30:05 PM UTC) · told 15 s after it happened · Suspicious",
    "Mar 2, 12:30:05 AM (Mar 1, 10:30:05 PM UTC) · told on Mar 2, 02:30 AM · Suspicious",
    "since Mar 2, 12:30:05 AM (Mar 1, 10:30:05 PM UTC) · Suspicious",
  ]);
  await openTab(page, "anomalies");
  const strange = at("aws-found").getByRole("listitem").filter({ has: page.locator("strong", { hasText: "Dana works from elsewhere" }) });
  await strange.getByText("2 events").click();
  assert.deepEqual((await words("aws-found", "time")).slice(-3), ["Mar 2, 12:30:05 PM – 12:31:35 PM (10:30:05 AM – 10:31:35 AM UTC)", "Mar 2, 12:30:05 PM (10:30:05 AM UTC)", "Mar 2, 12:31:35 PM (10:31:35 AM UTC)"]);
});

test("a sentence that is not true any more is written anew", async () => {
  assert.deepEqual(await page.evaluate(async () => {
    const { refill } = await import("/app/aws-costs-format.js"), line = document.createElement("p");
    return ["after some minutes", "within ten seconds"].map((words) => { refill(line, [words]); return line.textContent; });
  }), ["after some minutes", "within ten seconds"]);
});

test("the page is refreshed as often as the person chose, and what they ask for is awaited at any pace", async () => {
  let readings = 0;
  page.on("request", (request) => { if (asked(request).action === "board") readings += 1; });
  const within = async (ms: number) => { const before = readings; await pause(ms); return readings - before; }, pace = at("aws-refresh");
  await open(first, "overview");
  await at("aws-status").filter({ hasText: /Next in \d+ (s|min)|Next now/ }).waitFor(READING);
  await pace.selectOption("by-hand");
  await pause(500);
  const [, still] = await Promise.all([announce(), within(4000)]);
  assert.equal(still, 0, "nothing makes it read by itself");
  await at("aws-check").click();
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('[data-testid="aws-check"]')!.disabled);
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[data-testid="aws-check"]')!.disabled, undefined, READING);
  await pace.selectOption("5");
  await pause(500);
  const often = await within(11_000);
  assert.ok(often >= 2 && often <= 3, `every five seconds: ${often} readings in eleven`);
  await page.reload();
  await at("aws-refresh").waitFor();
  assert.equal(await pace.inputValue(), "5", "the choice is remembered");
  await pace.selectOption("at-once");
  await pause(500);
  const before = readings;
  await announce();
  await becomes(async () => readings > before, true);
});

test("a report that is gone leaves the app in its place", async () => {
  await open(first, "reports");
  const { reports: [{ id }] } = await app.costsOf(), stop = await answer({ action: "board" }, refuse), csv = at("aws-report-csv");
  await app.ask({ action: "delete-report", id });
  const address = page.url();
  await csv.click();
  await pause(1000);
  assert.deepEqual([page.url(), await csv.isVisible()], [address, true]);
  stop();
});

test("a question is laid out in the direction of its language", async () => {
  await open(first, "overview");
  await at("aws-question").fill("למה אתמול עלה יותר?");
  await at("aws-ask").click();
  const answered = at("aws-answer").filter({ hasText: "למה אתמול עלה יותר?" });
  await answered.waitFor(READING);
  assert.deepEqual(await answered.locator("strong, p").evaluateAll((parts) => parts.map((part) => getComputedStyle(part).direction)), ["rtl", "ltr"], "the stand-in answers in English");
});

test("on a phone, what a chart says at a touch stays to be read", async () => {
  const phone = await app.enter(`/?projectId=${first}&awsCosts=overview`, PHONE), panel = phone.getByTestId("aws-panel-month"), tip = panel.locator(".aws-tip");
  await panel.locator("svg.cost-chart").waitFor(READING);
  await phone.getByTestId("aws-month-chart").tap();
  await tip.waitFor();
  await pause(500);
  assert.match(await tip.innerText(), /so far|by then/);
  await phone.context().close();
});

test("a phone that is turned upright with the page open shows the page alone", async () => {
  const phone = await app.enter(`/?projectId=${first}&awsCosts=overview`, { ...PHONE, viewport: { width: 844, height: 390 } });
  await phone.getByTestId("aws-forecast-total").waitFor();
  await phone.setViewportSize(PHONE.viewport);
  await phone.waitForFunction((width) => document.querySelector("#awsCosts")!.getBoundingClientRect().width === width, PHONE.viewport.width);
  await arrived(phone);
  const over = await phone.evaluate(() => {
    const found = new Set<string>();
    for (let y = 4; y < innerHeight; y += 12) for (let x = 4; x < innerWidth; x += 12) {
      const top = document.elementFromPoint(x, y)!;
      if (!top.closest("#awsCosts")) found.add(top.outerHTML.slice(0, 90));
    }
    return [...found];
  });
  assert.deepEqual(over, [], "parts of the app that lie over the page");
  await phone.context().close();
});

test("nobody sees the costs of the person before them", async () => {
  const { as, own, person } = await app.member("bea");
  await app.save({}, { projectId: own, key: await app.saveKey(as, "The shop's key"), as });
  const reader = await app.enter(`/?projectId=${own}&awsCosts=overview`, undefined, person), total = reader.getByTestId("aws-forecast-total");
  await total.filter({ hasText: "$" }).waitFor(READING);
  await reader.getByTestId("aws-close").click();
  // Somebody else signs in on this page and opens the same project; nothing is answered yet.
  await reader.route("**/api/aws-costs**", () => undefined);
  await reader.evaluate(async (projectId) => {
    const [{ state }, { openProjectCosts }] = await Promise.all([import("/app/state.js" as string), import("/app/aws-costs-open.js" as string)]);
    state.accountId = "somebody else";
    void openProjectCosts(projectId);
  }, own);
  await reader.getByTestId("aws-costs").getByText("Reading…").waitFor();
  assert.equal(await total.count(), 0);
  await reader.context().close();
});

test("a part of the page that the machine did not answer is a warning, and no fault is reported", async () => {
  const reports: string[] = [];
  await page.route("**/api/client-errors", async (route) => { reports.push(route.request().postData() ?? ""); await route.fulfill({ json: {} }); });
  const stop = await answer({ action: "breakdown" }, refuse);
  await open(first, "breakdown");
  await page.locator(".toast-warning", { hasText: "It is off" }).waitFor();
  await rested(page);
  assert.deepEqual([await page.locator(".toast-error", { hasText: "It is off" }).count(), await unread().count(), reports.filter((report) => report.includes("It is off"))], [0, 0, []], "the board still loads, and nothing is reported");
  stop();
});

test("a change the machine did not answer is a warning, and no fault is reported", async () => {
  const reports: string[] = [];
  await page.route("**/api/client-errors", async (route) => { reports.push(route.request().postData() ?? ""); await route.fulfill({ json: {} }); });
  const stop = await answer({ action: "check" }, refuse);
  await open(first, "overview");
  await at("aws-check").click();
  await page.locator(".toast-warning", { hasText: "It is off" }).waitFor();
  await rested(page);
  assert.deepEqual([await page.locator(".toast-error", { hasText: "It is off" }).count(), await unread().count(), reports.filter((report) => report.includes("It is off"))], [0, 0, []], "nothing is reported");
  stop();
});

test("no page had an error", () => { assert.deepEqual(app.errors, []); });
