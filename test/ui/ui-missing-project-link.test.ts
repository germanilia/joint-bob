// A link to a project this machine cannot see (never had it, or it is no longer shared here).
// Its "Project not found" stopped the page halfway through starting: no app-signed-in, no project
// sync polling, the missing id left active, a raw error toast and an error report (2.426.11).
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import { launchChrome } from "./launch-chrome.js";
import { seedDevEnvironment, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let page: Page;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-missing-link-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  page.setDefaultNavigationTimeout(60_000);
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

test("a link to a project this machine does not have lets the page finish starting", async () => {
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 20_000 });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().waitFor({ timeout: 20_000 });

  const reports: string[] = [];
  await page.route("**/api/client-errors", async (route) => { reports.push(route.request().postData() || ""); await route.fulfill({ json: {} }); });
  await page.addInitScript(() => {
    window.addEventListener("app-signed-in", () => { (window as unknown as { signedIn: boolean }).signedIn = true; });
  });
  await page.goto(new URL("/?projectId=missingProject", node.url).href, { waitUntil: "domcontentloaded" });

  await page.locator(".toast-message", { hasText: "That project is not available on this machine" }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as { signedIn?: boolean }).signedIn === true, undefined, { timeout: 20_000 });
  const started = await page.evaluate(async () => {
    const { state } = await import("/app/state.js");
    return {
      preferencesLoaded: state.preferencesLoaded,
      activeProjectId: state.activeProjectId,
      initialProjectId: state.initialProjectId,
      polling: Boolean(state.projectSyncTimer),
    };
  });
  assert.deepEqual(started, { preferencesLoaded: true, activeProjectId: null, initialProjectId: null, polling: true });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  assert.equal(await page.locator(".toast-message", { hasText: "Project not found" }).count(), 0, "no error toast");
  assert.deepEqual(reports, [], "no error report");
});
