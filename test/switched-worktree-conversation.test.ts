import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { waitFor } from "./queued-prompt-harness.js";

type Conversation = { socket: WebSocket; frames: Array<Record<string, any>> };

/** One dev node whose stand-in agents log every prompt they get, with a client for its conversation sockets. */
async function worktreeNode(root: string) {
  const detailLog = path.join(root, "engine-detail.log");
  const engineEnvironment = { JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log"), JOINT_BOB_TEST_ENGINE_DETAIL_LOG: detailLog };
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const sockets: WebSocket[] = [];
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined = await startDevNode(environment, node, engineEnvironment);
  const auth = await signIn(environment, node);
  const project = projectNamed(node, "Joint Bob");
  return {
    node, auth, project,
    open(sessionId: string, sessionPath = "new"): Promise<Conversation> {
      const url = new URL("/ws", node.url);
      url.protocol = "ws:";
      for (const [key, value] of Object.entries({ projectId: project.id, sessionId, sessionPath })) url.searchParams.set(key, value);
      const socket = new WebSocket(url, { origin: node.url, headers: { Cookie: auth.cookie } });
      sockets.push(socket);
      const frames: Array<Record<string, any>> = [];
      return new Promise((resolve, reject) => {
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
    },
    async prompt(conversation: Conversation, message: string): Promise<void> {
      const from = conversation.frames.length;
      conversation.socket.send(JSON.stringify({ type: "prompt", message }));
      await waitFor(conversation.frames, () => conversation.frames.slice(from).some(frame => frame.type === "promptCompleted"));
    },
    /** Switches the conversation's agent and returns the new segment's session id. */
    async setEngine(conversation: Conversation, engine: string): Promise<string> {
      const from = conversation.frames.length;
      conversation.socket.send(JSON.stringify({ type: "setEngine", engine }));
      await waitFor(conversation.frames, () => conversation.frames.slice(from).some(frame => frame.type === "engineChanged"));
      return conversation.frames.slice(from).find(frame => frame.type === "engineChanged")!.sessionId as string;
    },
    /** The agent run the message started: its folder and the whole prompt the agent got. */
    async runFor(message: string): Promise<{ cwd: string; prompt: string }> {
      const runs = (await readFile(detailLog, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { cwd: string; prompt: string });
      const run = runs.findLast(candidate => candidate.prompt.includes(message));
      assert.ok(run, `no turn ran for ${message}`);
      return run;
    },
    async restart(): Promise<void> {
      for (const socket of sockets) socket.terminate();
      await stopDevNode(server!);
      server = undefined;
      server = await startDevNode(environment, node, engineEnvironment);
      Object.assign(auth, await signIn(environment, node));
    },
    async close(): Promise<void> {
      for (const socket of sockets) socket.terminate();
      if (server) await stopDevNode(server);
    },
  };
}

async function newWorktreeConversation(client: Awaited<ReturnType<typeof worktreeNode>>) {
  const conversationId = randomUUID();
  const conversation = await client.open(conversationId);
  const trees = await api<{ worktrees: Array<{ id: string; path: string }> }>(client.node, client.auth, "GET", `/projects/${client.project.id}/worktrees`);
  assert.equal(trees.body.worktrees.length, 1, "the new conversation starts in its own worktree");
  return { conversationId, conversation, worktree: trees.body.worktrees[0] };
}

/* A conversation started on Antigravity in a worktree and switched to Codex. The switch saved the worktree on the Codex
   segment's record but wrote no worktree marker for it: after a reopen its turns ran in the project folder, and its own
   worktree refused to merge it ("Only this worktree's conversation or creator may integrate it", Mac, 2026-12-15). */
test("a conversation switched to another agent inside its worktree keeps running there after a restart", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-switched-worktree-"));
  let client: Awaited<ReturnType<typeof worktreeNode>> | undefined;
  try {
    client = await worktreeNode(root);
    const { conversationId, conversation: first, worktree } = await newWorktreeConversation(client);
    await client.prompt(first, "first segment turn");
    assert.equal((await client.runFor("first segment turn")).cwd, worktree.path);

    const segmentId = await client.setEngine(first, "claude");
    const marker = path.join(worktree.path, ".joint-bob-worktree", "conversations", `claude--${segmentId}.json`);
    assert.ok(await stat(marker), "the switch marks the new segment as a conversation of the worktree");
    await client.prompt(first, "second segment turn");
    assert.equal((await client.runFor("second segment turn")).cwd, worktree.path);

    // A segment switched before the fix has no marker; its record still names the worktree.
    await rm(marker);
    await client.restart();
    const sessions = await api<{ sessions: Array<{ id: string; path: string; conversationId?: string }> }>(client.node, client.auth, "GET", `/projects/${client.project.id}/sessions`);
    const listed = sessions.body.sessions.find(session => session.conversationId === conversationId);
    assert.equal(listed?.id, segmentId, "the conversation lists faced by its Claude segment");
    const reopened = await client.open(segmentId, listed.path);
    await client.prompt(reopened, "turn after reopening");
    assert.equal((await client.runFor("turn after reopening")).cwd, worktree.path, "the reopened segment runs in its worktree, not the project folder");
    assert.ok(await stat(marker), "reopening writes the missing marker");
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});

/* A worktree conversation on Claude went to Pi, whose turn failed, then to Claude and on to Codex. Each switch rebuilt
   the earlier conversation from a listing of the project folder alone, and Claude keeps a worktree's transcripts in the
   worktree's own folder: the Claude segment was left out, and Codex was handed only the failed Pi prompt (Mac, 2026-12-15). */
test("an agent switch after a segment that never answered still hands over the worktree conversation's earlier segments", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-switched-worktree-handoff-"));
  let client: Awaited<ReturnType<typeof worktreeNode>> | undefined;
  try {
    client = await worktreeNode(root);
    const { conversation, worktree } = await newWorktreeConversation(client);
    await client.prompt(conversation, "pi segment turn");
    await client.setEngine(conversation, "claude");
    await client.prompt(conversation, "claude segment turn");
    assert.equal((await client.runFor("claude segment turn")).cwd, worktree.path, "the Claude transcript is written under the worktree's folder");

    // Pi gets the conversation in memory and never answers; the next switch rebuilds it from the transcripts.
    await client.setEngine(conversation, "pi");
    const answered = await client.setEngine(conversation, "claude");
    // Longer than the handoff keeps, so the next handoff has to say where the rest is.
    await client.prompt(conversation, `turn after the unanswered segment\n${"earlier detail ".repeat(600)}`);
    const { prompt } = await client.runFor("turn after the unanswered segment");
    assert.ok(prompt.includes("Context handoff:"), "the new segment's first prompt carries the handoff");
    assert.ok(prompt.includes("pi segment turn"), "the handoff carries the first Pi segment");
    assert.ok(prompt.includes("claude segment turn"), "the handoff carries the Claude segment whose transcript is in the worktree's folder");

    // Switched away from a Claude segment that never ran a turn, and so has no transcript of its own, the handoff
    // points at the newest earlier transcript for the part it leaves out.
    const answeredTranscript = conversation.frames.findLast(frame => frame.type === "sessionFile" && frame.sessionId === answered)?.sessionFile as string | undefined;
    assert.ok(answeredTranscript, "the answered Claude segment reported its transcript");
    await client.setEngine(conversation, "pi");
    await client.setEngine(conversation, "claude");
    await client.setEngine(conversation, "pi");
    await client.prompt(conversation, "turn after two unanswered segments");
    const last = await client.runFor("turn after two unanswered segments");
    assert.match(last.prompt, /truncated to the last 8,000 characters/);
    assert.ok(last.prompt.includes(`Earlier messages are available at ${answeredTranscript.replace(/^claude:/, "")}.`), last.prompt.slice(0, 600));
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});
