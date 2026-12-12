import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/** A copy of the deployment watcher beside a stand-in installer, with its own home and a remote whose main is `commit`. */
function watcher(t: { after(run: () => void): void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-deploy-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), repo = path.join(root, "repo"), lock = path.join(home, ".joint-bob", "deploy.lock");
  mkdirSync(path.join(home, ".joint-bob"), { recursive: true });
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  copyFileSync("scripts/wait-for-main-and-deploy.sh", path.join(repo, "scripts", "wait-for-main-and-deploy.sh"));
  // Records who held the lock while it "installed".
  writeFileSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), `#!/usr/bin/env bash\ncut -d" " -f1 "$HOME/.joint-bob/deploy.lock/holder" >> "$HOME/installed.log"\necho $PPID >> "$HOME/installed.log"\n`);
  chmodSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), 0o755);
  const git = (...args: string[]) => { const result = spawnSync("git", ["-c", "init.defaultBranch=main", "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-C", repo, ...args], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "release");
  const commit = git("rev-parse", "HEAD");
  const run = () => spawnSync("bash", [path.join(repo, "scripts", "wait-for-main-and-deploy.sh"), commit, repo], { encoding: "utf8", env: { ...process.env, HOME: home, JOINT_BOB_DEPLOY_LOCK_WAIT_SECONDS: "2", JOINT_BOB_DEPLOY_SETTLE_SECONDS: "0" } });
  const installs = () => existsSync(path.join(home, "installed.log")) ? readFileSync(path.join(home, "installed.log"), "utf8").trim().split("\n") : [];
  return { lock, run, installs, hold: (holder?: string) => { mkdirSync(lock); if (holder) writeFileSync(path.join(lock, "holder"), `${holder}\n`); } };
}

test("a deployment lock left by a deployment that was killed is taken over instead of blocking every later one", (t) => {
  const { lock, run, installs, hold } = watcher(t);
  const now = Math.floor(Date.now() / 1000);

  const free = run();
  assert.equal(free.status, 0, free.stderr);
  assert.equal(installs().length, 2);
  assert.equal(installs()[0], installs()[1], "the lock names the deployment that holds it");
  assert.equal(existsSync(lock), false, "and is released afterwards");

  // 2^31-1 is no process: the holder was killed without a chance to clean up.
  hold(`2147483647 ${now}`);
  const abandoned = run();
  assert.equal(abandoned.status, 0, abandoned.stderr);
  assert.match(abandoned.stdout, /Took over a deployment lock whose deployment is gone/);
  assert.equal(installs().length, 4);
  assert.equal(existsSync(lock), false);

  // Left by a version that did not label its lock: only its age can tell.
  hold();
  utimesSync(lock, new Date(Date.now() - 3 * 60 * 60_000), new Date(Date.now() - 3 * 60 * 60_000));
  assert.equal(run().status, 0);
  assert.equal(installs().length, 6);
});

test("a deployment lock that is in use is waited for and never cleared", (t) => {
  const { lock, run, installs, hold } = watcher(t);
  hold(`${process.pid} ${Math.floor(Date.now() / 1000)}`);
  const busy = run();
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /Could not acquire deployment lock/);
  assert.deepEqual(installs(), []);
  assert.equal(readFileSync(path.join(lock, "holder"), "utf8").split(" ")[0], String(process.pid), "the holder keeps its lock");

  // Taken a moment ago and not labelled yet: it belongs to a deployment that is starting.
  rmSync(lock, { recursive: true });
  hold();
  assert.equal(run().status, 1);
  assert.deepEqual(installs(), []);
  assert.equal(existsSync(lock), true);
});

// A push from the homeserver starts no deployment on the Mac. The Mac's watcher for an earlier
// push, waiting on a busy machine, used to stop at the newer push and leave both machines behind.
test("a busy deployment that a push from another machine replaced deploys the newer release", { skip: process.platform === "win32" }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-deploy-adopt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), repo = path.join(root, "repo");
  mkdirSync(path.join(home, ".joint-bob"), { recursive: true });
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  copyFileSync("scripts/wait-for-main-and-deploy.sh", path.join(repo, "scripts", "wait-for-main-and-deploy.sh"));
  const gitArgs = ["-c", "init.defaultBranch=main", "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-C", repo];
  const git = (...args: string[]) => { const result = spawnSync("git", [...gitArgs, ...args], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first release");
  const first = git("rev-parse", "HEAD");
  // The first release finds a busy machine (75); meanwhile another machine pushes a newer one.
  writeFileSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), [
    "#!/usr/bin/env bash",
    `echo "$1" >> "$HOME/installed.log"`,
    `if [ "$1" = "${first}" ]; then git ${gitArgs.map((arg) => `'${arg}'`).join(" ")} commit -q --allow-empty -m "newer release"; exit 75; fi`,
  ].join("\n") + "\n");
  chmodSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), 0o755);
  const result = spawnSync("bash", [path.join(repo, "scripts", "wait-for-main-and-deploy.sh"), first, repo], { encoding: "utf8", env: { ...process.env, HOME: home, JOINT_BOB_DEPLOY_LOCK_WAIT_SECONDS: "2", JOINT_BOB_DEPLOY_RETRY_SECONDS: "1", JOINT_BOB_DEPLOY_SETTLE_SECONDS: "0" } });
  assert.equal(result.status, 0, result.stderr);
  const newer = git("rev-parse", "HEAD");
  assert.match(result.stdout, /has no deployment here; deploying it instead/);
  assert.deepEqual(readFileSync(path.join(home, "installed.log"), "utf8").trim().split("\n"), [first, newer], "the newer release is deployed");
});

// 2026-12-12: every push deployed at once, so the Mac restarted four times in 100 minutes and spent
// 10-15 minutes catching up after each. A deployment waits until main has been quiet.
test("a push deploys only once main has been quiet, and a push meanwhile is deployed instead of it", { skip: process.platform === "win32" }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-deploy-settle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home"), repo = path.join(root, "repo");
  mkdirSync(path.join(home, ".joint-bob"), { recursive: true });
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  copyFileSync("scripts/wait-for-main-and-deploy.sh", path.join(repo, "scripts", "wait-for-main-and-deploy.sh"));
  writeFileSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), `#!/usr/bin/env bash\necho "$1 $(date +%s)" >> "$HOME/installed.log"\n`);
  chmodSync(path.join(repo, "scripts", "deploy-installed-nodes.sh"), 0o755);
  const git = (...args: string[]) => { const result = spawnSync("git", ["-c", "init.defaultBranch=main", "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-C", repo, ...args], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first push");
  const first = git("rev-parse", "HEAD");
  const env = { ...process.env, HOME: home, JOINT_BOB_DEPLOY_LOCK_WAIT_SECONDS: "2", JOINT_BOB_DEPLOY_SETTLE_SECONDS: "3", JOINT_BOB_DEPLOY_SETTLE_POLL_SECONDS: "1" };
  const watch = (commit: string) => new Promise<{ status: number | null; stdout: string; startedAt: number }>((resolve) => {
    const startedAt = Date.now() / 1000;
    const child = spawn("bash", [path.join(repo, "scripts", "wait-for-main-and-deploy.sh"), commit, repo], { env });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stdout += chunk; });
    child.on("close", (status) => resolve({ status, stdout, startedAt }));
  });
  const installs = () => existsSync(path.join(home, "installed.log")) ? readFileSync(path.join(home, "installed.log"), "utf8").trim().split("\n").map((line) => line.split(" ")) : [];

  // A merge on GitHub lands during the wait: no watcher of its own, so this one deploys it, after main is quiet again.
  const running = watch(first);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  git("commit", "-q", "--allow-empty", "-m", "merged meanwhile");
  const merged = git("rev-parse", "HEAD");
  const adopted = await running;
  assert.equal(adopted.status, 0, adopted.stdout);
  assert.match(adopted.stdout, /deploying it instead/);
  assert.deepEqual(installs().map(([commit]) => commit), [merged], "one deployment, of the newest push");
  assert.ok(Number(installs()[0][1]) - adopted.startedAt >= 4, "not before main had been quiet for the settle time after the merge");

  // A newer push with a watcher of its own: this one stops and deploys nothing.
  git("commit", "-q", "--allow-empty", "-m", "second push");
  const second = git("rev-parse", "HEAD");
  const waiting = watch(second);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  git("commit", "-q", "--allow-empty", "-m", "third push");
  const third = git("rev-parse", "HEAD");
  // "; true" keeps bash from replacing itself with sleep, which would drop the name pgrep looks for.
  const other = spawn("bash", ["-c", "sleep 6; true", `wait-for-main-and-deploy.sh ${third}`]);
  t.after(() => { other.kill(); });
  const replaced = await waiting;
  assert.equal(replaced.status, 0, replaced.stdout);
  assert.match(replaced.stdout, /A newer push replaced/);
  assert.deepEqual(installs().map(([commit]) => commit), [merged], "the second push deployed nothing");
});
