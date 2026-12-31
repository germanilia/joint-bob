import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { recommendedAidlcConfig } from "../../src/aidlc/schema.js";
import { writeAidlcCatalog, writeAwsState } from "../aidlc-catalog.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

const cli = fileURLToPath(new URL("../../bin/joint-bob-aidlc.mjs", import.meta.url));

test("an AI-DLC conversation shows its stages and follows the agent's reports while the page is open", { timeout: 180_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const project = node.projects[0];
  await mkdir(path.join(project.path, ".aidlc"), { recursive: true });
  await writeFile(path.join(project.path, ".aidlc", "config.json"), JSON.stringify(recommendedAidlcConfig()));
  writeAidlcCatalog(project.path);
  const shot = async (name: string) => {
    if (!process.env.AIDLC_SHOTS) return;
    await page.waitForTimeout(1_000);
    await page.screenshot({ path: `${process.env.AIDLC_SHOTS}/${name}.png` });
  };
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: project.name }).first().click();
  const newChat = page.getByTestId("session-create-button");
  await page.waitForFunction(() => (document.querySelector('[data-testid="session-create-button"]') as HTMLButtonElement | null)?.disabled === false);
  await newChat.click();
  await page.getByTestId("new-session-aidlc-section").waitFor({ state: "visible" });
  await page.getByTestId("new-session-name-input").fill("Add CSV export");
  await page.getByTestId("new-session-aidlc-specs").fill("Add CSV export to the reports page");
  await page.getByTestId("new-session-aidlc-type").selectOption("feature");
  // AWS's matrix ticks the stages; the person leaves one out.
  const summary = page.getByTestId("new-session-aidlc-stages-summary");
  assert.equal(await summary.innerText(), "Stages: 4 of 4, AWS's pick for Feature");
  await summary.click();
  assert.equal(await page.getByTestId("new-session-aidlc-stage-state-init").isDisabled(), true);
  await page.getByTestId("new-session-aidlc-stage-intent-capture").uncheck();
  assert.equal(await summary.innerText(), "Stages: 3 of 4, your choice");
  await shot("stages-dialog");
  if (await page.getByTestId("new-session-new-worktree-checkbox").isVisible()) await page.getByTestId("new-session-new-worktree-checkbox").uncheck();
  await page.getByTestId("new-session-name-start-button").click();

  const bar = page.getByTestId("aidlc-progress");
  const track = page.getByTestId("aidlc-progress-track");
  const stage = page.getByTestId("aidlc-progress-stage");
  const count = page.getByTestId("aidlc-progress-count");
  await bar.waitFor({ state: "visible" });
  assert.equal(await track.innerText(), "Feature · standard depth · your stages");
  assert.equal(await stage.innerText(), "Next: Setup · State Initialization");
  assert.equal(await count.innerText(), "0 of 3");
  await page.locator("#messages").getByText(/Left out of it: intent-capture/).first().waitFor();
  await shot("progress-closed");

  // What the agent's command reports reaches the open page.
  const database = new DatabaseSync(path.join(node.dataDir, "node.db"));
  const { conversation_id: conversation } = database.prepare("SELECT conversation_id FROM aidlc_progress WHERE project_id=?").get(project.id) as { conversation_id: string };
  const token = randomBytes(32).toString("hex");
  database.prepare("INSERT INTO aidlc_agent_tokens VALUES (?, ?, ?, ?, ?)").run(createHash("sha256").update(token).digest("hex"), project.id, "pi", conversation, Date.now() + 600_000);
  database.close();
  const agent = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { env: { ...process.env, JOINT_BOB_AIDLC_URL: `${node.url}/api/aidlc-progress/agent`, JOINT_BOB_AIDLC_TOKEN: token } });

  await page.getByTestId("aidlc-progress-summary").click();
  const details = page.getByTestId("aidlc-progress-details");
  await details.waitFor({ state: "visible" });

  // And can change the stages while the work runs; the agent is told in the conversation.
  await page.getByTestId("aidlc-progress-edit").click();
  assert.equal(await page.getByTestId("aidlc-stage-check-state-init").isDisabled(), true);
  await page.getByTestId("aidlc-stage-check-intent-capture").check();
  await shot("stages-bar");
  await page.getByTestId("aidlc-progress-save").click();
  await count.filter({ hasText: "0 of 4" }).waitFor();
  assert.equal(await track.innerText(), "Feature · standard depth");
  await page.locator("#messages").getByText("I changed the AI-DLC stages of this work. Also run: intent-capture.", { exact: false }).waitFor();

  await agent("stage", "intent-capture", "active");
  await stage.filter({ hasText: "Ideation · Intent Capture" }).waitFor();
  await agent("stage", "requirements-analysis", "waiting", "--note", "two questions");
  await stage.filter({ hasText: "Inception · Requirements Analysis · waiting for you" }).waitFor();
  assert.match(await page.getByTestId("aidlc-stage-requirements-analysis").innerText(), /Waiting for you · two questions/);
  assert.equal(await details.isVisible(), true, "updates leave the list open");
  await shot("progress-open");

  await agent("track", "bugfix");
  await track.filter({ hasText: /^Bugfix/ }).waitFor();
  await page.locator('[data-testid="aidlc-stage-code-generation"][data-status="pending"]').waitFor();
  await page.getByTestId("aidlc-progress-changes").getByText("Track changed from feature to bugfix").waitFor();
  await assert.rejects(agent("stage", "nonsense", "done"), /nonsense/);

  // What AWS's engine wrote in the folder shows with the next thing that happens in the conversation.
  // This node has no model, so the messages wait in the queue; the bar is there all the same.
  writeAwsState(project.path, "bugfix", { "requirements-analysis": "x", "code-generation": "-" });
  await page.locator("#messageInput").fill("carry on");
  await page.locator("#messageInput").press("Enter");
  await stage.filter({ hasText: "Construction · Code Generation" }).waitFor();

  await page.setViewportSize({ width: 390, height: 800 });
  await shot("progress-phone");
  const width = await bar.evaluate((element) => [element.scrollWidth, element.clientWidth]);
  assert.ok(width[0] <= width[1], `the bar fits a phone: ${width}`);
  await page.setViewportSize({ width: 1740, height: 900 });

  // Coming back later shows the same place.
  await page.reload({ waitUntil: "domcontentloaded" });
  await stage.filter({ hasText: "Construction · Code Generation" }).waitFor();

  // An ordinary conversation has no bar.
  await newChat.click();
  await page.getByTestId("new-session-aidlc-checkbox").uncheck();
  await page.getByTestId("new-session-name-input").fill("Just a chat");
  await page.getByTestId("new-session-name-start-button").click();
  await page.getByTestId("new-session-name-dialog").waitFor({ state: "hidden" });
  await bar.waitFor({ state: "hidden" });
  assert.deepEqual(pageErrors, []);
});
