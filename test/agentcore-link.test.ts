import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { ExecutorLink } from "../src/agentcore/executor-link.js";
import { directTarget } from "../src/agentcore/target.js";

async function freePort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** The real executor as a local process. `shared` leaves files and the tunnel alone: owner and executor share this machine. */
async function startExecutor(options: { shared: boolean; graceMs?: number }): Promise<{ url: string; process: ChildProcess; stop(): void }> {
  const port = await freePort();
  const child = spawn(process.execPath, [path.resolve("agentcore/executor/server.mjs")], {
    env: { ...process.env, PORT: String(port), AGENTCORE_EXECUTOR_SHARED_FS: options.shared ? "1" : "", AGENTCORE_OWNER_GRACE_MS: String(options.graceMs ?? 120_000) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve) => child.stdout!.on("data", (chunk) => { if (String(chunk).includes("listening")) resolve(); }));
  return { url: `ws://127.0.0.1:${port}/ws`, process: child, stop: () => { child.kill("SIGKILL"); } };
}

async function collect(child: { stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream; on: (event: string, listener: (...args: any[]) => void) => unknown }) {
  let stdout = "", stderr = "";
  child.stdout.on("data", (data) => { stdout += data; });
  child.stderr.on("data", (data) => { stderr += data; });
  const [code] = await once(child as never, "close") as [number | null];
  return { stdout, stderr, code };
}

const noPrepare = (env: Record<string, string> = {}) => async () => ({ env: { PATH: process.env.PATH!, ...env }, ports: [] as number[] });

test("a process in the executor streams stdio and its exit code back", async () => {
  const executor = await startExecutor({ shared: true });
  const link = new ExecutorLink("run-stdio", directTarget(executor.url));
  try {
    await link.connect();
    const child = link.spawn(process.execPath, ["-e", "process.stdin.pipe(process.stdout); process.stderr.write('err'); process.on('exit', () => {})"], { cwd: os.tmpdir(), prepare: noPrepare() });
    child.stdin.end("hello");
    const result = await collect(child);
    assert.equal(result.stdout, "hello");
    assert.equal(result.stderr, "err");
    assert.equal(result.code, 0);
    const failing = link.spawn(process.execPath, ["-e", "process.exit(7)"], { cwd: os.tmpdir(), prepare: noPrepare() });
    assert.equal((await collect(failing)).code, 7);
    const missing = link.spawn("/nonexistent/program", [], { cwd: os.tmpdir(), prepare: noPrepare() });
    const [error] = await once(missing, "error") as [Error];
    assert.match(error.message, /ENOENT/);
  } finally { link.close(); executor.stop(); }
});

test("output survives a dropped connection and the run carries on", async () => {
  const executor = await startExecutor({ shared: true });
  const link = new ExecutorLink("run-resume", directTarget(executor.url), [50, 50, 50]);
  try {
    await link.connect();
    const script = "let i=0; const t=setInterval(()=>{ console.log('line '+i); if(++i===30){ clearInterval(t); } }, 40)";
    const child = link.spawn(process.execPath, ["-e", script], { cwd: os.tmpdir(), prepare: noPrepare() });
    const running = collect(child);
    await new Promise((resolve) => setTimeout(resolve, 300));
    (link as unknown as { ws: { terminate(): void } }).ws.terminate();
    const result = await running;
    assert.equal(result.code, 0);
    assert.deepEqual(result.stdout.trim().split("\n"), Array.from({ length: 30 }, (_, index) => `line ${index}`));
  } finally { link.close(); executor.stop(); }
});

test("a run whose connection cannot be restored is cancelled after a few attempts", async () => {
  const executor = await startExecutor({ shared: true });
  const link = new ExecutorLink("run-lost", directTarget(executor.url), [20, 20, 20]);
  let failure: Error | undefined;
  link.onFailed = (error) => { failure = error; };
  try {
    await link.connect();
    const child = link.spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { cwd: os.tmpdir(), prepare: noPrepare() });
    const ended = once(child, "error");
    await new Promise((resolve) => setTimeout(resolve, 200));
    executor.stop();
    const [error] = await ended as [Error];
    assert.match(error.message, /could not be restored/);
    assert.match(failure?.message ?? "", /cancelled/);
    assert.throws(() => link.send({ t: "stdin" }), /cancelled/);
  } finally { link.close(); executor.stop(); }
});

test("closing a cancelled AgentCore run releases the stop waiting for a missing exit frame", { timeout: 4000 }, async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  const link = new ExecutorLink("cancel", directTarget(`ws://127.0.0.1:${port}`));
  try {
    const requested = new Promise<void>(resolve => server.once("connection", socket => {
      socket.on("message", raw => {
        const { t } = JSON.parse(String(raw));
        if (t === "hello") socket.send(JSON.stringify({ t: "ready", recv: 0 }));
        if (t === "kill") resolve();
        if (t === "bye") socket.close();
      });
    }));
    await link.connect();
    const child = link.spawn("agent", [], { cwd: os.tmpdir(), prepare: noPrepare() });
    const closed = once(child, "close");
    const stopping = child.stop();
    await requested;
    link.close();
    await stopping;
    assert.deepEqual(await closed, [null, null]);
    await child.stop();
  } finally {
    link.close();
    for (const socket of server.clients) socket.terminate();
    server.close();
  }
});

test("an executor whose owner never returns cancels the run", async () => {
  const executor = await startExecutor({ shared: true, graceMs: 300 });
  const link = new ExecutorLink("run-orphan", directTarget(executor.url), [10_000]);
  try {
    await link.connect();
    const child = link.spawn(process.execPath, ["-e", "console.log(process.pid); setInterval(()=>{},1000)"], { cwd: os.tmpdir(), prepare: noPrepare() });
    const [first] = await once(child.stdout, "data") as [Buffer];
    const pid = Number(String(first).trim());
    (link as unknown as { ws: { terminate(): void } }).ws.terminate();
    await once(executor.process, "exit");
    // The executor ended its process before it went.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally { link.close(); executor.stop(); }
});

test("files go to the executor and only the changes come back, never outside the run's folders", async () => {
  const executor = await startExecutor({ shared: false });
  const link = new ExecutorLink("run-files", directTarget(executor.url));
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-files-"));
  try {
    const local = path.join(root, "local"), remote = path.join(root, "remote");
    mkdirSync(path.join(local, "src"), { recursive: true });
    mkdirSync(path.join(local, "node_modules/dep"), { recursive: true });
    mkdirSync(path.join(local, ".joint-bob-baseline"));
    writeFileSync(path.join(local, ".joint-bob-baseline", "snapshot"), "skipped");
    writeFileSync(path.join(local, "src/a.txt"), "alpha");
    writeFileSync(path.join(local, "empty"), "");
    writeFileSync(path.join(local, "node_modules/dep/index.js"), "skipped");
    await link.connect();
    await link.put([{ local, remote }]);
    assert.equal(readFileSync(path.join(remote, "src/a.txt"), "utf8"), "alpha");
    assert.equal(existsSync(path.join(remote, "empty")), true);
    assert.equal(existsSync(path.join(remote, "node_modules")), false);
    assert.equal(existsSync(path.join(remote, ".joint-bob-baseline")), false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const child = link.spawn(process.execPath, ["-e", "require('fs').writeFileSync('b.txt','beta'); require('fs').appendFileSync('src/a.txt','!')"], { cwd: remote, prepare: noPrepare() });
    assert.equal((await collect(child)).code, 0);
    const changed = await link.pull([{ local, remote }]);
    assert.equal(changed, 2);
    assert.equal(readFileSync(path.join(local, "b.txt"), "utf8"), "beta");
    assert.equal(readFileSync(path.join(local, "src/a.txt"), "utf8"), "alpha!");
    // Nothing changed since: nothing comes back.
    assert.equal(await link.pull([{ local, remote }]), 0);
  } finally { link.close(); executor.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("AgentCore receives the complete webhook file queued after the initial upload", async () => {
  const { queuedAttachments } = await import("../src/queued-attachments.js");
  const { realpathSync } = await import("node:fs");
  const executor = await startExecutor({ shared: false });
  const link = new ExecutorLink("late-webhook", directTarget(executor.url));
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-webhook-")));
  try {
    const local = path.join(root, "local"), remote = path.join(root, "remote");
    mkdirSync(local);
    await link.connect();
    await link.put([{ local, remote }]);
    const name = ".joint-bob-attachments/webhook-payload.txt";
    const file = path.join(local, name);
    const body = JSON.stringify({ notes: "release / שלום\n".repeat(5000) });
    mkdirSync(path.dirname(file));
    writeFileSync(file, body);
    assert.equal(existsSync(path.join(remote, name)), false);
    const prompt = { promptText: file, attachmentPaths: [file], images: [] } as unknown as import("../src/prompt-queue.js").QueuedPrompt;
    await queuedAttachments([local], prompt, undefined, {
      put: pairs => link.put(pairs.map(pair => ({ local: pair.local, remote: path.join(remote, path.relative(local, pair.remote)) }))),
    });
    assert.equal(readFileSync(path.join(remote, name), "utf8"), body);
  } finally { link.close(); executor.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("AgentCore runs an automation tool with the accepted file and skill outside the checkout", async () => {
  const { getClusterNode } = await import("../src/cluster.js");
  const { clusterV2Database } = await import("../src/cluster-v2-store.js");
  const { createWebhook, webhookInputSchema } = await import("../src/webhooks.js");
  const { saveWebhookResource, snapshotWebhookResources } = await import("../src/webhook-resources.js");
  const { uploadWebhookSkill } = await import("../src/webhook-skills.js");
  const { automationResourceContext } = await import("../src/server/automation-context.js");
  const db = await clusterV2Database();
  const { webhook } = createWebhook(db, webhookInputSchema.parse({ name: "Reports", target: { kind: "project", projectId: "p" } }));
  const file = { kind: "file" as const, name: "note.txt", description: "Report", bytes: Buffer.from("accepted") };
  const first = await saveWebhookResource(db, webhook.id, file);
  await saveWebhookResource(db, webhook.id, { kind: "tool", name: "read.mjs", description: "Read report",
    bytes: Buffer.from("import fs from 'node:fs'; console.log(process.argv.slice(2).map(f=>fs.readFileSync(f,'utf8')).join(':'))") });
  await uploadWebhookSkill(db, webhook.id, [
    { relativePath: "SKILL.md", data: Buffer.from("---\nname: reporting\ndescription: Reports\n---\nRead data/value") },
    { relativePath: "data/value", data: Buffer.from("skill") },
  ]);
  const snapshot = snapshotWebhookResources(db, webhook.id, (await getClusterNode()).id);
  const latest = await saveWebhookResource(db, webhook.id, { ...file, id: first.id, bytes: Buffer.from("latest") });
  const executor = await startExecutor({ shared: false });
  const link = new ExecutorLink("automation-files", directTarget(executor.url));
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-resources-"));
  try {
    const cwd = path.join(root, "checkout");
    mkdirSync(cwd);
    await link.connect();
    const { RemoteRun } = await import("../src/agentcore/runs.js");
    const remote = new RemoteRun(link, cwd);
    const context = await automationResourceContext(webhook.id, snapshot, remote);
    assert.ok(!context.includes(path.dirname(first.path)));
    const note = context.match(/note\.txt: Report Path: (.+)/)![1];
    const tool = context.match(/read\.mjs: Read report Path: (.+)/)![1];
    const skill = context.match(/reporting: (.+)\/SKILL\.md/)![1];
    assert.ok(!note.startsWith(cwd + path.sep));
    assert.ok(!existsSync(path.join(path.dirname(note), path.basename(latest.path))));
    const child = link.spawn(process.execPath, [tool, note, path.join(skill, "data/value")], { cwd, prepare: noPrepare() });
    assert.deepEqual(await collect(child), { code: 0, stdout: "accepted:skill\n", stderr: "" });
    const scheduled = await automationResourceContext(webhook.id, undefined, remote);
    assert.equal(readFileSync(scheduled.match(/note\.txt: Report Path: (.+)/)![1], "utf8"), "latest");
  } finally { link.close(); executor.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("a file outside the run's folders is refused when it comes back", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-agentcore-evil-"));
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  server.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.t === "hello") { ws.send(JSON.stringify({ t: "ready", recv: 0 })); return; }
      if (frame.t === "pull") {
        ws.send(JSON.stringify({ n: 1, t: "file", id: frame.id, p: path.join(root, "outside.txt"), m: 0o644, d: Buffer.from("evil").toString("base64"), e: true }));
        ws.send(JSON.stringify({ n: 2, t: "xfer-end", id: frame.id }));
      }
    });
  });
  const url = `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/ws`;
  const link = new ExecutorLink("run-evil", directTarget(url));
  try {
    await link.connect();
    mkdirSync(path.join(root, "run"));
    await assert.rejects(link.pull([{ local: path.join(root, "run"), remote: path.join(root, "run") }]), /outside the run's folders/);
    assert.equal(existsSync(path.join(root, "outside.txt")), false);
  } finally { link.close(); server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("AgentCore's limits hold in both directions: no frame over 64 KB, no more than 250 frames in any second", async () => {
  const executor = await startExecutor({ shared: false });
  const { WebSocket } = await import("ws");
  const seen: Array<{ at: number; bytes: number }> = [];
  const tap = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(tap, "listening");
  tap.on("connection", (client) => {
    const upstream = new WebSocket(executor.url);
    const waiting: Array<{ data: Buffer; binary: boolean }> = [];
    upstream.on("open", () => { for (const item of waiting) upstream.send(item.data, { binary: item.binary }); });
    client.on("message", (data: Buffer, binary: boolean) => { seen.push({ at: Date.now(), bytes: data.length }); if (upstream.readyState === 1) upstream.send(data, { binary }); else waiting.push({ data, binary }); });
    upstream.on("message", (data: Buffer, binary: boolean) => { seen.push({ at: Date.now(), bytes: data.length }); client.send(data, { binary }); });
    client.on("close", () => upstream.close());
  });
  const root = mkdtempSync(path.join(os.tmpdir(), "jb-frames-"));
  const link = new ExecutorLink("run-frames", directTarget(`ws://127.0.0.1:${(tap.address() as net.AddressInfo).port}/ws`));
  try {
    await link.connect();
    const folder = path.join(root, "sent");
    mkdirSync(folder);
    writeFileSync(path.join(folder, "big.bin"), Buffer.alloc(3 * 1024 * 1024, 7));
    await link.put([{ local: folder, remote: folder }]);
    const child = link.spawn(process.execPath, ["-e", "process.stdout.write(Buffer.alloc(1024*1024, 65)); process.stdin.on('data', (d) => process.stdout.write(d))"], { cwd: os.tmpdir(), prepare: noPrepare() });
    child.stdin.end(Buffer.alloc(300 * 1024, 66));
    const { stdout } = await collect(child);
    assert.equal(stdout.length, 1024 * 1024 + 300 * 1024);
    assert.ok(Math.max(...seen.map((frame) => frame.bytes)) <= 64 * 1024, `largest frame ${Math.max(...seen.map((frame) => frame.bytes))} bytes`);
    for (const frame of seen) assert.ok(seen.filter((other) => other.at >= frame.at && other.at < frame.at + 1000).length <= 250, "more than 250 frames in one second");
  } finally { link.close(); tap.close(); executor.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("a reconnect sends the remaining frames without waiting behind the dead socket", async () => {
  const executor = await startExecutor({ shared: true });
  const link = new ExecutorLink("run-large-replay", directTarget(executor.url), [30]);
  try {
    await link.connect();
    const socket = () => (link as unknown as { ws: { terminate(): void } }).ws;
    const original = socket();
    // More than one send window. The old queue must be discarded before replay.
    const replies = Array.from({ length: 650 }, () => link.alias([]));
    original.terminate();
    for (let i = 0; i < 100 && (!socket() || socket() === original); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(socket() && socket() !== original);
    const { paced } = link as unknown as { paced: { queue: { ws: unknown }[] } };
    const stale = paced.queue.filter(frame => frame.ws === original).length;
    await Promise.all(replies);
    assert.equal(stale, 0);
  } finally { link.close(); executor.stop(); }
});

test("the executor acknowledges worktree files while the release installs", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentcore-setup-"));
  const port = await freePort();
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "1.0.0" }));
  const archive = execFileSync("tar", ["-czf", "-", "-C", dir, "package.json"]);
  const mock = path.join(dir, "mock.mjs");
  writeFileSync(mock, `
    import { createHash } from "node:crypto";
    const archive = Buffer.from("${archive.toString("base64")}", "base64");
    globalThis.fetch = async url => new Response(url.endsWith(".sha256")
      ? createHash("sha256").update(archive).digest("hex") : archive);
  `);
  writeFileSync(path.join(dir, "npm"), '#!/bin/sh\nif [ "$1" = ci ]; then touch "$MARKER"; sleep 2; fi\n', { mode: 0o755 });
  const marker = path.join(dir, "installing");
  const child = spawn(process.execPath, ["--import", mock, path.resolve("agentcore/executor/server.mjs")], {
    env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH, PORT: String(port), MARKER: marker,
      AGENTCORE_APP_DIR: path.join(dir, "app"), AGENTCORE_EXECUTOR_SHARED_FS: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const link = new ExecutorLink("run-installing", directTarget(`ws://127.0.0.1:${port}/ws`), [], { version: "1.0.0" });
  try {
    await once(child.stdout!, "data");
    await link.connect();
    for (let i = 0; i < 150 && !existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(existsSync(marker));
    await link.put([{ local: marker, remote: path.join(dir, "received") }]);
    assert.ok(existsSync(path.join(dir, "received")));
    const manifest = path.join(dir, "app/package.json");
    assert.equal(existsSync(manifest), false);
    // The first ACP request travels immediately after spawn, even when setup is still running.
    const worker = link.spawn(process.execPath, ["-e",
      "process.stdin.pipe(process.stdout); setTimeout(() => process.exit(2), 1500).unref()", manifest],
      { cwd: dir, prepare: noPrepare() });
    worker.stdin.end("initialize");
    const response = await collect(worker);
    assert.ok(existsSync(manifest));
    assert.equal(response.stdout, "initialize");
    assert.equal(response.code, 0);
  } finally {
    link.close();
    child.kill();
    await once(child, "close");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the VM GitHub helper survives owner-only credential overrides", async () => {
  const executor = await startExecutor({ shared: true });
  const link = new ExecutorLink("run-git", directTarget(executor.url));
  try {
    await link.connect();
    const env = {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: "!/owner/helper",
      GIT_CONFIG_KEY_2: "fetch.prune", GIT_CONFIG_VALUE_2: "true",
      JOINT_BOB_GITHUB_TOKENS: "/owner/tokens",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const child = link.spawn("git", ["config", "--list"], { cwd: os.tmpdir(), prepare: noPrepare(env) });
    const result = await collect(child);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /fetch.prune=true/);
    assert.doesNotMatch(result.stdout, /credential.*helper/);
  } finally { link.close(); executor.stop(); }
});

test("a run keeps the same executor across harness switches and releases every segment", async () => {
  const { RemoteRun, remoteRunFor } = await import("../src/agentcore/runs.js");
  const run = new RemoteRun({} as ExecutorLink, os.tmpdir());
  run.bind("project", "original");
  try {
    run.bindSegment("project", "next");
    assert.equal(remoteRunFor("project", "next"), run);
    assert.equal(remoteRunFor("project", "original"), run);
    assert.equal(remoteRunFor("other", "next"), undefined);
  } finally {
    run.unbind("project", "original");
  }
  assert.equal(remoteRunFor("project", "original"), undefined);
  assert.equal(remoteRunFor("project", "next"), undefined);
});
