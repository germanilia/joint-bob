import assert from "node:assert/strict";
import { mkdtemp, readFile, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { callCodexFile } from "../src/harnesses/codex/files.js";

test("Codex file tools stay in the worktree and Guard file edits before writing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-codex-files-"));
  const cwd = path.join(root, "worktree");
  await mkdir(cwd);
  const current = path.join(cwd, "note.txt"), outside = path.join(root, "outside.txt");
  const signal = new AbortController().signal;
  try {
    await writeFile(current, "old text\n");
    await writeFile(outside, "outside fixture");
    await symlink(outside, path.join(cwd, "outside-link"));
    const allow = async () => ({ action: "continue" } as const);
    const read = await callCodexFile("joint_bob_read", { path: "note.txt" }, cwd, allow, signal);
    assert.equal(read.success, true);
    assert.match(read.contentItems[0].text, /old text/);
    assert.equal((await callCodexFile("joint_bob_read", { path: "outside-link" }, cwd, allow, signal)).success, false);
    const input = { path: "note.txt", oldText: "old", newText: "new" };
    const refused = await callCodexFile("joint_bob_edit", input, cwd, async (event) => {
      assert.equal(event.kind === "tool" && event.category, "file-changes");
      return { action: "block", reason: "denied fixture" };
    }, signal);
    assert.equal(refused.success, false);
    assert.equal(await readFile(current, "utf8"), "old text\n");
    assert.equal((await callCodexFile("joint_bob_edit", input, cwd, allow, signal)).success, true);
    assert.equal(await readFile(current, "utf8"), "new text\n");
    assert.equal((await callCodexFile("joint_bob_write", { path: "new.txt", text: "new fixture" }, cwd, allow, signal)).success, true);
    assert.equal(await readFile(path.join(cwd, "new.txt"), "utf8"), "new fixture");
  } finally { await rm(root, { recursive: true, force: true }); }
});
