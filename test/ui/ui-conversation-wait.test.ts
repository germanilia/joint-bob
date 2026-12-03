import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { mintTaskToken } from "../../scripts/supervisor-client.mjs";
import { backgroundFixture, closeBackgroundFixture } from "../background-tasks-fixture.js";
import { launchChrome } from "./launch-chrome.js";

const execute = promisify(execFile);

test("Cancel wait inside the conversation keeps chat available and cancels the local watch", { timeout: 90_000 }, async () => {
  const f = await backgroundFixture(root => ({ JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log") }));
  try {
    const browser = await launchChrome({ headless: true, env: { ...process.env, HOME: f.environment.home } });
    try {
      const context = await browser.newContext({ viewport: { width: 1740, height: 900 }, serviceWorkers: "block" });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await page.goto(f.node.url);
      await page.locator("#loginDialog[open]").waitFor();
      await page.locator("#loginUsernameInput").fill(f.environment.username);
      await page.locator("#loginPasswordInput").fill(f.environment.password);
      await page.locator("#loginSubmitButton").click();
      await page.locator("#projectList .list-row", { hasText: "Internal Assistant" }).locator("button").first().click();
      await page.locator('[data-filter="all"]').click();
      await page.locator("#sessionList .list-row", { hasText: "Short one" }).locator("button").first().click();
      await page.waitForFunction(() => document.querySelector("#messageInput:not([disabled])"));
      const { projectId, conversationId } = await page.evaluate(`(async () => {
        const { state } = await import('/app/state.js');
        return { projectId: state.activeProjectId, conversationId: state.activeConversationId };
      })()`);
      assert.equal(typeof conversationId, "string");
      const token = mintTaskToken(f.node.dataDir, JSON.stringify([projectId, conversationId]));
      await execute(process.execPath, [path.resolve("bin/joint-bob-task.mjs"), "wait", "--name", "PR checks", "--timeout", "60", "--", process.execPath, "-e", "setInterval(()=>{},1000)"], {
        cwd: f.root, env: { PATH: process.env.PATH, JOINT_BOB_TASK_TOKEN: token, JOINT_BOB_TASK_API: `${f.node.url}/api/background-tasks/agent` },
      });
      const cancel = page.getByTestId("chat-cancel-wait");
      await cancel.waitFor();
      assert.match(await page.getByTestId("chat-wait-status").textContent() ?? "", /Waiting for PR checks/);
      assert.equal(await page.locator("#messageInput").isEnabled(), true);
      await page.waitForFunction(() => document.querySelector("#connectionStatus.working")?.textContent === "Running"
        && document.querySelector<HTMLButtonElement>("#chatMarkReviewedButton")?.disabled);
      await cancel.click();
      await cancel.waitFor({ state: "hidden" });
      assert.match(await page.getByTestId("chat-wait-status").textContent() ?? "", /Wait cancelled: PR checks/);
      assert.equal(await page.locator("#messageInput").isEnabled(), true);
    } finally { await browser.close(); }
  } finally { await closeBackgroundFixture(f); }
});
