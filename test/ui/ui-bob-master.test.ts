import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { waitInPage } from "./wait-in-page.js";

test("Bob Master settings save and reopen with a runnable workflow", { timeout: 90_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  let opened = false;
  await page.route("**/api/bob-master/settings", async route => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), bundled: true, available: true } });
  });
  await page.route("**/api/bob-master/open", async route => {
    assert.equal(route.request().method(), "POST");
    opened = true;
    await route.fulfill({ json: { message: "Bob Master opened on this Mac." } });
  });
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitInPage(page, async () => (await import("/app/state.js")).state.preferencesLoaded);
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-bob-master").click();
  const panel = page.getByTestId("settings-panel-bob-master");
  await panel.locator("#master-save:enabled").waitFor();
  await panel.getByRole("button", { name: "Open Bob Master" }).click({ timeout: 3000 });
  await panel.getByRole("status").getByText("Bob Master opened on this Mac.").waitFor();
  assert.equal(opened, true);
  await panel.locator("#master-voice").selectOption("off");
  await panel.getByRole("button", { name: "Add example" }).click();
  await panel.getByRole("button", { name: "Save Bob Master settings" }).click();
  await panel.getByRole("status").getByText(/^Saved/).waitFor();
  await page.getByTestId("settings-tab-voice").click();
  await page.getByTestId("settings-tab-bob-master").click();
  await panel.locator("#master-save:enabled").waitFor();
  assert.equal(await panel.locator("#master-voice").inputValue(), "off");
  assert.equal(JSON.parse(await panel.locator("#master-workflows").inputValue())[0].name, "Start my day");
  await panel.getByRole("button", { name: "Test saved decision model" }).click();
  await panel.getByRole("status").getByText("Local rules are ready.").waitFor();
});
