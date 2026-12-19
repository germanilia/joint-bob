import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addRule, readSubjects } from "../../src/project-knowledge.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "../dev-nodes.js";
import { launchChrome } from "./launch-chrome.js";

test("the tree navigation opens the project index and only approved changes alter its rules", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-organize-rules-ui-"));
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const server = await startDevNode(environment, node);
  try {
    const auth = await signIn(environment, node);
    const { status, body } = await api<{ project: { path: string } }>(node, auth, "POST", "/projects", {
      name: "Organizer fixture", path: path.join(environment.home, "organizer-fixture"),
    });
    assert.equal(status, 201, JSON.stringify(body));
    const project = body.project;
    const text = "Verify backups before restoring.";
    addRule(project.path, { subject: "backups", text, evidence: "" });
    const duplicate = addRule(project.path, { subject: "restores", text, evidence: "" });

    const browser = await launchChrome({ headless: true, env: { ...process.env, HOME: environment.home } });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
      const page = await context.newPage();
      await page.goto(node.url, { waitUntil: "domcontentloaded" });
      await page.getByTestId("login-username-input").fill(environment.username);
      await page.getByTestId("login-password-input").fill(environment.password);
      await page.getByTestId("login-submit-button").click();
      await page.locator(".project-card", { hasText: "Organizer fixture" }).first().press("Enter");
      await page.evaluate(async () => {
        const modulePath = "/app/nav-layout.js";
        const { setNavLayout } = await import(modulePath);
        setNavLayout("tree");
      });
      await page.getByTestId("nav-more").click();
      await page.getByTestId("nav-menu-project-knowledge").click();

      const dialog = page.getByTestId("organize-rules-dialog");
      const picker = dialog.locator("#organizeRulesProject");
      await picker.waitFor();
      if (await picker.inputValue() === "") await picker.selectOption({ label: "Organizer fixture" });
      await dialog.getByRole("button", { name: "restores", exact: true }).waitFor();
      assert.equal(await dialog.getByText(text, { exact: true }).count(), 0, "the index shows topics, not rules");
      await dialog.getByRole("button", { name: "restores", exact: true }).click();
      await dialog.getByText(text, { exact: true }).waitFor();
      assert.equal(await dialog.getByText(text, { exact: true }).count(), 1, "the topic shows only its own rules");
      await dialog.getByRole("button", { name: "Pin", exact: true }).click();
      await dialog.getByRole("button", { name: "Unpin", exact: true }).waitFor();

      assert.equal(await dialog.getByLabel("Days without use").inputValue(), "90");
      await dialog.getByLabel("Days without use").fill("30");
      await dialog.getByRole("button", { name: "Scan rules" }).click();
      await dialog.getByText("Reviewed 0 conversations using a 30-day inactivity window.").waitFor();
      assert.equal(readSubjects(project.path).length, 2);
      await dialog.getByRole("button", { name: "Approve merge" }).click();
      await dialog.getByRole("status").getByText("Rules merged.").waitFor();
      const remaining = readSubjects(project.path).flatMap(subject => subject.rules);
      assert.deepEqual(remaining.map(rule => [rule.id, rule.pinned]), [[duplicate.id, true]]);
    } finally {
      await browser.close();
    }
  } finally {
    await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
