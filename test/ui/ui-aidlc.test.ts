import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { installFakeAidlc } from "../fake-aidlc.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

function ensureGitRepo(dir: string): void {
  if (existsSync(path.join(dir, ".git"))) return;
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "E2E Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "e2e@example.com"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial", "--allow-empty"], { cwd: dir });
}

test("AI-DLC E2E: project opt-in wizard, per-feature conversation launch, and legacy replacement", { timeout: 120_000 }, async (t) => {
  let fakeTool = "";
  const { page, environment, node } = await nativeUiFixture(t, (root) => {
    fakeTool = mkdtempSync(path.join(root, "bin-"));
    return { PATH: `${fakeTool}${path.delimiter}${process.env.PATH}` };
  });
  await installFakeAidlc(fakeTool);
  await page.setViewportSize({ width: 1740, height: 1200 });

  const pageErrors: string[] = [];
  const failedApiCalls: string[] = [];
  const sentPrompts: string[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const text = String(payload);
    if (text.startsWith("{") && JSON.parse(text).type === "prompt") sentPrompts.push(JSON.parse(text).message);
  }));
  const waitForPrompts = async (count: number) => {
    const deadline = Date.now() + 30_000;
    while (sentPrompts.length < count && Date.now() < deadline) await page.waitForTimeout(100);
    await page.waitForTimeout(500);
    assert.equal(sentPrompts.length, count, "AI-DLC sends its first message by itself, once");
  };
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    const url = response.url();
    if (url.includes("/api/") && response.status() >= 400) {
      failedApiCalls.push(`${response.status()} ${url}`);
    }
  });

  // Seed legacy AI-DLC files in the first seeded project so we can test wipe & replace later.
  const legacyProject = node.projects[0];
  await mkdir(path.join(legacyProject.path, "aidlc-docs"), { recursive: true });
  await writeFile(path.join(legacyProject.path, ".aidlc-version"), "0.1.0-legacy\n", "utf8");
  await writeFile(path.join(legacyProject.path, "aidlc-docs", "aidlc-state.md"), "# legacy state\n", "utf8");
  ensureGitRepo(legacyProject.path);

  // Sign in.
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card").first().waitFor({ state: "visible" });

  // A GitLab of one's own is named by its account.
  await page.evaluate(async (at) => {
    const { api } = await import(at);
    await api("/api/secrets/accounts", { method: "POST", body: JSON.stringify({ label: "Company GitLab", provider: "gitlab", replicate: false, variables: [{ name: "GITLAB_URL", kind: "value", value: "https://git.acme.test" }, { name: "GITLAB_TOKEN", kind: "value", value: "fake-token" }] }) });
  }, "/app/api.js");

  // 1. New project opt-in -> AI-DLC customization wizard opens automatically.
  await page.getByTestId("project-create-button").click();
  await page.getByTestId("project-form-name-input").fill("Aidlc E2E App");
  await page.getByTestId("project-form-aidlc-checkbox").check();
  await page.getByTestId("project-form-save-button").click();

  const wizard = page.getByTestId("aidlc-wizard-dialog");
  await wizard.waitFor({ state: "visible" });

  // The optional intake comes first; skipping it leaves the recommended answers.
  assert.equal(await page.getByTestId("aidlc-wizard-next").innerText(), "Skip, use the recommended answers");
  await page.getByTestId("aidlc-wizard-next").click();

  // What makes the AI pick a task up is a field of its own.
  await page.getByTestId("aidlc-pickup-value").fill("claude-please");
  await page.getByTestId("aidlc-pickup-value").press("Tab");
  assert.match(await page.getByTestId("aidlc-pickup-summary").innerText(), /claude-please/);
  await page.getByTestId("aidlc-pickup-by").selectOption("status");
  await page.getByTestId("aidlc-pickup-by").selectOption("label");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/tasks.png` });

  // Code and tasks can be in different tools; the wizard follows the choice.
  // Tasks at the code host move along with it, and each kind of source has a tool of its own.
  await page.getByTestId("aidlc-code-provider").selectOption("gitlab");
  await page.waitForFunction(() => (document.querySelector('[data-testid="aidlc-tasks-provider"]') as HTMLSelectElement | null)?.value === "gitlab");
  assert.equal(await page.getByTestId("aidlc-binding-tasks").locator("option").first().innerText(), "The same account as the code");
  await page.getByTestId("aidlc-binding-tasks").selectOption({ label: "Company GitLab (gitlab: git.acme.test)" });
  assert.equal(await page.getByTestId("aidlc-errors-location").count(), 0, "nothing is asked where nothing was chosen");
  await page.getByTestId("aidlc-errors-provider").selectOption("sentry");
  await page.getByTestId("aidlc-errors-location").fill("acme/shop");
  await page.getByTestId("aidlc-pipelines-provider").selectOption("jenkins");
  await page.getByTestId("aidlc-pipelines-location").fill("shop/build");
  if (process.env.AIDLC_SHOTS) for (const id of ["code", "tasks", "pipelines", "deployments"]) {
    await page.getByTestId(`aidlc-${id}-provider`).evaluate((node) => node.closest("section")!.scrollIntoView());
    await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/source-${id}.png` });
  }
  await page.getByTestId("aidlc-pipelines-provider").selectOption("code");
  await page.getByTestId("aidlc-errors-provider").selectOption("any");
  await page.getByTestId("aidlc-tasks-provider").selectOption("jira");
  assert.match(await page.getByTestId("aidlc-gitlab-server").innerText(), /your own GitLab server[\s\S]*Company GitLab: https:\/\/git\.acme\.test/);
  if (process.env.AIDLC_SHOTS) { await page.getByTestId("aidlc-code-provider").scrollIntoViewIfNeeded(); await page.getByTestId("aidlc-gitlab-server").screenshot({ path: `${process.env.AIDLC_SHOTS}/gitlab-help.png` }); await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/gitlab.png` }); }
  await page.getByTestId("aidlc-step-merge").click();
  assert.match(await page.getByTestId("aidlc-merge-by-person").innerText(), /You merge every merge request/);
  await page.getByTestId("aidlc-step-automations").click();
  await page.getByText("fill in where the Jira tasks are").first().waitFor({ state: "visible" });
  assert.deepEqual(failedApiCalls.splice(0).map((call) => call.split(" ")[0]), ["400"], "unfinished settings are refused once");
  // The plan of a local-only setup says why it cannot be approved, and leads to the step with the field.
  await page.getByTestId("aidlc-local-only").check();
  await page.getByTestId("aidlc-unfinished").filter({ hasText: /Before you can save:.*Jira project key/ }).waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-apply-button").isDisabled(), true);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/blocked.png` });
  await page.getByTestId("aidlc-unfinished-open").click();
  await page.getByTestId("aidlc-tasks-location").waitFor({ state: "visible" });
  failedApiCalls.splice(0);
  await page.getByTestId("aidlc-local-only").uncheck();
  await page.getByTestId("aidlc-tasks-location").fill("APP");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/connections.png` });
  assert.equal(await page.getByTestId("aidlc-binding-tasks").inputValue(), "", "another tool starts without an account");
  assert.ok((await page.getByTestId("aidlc-binding-implementer").locator("option").allInnerTexts()).includes("Company GitLab (gitlab: git.acme.test)"));
  await page.getByTestId("aidlc-step-identities").click();
  // ntfy chosen and not filled in: the automations still show, with what is missing and the way to it.
  await page.getByTestId("aidlc-notify-channel").selectOption("ntfy");
  await page.getByTestId("aidlc-step-automations").click();
  await page.getByTestId("aidlc-automation-core.pr_reviewer").waitFor({ state: "visible" });
  assert.match(await page.getByTestId("aidlc-unfinished").innerText(), /choose the ntfy server and a topic/);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/unfinished.png` });
  await page.getByTestId("aidlc-unfinished-open").click();
  await page.getByTestId("aidlc-notify-channel").selectOption("other");
  await page.getByTestId("aidlc-notify-destination").fill("the #builds channel");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/accounts.png` });
  await page.getByTestId("aidlc-step-automations").click();
  await page.getByTestId("aidlc-automation-edit-core.issue_implementer").locator("summary").click();
  assert.match(await page.getByTestId("aidlc-automation-connect-core.issue_implementer").innerText(), /Jira .*GitLab /);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/mixed-flow.png` });
  await page.getByTestId("aidlc-step-connections").click();
  await page.getByTestId("aidlc-code-provider").selectOption("github");
  await page.getByTestId("aidlc-tasks-provider").selectOption("github");

  // AWS's own version: shown, updated in the background, and kept or followed.
  await page.getByTestId("aidlc-step-framework").click();
  await page.getByTestId("aidlc-framework-versions").filter({ hasText: /This machine\s*2\.11\.5\s*Newest from AWS\s*2\.12\.0/ }).waitFor({ state: "visible" });
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/framework.png` });
  await page.getByTestId("aidlc-framework-update").click();
  await page.getByTestId("aidlc-framework-versions").filter({ hasText: /This machine\s*2\.12\.0/ }).waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-framework-update").count(), 0);
  await page.getByTestId("aidlc-framework-version").fill("9.9.9");
  await page.getByTestId("aidlc-framework-pin").click();
  await page.getByText("AWS has no release 9.9.9").waitFor({ state: "visible" });
  // Local only leaves automation out of the setup until it is unticked.
  await page.getByTestId("aidlc-local-only").check();
  assert.equal(await page.getByTestId("aidlc-step-automations").count(), 0);
  await page.getByTestId("aidlc-local-only").uncheck();
  await page.getByTestId("aidlc-step-automations").waitFor({ state: "visible" });
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/framework-refused.png` });
  await page.getByTestId("aidlc-step-connections").click();

  // One-click Select all recommended.
  await page.getByTestId("aidlc-select-recommended").click();
  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-roles-list").waitFor({ state: "visible" });

  // Walk steps 1 -> 6 verifying every step renders cleanly.
  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-scopes-list").waitFor({ state: "visible" });
  assert.match(await page.getByTestId("aidlc-depth-help").innerText(), /^Standard: about 5–8 questions/);
  await page.getByTestId("aidlc-depth-select").selectOption("minimal");
  assert.match(await page.getByTestId("aidlc-depth-help").innerText(), /^Minimal: about 2–4 questions/);
  await page.getByTestId("aidlc-depth-select").selectOption("standard");
  await page.getByTestId("aidlc-depth-select").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  // Nothing of the focused dropdown may fall outside the box that scrolls it.
  const room = await page.getByTestId("aidlc-depth-select").evaluate((select) => select.getBoundingClientRect().left - select.closest(".aidlc-wizard-body")!.getBoundingClientRect().left);
  assert.ok(room >= 3, `room left of the dropdown for its focus ring, got ${room}px`);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/depth.png` });

  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-modules-list").waitFor({ state: "visible" });

  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-merge-policy").waitFor({ state: "visible" });

  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-identities").waitFor({ state: "visible" });

  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-framework-versions").waitFor({ state: "visible" });
  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-import-summary").filter({ hasText: "nothing to import" }).waitFor({ state: "visible" });
  await page.getByTestId("aidlc-wizard-next").click();
  // Only automations of enabled modules are offered; change one of each kind.
  await page.getByTestId("aidlc-automation-core.pr_reviewer").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-automation-releases.notes").count(), 0, "a module that is off shows no automations");
  await page.getByTestId("aidlc-automation-by-self_healing.pipeline_fixer").selectOption("nobody");
  const showsText = (testid: string, text: string) => page.getByTestId(testid).filter({ hasText: text }).waitFor({ state: "visible" });
  await showsText("aidlc-automation-status-self_healing.pipeline_fixer", "Off");
  // The reviewer looks for work every 20 minutes instead of waiting for a webhook.
  await page.getByTestId("aidlc-automation-trigger-core.pr_reviewer").selectOption("schedule");
  await page.getByTestId("aidlc-automation-schedule-core.pr_reviewer").fill("20");
  await page.getByTestId("aidlc-automation-schedule-core.pr_reviewer").press("Tab");
  await page.getByTestId("aidlc-automation-edit-core.pr_reviewer").locator("summary").click();
  await page.getByTestId("aidlc-automation-prompt-core.pr_reviewer").fill("Always check the changelog.");
  await page.getByTestId("aidlc-automation-schedule-self_healing.stale_pr_cleanup").fill("12");
  await page.getByTestId("aidlc-automation-schedule-self_healing.stale_pr_cleanup").press("Tab");
  await page.waitForFunction(() => /Every 20 minutes/.test(document.querySelector('[data-testid="aidlc-automations-list"]')?.textContent ?? ""));
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/automations.png` });

  await page.getByTestId("aidlc-wizard-next").click();
  const preview = page.getByTestId("aidlc-preview-panel");
  await preview.waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="aidlc-preview-panel"]');
    return Boolean(el && el.textContent?.includes(".aidlc/config.json"));
  });
  const previewText = await preview.innerText();
  assert.match(previewText, /\.aidlc\/config\.json/);
  assert.match(previewText, /\.github\/workflows\/aidlc-targeted-tests\.yml/);
  assert.match(previewText, /\.github\/workflows\/aidlc-merge-gate\.yml/);

  // The plan names what would be created, automations and webhooks, before anything is.
  const planned = page.getByTestId("aidlc-plan-automations");
  await planned.waitFor({ state: "visible" });
  assert.match(await planned.innerText(), /Create\s+Issue Implementer/);
  assert.match(await page.getByTestId("aidlc-plan-webhooks").innerText(), /You add it\s+Issue Implementer/);
  assert.match(await page.getByTestId("aidlc-plan-webhooks").innerText(), /choose the account/);
  assert.equal(await page.getByTestId("aidlc-apply-button").innerText(), "Approve and apply");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/plan.png` });

  // Apply AI-DLC setup.
  await page.getByTestId("aidlc-apply-button").click();
  const resultBox = page.getByTestId("aidlc-wizard-result");
  await resultBox.waitFor({ state: "visible" });
  const resultText = await resultBox.innerText();
  assert.match(resultText, /4 managed automations synced/);
  await page.getByTestId("aidlc-wizard-close").click();
  await wizard.waitFor({ state: "hidden" });

  // Verify .aidlc/config.json exists on disk in the newly created project.
  const projectPath = (await page.locator("#projectPath").innerText()).trim();
  const configPath = path.join(projectPath, ".aidlc", "config.json");
  assert.ok(existsSync(configPath), `Expected ${configPath} to exist on disk`);
  const writtenConfig = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(writtenConfig.version, 1);

  assert.equal(writtenConfig.automations["self_healing.pipeline_fixer"].enabled, false);
  assert.equal(writtenConfig.automations["core.pr_reviewer"].prompt, "Always check the changelog.");
  assert.deepEqual([writtenConfig.automations["core.pr_reviewer"].trigger, writtenConfig.automations["core.pr_reviewer"].schedule.intervalMinutes], ["schedule", 20]);
  assert.equal(writtenConfig.labels.aiTask, "claude-please");
  assert.equal(writtenConfig.automations["self_healing.stale_pr_cleanup"].schedule.intervalHours, 12);

  // Reopening a configured project lands on the flow, where one automation is changed and saved.
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  const newProjectMenu = page.locator(".project-card", { hasText: "Aidlc E2E App" }).first().locator("..").getByTestId("project-menu-button");
  await newProjectMenu.click();
  await page.getByTestId("project-aidlc-button").click();
  await page.getByTestId("aidlc-automation-core.pr_reviewer").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-automation-status-core.pr_reviewer").innerText(), "Running");
  await page.getByTestId("aidlc-automation-edit-core.issue_implementer").locator("summary").click();
  await page.getByTestId("aidlc-automation-prompt-core.issue_implementer").fill("Implement the issue and add a changelog line.");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/flow.png` });
  // Elsewhere the button only leads to the plan: nothing is saved before it was seen.
  assert.equal(await page.getByTestId("aidlc-apply-button").innerText(), "Review plan…");
  // A right the account lacks is said on the plan, before anything is approved. The server's own answer is tested apart.
  await page.route("**/aidlc/plan", async (route) => {
    const response = await route.fetch();
    const plan = await response.json();
    plan.webhooks.create.push({ slotKey: "core.issue_implementer", repository: "octo/app", places: [], events: ["Issues"], accountId: "none", permission: { allowed: false, reason: "this account is not an admin of the repository" } });
    await route.fulfill({ response, json: plan });
  }, { times: 1 });
  await page.getByTestId("aidlc-apply-button").click();
  await page.getByTestId("aidlc-plan-warning").filter({ hasText: "octo/app: this account is not an admin of the repository" }).waitFor({ state: "visible" });
  assert.match(await page.getByTestId("aidlc-plan-webhooks").innerText(), /Will fail\s+Issue Implementer/);
  await page.getByTestId("aidlc-plan-automations").filter({ hasText: /Change\s*Issue Implementer/ }).waitFor({ state: "visible" });
  assert.match(await page.getByTestId("aidlc-plan-automations").innerText(), /Changes: instructions/);
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).automations["core.issue_implementer"]?.prompt, undefined);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/plan-change.png` });
  await page.getByTestId("aidlc-apply-button").click();
  await resultBox.waitFor({ state: "visible" });
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).automations["core.issue_implementer"].prompt, "Implement the issue and add a changelog line.");
  await page.getByTestId("aidlc-wizard-close").click();
  await wizard.waitFor({ state: "hidden" });

  // 2a. New conversation wizard -> Skip AI-DLC escape hatch starts normal conversation.
  await page.locator(".project-card", { hasText: "Aidlc E2E App" }).first().click();
  const newChatBtn = page.getByTestId("session-create-button");
  await newChatBtn.waitFor({ state: "visible" });
  await page.waitForFunction(() => !(document.querySelector('[data-testid="session-create-button"]') as HTMLButtonElement | null)?.disabled);
  await newChatBtn.click();

  const aidlcSection = page.getByTestId("new-session-aidlc-section");
  await aidlcSection.waitFor({ state: "visible" });
  await page.getByTestId("new-session-aidlc-checkbox").uncheck();
  await page.locator("#newSessionAidlcFields").waitFor({ state: "hidden" });
  await page.getByTestId("new-session-name-input").fill("Direct chat test");
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });

  assert.equal(await page.locator("#messageInput").inputValue(), "");

  // 2b. New conversation wizard -> Use AI-DLC with Auto type & roles + initial specs.
  await newChatBtn.click();
  await aidlcSection.waitFor({ state: "visible" });
  await page.getByTestId("new-session-name-input").fill("Fix login token bug");
  await page.getByTestId("new-session-aidlc-specs").fill("Fix urgent login crash when refresh token expires");

  // Classified automatically, then overridden by the person.
  const typeSelect = page.getByTestId("new-session-aidlc-type");
  await page.waitForFunction(() => document.querySelector('[data-testid="new-session-aidlc-type"] option[value="auto"]')?.textContent === "Automatic: Security patch");
  // A PoC comes with its people; another path gives the question back to the conversation.
  await typeSelect.selectOption("poc");
  for (const role of ["product_pm", "designer", "tech_lead"]) assert.equal(await page.getByTestId(`new-session-aidlc-role-${role}`).isChecked(), true, role);
  assert.equal(await page.getByTestId("new-session-aidlc-roles-auto").isChecked(), false);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/poc.png` });
  await typeSelect.selectOption("hotfix");
  assert.equal(await page.getByTestId("new-session-aidlc-role-designer").isChecked(), false);
  assert.equal(await page.getByTestId("new-session-aidlc-roles-auto").isChecked(), true);
  assert.match(await page.getByTestId("new-session-aidlc-suggestion").innerText(), /You chose Hotfix\. Automatic suggestion: Security patch/);
  await page.getByTestId("new-session-aidlc-role-product_pm").check();
  assert.equal(await page.getByTestId("new-session-aidlc-roles-auto").isChecked(), false);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/conversation.png` });

  assert.deepEqual(sentPrompts, [], "an unmanaged conversation sends nothing by itself");
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });
  await page.locator("#messages").getByText("Joint Bob AI-DLC Session").first().waitFor({ state: "visible" });
  // A new worktree queues the message until it is ready, so it shows before it is sent.
  await waitForPrompts(1);
  assert.match(sentPrompts[0], /Work type: hotfix \(chosen by the user\)/);
  assert.match(sentPrompts[0], /Product \/ PM: ask about/);
  assert.match(sentPrompts[0], /Fix urgent login crash/);
  assert.equal(await page.locator("#messageInput").inputValue(), "");

  // 2c. In the project folder, with nothing chosen: the agent asks who is taking part.
  await newChatBtn.click();
  await aidlcSection.waitFor({ state: "visible" });
  await page.getByTestId("new-session-new-worktree-checkbox").uncheck();
  await page.getByTestId("new-session-aidlc-specs").fill("Add a CSV export button");
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });
  await waitForPrompts(2);
  assert.match(sentPrompts[1], /Work type: feature \(classified automatically\)/);
  assert.match(sentPrompts[1], /has not said who is taking part/);

  // The project already has automations of its own, made before AI-DLC.
  const own = await page.evaluate(async (projectId) => {
    const { api } = await import("/app/api.js" as string);
    const made = [];
    for (const name of ["PR review bot", "Customer mail", "Prod release notes", "Implement issues"]) {
      made.push((await api("/api/automations", { method: "POST", body: JSON.stringify({ trigger: "webhook", name, target: { kind: "project", projectId }, context: `Rules of ${name}`, enabled: true }) })).automation);
    }
    return made;
  }, legacyProject.id);
  const readOwn = () => page.evaluate(async (ids) => {
    const { api } = await import("/app/api.js" as string);
    const { automations } = await api("/api/automations");
    return ids.map((id: string) => { const item = automations.find((row: { id: string }) => row.id === id); return [item.name, item.context, item.enabled, item.trigger, item.updatedAt]; });
  }, own.map((item: { id: string }) => item.id));
  const ownBefore = await readOwn();

  // 3. Existing project with legacy AI-DLC -> open Project menu -> AI-DLC -> wipe & replace.
  const teamToggle = page.locator("#teamSidebarToggle");
  if (await teamToggle.isVisible() && await teamToggle.getAttribute("aria-expanded") === "true") {
    await teamToggle.click();
  }
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.getByTestId("project-list-search-input").fill(legacyProject.name);
  const legacyMenuBtn = page.locator(`[data-project-id="${legacyProject.id}"] [data-testid="project-menu-button"]`);
  await legacyMenuBtn.waitFor({ state: "visible" });
  await legacyMenuBtn.click();
  await page.getByTestId("project-aidlc-button").click();

  await wizard.waitFor({ state: "visible" });
  await page.getByTestId("aidlc-legacy-banner").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-replace-legacy-checkbox").isChecked(), false, "deleting is never preselected");
  assert.equal(await page.getByTestId("aidlc-step-existing").innerText(), "1 · Existing AI-DLC files");
  await page.getByTestId("aidlc-replace-legacy-checkbox").check();
  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-intake-text").waitFor({ state: "visible" });
  await page.getByTestId("aidlc-wizard-next").click();
  await page.getByTestId("aidlc-code-provider").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-legacy-banner").isVisible(), false, "the deletion choice stays on its own step");

  // What it already has is imported into the process; the rest is listed and left alone.
  await page.getByTestId("aidlc-step-import").click();
  const importAs = (index: number) => page.getByTestId(`aidlc-import-as-${own[index].id}`);
  await importAs(0).waitFor({ state: "visible" });
  assert.deepEqual([await importAs(0).inputValue(), await importAs(1).inputValue(), await importAs(2).inputValue(), await importAs(3).inputValue()], ["core.pr_reviewer", "", "releases.notes", "core.issue_implementer"]);
  assert.match(await page.getByTestId("aidlc-import-summary").innerText(), /3 of your 4 automations are imported/);
  assert.equal(await page.getByTestId("aidlc-import-by-name").count(), 1, "without a decision model the person is told");
  assert.match(await page.getByTestId(`aidlc-pickup-warning-${own[3].id}`).innerText(), /do not mention “ai-task”/);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/import.png` });
  await importAs(3).selectOption("");
  await page.getByTestId("aidlc-import-summary").filter({ hasText: "2 of your 4" }).waitFor();
  await page.getByTestId("aidlc-missing-jobs").selectOption("off");
  await page.getByTestId("aidlc-missing-jobs").selectOption("aidlc");
  await page.getByTestId("aidlc-step-automations").click();
  const reviewer = page.getByTestId("aidlc-automation-core.pr_reviewer");
  await reviewer.waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("aidlc-automation-by-core.pr_reviewer").inputValue(), "existing");
  // Release notes switched on the kind of work they belong to.
  assert.equal(await page.getByTestId("aidlc-automation-by-releases.notes").inputValue(), "existing");
  assert.equal(await page.getByTestId("aidlc-automation-status-core.pr_reviewer").innerText(), "Yours");
  assert.match(await page.getByTestId("aidlc-overview").innerText(), /PR review bot/);
  assert.match(await page.getByTestId("aidlc-other-automations").innerText(), /Customer mail/);
  if (process.env.AIDLC_SHOTS) {
    await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/existing.png` });
    await page.getByTestId("aidlc-other-automations").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/existing-end.png` });
  }
  // Choosing AI-DLC beside it warns about two automations doing one job.
  await page.getByTestId("aidlc-automation-by-core.pr_reviewer").selectOption("aidlc");
  await showsText("aidlc-automation-twin-core.pr_reviewer", "PR review bot");
  await page.getByTestId("aidlc-automation-twin-import-core.pr_reviewer").click();
  await showsText("aidlc-automation-status-core.pr_reviewer", "Yours");

  await page.getByTestId("aidlc-step-preview").click();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="aidlc-preview-panel"]');
    return Boolean(el && el.textContent?.includes(".aidlc-version"));
  });
  const legacyPreviewText = await preview.innerText();
  assert.match(legacyPreviewText, /\.aidlc-version/);
  assert.match(legacyPreviewText, /aidlc-docs/);
  assert.match(legacyPreviewText, /PR review bot/);
  assert.doesNotMatch(legacyPreviewText, /aidlc-merge-gate/, "the project reviews in its own way");

  await page.getByTestId("aidlc-apply-button").click();
  await resultBox.waitFor({ state: "visible" });
  const legacyResultText = await resultBox.innerText();
  assert.match(legacyResultText, /AI-DLC committed/);

  assert.equal(existsSync(path.join(legacyProject.path, ".aidlc-version")), false);
  assert.equal(existsSync(path.join(legacyProject.path, "aidlc-docs")), false);
  assert.equal(existsSync(path.join(legacyProject.path, ".aidlc", "config.json")), true);

  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/result.png` });
  assert.deepEqual(await readOwn(), ownBefore, "the project's own automations are untouched");

  // A conversation whose folder is on an older AI-DLC than the machine is asked, and upgrades on a yes.
  const stamp = path.join(legacyProject.path, ".claude", "tools", "data", "aidlc-stamp.json");
  await mkdir(path.dirname(stamp), { recursive: true });
  await writeFile(stamp, JSON.stringify({ distribution: "claude", frameworkVersion: "2.11.5" }));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.getByTestId("project-list-search-input").fill(legacyProject.name);
  await page.locator(`[data-project-id="${legacyProject.id}"] .project-card`).click();
  await page.locator(".session-card", { hasText: "Makor deployment information" }).first().click();
  await page.getByTestId("aidlc-version-notice").waitFor({ state: "visible" });
  assert.match(await page.getByTestId("aidlc-version-detail").innerText(), /This folder is on 2\.11\.5/);
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/upgrade.png` });
  await page.getByTestId("aidlc-version-upgrade").click();
  await page.getByTestId("aidlc-version-notice").waitFor({ state: "hidden" });
  assert.equal(JSON.parse(await readFile(stamp, "utf8")).frameworkVersion, "2.12.0");

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(failedApiCalls, [], `Unexpected failed API calls: ${failedApiCalls.join("; ")}`);
});
