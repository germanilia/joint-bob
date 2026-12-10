// Long-polling fallback for networks that block WebSockets (RELAY-PLAN.md D1).
//
// It carries the same binary frames as the WebSocket, as base64 in JSON over plain HTTPS.
// One "receive" request is always outstanding and the relay holds it until it has frames
// to deliver, so delivery is still pushed, not polled on a timer. Outgoing frames go in
// separate "send" requests, one at a time, so both directions stay in order.
//
// A machine that asks for acknowledgements (`new=1&acks=1`) keeps its session through a failed
// request. Each receive request says how many frames it has (`ack`), and the relay keeps every
// frame until then and answers from there (`first`); each send request numbers its first frame
// (`seq`), and the relay drops what it already has. A proxy's 502 or a request lost on a flaky
// network is then retried instead of closing the session and every channel in it. A relay
// that does not know `acks` answers without it, and the machine closes on a failure as before.
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_FRAME } from "./protocol.js";

export const POLL_PATH = "/api/relay/v1/poll";
const HOLD_MS = 25_000;
const IDLE_CLOSE_MS = 60_000;
const CLOSED_GRACE_MS = 30_000;
const MAX_FRAMES_PER_REQUEST = 64;
/** How long a machine with acknowledgements retries failed requests before it gives up on the session. */
const RETRY_WINDOW_MS = 30_000;
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 4_000;
const MAX_BODY = MAX_FRAMES_PER_REQUEST * Math.ceil(MAX_FRAME * 4 / 3 + 8) + 1024;
const UNTRUSTED_BODY = 64 * 1024;
const OPEN = 1;
const CLOSED = 3;

/** The parts of a ws WebSocket the relay and the machine runtime use. */
export interface FrameSocket extends EventEmitter {
  readonly readyState: number;
  send(frame: Buffer): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
}

// ------------------------------------------------------------ relay side

class PollSession extends EventEmitter implements FrameSocket {
  readyState = OPEN;
  /** Until the relay accepts the machine, it may send only small bodies (its authentication). */
  trusted = false;
  /** Frames for the machine. With acknowledgements they stay until the machine says it has them. */
  private readonly queue: Buffer[] = [];
  /** With acknowledgements: the number of the first frame in `queue`, and how many frames came from the machine. */
  private acks = false;
  private first = 0;
  private received = 0;

  /** Bytes waiting for the machine to collect, like a WebSocket's bufferedAmount. */
  get bufferedAmount(): number { return this.queue.reduce((total, frame) => total + frame.length, 0); }

  enableAcks(): void { this.acks = true; }

  trust(): void { this.trusted = true; }
  private held: ServerResponse | undefined;
  private holdTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private closeReason = "";

  constructor(readonly id: string, private readonly forget: (id: string) => void) {
    super();
    this.touch();
  }

  send(frame: Buffer): void {
    if (this.readyState !== OPEN) return;
    this.queue.push(Buffer.from(frame));
    this.flush();
  }

  close(_code?: number, reason = ""): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.closeReason = reason;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    // Frames sent just before closing (a refusal, say) still reach the machine: the session
    // stays until its next receive request collects them, or a grace period passes.
    this.flush();
    const grace = setTimeout(() => this.forget(this.id), CLOSED_GRACE_MS);
    grace.unref();
    this.emit("close");
  }

  terminate(): void { this.close(1006, "Terminated"); }

  /**
   * Frames from the machine, in order. `seq` numbers the first of them: a batch sent again after a lost answer
   * is not delivered twice. False when frames before `seq` never arrived, so the stream cannot go on.
   */
  receive(frames: Buffer[], seq?: number): boolean {
    if (this.readyState === CLOSED) return true;
    this.touch();
    let fresh = frames;
    if (this.acks) {
      const from = seq ?? this.received;
      if (from > this.received) return false;
      fresh = frames.slice(this.received - from);
      this.received += fresh.length;
    }
    for (const frame of fresh) this.emit("message", frame, true);
    return true;
  }

  /**
   * The machine's outstanding receive request: answered as soon as there is something to say. `ack` is how many
   * frames the machine has: those are dropped, and the rest, answered before or not, are answered from there.
   */
  hold(response: ServerResponse, ack?: number): void {
    if (this.acks && ack !== undefined) {
      const drop = Math.min(Math.max(0, ack - this.first), this.queue.length);
      this.queue.splice(0, drop);
      this.first += drop;
    }
    if (this.readyState !== CLOSED) this.touch();
    if (this.held) this.answer(this.held, []);
    this.held = response;
    response.on("close", () => { if (this.held === response) { this.held = undefined; if (this.holdTimer) clearTimeout(this.holdTimer); } });
    if (this.queue.length || this.readyState === CLOSED) { this.flush(); return; }
    this.holdTimer = setTimeout(() => this.flush(true), HOLD_MS);
    this.holdTimer.unref();
  }

  private flush(force = false): void {
    if (!this.held || (!force && !this.queue.length && this.readyState !== CLOSED)) return;
    const response = this.held;
    this.held = undefined;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    // Without acknowledgements an answered frame is gone; with them it stays until the next receive request says it arrived.
    this.answer(response, this.acks ? this.queue.slice(0, MAX_FRAMES_PER_REQUEST) : this.queue.splice(0, MAX_FRAMES_PER_REQUEST));
  }

  private answer(response: ServerResponse, frames: Buffer[]): void {
    // With acknowledgements the queue still holds what this answer carries, so the close follows the machine's next ack.
    const closed = this.readyState === CLOSED && !this.queue.length;
    sendJson(response, 200, {
      frames: frames.map((frame) => frame.toString("base64")),
      ...(this.acks ? { first: this.first } : {}),
      ...(closed ? { closed: true, reason: this.closeReason } : {}),
    });
    if (closed) this.forget(this.id);
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(1001, "Idle"), IDLE_CLOSE_MS);
    this.idleTimer.unref();
  }
}

export class PollServer {
  private readonly sessions = new Map<string, PollSession>();

  constructor(private readonly onConnection: (socket: FrameSocket, request: IncomingMessage) => void) {}

  handle(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "POST") { sendJson(response, 405, { error: "POST only" }); return; }
    // The session is named in the URL, so its body limit is known before the body is read:
    // a new or unauthenticated session can send only a small authentication frame.
    const query = new URL(request.url ?? "/", "http://relay").searchParams;
    if (query.get("new") === "1") {
      void readBody(request, 1024).then(() => {
        const session = new PollSession(randomBytes(24).toString("base64url"), (id) => this.sessions.delete(id));
        const acks = query.get("acks") === "1";
        if (acks) session.enableAcks();
        this.sessions.set(session.id, session);
        this.onConnection(session, request);
        // The relay's introduction is queued; the first receive request collects it.
        sendJson(response, 200, { session: session.id, ...(acks ? { acks: true } : {}) });
      }, () => sendJson(response, 413, { error: "Body too large" }));
      return;
    }
    const session = this.sessions.get(query.get("session") ?? "");
    if (!session) { void readBody(request, 1024).catch(() => undefined); sendJson(response, 200, { frames: [], closed: true, reason: "Unknown session" }); return; }
    readBody(request, session.trusted ? MAX_BODY : UNTRUSTED_BODY).then((raw) => {
      let frames: Buffer[] | undefined = [];
      if (raw.length) {
        try { frames = decodeFrames((JSON.parse(raw.toString("utf8")) as { frames?: unknown }).frames); } catch { frames = undefined; }
      }
      if (!frames) { sendJson(response, 400, { error: "Invalid frames" }); return; }
      if (!session.receive(frames, count(query.get("seq")))) {
        sendJson(response, 409, { error: "Frames are missing" });
        session.close(1002, "Frames are missing");
        return;
      }
      if (query.get("wait") === "1") session.hold(response, count(query.get("ack")));
      else sendJson(response, 200, { frames: [] });
    }, () => { sendJson(response, 413, { error: "Body too large" }); session.close(1009, "Body too large"); });
  }

  closeAll(reason: string): void {
    for (const session of [...this.sessions.values()]) session.close(1001, reason);
  }
}

// ------------------------------------------------------------ machine side

/** A WebSocket look-alike over long-polling, for the machine runtime. */
export class PollClient extends EventEmitter implements FrameSocket {
  readyState = 0;
  private session: string | undefined;
  private readonly outbox: Buffer[] = [];
  private sending = false;
  private readonly controller = new AbortController();
  /** The relay keeps the session through a failed request: it answered `acks`. */
  private acks = false;
  /** Frames received from the relay, and frames the relay confirmed it received. */
  private received = 0;
  private sent = 0;

  constructor(private readonly url: string, private readonly retryWindowMs = RETRY_WINDOW_MS) {
    super();
    void this.start();
  }

  send(frame: Buffer): void {
    if (this.readyState !== OPEN) return;
    this.outbox.push(Buffer.from(frame));
    void this.pumpSend();
  }

  close(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.controller.abort();
    this.emit("close");
  }

  terminate(): void { this.close(); }

  private async request(query: string, body: unknown, timeoutMs: number): Promise<PollAnswer> {
    const response = await fetch(`${this.url}?${query}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? "" : JSON.stringify(body), redirect: "error",
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok) throw Object.assign(new Error(`Relay poll failed (HTTP ${response.status})`), { status: response.status });
    return await response.json() as PollAnswer;
  }

  /**
   * `send` until it answers. With acknowledgements a failed request is sent again for up to RETRY_WINDOW_MS, since
   * nothing in it can be lost or delivered twice; a relay that refused it (4xx) is not asked again.
   */
  private async reliably(send: () => Promise<PollAnswer>): Promise<PollAnswer> {
    let failedAt: number | undefined, wait = RETRY_FIRST_MS;
    for (;;) {
      try {
        const answer = await send();
        if (failedAt !== undefined) this.emit("resumed");
        return answer;
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (!this.acks || this.readyState !== OPEN || (status !== undefined && status < 500)) throw error;
        failedAt ??= Date.now();
        if (Date.now() - failedAt + wait > this.retryWindowMs) throw error;
        if (wait === RETRY_FIRST_MS) this.emit("interrupted", error instanceof Error ? error : new Error(String(error)));
        await new Promise((resolve) => setTimeout(resolve, wait));
        wait = Math.min(wait * 2, RETRY_MAX_MS);
      }
    }
  }

  private async start(): Promise<void> {
    try {
      const opened = await this.request("new=1&acks=1", undefined, 15_000);
      if (typeof opened.session !== "string") throw new Error("Relay did not open a poll session");
      this.session = opened.session;
      this.acks = opened.acks === true;
      this.readyState = OPEN;
      this.emit("open");
      while (this.readyState === OPEN) {
        const answer = await this.reliably(() => this.request(`session=${encodeURIComponent(this.session!)}&wait=1${this.acks ? `&ack=${this.received}` : ""}`, undefined, HOLD_MS + 15_000));
        this.emit("ping");
        let frames = decodeFrames(answer.frames) ?? [];
        if (this.acks) {
          const first = typeof answer.first === "number" ? answer.first : this.received;
          if (first > this.received) throw new Error("The relay skipped frames this machine never received");
          frames = frames.slice(this.received - first);
          this.received += frames.length;
        }
        for (const frame of frames) this.emit("message", frame, true);
        if (answer.closed) { this.close(); return; }
      }
    } catch (error) {
      if (this.readyState === CLOSED) return;
      this.emit("error", error instanceof Error ? error : new Error(String(error)));
      this.close();
    }
  }

  private async pumpSend(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.outbox.length && this.readyState === OPEN) {
        // The batch leaves the outbox once the relay has it, so a retried request carries the same frames and number.
        const frames = this.outbox.slice(0, MAX_FRAMES_PER_REQUEST);
        const body = { frames: frames.map((frame) => frame.toString("base64")) };
        const answer = await this.reliably(() => this.request(`session=${encodeURIComponent(this.session ?? "")}${this.acks ? `&seq=${this.sent}` : ""}`, body, 30_000));
        this.outbox.splice(0, frames.length);
        this.sent += frames.length;
        if (answer.closed) { this.close(); return; }
      }
    } catch (error) {
      if (this.readyState !== CLOSED) { this.emit("error", error instanceof Error ? error : new Error(String(error))); this.close(); }
    } finally {
      this.sending = false;
    }
  }
}

export function relayPollUrl(origin: string): string {
  return new URL(POLL_PATH, origin).toString();
}

// ------------------------------------------------------------ helpers

interface PollAnswer { session?: string; acks?: boolean; frames?: string[]; first?: number; closed?: boolean; reason?: string }

/** A frame count from the query string, or undefined when it is absent or not a whole number. */
function count(value: string | null): number | undefined {
  if (value === null || !/^\d{1,15}$/.test(value)) return undefined;
  return Number(value);
}

function decodeFrames(value: unknown): Buffer[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FRAMES_PER_REQUEST) return undefined;
  const frames: Buffer[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    const frame = Buffer.from(item, "base64");
    if (!frame.length || frame.length > MAX_FRAME) return undefined;
    frames.push(frame);
  }
  return frames;
}

function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("Body too large")); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
}
