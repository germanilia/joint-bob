import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("phone model choices refresh when the socket delivers models, and chip outlines stay inside the scroll row", { timeout: 120_000 }, async t => {
  const fixture = await nativeUiFixture(t);
  const context = await fixture.page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(fixture.node.url);
  await page.getByTestId("login-username-input").fill(fixture.environment.username);
  await page.getByTestId("login-password-input").fill(fixture.environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator("#sessionList .session-card").first().click();
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("#messageInput")!.disabled);
  await page.waitForTimeout(500);
  await page.evaluate(async () => {
    const { setModels } = await import(new URL("/app/chat-controls.js", location.href).href);
    const { state } = await import(new URL("/app/state.js", location.href).href);
    setModels([{ harnessId: state.engine, provider: "fixture", id: "pool-model", label: "Pool model" }], state.engine);
  });
  await page.getByTestId("phone-chip-model").click();
  assert.equal(await page.getByTestId("phone-chip-model-option").filter({ hasText: "Pool model" }).count(), 1,
    await page.evaluate(async () => { const { state } = await import(new URL("/app/state.js", location.href).href); return JSON.stringify({ engine: state.engine, models: state.models, options: document.querySelector('[data-testid="phone-chip-model-options"]')?.textContent }); }));
  await page.keyboard.press("Tab");
  for (const chip of ["phone-chip-harness", "phone-chip-model", "phone-chip-effort", "phone-chip-node"]) {
    await page.getByTestId(chip).focus();
    const outline = await page.getByTestId(chip).evaluate(element => ({ offset: getComputedStyle(element).outlineOffset, width: getComputedStyle(element).outlineWidth }));
    assert.ok(parseFloat(outline.width) > 0, `${chip} must have a visible focus outline`);
    assert.ok(parseFloat(outline.offset) <= 0, `${chip} outline extends outside its clipped 44px row: ${JSON.stringify(outline)}`);
  }
});
