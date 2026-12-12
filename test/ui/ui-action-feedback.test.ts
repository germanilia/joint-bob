// Every action shows at once that it was taken, on any screen, whatever that screen does after it saves
// (app/action-feedback.js). Connections is used here because it still reads its whole page again after a delete:
// the bar and the busy button come from api.js, and the card leaves when its Delete is confirmed, not when the page
// has read everything again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("an action shows at once that it is running, and a confirmed Delete takes its card away until the node answers", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "hidden" });
  await page.locator(".project-card").first().waitFor();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-connections").click();
  await page.getByTestId("provider-profile-add").waitFor();
  await page.getByTestId("provider-profile-provider-pi").click();
  await page.getByTestId("provider-profile-provider-openai-codex").click();
  for (const label of ["Kept account", "Refused account"]) {
    await page.getByTestId("provider-profile-label").fill(label);
    await page.getByTestId("provider-profile-add").click();
    await page.getByTestId("provider-profile-row").filter({ hasText: label }).waitFor();
  }
  const card = (label: string) => page.getByTestId("provider-profile-row").filter({ hasText: label });
  const bar = page.getByTestId("action-progress");

  // A delete the node is slow to answer: the card goes as soon as it is confirmed, and the bar runs meanwhile.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/provider-profiles/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    if ((await card("Refused account").getAttribute("data-profile-id")) === new URL(route.request().url()).pathname.split("/").pop()) {
      await route.fulfill({ status: 409, json: { error: "This profile is used by a running turn" } });
      return;
    }
    await held;
    await route.fallback();
  });
  await card("Kept account").getByTestId("provider-profile-delete").click();
  await page.getByTestId("confirm-accept-button").click();
  await card("Kept account").waitFor({ state: "hidden", timeout: 1_000 });
  await bar.waitFor({ state: "visible", timeout: 1_000 });
  release();
  await bar.waitFor({ state: "hidden" });
  await card("Kept account").waitFor({ state: "detached" });

  // A refused delete brings the card back and says why.
  await card("Refused account").getByTestId("provider-profile-delete").click();
  await page.getByTestId("confirm-accept-button").click();
  await page.locator(".toast-message", { hasText: "This profile is used by a running turn" }).first().waitFor();
  await card("Refused account").waitFor({ state: "visible" });

  // Any other action marks the button that started it busy while it runs, so a second click does nothing.
  let releaseShare = () => {};
  const sharing = new Promise<void>((resolve) => { releaseShare = resolve; });
  await page.route("**/api/provider-profiles/*/sharing", async (route) => { await sharing; await route.fallback(); });
  const share = card("Refused account").getByTestId("provider-profile-sharing");
  await share.click();
  await page.getByTestId("confirm-accept-button").click();
  await bar.waitFor({ state: "visible", timeout: 1_000 });
  assert.equal(await share.getAttribute("data-action-busy"), "true", "the button that asked is busy until the node answers");
  releaseShare();
  await card("Refused account").filter({ hasText: "Shared for automation" }).waitFor();
  await bar.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".action-busy").count(), 0, "nothing stays busy");
});
