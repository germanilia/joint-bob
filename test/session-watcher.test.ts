import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeProjectDir } from "../src/harnesses/claude/paths.js";
import type { ProjectRecord } from "../src/types.js";
import { SessionWatcher } from "../src/watcher.js";

function project(id: string, projectPath: string): ProjectRecord {
  return {
    id,
    name: id,
    path: projectPath,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function waitForCallbacks(callbacks: Map<string, string[]>, expectedFiles: string[], expectedProjects = 2): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      clearInterval(interval);
      reject(new Error("timed out waiting for session notification"));
    }, 4_000);
    const interval = setInterval(() => {
      if (callbacks.size === expectedProjects && [...callbacks.values()].every((files) => JSON.stringify(files) === JSON.stringify(expectedFiles))) {
        clearTimeout(timeout);
        clearInterval(interval);
        resolve();
      }
    }, 10);
  });
}

function waitForCallback(callbacks: Map<string, string[]>, projectId: string, expectedPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      clearInterval(interval);
      reject(new Error("timed out waiting for project session notification"));
    }, 4_000);
    const interval = setInterval(() => {
      if (callbacks.get(projectId)?.[0] === expectedPath) {
        clearTimeout(timeout);
        clearInterval(interval);
        resolve();
      }
    }, 10);
  });
}

/** A watch that covers a folder and everything under it: the system's recursive one, or on Linux
    the watch of a folder itself, which tree-watch.ts opens with a listener and no options. */
function opensTree(args: Parameters<typeof fs.watch>): boolean {
  if (typeof args[1] === "object" && args[1] !== null && "recursive" in args[1] && args[1].recursive) return true;
  return process.platform === "linux" && typeof args[1] === "function";
}

test("projects share one recursive watcher and removing a subscriber keeps it alive", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-shared-"));
  const previousHome = process.env.HOME;
  const root = path.join(home, ".pi/agent/sessions");
  const opened: string[] = [];
  const handles: fs.FSWatcher[] = [];
  const originalWatch = fs.watch;
  const watchMock = t.mock.method(fs, "watch", (...args: Parameters<typeof fs.watch>) => {
    const handle = originalWatch(...args);
    if (opensTree(args)) {
      opened.push(String(args[0]));
      if (String(args[0]) === root) handles.push(handle);
    }
    return handle;
  });
  syncBuiltinESMExports();
  const callbacks = new Map<string, string[]>();
  const watcher = new SessionWatcher((id, files) => callbacks.set(id, files));
  try {
    process.env.HOME = home;
    await mkdir(root, { recursive: true });
    for (const id of ["a", "b", "c"]) watcher.ensureProject(project(id, path.join(home, id)));
    assert.equal(opened.filter(dir => dir === root).length, 1, "shared transcript root must be watched only once");
    await waitForCallbacks(callbacks, [], 3);
    watcher.removeProject("a");
    callbacks.clear();
    const transcript = path.join(root, "new.jsonl");
    await writeFile(transcript, `${JSON.stringify({ type: "session", cwd: path.join(home, "b") })}\n`);
    await waitForCallback(callbacks, "b", transcript);
    assert.equal(callbacks.has("a"), false);
    handles[0]!.emit("error", Object.assign(new Error("root removed"), { code: "ENOENT" }));
    for (const id of ["b", "c"]) watcher.ensureProject(project(id, path.join(home, id)));
    assert.equal(handles.length, 2, "watcher failure must release all subscribers so one shared watch can reopen");
    watcher.removeProject("b");
    watcher.removeProject("c");
    watcher.ensureProject(project("d", path.join(home, "d")));
    assert.equal(opened.filter(dir => dir === root).length, 3, "last subscriber removal must release the root");
  } finally {
    watcher.close();
    watchMock.mock.restore();
    syncBuiltinESMExports();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

// Linux has no recursive watch, so Node holds one inotify watch per transcript. When the
// user's quota ran out the watcher failed whenever a file appeared, and reopening it every
// 15 s rescanned every project and made every open page reload its lists.
test("a watcher that keeps failing is reopened less and less often", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-backoff-"));
  const previousHome = process.env.HOME;
  const root = path.join(home, ".pi/agent/sessions");
  const handles: fs.FSWatcher[] = [];
  const originalWatch = fs.watch;
  const watchMock = t.mock.method(fs, "watch", (...args: Parameters<typeof fs.watch>) => {
    const handle = originalWatch(...args);
    if (String(args[0]) === root && opensTree(args)) handles.push(handle);
    return handle;
  });
  syncBuiltinESMExports();
  const errors = t.mock.method(console, "error", () => undefined);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const watcher = new SessionWatcher(() => undefined);
  const subject = project("a", path.join(home, "a"));
  const fail = (): void => { handles.at(-1)!.emit("error", Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" })); };
  try {
    process.env.HOME = home;
    await mkdir(root, { recursive: true });
    watcher.ensureProject(subject);
    assert.equal(handles.length, 1);

    fail();
    watcher.ensureProject(subject);
    assert.equal(handles.length, 1, "a failed directory is not reopened at once");
    t.mock.timers.tick(15_001);
    watcher.ensureProject(subject);
    assert.equal(handles.length, 2, "the first retry comes after one rescan interval");

    fail();
    t.mock.timers.tick(15_001);
    watcher.ensureProject(subject);
    assert.equal(handles.length, 2, "a second failure in a row waits longer");
    t.mock.timers.tick(15_001);
    watcher.ensureProject(subject);
    assert.equal(handles.length, 3);

    for (let failure = 0; failure < 8; failure++) {
      fail();
      t.mock.timers.tick(10 * 60_000 + 1);
      watcher.ensureProject(subject);
    }
    assert.equal(handles.length, 11, "however often it fails, a directory is retried within ten minutes");
    assert.equal(errors.mock.callCount(), 10, "each failure is reported once");
    assert.match(String(errors.mock.calls[0].arguments[0]), /out of inotify watches \(raise fs\.inotify\.max_user_watches\)/);

    // A watcher that ran for a long while before failing starts over at the short wait.
    t.mock.timers.tick(10 * 60_000 + 1);
    fail();
    t.mock.timers.tick(15_001);
    watcher.ensureProject(subject);
    assert.equal(handles.length, 12);
  } finally {
    watcher.close();
    watchMock.mock.restore();
    syncBuiltinESMExports();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("shared flat Pi session watcher does not keep the process alive", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-exit-"));

  try {
    await mkdir(path.join(home, ".pi/agent/sessions"), { recursive: true });
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        'const { SessionWatcher } = await import("./src/watcher.ts"); new SessionWatcher(() => undefined);',
      ],
      { cwd: process.cwd(), env: { ...process.env, HOME: home }, stdio: "ignore" },
    );
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("child process did not exit after constructing SessionWatcher"));
      }, 30_000);
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        resolve(code);
      });
    });

    assert.equal(exitCode, 0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("registering a newly created session root requests one full refresh", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-missing-"));
  const previousHome = process.env.HOME;
  const flatRoot = path.join(home, ".pi/agent/sessions");
  let watcher: import("../src/watcher.js").SessionWatcher | undefined;

  try {
    process.env.HOME = home;
    const { SessionWatcher } = await import(`../src/watcher.ts?missing=${Date.now()}`);
    const callbacks = new Map<string, string[]>();
    let callbackCount = 0;
    watcher = new SessionWatcher((projectId, changedFiles) => {
      callbackCount += 1;
      callbacks.set(projectId, changedFiles);
    });
    watcher.ensureProject(project("missing", path.join(home, "project")));

    await mkdir(flatRoot, { recursive: true });
    await writeFile(path.join(flatRoot, "existing.jsonl"), "{\"type\":\"session\"}\n");
    watcher.ensureProject(project("missing", path.join(home, "project")));
    await writeFile(path.join(flatRoot, "coalesced.jsonl"), "{\"type\":\"session\"}\n");

    await waitForCallbacks(callbacks, [], 1);
    assert.equal(callbackCount, 1);
  } finally {
    watcher?.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Claude root watcher observes the first transcript in a new project directory", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-claude-first-"));
  const previousHome = process.env.HOME;
  const projectsRoot = path.join(home, ".claude/projects");
  const projectPath = path.join(home, "project");
  let watcher: SessionWatcher | undefined;

  try {
    process.env.HOME = home;
    await mkdir(projectsRoot, { recursive: true });
    const callbacks = new Map<string, string[]>();
    watcher = new SessionWatcher((projectId, changedFiles) => callbacks.set(projectId, changedFiles));
    watcher.ensureProject(project("claude-first", projectPath));

    await waitForCallbacks(callbacks, [], 1);
    callbacks.clear();

    const transcriptDir = claudeProjectDir(projectPath, projectsRoot);
    await mkdir(transcriptDir, { recursive: true });
    const transcript = path.join(transcriptDir, "first.jsonl");
    await writeFile(transcript, `${JSON.stringify({ type: "user", cwd: projectPath })}\n`);

    await waitForCallback(callbacks, "claude-first", transcript);
    assert.deepEqual(callbacks.get("claude-first"), [transcript]);
  } finally {
    watcher?.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

// Every project watches the shared Claude root. Without this, each write of one running
// conversation refreshed every project and made every open page rescan them all.
test("a Claude transcript write is announced only to the project whose folder holds it", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-claude-owner-"));
  const previousHome = process.env.HOME;
  const projectsRoot = path.join(home, ".claude/projects");
  let watcher: SessionWatcher | undefined;

  try {
    process.env.HOME = home;
    await mkdir(projectsRoot, { recursive: true });
    const callbacks = new Map<string, string[]>();
    watcher = new SessionWatcher((projectId, changedFiles) => callbacks.set(projectId, changedFiles));
    const mine = path.join(home, "work", "mine");
    watcher.ensureProject(project("mine", mine));
    watcher.ensureProject(project("other", path.join(home, "elsewhere", "other")));
    await waitForCallbacks(callbacks, [], 2);
    callbacks.clear();

    const transcriptDir = claudeProjectDir(mine, projectsRoot);
    await mkdir(path.join(transcriptDir, "abc", "subagents"), { recursive: true });
    const transcript = path.join(transcriptDir, "abc.jsonl");
    await writeFile(transcript, `${JSON.stringify({ type: "user", cwd: mine })}\n`);
    await waitForCallback(callbacks, "mine", transcript);
    const subagent = path.join(transcriptDir, "abc", "subagents", "agent-1.jsonl");
    callbacks.clear();
    await writeFile(subagent, `${JSON.stringify({ type: "user", cwd: mine })}\n`);
    await waitForCallback(callbacks, "mine", subagent);
    // Past the debounce, so a notice for the other project would have arrived by now.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(callbacks.has("other"), false, "a project is not told about another project's conversation");
  } finally {
    watcher?.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

// A running conversation writes its transcript every few seconds, and each refresh rebuilt the
// project's conversation list for every open page (2026-11-22). Growth of a transcript already
// announced, by a turn that announces its own end, waits out the interval. A new conversation's
// transcript, and one written from outside (where the watcher notices the turn ended), refresh at once.
test("a live turn's growing transcript refreshes its project at most once per interval, others at once", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-claude-growth-"));
  const previousHome = process.env.HOME;
  const projectsRoot = path.join(home, ".claude/projects");
  const projectPath = path.join(home, "project");
  let watcher: SessionWatcher | undefined;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    process.env.HOME = home;
    await mkdir(projectsRoot, { recursive: true });
    const refreshes: Array<{ at: number; files: string[] }> = [];
    const live = new Set<string>();
    watcher = new SessionWatcher((_projectId, files) => refreshes.push({ at: Date.now(), files }), { knownRefreshMs: 4_000, announcesItsEnd: (file) => live.has(file) });
    watcher.ensureProject(project("growth", projectPath));
    const until = async (count: number, ms: number) => { const end = Date.now() + ms; while (refreshes.length < count && Date.now() < end) await sleep(20); return refreshes.length >= count; };
    assert.ok(await until(1, 4_000), "registering the project refreshes it once");

    const transcriptDir = claudeProjectDir(projectPath, projectsRoot);
    await mkdir(transcriptDir, { recursive: true });
    const first = path.join(transcriptDir, "first.jsonl");
    const line = `${JSON.stringify({ type: "user", cwd: projectPath })}\n`;
    await writeFile(first, line);
    assert.ok(await until(2, 3_000), "a new transcript is announced after the debounce");
    assert.deepEqual(refreshes[1].files, [first]);
    const announcedAt = refreshes[1].at;
    live.add(first);

    // A live turn's growth inside the interval is held back.
    for (let i = 0; i < 3; i++) { await sleep(300); fs.appendFileSync(first, line); }
    await sleep(Math.max(0, announcedAt + 2_500 - Date.now()));
    assert.equal(refreshes.length, 2, "a growing transcript does not refresh its project inside the interval");

    // ...and arrives once, when the interval is over.
    assert.ok(await until(3, 4_000), "the growth is announced once the interval is over");
    assert.ok(refreshes[2].at - announcedAt >= 3_900, `held for the interval (${refreshes[2].at - announcedAt} ms)`);
    assert.deepEqual(refreshes[2].files, [first]);
    await sleep(1_000);
    assert.equal(refreshes.length, 3, "held writes are announced together");

    // A new conversation's transcript inside a fresh interval is not held back.
    fs.appendFileSync(first, line);
    await sleep(200);
    const second = path.join(transcriptDir, "second.jsonl");
    const before = Date.now();
    await writeFile(second, line);
    assert.ok(await until(4, 3_000), "a new transcript is announced at once, even inside the interval");
    assert.ok(refreshes[3].at - before < 2_500);
    assert.deepEqual([...refreshes[3].files].sort(), [first, second].sort());

    // Once the turn is no longer running here, a write is announced at once: it may be the turn's end.
    live.delete(first);
    const external = Date.now();
    fs.appendFileSync(first, line);
    assert.ok(await until(5, 3_000), "a transcript no live turn here writes is announced after the debounce");
    assert.ok(refreshes[4].at - external < 2_500, `not held for the interval (${refreshes[4].at - external} ms)`);
    assert.deepEqual(refreshes[4].files, [first]);
  } finally {
    watcher?.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("shared flat Pi session watcher notifies only the transcript project", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-"));
  const previousHome = process.env.HOME;
  const flatRoot = path.join(home, ".pi/agent/sessions");
  let watcher: import("../src/watcher.js").SessionWatcher | undefined;

  try {
    process.env.HOME = home;
    await mkdir(flatRoot, { recursive: true });
    const { SessionWatcher } = await import(`../src/watcher.ts?test=${Date.now()}`);
    const callbacks = new Map<string, string[]>();
    let callbackCount = 0;
    watcher = new SessionWatcher((projectId, changedFiles) => {
      callbackCount += 1;
      callbacks.set(projectId, changedFiles);
    });
    watcher.ensureProject(project("a", path.join(home, "project-a")));
    watcher.ensureProject(project("b", path.join(home, "project-b")));

    await waitForCallbacks(callbacks, []);
    callbacks.clear();
    callbackCount = 0;

    const transcript = path.join(flatRoot, "flat-session.jsonl");
    // Reproduce the create event arriving before the session header is written.
    await writeFile(transcript, "");
    await new Promise(resolve => setTimeout(resolve, 150));
    await writeFile(transcript, `${JSON.stringify({ type: "session", cwd: path.join(home, "project-a") })}\n`);
    await waitForCallback(callbacks, "a", transcript);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.deepEqual(callbacks.get("a"), [transcript]);
    assert.equal(callbacks.has("b"), false, "unrelated projects do not reparse the transcript");

    await writeFile(path.join(flatRoot, "ignored.txt"), "ignored\n");
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(callbackCount, 1);
  } finally {
    watcher?.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

// 2026-12-12: every listing of a project with many worktrees worked out about 1,400 transcript folders and looked at
// each absent one on the main thread, 1.2 s of every 30 s on the Mac. A repeat listing looks at their parent folders
// only, and a folder created since is still watched by the next listing.
// On macOS closing a recursive watch blocks the main thread while the system rebuilds its event stream
// (5.5 s on the Mac on 2026-12-12, once per removed worktree). The transcript root already covers every
// worktree's folder, so none is watched alone and a worktree going away closes nothing.
test("a project's worktree folders are covered by the transcript root watch, never watched or closed alone", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "session-watcher-nested-"));
  const previousHome = process.env.HOME;
  const projectsRoot = path.join(home, ".claude/projects");
  const opened: string[] = [];
  let closed = 0;
  const originalWatch = fs.watch;
  const watchMock = t.mock.method(fs, "watch", (...args: Parameters<typeof fs.watch>) => {
    const handle = originalWatch(...args);
    if (opensTree(args)) {
      opened.push(String(args[0]));
      const close = handle.close.bind(handle);
      handle.close = () => { closed += 1; close(); };
    }
    return handle;
  });
  syncBuiltinESMExports();
  const callbacks = new Map<string, string[]>();
  const watcher = new SessionWatcher((id, files) => callbacks.set(id, files));
  try {
    process.env.HOME = home;
    const worktrees = Array.from({ length: 40 }, (_, i) => path.join(home, "worktrees", `wt-${i}`));
    for (const cwd of worktrees.slice(0, 5)) await mkdir(claudeProjectDir(cwd, projectsRoot), { recursive: true });
    const subject = { ...project("many", path.join(home, "project")), locations: worktrees.map((cwd) => ({ path: cwd })) } as unknown as ProjectRecord;
    watcher.ensureProject(subject);
    const rootWatches = process.platform === "linux" ? opened.filter((dir) => dir === projectsRoot).length : opened.length;
    assert.equal(rootWatches, 1, `only the transcript root is watched (${opened.join(", ")})`);
    const openedBefore = opened.length;

    // Worktrees removed: their folders were never watched alone, so nothing closes.
    watcher.ensureProject({ ...subject, locations: worktrees.slice(10).map((cwd) => ({ path: cwd })) } as unknown as ProjectRecord);
    assert.equal(closed, 0, "removing worktrees closes no watch");
    assert.equal(opened.length, openedBefore, "and opens none");

    await waitForCallbacks(callbacks, [], 1);
    callbacks.clear();
    const created = claudeProjectDir(worktrees[23], projectsRoot);
    await mkdir(created, { recursive: true });
    const transcript = path.join(created, "fresh.jsonl");
    await writeFile(transcript, `${JSON.stringify({ type: "user", cwd: worktrees[23] })}\n`);
    await waitForCallback(callbacks, "many", transcript);
  } finally {
    watcher.close();
    watchMock.mock.restore();
    syncBuiltinESMExports();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
