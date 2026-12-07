// "Mine" (public/app/mine-filter.js): the Inbox and a project's list can show only the conversations the person wrote in, the
// phone's project list has a Filter button beside its search, and a conversation opened with a mouse is ready for typing.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import type { SessionSummary } from "../../src/types.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";
import { launchChrome, WORKSPACE_COLUMN_KEY } from "./launch-chrome.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let mine: SessionSummary;
let project: { id: string; name: string };

/** Records that the signed-in person wrote in one conversation, the way a sent message does (message-authors.ts). */
function recordAuthor(accountId: string, projectId: string, conversationId: string): void {
  const db = new DatabaseSync(path.join(node.dataDir, "node.db"));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_message_authors (
      project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, text_hash TEXT NOT NULL, occurrence INTEGER NOT NULL,
      account_id TEXT NOT NULL, email TEXT, username TEXT NOT NULL, home_node_id TEXT, recorded_at TEXT NOT NULL,
      PRIMARY KEY (project_id, conversation_id, text_hash, occurrence));`);
    db.prepare("INSERT INTO conversation_message_authors VALUES (?, ?, ?, 1, ?, NULL, ?, NULL, ?)")
      .run(projectId, conversationId, "a".repeat(32), accountId, environment.username, new Date().toISOString());
  } finally { db.close(); }
}

async function signedInPage(viewport: { width: number; height: number }, phone = false): Promise<Page> {
  const context = await browser.newContext({ viewport, hasTouch: phone, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(20e3);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30e3 });
  if (phone) {
    await page.evaluate((key) => localStorage.setItem(key, "unset"), WORKSPACE_COLUMN_KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#loginDialog[open]").waitFor({ timeout: 30e3 });
  }
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached" });
  return page;
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-mine-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  const auth = await signIn(environment, node);
  const status = (await api<{ accountId: string }>(node, auth, "GET", "/auth/status")).body;
  assert.ok(status.accountId, "the signed-in person has an account id");
  project = node.projects.find((candidate) => candidate.name === "Infra Scripts") ?? node.projects[0];
  const sessions = (await api<{ sessions: SessionSummary[] }>(node, auth, "GET", `/projects/${project.id}/sessions`)).body.sessions;
  assert.ok(sessions.length >= 2, "the project has someone else's conversation to leave out");
  mine = sessions[0];
  await stopDevNode(server);
  recordAuthor(status.accountId, project.id, mine.conversationId ?? mine.id);
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1" });
}, { timeout: 180e3 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

test("a conversation opened with a mouse is ready for typing, and Only mine narrows the project's list", async () => {
  const page = await signedInPage({ width: 1440, height: 900 });
  await page.locator(".project-card", { hasText: project.name }).first().click();
  const cards = page.locator("#sessionList .session-card");
  await cards.first().waitFor();
  const all = await cards.count();
  await cards.first().click();
  await page.waitForFunction(() => document.activeElement?.id === "messageInput" && !(document.activeElement as HTMLTextAreaElement).disabled);

  if (await page.getByTestId("conversation-filters-toggle").getAttribute("aria-expanded") !== "true") await page.getByTestId("conversation-filters-toggle").click();
  await page.getByTestId("show-only-mine-conversations-toggle").check();
  await page.waitForFunction(() => document.querySelectorAll("#sessionList .session-card").length === 1);
  assert.match(await cards.first().innerText(), new RegExp(mine.displayTitle!.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  assert.equal(await page.getByTestId("conversation-filters-count").innerText(), "1", "the Filter button counts Only mine");
  await page.getByTestId("show-only-mine-conversations-toggle").uncheck();
  await page.waitForFunction((count) => document.querySelectorAll("#sessionList .session-card").length === count, all);
  await page.context().close();
});

test("the phone's Inbox narrows to mine from its Filter sheet, and a project's list on the phone has a Filter button", async () => {
  // The first test left a conversation open, which the phone would reopen; the phone starts on Home here.
  const auth = await signIn(environment, node);
  assert.equal((await api(node, auth, "PUT", "/preferences", { activeProjectId: null, activeSessionPath: null, activeSessionId: null, mobileView: "projects" })).status, 200);
  const page = await signedInPage({ width: 390, height: 844 }, true);
  await page.getByTestId("phone-home").waitFor();
  const rows = page.locator('[data-testid="workspace-group-row"]');
  await rows.first().waitFor({ timeout: 60e3 });
  const before = await rows.count();
  assert.ok(before > 1);
  // A tap acts once the double-tap window has passed, so each result is waited for.
  await page.getByTestId("inboxHome-filter").tap();
  await page.getByTestId("inboxHome-filters").waitFor();
  await page.getByTestId("inboxHome-mine").tap();
  await page.locator('[data-testid="inboxHome-mine"][aria-pressed="true"]').waitFor();
  await page.getByTestId("inboxHome-done").tap();
  await page.getByTestId("inboxHome-filters").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="workspace-group-row"]').length === 1);
  await page.getByTestId("inboxHome-filter").filter({ hasText: "Filter · 1" }).waitFor();
  // The choice is shared: a project's list shows only mine too until it is cleared.
  await page.getByTestId("inboxHome-filter").tap();
  await page.getByTestId("inboxHome-filters").waitFor();
  await page.getByTestId("inboxHome-reset").tap();
  await page.locator('[data-testid="inboxHome-mine"][aria-pressed="false"]').waitFor();
  await page.getByTestId("inboxHome-done").tap();
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid="workspace-group-row"]').length === count, before);

  await page.getByTestId("phone-tab-projects").click();
  await page.locator("#projectsPanel").getByText(project.name, { exact: true }).first().click();
  await page.locator("#sessionList .session-card").first().waitFor();
  const toggle = page.getByTestId("conversation-filters-toggle");
  assert.equal(await toggle.isVisible(), true, "the Filter button sits beside the search");
  assert.ok((await toggle.boundingBox())!.height >= 43.5, "a 44 px target");
  await toggle.tap();
  await page.locator("#focusProjectFiltersDialog[open]").waitFor();
  await page.getByTestId("show-only-mine-conversations-toggle").waitFor();
  await page.getByTestId("show-only-mine-conversations-toggle").check();
  await page.getByTestId("focus-project-filters-close").click();
  await page.waitForFunction(() => document.querySelectorAll("#sessionList .session-card").length === 1);
  await page.getByTestId("conversation-filters-count").filter({ hasText: "1" }).waitFor();
  await page.context().close();
});

test("Settings → Notifications sends only conversations I'm in unless the person turns it off", async () => {
  const auth = await signIn(environment, node);
  assert.equal((await api<{ notifyOnlyMine: boolean }>(node, auth, "GET", "/preferences")).body.notifyOnlyMine, true, "on by default");
  const page = await signedInPage({ width: 1440, height: 900 });
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-tab-notifications").click();
  const toggle = page.getByTestId("notifications-only-mine-toggle");
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), true);
  const saved = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/preferences" && response.request().method() === "PUT" && response.ok());
  await toggle.uncheck();
  await saved;
  assert.equal((await api<{ notifyOnlyMine: boolean }>(node, auth, "GET", "/preferences")).body.notifyOnlyMine, false, "the choice is kept for the person");
  await page.context().close();
});
