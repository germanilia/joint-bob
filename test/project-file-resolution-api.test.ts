import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type ChildProcess } from "node:child_process";
import test from "node:test";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

function cookie(response: Response): string {
  const value = response.headers.get("set-cookie");
  if (!value) throw new Error("Expected session cookie");
  return value.split(";", 1)[0];
}

test("project file references resolve only within their project", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-file-resolution-"));
  const previousDataDir = process.env.PI_WEB_DATA_DIR;
  const previousUsername = process.env.MASTER_BOB_ADMIN_USERNAME;
  const previousPassword = process.env.MASTER_BOB_INITIAL_PASSWORD;
  const previousWorktreeRoot = process.env.JOINT_BOB_WORKTREE_ROOT;
  process.env.PI_WEB_DATA_DIR = root;
  process.env.JOINT_BOB_WORKTREE_ROOT = path.join(root, "worktrees");
  process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
  process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
  let appServer: import("node:http").Server | undefined;
  try {
    ({ server: appServer } = await import(new URL(`../src/server.ts?file-resolution=${Date.now()}`, import.meta.url).href));
    await new Promise<void>((resolve) => appServer?.listen(0, "127.0.0.1", resolve));
    const address = appServer.address();
    if (!address || typeof address === "string") throw new Error("App server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${baseUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "initial-password" }) });
    const auth = await login.json() as { csrfToken: string };
    const headers = { "Content-Type": "application/json", Cookie: cookie(login), "X-CSRF-Token": auth.csrfToken };
    await fetch(`${baseUrl}/api/auth/change-password`, { method: "POST", headers, body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }) });
    const projectPath = path.join(root, "project");
    const created = await fetch(`${baseUrl}/api/projects`, { method: "POST", headers, body: JSON.stringify({ name: "Files", path: projectPath }) });
    const project = (await created.json() as { project: { id: string } }).project;
    await mkdir(path.join(projectPath, "src"), { recursive: true });
    await writeFile(path.join(projectPath, "src", "config.ts"), "export const config = true;\n");

    const resolved = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=${encodeURIComponent("/old/checkout/src/config.ts")}`, { headers });
    const body = await resolved.json() as { path: string; viewUrl: string; downloadUrl: string; contentUrl: string };
    assert.equal(resolved.status, 200);
    assert.equal(body.path, "src/config.ts");
    for (const url of [body.viewUrl, body.downloadUrl, body.contentUrl]) assert.match(url, new RegExp(`^/api/projects/${project.id}/`));
    const content = await fetch(`${baseUrl}${body.contentUrl}`, { headers });
    assert.equal((await content.json() as { content: string }).content, "export const config = true;\n");

    // An agent's temporary folder removed while the search walks the project is skipped, not a server error.
    const realProject = await realpath(projectPath);
    const vanishing = path.join(realProject, "scratch", "dev-db-tools", "bin");
    await mkdir(vanishing, { recursive: true });
    // Git's store and installed dependencies are not searched for a bare name: on 2026-12-10 listing them ran a link past 30 s.
    await mkdir(path.join(realProject, ".git", "objects", "ab"), { recursive: true });
    await mkdir(path.join(realProject, "node_modules", "left-pad"), { recursive: true });
    await writeFile(path.join(realProject, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    const originalReaddir = fs.promises.readdir;
    let removedMidWalk = false;
    const read: string[] = [];
    fs.promises.readdir = (async (...args: Parameters<typeof originalReaddir>) => {
      read.push(String(args[0]));
      if (String(args[0]) === vanishing) { await rm(vanishing, { recursive: true }); removedMidWalk = true; }
      return originalReaddir(...args);
    }) as typeof fs.promises.readdir;
    syncBuiltinESMExports();
    try {
      const searched = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=${encodeURIComponent("/old/checkout/src/config.ts")}`, { headers });
      assert.equal(searched.status, 200);
      assert.equal((await searched.json() as { path: string }).path, "src/config.ts");
      assert.equal(removedMidWalk, true, "the search reached the folder after listing it");
      assert.deepEqual(read.filter((folder) => /[\\/](\.git|node_modules)([\\/]|$)/.test(folder)), [], "neither .git nor node_modules was read");
      // A link that names the dependency folder still finds the file in it.
      const dependency = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=${encodeURIComponent("/old/checkout/node_modules/left-pad/index.js")}`, { headers });
      assert.equal(dependency.status, 200);
      assert.equal((await dependency.json() as { path: string }).path, "node_modules/left-pad/index.js");
    } finally {
      fs.promises.readdir = originalReaddir;
      syncBuiltinESMExports();
    }

    // A search on a slow disk answers within its limit, as not found, instead of holding the link until the asking machine gives up.
    const slow = path.join(realProject, "deep");
    await mkdir(path.join(slow, "1", "2", "3", "4", "5", "6", "7", "8"), { recursive: true });
    fs.promises.readdir = (async (...args: Parameters<typeof originalReaddir>) => {
      if (String(args[0]).startsWith(slow)) await new Promise((resolve) => setTimeout(resolve, 1_500));
      return originalReaddir(...args);
    }) as typeof fs.promises.readdir;
    syncBuiltinESMExports();
    try {
      const started = Date.now();
      const limited = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=never-written.txt`, { headers });
      const waited = Date.now() - started;
      assert.equal(limited.status, 404);
      assert.match((await limited.json() as { error: string }).error, /stopped looking after 10 seconds/);
      assert.ok(waited >= 9_000 && waited < 13_000, `answered after ${waited} ms`);
    } finally {
      fs.promises.readdir = originalReaddir;
      syncBuiltinESMExports();
      await rm(slow, { recursive: true });
    }

    // An HTML file opens as its own page, sandboxed away from the app's origin; a
    // non-HTML file ignores the browser flag and keeps the rendered view.
    const reportHtml = "<!doctype html><script>document.title = 'ran'</script><h1>Report</h1>";
    await writeFile(path.join(projectPath, "report.html"), reportHtml);
    const report = await (await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=report.html`, { headers })).json() as { browserUrl: string };
    const page = await fetch(`${baseUrl}${report.browserUrl}`, { headers });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(page.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts /);
    assert.doesNotMatch(page.headers.get("content-security-policy") ?? "", /allow-same-origin/);
    assert.equal(await page.text(), reportHtml);
    const codeInBrowser = await fetch(`${baseUrl}/api/projects/${project.id}/file?path=src/config.ts&browser=1`, { headers });
    assert.match(codeInBrowser.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.match(await codeInBrowser.text(), /file-view\.js/);
    // The app itself is never framed; the old canvas pane URL no longer is.
    assert.equal((await fetch(`${baseUrl}/?canvasPane=1`, { headers })).headers.get("x-frame-options"), "DENY");
    assert.equal((await fetch(`${baseUrl}/`, { headers })).headers.get("x-frame-options"), "DENY");
    assert.equal((await fetch(`${baseUrl}/api/projects`, { headers })).headers.get("x-frame-options"), "DENY");

    await mkdir(path.join(projectPath, "a"), { recursive: true });
    await mkdir(path.join(projectPath, "b"), { recursive: true });
    await writeFile(path.join(projectPath, "a", "notes.txt"), "a\n");
    await writeFile(path.join(projectPath, "b", "notes.txt"), "b\n");
    const ambiguous = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=notes.txt`, { headers });
    assert.equal(ambiguous.status, 409);
    assert.match((await ambiguous.json() as { error: string }).error, /^File reference is ambiguous:/);

    const traversal = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=${encodeURIComponent("../notes.txt")}`, { headers });
    assert.equal(traversal.status, 403);
    assert.equal((await traversal.json() as { error: string }).error, "File is outside the project directory");

    const outside = path.join(root, "outside.txt");
    await writeFile(outside, "outside\n");
    await symlink(outside, path.join(projectPath, "escape.txt"));
    const escape = await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=escape.txt`, { headers });
    assert.equal(escape.status, 403);
    assert.equal((await escape.json() as { error: string }).error, "File is outside the project directory");

    // A conversation in a worktree keeps its attachments there, outside the project folder: they open by absolute path,
    // but only inside this project's own worktrees.
    const worktreeFolder = path.join(root, "worktrees", project.id, "c2ebc82a-29a7-49e3-824b-1e7a8d964c9e", ".joint-bob-attachments");
    await mkdir(worktreeFolder, { recursive: true });
    const attachment = path.join(worktreeFolder, "shot.txt");
    await writeFile(attachment, "shot\n");
    const inWorktree = await fetch(`${baseUrl}/api/projects/${project.id}/file?path=${encodeURIComponent(attachment)}`, { headers });
    assert.equal(inWorktree.status, 200);
    assert.match(await inWorktree.text(), /shot/);
    const otherProject = path.join(root, "worktrees", "someone-else", "c2ebc82a-29a7-49e3-824b-1e7a8d964c9e");
    await mkdir(otherProject, { recursive: true });
    await writeFile(path.join(otherProject, "secret.txt"), "secret\n");
    const foreign = await fetch(`${baseUrl}/api/projects/${project.id}/file?path=${encodeURIComponent(path.join(otherProject, "secret.txt"))}`, { headers });
    assert.equal(foreign.status, 404);
    // The transcript keeps the path of the machine that received the attachment; another machine opens its own synced copy.
    const elsewhere = (worktreePart: string) => `/Users/someone/JointBob/worktrees/${project.id}/${worktreePart}/.joint-bob-attachments/shot.txt`;
    const synced = await fetch(`${baseUrl}/api/projects/${project.id}/file?path=${encodeURIComponent(elsewhere("c2ebc82a-29a7-49e3-824b-1e7a8d964c9e"))}`, { headers });
    assert.equal(synced.status, 200);
    assert.match(await synced.text(), /shot/);
    const missingWorktree = await fetch(`${baseUrl}/api/projects/${project.id}/file?path=${encodeURIComponent(elsewhere("0b9e3c2a-0000-4000-8000-000000000000"))}`, { headers });
    assert.equal(missingWorktree.status, 404);

    // A conversation in a worktree names files relative to it: a file only the worktree has opens from there, by
    // name alone too. A worktree without the file, or one already removed after its run, falls back to the project.
    const worktreeId = "c2ebc82a-29a7-49e3-824b-1e7a8d964c9e";
    const worktree = path.join(root, "worktrees", project.id, worktreeId);
    await mkdir(path.join(worktree, "src"), { recursive: true });
    await mkdir(path.join(worktree, "tmp", "logs"), { recursive: true });
    await writeFile(path.join(worktree, "src", "detector.ts"), "export const detector = true;\n");
    await writeFile(path.join(worktree, "tmp", "logs", "run.log"), "ran\n");
    const resolveIn = (requested: string, inWorktree: string) => fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=${encodeURIComponent(requested)}&worktreeId=${encodeURIComponent(inWorktree)}`, { headers });
    assert.equal((await fetch(`${baseUrl}/api/projects/${project.id}/file-resolution?path=src/detector.ts`, { headers })).status, 404);
    const detector = await resolveIn("src/detector.ts", worktreeId);
    assert.equal(detector.status, 200);
    const detectorBody = await detector.json() as { path: string; contentUrl: string };
    assert.equal(detectorBody.path, await realpath(path.join(worktree, "src", "detector.ts")));
    assert.equal((await (await fetch(`${baseUrl}${detectorBody.contentUrl}`, { headers })).json() as { content: string }).content, "export const detector = true;\n");
    assert.equal((await (await resolveIn("run.log", worktreeId)).json() as { path: string }).path, await realpath(path.join(worktree, "tmp", "logs", "run.log")));
    assert.equal((await (await resolveIn("src/config.ts", worktreeId)).json() as { path: string }).path, "src/config.ts");
    assert.equal((await (await resolveIn("src/config.ts", "removed-after-its-run")).json() as { path: string }).path, "src/config.ts");
    assert.equal((await resolveIn("../notes.txt", worktreeId)).status, 403);
    assert.equal((await resolveIn("src/config.ts", "..")).status, 400);
  } finally {
    if (previousWorktreeRoot === undefined) delete process.env.JOINT_BOB_WORKTREE_ROOT; else process.env.JOINT_BOB_WORKTREE_ROOT = previousWorktreeRoot;
    if (appServer?.listening) await new Promise<void>((resolve) => appServer?.close(() => resolve()));
    if (previousDataDir === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previousDataDir;
    if (previousUsername === undefined) delete process.env.MASTER_BOB_ADMIN_USERNAME; else process.env.MASTER_BOB_ADMIN_USERNAME = previousUsername;
    if (previousPassword === undefined) delete process.env.MASTER_BOB_INITIAL_PASSWORD; else process.env.MASTER_BOB_INITIAL_PASSWORD = previousPassword;
    await rm(root, { recursive: true, force: true });
  }
});

test("a file on a machine that stopped answering resolves to a 503, not a 500", { timeout: 150_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-file-resolution-peer-"));
  const servers: ChildProcess[] = [];
  try {
    const environment = await seedDevEnvironment(root, 2);
    const [a, b] = environment.nodes;
    for (const node of environment.nodes) servers.push(await startDevNode(environment, node));
    await pairTwinNodes(environment);
    const project = a.projects[0];
    await writeFile(path.join(project.path, "held-by-a.txt"), "held by a\n");
    const session = await signIn(environment, b);
    const route = `/projects/${project.id}/file-resolution?path=held-by-a.txt&nodeId=${a.nodeId}`;
    const reached = await api<{ path: string }>(b, session, "GET", route);
    assert.equal(reached.status, 200, JSON.stringify(reached.body));
    assert.equal(reached.body.path, "held-by-a.txt");

    await stopDevNode(servers[0]);
    const away = await api<{ error: string }>(b, session, "GET", route);
    assert.equal(away.status, 503, JSON.stringify(away.body));
    assert.equal(away.body.error, "The machine holding this file did not answer; try again when it is back");
    // Opening the file itself (an image thumbnail, the viewer) is the same read through the same peer.
    const file = await api<{ error: string }>(b, session, "GET", `/projects/${project.id}/file?path=held-by-a.txt&nodeId=${a.nodeId}`);
    assert.equal(file.status, 503, JSON.stringify(file.body));
    assert.equal(file.body.error, "The machine holding this file did not answer; try again when it is back");
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
