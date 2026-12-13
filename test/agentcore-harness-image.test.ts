// Every harness a cloud automation can use is installed at run start from Joint Bob's own installers and starts there.
// Skipped without Docker and the image. The app release the owner runs must be published: the executor downloads it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { ExecutorLink } from "../src/agentcore/executor-link.js";
import { directTarget } from "../src/agentcore/target.js";
import { CODEX_VERSION } from "../src/codex-install.js";

const IMAGE = process.env.AGENTCORE_TEST_IMAGE || "joint-bob-agentcore-executor:dev";
const hasImage = (() => { try { execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }); return true; } catch { return false; } })();
const ownerVersion = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

async function freePort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

const prepare = async () => ({ env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/root" }, ports: [] as number[] });

async function output(link: ExecutorLink, command: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const child = link.spawn(command, args, { cwd: "/root", prepare });
  let stdout = "", stderr = "";
  child.stdout.on("data", (data) => { stdout += data; });
  child.stderr.on("data", (data) => { stderr += data; });
  const [code] = await once(child, "close") as [number | null];
  return { stdout, stderr, code };
}

test("Claude, Codex, Kiro, Antigravity and the Pi worker all start in the image", { skip: !hasImage && "Docker or the executor image is not available", timeout: 900_000 }, async () => {
  const port = await freePort();
  const container = execFileSync("docker", ["run", "-d", "--rm", "-p", `127.0.0.1:${port}:8080`, IMAGE]).toString().trim();
  const link = new ExecutorLink("run-image", directTarget(`ws://127.0.0.1:${port}/ws`), undefined, { version: ownerVersion, codexVersion: CODEX_VERSION });
  try {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await fetch(`http://127.0.0.1:${port}/ping`).then((response) => response.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await link.connect();
    for (const [command, pattern] of [["claude", /Claude Code/], ["codex", /codex/i], ["kiro-cli", /kiro-cli 3\./], ["agy", /\d+\.\d+/], ["ps", /procps/]] as const) {
      const result = await output(link, command, ["--version"]);
      assert.equal(result.code, 0, `${command}: ${result.stderr}`);
      assert.match(result.stdout, pattern, command);
    }
    // The Pi worker is the compiled app: it asks this side for sign-ins over its pipe (none here), then lists its models.
    const worker = link.spawn("node", ["/opt/joint-bob/dist/pi-worker.js"], { cwd: "/root", prepare: async () => ({ env: { ...(await prepare()).env, JOINT_BOB_PI_WORKER: "1", JOINT_BOB_DATA_DIR: "/root/.joint-bob", PI_CODING_AGENT_DIR: "/root/.pi/agent" }, ports: [] }) });
    const answer = new Promise<{ id: string; result?: unknown; error?: string }>((resolve, reject) => {
      let buffered = "";
      worker.stdout.on("data", (data) => {
        buffered += data;
        const lines = buffered.split("\n");
        buffered = lines.pop()!;
        for (const line of lines) {
          const message = JSON.parse(line);
          if (message.hook) worker.stdin.write(`${JSON.stringify({ id: message.id, result: message.hook.name === "credentialList" ? [] : undefined })}\n`);
          else if (message.id === "1") resolve(message);
        }
      });
      worker.once("close", () => reject(new Error("The Pi worker exited before answering")));
    });
    worker.stdin.write(`${JSON.stringify({ id: "1", method: "models", params: {} })}\n`);
    const reply = await answer;
    assert.equal(reply.error, undefined);
    assert.ok(Array.isArray(reply.result));
    worker.kill();
  } finally {
    link.close();
    try { execFileSync("docker", ["rm", "-f", container], { stdio: "ignore" }); } catch { /* gone */ }
  }
});
