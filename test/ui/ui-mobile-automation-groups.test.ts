import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type Page } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function mobileFixture(t: TestContext) {
  const fixture = await nativeUiFixture(t);
  await fixture.page.setViewportSize({ width: 390, height: 844 });
  return fixture;
}

async function signIn(page: Page, url: string, username: string, password: string) {
  await page.goto(url);
  await page.getByTestId("login-username-input").fill(username);
  await page.getByTestId("login-password-input").fill(password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("phone-tab-projects").waitFor();
}

test("mobile Inbox keeps automation runs but sends team conversations to Teams", { timeout: 120_000 }, async t => {
  const { page, node, environment } = await mobileFixture(t);
  const project = node.projects[0];
  const review = {
    projectId: project.id, projectName: project.name, conversationId: "own-review", sessionId: "own-review", path: "/own-review",
    title: "Review the design", column: "review", agentId: "claude", agentLabel: "Claude", updatedAt: new Date().toISOString(), pendingReviews: [],
  };
  const automation = { kind: "webhook", id: "nightly", name: "Nightly checks" };
  const run = { ...review, conversationId: "auto-review", sessionId: "auto-review", path: "/auto-review", title: "Nightly report", automation };
  const running = { ...run, conversationId: "auto-running", sessionId: "auto-running", path: "/auto-running", title: "Nightly in progress", column: "running", turnRunning: true };
  const alert = { ...review, conversationId: "team-alert:approval", sessionId: "team-alert:approval", title: "Team approval needed", column: "needs-you", team: { id: "team-reports", name: "Reports" }, teamAlert: { teamId: "team-reports", kind: "approval", alertId: "approval" } };
  const team = Array.from({ length: 12 }, (_, index) => ({
    ...review, conversationId: `team-${index}`, sessionId: `team-${index}`, path: `/team-${index}`, title: `Team report ${index}`, team: { id: "team-reports", name: "Reports" },
  }));
  await page.route("**/api/control-center/board*", route => route.fulfill({ json: { projects: [project], cards: [review, run, running, alert, ...team], earlier: [] } }));
  await signIn(page, node.url, environment.username, environment.password);
  await page.getByTestId("phone-tab-inbox").click();
  const group = (id: string) => page.getByTestId(`workspace-group-${id}`);
  await group("review").getByText(review.title, { exact: true }).waitFor();
  await group("needs-you").getByText(alert.title, { exact: true }).waitFor();
  for (const [id, count] of [["automations-needs-you", "0"], ["automations-running", "1"], ["automations-review", "1"]]) {
    const heading = page.getByTestId(`workspace-group-toggle-${id}`);
    await heading.waitFor({ timeout: 3000 });
    assert.equal(await page.getByTestId(`workspace-group-count-${id}`).textContent(), count);
    assert.equal(await heading.getAttribute("aria-expanded"), "false", `${id} starts folded on the phone`);
  }
  const reviews = page.getByTestId("workspace-group-toggle-automations-review");
  await reviews.click();
  await group("automations-review").getByText(run.title, { exact: true }).waitFor();
  assert.deepEqual(await group("review").getByTestId("workspace-group-row").locator("b").allTextContents(), [review.title]);
  assert.ok(!(await page.getByTestId("workspace-groups").innerText()).includes("Team report"), "no team conversation in Inbox");
  await page.reload();
  await group("automations-review").getByText(run.title, { exact: true }).waitFor();
  await reviews.click();
  await page.getByTestId("workspace-group-toggle-team-folders").click();
  await page.getByTestId("workspace-team-folder").getByText(automation.name, { exact: true }).waitFor();
  assert.equal(await page.getByTestId("workspace-team-folder").filter({ hasText: "Reports team" }).count(), 0);
});

test("mobile Projects separates live automation runs by status and leaves reviewed runs in history", { timeout: 120_000 }, async t => {
  const { page, node, environment } = await mobileFixture(t);
  const project = node.projects.find(item => item.name === "Internal Assistant")!;
  const runs = [
    { id: "auto-need", title: "Automation waiting for approval", reviewState: "needs_review", guardianPending: true },
    { id: "auto-run", title: "Automation working now", reviewState: "running", running: true, turnRunning: true },
    { id: "auto-review", title: "Automation waiting for review", reviewState: "needs_review" },
    { id: "auto-history", title: "An older automation run", reviewState: "reviewed" },
  ];
  await page.route(`**/api/projects/${project.id}/sessions*`, async route => {
    const response = await route.fetch();
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const body = await response.json();
    if (body.sessions?.length) for (const run of runs) body.sessions.push({
      ...body.sessions[0], ...run, displayTitle: run.title, conversationId: run.id, path: `/${run.id}.jsonl`, parentSessionPath: null,
      webhookHistory: { webhookId: "nightly", hidden: false },
    });
    await route.fulfill({ response, json: body });
  });
  await signIn(page, node.url, environment.username, environment.password);
  await page.getByTestId("phone-tab-projects").click();
  await page.locator(".project-card", { hasText: project.name }).first().click();
  const list = page.locator("#sessionList");
  await list.locator(".session-card").first().waitFor();
  for (const [index, group] of ["needs-you", "running", "review"].entries()) {
    const heading = list.getByTestId(`session-automations-group-${group}`);
    await heading.waitFor({ timeout: 3000 });
    assert.match(await heading.innerText(), / · 1$/);
    assert.equal(await heading.getAttribute("aria-expanded"), "false");
    assert.ok((await heading.boundingBox())!.height >= 44, "the project heading is a full-size touch target");
    await heading.click();
    const run = list.getByText(runs[index].title, { exact: true });
    await run.waitFor();
    await heading.click();
    await run.waitFor({ state: "detached" });
  }
  const history = list.getByTestId("session-automations-group");
  assert.match(await history.innerText(), / · 1$/);
  await history.click();
  await list.getByText(runs[3].title, { exact: true }).waitFor();
  assert.equal(await list.getByText(runs[2].title, { exact: true }).count(), 0);
});
