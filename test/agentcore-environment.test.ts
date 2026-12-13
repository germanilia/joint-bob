import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveDataDirectory } from "../src/data-directory.js";
import { RemoteRun, relocate } from "../src/agentcore/runs.js";
import type { ExecutorLink } from "../src/agentcore/executor-link.js";

const run = () => new RemoteRun({} as ExecutorLink, "/tmp/work");
const configure = () => writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ url: "ws://127.0.0.1:1/ws", modelOrigin: "http://127.0.0.1:2" }));

test("a sign-in held on this machine is replaced by a placeholder before it reaches the microVM", async () => {
  configure();
  const env = await run().environment({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-the-real-one", PATH: "/usr/bin", HOME: "/Users/owner" });
  assert.notEqual(env.CLAUDE_CODE_OAUTH_TOKEN, "sk-ant-oat01-the-real-one");
  assert.match(env.CLAUDE_CODE_OAUTH_TOKEN, /^sk-ant-oat01-/);
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+/);
  assert.doesNotMatch(JSON.stringify(env), /the-real-one/);
});

test("this machine's shell shim, task service, paths and home never reach the microVM", async () => {
  configure();
  const env = await run().environment({
    CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x", CLAUDE_CODE_SHELL: "/app/bin/joint-bob-bash.mjs", JOINT_BOB_TASK_TOKEN: "t", JOINT_BOB_TASK_CLI: "/app/cli",
    PATH: "/Users/owner/bin", TMPDIR: "/var/folders/x", NODE_OPTIONS: "--x", HOME: "/Users/owner", JOINT_BOB_GUARDIAN_URL: "http://127.0.0.1:8790/guardian/x",
  });
  for (const name of ["CLAUDE_CODE_SHELL", "JOINT_BOB_TASK_TOKEN", "JOINT_BOB_TASK_CLI", "PATH", "TMPDIR", "NODE_OPTIONS", "HOME"]) assert.equal(env[name], undefined, name);
  assert.equal(env.JOINT_BOB_GUARDIAN_URL, "http://127.0.0.1:8790/guardian/x");
});

test("a run without a model sign-in this machine can lend is refused", async () => {
  configure();
  await assert.rejects(run().environment({ PATH: "/usr/bin" }), /subscription profile or pool/);
});

test("the other harnesses need no model proxy, and still never get this machine's shell, paths or home", async () => {
  configure();
  for (const harness of ["codex", "kiro", "antigravity", "pi"] as const) {
    const env = await run().environment({ KIRO_API_KEY: "kiro-key", CLAUDE_CODE_SHELL: "/app/bin/joint-bob-bash.mjs", PATH: "/Users/owner/bin", HOME: "/Users/owner" }, harness);
    assert.equal(env.ANTHROPIC_BASE_URL, undefined, harness);
    assert.equal(env.CLAUDE_CODE_SHELL, undefined, harness);
    assert.equal(env.PATH, undefined, harness);
    assert.equal(env.HOME, undefined, harness);
    assert.equal(env.KIRO_API_KEY, "kiro-key", harness);
  }
});

test("owner paths become microVM paths, a folder never shadowing a file inside it", () => {
  const map = [{ local: "/data/kiro-profile-auth/p1", remote: "/root/kiro-profile" }, { local: "/data/kiro-profile-auth/p1/api-key", remote: "/root/key" }];
  assert.equal(relocate("KIRO_HOME=/data/kiro-profile-auth/p1/kiro", map), "KIRO_HOME=/root/kiro-profile/kiro");
  assert.equal(relocate("/data/kiro-profile-auth/p1/api-key", map), "/root/key");
  assert.equal(relocate("/data/other", map), "/data/other");
});
