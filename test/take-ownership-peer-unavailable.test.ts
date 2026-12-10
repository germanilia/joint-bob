// Moving a conversation to another machine is sent to that machine. When it does not answer,
// the move is refused as a 503 that names it, instead of failing as an unhandled server error.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("taking ownership on a machine that does not answer is refused as a 503", { timeout: 300_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "take-ownership-peer-unavailable-"));
  const children: ChildProcess[] = [];
  try {
    const environment = await seedDevEnvironment(root, 2);
    const [mac, server] = environment.nodes;
    const project = mac.projects[0];
    const sessionRoot = path.join(environment.home, ".pi", "sessions");
    const sessionId = randomUUID();
    const transcript = path.join(sessionRoot, `${sessionId}.jsonl`);
    await mkdir(sessionRoot, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(transcript, `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: now, cwd: project.path })}\n`);
    for (const node of [mac, server]) children.push(await startDevNode(environment, node));
    await pairTwinNodes(environment);
    const onMac = await signIn(environment, mac);

    await stopDevNode(children[1]);
    const moved = await api<{ error: string }>(mac, onMac, "POST", `/projects/${project.id}/sessions/take-ownership`, { peerId: server.nodeId, sessionId, sessionPath: transcript });
    assert.equal(moved.status, 503, JSON.stringify(moved.body));
    assert.match(moved.body.error, /did not answer\. Reopen the conversation to check which machine owns it/);
  } finally {
    await Promise.all(children.map((child) => stopDevNode(child)));
    await rm(root, { recursive: true, force: true });
  }
});
