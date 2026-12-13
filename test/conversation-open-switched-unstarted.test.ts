import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";

/* On Contigos on 2026-12-13 a conversation started in Codex was switched to Pi before Codex ran a turn. Its first
   segment had a record and no transcript; the Pi segment held the whole conversation. The page reopened it by the
   first segment's draft path, and every try was refused as "Conversation not found". Opened by the first harness's
   new-conversation path, it started that harness again in the empty segment. Each now opens the Pi segment. */

function cookieFrom(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing session cookie");
  return cookie.split(";", 1)[0];
}

async function waitFor(messages: Array<Record<string, unknown>>, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for WebSocket message: ${JSON.stringify(messages.slice(-10))}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function piTranscript(sessionId: string, cwd: string, at: string, question: string): string {
  const time = Date.parse(at);
  return [
    JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: at, cwd }),
    JSON.stringify({ type: "message", id: `${sessionId}-1`, parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text: question }], timestamp: time } }),
    JSON.stringify({ type: "message", id: `${sessionId}-2`, parentId: `${sessionId}-1`, timestamp: at, message: { role: "assistant", content: [{ type: "text", text: `answer to ${question}` }], timestamp: time } }),
  ].join("\n") + "\n";
}

test("a conversation switched before its first turn reopens from the first segment's path, which has no transcript", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-open-switched-unstarted-"));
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
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
  process.env.NODE_ENV = "test";
  process.env.JOINT_BOB_TEST_ENGINE_LOG = path.join(root, "engine.log");
  process.env.HOME = path.join(root, "home");
  let server: Server | undefined;
  const sockets: WebSocket[] = [];
  try {
    const settings = await import(`../src/settings.ts?open-switched-unstarted=${Date.now()}-${Math.random()}`);
    const projectPath = path.join(root, "project");
    const sessionRoot = path.join(root, "home", ".pi", "sessions");
    await Promise.all([mkdir(projectPath, { recursive: true }), mkdir(sessionRoot, { recursive: true })]);
    settings.updateSettings({
      pi: { executable: "pi", configPath: path.join(root, "pi-agent"), sessionPath: sessionRoot },
      claude: { executable: "claude", configPath: path.join(root, "claude-config"), sessionPath: path.join(root, "claude-projects") },
    });
    const piSessionId = "pi-first-segment";
    const piTranscriptPath = path.join(sessionRoot, `${piSessionId}.jsonl`);
    await writeFile(piTranscriptPath, piTranscript(piSessionId, projectPath, "2026-01-01T00:00:00.000Z", "seeded pi question"));

    const { installStubHarnessRuntimes } = await import("./stub-harness-runtime.js");
    await installStubHarnessRuntimes();
    const module = await import(`../src/server.ts?open-switched-unstarted=${Date.now()}-${Math.random()}`);
    server = module.server;
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "initial-password" }),
    });
    const cookie = cookieFrom(login);
    const { csrfToken } = await login.json() as { csrfToken: string };
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    const changed = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST", headers, body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }) });
    assert.equal(changed.status, 204);
    const projectResponse = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "Switched", path: projectPath }) });
    assert.equal(projectResponse.status, 201);
    const { project } = await projectResponse.json() as { project: { id: string } };

    // Opened the way the page opens a listed conversation: its face's path and session id.
    const openSocket = async (sessionPath: string, sessionId?: string) => {
      const wsUrl = new URL(`/ws?projectId=${project.id}&sessionPath=${encodeURIComponent(sessionPath)}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`, baseUrl);
      wsUrl.protocol = "ws:";
      const socket = new WebSocket(wsUrl, { origin: baseUrl, headers: { Cookie: cookie } });
      sockets.push(socket);
      const messages: Array<Record<string, unknown>> = [];
      socket.on("message", (raw) => messages.push(JSON.parse(raw.toString())));
      let closed: { code: number; reason: string } | undefined;
      socket.on("close", (code, reason) => { closed = { code, reason: reason.toString() }; });
      await waitFor(messages, () => Boolean(closed) || messages.some((message) => message.type === "ready" || message.type === "error"));
      return { socket, messages, closed: () => closed };
    };
    const sessions = async () => {
      const response = await fetch(`${baseUrl}/api/projects/${project.id}/sessions`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      return ((await response.json()) as { sessions: Array<{ id: string; path: string; harnessId: string; conversationId?: string; segments?: unknown[] }> }).sessions;
    };

    // Started in Claude and switched to Pi before Claude ran a turn, as a conversation started in Codex was on Contigos on
    // 2026-12-13: the first segment has a record and no transcript, the second holds the whole conversation.
    const firstId = randomUUID();
    const started = await openSocket("claude:new", firstId);
    assert.ok(started.messages.some((message) => message.type === "ready"), `the new conversation opened: ${JSON.stringify(started.closed())}`);
    started.socket.send(JSON.stringify({ type: "setEngine", engine: "pi" }));
    await waitFor(started.messages, () => started.messages.some((message) => message.type === "engineChanged"));
    const engineChanged = started.messages.find((message) => message.type === "engineChanged") as { sessionId: string; sessionPath?: string };
    const switchedAt = started.messages.indexOf(engineChanged);
    started.socket.send(JSON.stringify({ type: "prompt", message: "hello pi" }));
    await waitFor(started.messages, () => started.messages.slice(switchedAt).some((message) => message.type === "agent_end"));
    started.socket.close();
    const { clearHarnessSessionCache } = await import("../src/harnesses.ts");
    clearHarnessSessionCache(project.id);
    const listed = (await sessions()).filter((session) => session.conversationId === firstId || session.id === firstId || session.id === engineChanged.sessionId);
    assert.equal(listed.length, 1, "one row for the conversation");
    const face = listed[0];
    assert.equal(face.id, engineChanged.sessionId, "faced by the Pi segment");
    assert.equal(face.harnessId, "pi");
    for (const [label, sessionPath, sessionId] of [
      ["face path + face id", face.path, face.id],
      ["face path + conversation id", face.path, firstId],
      ["first draft path + first id", `draft:claude:${firstId}`, firstId],
      ["claude:new + first id", "claude:new", firstId],
    ] as const) {
      const opened = await openSocket(sessionPath, sessionId);
      const ready = opened.messages.find((message) => message.type === "ready") as { engine: string; sessionId: string; messages: Array<{ text?: string }> } | undefined;
      assert.ok(ready, `${label}: opened, not ${JSON.stringify(opened.closed())}`);
      assert.equal(ready.engine, "pi", `${label}: the Pi segment, not a new ${ready.engine} one`);
      assert.equal(ready.sessionId, face.id, label);
      assert.ok(ready.messages.some((message) => message.text?.includes("hello pi")), `${label}: with the conversation's messages`);
      opened.socket.close();
    }
  } finally {
    for (const socket of sockets) socket.terminate();
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
