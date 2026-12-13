import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { backToList, dismissAddress, editorTab, fillSetup, newAutomation, openAutomationRow, openProjectAutomations, saveAutomation, signInToApp } from "./automation-editor-driver.js";

test("Runs on defaults to this machine, refuses AgentCore without a git origin, and keeps AgentCore once the project has one", { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 1700, height: 1100 });
  await signInToApp(page, node.url, environment.username, environment.password);
  await openProjectAutomations(page);

  await newAutomation(page);
  await fillSetup(page, "Cloud check", "Check the project");
  await editorTab(page, "run");
  const runsOn = page.getByTestId("automation-execution-target");
  assert.equal(await runsOn.inputValue(), "local");
  assert.deepEqual(await runsOn.locator("option").allTextContents(), ["This machine", "AgentCore (cloud)"]);

  // Git is a prerequisite: the fixture project has no origin, so the save is refused where the person can read why.
  await runsOn.selectOption("agentcore");
  await page.getByTestId("automation-save").click();
  await page.waitForFunction(() => /origin remote/i.test(document.body.textContent ?? ""));
  assert.doesNotMatch((await page.getByTestId("automation-status").textContent()) ?? "", /created|saved/i);

  // Once the project has an https origin the same choice saves and survives reopening.
  const project = node.projects[0].path;
  execFileSync("git", ["init", "-q"], { cwd: project });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/owner/repo.git"], { cwd: project });
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Cloud check");
  await editorTab(page, "run");
  assert.equal(await runsOn.inputValue(), "agentcore");

  // Back to this machine, and a webhook automation offers the same choice.
  await runsOn.selectOption("local");
  await saveAutomation(page);
  await backToList(page);
  await newAutomation(page);
  await page.getByTestId("automation-trigger-webhook").click();
  await fillSetup(page, "Cloud hook", "Check the project");
  await editorTab(page, "run");
  await page.getByTestId("automation-execution-target").selectOption("agentcore");
  await saveAutomation(page);
  await dismissAddress(page);
  await backToList(page);
  await openAutomationRow(page, "Cloud hook");
  await editorTab(page, "run");
  assert.equal(await page.getByTestId("automation-execution-target").inputValue(), "agentcore");
});
