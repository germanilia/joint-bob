import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { api, signIn } from "../dev-nodes.js";
import type { Page } from "playwright-core";
import { backToList, dismissAddress, editorTab, fillSetup, newAutomation, openAutomationRow, openProjectAutomations, saveAutomation, signInToApp } from "./automation-editor-driver.js";

// At the fixture's 900 px the sidebar leaves the project list one row, under its group's sticky header.
const roomForProjects = (page: Page) => page.setViewportSize({ width: 1740, height: 1200 });

test("automation pool picker defaults to the current pool and restores an explicit assignment", { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const profile = await api<{ profile: { id: string } }>(node, auth, "POST", "/provider-profiles", { label: "Synthetic automation", provider: "claude" });
  assert.equal(profile.status, 201);
  const created = await api<{ pool: { id: string } }>(node, auth, "POST", "/provider-profiles/pools", { name: "Synthetic pool", profileIds: [profile.body.profile.id], fallbackModels: {} });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const poolId = created.body.pool.id;
  await roomForProjects(page);
  await signInToApp(page, node.url, environment.username, environment.password);
  await openProjectAutomations(page);

  const picker = page.getByTestId("automation-pool");
  const pickerLoaded = () => page.waitForFunction(() => { const select = document.querySelector<HTMLSelectElement>('[data-testid="automation-pool"]'); return select && !select.disabled && select.options.length > 1; });

  // A schedule: a new automation uses the person's current pool until they choose one; the choice survives reopening, and clearing it does too.
  await newAutomation(page);
  await fillSetup(page, "Pool test", "Synthetic, never executed");
  await editorTab(page, "run");
  await pickerLoaded();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const reasoningBox = await page.getByTestId("automation-reasoning").boundingBox();
  const poolBox = await picker.boundingBox();
  assert.ok(reasoningBox && poolBox, "both dropdowns are visible");
  assert.ok(poolBox.x > reasoningBox.x, "pool is in the column after Reasoning");
  assert.equal(poolBox.y, reasoningBox.y, "pool dropdown aligns with Reasoning");
  assert.equal(poolBox.height, reasoningBox.height, "pool dropdown matches Reasoning's height");
  assert.equal(await picker.inputValue(), "");
  assert.equal(await picker.locator("option").first().textContent(), "Use my current pool");
  await picker.selectOption(poolId);
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool test");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), poolId);
  await picker.selectOption("");
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool test");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), "");
  await backToList(page);

  // A webhook has the same picker and the same round trip.
  await newAutomation(page);
  await page.getByTestId("automation-trigger-webhook").click();
  await fillSetup(page, "Pool webhook", "Synthetic, never executed");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), "");
  await picker.selectOption(poolId);
  await saveAutomation(page);
  await dismissAddress(page);
  await backToList(page);
  await openAutomationRow(page, "Pool webhook");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), poolId);
  await picker.selectOption("");
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool webhook");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), "");

  // Auto reply has a separate assignment. Selecting it does not change the automation's pool.
  await page.getByTestId("automation-autoreply-switch").check();
  await page.getByTestId("automation-autoreply-harness").selectOption("claude");
  const responderPool = page.getByTestId("automation-autoreply-pool");
  await responderPool.locator(`option[value="${poolId}"]`).waitFor({ state: "attached", timeout: 5_000 });
  await responderPool.selectOption(poolId);
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool webhook");
  await editorTab(page, "run");
  await responderPool.locator(`option[value="${poolId}"]`).waitFor({ state: "attached" });
  assert.equal(await responderPool.inputValue(), poolId);
  assert.equal(await picker.inputValue(), "");
});

test("pools the owning machine cannot list are said under Run with pool, without a toast or an error report", { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const reports: string[] = [];
  await page.route("**/api/client-errors", async route => { reports.push(route.request().postData() || ""); await route.fulfill({ json: {} }); });
  // The owning machine's answer when it does not reply in time (src/server/automation-peers.ts).
  let failure = { status: 503, error: "The machine that owns it did not respond. Check its list before retrying." };
  let served = 0;
  await page.route("**/api/automations/profiles**", async route => { served += 1; await route.fulfill({ status: failure.status, json: { error: failure.error } }); });
  await roomForProjects(page);
  await signInToApp(page, node.url, environment.username, environment.password);
  await openProjectAutomations(page);

  await newAutomation(page);
  await editorTab(page, "run");
  const problem = page.getByTestId("automation-pool-problem");
  await problem.waitFor({ state: "visible" });
  assert.equal(await problem.textContent(), "Subscription pools could not be loaded. Reopen the form to retry.");
  assert.ok(served >= 1, "the picker asked for the pools");
  assert.equal(await page.locator(".toast", { hasText: "/api/automations/profiles" }).count(), 0, "a 503 raises no toast");
  await backToList(page);

  // Control: any other failure still toasts and reports, so the empty report list above is not an artifact of the intercept.
  failure = { status: 500, error: "Synthetic pool failure" };
  await newAutomation(page);
  await page.locator(".toast", { hasText: "GET /api/automations/profiles" }).first().waitFor();
  // Reports are posted in order, so once the 500's report is in, a report of the earlier 503 would be too.
  for (const deadline = Date.now() + 10_000; !reports.some(report => report.includes("Synthetic pool failure")) && Date.now() < deadline;) await page.waitForTimeout(50);
  assert.ok(reports.some(report => report.includes("Synthetic pool failure")), "the 500 was reported");
  assert.deepEqual(reports.filter(report => report.includes("did not respond")), [], "the 503 was never reported");
});
