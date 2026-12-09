import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";

/* A conversation opened from the page used to wait for up to 500 messages before anything was drawn: from another
   machine that took 8 to 38 seconds on 2026-12-09. The page now asks for the recent history (history=recent) and gets
   the newest turns with how many came before; anything else that opens a conversation still gets all of it. */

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

function longPiTranscript(sessionId: string, cwd: string, turns: number): string {
  const lines = [JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00.000Z", cwd })];
  let parent: string | null = null;
  for (let turn = 0; turn < turns; turn++) {
    const asked = Date.UTC(2026, 0, 1, 0, turn), answered = asked + 30_000;
    for (const [role, text, time] of [["user", `question ${turn}`, asked], ["assistant", `answer ${turn}`, answered]] as const) {
      const id = `${sessionId}-${turn}-${role}`;
      lines.push(JSON.stringify({ type: "message", id, parentId: parent, timestamp: new Date(time).toISOString(), message: { role, content: [{ type: "text", text }], timestamp: time } }));
      parent = id;
    }
  }
  return lines.join("\n") + "\n";
}

test("a conversation the page opens comes with its newest turns and a count of the earlier ones; other opens get all of it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-open-recent-"));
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
    const settings = await import(`../src/settings.ts?open-recent=${Date.now()}-${Math.random()}`);
    const projectPath = path.join(root, "project");
    const sessionRoot = path.join(root, "home", ".pi", "sessions");
    await Promise.all([mkdir(projectPath, { recursive: true }), mkdir(sessionRoot, { recursive: true })]);
    settings.updateSettings({
      pi: { executable: "pi", configPath: path.join(root, "pi-agent"), sessionPath: sessionRoot },
      claude: { executable: "claude", configPath: path.join(root, "claude-config"), sessionPath: path.join(root, "claude-projects") },
    });
    const piSessionId = "pi-long-conversation";
    const piTranscriptPath = path.join(sessionRoot, `${piSessionId}.jsonl`);
    await writeFile(piTranscriptPath, longPiTranscript(piSessionId, projectPath, 200));

    const { installStubHarnessRuntimes } = await import("./stub-harness-runtime.js");
    await installStubHarnessRuntimes();
    const module = await import(`../src/server.ts?open-recent=${Date.now()}-${Math.random()}`);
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
    const openSocket = async (sessionPath: string, extra = "") => {
      const wsUrl = new URL(`/ws?projectId=${project.id}&sessionPath=${encodeURIComponent(sessionPath)}${extra}`, baseUrl);
      wsUrl.protocol = "ws:";
      const socket = new WebSocket(wsUrl, { origin: baseUrl, headers: { Cookie: cookie } });
      sockets.push(socket);
      const messages: Array<Record<string, unknown>> = [];
      socket.on("message", (raw) => messages.push(JSON.parse(raw.toString())));
      await waitFor(messages, () => messages.some((message) => message.type === "ready" || message.type === "error"));
      return { socket, messages };
    };

    type Ready = { type: string; messages: Array<{ role: string; text: string }>; earlierMessages?: number; earlierDurationMs?: number; diagnostics?: { earlierNotSent?: number } };
    const recent = await openSocket(piTranscriptPath, "&history=recent");
    const opened = recent.messages.find((message) => message.type === "ready") as Ready | undefined;
    assert.ok(opened, `the conversation opened: ${JSON.stringify(recent.messages.slice(-3))}`);
    assert.ok(opened.messages.length > 0 && opened.messages.length <= 120, `${opened.messages.length} messages, not all 400`);
    assert.equal(opened.messages[0].role, "user", "it starts at a question");
    assert.equal(opened.messages.at(-1)?.text, "answer 199", "with the newest answer");
    assert.equal(opened.earlierMessages, 400 - opened.messages.length, "and says how many came before");
    // Each earlier turn took 30 s; the page adds this to the time of the turns it shows.
    assert.equal(opened.earlierDurationMs, (opened.earlierMessages! / 2) * 30_000);
    recent.socket.close();

    const whole = await openSocket(piTranscriptPath);
    const all = whole.messages.find((message) => message.type === "ready") as Ready | undefined;
    assert.equal(all?.messages.length, 400, "without history=recent, all of it, as Bob and the observers read it");
    assert.equal(all?.earlierMessages, undefined);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
