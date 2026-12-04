import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

/**
 * A conversation whose transcript lives on another node lists here as a draft. Its record's
 * `updatedAt` moves on bookkeeping (a worktree, a task link, hiding automation runs), so a
 * review made where the transcript lives, replicated here, must keep covering it after such
 * a write. Before, every bookkeeping write brought the draft back to "needs review" on this
 * node only.
 */
test("a review from another node keeps covering a draft after bookkeeping on its record", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-draft-review-"));
  const previous = { dataDir: process.env.PI_WEB_DATA_DIR, username: process.env.MASTER_BOB_ADMIN_USERNAME, password: process.env.MASTER_BOB_INITIAL_PASSWORD };
  process.env.PI_WEB_DATA_DIR = path.join(root, "data");
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password-1";
  const { createApp } = await import(`../src/app.js?draft-review=${Date.now()}`);
  const server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "initial-password-1" }) });
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0];
    const { csrfToken } = await login.json() as { csrfToken: string };
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    const changed = await fetch(`${baseUrl}/api/auth/change-password`, { method: "POST", headers, body: JSON.stringify({ currentPassword: "initial-password-1", newPassword: "changed-password-2" }) });
    assert.equal(changed.status, 204);
    const projectPath = path.join(root, "project");
    await mkdir(projectPath);
    const created = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "Draft review", path: projectPath, synced: false }) });
    assert.equal(created.status, 201);
    const { project } = await created.json() as { project: { id: string } };

    const draftState = async (sessionId: string) => {
      const response = await fetch(`${baseUrl}/api/projects/${project.id}/sessions`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      const { sessions } = await response.json() as { sessions: Array<{ id: string; draft?: boolean; reviewState: string }> };
      const draft = sessions.find((session) => session.id === sessionId);
      assert.ok(draft?.draft, `draft ${sessionId} is listed`);
      return draft.reviewState;
    };
    // The first listing starts review tracking; conversations that appear later owe a review.
    assert.equal((await fetch(`${baseUrl}/api/projects/${project.id}/sessions`, { headers: { Cookie: cookie } })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const { ensureConversationRecord } = await import("../src/conversation-records.js");
    const { getClusterNode } = await import("../src/cluster.js");
    const local = await getClusterNode();
    const sessionId = randomUUID();
    const record = await ensureConversationRecord(project.id, "claude", sessionId, local.id);
    assert.equal(await draftState(sessionId), "needs_review");

    // The node holding the transcript reviewed it; that watermark arrives here.
    const db = openNodeDatabase(path.join(root, "data", "node.db"));
    const { localAccountIdIn } = await import("../src/accounts.js");
    const accountId = localAccountIdIn(db, "admin")!;
    const { applyConversationReviewEvent } = await import("../src/conversation-reviews.js");
    const reviewedAt = new Date(Date.parse(record.createdAt) + 5).toISOString();
    applyConversationReviewEvent(db, {
      id: randomUUID(), originNodeId: "node-b", entityType: "conversation.review", operation: "upsert",
      entityKey: `${accountId}:${project.id}:claude:${sessionId}`,
      payload: { username: accountId, projectId: project.id, engine: "claude", sessionId, reviewedAt, originNodeId: "node-b" },
      createdAt: reviewedAt,
    });
    db.close();
    assert.equal(await draftState(sessionId), "reviewed");

    // Bookkeeping on the record, well after the review (beyond the clock-skew allowance), is not activity.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const bumped = await ensureConversationRecord(project.id, "claude", sessionId, local.id, undefined, { conversationId: sessionId, segmentIndex: 0 });
    assert.ok(bumped.updatedAt > reviewedAt, "the record's updatedAt moved past the review");
    assert.equal(await draftState(sessionId), "reviewed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [name, value] of [["PI_WEB_DATA_DIR", previous.dataDir], ["MASTER_BOB_ADMIN_USERNAME", previous.username], ["MASTER_BOB_INITIAL_PASSWORD", previous.password]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
