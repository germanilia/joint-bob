// Deleting an account showed nothing until the delete and a second read of the whole list had finished, and a refused
// delete showed nothing at all. The row now goes at once, and comes back with the reason when the node refuses.
import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

const account = (id: string, label: string) => ({ id, label, provider: "custom", replicate: false, variables: [{ name: "TELEGRAM_BOT_TOKEN", kind: "value", configured: true }], shared: false });
const FIRST = account("00000000-0000-4000-8000-00000000d001", "Team Telegram bot");
const SECOND = account("00000000-0000-4000-8000-00000000d002", "Telegram release bot token");

test("a deleted secret account leaves the list at once, and one the node refuses comes back with the reason", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  let listed = [FIRST, SECOND];
  let reads = 0;
  let releaseDelete!: () => void;
  const held = new Promise<void>((resolve) => { releaseDelete = resolve; });
  await page.route("**/api/secrets", async (route) => {
    reads++;
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const body = await response.json() as { accounts: unknown[] };
    await route.fulfill({ response, json: { ...body, accounts: [...body.accounts, ...listed] } }).catch(() => undefined);
  });
  await page.route("**/api/secrets/accounts/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/").pop();
    if (id === SECOND.id) { await route.fulfill({ status: 403, json: { error: "Shared secret accounts are read-only on this node" } }); return; }
    await held;
    listed = listed.filter((item) => item.id !== id);
    await route.fulfill({ json: { accounts: listed } });
  });
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor();
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#projectList").getByText("Internal Assistant", { exact: true }).waitFor({ state: "attached" });
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-secrets").click();

  const row = (id: string) => page.getByTestId("secret-account-list").locator(`.secret-account-row[data-account-id="${id}"]`);
  const remove = async (id: string) => {
    await row(id).getByTestId("secret-account-more").click();
    await page.getByTestId("secret-account-delete-button").filter({ visible: true }).click();
    await page.getByTestId("confirm-accept-button").click();
  };
  await row(FIRST.id).waitFor();
  const readsBefore = reads;
  await remove(FIRST.id);
  // The delete is still being answered: the row is already gone.
  await row(FIRST.id).waitFor({ state: "detached", timeout: 2_000 });
  releaseDelete();
  await page.getByText("Secret account deleted", { exact: true }).first().waitFor();
  assert.equal(await row(FIRST.id).count(), 0);
  assert.equal(reads, readsBefore, "the list came with the delete's answer, not from another read");

  await remove(SECOND.id);
  await page.getByText("Shared secret accounts are read-only on this node").first().waitFor();
  await row(SECOND.id).waitFor();
});
