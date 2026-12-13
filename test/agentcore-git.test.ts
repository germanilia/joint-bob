// Git is the prerequisite of an AgentCore run: the remote must be reachable over https, and the microVM's worktree becomes a clone that can push.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ATTACH_GIT_SCRIPT, httpsRemote, projectOrigin } from "../src/agentcore/git.js";

const IMAGE = process.env.AGENTCORE_TEST_IMAGE || "joint-bob-agentcore-executor:dev";
const hasImage = (() => { try { execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }); return true; } catch { return false; } })();
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim();

/** A bare "origin" and a project checkout of it whose files are the base commit. */
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-git-"));
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const project = path.join(root, "project");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  git(project, "remote", "add", "origin", origin);
  writeFileSync(path.join(project, "README.md"), "base\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "base");
  git(project, "push", "-q", "origin", "main");
  return { root, origin, project, base: git(project, "rev-parse", "HEAD") };
}

test("a remote reaches the microVM over https, and a project without one is refused", async () => {
  assert.equal(httpsRemote("git@github.com:owner/repo.git"), "https://github.com/owner/repo.git");
  assert.equal(httpsRemote("ssh://git@github.com/owner/repo.git"), "https://github.com/owner/repo.git");
  assert.equal(httpsRemote("https://github.com/owner/repo.git"), "https://github.com/owner/repo.git");
  const { root, project } = fixture();
  try {
    await assert.rejects(projectOrigin(project), /https/);
    git(project, "remote", "set-url", "origin", "git@github.com:owner/repo.git");
    assert.equal(await projectOrigin(project), "https://github.com/owner/repo.git");
    const bare = path.join(root, "no-remote");
    mkdirSync(bare);
    git(bare, "init", "-q");
    await assert.rejects(projectOrigin(bare), /origin remote/);
    await assert.rejects(projectOrigin(path.join(root, "missing")), /origin remote/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the attach script turns a worktree's files into a clone at the base commit that sees changes and pushes", () => {
  const { root, origin, project, base } = fixture();
  try {
    const worktree = path.join(root, "worktree");
    mkdirSync(worktree);
    writeFileSync(path.join(worktree, "README.md"), "base\n");
    execFileSync("sh", ["-c", ATTACH_GIT_SCRIPT], { cwd: worktree, env: { PATH: process.env.PATH!, JB_GIT_REMOTE: origin, JB_GIT_BASE: base } });
    assert.equal(git(worktree, "status", "--porcelain"), "", "the files are the base commit, so nothing differs");
    writeFileSync(path.join(worktree, "README.md"), "changed\n");
    assert.match(git(worktree, "status", "--porcelain"), /M README\.md/);
    git(worktree, "commit", "-qam", "agent change");
    git(worktree, "push", "-q", "origin", "HEAD:refs/heads/agent-result");
    assert.equal(git(project, "ls-remote", "origin", "agent-result").split("\t")[1], "refs/heads/agent-result");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function freePort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

test("in a real microVM image the run clones the project at its base, and what the agent commits reaches the remote", { skip: !hasImage && "Docker or the executor image is not available", timeout: 600_000 }, async () => {
  const { withAgentcoreRun, spawnRemote, attachGit } = await import("../src/agentcore/runs.js");
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const { root, origin, base } = fixture();
  const daemonPort = await freePort(), hostPort = await freePort();
  // The image reaches the host's git over the git protocol; receive-pack is enabled so the microVM can push.
  const daemon = spawn("git", ["daemon", "--reuseaddr", `--port=${daemonPort}`, "--listen=0.0.0.0", `--base-path=${root}`, "--export-all", "--enable=receive-pack", root], { stdio: "ignore" });
  const container = execFileSync("docker", ["run", "-d", "--rm", "-p", `127.0.0.1:${hostPort}:8080`, IMAGE]).toString().trim();
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ url: `ws://127.0.0.1:${hostPort}/ws` }));
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await fetch(`http://127.0.0.1:${hostPort}/ping`).then((response) => response.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const worktree = path.join(root, "worktrees", "run");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(path.join(worktree, "README.md"), "base\n");
    await withAgentcoreRun({ runId: crypto.randomUUID(), cwd: worktree }, async (run) => {
      run.bind("project", "session");
      await attachGit(run, worktree, { remote: `git://host.docker.internal:${daemonPort}/origin.git`, base }, {});
      const child = spawnRemote(run, "sh", ["-c", "echo agent >> README.md && git commit -qam 'from the microVM' && git push -q origin HEAD:refs/heads/agent-result && git status --short && git log --oneline | wc -l"], { cwd: worktree }, { harness: "setup" });
      let out = "", err = "";
      child.stdout.on("data", (data) => { out += data; });
      child.stderr.on("data", (data) => { err += data; });
      const [code] = await once(child, "close") as [number | null];
      assert.equal(code, 0, err);
      assert.equal(out.trim(), "2", "the base commit plus the agent commit, nothing else");
    });
    assert.equal(git(root, "--git-dir", origin, "log", "-1", "--format=%s", "refs/heads/agent-result"), "from the microVM");
    assert.equal(readFileSync(path.join(worktree, "README.md"), "utf8"), "base\nagent\n", "the worktree files come back");
    assert.equal(existsSync(path.join(worktree, ".git")), false, "the clone .git never comes back");
  } finally {
    daemon.kill();
    try { execFileSync("docker", ["rm", "-f", container], { stdio: "ignore" }); } catch { /* gone */ }
    rmSync(root, { recursive: true, force: true });
  }
});
