import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";

/* A delete disposes the open session and closes the page's socket, but the server keeps the
   connection until the close handshake ends. On 2026-12-12 a queue drain woken in that gap reopened
   the deleted Codex transcript and reported "Prompt queue failed … ENOENT" (Mac, 2.368.50). */

function piTranscript(sessionId: string, cwd: string): string {
  const at = "2026-01-01T00:00:00.000Z";
  return [
    JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: at, cwd }),
    JSON.stringify({ type: "message", id: `${sessionId}-1`, parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text: "question" }], timestamp: Date.parse(at) } }),
    JSON.stringify({ type: "message", id: `${sessionId}-2`, parentId: `${sessionId}-1`, timestamp: at, message: { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: Date.parse(at) } }),
  ].join("\n") + "\n";
}

test("a queue drain woken after a delete stops instead of reopening the deleted transcript", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-deleted-drain-"));
  const previous = {
    JOINT_BOB_DATA_DIR: process.env.JOINT_BOB_DATA_DIR,
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
    MASTER_BOB_ADMIN_USERNAME: process.env.MASTER_BOB_ADMIN_USERNAME,
    MASTER_BOB_INITIAL_PASSWORD: process.env.MASTER_BOB_INITIAL_PASSWORD,
    JOINT_BOB_TEST_ENGINE_LOG: process.env.JOINT_BOB_TEST_ENGINE_LOG,
    NODE_ENV: process.env.NODE_ENV,
    HOME: process.env.HOME,
  };
  process.env.JOINT_BOB_DATA_DIR = path.join(root, "data");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi-agent");
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "Initial-password-1";
  process.env.NODE_ENV = "test";
  process.env.JOINT_BOB_TEST_ENGINE_LOG = path.join(root, "engine.log");
  process.env.HOME = path.join(root, "home");
  let server: Server | undefined;
  const sockets: WebSocket[] = [];
  try {
    const settings = await import(`../src/settings.ts?deleted-drain=${Date.now()}`);
    const projectPath = path.join(root, "project");
    const sessionRoot = path.join(root, "home", ".pi", "sessions");
    await Promise.all([mkdir(projectPath, { recursive: true }), mkdir(sessionRoot, { recursive: true })]);
    settings.updateSettings({
      pi: { executable: "pi", configPath: path.join(root, "pi-agent"), sessionPath: sessionRoot },
      claude: { executable: "claude", configPath: path.join(root, "claude-config"), sessionPath: path.join(root, "claude-projects") },
    });
    const sessionId = randomUUID();
    const transcriptPath = path.join(sessionRoot, `${sessionId}.jsonl`);
    await writeFile(transcriptPath, piTranscript(sessionId, projectPath));

    const { installStubHarnessRuntimes } = await import("./stub-harness-runtime.js");
    await installStubHarnessRuntimes();
    const module = await import(`../src/server.ts?deleted-drain=${Date.now()}`);
    server = module.server;
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "Initial-password-1" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0];
    const { csrfToken } = await login.json() as { csrfToken: string };
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    assert.equal((await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST", headers, body: JSON.stringify({ currentPassword: "Initial-password-1", newPassword: "Changed-password-2" }) })).status, 204);
    const created = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "Deleted", path: projectPath }) });
    const { project } = await created.json() as { project: { id: string } };

    const { signInPiApp } = await import("./queued-prompt-harness.js");
    await signInPiApp({ zai: { type: "api_key", key: "test-key" } });
    const url = new URL(`/ws?projectId=${project.id}&sessionPath=${encodeURIComponent(transcriptPath)}&sessionId=${sessionId}`, baseUrl);
    url.protocol = "ws:";
    const socket = new WebSocket(url, { origin: baseUrl, headers: { Cookie: cookie } });
    sockets.push(socket);
    const errors: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (message.type === "error") {errors.push(message); reject(new Error(String(message.error)));}
        if (message.type === "ready") resolve();
      });
      socket.once("error", reject);
      socket.once("close", () => reject(new Error("socket closed")));
    });
    const chat = await import("../src/server/harness-chat.ts");
    const connection = [...chat.harnessChatConnections].find((candidate) => candidate.shared.session.id === sessionId);
    assert.ok(connection, "the page's connection is registered");

    assert.equal((await fetch(`${baseUrl}/api/projects/${project.id}/sessions?engine=pi&sessionId=${sessionId}`, { method: "DELETE", headers })).status, 204);
    await assert.rejects(stat(transcriptPath), { code: "ENOENT" });
    // The drain a wake starts for a connection whose socket has not finished closing yet.
    await chat.drainHarnessPromptQueue(connection);
    await assert.rejects(stat(transcriptPath), { code: "ENOENT" }, "the deleted transcript was not recreated");
    assert.deepEqual(errors, []);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
