import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { ensureConversationRecordSchema, setWebhookConversationHistory } from "../../src/conversation-records.js";
import { openNodeDatabase } from "../../src/node-database.js";
import { claudeProjectDir } from "../../src/session-paths.js";
import { recordWebhookDelivery } from "../../src/webhooks.js";
import { api, signIn } from "../dev-nodes.js";
import { editorTab, openAutomationRow, openProjectAutomations, signInToApp } from "./automation-editor-driver.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("a legacy webhook call opens the original hidden transcript after worktree cleanup", { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const project = node.projects.find(item => item.name === "Internal Assistant")!;
  const auth = await signIn(environment, node);
  const created = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
    name: "History fixture", hideFromHistory: true, target: { kind: "project", projectId: project.id, engine: "claude" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const hookId = created.body.automation.id, sessionId = randomUUID(), worktreeId = randomUUID();
  const worktree = path.join(environment.home, "JointBob", "worktrees", project.id, worktreeId);
  const retired = path.join(path.dirname(worktree), ".retired");
  const directory = claudeProjectDir(worktree, path.join(environment.home, ".claude", "projects"));
  await mkdir(retired, { recursive: true });
  await writeFile(path.join(retired, `${worktreeId}.json`), JSON.stringify([worktree]));
  await mkdir(directory, { recursive: true });
  const at = new Date().toISOString(), text = "Original webhook transcript after cleanup";
  await writeFile(path.join(directory, `${sessionId}.jsonl`), JSON.stringify({
    type: "user", uuid: randomUUID(), sessionId, cwd: worktree, timestamp: at, message: { role: "user", content: text },
  }) + "\n");
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  try {
    ensureConversationRecordSchema(db);
    db.prepare("INSERT INTO conversation_records(project_id, engine, session_id, created_at, updated_at, origin_node_id) VALUES (?, 'claude', ?, ?, ?, ?)")
      .run(project.id, sessionId, at, at, node.nodeId);
    setWebhookConversationHistory(db, project.id, sessionId, hookId, true, node.nodeId);
    recordWebhookDelivery(db, hookId, "delivered", `Started conversation ${sessionId}`);
  } finally { db.close(); }
  const ordinary = await api<{ sessions: Array<{ id: string }> }>(node, auth, "GET", `/projects/${project.id}/sessions?all=1`);
  assert.equal(ordinary.body.sessions.some(item => item.id === sessionId), false, "hidden from normal lists");
  await signInToApp(page, node.url, environment.username, environment.password);
  await openProjectAutomations(page);
  await openAutomationRow(page, "History fixture");
  await editorTab(page, "history");
  await page.getByText(`Started conversation ${sessionId}`, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open conversation", exact: true }).click();
  await page.locator("#messages").getByText(text, { exact: true }).waitFor().catch(async error => {
    throw new Error(`${error.message}\nChat: ${await page.locator("#messages").innerText()}\nEditor: ${await page.getByTestId("automation-status").textContent()}`);
  });
});

test("a webhook's conversations stay in their own group and folder, out of To review, and opening one reads it", { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const project = node.projects.find(item => item.name === "Internal Assistant")!;
  const auth = await signIn(environment, node);
  const created = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
    name: "Log reports", target: { kind: "project", projectId: project.id, engine: "claude" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const sessionId = randomUUID(), at = new Date().toISOString();
  const directory = claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects"));
  const line = (text: string) => JSON.stringify({ type: "user", uuid: randomUUID(), sessionId, cwd: project.path, timestamp: at, message: { role: "user", content: text } }) + "\n";
  await mkdir(path.join(directory, sessionId, "subagents"), { recursive: true });
  await writeFile(path.join(directory, `${sessionId}.jsonl`), line("Log error payment webhook"));
  await writeFile(path.join(directory, sessionId, "subagents", "agent-a1b2c3.jsonl"), line("Repository audit for the log error"));
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  try {
    ensureConversationRecordSchema(db);
    db.prepare("INSERT INTO conversation_records(project_id, engine, session_id, created_at, updated_at, origin_node_id) VALUES (?, 'claude', ?, ?, ?, ?)")
      .run(project.id, sessionId, at, at, node.nodeId);
    setWebhookConversationHistory(db, project.id, sessionId, created.body.automation.id, false, node.nodeId);
  } finally { db.close(); }
  const listed = await api<{ sessions: Array<{ id: string }> }>(node, auth, "GET", `/projects/${project.id}/sessions?all=1`);
  assert.equal(listed.body.sessions.some(item => item.id === sessionId), true, "the server still lists a webhook run that is not hidden from history");
  await signInToApp(page, node.url, environment.username, environment.password);
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator("#sessionList .session-card").first().waitFor();
  const run = page.locator("#sessionList .session-card", { hasText: "Log Error Payment Webhook" });
  const subagent = page.locator("#sessionList .session-card", { hasText: "Repository Audit For The Log Error" });
  assert.equal(await run.count(), 0, "a webhook run is an automation run, in the closed Automations group");
  assert.equal(await subagent.count(), 0, "a sub-agent run is not shown without the conversation that started it");
  assert.match(await page.getByTestId("session-automations-group").innerText(), /Automations · 1/);
  await page.getByTestId("session-automations-group").click();
  await run.first().waitFor();

  // The Inbox files it in the webhook's folder, not under To review; opening it from there reads it.
  const card = async () => {
    const board = (await api<any>(node, auth, "GET", "/control-center/board?look=1&earlier=1")).body;
    return [...board.cards, ...(board.earlier ?? [])].find((item: any) => item.sessionId === sessionId);
  };
  const before = await card();
  assert.deepEqual(before?.automation, { kind: "webhook", id: created.body.automation.id, name: "Log reports" });
  await page.locator("#workspaceInboxButton").click();
  const folder = page.locator('[data-testid="workspace-team-folder"]', { hasText: "Log reports" });
  // Automations & teams start folded: the heading counts the folders, and opening it is kept over a reload.
  const foldersToggle = page.getByTestId("workspace-group-toggle-team-folders");
  await foldersToggle.waitFor();
  assert.equal(await foldersToggle.getAttribute("aria-expanded"), "false");
  assert.match(await foldersToggle.innerText(), /Automations & teams\s*\d+/);
  assert.equal(await page.locator('[data-testid="workspace-team-folder"]').count(), 0, "folded by default");
  await foldersToggle.click();
  await folder.waitFor();
  await foldersToggle.click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="workspace-team-folder"]'));
  await page.reload();
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  await page.locator("#workspaceInboxButton").click();
  await foldersToggle.waitFor();
  assert.equal(await page.locator('[data-testid="workspace-team-folder"]').count(), 0, "a folded choice is kept");
  await foldersToggle.click();
  await folder.waitFor();
  await page.reload();
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  await page.locator("#workspaceInboxButton").click();
  await folder.waitFor();
  assert.equal(await foldersToggle.getAttribute("aria-expanded"), "true", "the opened choice is kept");
  const inGroups = await page.locator('[data-testid="workspace-group-row"]').allInnerTexts();
  assert.ok(!inGroups.some(text => /Log error payment/i.test(text)), `not in the person's groups: ${inGroups.join(" | ")}`);
  await folder.click();
  const row = page.locator('[data-testid="workspace-team-page-row"]', { hasText: /Log error payment/i });
  await row.waitFor();
  if (before.column === "review") {
    await row.click();
    let after = before;
    for (let attempt = 0; attempt < 50 && after?.column === "review"; attempt += 1) { await new Promise(resolve => setTimeout(resolve, 200)); after = await card(); }
    assert.notEqual(after?.column, "review", "opening it from its folder reads it");
  }
});
