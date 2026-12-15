// The microVM side of a Joint Bob automation run on AgentCore Runtime (docs/AGENTCORE-AUTOMATIONS-PLAN.md).
//
// One owner machine connects to /ws and drives everything: it sends the run's files, starts the agent process, writes
// its stdin and reads its output. The agent's loopback calls to Joint Bob (model proxy, guardian, tools) are tunnelled
// back to the owner as plain TCP, so every address the owner put in the agent's environment works unchanged.
//
// The link is reliable across reconnects: frames that carry `n` are numbered, kept until the peer acknowledges them and
// replayed after a reconnect. If the owner does not return within OWNER_GRACE_MS the run is cancelled.
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync, createReadStream, lstatSync, rmSync, writeSync } from "node:fs";
import { WebSocketServer } from "ws";

const runFile = promisify(execFile);
const PORT = Number(process.env.PORT || 8080);
// Tests: the owner and this process share one disk and one network, so files, aliases and tunnels are left alone.
const SHARED_FS = process.env.AGENTCORE_EXECUTOR_SHARED_FS === "1";
const OWNER_GRACE_MS = Number(process.env.AGENTCORE_OWNER_GRACE_MS || 120_000);
const FIRST_OWNER_MS = Number(process.env.AGENTCORE_FIRST_OWNER_MS || 600_000);
const APP_DIR = process.env.AGENTCORE_APP_DIR || "/opt/joint-bob";
const EXECUTOR_DIR = path.dirname(fileURLToPath(import.meta.url));
// The owner's release is downloaded and verified at run start, exactly like scripts/install.sh: both assets come from
// the same GitHub release. A dev checkout with unreleased changes has no archive to install.
const RELEASE_BASE = "https://github.com/germanilia/joint-bob-releases/releases/download";
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
// The app root. In the real microVM the owner's release is installed here at run start; on a shared filesystem the
// executor runs from the checkout itself, so its own folder holds the scripts and compiled app.
const APP_ROOT = SHARED_FS ? EXECUTOR_DIR : APP_DIR;
// The harness CLI a spawned command needs, installed at run start by agentcore/install-harnesses.mjs.
const HARNESS_BY_CMD = { claude: "claude", codex: "codex", "kiro-cli": "kiro", agy: "antigravity" };
const ALIAS_TARGETS = { node: () => process.execPath, claude: () => findOnPath("claude"), app: () => APP_DIR };
// AgentCore closes a WebSocket on a frame over 64 KB or more than 250 frames a second: data travels in 32 KB pieces, paced below that rate.
const CHUNK_BYTES = 32 * 1024;
const FRAMES_PER_SECOND = 200;
const paced = { queue: [], sent: 0, windowStart: 0, timer: null };
/** Frames leave in order, at most FRAMES_PER_SECOND of them each second; the rest wait their turn. */
function transmit(ws, text) { paced.queue.push({ ws, text }); drain(); }
function drain() {
  const now = Date.now();
  if (now - paced.windowStart >= 1000) { paced.windowStart = now; paced.sent = 0; }
  while (paced.queue.length && paced.sent < FRAMES_PER_SECOND) {
    const { ws, text } = paced.queue.shift();
    if (ws.readyState === 1) ws.send(text);
    paced.sent += 1;
  }
  if (paced.queue.length && !paced.timer) paced.timer = setTimeout(() => { paced.timer = null; drain(); }, paced.windowStart + 1000 - now + 1);
}
function* pieces(data) { for (let at = 0; at < data.length; at += CHUNK_BYTES) yield data.subarray(at, at + CHUNK_BYTES); }
const MAX_TRANSFER_BYTES = 1024 * 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".venv", "__pycache__", ".joint-bob-worktree", ".git"]);

const run = {
  id: null, ws: null, seq: 0, outbox: [], recv: 0, unacked: 0, grace: null,
  version: null, codexVersion: null, app: null, harnesses: new Map(),
  lastSync: 0, children: new Map(), starting: new Map(), listeners: new Map(), tunnels: new Map(), nextTunnel: 1, transfers: new Map(),
};

process.stdout.on("error", () => {});
process.stderr.on("error", () => {});
function log(...parts) { console.log(new Date().toISOString(), ...parts); }
function findOnPath(name) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) { const file = path.join(dir, name); if (existsSync(file)) return file; }
  throw new Error(`${name} is not installed in this image`);
}

// ---- link ------------------------------------------------------------------------------------------------------
/** A numbered frame: kept until the owner acknowledges it, sent now when the owner is connected. */
function send(frame) {
  frame.n = ++run.seq;
  const text = JSON.stringify(frame);
  run.outbox.push({ n: frame.n, text });
  if (run.ws) transmit(run.ws, text);
}
/** A frame that is not replayed: acknowledgements and the tunnel, whose connections end with the socket. */
function control(frame) { if (run.ws) transmit(run.ws, JSON.stringify(frame)); }
function trimOutbox(peerRecv) { while (run.outbox.length && run.outbox[0].n <= peerRecv) run.outbox.shift(); }

// AgentCore closes a quiet link after a minute, even while a model is working.
setInterval(() => control({ t: "ack", recv: run.recv }), 25_000).unref();

function attach(ws, hello) {
  if (run.id && run.id !== hello.run) { ws.close(4409, "This microVM belongs to another run"); return false; }
  run.id = hello.run;
  run.version = typeof hello.version === "string" ? hello.version : null;
  run.codexVersion = typeof hello.codexVersion === "string" ? hello.codexVersion : null;
  clearTimeout(run.grace); run.grace = null;
  if (run.ws && run.ws !== ws) run.ws.terminate();
  paced.queue.length = 0; // Replay only unacknowledged frames on the new connection.
  run.ws = ws;
  if (run.version || SHARED_FS) ensureApp();
  trimOutbox(hello.recv);
  ws.send(JSON.stringify({ t: "ready", recv: run.recv }));
  for (const frame of run.outbox) transmit(ws, frame.text);
  log("owner connected", `resumed from ${hello.recv}`);
  return true;
}

function ownerLost(ws) {
  if (run.ws !== ws) return;
  run.ws = null;
  for (const socket of run.tunnels.values()) socket.destroy();
  run.tunnels.clear();
  if (!run.id) return;
  log(`owner connection lost; cancelling the run in ${OWNER_GRACE_MS} ms unless it returns`);
  run.grace = setTimeout(() => { log("owner did not return; cancelling"); finish(1); }, OWNER_GRACE_MS);
}

function finish(code) {
  for (const child of run.children.values()) child.kill("SIGKILL");
  setTimeout(() => process.exit(code), 200);
}

// ---- run start -------------------------------------------------------------------------------------------------
async function fetchBytes(url) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    } catch (error) {
      if (attempt >= 3) throw error;
      writeSync(2, `${url}: ${error.message}; attempt ${attempt} of 3 failed\n`);
      await new Promise((resolve) => setTimeout(resolve, 10_000 * attempt));
      continue;
    }
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
}

/** Installs the owner's Joint Bob release into APP_DIR: download, verify against the release's checksum, dependencies.
  * One promise per run, so every process that needs the app awaits the same install and a finished install is free. */
function ensureApp() {
  run.app ??= (async () => {
    if (SHARED_FS) return;
    const version = run.version;
    if (!version) throw new Error("The owner did not say which Joint Bob release to install");
    if (existsSync(path.join(APP_DIR, "package.json")) && JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8")).version === version) {
      log(`Joint Bob ${version} already installed`);
      return;
    }
    log(`installing Joint Bob ${version}`);
    send({ t: "log", s: `Installing Joint Bob ${version}` });
    const base = `${RELEASE_BASE}/v${version}`;
    const [archive, checksumBody] = await Promise.all([fetchBytes(`${base}/joint-bob.tar.gz`), fetchBytes(`${base}/joint-bob.tar.gz.sha256`)]);
    if (archive.length > MAX_ARCHIVE_BYTES) throw new Error("The release archive is too large");
    const digest = String(checksumBody).split(/\s+/)[0]?.trim().toLowerCase() ?? "";
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Release checksum file is invalid");
    if (createHash("sha256").update(archive).digest("hex") !== digest) throw new Error("Downloaded release checksum mismatch");
    const stage = `${APP_DIR}.new`;
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    const archivePath = path.join(stage, "joint-bob.tar.gz");
    writeFileSync(archivePath, archive);
    // Keep receiving worktree files and answering /ping throughout startup.
    await runFile("tar", ["-xzf", archivePath, "-C", stage]);
    rmSync(archivePath, { force: true });
    const entries = readdirSync(stage, { withFileTypes: true });
    const root = entries.length === 1 && entries[0].isDirectory() ? path.join(stage, entries[0].name) : stage;
    const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    if (manifest.version !== version) throw new Error(`Release archive is version ${manifest.version}, expected ${version}`);
    log(`verified ${version}; installing dependencies`);
    // The same install scripts/install-service.sh performs on a machine: dependencies from the shipped lockfile, then
    // the compile (the archive carries no dist). The compiler's heap matches the installer's on a small machine.
    const npmEnv = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, "--max-old-space-size=3072"].filter(Boolean).join(" ") };
    await runFile("npm", ["ci", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org"], { cwd: root, env: npmEnv });
    await runFile("npm", ["run", "build"], { cwd: root, env: npmEnv });
    rmSync(APP_DIR, { recursive: true, force: true });
    renameSync(root, APP_DIR);
    rmSync(stage, { recursive: true, force: true });
    log(`installed Joint Bob ${version}`);
    send({ t: "log", s: `Installed Joint Bob ${version}` });
  })();
  return run.app;
}

/** Installs one harness CLI with Joint Bob's own installer (agentcore/install-harnesses.mjs). One promise per harness. */
function ensureHarness(name) {
  let pending = run.harnesses.get(name);
  if (!pending) {
    pending = (async () => {
      if (SHARED_FS) return;
      send({ t: "log", s: `Installing the ${name} CLI` });
      const args = [path.join(EXECUTOR_DIR, "install-harnesses.mjs"), name];
      if (name === "codex") {
        if (!run.codexVersion) throw new Error("Codex needs the owner's pinned version, which the owner did not send");
        args.push(run.codexVersion);
      }
      const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
      let tail = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { tail = (tail + data).slice(-4000); send({ t: "log", s: String(data).slice(-2000) }); });
      const code = await new Promise((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
      if (code !== 0) throw new Error(`The ${name} CLI install failed: ${tail.trim()}`);
      send({ t: "log", s: `Installed the ${name} CLI` });
    })();
    run.harnesses.set(name, pending);
  }
  return pending;
}

// ---- files -----------------------------------------------------------------------------------------------------
function receiveFile(frame) {
  if (SHARED_FS) return;
  const transfer = run.transfers.get(frame.id) ?? { bytes: 0, started: new Set() };
  run.transfers.set(frame.id, transfer);
  transfer.bytes += frame.d.length;
  if (transfer.bytes > MAX_TRANSFER_BYTES * 1.4) throw new Error("The run's files are too large");
  if (frame.dir) { mkdirSync(frame.p, { recursive: true, mode: frame.m }); return; }
  // Written synchronously, so every file is complete before the transfer is acknowledged and the sync marker is taken.
  if (!transfer.started.has(frame.p)) {
    mkdirSync(path.dirname(frame.p), { recursive: true });
    writeFileSync(frame.p, "", { mode: frame.m });
    transfer.started.add(frame.p);
  }
  if (frame.d) appendFileSync(frame.p, Buffer.from(frame.d, "base64"));
}

/** Files and directories under `root` changed after `since`. Symbolic links and installed dependencies are never sent. */
function* changedFiles(root, since) {
  let entries;
  try {
    const info = lstatSync(root);
    if (info.isFile()) { if (Math.floor(info.mtimeMs) > since) yield root; return; }
    entries = readdirSync(root, { withFileTypes: true });
  } catch { return; }
  for (const entry of entries) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) yield* changedFiles(full, since);
    else if (entry.isFile() && Math.floor(statSync(full).mtimeMs) > since) yield full;
  }
}

async function sendFiles(id, files) {
  let total = 0;
  for (const file of files) {
    const mode = statSync(file).mode & 0o777;
    let sent = false;
    for await (const chunk of createReadStream(file, { highWaterMark: CHUNK_BYTES })) {
      total += chunk.length;
      if (total > MAX_TRANSFER_BYTES) throw new Error("The changed files are too large to send back");
      send({ t: "file", id, p: file, m: mode, d: chunk.toString("base64"), e: false });
      sent = true;
    }
    send({ t: "file", id, p: file, m: mode, d: "", e: true, empty: !sent });
  }
  send({ t: "xfer-end", id });
}

// ---- tunnel ----------------------------------------------------------------------------------------------------
function listenOn(port) {
  if (SHARED_FS || run.listeners.has(port)) return;
  const server = net.createServer((socket) => {
    if (!run.ws) { socket.destroy(); return; }
    const id = String(run.nextTunnel++);
    run.tunnels.set(id, socket);
    control({ t: "tcp-open", id, port });
    socket.on("data", (data) => { for (const piece of pieces(data)) control({ t: "tcp-data", id, d: piece.toString("base64") }); });
    socket.on("close", () => { if (run.tunnels.delete(id)) control({ t: "tcp-close", id }); });
    socket.on("error", () => {});
  });
  server.listen(port, "127.0.0.1");
  run.listeners.set(port, server);
}

// ---- process ---------------------------------------------------------------------------------------------------
function install(frame) {
  const done = (ok, error) => { run.lastSync = Date.now(); send({ t: "install-done", id: frame.id, ok, ...(error ? { error } : {}) }); };
  const has = (name) => existsSync(path.join(frame.cwd, name));
  const command = has("pnpm-lock.yaml") ? ["corepack", ["pnpm", "install", "--frozen-lockfile"]]
    : has("yarn.lock") ? ["corepack", ["yarn", "install", "--immutable"]]
    : has("package-lock.json") ? ["npm", ["ci"]]
    : has("package.json") ? ["npm", ["install"]] : null;
  if (!command) { done(true); return; }
  send({ t: "log", s: `Installing dependencies: ${command[0]} ${command[1].join(" ")}` });
  const child = spawn(command[0], command[1], { cwd: frame.cwd, env: { ...process.env, ...frame.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { tail = (tail + data).slice(-4000); send({ t: "log", s: String(data).slice(-2000) }); });
  child.on("error", (error) => done(false, error.message));
  child.on("close", (code) => done(code === 0, code === 0 ? undefined : `${command[0]} exited with code ${code}: ${tail.trim()}`));
}

function ensureTrust(env, cwd) {
  const configDir = env.CLAUDE_CONFIG_DIR;
  if (!configDir) return;
  mkdirSync(configDir, { recursive: true });
  const file = path.join(configDir, ".claude.json");
  const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  config.hasCompletedOnboarding = true;
  config.projects = { ...config.projects, [cwd]: { ...config.projects?.[cwd], hasTrustDialogAccepted: true } };
  writeFileSync(file, JSON.stringify(config));
}

// The owner clears GitHub helpers and may install a local script. Here the clone uses gh instead.
function removeOwnerGitHelpers(env) {
  delete env.JOINT_BOB_GITHUB_TOKENS;
  if (!env.GIT_CONFIG_COUNT) return;
  let kept = 0;
  for (let i = 0; i < Number(env.GIT_CONFIG_COUNT); i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`];
    const value = env[`GIT_CONFIG_VALUE_${i}`];
    delete env[`GIT_CONFIG_KEY_${i}`];
    delete env[`GIT_CONFIG_VALUE_${i}`];
    if (key === "credential.https://github.com.helper") continue;
    env[`GIT_CONFIG_KEY_${kept}`] = key;
    env[`GIT_CONFIG_VALUE_${kept}`] = value;
    kept++;
  }
  env.GIT_CONFIG_COUNT = String(kept);
}

async function startChild(frame) {
  const base = path.basename(frame.cmd);
  const harness = HARNESS_BY_CMD[base];
  if (harness) ensureHarness(harness);
  // The app folder must exist for the harnesses' helper scripts and for anything that runs the app itself, such as
  // the Pi worker. Plain processes the run needs early (git, the attach script) start while the install is under way.
  if (harness || (base === "node" && frame.args.some((arg) => typeof arg === "string" && arg.startsWith(APP_DIR)))) await ensureApp();
  if (harness) await run.harnesses.get(harness);
  for (const port of frame.ports) listenOn(port);
  const command = base === "claude" ? findOnPath("claude") : frame.cmd;
  // Claude refuses bypassPermissions as root unless it is told it runs in a sandbox, which a microVM is.
  const env = { PATH: process.env.PATH, HOME: os.homedir(), IS_SANDBOX: "1", ...frame.env };
  removeOwnerGitHelpers(env);
  // The owner's per-turn config folder does not exist here. One stable folder keeps the transcript between turns.
  if (!SHARED_FS) { env.CLAUDE_CONFIG_DIR = path.join(os.homedir(), ".claude"); ensureTrust(env, frame.cwd); }
  const child = spawn(command, frame.args, { cwd: frame.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  run.children.set(frame.cid, child);
  child.stdin.on("error", () => {});
  child.stdout.on("data", (data) => { for (const piece of pieces(data)) send({ t: "out", cid: frame.cid, s: "stdout", d: piece.toString("base64") }); });
  child.stderr.on("data", (data) => { for (const piece of pieces(data)) send({ t: "out", cid: frame.cid, s: "stderr", d: piece.toString("base64") }); });
  child.on("error", (error) => { run.children.delete(frame.cid); send({ t: "exit", cid: frame.cid, code: null, signal: null, error: error.message }); });
  child.on("close", (code, signal) => { run.children.delete(frame.cid); send({ t: "exit", cid: frame.cid, code, signal }); });
}

// ---- supervisor ------------------------------------------------------------------------------------------------
// The same supervisor a machine runs, here so the agent's shell, background tasks and the Tasks panel behave as at home.
const TASK_DIR = process.env.AGENTCORE_TASK_DIR || path.join(os.homedir(), ".joint-bob");
let supervisor;
function ensureSupervisor() {
  supervisor ??= new Promise((resolve, reject) => {
    mkdirSync(TASK_DIR, { recursive: true, mode: 0o700 });
    const child = spawn(process.execPath, [path.join(APP_ROOT, "scripts/joint-bob-supervisor.mjs"), "--data-dir", TASK_DIR, "--app", path.join(EXECUTOR_DIR, "idle.mjs"), "--cwd", os.homedir()], { stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`The supervisor exited (${code})`)));
  });
  return supervisor;
}

/** The variables that make the agent's shell and task commands use this microVM's supervisor, for one conversation. */
async function taskEnvironment(identity) {
  await ensureSupervisor();
  const { mintTaskToken } = await import(path.join(APP_ROOT, "scripts/supervisor-client.mjs"));
  const shell = path.join(APP_ROOT, "bin/joint-bob-bash.mjs");
  return {
    JOINT_BOB_TASK_DATA_DIR: TASK_DIR, JOINT_BOB_TASK_SOCKET: path.join(TASK_DIR, "supervisor.sock"), JOINT_BOB_TASK_TOKEN: mintTaskToken(TASK_DIR, identity),
    JOINT_BOB_TASK_CLI: path.join(APP_ROOT, "bin/joint-bob-task.mjs"), JOINT_BOB_TASK_SHELL: shell, CLAUDE_CODE_SHELL: shell, KIRO_CHAT_SHELL: shell,
  };
}

/** What the owner's Tasks panel asks of the supervisor here: the same list, task, output and stop it asks of its own. */
async function taskOperation({ action, identities, ...rest }) {
  await ensureSupervisor();
  const client = await import(path.join(APP_ROOT, "scripts/supervisor-client.mjs"));
  const tasks = await import(path.join(APP_ROOT, "dist/background-tasks.js"));
  if (action === "list") return tasks.readBackgroundTasks(TASK_DIR, identities, rest.limit, rest.before);
  const identity = tasks.readBackgroundTaskIdentity(TASK_DIR, rest.id);
  if (!identity || !identities.includes(identity)) throw new Error("Background task not found");
  const control = client.readSupervisorControl(TASK_DIR);
  return client.requestSupervisor(control.socketPath, control.token, { action: action === "get" ? "task" : action, id: rest.id, offset: rest.offset, limit: rest.limit });
}

async function rpc(frame) {
  try {
    await ensureApp();
    const result = frame.op === "task-env" ? await taskEnvironment(frame.body.identity) : frame.op === "task-op" ? await taskOperation(frame.body) : (() => { throw new Error(`Unknown request ${frame.op}`); })();
    send({ t: "rpc-done", id: frame.id, ok: true, result });
  } catch (error) { send({ t: "rpc-done", id: frame.id, ok: false, error: error.message }); }
}

function makeAliases(links) {
  if (SHARED_FS) return;
  for (const { from, to } of links) {
    const target = ALIAS_TARGETS[to]();
    mkdirSync(path.dirname(from), { recursive: true });
    try { lstatSync(from); rmSync(from, { recursive: true, force: true }); } catch { /* nothing there */ }
    symlinkSync(target, from);
  }
}

// ---- frames from the owner -------------------------------------------------------------------------------------
async function handle(frame) {
  // The CLI can still be installing when its first stdin or kill frame arrives.
  if (frame.cid && run.starting.has(frame.cid)) await run.starting.get(frame.cid);
  switch (frame.t) {
    case "file": receiveFile(frame); break;
    case "xfer-end": run.transfers.delete(frame.id); run.lastSync = Date.now(); send({ t: "xfer-done", id: frame.id }); break;
    case "alias": {
      // The claude alias points at the CLI on PATH, so it can only be made once the CLI is installed.
      if (frame.links.some((link) => link.to === "claude")) await ensureHarness("claude");
      makeAliases(frame.links);
      send({ t: "alias-done", id: frame.id });
      break;
    }
    case "harness": ensureHarness(frame.name); break;
    case "install": install(frame); break;
    case "spawn": {
      const started = startChild(frame);
      run.starting.set(frame.cid, started);
      try { await started; } finally { run.starting.delete(frame.cid); }
      break;
    }
    case "rpc": void rpc(frame); break;
    case "stdin": run.children.get(frame.cid)?.stdin.write(Buffer.from(frame.d, "base64")); break;
    case "stdin-end": run.children.get(frame.cid)?.stdin.end(); break;
    case "kill": run.children.get(frame.cid)?.kill(frame.signal || "SIGTERM"); break;
    case "pull": {
      const since = run.lastSync;
      run.lastSync = Date.now();
      const files = SHARED_FS ? [] : frame.roots.flatMap((root) => [...changedFiles(root, since)]);
      await sendFiles(frame.id, files);
      break;
    }
    case "bye": log("owner finished the run"); finish(0); break;
    default: throw new Error(`Unknown frame ${frame.t}`);
  }
}

// ---- server ----------------------------------------------------------------------------------------------------
const server = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/ping") {
    response.writeHead(200, { "content-type": "application/json" });
    // The run holds the microVM while an owner is connected, even between turns.
    response.end(JSON.stringify({ status: run.ws || run.children.size ? "HealthyBusy" : "Healthy", time_of_last_update: Math.floor(Date.now() / 1000) }));
    return;
  }
  if (request.method === "POST" && request.url?.startsWith("/invocations")) { request.resume(); response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true })); return; }
  response.writeHead(404).end();
});

const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 64 * 1024 * 1024 });
wss.on("connection", (ws) => {
  let attached = false, quiet = 0;
  ws.on("message", async (raw) => {
    let frame;
    try {
      frame = JSON.parse(String(raw));
      if (!attached) {
        if (frame.t !== "hello") throw new Error("Expected hello");
        attached = attach(ws, frame);
        return;
      }
      if (frame.t === "ack") { trimOutbox(frame.recv); return; }
      if (frame.t === "tcp-data") { run.tunnels.get(frame.id)?.write(Buffer.from(frame.d, "base64")); return; }
      if (frame.t === "tcp-close") { run.tunnels.get(frame.id)?.destroy(); run.tunnels.delete(frame.id); return; }
      if (typeof frame.n === "number") {
        if (frame.n <= run.recv) return;
        run.recv = frame.n;
        if (++quiet % 32 === 0) control({ t: "ack", recv: run.recv });
      }
      await handle(frame);
      if (frame.n && frame.t !== "file") control({ t: "ack", recv: run.recv });
    } catch (error) {
      log("frame failed", error.message);
      if (frame?.n) send({ t: "error", for: frame.t, id: frame.id, cid: frame.cid, message: error.message });
    }
  });
  ws.on("close", () => ownerLost(ws));
  ws.on("error", () => {});
});

server.listen(PORT, "0.0.0.0", () => log(`executor listening on ${PORT}${SHARED_FS ? " (shared filesystem)" : ""}`));
setTimeout(() => { if (!run.id) { log("no owner connected; exiting"); finish(1); } }, FIRST_OWNER_MS).unref();
process.on("SIGTERM", () => finish(0));
