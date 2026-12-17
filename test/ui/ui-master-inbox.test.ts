import { waitForAppStarted } from "./wait-in-page.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("Master Bob in Inbox groups local CLI turns, shows the failure, and deletes only that call", { timeout: 90_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const sessionId = randomUUID();
  function record(sessionId: string, request: string, error?: string) {
    const turn = { sessionId, request, id: randomUUID(), error, result: "Opened Chrome", planner: "fixture model", actions: ["Opening browser"],
      startedAt: new Date().toISOString(), durationMs: 765, status: error ? "failed" : "completed" };
    const result = execFileSync(process.execPath, ["--import", "tsx", "src/bob-master/cli.ts"],
      { encoding: "utf8", env: { ...process.env, HOME: environment.home, JOINT_BOB_DATA_DIR: node.dataDir }, input: JSON.stringify({ op: "record", turn }) });
    assert.deepEqual(JSON.parse(result), {});
  }
  record(randomUUID(), "Other conversation");
  record(sessionId, "Open a website");
  record(sessionId, "Export the links", "Insufficient matches");
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitForAppStarted(page);
  await page.getByTestId("projects-open-control-center-button").click();
  await page.getByTestId("master-inbox-open").click({ timeout: 5000 });
  const dialog = page.getByTestId("master-history");
  await dialog.getByText("Open a website", { exact: true }).click();
  await dialog.getByText("Insufficient matches", { exact: true }).waitFor();
  assert.equal(await dialog.locator("article").count(), 2);
  assert.match(await dialog.innerText(), /fixture model/);
  await page.setViewportSize({ width: 390, height: 780 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await dialog.getByRole("button", { name: "Delete call" }).click();
  await dialog.getByRole("button", { name: "Confirm delete" }).click();
  await dialog.getByText("Other conversation", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("Open a website", { exact: true }).count(), 0);
});
