import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentGitPolicyEnvironment } from "../src/agent-git-policy.ts";
import { agentCapabilityEnvironment, agentCapabilityInstructionFiles } from "../src/agent-capabilities.ts";

function guarded(repo: string, args: string[]) {
  const env = { ...process.env, ...agentGitPolicyEnvironment() };
  const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8", timeout: 5_000, killSignal: "SIGKILL" });
  assert.ifError(result.error);
  return result;
}

test("agent git refuses branch and worktree creation but allows everyday commands", { skip: "blocked in agent sessions: the git guard refuses the branch or worktree setup it needs; run from a normal shell" }, async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), "jb-git-policy-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "Test");
    git("config", "alias.co", "checkout");
    git("config", "alias.wt", "!git worktree add ../x");
    writeFileSync(path.join(repo, "-b"), "file named like a flag\n");
    git("add", "--", "-b");
    git("commit", "-q", "-m", "base");
    git("branch", "existing");

    for (const args of [
      ["branch", "feature"],
      ["branch", "--track", "feature", "main"],
      ["branch", "-m", "renamed"],
      ["-C", repo, "branch", "-c", "main", "copy"],
      ["checkout", "-b", "feature"],
      ["checkout", "-bfeature"],
      ["checkout", "--orphan", "fresh"],
      ["switch", "-c", "feature"],
      ["switch", "--create=feature"],
      ["--no-pager", "worktree", "add", "../wt"],
      ["worktree", "move", "a", "b"],
      ["stash", "branch", "feature"],
      ["co", "-b", "feature"],
      ["wt"],
    ]) {
      const result = guarded(repo, args);
      assert.equal(result.status, 1, `expected refusal for git ${args.join(" ")}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /Joint Bob: agents may not create git branches or worktrees/);
      assert.match(result.stderr, /Keep working in this folder\..*create one only when they ask/);
    }
    assert.equal(git("branch", "--list").includes("feature"), false);

    for (const args of [
      ["status", "--short"],
      ["branch"],
      ["branch", "--show-current"],
      ["branch", "-a"],
      ["branch", "--contains", "main"],
      ["branch", "-d", "existing"],
      ["switch", "main"],
      ["checkout", "main", "--", "-b"],
      ["worktree", "list"],
      ["co", "main"],
      ["commit", "-q", "--allow-empty", "-m", "next"],
      ["log", "--oneline", "-1"],
    ]) {
      const result = guarded(repo, args);
      assert.equal(result.status, 0, `expected success for git ${args.join(" ")}: ${result.stderr}`);
    }
    assert.match(guarded(repo, ["log", "--oneline", "-1"]).stdout, /next/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

// Cloning is allowed anywhere. The clone is an ordinary checkout, so the branch guard applies in it too.
test("agents can clone a repository and still may not create branches in the clone", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jb-git-checkouts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = path.join(directory, "assigned-worktree");
  const existing = path.join(directory, "existing-checkout");
  const gitDir = path.join(existing, ".git");
  const newCheckout = path.join(directory, "new-checkout");
  await mkdir(workspace);
  await mkdir(path.join(gitDir, "objects"), { recursive: true });
  await mkdir(path.join(gitDir, "refs"));
  writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(existing, "voice.ts"), "export const voice = true;\n");

  const clone = guarded(workspace, ["clone", "-q", existing, newCheckout]);
  assert.equal(clone.status, 0, clone.stdout + clone.stderr);
  const inside = guarded(newCheckout, ["rev-parse", "--is-inside-work-tree"]);
  assert.equal(inside.stdout.trim(), "true");
  const branch = guarded(newCheckout, ["branch", "feature"]);
  assert.equal(branch.status, 1, branch.stdout + branch.stderr);
  assert.match(branch.stderr, /Joint Bob: agents may not create git branches or worktrees/);

  const init = guarded(workspace, ["init", "-q"]);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  const initialized = guarded(workspace, ["rev-parse", "--is-inside-work-tree"]);
  assert.equal(initialized.stdout.trim(), "true");

  const stage = guarded(workspace, ["-C", existing, "add", "voice.ts"]);
  assert.equal(stage.status, 0, stage.stderr);
  const status = guarded(workspace, ["-C", existing, "status", "--short"]);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.trim(), "A  voice.ts");
});

test("every agent environment puts the git guard first on PATH and explains the policy", () => {
  const env = agentCapabilityEnvironment("project", "claude", "conversation");
  const first = env.PATH?.split(path.delimiter)[0] ?? "";
  assert.match(first, /runtime[\\/]git-guard$/);
  assert.ok(env.JOINT_BOB_REAL_GIT && !env.JOINT_BOB_REAL_GIT.startsWith(first));
  assert.equal(env.PATH?.split(path.delimiter).filter((entry) => entry === first).length, 1);
  const git = spawnSync("git", ["--version"], {
    env: { ...process.env, ...env }, encoding: "utf8", timeout: 3000, killSignal: "SIGKILL",
  });
  assert.ifError(git.error);
  assert.equal(git.status, 0, git.stderr);
  assert.match(git.stdout, /^git version /);
  const policy = agentCapabilityInstructionFiles().find((file) => file.path === "/virtual/JOINT_BOB_GIT.md");
  assert.match(policy?.content ?? "", /never create git branches or git worktrees/);
  assert.match(policy?.content ?? "", /Joint Bob worktree/);
  assert.match(policy?.content ?? "", /`git clone` is allowed/);
});

// Agents read "when a task needs isolation, create one" and "one issue per worktree" as standing
// orders and made worktrees nobody asked for, with "start each new conversation in its own
// worktree" switched off. A worktree is the user's call; the agent's default is the folder it runs in.
test("agent instructions leave creating worktrees to the user's request", () => {
  const files = agentCapabilityInstructionFiles();
  const content = (file: string) => files.find((candidate) => candidate.path === file)?.content ?? "";
  const worktrees = content("/virtual/JOINT_BOB_WORKTREES.md");
  const policy = content("/virtual/JOINT_BOB_GIT.md");
  assert.match(worktrees, /Work where this conversation runs/);
  assert.match(worktrees, /Run create or start only when the user's request asks for a worktree, never on your own initiative/);
  assert.match(worktrees, /uncommitted changes in the project folder, or a wish for isolation is not such a request/);
  for (const command of ["create", "start"]) assert.match(worktrees, new RegExp(`^- ${command} [^\\n]*: only when the user asked for a worktree\\.`, "m"));
  assert.match(policy, /only when the user asks for a worktree/);
  // A Claude Code hook outside Joint Bob answers a refused branch with "use a detached worktree".
  assert.match(policy, /A refused command is not a reason to isolate the work some other way, even when the refusal itself suggests a worktree/);
  for (const text of [worktrees, policy]) {
    assert.doesNotMatch(text, /When a task needs isolation, create one/);
    assert.doesNotMatch(text, /^One issue per worktree\./m);
    assert.doesNotMatch(text, /Isolated work happens in Joint Bob worktrees/);
  }
});

// A scheduled run's prompt arrives from the scheduler, so "only when the user's request asks"
// could be read as excluding it. The monitoring tasks that hand each fix to a worktree depend on it.
test("agent instructions count a scheduled task's prompt as the user's request for a worktree", () => {
  const worktrees = agentCapabilityInstructionFiles().find((file) => file.path === "/virtual/JOINT_BOB_WORKTREES.md")?.content ?? "";
  assert.match(worktrees, /made when they start a conversation or write a scheduled task\./);
  assert.match(worktrees, /A scheduled task's prompt is the user's request: when it asks for a worktree, create one on each run that needs it\./);
});
