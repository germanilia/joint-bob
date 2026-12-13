// A harness's sign-in files and paths reach the microVM: the generic stage, then Codex's own app server through it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const IMAGE = process.env.AGENTCORE_TEST_IMAGE || "joint-bob-agentcore-executor:dev";
const hasImage = (() => { try { execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }); return true; } catch { return false; } })();

async function freePort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

async function withContainer<T>(work: (cwd: string, root: string) => Promise<T>): Promise<T> {
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const hostPort = await freePort();
  const container = execFileSync("docker", ["run", "-d", "--rm", "-p", `127.0.0.1:${hostPort}:8080`, IMAGE]).toString().trim();
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-stage-"));
  try {
    writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ url: `ws://127.0.0.1:${hostPort}/ws` }));
    const cwd = path.join(root, "worktree");
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await fetch(`http://127.0.0.1:${hostPort}/ping`).then((response) => response.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return await work(cwd, root);
  } finally {
    try { execFileSync("docker", ["rm", "-f", container], { stdio: "ignore" }); } catch { /* gone */ }
    rmSync(root, { recursive: true, force: true });
  }
}

test("a staged folder and the variables naming it arrive in the microVM, and the microVM's own supervised shell replaces the owner's", { skip: !hasImage && "Docker or the executor image is not available", timeout: 180_000 }, async () => {
  const { withAgentcoreRun, spawnRemote } = await import("../src/agentcore/runs.js");
  await withContainer(async (cwd, root) => {
    const profile = path.join(root, "kiro-profile-auth", "p1");
    mkdirSync(path.join(profile, "kiro"), { recursive: true });
    writeFileSync(path.join(profile, "kiro", "signed-in"), "token");
    await withAgentcoreRun({ runId: crypto.randomUUID(), cwd }, async (run) => {
      run.bind("project", "session");
      const child = spawnRemote(run, "sh", ["-c", `echo "home=$KIRO_HOME key=$KIRO_API_KEY shim=$CLAUDE_CODE_SHELL"; cat "$KIRO_HOME/signed-in"; echo "arg=$0"`, `${profile}/kiro`],
        { cwd, env: { KIRO_HOME: path.join(profile, "kiro"), KIRO_API_KEY: "kiro-key", CLAUDE_CODE_SHELL: "/owner/bin/shim" } },
        { harness: "kiro", map: [{ local: profile, remote: "/root/kiro-profile" }] });
      let out = "";
      child.stdout.on("data", (data) => { out += data; });
      await once(child, "close");
      assert.match(out, /home=\/root\/kiro-profile\/kiro key=kiro-key shim=\/opt\/joint-bob\/bin\/joint-bob-bash\.mjs\n/);
      assert.match(out, /token/);
      assert.match(out, /arg=\/root\/kiro-profile\/kiro/);
    });
  });
});

test("Codex in the microVM sends its model request through this machine's proxy, which holds the real token", { skip: !hasImage && "Docker or the executor image is not available", timeout: 600_000 }, async () => {
  const { withAgentcoreRun } = await import("../src/agentcore/runs.js");
  const { startCodex } = await import("../src/harnesses/codex/process.js");
  const { configuredRuntime } = await import("../src/harnesses/runtime-configuration.js");
  const { codexDefaults } = await import("../src/harnesses/codex.harness.js");
  const { runtimeHome } = await import("../src/account-runtime.js");
  const { startMockAnthropic } = await import("./support/mock-anthropic.js");
  const mock = await startMockAnthropic();
  const codexHome = configuredRuntime("codex", codexDefaults(runtimeHome())).configPath;
  mkdirSync(codexHome, { recursive: true });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const realToken = `${part({ alg: "none" })}.${part({ "https://api.openai.com/auth": { chatgpt_account_id: "real-account" } })}.real`;
  writeFileSync(path.join(codexHome, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: realToken, id_token: "x", refresh_token: "r" } }));
  try {
    await withContainer(async (cwd) => {
      const { resolveDataDirectory } = await import("../src/data-directory.js");
      const config = JSON.parse(readFileSync(path.join(resolveDataDirectory(), "agentcore.json"), "utf8"));
      writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ ...config, modelOrigin: mock.origin }));
      await withAgentcoreRun({ runId: crypto.randomUUID(), cwd }, async (run) => {
        run.bind("project", "session");
        const server = await startCodex(cwd, process.env, (method, params) => { if (process.env.DEBUG_CODEX) console.log("CODEX", method, JSON.stringify(params).slice(0, 300)); }, undefined, undefined, { projectId: "project", sessionId: "session" });
        try {
          await server.initialize();
          assert.equal(server.child.pid, undefined, "the app server runs in the microVM, not here");
          const { thread } = await server.request<{ thread: { id: string } }>("thread/start", { cwd, approvalPolicy: "never", sandbox: "read-only" });
          await server.request("turn/start", { threadId: thread.id, input: [{ type: "text", text: "hi", text_elements: [] }] });
          for (let attempt = 0; attempt < 60 && !mock.requests.some((request) => request.path.includes("/codex/responses")); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 500));
          const sent = mock.requests.find((request) => request.path.includes("/codex/responses"));
          assert.ok(sent, `no model request reached the proxy: ${JSON.stringify(mock.requests.map((request) => request.path))}`);
          assert.equal(sent.authorization, `Bearer ${realToken}`);
        } finally { await server.stop(); run.unbind("project", "session"); }
      });
    });
  } finally { mock.close(); }
});

test("a background task the agent starts in the microVM shows in this machine's Tasks panel, with output, and can be stopped", { skip: !hasImage && "Docker or the executor image is not available", timeout: 180_000 }, async () => {
  const { withAgentcoreRun, spawnRemote } = await import("../src/agentcore/runs.js");
  const { localBackgroundTaskOperation } = await import("../src/server/background-tasks.js");
  const { addProject } = await import("../src/store.js");
  await withContainer(async (cwd) => {
    const project = await addProject("AgentCore tasks", cwd);
    await withAgentcoreRun({ runId: crypto.randomUUID(), cwd }, async (run) => {
      run.bind(project.id, "conversation-1");
      const child = spawnRemote(run, "sh", ["-c", `node "$JOINT_BOB_TASK_CLI" start --name sleeper -- sh -c "echo hello-from-task; sleep 120"`], { cwd, env: {} }, { harness: "kiro" });
      let out = "";
      child.stdout.on("data", (data) => { out += data; });
      child.stderr.on("data", (data) => { out += data; });
      await once(child, "close");
      const scope = { projectId: project.id, conversationId: "conversation-1" };
      let task: { id: string; name: string; status: string } | undefined;
      for (let attempt = 0; attempt < 40 && !task; attempt += 1) {
        const listed = await localBackgroundTaskOperation({ action: "list", ...scope, limit: 50 }) as { tasks: Array<{ id: string; name: string; status: string }> };
        task = listed.tasks.find((candidate) => candidate.name === "sleeper");
        if (!task) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.ok(task, `the task is not listed; the command printed: ${out}`);
      assert.equal(task.status, "running");
      let text = "";
      for (let attempt = 0; attempt < 20 && !text.includes("hello-from-task"); attempt += 1) {
        const output = await localBackgroundTaskOperation({ action: "output", ...scope, id: task.id, offset: 0, limit: 65536 }) as { chunk: string };
        text = Buffer.from(output.chunk, "base64").toString("utf8");
        if (!text.includes("hello-from-task")) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.match(text, /hello-from-task/);
      await localBackgroundTaskOperation({ action: "stop", ...scope, id: task.id });
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const current = await localBackgroundTaskOperation({ action: "get", ...scope, id: task.id }) as { status: string };
        if (current.status !== "running" && current.status !== "stopping") { assert.equal(current.status, "stopped"); return; }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.fail("the task did not stop");
    });
  });
});
