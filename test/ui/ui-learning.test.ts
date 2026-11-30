import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("Learning shows local status and lets a person add and edit a lesson", { timeout: 70_000 }, async (t) => {
  const proposed = "Confirm the last command finished before reporting success.";
  const { page, environment, node } = await nativeUiFixture(t, (root) => ({
    JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log"),
    JOINT_BOB_TEST_ENGINE_REPLY: JSON.stringify({ answer: "Here is a suggested rule.", change: { action: "add", subject: "verification", text: proposed, evidence: "A build finished after the report." } }),
  }));
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-learning").click();
  await page.getByTestId("learning-contributes").waitFor();
  assert.equal(await page.getByTestId("learning-contributes").isChecked(), false);
  await page.getByTestId("learning-new").click();
  await page.getByTestId("learning-subject").fill("verification");
  await page.getByTestId("learning-text").fill("Check evidence before drawing a conclusion.");
  await page.getByTestId("learning-evidence").fill("Manual test lesson");
  await page.getByTestId("learning-save").click();
  await page.getByText("Check evidence before drawing a conclusion.", { exact: true }).waitFor();
  await page.getByTestId("learning-edit").click();
  await page.getByTestId("learning-text").fill("Check current evidence before drawing a conclusion.");
  await page.getByTestId("learning-save").click();
  await page.getByText("Check current evidence before drawing a conclusion.", { exact: true }).waitFor();
  const harnesses = await page.getByTestId("learning-harness").locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  assert.ok(harnesses.includes("pi") && harnesses.includes("claude"), `Harness choices: ${harnesses.join(", ")}`);
  await page.getByTestId("learning-harness").selectOption("claude");
  await page.getByTestId("learning-question").fill("Suggest a rule about checking command completion.");
  const reply = page.waitForResponse((response) => response.url().endsWith("/api/learning/ask") && response.request().method() === "POST");
  await page.getByTestId("learning-ask").click();
  const response = await reply;
  assert.equal(response.status(), 200, await response.text());
  await page.getByTestId("learning-apply").waitFor();
  assert.match(await readFile(path.join(environment.root, "engine.log"), "utf8"), /^claude:/m);
  assert.equal(await page.getByTestId("learning-list").getByText(proposed, { exact: true }).count(), 0);
  await page.getByTestId("learning-apply").click();
  await page.getByTestId("learning-list").getByText(proposed, { exact: true }).waitFor();
  await page.getByTestId("learning-scope-project").click();
  await page.getByTestId("learning-project").waitFor();
  await page.getByTestId("learning-new").click();
  await page.getByTestId("learning-subject").fill("project-checks");
  await page.getByTestId("learning-text").fill("Run the project checks before merging.");
  await page.getByTestId("learning-evidence").fill("An unchecked merge broke the build.");
  await page.getByTestId("learning-save").click();
  await page.getByTestId("learning-list").getByText("Run the project checks before merging.", { exact: true }).waitFor();
  await page.getByTestId("learning-scope-routing").click();
  await page.getByTestId("learning-routing-config").waitFor();
  assert.equal(await page.getByTestId("learning-routing-config").inputValue(), "");
});
