import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { api, signIn } from "../dev-nodes.js";
import type { Page } from "playwright-core";
import { backToList, dismissAddress, editorTab, fillSetup, newAutomation, openAutomationRow, openProjectAutomations, saveAutomation, signInToApp } from "./automation-editor-driver.js";

// At the fixture's 900 px the sidebar leaves the project list one row, under its group's sticky header.
const roomForProjects = (page: Page) => page.setViewportSize({ width: 1740, height: 1200 });

test("automation pickers follow the selected pool or standalone profile and restore saved choices", { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const profile = await api<{ profile: { id: string } }>(node, auth, "POST", "/provider-profiles", { label: "Synthetic automation", provider: "claude" });
  assert.equal(profile.status, 201);
  const created = await api<{ pool: { id: string } }>(node, auth, "POST", "/provider-profiles/pools", { name: "Synthetic pool", profileIds: [profile.body.profile.id], fallbackModels: {} });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const responderPoolId = created.body.pool.id;
  const direct = await api<{ profile: { id: string } }>(node, auth, "POST", "/provider-profiles", { label: "Standalone Pi", provider: "pi" });
  const codex = await api<{ profile: { id: string } }>(node, auth, "POST", "/provider-profiles", { label: "Pooled Codex", provider: "openai-codex" });
  assert.equal(direct.status, 201);
  assert.equal(codex.status, 201);
  const directId = direct.body.profile.id;
  for (const [id, credentials] of [
    [directId, { openai: { type: "api_key", key: "fixture-openai" } }],
    [codex.body.profile.id, { "openai-codex": { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3_600_000 } }],
  ] as const) {
    const authDir = path.join(node.dataDir, "provider-profile-auth", id);
    await mkdir(authDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(authDir, "auth.json"), JSON.stringify(credentials), { mode: 0o600 });
  }
  const pooled = await api<{ pool: { id: string } }>(node, auth, "POST", "/provider-profiles/pools", { name: "Codex only", profileIds: [codex.body.profile.id], fallbackModels: {} });
  assert.equal(pooled.status, 201);
  const poolId = pooled.body.pool.id;
  for (const id of [responderPoolId, poolId]) {
    const marked = await api(node, auth, "PUT", `/provider-profiles/pools/${id}/automation`, { automation: true });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
  }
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
  const harness = page.getByTestId("automation-harness");
  const model = page.getByTestId("automation-model");
  const reasoning = page.getByTestId("automation-reasoning");
  const values = (id: string) => page.getByTestId(id).locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
  await picker.selectOption(poolId);
  assert.deepEqual(await values("automation-harness"), ["pi", "bob-auto"], "the pool cannot offer the machine's Claude harness");
  assert.equal(await harness.inputValue(), "pi");
  const pooledModels = (await values("automation-model")).filter(value => value !== "bob-auto");
  assert.ok(pooledModels.length && pooledModels.every(value => value.startsWith("openai-codex|")), "models from the standalone Pi profile are not in the pool");
  const catalogue = await api<{ models: Array<{ provider: string; id: string; thinkingLevels: string[] }> }>(node, auth, "GET", "/automations/options");
  const selected = catalogue.body.models.find(entry => `${entry.provider}|${entry.id}` === (pooledModels[0]));
  assert.ok(selected);
  await model.selectOption(pooledModels[0]);
  assert.deepEqual(await values("automation-reasoning"), selected.thinkingLevels);
  assert.equal(await reasoning.isEnabled(), true);
  const outside = catalogue.body.models.find(entry => entry.provider === "openai");
  assert.ok(outside, "the machine can run an OpenAI model outside the Codex pool");
  const invalid = await api(node, auth, "POST", "/automations", {
    name: "Pool mismatch", trigger: "webhook", enabled: false,
    target: { kind: "project", projectId: node.projects[0].id, engine: "pi" },
    providerPoolId: poolId, model: { provider: outside.provider, modelId: outside.id },
  });
  assert.equal(invalid.status, 400, "the server also refuses a model outside the selected pool");
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool test");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), poolId);
  await picker.selectOption({ label: "No pool" });
  const profilePicker = page.getByTestId("automation-provider-profile");
  await profilePicker.selectOption(directId);
  const directModels = await values("automation-model");
  assert.ok(directModels.length && directModels.every(value => value.startsWith("openai|")), "standalone models come from the selected profile only");
  assert.notEqual(await model.inputValue(), pooledModels[0], "switching sources drops an incompatible model");
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool test");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.locator("option:checked").textContent(), "No pool");
  assert.equal(await profilePicker.inputValue(), directId);
  await backToList(page);

  // A webhook has the same picker and the same round trip.
  await newAutomation(page);
  await page.getByTestId("automation-trigger-webhook").click();
  await fillSetup(page, "Pool webhook", "Synthetic, never executed");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), "");
  await picker.selectOption(poolId);
  await harness.selectOption({ label: "Full Auto" });
  assert.equal(await model.locator("option:checked").textContent(), "Bob Auto");
  assert.equal(await reasoning.isDisabled(), true);
  await saveAutomation(page);
  await dismissAddress(page);
  await backToList(page);
  await openAutomationRow(page, "Pool webhook");
  await editorTab(page, "run");
  await pickerLoaded();
  assert.equal(await picker.inputValue(), poolId);
  assert.equal(await harness.inputValue(), "bob-auto");
  assert.equal(await model.inputValue(), "bob-auto");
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
  await responderPool.locator(`option[value="${responderPoolId}"]`).waitFor({ state: "attached", timeout: 5_000 });
  await responderPool.selectOption(responderPoolId);
  await saveAutomation(page);
  await backToList(page);
  await openAutomationRow(page, "Pool webhook");
  await editorTab(page, "run");
  await responderPool.locator(`option[value="${responderPoolId}"]`).waitFor({ state: "attached" });
  assert.equal(await responderPool.inputValue(), responderPoolId);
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
