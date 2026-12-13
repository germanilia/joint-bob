import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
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
    writeFileSync(path.join(local, "src/a.txt"), "alpha");
    writeFileSync(path.join(local, "empty"), "");
    writeFileSync(path.join(local, "node_modules/dep/index.js"), "skipped");
    await link.connect();
    await link.put([{ local, remote }]);
    assert.equal(readFileSync(path.join(remote, "src/a.txt"), "utf8"), "alpha");
    assert.equal(existsSync(path.join(remote, "empty")), true);
    assert.equal(existsSync(path.join(remote, "node_modules")), false);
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
