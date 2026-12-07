// A conversation two machines both claim at the same epoch is fenced until one of them takes
// ownership. A person's delete of it is refused as a 409 the page shows as a warning, telling them
// how to settle it, instead of failing as an unhandled server error that is sent as an error report.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("deleting a conversation whose ownership is conflicted is refused with what to do, and nothing is removed", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "delete-conflicted-"));
  const children: ChildProcess[] = [];
  try {
    const environment = await seedDevEnvironment(root, 1);
    const [node] = environment.nodes;
    const project = node.projects[0];
    const sessionRoot = path.join(environment.home, ".pi", "sessions");
    const sessionId = randomUUID();
    const transcript = path.join(sessionRoot, `${sessionId}.jsonl`);
    await mkdir(sessionRoot, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(transcript, `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: now, cwd: project.path })}\n${JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: now, message: { role: "user", content: [{ type: "text", text: "Synthetic turn" }] } })}\n`);
    children.push(await startDevNode(environment, node));
    const session = await signIn(environment, node);
    const listed = await api<{ sessions: Array<{ id: string; harnessId: string }> }>(node, session, "GET", `/projects/${project.id}/sessions`);
    const card = listed.body.sessions.find((candidate) => candidate.id === sessionId);
    assert.ok(card, "the conversation is listed");

    // The record a node keeps when another machine's claim at the same epoch arrives: this node is named first.
    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.prepare("INSERT OR REPLACE INTO conversation_ownership (engine, session_id, owner_node_id, epoch, status, transfer_to_node_id) VALUES (?, ?, ?, 1, 'conflict', ?)")
        .run(card.harnessId, sessionId, node.nodeId, randomUUID());
    } finally { db.close(); }

    const removal = await api<{ error: string }>(node, session, "DELETE", `/projects/${project.id}/sessions?${new URLSearchParams({ engine: card.harnessId, sessionId })}`);
    assert.deepEqual(removal, { status: 409, body: { error: "Two machines claim this conversation: open it and choose Take ownership, then delete it" } });
    await access(transcript);
  } finally {
    await Promise.all(children.map((child) => stopDevNode(child)));
    await rm(root, { recursive: true, force: true });
  }
});
