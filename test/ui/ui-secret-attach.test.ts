// A new secret account was saved, but nothing said that no agent receives it until it is attached somewhere: a person saved
// it three times and still had no access. Saving now asks where agents may use it, and the list marks one that is unused.
import assert from "node:assert/strict";
import test from "node:test";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("a new account asks where agents can use it, and the list marks one that is attached nowhere", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#projectList").getByText("Internal Assistant", { exact: true }).waitFor({ state: "attached" });
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-secrets").click();
  await page.getByTestId("secret-account-add-button").click();
  await page.getByTestId("secret-account-provider-input-search").fill("custom");
  await page.getByTestId("secret-account-provider-input-option").click();
  await page.getByTestId("secret-account-label-input").fill("Release token");
  await page.getByTestId("secret-variable-name-input").first().fill("RELEASE_TOKEN");
  await page.getByTestId("secret-variable-value-input").first().fill("synthetic-only");
  await page.getByTestId("secret-account-save-button").click();

  const dialog = page.getByTestId("secret-attach-dialog");
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Where can agents use Release token\?/);
  await page.getByTestId("secret-attach-cancel-button").click();
  const row = page.locator(".secret-account-row", { hasText: "Release token" });
  const unattached = row.getByTestId("secret-account-unattached");
  assert.equal(await unattached.innerText(), "Not attached · Attach…");

  await unattached.click();
  const project = node.projects[0];
  await dialog.locator(`[data-scope-type="project"][data-scope-id="${project.id}"]`).check();
  if (process.env.JOINT_BOB_TEST_SHOT) await page.screenshot({ path: process.env.JOINT_BOB_TEST_SHOT });
  await page.getByTestId("secret-attach-save-button").click();
  await dialog.waitFor({ state: "detached" });
  await unattached.waitFor({ state: "detached" });
  const session = await signIn(environment, node);
  const scope = () => api<{ accountIds: string[] }>(node, session, "GET", `/secrets/scopes/project/${project.id}`);
  assert.equal((await scope()).body.accountIds.length, 1);

  await row.getByTestId("secret-account-more").click();
  await page.getByTestId("secret-account-attach-button").filter({ visible: true }).click();
  assert.equal(await dialog.locator(`[data-scope-type="project"][data-scope-id="${project.id}"]`).isChecked(), true);
  await dialog.locator(`[data-scope-type="project"][data-scope-id="${project.id}"]`).uncheck();
  await page.getByTestId("secret-attach-save-button").click();
  await unattached.waitFor();
  assert.deepEqual((await scope()).body.accountIds, []);
});
