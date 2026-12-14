import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { backToList, editorReady } from "./automation-editor-driver.js";

function call<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const { api } = await import("/app/api.js");
    return api(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }, { method, path, body }) as Promise<T>;
}

test("Automations Flow view renders worker characters, phase pipelines, editor character/phase controls, and drill-down drawer", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const [alpha] = node.projects;

  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  await page.waitForFunction(() => document.querySelectorAll("#projectList .list-row").length >= 1 && !document.body.classList.contains("booting"));
  await page.waitForFunction(async () => (await import("/app/state.js")).state.preferencesLoaded);
  await page.waitForTimeout(300);

  // Seed one automation with an explicit character and 2-phase plan.
  await call(page, "POST", "/api/automations", {
    name: "Release Gate Worker",
    target: { kind: "project", projectId: alpha.id },
    context: "Run tests and post summary.",
    trigger: "schedule",
    schedule: { frequency: "daily", hour: 9, minute: 0, weekday: 1, timezone: "UTC" },
    character: "jonah",
    plan: {
      version: 1,
      draftedAt: "2026-12-14T08:00:00.000Z",
      phases: [
        { id: "run_tests", name: "Run tests", question: "Did all tests pass?" },
        { id: "post_summary", name: "Post summary", question: "Was the summary posted?" },
      ],
    },
  });

  for (let index = 1; index <= 18; index++) {
    await call(page, "POST", "/api/automations", {
      name: `Webhook worker ${index}`,
      target: { kind: "project", projectId: alpha.id },
      context: "Review the incoming webhook payload and summarize the requested changes.",
      trigger: "webhook",
    });
  }

  // Open Control Center -> Automations.
  await page.getByTestId("projects-open-control-center-button").click();
  await page.getByTestId("control-tab-automations").waitFor({ state: "attached" });
  await page.getByTestId("workspace-automations-button").click();
  await page.getByTestId("automation-row").first().waitFor();

  const badge = page.getByTestId("automation-row").filter({ hasText: "Release Gate Worker" }).locator(".aflow-plan-chip");
  const height = await badge.evaluate(node => node.getBoundingClientRect().height);
  assert.ok(height <= 22, `Phase badge should fit beside the 22px avatar, got ${height}px`);
  assert.equal(await badge.textContent(), "2 phases");
  assert.equal(await badge.getAttribute("title"), "Phase plan v1");

  // Switch to Flow view.
  await page.getByTestId("automations-view-flow").click();
  await page.getByTestId("automations-flow").waitFor({ state: "visible" });

  const card = page.locator('[data-testid="automation-flow-card"]', { hasText: "Release Gate Worker" });
  await card.waitFor();
  assert.equal(await card.locator('[data-character="jonah"]').count(), 1, "Jonah avatar renders on the worker card");
  assert.equal(await card.getByTestId("automation-flow-phase").count(), 2, "Both planned phases render in the pipeline");

  const lanes = page.getByTestId("automation-flow-card");
  assert.equal(await lanes.count(), 19);
  const summary = page.getByTestId("automations-flow").locator(".aflow-stat");
  assert.equal(await summary.filter({ hasText: "Detailed plans" }).locator("strong").innerText(), "1");
  assert.equal(await summary.filter({ hasText: "Execution stages" }).locator("strong").innerText(), "18");
  assert.equal(await lanes.filter({ hasText: "Webhook worker 1" }).first().getByTestId("automation-flow-phase").count(), 3);
  assert.ok(await lanes.evaluateAll(rows => rows.every(row => row.scrollHeight <= row.clientHeight + 1)),
    "Crowded Flow rows keep their full height");
  assert.ok(await lanes.locator(".aflow-pipeline").evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1)),
    "Long instructions stay inside the pipeline");

  // Click the worker card to open the drill-down drawer.
  await card.click();
  const drawer = page.getByTestId("automations-flow-drawer");
  await drawer.waitFor({ state: "visible" });
  assert.match((await drawer.textContent()) ?? "", /Phases \(plan v1\)/);
  assert.match((await drawer.textContent()) ?? "", /Did all tests pass\?/);

  // Open editor from the drawer, change character to Maya and add a 3rd phase, then save.
  await page.getByTestId("aflow-drawer-edit").click();
  await editorReady(page);
  await page.getByTestId("automation-character-maya").click();
  await page.getByTestId("automation-plan-add").click();
  const phaseNames = page.getByTestId("automation-plan-phase-name");
  const phaseQuestions = page.getByTestId("automation-plan-phase-question");
  assert.equal(await phaseNames.count(), 3);
  await phaseNames.nth(2).fill("Tag release");
  await phaseQuestions.nth(2).fill("Was the git release tag pushed?");
  await page.getByTestId("automation-save").click();
  await page.waitForFunction(() => /saved/i.test(document.querySelector('[data-testid="automation-status"]')?.textContent ?? ""));

  // Return to Automations Flow view and confirm Maya + 3 phases are persisted and rendered.
  await page.getByTestId("automation-back").click();
  await page.getByTestId("automations-flow").waitFor({ state: "visible" });
  const updatedCard = page.locator('[data-testid="automation-flow-card"]', { hasText: "Release Gate Worker" });
  await updatedCard.locator('[data-character="maya"]').waitFor();
  assert.equal(await updatedCard.getByTestId("automation-flow-phase").count(), 3, "All 3 phases render in Flow view");
});
