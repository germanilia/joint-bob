import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("phone tabs leave room for chat and hide while editing", { timeout: 90_000 }, async (t) => {
  const { page: desktop, node, environment } = await nativeUiFixture(t);
  const context = await desktop.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
  const page = await context.newPage();
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();

  const tabs = page.getByTestId("phone-tabs");
  const project = node.projects.find(project => project.name === "Internal Assistant")!;
  const card = page.locator("#projectList .project-card", { hasText: project.name });
  await card.waitFor();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${project.id}/sessions`, async route => {
    await pending;
    await route.continue();
  });

  // Hold the list request and start the app's action feedback to recreate the overlapping bars.
  let overlap: { topBar: boolean; listBar: boolean };
  try {
    await card.click();
    const listBar = page.getByTestId("session-list-loading-bar");
    await listBar.waitFor();
    const finishAction = await page.evaluateHandle(async () => {
      const { requestStarted } = await import("/app/action-feedback.js");
      return requestStarted({ write: true });
    });
    const topBar = page.getByTestId("action-progress");
    await topBar.waitFor();
    overlap = { topBar: await topBar.isVisible(), listBar: await listBar.isVisible() };
    await finishAction.evaluate(finish => finish(true));
    await finishAction.dispose();
    await topBar.waitFor({ state: "hidden" });
    await listBar.waitFor();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }

  await page.locator("#sessionList .session-card").first().click();
  const input = page.getByTestId("chat-message-input");
  await input.waitFor();
  assert.ok(await tabs.isVisible(), "chat shows the phone tabs");
  const composer = await page.locator("#chatPanel .composer").boundingBox();
  const bar = await tabs.boundingBox();
  assert.ok(composer && bar && composer.y + composer.height <= bar.y, "the tabs sit below the composer");
  await input.fill("Draft");
  // Simulate the viewport changes caused by a phone keyboard opening and closing.
  await page.setViewportSize({ width: 390, height: 530 });
  await tabs.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 844 });
  await tabs.waitFor({ state: "visible" });
  assert.equal(await input.evaluate(element => element === document.activeElement), true);
  assert.equal(await input.inputValue(), "Draft");
  assert.deepEqual(overlap, { topBar: true, listBar: false }, "the screen-top bar covers the loading state");
});
