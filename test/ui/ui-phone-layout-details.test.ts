import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function signIn(page: Awaited<ReturnType<typeof nativeUiFixture>>["page"], environment: Awaited<ReturnType<typeof nativeUiFixture>>["environment"]) {
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
}

test("phone Settings back arrow shares the heading row", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(node.url);
  await signIn(page, environment);
  await page.getByTestId("phone-tab-settings").click();
  await page.locator("#settingsForm[data-ready='true']").waitFor();
  const arrow = await page.getByTestId("settings-cancel-button").boundingBox();
  const title = await page.locator("#settingsForm .settings-page-title").boundingBox();
  assert.ok(arrow && title);
  assert.ok(Math.abs(arrow.y + arrow.height / 2 - (title.y + title.height / 2)) < 12, "back arrow and Settings title align vertically");
});

test("phone composer focus shows only the outer ring, not a circle around Attach", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(node.url);
  await signIn(page, environment);
  await page.getByTestId("phone-tab-projects").click();
  await page.locator(".project-card").first().click();
  await page.locator("#sessionList .session-card").first().click();
  await page.locator("body.focus-ui.view-chat").waitFor();
  const attach = page.getByTestId("chat-attach-button");
  await page.waitForFunction(() => !(document.querySelector("#attachButton") as HTMLButtonElement).disabled);
  await page.getByTestId("chat-message-input").focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await attach.evaluate(el => el === document.activeElement), true);
  const styles = await attach.evaluate(el => ({
    outlineStyle: getComputedStyle(el).outlineStyle,
    composerShadow: getComputedStyle(el.closest(".composer-row")!).boxShadow,
  }));
  assert.equal(styles.outlineStyle, "none", "Attach has no separate focus circle");
  assert.notEqual(styles.composerShadow, "none", "composer keeps its focus ring");
});
