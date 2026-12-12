import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { access, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureConversationRecord } from "../src/conversation-records.js";
import { holdEndedRun, releaseEndedRun } from "../src/conversation-runtime.js";
import { sessionDoneOverrides, setSessionDone } from "../src/names.js";
import { createProjectWorktree, markWorktreeConversation, projectWorktreeRoot, recordWorktreePullRequest } from "../src/project-worktrees.js";
import { cleanupDoneWorktrees, sweepWorktrees } from "../src/server/worktree-cleanup.js";
import { addProject } from "../src/store.js";
import { TICKET_BASELINE_DIR } from "../src/task-workspaces.js";
import { workspaceCleanupCheck as checkWorkspace } from "../src/server/workspace-cleanup.js";

async function fixture(context: test.TestContext, verified = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-cleanup-"));
  process.env.JOINT_BOB_WORKTREE_ROOT = path.join(root, "worktrees");
  context.after(async () => { delete process.env.JOINT_BOB_WORKTREE_ROOT; await rm(root, { recursive: true, force: true }); });
  const source = path.join(root, "project");
  await mkdir(source);
  await writeFile(path.join(source, "index.ts"), "export const value = 1;\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", source, ...args]);
  git("init", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.test"); git("add", "."); git("commit", "-qm", "base");
  const project = await addProject("Cleanup fixture", source, { writeInstructions: false });
  const worktree = await createProjectWorktree(project, { name: "finished" });
  const sessionId = randomUUID();
  await markWorktreeConversation(project.id, worktree.id, "pi", sessionId);
  if (verified) {
    const { integrateProjectWorktree } = await import("../src/worktree-integration.js");
    await integrateProjectWorktree(project, worktree.id, { operationId: randomUUID(), title: "chore: verified task", check: "node -e 'process.exit(0)'", deferCleanup: true });
  }
  return { project, worktree, sessionId };
}

test("Done saves and returns while worktree cleanup is still blocked", { timeout: 30_000 }, async (context) => {
  const { markConversationDoneAsActor } = await import("../src/server/routes/projects.js");
  const { project, sessionId } = await fixture(context, false);
  const directory = projectWorktreeRoot(project.id);
  const readdir = fs.readdir.bind(fs);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  context.mock.method(fs, "readdir", async (...args: Parameters<typeof fs.readdir>) => {
    if (args[0] === directory) { started.resolve(); await release.promise; }
    return readdir(...args);
  });
  let returned = false;
  const save = markConversationDoneAsActor(project.id, { sessionId, engine: "pi", done: true }).then(result => { returned = true; return result; });
  try {
    await started.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(returned, true, "the saved Done mark must not wait for cleanup I/O");
    assert.ok((await sessionDoneOverrides())[sessionId], "Done is persisted before the reply");
  } finally {
    release.resolve();
    await save;
    await cleanupDoneWorktrees(project);
  }
});

test("cleanup handles old done marks, keeps new empty worktrees, and is idempotent", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  const empty = await createProjectWorktree(project, { name: "not started" });
  await setSessionDone(sessionId, true);
  const results = await Promise.all([cleanupDoneWorktrees(project), cleanupDoneWorktrees(project)]);
  for (const result of results) assert.deepEqual(result.deletedWorktreeIds, [worktree.id]);
  await assert.rejects(access(worktree.path), { code: "ENOENT" });
  const { worktreeSessionPaths } = await import("../src/project-worktrees.js");
  assert.ok((await worktreeSessionPaths(project.id)).includes(worktree.path), "retired cwd remains discoverable for transcript history");
  await access(empty.path);
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
});

test("a peer removes what a retired worktree left behind without waiting out the grace period", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  await setSessionDone(sessionId, true);
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, [worktree.id]);
  // The delete reached this node file by file; its own provisioned files (an .env copy, a link) are what remain.
  await mkdir(worktree.path, { recursive: true });
  await writeFile(path.join(worktree.path, ".env"), "KEY=value\n");
  await cleanupDoneWorktrees(project);
  await assert.rejects(access(worktree.path), { code: "ENOENT" });
});

test("a retirement note that arrives before the deletes removes the folder although its metadata is still listed", async (context) => {
  const { project, worktree } = await fixture(context);
  const retired = path.join(projectWorktreeRoot(project.id), ".retired");
  await mkdir(retired, { recursive: true });
  await writeFile(path.join(retired, `${worktree.id}.json`), "[]\n");
  await cleanupDoneWorktrees(project);
  await sweepWorktrees();
  await assert.rejects(access(worktree.path), { code: "ENOENT" });
});

test("cleanup waits for running work, then retries after it ends", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  await setSessionDone(sessionId, true);
  holdEndedRun("pi", sessionId, false);
  try {
    assert.match((await cleanupDoneWorktrees(project)).retainedWorktrees[worktree.id], /still running/);
    await access(worktree.path);
  } finally { releaseEndedRun("pi", sessionId); }
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, [worktree.id]);
});

test("a switched logical conversation stays until its current segment stops", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  const conversationId = randomUUID();
  const switched = randomUUID();
  await ensureConversationRecord(project.id, "pi", sessionId, "fixture-node", undefined, { conversationId, segmentIndex: 0 });
  await ensureConversationRecord(project.id, "claude", switched, "fixture-node", undefined, { conversationId, segmentIndex: 1 });
  await setSessionDone(conversationId, true);
  holdEndedRun("claude", switched, false);
  try {
    assert.match((await cleanupDoneWorktrees(project)).retainedWorktrees[worktree.id], /still running/);
  } finally { releaseEndedRun("claude", switched); }
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, [worktree.id]);
});

test("reopened conversations and missing done marks keep the folder", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  await setSessionDone(sessionId, true);
  await setSessionDone(sessionId, false);
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
  await setSessionDone(sessionId, true);
  await markWorktreeConversation(project.id, worktree.id, "pi", randomUUID());
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
  await access(worktree.path);
});

test("Done cannot delete unmerged changes or an explicit pull request", async (context) => {
  const { project, worktree, sessionId } = await fixture(context, false);
  context.mock.method(globalThis, "fetch", async () => { throw new Error("cleanup must not contact GitHub"); });
  await recordWorktreePullRequest(project.id, worktree.id, { number: 12, url: "https://github.com/o/r/pull/12", branch: "joint-bob/finished", base: "main", baseCommit: "a".repeat(40) });
  await writeFile(path.join(worktree.path, "index.ts"), "export const value = 2;\n");
  await setSessionDone(sessionId, true);
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
  await access(worktree.path);
});

test("a damaged baseline blocks removing a finished worktree", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  await setSessionDone(sessionId, true);
  await rm(path.join(worktree.path, ".joint-bob-baseline"), { recursive: true, force: true });
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
  await access(worktree.path);
});

test("unverified worktrees without conversations survive the grace period", async (context) => {
  const { project } = await fixture(context);
  const clean = await createProjectWorktree(project, { name: "abandoned" });
  const edited = await createProjectWorktree(project, { name: "abandoned with edits" });
  await writeFile(path.join(edited.path, "index.ts"), "export const value = 2;\n");
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, [], "a new worktree stays");
  const now = Date.now();
  context.mock.method(Date, "now", () => now + 31 * 60_000);
  const result = await cleanupDoneWorktrees(project);
  assert.deepEqual(result.deletedWorktreeIds, []);
  await access(clean.path);
  await access(edited.path);
});

test("the periodic sweep retains unmerged edits and pull requests", async (context) => {
  const { project, worktree, sessionId } = await fixture(context, false);
  await writeFile(path.join(worktree.path, "index.ts"), "export const value = 2;\n");
  await recordWorktreePullRequest(project.id, worktree.id, { number: 7, url: "https://github.com/o/r/pull/7", branch: "joint-bob/open", base: "main", baseCommit: "a".repeat(40) });
  await setSessionDone(sessionId, true);
  assert.ok(!(await sweepWorktrees()).includes(worktree.id));
  await access(worktree.path);
});

test("automatic workspace cleanup is on by default", async () => {
  const { settingsDatabase } = await import("../src/settings-store.js");
  settingsDatabase().prepare("DELETE FROM node_settings WHERE key = 'workspaceCleanup'").run();
  const { workspaceCleanupEnabled } = await import("../src/server/workspace-cleanup.js");
  assert.equal(workspaceCleanupEnabled(), true);
});

test("age-based cleanup runs on every node unless switched off, and previews without writing a stash", async (context) => {
  const { project, worktree } = await fixture(context, false);
  const { settingsDatabase, save } = await import("../src/settings-store.js");
  save(settingsDatabase(), "workspaceCleanup", "false");
  context.after(() => settingsDatabase().prepare("DELETE FROM node_settings WHERE key = 'workspaceCleanup'").run());
  const empty = await createProjectWorktree(project, { name: "never started" });
  await writeFile(path.join(worktree.path, "index.ts"), "unmerged work\n");
  const now = Date.now();
  context.mock.method(Date, "now", () => now + 4 * 86_400_000);
  const { previewWorkspaceCleanup, runWorkspaceCleanup, workspaceCleanupHistory } = await import("../src/server/workspace-cleanup.js");
  assert.deepEqual(await runWorkspaceCleanup("scheduled"), []);
  assert.deepEqual((await cleanupDoneWorktrees(project)).deletedWorktreeIds, []);
  const planned = await previewWorkspaceCleanup([project]);
  assert.ok(planned.length >= 2);
  assert.ok(planned.every(row => row.status === 'kept' && row.detail.includes('sync unavailable')));
  assert.equal(workspaceCleanupHistory(new Set([project.id])).saved.length, 0);
  await access(worktree.path);
  const runs = await Promise.all([runWorkspaceCleanup("manual", [project]), runWorkspaceCleanup("manual", [project])]);
  assert.deepEqual(runs[0], runs[1]);
  assert.deepEqual(runs[0],planned);
  assert.equal(workspaceCleanupHistory(new Set([project.id])).saved.length, 0);
  const { worktreeSessionPaths } = await import("../src/project-worktrees.js");
  const paths = await worktreeSessionPaths(project.id);
  assert.ok(paths.includes(worktree.path));
  assert.ok(paths.includes(empty.path));
});

test("unresolved integration blocks scheduled cleanup", async (context) => {
  const { project, worktree } = await fixture(context);
  const { openNodeDatabase } = await import("../src/node-database.js");
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const db = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  db.prepare("INSERT INTO worktree_integrations(operation_id,project_id,worktree_id,receipt) VALUES (?,?,?,?)")
    .run(randomUUID(), project.id, worktree.id, JSON.stringify({ phase: "verifying" }));
  db.close();
  const now = Date.now();
  context.mock.method(Date, "now", () => now + 11 * 86_400_000);
  assert.equal((await checkWorkspace(project, worktree)).reason !== undefined, true);
});

test("recent transcript activity keeps an old worktree even with no file edits", async (context) => {
  const { project, worktree, sessionId } = await fixture(context, false);
  const now = Date.now();
  const recent = new Date(now + 10 * 86_400_000).toISOString();
  const folder = path.join(os.homedir(), ".pi", "agent", "sessions");
  await mkdir(folder, { recursive: true });
  const transcript = path.join(folder, `${sessionId}.jsonl`);
  await writeFile(transcript, [
    { type: "session", version: 3, id: sessionId, timestamp: recent, cwd: worktree.path },
    { type: "message", id: "recent", parentId: null, timestamp: recent, message: { role: "user", content: [{ type: "text", text: "Still working" }], timestamp: Date.parse(recent) } },
  ].map(record => JSON.stringify(record)).join("\n") + "\n");
  context.after(() => rm(transcript, { force: true }));
  context.mock.method(Date, "now", () => now + 11 * 86_400_000);
  assert.equal((await checkWorkspace(project, worktree)).reason !== undefined, true);
});

test("cleanup protects running work and recent file activity", async (context) => {
  const { project, worktree, sessionId } = await fixture(context, false);
  const now = Date.now();
  context.mock.method(Date, "now", () => now + 11 * 86_400_000);
  holdEndedRun("pi", sessionId, false);
  try { assert.equal((await checkWorkspace(project, worktree)).reason !== undefined, true); }
  finally { releaseEndedRun("pi", sessionId); }
  const recent = new Date(now + 10 * 86_400_000);
  await utimes(path.join(worktree.path, "index.ts"), recent, recent);
  assert.equal((await checkWorkspace(project, worktree)).reason, undefined, 'sync timestamps are not local use');
  const { useProjectWorktree } = await import('../src/project-worktrees.js');
  await useProjectWorktree(worktree);
  assert.equal((await checkWorkspace(project, worktree)).reason !== undefined, true);
});

test("a copy that cannot be compared is a reason to keep the workspace, not an error", async (context) => {
  const { project, worktree } = await fixture(context, false);
  const now = Date.now() + 11 * 24 * 60 * 60 * 1000;
  await writeFile(path.join(worktree.path, ".env"), "private");
  assert.equal((await checkWorkspace(project, worktree, now)).reason, "Workspace contains excluded files not verified as copies of project files");
  await rm(path.join(worktree.path, ".env"));
  await rm(path.join(worktree.path, TICKET_BASELINE_DIR), { recursive: true });
  assert.equal((await checkWorkspace(project, worktree, now)).reason, "Worktree baseline changed; its changes cannot be determined");
});

test("the periodic sweep keeps a worktree with an undone or running conversation", async (context) => {
  const { project, worktree, sessionId } = await fixture(context);
  assert.deepEqual(await sweepWorktrees(), [], "an undone conversation keeps it");
  await setSessionDone(sessionId, true);
  holdEndedRun("pi", sessionId, false);
  try { assert.deepEqual(await sweepWorktrees(), [], "running work keeps it"); }
  finally { releaseEndedRun("pi", sessionId); }
  await access(worktree.path);
  assert.deepEqual(await sweepWorktrees(), [worktree.id]);
});

/** Counts readdir calls inside Pi's transcript folder, which every listing of a project reads. */
async function countPiFolderReads(context: test.TestContext) {
  const { syncBuiltinESMExports } = await import("node:module");
  const nodeFs = (await import("node:fs")).default;
  const folder = path.join(os.homedir(), ".pi", "agent", "sessions");
  const original = nodeFs.promises.readdir;
  const count = { reads: 0 };
  nodeFs.promises.readdir = (async (...args: Parameters<typeof original>) => {
    if (path.resolve(String(args[0])).startsWith(folder)) count.reads += 1;
    return original(...args);
  }) as typeof original;
  syncBuiltinESMExports();
  context.after(() => { nodeFs.promises.readdir = original; syncBuiltinESMExports(); });
  return count;
}

// 2026-12-12: the hourly run listed and compared all 826 of the Mac's worktrees, 542 of them kept for recent activity.
test("a worktree used recently is kept without listing its folder or comparing its files", async (context) => {
  const { project, worktree } = await fixture(context, false);
  const now = Date.now();
  context.mock.method(Date, "now", () => now + 11 * 86_400_000);
  const { useProjectWorktree } = await import("../src/project-worktrees.js");
  await useProjectWorktree(worktree);
  // Comparing the files would now fail, and listing the folder would read Pi's transcripts.
  await rm(path.join(worktree.path, TICKET_BASELINE_DIR), { recursive: true });
  const count = await countPiFolderReads(context);
  assert.equal((await checkWorkspace(project, worktree)).reason, "Recent workspace activity");
  assert.equal(count.reads, 0);
});

// 2026-12-12: each cleanup check listed its worktree as a whole listing. It searched for every other conversation of the
// project and took a catalog scope, so after six worktrees the project's own lists were evicted and rebuilt.
test("a worktree's cleanup listing answers only for its members and leaves the project's lists in place", async (context) => {
  const { project, worktree, sessionId } = await fixture(context, false);
  const { listHarnessSessions } = await import("../src/harnesses.js");
  const folder = path.join(os.homedir(), ".pi", "agent", "sessions");
  await mkdir(folder, { recursive: true });
  const at = new Date().toISOString();
  const transcript = async (id: string, cwd: string) => {
    const file = path.join(folder, `${id}.jsonl`);
    await writeFile(file, [
      { type: "session", version: 3, id, timestamp: at, cwd },
      { type: "message", id: `${id}-1`, parentId: null, timestamp: at, message: { role: "user", content: [{ type: "text", text: "Hello" }], timestamp: Date.parse(at) } },
    ].map(record => JSON.stringify(record)).join("\n") + "\n");
    context.after(() => rm(file, { force: true }));
  };
  const other = randomUUID();
  await transcript(sessionId, worktree.path);
  await transcript(other, project.path);
  await ensureConversationRecord(project.id, "pi", other, "fixture-node");
  const members = new Set([`pi:${sessionId}`]);
  const narrowed = (cwd: string) => listHarnessSessions({ ...project, path: cwd, historyDays: 0, includeUnstarted: true }, [], [...members], 50, { usage: false, members });

  assert.ok((await listHarnessSessions(project)).some(session => session.id === other));
  assert.deepEqual((await narrowed(worktree.path)).map(session => session.id), [sessionId], "another conversation of the project is not looked for");
  for (let index = 0; index < 7; index += 1) {
    const cwd = path.join(path.dirname(worktree.path), `other-${index}`);
    await mkdir(cwd, { recursive: true });
    await narrowed(cwd);
  }
  const count = await countPiFolderReads(context);
  assert.ok((await listHarnessSessions(project)).some(session => session.id === other));
  assert.equal(count.reads, 0, "the project's list is still kept");
});
