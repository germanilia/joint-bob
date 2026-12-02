import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeProjectDir } from "../src/session-paths.js";
import type { SessionSummary } from "../src/types.js";

interface TestNode {
  root: string;
  baseUrl: string;
  server: Server;
  restoreEnvironment: () => void;
}

function cookieFrom(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing session cookie");
  return cookie.split(";", 1)[0];
}

async function startTestNode(): Promise<TestNode> {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-pending-reviews-"));
  const previous = {
    dataDir: process.env.PI_WEB_DATA_DIR,
    username: process.env.MASTER_BOB_ADMIN_USERNAME,
    password: process.env.MASTER_BOB_INITIAL_PASSWORD,
  };
  process.env.PI_WEB_DATA_DIR = path.join(root, "data");
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
  const { createApp } = await import(`../src/app.js?pendingReviews=${Date.now()}-${Math.random()}`);
  const server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return {
    root,
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    restoreEnvironment: () => {
      if (previous.dataDir === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previous.dataDir;
      if (previous.username === undefined) delete process.env.MASTER_BOB_ADMIN_USERNAME; else process.env.MASTER_BOB_ADMIN_USERNAME = previous.username;
      if (previous.password === undefined) delete process.env.MASTER_BOB_INITIAL_PASSWORD; else process.env.MASTER_BOB_INITIAL_PASSWORD = previous.password;
    },
  };
}

async function authenticate(node: TestNode): Promise<{ cookie: string; headers: Record<string, string> }> {
  const login = await fetch(`${node.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "initial-password" }),
  });
  const cookie = cookieFrom(login);
  const { csrfToken } = await login.json() as { csrfToken: string };
  const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
  const changed = await fetch(`${node.baseUrl}/api/auth/change-password`, {
    method: "POST",
    headers,
    body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }),
  });
  assert.equal(changed.status, 204);
  return { cookie, headers };
}

async function createFixture(node: TestNode, headers: Record<string, string>): Promise<{ projectId: string; projectPath: string; sessionFile: string }> {
  const projectPath = path.join(node.root, "project");
  await mkdir(projectPath);
  const projectResponse = await fetch(`${node.baseUrl}/api/projects`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Review inbox", path: projectPath, synced: false }),
  });
  assert.equal(projectResponse.status, 201);
  const { project } = await projectResponse.json() as { project: { id: string } };
  const claudeRoot = path.join(node.root, "claude-sessions");
  const claudeExecutable = path.join(node.root, "claude");
  await writeFile(claudeExecutable, '#!/bin/sh\ncase "$1" in\n  --version) echo 0.0.0-fixture ;;\n  auth) echo \'{"loggedIn":true}\' ;;\n  *) exit 1 ;;\nesac\n', { mode: 0o700 });
  const settings = await fetch(`${node.baseUrl}/api/settings`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      pi: { executable: "", configPath: "", sessionPath: "" },
      claude: { executable: claudeExecutable, configPath: node.root, sessionPath: claudeRoot },
    }),
  });
  assert.equal(settings.status, 200);
  const sessionDir = claudeProjectDir(projectPath, claudeRoot);
  await mkdir(sessionDir, { recursive: true });
  return { projectId: project.id, projectPath, sessionFile: path.join(sessionDir, "inbox-session.jsonl") };
}

test("the pending reviews endpoint groups conversations needing review across projects", async () => {
  const node = await startTestNode();
  try {
    const { cookie, headers } = await authenticate(node);
    const fixture = await createFixture(node, headers);
    const opening = { type: "user", cwd: fixture.projectPath, message: { role: "user", content: [{ type: "text", text: "start" }] } };
    await writeFile(fixture.sessionFile, `${JSON.stringify(opening)}\n`);
    const pending = async () => {
      const response = await fetch(`${node.baseUrl}/api/reviews/pending`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      const body = await response.json() as { projects: Array<{ projectId: string; projectName: string; sessions: Array<{ path: string; updatedAt: string; webhookHistory?: SessionSummary["webhookHistory"] }> }> };
      return body.projects;
    };
    assert.deepEqual(await pending(), []);

    const { ensureConversationRecord, setWebhookConversationHistory } = await import("../src/conversation-records.js");
    const { clusterV2Database } = await import("../src/cluster-v2-store.js");
    const { getClusterNode } = await import("../src/cluster.js");
    const owner = await getClusterNode();
    const sessionId = path.basename(fixture.sessionFile, ".jsonl");
    await ensureConversationRecord(fixture.projectId, "claude", sessionId, owner.id);
    setWebhookConversationHistory(await clusterV2Database(), fixture.projectId, sessionId, "review-webhook", false, owner.id);

    const finished = { type: "assistant", cwd: fixture.projectPath, message: { role: "assistant", content: [{ type: "text", text: "done" }] } };
    await writeFile(fixture.sessionFile, `${JSON.stringify(opening)}\n${JSON.stringify(finished)}\n`);
    const later = new Date(Date.now() + 1000);
    await utimes(fixture.sessionFile, later, later);

    const deadline = Date.now() + 5_000;
    let groups: Awaited<ReturnType<typeof pending>> = [];
    do {
      groups = await pending();
      const group = groups.find((entry) => entry.projectId === fixture.projectId);
      if (group?.sessions.some((session) => Date.parse(session.updatedAt) >= later.getTime())) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    const observedGroup = groups.find((entry) => entry.projectId === fixture.projectId);
    assert.ok(observedGroup?.sessions.some((session) => Date.parse(session.updatedAt) >= later.getTime()), `Timed out waiting for pending review at ${later.toISOString()}; last response: ${JSON.stringify(groups)}`);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].projectId, fixture.projectId);
    assert.equal(groups[0].projectName, "Review inbox");
    assert.equal(groups[0].sessions.length, 1);
    assert.ok(groups[0].sessions[0].updatedAt, "Pending entries must carry a review watermark");
    assert.equal(groups[0].sessions[0].webhookHistory?.webhookId, "review-webhook", "the sidebar needs webhook metadata to hide automation runs consistently");

    const listed = await fetch(`${node.baseUrl}/api/projects/${fixture.projectId}/sessions`, { headers: { Cookie: cookie } });
    const { sessions } = await listed.json() as { sessions: Array<{ id: string; path: string }> };
    const target = sessions.find((session) => session.path === groups[0].sessions[0].path)!;
    assert.ok(target);
    const input = {
      trigger: "schedule", name: "Quiet report", context: "Report",
      target: { kind: "conversation", projectId: fixture.projectId, sessionId: target.id, engine: "claude" }, enabled: false, markForReview: true,
      hideFromHistory: true, runInWorktree: false,
      schedule: { frequency: "hourly", hour: 9, minute: 0, weekday: 1, timezone: "UTC" },
    };
    const created = await fetch(`${node.baseUrl}/api/automations?nodeId=${owner.id}`, {
      method: "POST", headers, body: JSON.stringify(input),
    });
    assert.equal(created.status, 201, created.ok ? undefined : await created.text());
    const { automation: task } = await created.json() as { automation: { id: string } };
    assert.deepEqual(await pending(), [], "hiding a schedule removes already-pending reviews even with markForReview enabled");
    const hiddenList = await fetch(`${node.baseUrl}/api/projects/${fixture.projectId}/sessions`, { headers: { Cookie: cookie } });
    const hidden = await hiddenList.json() as { sessions: Array<{ path: string }> };
    assert.ok(!hidden.sessions.some((session) => session.path === target.path), "hidden conversations cannot contribute to counts or notifications");
    const shown = await fetch(`${node.baseUrl}/api/automations/${task.id}?nodeId=${owner.id}`, {
      method: "PUT", headers, body: JSON.stringify({ ...input, hideFromHistory: false }),
    });
    assert.equal(shown.status, 200);
    assert.equal((await pending())[0]?.sessions.length, 1, "unhiding restores the pending review without erasing its watermark");

    const marked = await fetch(`${node.baseUrl}/api/projects/${fixture.projectId}/sessions/reviewed-all`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ sessions: groups[0].sessions.map((entry) => ({ sessionPath: entry.path, updatedAt: entry.updatedAt })) }),
    });
    assert.equal(marked.status, 204);
    assert.deepEqual(await pending(), []);
  } finally {
    await new Promise<void>((resolve) => node.server.close(() => resolve()));
    node.restoreEnvironment();
    await rm(node.root, { recursive: true, force: true });
  }
});
