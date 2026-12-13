// The whole run path with the real executor image and the real Claude CLI inside it, against a stand-in model API on this
// machine. Skipped when Docker or the image is missing: build it with `node scripts/agentcore-deploy.mjs --image-only`.
// The executor installs the owner's release and Claude at run start, so this needs their downloads; the release the
// checkout names must be published or the turn fails saying so.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { startMockAnthropic } from "./support/mock-anthropic.js";

const IMAGE = process.env.AGENTCORE_TEST_IMAGE || "joint-bob-agentcore-executor:dev";
function dockerReady(): boolean {
  try { execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }); return true; } catch { return false; }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

test("a Claude turn runs in the executor image, calls the model through the tunnel, and its files come back", { skip: !dockerReady() && "Docker or the executor image is not available", timeout: 900_000 }, async () => {
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const { addProject } = await import("../src/store.js");
  const { withAgentcoreRun } = await import("../src/agentcore/runs.js");
  const { runClaudeConversationPrompt } = await import("../src/claude-service.js");
  const mock = await startMockAnthropic();
  const hostPort = await freePort();
  const container = execFileSync("docker", ["run", "-d", "--rm", "-p", `127.0.0.1:${hostPort}:8080`, IMAGE]).toString().trim();
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-docker-"));
  try {
    writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ url: `ws://127.0.0.1:${hostPort}/ws`, modelOrigin: mock.origin }));
    const cwd = path.join(root, "worktree");
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: {} }));
    writeFileSync(path.join(cwd, "notes.txt"), "from the owner");
    const project = await addProject("AgentCore docker", cwd);
    const sessionId = crypto.randomUUID();
    const events: Array<Record<string, unknown>> = [];
    // The container needs a moment to listen.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try { execFileSync("docker", ["exec", container, "node", "-e", "fetch('http://127.0.0.1:8080/ping').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"], { stdio: "ignore" }); break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
    }
    const result = await withAgentcoreRun({ runId: crypto.randomUUID(), cwd }, async (remote) => {
      remote.bind(project.id, sessionId);
      const handle = await runClaudeConversationPrompt({
        cwd, projectId: project.id, sessionId, prompt: `WRITE ${path.join(cwd, "made-in-microvm.txt")}`,
        env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-real-token-that-must-stay-here" }, onEvent: (event) => { events.push(event); },
      });
      return handle.done;
    });
    assert.equal(result.ok, true, `turn failed: ${result.error}`);
    assert.match(result.assistantText, /wrote the file/);
    assert.equal(readFileSync(path.join(cwd, "made-in-microvm.txt"), "utf8"), "written in the microVM");
    assert.equal(existsSync(path.join(cwd, "node_modules")), false);
    // The model calls reached the stand-in with the real sign-in, which the microVM never held.
    const messages = mock.requests.filter((request) => request.path.startsWith("/v1/messages") && !request.path.includes("count_tokens"));
    assert.ok(messages.length >= 2);
    for (const request of messages) assert.equal(request.authorization, "Bearer sk-ant-oat01-real-token-that-must-stay-here");
    // The transcript came back for the next turn.
    const { claudeProjectDir } = await import("../src/harnesses/claude/paths.js");
    const { getSettings } = await import("../src/settings.js");
    const settings = getSettings().claude;
    const transcripts = claudeProjectDir(cwd, settings.sessionPath || path.join(settings.configPath || path.join(os.homedir(), ".claude"), "projects"));
    assert.ok(existsSync(path.join(transcripts, `${sessionId}.jsonl`)), "transcript was not brought back");
  } finally {
    try { execFileSync("docker", ["rm", "-f", container], { stdio: "ignore" }); } catch { /* gone */ }
    mock.close();
    rmSync(root, { recursive: true, force: true });
  }
});
