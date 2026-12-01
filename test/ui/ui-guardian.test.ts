import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { type Browser, type Page } from "playwright-core";
import { launchChrome } from "./launch-chrome.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "../dev-nodes.js";
import { guardianAskSettings, guardianDecisionModel, installGuardianClaude } from "../guardian-claude-fixture.js";
import { waitInPage } from "./wait-in-page.js";
import { internalSessionId } from "../../src/internal-sessions.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function choose(page: Page, testid: string, text: string): Promise<void> {
  await page.getByTestId(testid).click();
  await page.getByTestId(`${testid}-search`).fill(text);
  await page.locator(`[data-testid="${testid}-option"]`, { hasText: text }).first().click();
}

const guardian = (page: Page) => page.evaluate(async () => (await fetch("/api/guardian")).json()) as Promise<{ settings: { enabled: boolean; model: string; rules: Array<{ id: string; name: string; ifYes: string; care: string }> } }>;

test("Guardian rules are switched, edited with searchable dropdowns and reviewed in the conversation", { timeout: 240_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-guardian-ui-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const server = await startDevNode(environment, node);
  let browser: Browser | undefined;
  try {
    browser = await launchChrome({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, serviceWorkers: "block" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(node.url);
    await page.getByTestId("login-username-input").fill(environment.username);
    await page.getByTestId("login-password-input").fill(environment.password);
    await page.getByTestId("login-submit-button").click();
    await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
    await page.getByTestId("settings-open-button").click();
    await page.getByTestId("settings-tab-guardian").click();

    const rows = page.getByTestId("guardian-rule");
    await rows.first().waitFor();
    assert.deepEqual(await rows.locator(".guardian-rule-copy strong").allTextContents(), ["Dangerous commands", "Secrets", "Personal information"]);
    assert.equal(await rows.nth(0).locator(".guardian-rule-copy span").textContent(), "Before every action · block");

    await page.getByTestId("guardian-enabled").check();
    await waitInPage(page, async () => (await (await fetch("/api/guardian")).json()).settings.enabled === true);

    assert.equal(await page.getByTestId("guardian-check-attachments").isChecked(), false, "attachment checking starts off");
    await page.getByTestId("guardian-check-attachments").check();
    await waitInPage(page, async () => (await (await fetch("/api/guardian")).json()).settings.checkAttachments === true);

    await rows.nth(1).getByTestId("guardian-rule-edit").click();
    await page.getByTestId("guardian-rule-editor").waitFor();
    await choose(page, "guardian-if-yes", "Block");
    await page.getByTestId("guardian-care-cautious").click();
    await page.getByTestId("guardian-rule-save").click();
    await page.getByTestId("guardian-rule-editor").waitFor({ state: "detached" });
    assert.equal(await rows.nth(1).locator(".guardian-rule-copy span").textContent(), "Before anything is sent to the AI · block");
    const saved = (await guardian(page)).settings.rules.find((rule) => rule.id === "secrets");
    assert.equal(saved?.ifYes, "block");
    assert.equal(saved?.care, "cautious");

    await page.getByTestId("guardian-rule-add").click();
    await page.getByTestId("guardian-rule-name").fill("Production deploys");
    await page.getByTestId("guardian-rule-question").fill("Does this command deploy to production?");
    await choose(page, "guardian-check", "Before commands");
    await page.screenshot({ path: path.join(root, "guardian-editor.png") });
    await page.getByTestId("guardian-rule-save").click();
    await page.locator('[data-testid="guardian-rule"]', { hasText: "Production deploys" }).waitFor();
    assert.equal((await guardian(page)).settings.rules.length, 4);

    await page.getByTestId("settings-tab-classifiers").click();
    await page.getByTestId("guardian-laya-row").waitFor();
    await choose(page, "guardian-model", "Laya");
    await waitInPage(page, async () => (await (await fetch("/api/guardian")).json()).settings.model === "laya-local");
    await page.screenshot({ path: path.join(root, "guardian-classifiers.png") });
    await page.keyboard.press("Escape");

    // A paused action as the conversation's socket delivers it.
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("guardian-event", { detail: { type: "guardianReviews", reviews: [
      { id: "11111111-1111-4111-8111-111111111111", alwaysKey: "action-hash", projectId: "p", conversationId: "c", title: "Pi wants to run a command", subject: "rm -rf ./customer-exports", detail: "Dangerous commands rule · 94% sure · Jev", createdAt: "", expiresAt: "" },
    ] } })));
    const card = page.getByTestId("guardian-review");
    await card.waitFor();
    assert.equal(await card.locator("strong").textContent(), "Pi wants to run a command");
    assert.equal(await page.getByTestId("guardian-review-allow-always").isVisible(), true);
    assert.equal(await page.getByTestId("guardian-review-subject").textContent(), "rm -rf ./customer-exports");
    assert.equal(await page.evaluate(() => document.querySelector('[data-testid="guardian-review"]')?.nextElementSibling?.id), "composer", "the card sits directly above the composer");
    await page.screenshot({ path: path.join(root, "guardian-review.png") });
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("guardian-event", { detail: { type: "guardianReviews", reviews: [] } })));
    await card.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log(`screenshots: ${root}`);
  } finally {
    await browser?.close();
    await stopDevNode(server);
    if (!process.env.KEEP_GUARDIAN_UI) await rm(root, { recursive: true, force: true });
  }
});

test("Guardian's background-run notification opens the approval without looking for a conversation", { timeout: 120_000 }, async (t) => {
  const model = await guardianDecisionModel();
  t.after(() => { model.close(); });
  const { page, environment, node } = await nativeUiFixture(t);
  const project = node.projects[0];
  const admin = await signIn(environment, node);
  assert.equal((await api(node, admin, "PUT", "/guardian", { settings: guardianAskSettings(model) })).status, 200);
  assert.equal((await api(node, admin, "PUT", "/control-center/bob/settings", { monitoring: true })).status, 200);
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  await page.evaluate(async (id) => {
    const { selectProject } = await import("/app/project-selection.js" as string);
    await selectProject(id);
  }, project.id);
  await page.waitForFunction(async (projectId) => {
    const { state } = await import("/app/state.js" as string);
    return state.watchProjectId === projectId && state.watchSocket?.readyState === WebSocket.OPEN;
  }, project.id);

  // A background run uses the same hook as a conversation but has no history row.
  const stop = new AbortController();
  t.after(() => stop.abort());
  const verdict = promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { guardianHookEnvironment } from './src/guardian/agent-token.ts';
    const hook = guardianHookEnvironment(...process.argv.slice(1));
    const response = await fetch(hook.JOINT_BOB_GUARDIAN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + hook.JOINT_BOB_GUARDIAN_TOKEN },
      body: JSON.stringify({ tool: 'Bash', input: { command: 'rm -rf /srv/exports/2023' } }),
    });
    process.stdout.write(JSON.stringify({ status: response.status, body: await response.json() }));
  `, project.id, internalSessionId(), project.path], {
    signal: stop.signal,
    env: { PATH: process.env.PATH, HOME: environment.home, PI_WEB_DATA_DIR: node.dataDir, PORT: new URL(node.url).port },
  }).then(({ stdout }) => JSON.parse(stdout));
  const notice = page.locator(".toast", { hasText: "Guardian is waiting for your decision" });
  const action = notice.locator(".toast-action");
  await Promise.race([action.waitFor({ state: "attached" }), verdict.then((response) => assert.fail(`Hook returned early: ${JSON.stringify(response)}`))]);
  assert.deepEqual(await notice.locator(".toast-action").allTextContents(), ["Review request"], "a background run has no conversation to open");
  await notice.getByRole("button", { name: "Review request" }).click();
  const dialog = page.locator("#choiceDialog[open]");
  await dialog.getByText("rm -rf /srv/exports/2023", { exact: false }).waitFor();
  const { body } = await api<{ messages: Array<{ via?: string; actions: Array<{ id: string; data: { projectId: string; conversationId: string; reviewId: string } }> }> }>(node, admin, "GET", "/control-center/bob/messages");
  const bobNotice = body.messages.find((message) => message.via?.startsWith("Guardian"));
  assert.deepEqual(bobNotice?.actions.map((action) => action.id), ["guardian.allow", "guardian.allow-always", "guardian.block"], "Bob's notification offers the decisions and no broken link");
  const target = bobNotice!.actions[0].data;
  const endpoint = "/control-center/guardian/background-review";
  const wrongProject = new URLSearchParams({ ...target, projectId: node.projects[1].id });
  assert.equal((await api(node, admin, "GET", `${endpoint}?${wrongProject}`)).status, 404);

  await dialog.getByRole("radio", { name: "Block" }).check();
  await dialog.getByRole("button", { name: "Apply decision" }).click();
  const response = await verdict;
  assert.equal(response.status, 200);
  assert.equal(response.body.verdict.action, "block");
  assert.equal(await page.locator("#messages .empty-state", { hasText: "Not listed" }).count(), 0);
  assert.equal((await api(node, admin, "GET", `${endpoint}?${new URLSearchParams(target)}`)).status, 404, "an answered request cannot be reopened");
});

test("a review on a new Claude conversation's first turn shows its card until it is answered", { timeout: 240_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-guardian-first-turn-"));
  const model = await guardianDecisionModel();
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const capture = path.join(root, "claude-runs.jsonl");
  await installGuardianClaude(root, node, capture);
  const server = await startDevNode(environment, node);
  let browser: Browser | undefined;
  try {
    const admin = await signIn(environment, node);
    assert.equal((await api(node, admin, "PUT", "/guardian", { settings: guardianAskSettings(model) })).status, 200);
    browser = await launchChrome({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: "block" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(node.url);
    await page.getByTestId("login-username-input").fill(environment.username);
    await page.getByTestId("login-password-input").fill(environment.password);
    await page.getByTestId("login-submit-button").click();
    await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();

    const otherPage = await context.newPage();
    await otherPage.goto(node.url);
    await otherPage.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
    await otherPage.waitForFunction(async () => (await import("/app/state.js" as string)).state.watchSocket?.readyState === WebSocket.OPEN);

    await page.getByTestId("session-create-claude-button").click();
    await page.getByTestId("new-session-name-input").fill("Release clean-up");
    await page.getByTestId("new-session-name-start-button").click();
    await page.locator("#messageInput:not([disabled])").waitFor();

    await page.locator("#messageInput").fill("Please delete the 2023 exports");
    await page.locator("#sendButton").click();
    const open = otherPage.getByRole("button", { name: "Open conversation", exact: true }).and(otherPage.locator(".toast button"));
    await open.click({ timeout: 30_000 });
    const otherReview = otherPage.getByTestId("guardian-review");
    await otherReview.getByText("Attention required", { exact: true }).waitFor();
    assert.equal(await otherReview.getByTestId("guardian-review-subject").textContent(), "rm -rf /srv/exports/2023");
    await otherPage.locator("#sessionList .session-card").filter({ hasText: "Release clean-up" }).getByText("Attention required", { exact: true }).waitFor();

    const card = page.getByTestId("guardian-review");
    await card.waitFor({ timeout: 30_000 });
    assert.equal(await page.getByTestId("guardian-review-subject").textContent(), "rm -rf /srv/exports/2023");
    // A running turn refreshes the conversation list every few seconds, and each refresh redraws the
    // chat controls, which announce "activeConversationChanged". None of those may take the card away.
    const redrawn = await page.evaluate(`(async () => {
      let redraws = 0;
      document.addEventListener("activeConversationChanged", () => { redraws += 1; });
      const { renderSessions } = await import("/app/session-list.js");
      const { refreshSessionsQuietly } = await import("/app/socket.js");
      renderSessions();
      await refreshSessionsQuietly();
      return { redraws, card: document.querySelectorAll('[data-testid="guardian-review"]').length };
    })()`) as { redraws: number; card: number };
    assert.ok(redrawn.redraws >= 1, `the list redraw announced a conversation change (${redrawn.redraws})`);
    assert.equal(redrawn.card, 1, "the card stays while its review waits");

    // A reload while the review waits brings the card back with the conversation.
    await page.reload();
    await card.waitFor({ timeout: 30_000 });
    assert.equal(await page.getByTestId("guardian-review-subject").textContent(), "rm -rf /srv/exports/2023");

    await page.getByTestId("guardian-review-block").click();
    await card.waitFor({ state: "detached" });
    await page.getByText("Nothing was deleted.").first().waitFor({ timeout: 30_000 });
    // Background runs (the summary, a title) use the same scripted Claude, so the blocked run need not be the last.
    const runs = (await readFile(capture, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { verdict: { action: string } | null });
    assert.ok(runs.some((run) => run.verdict?.action === "block"), "the person's Block reaches Claude");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await stopDevNode(server);
    model.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
});

test("a Guardian block shows as a warning and sends no error report", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const reports: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/client-errors") reports.push(request.postData() ?? ""); });
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  const message = "Guardian could not check this content (the user's message), so it was blocked. This machine: Jev unavailable: no key";
  await page.evaluate((text) => document.dispatchEvent(new CustomEvent("guardian-event", { detail: { type: "guardianBlocked", message: text } })), message);
  const notice = page.locator(".toast", { hasText: message });
  await notice.waitFor();
  assert.equal(await notice.getAttribute("data-severity"), "warning", "a block is Guardian working, not an app error");
  assert.equal(await notice.locator(".toast-report").count(), 0);
  assert.deepEqual(reports.filter((body) => body.includes("Guardian")), []);
});
