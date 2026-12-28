import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function dragBetween(page: import("playwright-core").Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12, from.y + 12, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

test("Bob FAB can be dragged anywhere, dropped on bottom trash to hide, and restored via Cmd+K Master Bob", { timeout: 120_000 }, async (t) => {
  const { page, node, environment } = await nativeUiFixture(t);
  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });

  // Move off Bob's full page and minimize his floating chat so the FAB is visible.
  if (await page.locator("body.bob-chat-page").count()) {
    await page.getByTestId("control-chat-input").fill("open the costs page");
    await page.getByTestId("control-chat-input").press("Enter");
    await page.locator("body.costs-page").waitFor();
  }
  if (await page.locator("body.bob-floating").count()) {
    await page.getByTestId("control-chat-fold").click();
    await page.locator("body.bob-floating").waitFor({ state: "detached" });
  }

  const fab = page.locator("#openControlCenterButton");
  await fab.waitFor({ state: "visible" });
  const initialBox = await fab.boundingBox();
  assert.ok(initialBox, "Bob FAB should have a bounding box");

  // 1. Drag FAB to the upper-left area; should move without opening Bob's chat.
  await dragBetween(
    page,
    { x: initialBox.x + initialBox.width / 2, y: initialBox.y + initialBox.height / 2 },
    { x: 140, y: 140 },
  );
  assert.equal(await page.locator("body.bob-floating").count(), 0, "dragging FAB should not open Bob chat");
  const movedBox = await fab.boundingBox();
  assert.ok(movedBox, "moved FAB should still have a bounding box");
  assert.ok(movedBox.x < 220 && movedBox.y < 220, `expected FAB near (140, 140), got (${movedBox.x}, ${movedBox.y})`);
  const savedPos = await page.evaluate(() => JSON.parse(localStorage.getItem("jointBobFabPos") || "null"));
  assert.ok(savedPos && typeof savedPos.x === "number" && typeof savedPos.y === "number", "FAB position should persist in localStorage");

  // 2. Normal click still opens Bob's floating chat.
  await fab.click();
  await page.locator("body.bob-floating").waitFor();
  await page.getByTestId("control-chat-fold").click();
  await page.locator("body.bob-floating").waitFor({ state: "detached" });
  await fab.waitFor({ state: "visible" });

  // 3. Drag FAB toward the bottom trash zone; trash zone appears, highlights, and hides FAB on drop.
  const startBox = (await fab.boundingBox())!;
  await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(startBox.x + 20, startBox.y + 20, { steps: 3 });

  const trash = page.getByTestId("bob-fab-trash");
  await trash.waitFor({ state: "visible" });
  const trashBox = (await trash.boundingBox())!;
  await page.mouse.move(trashBox.x + trashBox.width / 2, trashBox.y + trashBox.height / 2, { steps: 10 });
  await page.waitForFunction(() => document.querySelector('[data-testid="bob-fab-trash"]')?.classList.contains("over"));
  await page.mouse.up();

  await fab.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => localStorage.getItem("jointBobFabHidden")), "1", "hidden state persists in localStorage");

  // Reload and confirm FAB remains hidden.
  await page.reload();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" }).catch(() => {});
  await page.waitForFunction(() => document.body.classList.contains("bob-fab-hidden"));
  assert.equal(await fab.isVisible(), false, "FAB stays hidden after reload");

  // 4. Open Cmd+K (Spotlight), type "master bob", and bring Bob button back.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.locator("#spotlightDialog[open]").waitFor();
  await page.locator("#spotlightInput").fill("master bob");
  const restoreOption = page.getByTestId("spotlight-option").filter({ hasText: "Master Bob: Bring back Bob button" });
  await restoreOption.waitFor({ state: "visible" });
  await restoreOption.click();

  await page.locator("#spotlightDialog[open]").waitFor({ state: "hidden" });
  await fab.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => localStorage.getItem("jointBobFabHidden")), null, "hidden flag cleared on restore");
  assert.equal(await page.evaluate(() => localStorage.getItem("jointBobFabPos")), null, "saved position reset on restore");
});
