// The left bar's alerts were the teams' only, and were found by who scrolled to the end of a long list of projects.
import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("the left bar lists the alerts of the Control panel and the teams, with a row that stays in view and leads to them", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const project = node.projects[0], now = Date.now();
  const alert = (id: string, title: string, minutes: number, going: boolean) => ({ id, title, at: now - minutes * 60_000, going });
  await page.route("**/api/aws-costs/projects?**", (route) => route.fulfill({ json: { complete: true, projects: [{
    projectId: project.id, name: project.name, enabled: true, account: null, accounts: 1, checkedAt: now, error: null, spent: 12, forecast: 40, budget: null,
    alerts: [alert("a1", "worker-gpu started: +$3.10 an hour", 4, false), alert("a2", "The month is on its way to $900", 90, true)],
  }] } }));
  const team = { id: "team-a", name: "Ninjas", clusterId: "c", clusterName: "Ninjas", hostNodeId: "h", hostName: "Host", local: false, shared: false, projectId: "p", coordinatorRole: "chief", members: [{ role: "chief", name: "Splinter", coordinator: true, ready: true }],
    status: { working: 0, alerts: [{ id: "access:1", kind: "access", title: "Key needed: Renew the Gmail credential", createdAt: new Date(now - 600_000).toISOString() }], latestAt: null, activityTimes: [] } };
  await page.route(/\/api\/team-hub(\?.*)?$/, (route) => route.fulfill({ json: { teams: [team], unreachable: [] } }));
  await page.route("**/api/control-center/system", (route) => route.fulfill({ json: { messages: [{ id: "s", severity: "warning", title: "Pi is not signed in", where: "Settings", why: "No model answers.", steps: ["Sign in"] }] } }));
  await page.setViewportSize({ width: 1440, height: 640 });
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("workspace-nav-home-button").click();

  const row = page.getByTestId("bar-alerts"), items = page.getByTestId("bar-alerts-list").getByTestId("bar-alert"), foot = page.getByTestId("foot-alerts"), count = page.getByTestId("bar-alerts-count");
  await page.waitForFunction(() => document.querySelector("#barAlertsCount")?.textContent === "4");
  assert.deepEqual(await items.locator("strong").allTextContents(), ["Pi is not signed in", "worker-gpu started: +$3.10 an hour", "Key needed: Renew the Gmail credential", "The month is on its way to $900"]);
  const places = () => page.evaluate(() => {
    const [bar, head, list] = ["#workspaceRecent", "#barAlertsHead", "#barAlertsList"].map((selector) => document.querySelector(selector)!.getBoundingClientRect().bottom);
    return { bar, head, list };
  });
  assert.equal(await foot.isVisible(), false, "one row at a time");
  // The list is below what the bar shows; its heading is at the lower edge all the same.
  const before = await places();
  assert.ok(before.list > before.bar && before.head <= before.bar + 1 && before.head > before.bar - 12, JSON.stringify(before));
  if (process.env.JOINT_BOB_TEST_SHOT) await page.screenshot({ path: `${process.env.JOINT_BOB_TEST_SHOT}-1.png`, clip: { x: 0, y: 0, width: 420, height: 640 } });
  await row.click();
  await page.waitForFunction(() => document.querySelector("#barAlertsList")!.getBoundingClientRect().bottom <= document.querySelector("#workspaceRecent")!.getBoundingClientRect().bottom + 1);
  if (process.env.JOINT_BOB_TEST_SHOT) await page.screenshot({ path: `${process.env.JOINT_BOB_TEST_SHOT}-2.png`, clip: { x: 0, y: 0, width: 420, height: 640 } });

  // One that goes on stays when it is opened; one that only happened is done with.
  await items.filter({ hasText: "The month is on its way" }).click();
  await page.locator("#awsCosts[open]").waitFor();
  assert.equal(await count.innerText(), "4");
  await items.filter({ hasText: "worker-gpu" }).click();
  await items.filter({ hasText: "worker-gpu" }).waitFor({ state: "detached" });
  assert.equal(await count.innerText(), "3");
  for (const facts of await items.locator("small").allTextContents()) assert.match(facts, /^.*\b\d{1,2}\b.* \d{2}:\d{2}.* · /);
  assert.equal(await page.getByTestId("bar-alerts-list").getByTestId("bar-alert-close").count(), 3);
  await page.getByRole("button", { name: "Dismiss “The month is on its way" }).first().click();
  assert.equal(await count.innerText(), "2");
  await items.filter({ hasText: "Pi is not signed in" }).click();
  await page.getByTestId("inbox-system-dialog").waitFor();
  await page.getByTestId("inbox-system-close").click();

  // While the bar shows another list, the row is above the person's name and opens them there.
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await foot.click();
  await page.getByTestId("foot-alerts-list").getByText("Key needed").waitFor();
  if (process.env.JOINT_BOB_TEST_SHOT) await page.screenshot({ path: `${process.env.JOINT_BOB_TEST_SHOT}-3.png`, clip: { x: 0, y: 0, width: 420, height: 640 } });
  // A dismissed one stays away after the page is loaded again, also when it told no time of its own.
  await page.getByTestId("foot-alerts-list").getByRole("button", { name: "Dismiss “Pi is not signed in”" }).click();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#barAlertsCount")?.textContent === "1");
});
