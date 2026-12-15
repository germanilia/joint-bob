import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { waitFor } from "./queued-prompt-harness.js";

/* A conversation started on Antigravity in a worktree and switched to Codex. The switch saved the worktree on the Codex
   segment's record but wrote no worktree marker for it: after a reopen its turns ran in the project folder, and its own
   worktree refused to merge it ("Only this worktree's conversation or creator may integrate it", Mac, 2026-12-15). */
test("a conversation switched to another agent inside its worktree keeps running there after a restart", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-switched-worktree-"));
  const engineLog = path.join(root, "engine.log");
  const detailLog = path.join(root, "engine-detail.log");
  const engineEnvironment = { JOINT_BOB_TEST_ENGINE_LOG: engineLog, JOINT_BOB_TEST_ENGINE_DETAIL_LOG: detailLog };
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  const sockets: WebSocket[] = [];
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    server = await startDevNode(environment, node, engineEnvironment);
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    async function open(sessionId: string, sessionPath = "new") {
      const url = new URL("/ws", node.url);
      url.protocol = "ws:";
      for (const [key, value] of Object.entries({ projectId: project.id, sessionId, sessionPath })) url.searchParams.set(key, value);
      const socket = new WebSocket(url, { origin: node.url, headers: { Cookie: auth.cookie } });
      sockets.push(socket);
      const frames: Array<Record<string, any>> = [];
      return new Promise<{ socket: WebSocket; frames: Array<Record<string, any>> }>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Conversation did not become ready")), 30_000);
        socket.on("message", raw => {
          const frame = JSON.parse(raw.toString());
          frames.push(frame);
          if (frame.type === "ready") { clearTimeout(timeout); resolve({ socket, frames }); }
          if (frame.type === "error") { clearTimeout(timeout); reject(new Error(frame.error)); }
        });
        socket.on("error", error => { clearTimeout(timeout); reject(error); });
        socket.on("close", (code, reason) => { clearTimeout(timeout); reject(new Error(`Socket closed ${code}: ${reason}`)); });
      });
    }
    async function prompt(conversation: { socket: WebSocket; frames: Array<Record<string, any>> }, message: string) {
      const from = conversation.frames.length;
      conversation.socket.send(JSON.stringify({ type: "prompt", message }));
      await waitFor(conversation.frames, () => conversation.frames.slice(from).some(frame => frame.type === "promptCompleted"));
    }
    async function ranIn(message: string): Promise<string> {
      const runs = (await readFile(detailLog, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { cwd: string; prompt: string });
      const run = runs.findLast(candidate => candidate.prompt.includes(message));
      assert.ok(run, `no turn ran for ${message}`);
      return run.cwd;
    }

    const conversationId = randomUUID();
    const first = await open(conversationId);
    const trees = await api<{ worktrees: Array<{ id: string; path: string }> }>(node, auth, "GET", `/projects/${project.id}/worktrees`);
    assert.equal(trees.body.worktrees.length, 1, "the new conversation starts in its own worktree");
    const worktree = trees.body.worktrees[0];
    await prompt(first, "first segment turn");
    assert.equal(await ranIn("first segment turn"), worktree.path);

    const switchedFrom = first.frames.length;
    first.socket.send(JSON.stringify({ type: "setEngine", engine: "claude" }));
    await waitFor(first.frames, () => first.frames.slice(switchedFrom).some(frame => frame.type === "engineChanged"));
    const segmentId = first.frames.slice(switchedFrom).find(frame => frame.type === "engineChanged")!.sessionId as string;
    const marker = path.join(worktree.path, ".joint-bob-worktree", "conversations", `claude--${segmentId}.json`);
    assert.ok(await stat(marker), "the switch marks the new segment as a conversation of the worktree");
    await prompt(first, "second segment turn");
    assert.equal(await ranIn("second segment turn"), worktree.path);

    // A segment switched before the fix has no marker; its record still names the worktree.
    await rm(marker);
    for (const socket of sockets) socket.terminate();
    await stopDevNode(server);
    server = await startDevNode(environment, node, engineEnvironment);
    const restarted = await signIn(environment, node);
    auth.cookie = restarted.cookie;
    auth.csrfToken = restarted.csrfToken;
    const sessions = await api<{ sessions: Array<{ id: string; path: string; conversationId?: string }> }>(node, auth, "GET", `/projects/${project.id}/sessions`);
    const listed = sessions.body.sessions.find(session => session.conversationId === conversationId);
    assert.equal(listed?.id, segmentId, "the conversation lists faced by its Claude segment");
    const reopened = await open(segmentId, listed.path);
    await prompt(reopened, "turn after reopening");
    assert.equal(await ranIn("turn after reopening"), worktree.path, "the reopened segment runs in its worktree, not the project folder");
    assert.ok(await stat(marker), "reopening writes the missing marker");
  } finally {
    for (const socket of sockets) socket.terminate();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
