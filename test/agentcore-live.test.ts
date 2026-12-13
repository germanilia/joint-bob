// Real AgentCore Runtime: a SigV4-signed WebSocket to the deployed runtime, a process in the microVM, output back.
// Runs only with LIVE_AGENTCORE=1, LIVE_AGENTCORE_CONFIG and the AWS keys exported (`node "$JOINT_BOB_SECRET_CLI" run ACCOUNT -- ...`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { ExecutorLink } from "../src/agentcore/executor-link.js";
import { agentcoreTarget } from "../src/agentcore/target.js";

// The test setup moves HOME to a temp folder, so the deployed config is named explicitly.
const CONFIG = process.env.LIVE_AGENTCORE_CONFIG ?? "";
const live = process.env.LIVE_AGENTCORE === "1" && existsSync(CONFIG) && Boolean(process.env.AWS_ACCESS_KEY_ID);

test("a real AgentCore microVM runs a command and its output comes back", { skip: !live && "set LIVE_AGENTCORE=1, LIVE_AGENTCORE_CONFIG to the deployed agentcore.json, and run with the account's keys", timeout: 600_000 }, async () => {
  const config = JSON.parse(readFileSync(CONFIG, "utf8")) as { region: string; runtimeArn: string };
  const keys = { AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID!, AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY!, ...(process.env.AWS_SESSION_TOKEN ? { AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN } : {}) };
  const sessionId = crypto.randomUUID() + "-live";
  const link = new ExecutorLink(sessionId, agentcoreTarget({ region: config.region, runtimeArn: config.runtimeArn, sessionId, keys }));
  link.onLog = (text) => console.log(`[agentcore] ${text.trimEnd()}`);
  try {
    await link.connect();
    const child = link.spawn("node", ["-e", "console.log('node '+process.version+' on '+require('os').platform()+' '+require('os').arch())"], {
      cwd: "/tmp", prepare: async () => ({ env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/root" }, ports: [] }),
    });
    let out = "";
    child.stdout.on("data", (data) => { out += data; });
    child.stderr.on("data", (data) => { out += data; });
    const [code] = await once(child, "close") as [number | null];
    console.log(out.trim());
    assert.equal(code, 0, out);
    assert.match(out, /^node v\d+\.\d+\.\d+ on linux/m);
  } finally { link.close(); }
});

test("the full run path on real AgentCore: staged folder, supervised task in the Tasks panel, files back, Pi worker boots", { skip: !live && "see above", timeout: 1800_000 }, async () => {
  const { saveSecretAccount } = await import("../src/secrets.js");
  const { resolveDataDirectory } = await import("../src/data-directory.js");
  const { withAgentcoreRun, spawnRemote } = await import("../src/agentcore/runs.js");
  const { localBackgroundTaskOperation } = await import("../src/server/background-tasks.js");
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const os = await import("node:os");
  const account = await saveSecretAccount({ label: "live aws", provider: "aws", variables: [
    { name: "AWS_ACCESS_KEY_ID", kind: "value", value: process.env.AWS_ACCESS_KEY_ID! },
    { name: "AWS_SECRET_ACCESS_KEY", kind: "value", value: process.env.AWS_SECRET_ACCESS_KEY! },
  ] });
  const config = JSON.parse(readFileSync(CONFIG, "utf8")) as { region: string; runtimeArn: string };
  writeFileSync(path.join(resolveDataDirectory(), "agentcore.json"), JSON.stringify({ region: config.region, runtimeArn: config.runtimeArn, awsAccountId: account.id }));
  const cwd = path.join(mkdtempSync(path.join(os.tmpdir(), "jb-live-run-")), "worktree");
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
  const { addProject } = await import("../src/store.js");
  const project = await addProject("AgentCore live", cwd);
  const run$ = async (run: import("../src/agentcore/runs.js").RemoteRun, script: string) => {
    const child = spawnRemote(run, "sh", ["-c", script], { cwd }, { harness: "kiro" });
    let out = "";
    child.stdout.on("data", (data) => { out += data; });
    child.stderr.on("data", (data) => { out += data; });
    await once(child, "close");
    return out;
  };
  await withAgentcoreRun({ runId: crypto.randomUUID(), cwd }, async (run) => {
    run.bind(project.id, "live-session");
    const out = await run$(run, `cat package.json; echo hello > from-microvm.txt; node "$JOINT_BOB_TASK_CLI" start --name live-task -- sleep 600; node -v; ls /opt/joint-bob/dist/pi-worker.js`);
    console.log(out.trim());
    assert.match(out, /"fixture"/);
    assert.match(out, /pi-worker\.js/);
    let list: unknown = "";
    for (let attempt = 0; attempt < 30 && !JSON.stringify(list).includes("live-task"); attempt += 1) {
      list = await localBackgroundTaskOperation({ action: "list", projectId: project.id, conversationId: "live-session", limit: 50 });
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    console.log(JSON.stringify(list).slice(0, 400));
    assert.match(JSON.stringify(list), /live-task/);
  });
  assert.equal(readFileSync(path.join(cwd, "from-microvm.txt"), "utf8").trim(), "hello");
});
