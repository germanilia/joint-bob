// The owner side of an automation run on AgentCore Runtime (docs/AGENTCORE-AUTOMATIONS-PLAN.md).
//
// One WebSocket to the executor in the microVM (agentcore/executor/server.mjs) carries the agent process's stdio, the
// run's files and a plain TCP tunnel for the agent's loopback calls back to this machine. Numbered frames survive a
// reconnect: both sides keep what the other has not acknowledged and replay it. A run whose link cannot be restored
// after a few attempts is cancelled.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync, createReadStream } from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import type WebSocket from "ws";

/** Opens one authenticated socket to the executor. Called again for every reconnect. */
export interface ExecutorTarget {
  open(): Promise<WebSocket>;
  /** Ends the microVM session from the outside, for a run that cannot be reached any more. */
  stop?(): Promise<void>;
}

/** A folder or file on this machine and where it lives in the microVM. */
export interface FileMapping { local: string; remote: string }

export const RECONNECT_DELAYS_MS = [1_000, 3_000, 8_000];
// AgentCore closes a WebSocket on a frame over 64 KB or more than 250 frames a second: data travels in 32 KB pieces, paced below that rate.
const CHUNK_BYTES = 32 * 1024;
const FRAMES_PER_SECOND = 200;

/** Frames leave in order, at most FRAMES_PER_SECOND of them each second; the rest wait their turn. */
class PacedSocket {
  private readonly queue: Array<{ ws: WebSocket; text: string }> = [];
  private sent = 0;
  private windowStart = 0;
  private timer: NodeJS.Timeout | undefined;
  disconnect(): void { this.queue.length = 0; }
  send(ws: WebSocket, text: string): void { this.queue.push({ ws, text }); this.drain(); }
  private drain(): void {
    const now = Date.now();
    if (now - this.windowStart >= 1000) { this.windowStart = now; this.sent = 0; }
    while (this.queue.length && this.sent < FRAMES_PER_SECOND) {
      const { ws, text } = this.queue.shift()!;
      if (ws.readyState === 1) ws.send(text);
      this.sent += 1;
    }
    if (this.queue.length && !this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.drain(); }, this.windowStart + 1000 - now + 1);
  }
}

/** A buffer in pieces that fit one frame. */
function* pieces(data: Buffer): Generator<Buffer> { for (let at = 0; at < data.length; at += CHUNK_BYTES) yield data.subarray(at, at + CHUNK_BYTES); }
const MAX_TRANSFER_BYTES = 1024 * 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".venv", "__pycache__", ".joint-bob-worktree", ".joint-bob-baseline", ".git"]);

interface Frame { t: string; n?: number; [key: string]: unknown }
interface Pending<T = void> { resolve: (value: T) => void; reject: (error: Error) => void }

export class RemoteChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  /** No local process exists, so nothing here may be signalled by pid. */
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly remote = { stop: () => this.stop() };
  private chain: Promise<void>;
  private exited = false;

  constructor(private readonly link: ExecutorLink, readonly cid: string, start: () => Promise<void>) {
    super();
    this.chain = start().then(() => undefined, (error: Error) => this.finish(null, null, error.message));
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => { this.chain = this.chain.then(() => this.exited ? undefined : [...pieces(chunk)].forEach((piece) => link.send({ t: "stdin", cid, d: piece.toString("base64") }))); done(); },
      final: (done) => { this.chain = this.chain.then(() => this.exited ? undefined : link.send({ t: "stdin-end", cid })); done(); },
    });
  }

  /** Output frames, in order, from the executor. */
  push(stream: "stdout" | "stderr", data: Buffer): void { this[stream].write(data); }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    if (this.exited) return false;
    this.chain = this.chain.then(() => this.exited ? undefined : this.link.send({ t: "kill", cid: this.cid, signal }));
    return true;
  }

  /** Ends the process and returns once it is gone. */
  async stop(): Promise<void> {
    if (this.exited) return;
    const gone = new Promise<void>((resolve) => this.once("exit", () => resolve()));
    this.kill("SIGTERM");
    const killer = setTimeout(() => this.kill("SIGKILL"), 10_000);
    await gone;
    clearTimeout(killer);
  }

  finish(code: number | null, signal: NodeJS.Signals | null, error?: string): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code ?? (error ? 1 : null);
    this.signalCode = signal;
    if (error) this.emit("error", new Error(error));
    this.stdout.end();
    this.stderr.end();
    const ended = (stream: PassThrough) => stream.readableEnded ? Promise.resolve() : new Promise<void>((resolve) => { stream.once("end", () => resolve()); stream.resume(); });
    void Promise.all([ended(this.stdout), ended(this.stderr)]).then(() => { this.emit("exit", code, signal); this.emit("close", code, signal); });
  }
}

interface Download { mappings: FileMapping[]; files: Set<string>; bytes: number; failure?: Error }
interface Tunnel { socket: net.Socket; ready: Promise<void> }

export class ExecutorLink {
  /** Called with a tunnelled request's first bytes, before they reach this machine. The run syncs files here. */
  beforeTunnelRequest?: (port: number, firstChunk: Buffer) => Promise<void>;
  /** Called with the executor's progress lines, such as the dependency install. */
  onLog: (text: string) => void = () => {};
  /** Called once when the link is lost for good. */
  onFailed: (error: Error) => void = () => {};

  private ws: WebSocket | undefined;
  private seq = 0;
  private recv = 0;
  private outbox: Array<{ n: number; text: string }> = [];
  private tunnels = new Map<string, Tunnel>();
  private allowedPorts = new Set<number>();
  private pending = new Map<string, Pending>();
  private rpcs = new Map<string, Pending<unknown>>();
  private children = new Map<string, RemoteChild>();
  private downloads = new Map<string, Download>();
  private ready: ((recv: number) => void) | undefined;
  private received = 0;
  private closed = false;
  failure: Error | undefined;

  constructor(readonly runId: string, private readonly target: ExecutorTarget, private readonly reconnectDelaysMs = RECONNECT_DELAYS_MS, private readonly hello: Record<string, unknown> = {}) {}

  /** Connects and says hello. */
  async connect(): Promise<void> {
    const ws = await this.target.open();
    const executorRecv = new Promise<number>((resolve, reject) => {
      this.ready = resolve;
      ws.once("error", reject);
      ws.once("close", () => reject(new Error("The AgentCore executor closed the connection")));
    });
    ws.on("message", (raw) => this.onMessage(raw));
    ws.on("close", () => this.onClose(ws));
    ws.on("error", () => {});
    ws.send(JSON.stringify({ t: "hello", run: this.runId, recv: this.recv, ...this.hello }));
    const recv = await executorRecv;
    this.ws = ws;
    // What the executor has already received is not sent again.
    while (this.outbox.length && this.outbox[0].n <= recv) this.outbox.shift();
    for (const frame of this.outbox) this.paced.send(ws, frame.text);
  }

  private readonly paced = new PacedSocket();

  send(frame: Frame): void {
    if (this.failure) throw this.failure;
    frame.n = ++this.seq;
    const text = JSON.stringify(frame);
    this.outbox.push({ n: frame.n, text });
    if (this.ws) this.paced.send(this.ws, text);
  }

  private control(frame: Frame): void { if (this.ws) this.paced.send(this.ws, JSON.stringify(frame)); }

  private onClose(ws: WebSocket): void {
    if (ws !== this.ws || this.closed) return;
    this.ws = undefined;
    // Only the numbered outbox is replayed. Old socket writes must not consume the next send window.
    this.paced.disconnect();
    for (const { socket } of this.tunnels.values()) socket.destroy();
    this.tunnels.clear();
    void this.reconnect();
  }

  /** A few attempts to restore the link, then the run is cancelled. */
  private async reconnect(): Promise<void> {
    for (const delay of this.reconnectDelaysMs) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (this.closed) return;
      try { await this.connect(); return; } catch { /* try again */ }
    }
    this.fail(new Error("The connection to the AgentCore run was lost and could not be restored, so the run was cancelled"));
    void this.target.stop?.().catch(() => {});
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const pending of this.rpcs.values()) pending.reject(error);
    this.rpcs.clear();
    for (const child of this.children.values()) child.finish(null, null, error.message);
    this.onFailed(error);
  }

  private onMessage(raw: WebSocket.RawData): void {
    const frame = JSON.parse(String(raw)) as Frame;
    switch (frame.t) {
      case "ready": this.ready?.(frame.recv as number); return;
      case "ack": { const recv = frame.recv as number; while (this.outbox.length && this.outbox[0].n <= recv) this.outbox.shift(); return; }
      case "tcp-open": this.openTunnel(String(frame.id), Number(frame.port)); return;
      case "tcp-data": this.writeTunnel(String(frame.id), Buffer.from(String(frame.d), "base64")); return;
      case "tcp-close": this.tunnels.get(String(frame.id))?.socket.destroy(); this.tunnels.delete(String(frame.id)); return;
    }
    if (typeof frame.n === "number") {
      if (frame.n <= this.recv) return;
      this.recv = frame.n;
      if (++this.received % 32 === 0) this.control({ t: "ack", recv: this.recv });
    }
    try { this.dispatch(frame); } catch (error) { this.fail(error as Error); }
    if (frame.n && frame.t !== "file" && frame.t !== "out") this.control({ t: "ack", recv: this.recv });
  }

  private dispatch(frame: Frame): void {
    const id = String(frame.id ?? "");
    switch (frame.t) {
      case "out": this.children.get(String(frame.cid))?.push(frame.s as "stdout" | "stderr", Buffer.from(String(frame.d), "base64")); break;
      case "exit": this.children.get(String(frame.cid))?.finish(frame.code as number | null, frame.signal as NodeJS.Signals | null, frame.error as string | undefined); this.children.delete(String(frame.cid)); break;
      case "log": this.onLog(String(frame.s)); break;
      case "file": this.receiveFile(frame); break;
      case "xfer-end": this.finishDownload(id); break;
      case "xfer-done": case "alias-done": this.settle(id); break;
      case "rpc-done": {
        const rpc = this.rpcs.get(id);
        this.rpcs.delete(id);
        if (frame.ok) rpc?.resolve(frame.result); else rpc?.reject(new Error(String(frame.error)));
        break;
      }
      case "install-done": this.settle(id, frame.ok ? undefined : new Error(String(frame.error))); break;
      case "error": {
        const error = new Error(String(frame.message));
        if (this.pending.has(id)) this.settle(id, error);
        else if (frame.cid) this.children.get(String(frame.cid))?.finish(null, null, error.message);
        break;
      }
    }
  }

  private settle(id: string, error?: Error): void {
    const pending = this.pending.get(id);
    this.pending.delete(id);
    if (error) pending?.reject(error); else pending?.resolve();
  }

  private expect(id: string): Promise<void> { return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject })); }

  // ---- tunnel ----
  private openTunnel(id: string, port: number): void {
    if (!this.allowedPorts.has(port)) { this.control({ t: "tcp-close", id }); return; }
    const socket = net.connect(port, "127.0.0.1");
    const tunnel: Tunnel = { socket, ready: Promise.resolve() };
    this.tunnels.set(id, tunnel);
    let first = true;
    (tunnel as Tunnel & { port: number; first: () => boolean }).port = port;
    (tunnel as Tunnel & { first: () => boolean }).first = () => { const was = first; first = false; return was; };
    socket.on("data", (data) => { for (const piece of pieces(data)) this.control({ t: "tcp-data", id, d: piece.toString("base64") }); });
    socket.on("close", () => { if (this.tunnels.delete(id)) this.control({ t: "tcp-close", id }); });
    socket.on("error", () => {});
  }

  private writeTunnel(id: string, data: Buffer): void {
    const tunnel = this.tunnels.get(id) as (Tunnel & { port: number; first: () => boolean }) | undefined;
    if (!tunnel) return;
    // The first bytes of a request may need files brought up to date before this machine sees them.
    if (tunnel.first() && this.beforeTunnelRequest) tunnel.ready = tunnel.ready.then(() => this.beforeTunnelRequest!(tunnel.port, data));
    tunnel.ready = tunnel.ready.then(() => { tunnel.socket.write(data); }, () => { tunnel.socket.destroy(); });
  }

  // ---- files ----
  /** Sends files and folders to the microVM, each to its mapped path. Symbolic links and installed dependencies stay behind. */
  async put(mappings: FileMapping[]): Promise<void> {
    const id = randomUUID();
    const done = this.expect(id);
    let total = 0;
    for (const mapping of mappings) {
      for (const file of walk(mapping.local)) {
        const remote = path.join(mapping.remote, path.relative(mapping.local, file.path));
        if (file.directory) { this.send({ t: "file", id, p: remote, m: file.mode, dir: true, d: "", e: true }); continue; }
        for await (const chunk of createReadStream(file.path, { highWaterMark: CHUNK_BYTES }) as AsyncIterable<Buffer>) {
          total += chunk.length;
          if (total > MAX_TRANSFER_BYTES) throw new Error("The run's files are too large to send to AgentCore");
          this.send({ t: "file", id, p: remote, m: file.mode, d: chunk.toString("base64"), e: false });
        }
        this.send({ t: "file", id, p: remote, m: file.mode, d: "", e: true });
      }
    }
    this.send({ t: "xfer-end", id });
    await done;
  }

  /** Brings back what changed in the microVM since the last sync. Only paths under the mapped folders are ever written. */
  async pull(mappings: FileMapping[]): Promise<number> {
    const id = randomUUID();
    const done = this.expect(id);
    const download: Download = { mappings, files: new Set(), bytes: 0 };
    this.downloads.set(id, download);
    this.send({ t: "pull", id, roots: mappings.map((mapping) => mapping.remote) });
    await done;
    if (download.failure) throw download.failure;
    return download.files.size;
  }

  private receiveFile(frame: Frame): void {
    const download = this.downloads.get(String(frame.id));
    if (!download || download.failure) return;
    try {
      const local = localPath(download.mappings, String(frame.p));
      download.bytes += String(frame.d).length;
      if (download.bytes > MAX_TRANSFER_BYTES * 1.4) throw new Error("The changed files are too large to bring back");
      if (!download.files.has(local)) {
        mkdirSync(path.dirname(local), { recursive: true });
        assertInside(download.mappings, local);
        writeFileSync(local, "");
        download.files.add(local);
      }
      if (frame.d) appendFileSync(local, Buffer.from(String(frame.d), "base64"));
      if (frame.e) chmodSync(local, Number(frame.m) & 0o777);
    } catch (error) { download.failure = error as Error; }
  }

  private finishDownload(id: string): void {
    this.settle(id);
    setImmediate(() => this.downloads.delete(id));
  }

  // ---- process ----
  /** Links names on this machine (the node binary, the app folder) to the executor's own, so absolute paths in arguments resolve there. */
  async alias(links: Array<{ from: string; to: "node" | "claude" | "app" }>): Promise<void> {
    const id = randomUUID();
    const done = this.expect(id);
    this.send({ t: "alias", id, links });
    await done;
  }

  /** Asks the executor to do something that needs its own machine and answers with the result: the supervisor in the microVM. */
  rpc(op: string, body: unknown): Promise<unknown> {
    const id = randomUUID();
    const done = new Promise<unknown>((resolve, reject) => this.rpcs.set(id, { resolve, reject }));
    this.send({ t: "rpc", id, op, body });
    return done;
  }

  /** Installs the project's dependencies in the microVM. */
  async install(cwd: string, env: Record<string, string>): Promise<void> {
    const id = randomUUID();
    const done = this.expect(id);
    this.send({ t: "install", id, cwd, env });
    await done;
  }

  /** `prepare` runs first (files, credentials) and names the environment and the loopback ports the process may tunnel to.
  * `harness` names the harness CLI the process runs, so the executor installs it while the preparation is still under way. */
  spawn(cmd: string, args: string[], options: { cwd: string; harness?: string; prepare: () => Promise<{ env: Record<string, string>; ports: number[] }> }): RemoteChild {
    const cid = randomUUID();
    const child: RemoteChild = new RemoteChild(this, cid, async () => {
      if (options.harness && options.harness !== "setup" && options.harness !== "pi") this.send({ t: "harness", name: options.harness });
      const { env, ports } = await options.prepare();
      for (const port of ports) this.allowedPorts.add(port);
      this.children.set(cid, child);
      this.send({ t: "spawn", cid, cmd, args, cwd: options.cwd, env, ports });
    });
    return child;
  }

  /** Ends the run: the executor stops its processes and exits. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { if (!this.failure) this.send({ t: "bye" }); } catch { /* already failed */ }
    for (const { socket } of this.tunnels.values()) socket.destroy();
    setTimeout(() => {
      this.ws?.close();
      // No reconnect follows a deliberate close. Release any waiting stop without inventing an exit code.
      for (const child of this.children.values()) child.finish(null, null);
      this.children.clear();
    }, 500).unref();
  }
}

function* walk(root: string): Generator<{ path: string; mode: number; directory: boolean }> {
  let info;
  try { info = lstatSync(root); } catch { return; }
  if (info.isSymbolicLink()) return;
  if (info.isFile()) { yield { path: root, mode: info.mode & 0o777, directory: false }; return; }
  if (!info.isDirectory()) return;
  yield { path: root, mode: info.mode & 0o777, directory: true };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    yield* walk(path.join(root, entry.name));
  }
}

function localPath(mappings: FileMapping[], remote: string): string {
  const resolved = path.resolve(remote);
  for (const mapping of mappings) {
    const base = path.resolve(mapping.remote);
    if (resolved === base) return path.resolve(mapping.local);
    if (resolved.startsWith(base + path.sep)) return path.join(path.resolve(mapping.local), path.relative(base, resolved));
  }
  throw new Error(`The microVM sent a file outside the run's folders: ${remote}`);
}

/** A symbolic link on this machine must not carry a write out of the mapped folders. */
function assertInside(mappings: FileMapping[], local: string): void {
  const real = realpathSync(path.dirname(local));
  for (const mapping of mappings) {
    const base = realpathSync(path.resolve(mapping.local));
    if (real === base || real.startsWith(base + path.sep)) return;
  }
  throw new Error(`Refusing to write outside the run's folders: ${local}`);
}
