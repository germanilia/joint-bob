import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("publish a captured system error to a saved ntfy destination from Settings", { timeout: 120_000 }, async t => {
  const published: Array<{ topic: string; message: string }> = [];
  const fixture = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => { published.push(JSON.parse(body)); response.end("{}"); });
  });
  await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => fixture.close(() => resolve())));
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-notifications").click();
  await page.getByTestId("ntfy-add-details").locator("summary").click();
  await page.getByTestId("ntfy-service-name-input").fill("Test service");
  await page.getByTestId("ntfy-service-url-input").fill(`http://127.0.0.1:${address.port}`);
  await page.getByTestId("ntfy-service-add-button").click();
  await page.getByTestId("ntfy-service-list").getByText("Test service").waitFor();

  await page.getByRole("button", { name: "Add destination" }).click();
  await page.locator("#errorDestinationType").selectOption("ntfy");
  await page.locator("#errorDestinationService").selectOption({ label: "Test service" });
  await page.locator("#errorDestinationName").fill("On-call fixture");
  await page.locator("#errorDestinationTopic").fill("ui-system-errors");
  await page.getByRole("button", { name: "Save destination" }).click();
  const saved = page.locator("#errorSettingsStatus").getByText("Suggestions saved.");
  await page.locator("#errorDefaultSystem").selectOption({ label: "On-call fixture · ntfy" });
  await saved.waitFor();
  const queued = page.waitForResponse(response => response.url().endsWith("/api/client-errors") && response.status() === 202);
  await page.evaluate(() => console.error("Database write lock not obtained for /Users/test/project/index.db"));
  await queued;
  assert.equal(published.length, 0, "capturing an error does not publish it");

  await page.locator("#recentSystemErrors summary").click();
  await page.locator("#systemErrorCause").selectOption("infrastructure");
  await page.locator("#systemErrorList li").filter({ hasText: "Database write lock not obtained" }).getByRole("button", { name: "Publish…" }).click();
  const dialog = page.getByRole("dialog", { name: "Publish error" });
  await dialog.getByText("System error · Infrastructure").waitFor();
  assert.match(await dialog.locator("#publishErrorSummary").innerText(), /\[path\]/);
  assert.equal(published.length, 0, "opening the preview does not publish it");
  await dialog.getByRole("button", { name: "Publish error" }).click();
  await dialog.getByText("Accepted by On-call fixture.").waitFor();
  assert.equal(published.length, 1);
  assert.equal(published[0].topic, "ui-system-errors");
  assert.match(published[0].message, /Database write lock not obtained/);
  assert.doesNotMatch(published[0].message, /\/Users\/|\n\s*at /);
});
