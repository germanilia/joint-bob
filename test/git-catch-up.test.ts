import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { catchUpGitHead, fastForwardProjectGit, refreshCheckoutFiles } from "../src/git-catch-up.js";

const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...identity, ...args], { encoding: "utf8" }).trim();
}

function emptyCheckout(cwd: string): void {
  const gitDir = path.join(cwd, ".git");
  mkdirSync(path.join(gitDir, "objects"), { recursive: true });
  mkdirSync(path.join(gitDir, "refs"));
  writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
}

/** Two checkouts of one local origin. */
function cluster(t: test.TestContext): { origin: string; laptop: string; server: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "git-catch-up-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin");
  const laptop = path.join(root, "laptop");
  const server = path.join(root, "server");
  for (const cwd of [origin, laptop, server]) emptyCheckout(cwd);
  git(origin, "config", "core.bare", "true");
  git(laptop, "remote", "add", "origin", path.join(origin, ".git"));
  writeFileSync(path.join(laptop, "app.txt"), "v1\n");
  writeFileSync(path.join(laptop, "old.txt"), "old\n");
  git(laptop, "add", ".");
  git(laptop, "commit", "-q", "-m", "first");
  git(laptop, "push", "-q", "-u", "origin", "main");
  git(server, "remote", "add", "origin", path.join(origin, ".git"));
  git(server, "fetch", "-q", "origin");
  git(server, "merge", "-q", "--ff-only", "origin/main");
  git(server, "branch", "--set-upstream-to=origin/main");
  return { origin, laptop, server };
}

/** Laptop commits and pushes a change that edits, adds and deletes files. */
function pushChange(laptop: string): string {
  writeFileSync(path.join(laptop, "app.txt"), "v2\n");
  writeFileSync(path.join(laptop, "new.txt"), "new\n");
  rmSync(path.join(laptop, "old.txt"));
  git(laptop, "add", "-A");
  git(laptop, "commit", "-q", "-m", "second");
  git(laptop, "push", "-q", "origin", "main");
  return git(laptop, "rev-parse", "HEAD");
}

/** What file sync does: copy the working files, never `.git`. */
function syncFiles(from: string, to: string): void {
  for (const name of ["app.txt", "new.txt", "old.txt"]) rmSync(path.join(to, name), { force: true });
  cpSync(from, to, { recursive: true, filter: (source) => path.basename(source) !== ".git" });
}

test("a directory that is not a git repository is left alone", async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "git-catch-up-plain-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(await catchUpGitHead(directory, {}), "not-repository");
});

test("synced files move HEAD to the pushed commit without touching the files", async (t) => {
  const { laptop, server } = cluster(t);
  const pushed = pushChange(laptop);
  syncFiles(laptop, server);
  assert.notEqual(git(server, "status", "--porcelain"), "");

  assert.equal(await catchUpGitHead(server, {}), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  assert.equal(git(server, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "v2\n");
});

test("uncommitted edits synced from another node stay visible as edits after catching up", async (t) => {
  const { laptop, server } = cluster(t);
  const pushed = pushChange(laptop);
  writeFileSync(path.join(laptop, "notes.txt"), "work in progress\n");
  syncFiles(laptop, server);

  assert.equal(await catchUpGitHead(server, {}), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  assert.equal(git(server, "status", "--porcelain"), "?? notes.txt");
});

test("files nobody edited are brought up to the pushed commit when they have not arrived on this node", async (t) => {
  const { laptop, server } = cluster(t);
  const pushed = pushChange(laptop);

  assert.equal(await catchUpGitHead(server, {}), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  assert.equal(git(server, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "v2\n");
  assert.equal(readFileSync(path.join(server, "new.txt"), "utf8"), "new\n");
  assert.equal(existsSync(path.join(server, "old.txt")), false);
});

test("a real edit to a file the push changed leaves every file and HEAD untouched", async (t) => {
  const { laptop, server } = cluster(t);
  const before = git(server, "rev-parse", "HEAD");
  pushChange(laptop);
  writeFileSync(path.join(server, "app.txt"), "v1 plus my edit\n");

  assert.equal(await catchUpGitHead(server, {}), "files-not-synced");
  assert.equal(git(server, "rev-parse", "HEAD"), before);
  assert.equal(git(server, "status", "--porcelain"), "M app.txt", "no half-refreshed files show up as modified");
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "v1 plus my edit\n");
  assert.equal(existsSync(path.join(server, "new.txt")), false);
  assert.equal(existsSync(path.join(server, "old.txt")), true);
});

test("refreshCheckoutFiles names only the files with real edits and writes nothing", async (t) => {
  const { laptop, server } = cluster(t);
  const pushed = pushChange(laptop);
  git(server, "fetch", "-q");
  writeFileSync(path.join(server, "app.txt"), "my edit\n");

  assert.deepEqual(await refreshCheckoutFiles(server, {}, git(server, "rev-parse", "HEAD"), pushed), { written: 0, skipped: ["app.txt"] });
  assert.equal(existsSync(path.join(server, "new.txt")), false);
});

/** Laptop commits and pushes one more change on top of whatever it has. */
function pushThird(laptop: string): string {
  writeFileSync(path.join(laptop, "app.txt"), "v3\n");
  writeFileSync(path.join(laptop, "third.txt"), "third\n");
  git(laptop, "add", "app.txt", "third.txt");
  git(laptop, "commit", "-q", "-m", "third");
  git(laptop, "push", "-q", "origin", "main");
  return git(laptop, "rev-parse", "HEAD");
}

test("HEAD moves partway to the newest pushed commit the files hold when upstream is further ahead", async (t) => {
  const { laptop, server } = cluster(t);
  const second = pushChange(laptop);
  syncFiles(laptop, server);
  pushThird(laptop);

  assert.equal(await catchUpGitHead(server, {}), "moved-partway");
  assert.equal(git(server, "rev-parse", "HEAD"), second);
  assert.equal(git(server, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "v2\n");
});

test("a local edit on top of the pushed version does not hold HEAD back", async (t) => {
  const { laptop, server } = cluster(t);
  writeFileSync(path.join(laptop, "notes.txt"), "1\n2\n3\n");
  git(laptop, "add", "-A");
  git(laptop, "commit", "-q", "-m", "notes");
  git(laptop, "push", "-q", "origin", "main");
  git(server, "pull", "-q");
  writeFileSync(path.join(laptop, "notes.txt"), "1\n2\n3\nfour\n");
  const second = pushChange(laptop);
  // Uncommitted on the laptop, synced like every other file: one more line on the pushed notes.
  writeFileSync(path.join(laptop, "notes.txt"), "1\n2\n3\nfour\nfive\n");
  syncFiles(laptop, server);
  pushThird(laptop);

  assert.equal(await catchUpGitHead(server, {}), "moved-partway");
  assert.equal(git(server, "rev-parse", "HEAD"), second);
  assert.equal(git(server, "status", "--porcelain"), "M notes.txt");
});

test("HEAD stays put when a file is at a version upstream passed through and another has a real edit", async (t) => {
  const { laptop, server } = cluster(t);
  const before = git(server, "rev-parse", "HEAD");
  pushChange(laptop);
  syncFiles(laptop, server);
  writeFileSync(path.join(server, "app.txt"), "v1\n");
  writeFileSync(path.join(server, "old.txt"), "my edit\n");
  pushThird(laptop);

  assert.equal(await catchUpGitHead(server, {}), "files-not-synced");
  assert.equal(git(server, "rev-parse", "HEAD"), before);
});

test("a file still at HEAD's version is refreshed even after the commit after it was pushed", async (t) => {
  const { laptop, server } = cluster(t);
  pushChange(laptop);
  syncFiles(laptop, server);
  writeFileSync(path.join(server, "app.txt"), "v1\n");
  const third = pushThird(laptop);

  assert.equal(await catchUpGitHead(server, {}), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), third);
  assert.equal(git(server, "status", "--porcelain"), "");
});

test("HEAD stays put when this node has commits that are not on the remote and files differ", async (t) => {
  const { laptop, server } = cluster(t);
  pushChange(laptop);
  // Server has a local commit with different file content — not synced yet.
  writeFileSync(path.join(server, "app.txt"), "local version\n");
  git(server, "add", "-A");
  git(server, "commit", "-q", "-m", "local only");
  const local = git(server, "rev-parse", "HEAD");

  assert.equal(await catchUpGitHead(server, {}), "local-commits");
  assert.equal(git(server, "rev-parse", "HEAD"), local);
});

test("local commits are abandoned when files already match upstream", async (t) => {
  const { laptop, server } = cluster(t);
  // Server makes a local commit.
  writeFileSync(path.join(server, "app.txt"), "local version\n");
  git(server, "add", "-A");
  git(server, "commit", "-q", "-m", "local only");
  // Laptop pushes a different change and file sync delivers the files.
  const pushed = pushChange(laptop);
  syncFiles(laptop, server);

  assert.equal(await catchUpGitHead(server, {}), "reconciled");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  assert.equal(git(server, "status", "--porcelain"), "");
  // The abandoned commit is logged.
  const log = readFileSync(path.join(server, ".git", "joint-bob-abandoned-commits.log"), "utf8");
  assert.match(log, /local only/);
});

test("staged changes are never unstaged", async (t) => {
  const { laptop, server } = cluster(t);
  const before = git(server, "rev-parse", "HEAD");
  pushChange(laptop);
  syncFiles(laptop, server);
  git(server, "add", "app.txt");

  assert.equal(await catchUpGitHead(server, {}), "staged-changes");
  assert.equal(git(server, "rev-parse", "HEAD"), before);
  assert.equal(git(server, "diff", "--cached", "--name-only"), "app.txt");
  assert.deepEqual(await refreshCheckoutFiles(server, {}, before, git(server, "rev-parse", "origin/main")), { written: 0, skipped: [] }, "nothing is written while changes are staged");
});

test("a node already at the remote commit reports current", async (t) => {
  const { server } = cluster(t);
  assert.equal(await catchUpGitHead(server, {}), "current");
});

test("a branch without an upstream is left alone", async (t) => {
  const { server } = cluster(t);
  git(server, "checkout", "-q", "--detach");
  assert.equal(await catchUpGitHead(server, {}), "no-upstream");
});

test("background sync updates an idle main checkout and preserves unrelated local edits", async (t) => {
  const { laptop, server } = cluster(t);
  const pushed = pushChange(laptop);
  writeFileSync(path.join(server, "notes.txt"), "local notes\n");
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  assert.equal(git(server, "status", "--porcelain"), "?? notes.txt");
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "v2\n");
});

test("background sync defers when work starts during fetch", async (t) => {
  const { laptop, server } = cluster(t);
  const before = git(server, "rev-parse", "HEAD");
  const pushed = pushChange(laptop);
  assert.equal(await fastForwardProjectGit(server, {}, () => false), "busy");
  assert.equal(git(server, "rev-parse", "origin/main"), pushed);
  assert.equal(git(server, "rev-parse", "HEAD"), before);
});

test("background sync leaves conflicting files and local commits in place", async (t) => {
  const { laptop, server } = cluster(t);
  pushChange(laptop);
  const before = git(server, "rev-parse", "HEAD");
  writeFileSync(path.join(server, "app.txt"), "my edit\n");
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "files-not-synced");
  assert.equal(git(server, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(path.join(server, "app.txt"), "utf8"), "my edit\n");
  git(server, "add", "app.txt");
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "staged-changes");
  git(server, "commit", "-q", "-m", "local");
  const local = git(server, "rev-parse", "HEAD");
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "local-commits");
  assert.equal(git(server, "rev-parse", "HEAD"), local);
});

test("background sync uses origin/main without branch tracking and skips a repository without a remote", async (t) => {
  const { laptop, server } = cluster(t);
  git(server, "config", "--unset", "branch.main.merge");
  const pushed = pushChange(laptop);
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "moved");
  assert.equal(git(server, "rev-parse", "HEAD"), pushed);
  git(server, "remote", "remove", "origin");
  assert.equal(await fastForwardProjectGit(server, {}, () => true), "no-upstream");
});
