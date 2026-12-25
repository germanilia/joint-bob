import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("AI-DLC across a workspace: an orchestrator project, and one conversation with a worktree per project", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 1740, height: 1200 });
  const pageErrors: string[] = [];
  const prompts: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const text = String(payload);
    if (text.startsWith("{") && JSON.parse(text).type === "prompt") prompts.push(JSON.parse(text).message);
  }));
  const [first, second] = node.projects;
  for (const project of [first, second]) {
    const git = (...args: string[]) => execFileSync("git", ["-C", project.path, ...args]);
    if (existsSync(path.join(project.path, ".git"))) continue;
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=E2E", "-c", "user.email=e2e@example.com", "commit", "-q", "--allow-empty", "-m", "initial");
  }

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card").first().waitFor({ state: "visible" });

  // Choosing the workspace's projects creates the orchestrator and opens its shared settings.
  await page.getByTestId("workspace-aidlc-button").first().click();
  await page.getByTestId(`aidlc-workspace-project-${first.id}`).check();
  await page.getByTestId(`aidlc-workspace-project-${second.id}`).check();
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/workspace.png` });
  await page.getByTestId("aidlc-workspace-save").click();
  const wizard = page.getByTestId("aidlc-wizard-dialog");
  await wizard.waitFor({ state: "visible" });
  await page.getByTestId("aidlc-step-modules").click();
  assert.equal(await page.getByTestId("aidlc-module-coreDelivery").isChecked(), false, "the orchestrator writes no code");
  await page.getByTestId("aidlc-select-recommended").click();
  assert.equal(await page.getByTestId("aidlc-module-coreDelivery").isChecked(), false);
  await page.getByTestId("aidlc-step-preview").click();
  await page.getByTestId("aidlc-plan-automations").waitFor({ state: "visible" });
  await page.getByTestId("aidlc-apply-button").click();
  await page.getByTestId("aidlc-wizard-result").filter({ hasText: "0 managed automations" }).waitFor({ state: "visible" });
  await page.getByTestId("aidlc-wizard-close").click();
  const orchestrator = (await page.evaluate(async () => {
    const { api } = await import("/app/api.js" as string);
    return (await api("/api/projects")).projects.find((project: { aidlcWorkspace?: string[] }) => project.aidlcWorkspace?.length);
  }))! as { id: string; name: string; path: string; aidlcWorkspace: string[] };
  assert.deepEqual(orchestrator.aidlcWorkspace.sort(), [first.id, second.id].sort());
  assert.match(orchestrator.name, / orchestrator$/);

  // A new conversation in one of the projects covers them all, unless only that project is wanted.
  await page.locator(`.list-row[data-project-id="${first.id}"] .project-card`).click();
  const newChat = page.getByTestId("session-create-button");
  await page.waitForFunction(() => !(document.querySelector('[data-testid="session-create-button"]') as HTMLButtonElement | null)?.disabled);
  await newChat.click();
  const picker = page.getByTestId("new-session-project-select");
  await page.getByTestId(`new-session-aidlc-project-${second.id}`).waitFor({ state: "visible" });
  assert.match(await picker.innerText(), / orchestrator/);
  await page.getByTestId("new-session-aidlc-only").click();
  await page.getByTestId("new-session-aidlc-all").waitFor({ state: "visible" });
  assert.match(await picker.innerText(), new RegExp(first.name));
  await page.getByTestId("new-session-aidlc-all").click();
  await page.getByTestId(`new-session-aidlc-project-${second.id}`).waitFor({ state: "visible" });
  await page.getByTestId("new-session-aidlc-checkbox").uncheck();
  await page.getByTestId("new-session-aidlc-scope").waitFor({ state: "hidden" });
  await page.getByTestId("new-session-aidlc-checkbox").check();
  await page.getByTestId("new-session-name-input").fill("Add checkout");
  await page.getByTestId("new-session-aidlc-specs").fill("Add a checkout page and its API");
  if (process.env.AIDLC_SHOTS) await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/scope.png` });
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });
  await page.locator("#messages").getByText("Joint Bob AI-DLC Session").first().waitFor({ state: "visible" });
  const deadline = Date.now() + 30_000;
  while (!prompts.length && Date.now() < deadline) await page.waitForTimeout(100);
  assert.match(prompts[0], /This conversation covers 2 projects of a workspace/);
  const folders = [...prompts[0].matchAll(/^Folder: (.+)$/gm)].map((match) => match[1]);
  assert.equal(folders.length, 2);
  for (const folder of folders) assert.ok(existsSync(path.join(folder, ".joint-bob-worktree", "worktree.json")), folder);
  assert.match(await readFile(path.join(orchestrator.path, ".aidlc", "config.json"), "utf8"), /"workspace"/);
  assert.deepEqual(pageErrors, []);
});
