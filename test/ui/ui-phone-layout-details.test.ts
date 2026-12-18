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

test("phone composer buttons use a fill and one outer focus ring", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(node.url);
  await signIn(page, environment);
  await page.getByTestId("phone-tab-projects").click();
  await page.locator(".project-card").first().click();
  await page.locator("#sessionList .session-card").first().click();
  await page.locator("body.focus-ui.view-chat").waitFor();
  const input = page.getByTestId("chat-message-input");
  await input.fill("Composer focus test");
  const buttons = ["chat-attach-button", "saved-commands-button", "chat-voice-record", "chat-send-button"];
  const style = (id: string) => page.getByTestId(id).evaluate((element) => {
    const control = getComputedStyle(element);
    return {
      keyboardFocused: element.matches(":focus-visible"),
      outline: control.outlineStyle,
      fill: control.backgroundColor,
      composerShadow: getComputedStyle(element.closest(".composer-row")!).boxShadow,
    };
  });
  await input.blur();
  const idle = await Promise.all(buttons.map(style));
  await input.focus();
  await page.keyboard.press("Shift+Tab");
  for (const [index, id] of buttons.entries()) {
    await page.getByTestId(id).focus();
    const focused = await style(id);
    assert.equal(focused.keyboardFocused, true, id);
    assert.equal(focused.outline, "none", id);
    assert.notEqual(focused.fill, idle[index].fill, `${id} shows which button has keyboard focus`);
    assert.notEqual(focused.composerShadow, idle[index].composerShadow, "the composer still has its outer focus ring");
  }
  await page.emulateMedia({ forcedColors: "active" });
  assert.equal((await style("chat-send-button")).outline, "solid", "forced colors keep a visible button focus indicator");
});
