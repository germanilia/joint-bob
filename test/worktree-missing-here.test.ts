import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { ensureConversationRecord, setConversationWorktree } from "../src/conversation-records.js";
import { conversationWorktreeMissingHere, expectedWorktreePath } from "../src/project-worktrees.js";
import { addProject, removeProject } from "../src/store.js";

// 2026-12-10: "Review Prs" works in a worktree made on the Mac. Moved to a node its worktree had not reached, it would
// have opened with no worktree, in the project's own folder; the move now waits for the worktree.
test("a conversation's worktree counts as missing here until its metadata is on this node", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-worktree-missing-"));
  const project = await addProject("Worktree missing", path.join(os.homedir(), randomUUID()));
  t.after(async () => { await removeProject(project.id).catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  const local = await getClusterNode();
  const inWorktree = randomUUID(), plain = randomUUID(), worktreeId = randomUUID();
  await ensureConversationRecord(project.id, "claude", inWorktree, local.id);
  await ensureConversationRecord(project.id, "claude", plain, local.id);
  await setConversationWorktree(project.id, "claude", inWorktree, { id: worktreeId, name: "review prs", color: "amber" }, local.id);

  assert.equal(await conversationWorktreeMissingHere(project.id, "claude", plain, root), undefined, "a conversation outside any worktree needs none");
  assert.deepEqual(await conversationWorktreeMissingHere(project.id, "claude", inWorktree, root), { id: worktreeId, name: "review prs", color: "amber" });

  const folder = expectedWorktreePath(project.id, worktreeId, root);
  await mkdir(path.join(folder, ".joint-bob-worktree"), { recursive: true });
  await writeFile(path.join(folder, ".joint-bob-worktree", "worktree.json"), JSON.stringify({
    version: 1, id: worktreeId, name: "review prs", color: "amber", createdAt: new Date().toISOString(), createdByNodeId: randomUUID(), baselineDigest: "digest",
  }));
  assert.equal(await conversationWorktreeMissingHere(project.id, "claude", inWorktree, root), undefined, "its metadata arrived: the worktree is here");
});
