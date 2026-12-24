import assert from "node:assert/strict";
import { openControlCenter } from "./open-control-center.js";
import test from "node:test";
import path from "node:path";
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
  const { page, environment, node } = await nativeUiFixture(t, root => ({ JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log") }));
  const [alpha, beta] = node.projects;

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
  await openControlCenter(page);
  await page.getByTestId("control-tab-automations").waitFor({ state: "attached" });
  await page.getByTestId("workspace-automations-button").click();
  // A computer opens on the flows; the list is one switch away.
  await page.getByTestId("automation-flow-card").first().waitFor();
  await page.getByTestId("automations-view-table").click();
  await page.getByTestId("automation-row").first().waitFor();

  const badge = page.getByTestId("automation-row").filter({ hasText: "Release Gate Worker" }).locator(".aflow-plan-chip");
  const height = await badge.evaluate(node => node.getBoundingClientRect().height);
  assert.ok(height <= 22, `Phase badge should fit beside the 22px avatar, got ${height}px`);
  assert.equal(await badge.textContent(), "2 phases");
  assert.equal(await badge.getAttribute("title"), "Phase plan v1");

  const avatar = page.getByTestId("automation-row").filter({ hasText: "Release Gate Worker" }).locator(".aflow-avatar");
  // Live updates can replace the row between resolving a locator and measuring it.
  await avatar.waitFor({ state: "visible" });
  const clearance = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('[data-testid="automation-row"]')).find(item => item.textContent?.includes("Release Gate Worker"))!;
    const node = row.querySelector(".aflow-avatar")!;
    node.classList.add("running");
    const ring = getComputedStyle(node, "::after");
    const bounds = node.getBoundingClientRect();
    const cell = row.getBoundingClientRect();
    // Include the pulse at its maximum scale of 1.12.
    const radius = (bounds.width / 2 - parseFloat(ring.left)) * 1.12;
    node.classList.remove("running");
    return Math.min(bounds.left - cell.left, bounds.top - cell.top, cell.bottom - bounds.bottom,
      cell.right - bounds.right) + bounds.width / 2 - radius;
  });
  assert.ok(clearance >= 0, `Running avatar ring fits inside its row throughout its pulse (clearance ${clearance}px)`);

  // Switch to Flow view.
  await page.getByTestId("automations-view-flow").click();
  await page.getByTestId("automations-flow").waitFor({ state: "visible" });

  const card = page.locator('[data-testid="automation-flow-card"]', { hasText: "Release Gate Worker" });
  await card.waitFor();
  assert.equal(await card.locator('[data-character="jonah"]').count(), 1, "Jonah avatar renders on the worker card");
  assert.equal(await card.getByTestId("automation-flow-phase").count(), 2, "Both planned phases render in the pipeline");

  const lanes = page.getByTestId("automation-flow-card");
  assert.equal(await lanes.count(), 19);
  const redrawErrors = await page.evaluate(async (projectId) => {
    const { focusProject } = await import("/app/control-center.js");
    const errors: string[] = [];
    const { capture } = { capture(event: ErrorEvent) { errors.push(event.message); } };
    window.addEventListener("error", capture);
    try {
      focusProject(projectId);
      focusProject(null);
      return errors;
    } finally {
      window.removeEventListener("error", capture);
    }
  }, beta.id);
  assert.deepEqual(redrawErrors, [], "Flow redraws when the shared project filter changes");

  const summary = page.locator("button.aflow-stat");
  assert.equal(await summary.count(), 6);
  await summary.filter({ hasText: "Failed" }).click();
  assert.equal(await lanes.count(), 0);
  await page.getByTestId("automations-view-table").click();
  assert.equal(await page.getByTestId("automation-row").count(), 0);
  await summary.filter({ hasText: "All" }).click();
  await page.getByTestId("automation-row").first().waitFor();
  await page.getByTestId("automations-view-flow").click();
  assert.equal(await lanes.count(), 19);
  assert.match(await card.innerText(), /Run tests and post summary/);
  assert.equal(await summary.filter({ hasText: "Failed" }).locator("strong").innerText(), "0");
  const example = await page.evaluate(async () => {
    const { createAutomationFlowView, createAutomationFilters } = await import("/app/automation-flow.js");
    const view = createAutomationFlowView({});
    const rows = ["ok", "failed", "refused"].map((state, index) => ({
      id: String(index), name: "Stale PR cleanup", editable: true, enabled: true, last: { state },
      kind: index === 2 ? "webhook" : "schedule",
      plan: { version: 1, phases: [{ id: "test", name: "Gather relevant evidence", question: "Checked?" }] },
      latestPlanState: { verdicts: { test: { choice: ["uncertain", "missed", "met"][index], confidence: .66 } } },
      activeRuns: index === 2 ? 3 : 0,
    }));
    const builtIn = { automatic: true, draftedAt: null, phases: ["accepted", "started", "completed"].map(id => ({ id, name: id })) };
    view.render([
      { ...rows[0], plan: builtIn },
      { ...rows[1], plan: builtIn, latestExecution: { sessionId: "run-chat", status: "failed", startedAt: "2026-12-15", finishedAt: "2026-12-15" } },
      { ...rows[0], kind: "webhook", plan: builtIn },
      { ...rows[0], plan: builtIn, activeRuns: 1, last: { state: "running" }, latestExecution: { status: "running", startedAt: "2026-12-15" } },
    ]);
    const stages = Array.from(view.element.querySelectorAll(".aflow-lane"), lane =>
      Array.from(lane.querySelectorAll(".aflow-phase .cluster-badge"), badge => badge.textContent));
    const links = Array.from(view.element.querySelectorAll(".aflow-lane"), lane => lane.querySelectorAll("[data-testid=automation-flow-open]").length);
    view.render(rows);
    const filters = createAutomationFilters(() => {});
    filters.render(rows);
    const matches = [];
    for (const btn of filters.element.querySelectorAll("button.aflow-stat")) {
      btn.click();
      matches.push(filters.apply(rows).map((row: {id: string}) => row.id));
    }
    // The drawer can leave a narrow list even on a desktop.
    const list = view.element.querySelector(".aflow-lanes");
    document.body.append(view.element);
    view.element.hidden = false;
    view.element.style.cssText = "position:fixed; inset:0; height:600px";
    const widths = [];
    for (const width of [785, 610, 340]) {
      list.style.maxWidth = width + "px";
      widths.push(Array.from(list.querySelectorAll(".aflow-lane"), (lane: HTMLElement) => ({
        overflow: lane.scrollWidth - lane.clientWidth,
        nameHeight: lane.querySelector(".aflow-phase-name")!.getBoundingClientRect().height,
      })));
    }
    view.element.remove();
    return {
      stages, widths, links,
      matches,
      stats: Array.from(filters.element.querySelectorAll(".aflow-stat"), (n: Element) => n.textContent),
      checks: Array.from(view.element.querySelectorAll(".aflow-verdict"), (n: Element) => n.textContent),
      outcomes: Array.from(view.element.querySelectorAll(".aflow-outcome .cluster-badge"), (n: Element) => n.textContent),
    };
  });
  assert.deepEqual(example.links, [0, 1, 0, 0], "A worker whose last run has a conversation links to it");
  assert.deepEqual(example.stages, [
    ["Completed", "Completed", "Completed"],
    ["Completed", "Completed", "Failed"],
    [],
    ["Completed", "Running", "Pending"],
  ]);
  for (const row of example.widths.flat()) {
    assert.ok(row.overflow <= 1 && row.nameHeight <= 60, JSON.stringify(row));
  }
  assert.deepEqual(example.matches, [["0", "1", "2"], ["2"], ["1"], ["1"], ["0"], []]);
  assert.ok(example.stats.includes("Failed1"));
  assert.ok(example.stats.includes("Possible gaps1"));
  assert.ok(example.stats.includes("Unverified1"));
  assert.deepEqual(example.checks, ["Unverified", "Possibly missed", "Verified"]);
  assert.deepEqual(example.outcomes, ["Succeeded", "Failed", "Webhook refused"]);
  assert.equal(await lanes.filter({ hasText: "Webhook worker 1" }).first().getByTestId("automation-flow-phase").count(), 3);
  assert.ok(await lanes.evaluateAll(rows => rows.every(row => row.scrollHeight <= row.clientHeight + 1)),
    "Crowded Flow rows keep their full height");
  assert.ok(await lanes.locator(".aflow-pipeline").evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1)),
    "Long instructions stay inside the pipeline");

  const alerts = await page.evaluate(async () => {
    const { automationAlerts } = await import("/app/automation-flow.js");
    const recentIssues = ["missed", "failed", "interrupted"].map(status => ({ status, steps: ["Run tests"] }));
    const at = new Date().toISOString();
    return automationAlerts({ name: "Build", kind: "webhook", last: { state: "failed", at },
      recentIssues: recentIssues.map(issue => ({ ...issue, at })) }).map(alert => alert.message);
  });
  assert.deepEqual(alerts, ["Build · Possible gap in Run tests", "Build · Run failed", "Build · Run interrupted"]);
  const historyPattern = "**/api/automations/*/history*";
  await page.route(historyPattern, route => route.fulfill({ json: { executions: [
    { requestId: "latest", status: "succeeded", acceptedAt: new Date().toISOString(), planState: { verdicts: {
      run_tests: { choice: "uncertain", reason: "The log ended before tests finished." },
      post_summary: { choice: "not_applicable", reason: "Reports are only posted after tests pass." },
    } } },
    { requestId: "timeout", status: "failed", startedAt: null, sessionId: null, error: "Webhook conversation did not start within 30 seconds",
      acceptedAt: new Date().toISOString(), planState: { verdicts: { run_tests: { choice: "uncertain", reason: "No linked conversation" } } } },
    { requestId: "older", status: "succeeded", acceptedAt: new Date().toISOString(), planState: { verdicts: {
      run_tests: { choice: "missed", confidence: 0.75 },
    } } },
  ] } }));
  // Click the worker card to open the drill-down drawer.
  await card.click();
  const drawer = page.getByTestId("automations-flow-drawer");
  await drawer.waitFor({ state: "visible" });
  assert.match((await drawer.textContent()) ?? "", /Phases \(plan v1\)/);
  assert.match((await drawer.textContent()) ?? "", /Did all tests pass\?/);

  await drawer.getByTestId("automation-flow-execution").first().waitFor();
  const phases = drawer.locator(".aflow-drawer-phases");
  assert.match(await phases.innerText(), /The log ended before tests finished/);
  assert.match(await phases.innerText(), /Not applicable/);
  assert.match(await phases.innerText(), /No action needed/);
  const timeout = drawer.getByTestId("automation-flow-execution").nth(1);
  await timeout.locator(".aflow-exec-top").click();
  assert.match(await phases.innerText(), /Not started/);
  assert.doesNotMatch(await phases.innerText(), /Unverified/);
  assert.doesNotMatch(await timeout.innerText(), /Evaluate|Unverified/);
  const older = drawer.getByTestId("automation-flow-execution").last();
  await older.locator("summary").click();
  assert.match(await older.innerText(), /No reason was saved/);
  await older.locator(".aflow-exec-top").click();
  assert.match(await phases.innerText(), /No reason was saved/);
  assert.doesNotMatch(await phases.innerText(), /log ended/);
  assert.match(await phases.innerText(), /Check the run record/);
  const checkPattern = "**/executions/older/evaluate*";
  await page.route(checkPattern, route => route.fulfill({ json: {
    planState: { verdicts: { run_tests: { choice: "met", reason: "All release checks passed." } } },
  } }));
  await older.getByTestId("aflow-exec-eval").click();
  await phases.getByText("All release checks passed.").waitFor();
  await page.unroute(checkPattern);
  await page.unroute(historyPattern);

  // Open editor from the drawer, change character to Maya and add a 3rd phase, then save.
  await page.getByTestId("aflow-drawer-edit").click();
  await editorReady(page);
  await page.getByTestId("automation-setup-description").fill("Checks release readiness before tagging.");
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
  assert.match(await updatedCard.innerText(), /Checks release readiness before tagging/);
  await page.getByTestId("automations-view-table").click();
  await page.getByTestId("automation-row").filter({ hasText: "Checks release readiness before tagging" }).waitFor();
  assert.equal(await updatedCard.getByTestId("automation-flow-phase").count(), 3, "All 3 phases render in Flow view");

  // The page's menu says whether this browser alerts, with a check mark.
  const switchAlerts = async () => { await page.getByTestId("automations-menu").click(); await page.getByTestId("automations-step-alerts").click(); };
  await page.getByTestId("automations-menu").click();
  assert.match(await page.getByTestId("automations-step-alerts").innerText(), /✓/);
  await page.keyboard.press("Escape");
  await page.mouse.click(2, 2);
  let requestId = "issue-a";
  const result = await call<{ rows: Array<{ name: string; recentIssues?: unknown }> }>(page, "GET", "/api/control-center/automations");
  await page.route("**/api/control-center/automations", async route => {
    const row = result.rows.find(item => item.name === "Release Gate Worker")!;
    row.recentIssues = [{ requestId, status: "failed", at: new Date().toISOString(), steps: [] }];
    await route.fulfill({ json: result });
  });
  const refreshAlerts = () => page.evaluate(async () => (await import("/app/control-automations.js")).load());
  await refreshAlerts();
  const notice = page.locator(".toast").filter({ hasText: "Release Gate Worker · Run failed" });
  await notice.waitFor({ timeout: 5000 });
  await notice.getByText("Review", { exact: true }).click();
  await drawer.waitFor({ state: "visible" });
  await notice.waitFor({ state: "detached" });
  await refreshAlerts();
  assert.equal(await notice.count(), 0);
  await switchAlerts();
  assert.equal(await page.evaluate(async () => localStorage.getItem("jb.automationAlerts." + (await import("/app/state.js")).state.accountId)), "off");
  requestId = "issue-b";
  await refreshAlerts();
  assert.equal(await notice.count(), 0);
});
