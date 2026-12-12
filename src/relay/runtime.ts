// The machine side of relays (RELAY-PLAN.md §4.1, §4.6, §4.8).
//
// Each relay membership keeps one outbound WebSocket. Nothing listens on the internet:
// other machines and phones reach this one only through channels on those sockets. A relay
// node additionally reaches machines on its own relay through an in-process hub.
//
// Incoming channels are handed to the ordinary HTTP server, so every request meets the
// same routes, signed-request checks and sharing rules as a direct one.
import { EventEmitter } from "node:events";
import os from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { applyMembershipSnapshot, ensureMembershipSchema, prepareMembershipJoin } from "../cluster-membership.js";
import { recordMembershipEndpoints } from "../cluster-peer-endpoints.js";
import { ensureRelaySharingGroupSchema, relaySharingGroupId } from "./sharing-groups.js";
import type { Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { clusterPublicKeyFingerprint, signClusterMessage, verifyClusterMessage } from "../cluster-identity.js";
import { ChannelHub, type IncomingChannel } from "./hub.js";
import { channelPrologue, expectAnnouncedPeer, expectPinnedPeer, localRelayIdentity, type LocalRelayIdentity } from "./identity.js";
import {
  FRAME_CONTROL, MAX_FRAME, RELAY_NAME_PATTERN, authPayload, decodeFrame, encodeControl, normalizeRelayOrigin, pairingCode, relayConnectUrl, welcomePayload,
  virtualRelayUrl, type ChannelKind, type ControlMessage, type PeerListing,
} from "./protocol.js";
import type { RelayServer } from "./relay-server.js";
import { RelayChannelError, RelayStream } from "./stream.js";
import { PollClient, relayPollUrl, type FrameSocket } from "./poll.js";
import { createMembership, deleteMembership, lastPeerRoutes, listMemberships, membership, membershipByOrigin, recordPeerRoute, recordRelayTransportEvent, SILENT_FALLBACK_DETAIL, updateMembership, websocketsWentSilent, type RelayMembership } from "./store.js";
import { receiveRelayPolicy } from "./resource-policy.js";
import { outsideBackground } from "../peer-presence.js";
import { recordRelaySharingHeartbeat } from "../cluster-sharing-policy.js";
import { reconcileOwnedResourceTopology } from "../cluster-sharing.js";

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;
/** A relay that failed this many tries in a row is out of reach (its VPN is down, its host is off), not flaky. */
const UNREACHABLE_AFTER = 8;
/** How rarely a relay out of reach is tried; a wake or a new network address tries it at once. */
const UNREACHABLE_MAX_MS = 15 * 60_000;

/** The wait before reconnect number `attempt` (0 is the first after a drop), before jitter. */
export function relayReconnectDelay(attempt: number): number {
  if (attempt < UNREACHABLE_AFTER) return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(attempt, 6));
  return Math.min(UNREACHABLE_MAX_MS, RECONNECT_MAX_MS * 2 ** (attempt - UNREACHABLE_AFTER + 1));
}

/** This machine's routable IPv4 addresses as one string: it changes when a VPN or another network comes or goes. */
export function localAddressSignature(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string {
  const found: string[] = [];
  for (const [name, list] of Object.entries(interfaces)) for (const item of list ?? []) if (!item.internal && item.family === "IPv4") found.push(`${name}=${item.address}`);
  return found.sort().join(",");
}
const WEBSOCKET_RETRY_MS = 5 * 60_000;
/** While requests are in flight, a due WebSocket test looks for a quiet moment this often. */
const WEBSOCKET_RETRY_BUSY_CHECK_MS = 2_000;
/** Failures that mean this machine has no network at all: long-polling would fail the same way. */
const NO_NETWORK = /\b(ENETUNREACH|ENETDOWN|ENOTFOUND|EAI_AGAIN)\b/;
/** How long a new channel waits for a relay to report its peer online. */
const ROUTE_WAIT_MS = 5_000;
/** The relay pings every 30 s and a long-poll answers within 25 s; silence this long means the link is dead. */
const SILENCE_LIMIT_MS = 90_000;
/**
 * After WebSockets went silent on this network, they are tested again this many times less often:
 * every test costs one silent stretch, while long-polling keeps working.
 */
const SILENT_WEBSOCKET_RETRY_FACTOR = 6;
/**
 * A request waiting on a WebSocket pings the relay; no frame at all for this long means the link went silent.
 * Through some VPNs a relay WebSocket stops delivering frames seconds after it opens. The silence limit noticed that
 * only after 90 to 120 s, and every request and every retry of a conversation opening waited on the dead link.
 */
const PROBE_ANSWER_MS = 8_000;
/** A silent fallback this recent is remembered across a restart, so the machine starts on long-polling. */
const SILENT_MEMORY_MS = 12 * 60 * 60_000;
/** How long a channel may take to open. A relay link that went silent never answers the open. */
const CHANNEL_OPEN_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Membership ID of the relay this node serves itself; it has no database row. */
export const LOCAL_RELAY_ID = "local";

export interface RuntimeHandlers {
  /** Peer IDs this machine knows from its clusters and twins. */
  knownPeers(): string[];
  /** A peer was seen online through a relay. */
  peerOnline(nodeId: string): void;
  /** The set of admitted relays changed, which can change the URL this machine advertises. */
  membershipsChanged(): void;
  nodeName(): string;
  /** Enable the application workspace-sharing protocol, not standalone transport consumers. */
  workspaceSharing?: boolean;
  /** Use long-polling from the start instead of trying WebSockets first. */
  preferPoll?: boolean;
  /** Override only in isolated transport tests. */
  websocketRetryMs?: number;
  /** Override only in isolated transport tests. */
  silenceLimitMs?: number;
  /** Override only in isolated transport tests. */
  channelOpenMs?: number;
  /** Override only in isolated transport tests. */
  probeAnswerMs?: number;
  /** How long long-polling retries a failed request before it closes the connection (poll.ts). */
  pollRetryMs?: number;
  /** Override only in isolated transport tests: multiplies every reconnect wait. */
  reconnectScale?: number;
}

export interface RelayRoute { membershipId: string; hub: ChannelHub }

/** Nonces and the relay key from one connection's introduction, before the relay admits this machine. */
interface AdmissionHandshake { origin: string; machineNonce: string; relayNonce: string; relayPublicKey: string }

function transportError(error: Error): string {
  const codes = error instanceof AggregateError ? error.errors.map((cause: unknown) => (cause as NodeJS.ErrnoException)?.code).filter(Boolean) : [];
  return `${error.name}: ${error.message}${codes.length ? ` (${codes.join(", ")})` : ""}`
    .replace(/https?:\/\/\S+/g, "[url]").replace(/(token|secret|password|authorization)=\S+/gi, "$1=[redacted]").slice(0, 300);
}

class RelayConnection {
  ws: FrameSocket | undefined;
  /** Names on this relay of the peers this machine asked about, and whether phones can open them. */
  readonly listings = new Map<string, PeerListing>();
  /** The relay machine's own name on its relay, and whether phones can open it. */
  relayListing: PeerListing | undefined;
  private relayPublicKey: string | undefined;
  private workspaceRevision = -1;
  private nextWorkspaceHeartbeat = 0;
  /** Long-polling replaces the WebSocket after it repeatedly fails to open (RELAY-PLAN.md D1). */
  private usePoll: boolean;
  private failedToOpen = 0;
  /**
   * WebSockets that opened and then went silent, in a row. A VPN or proxy can pass the handshake
   * and then stop delivering the relay's frames; long-polling still works through it.
   */
  private wentSilent = 0;
  /** Polling because WebSockets went silent, not because they failed to open. */
  private silentFallback = false;
  private admittedAt = 0;
  /** Pings the relay over the current WebSocket and ends the link if nothing comes back (PROBE_ANSWER_MS). */
  private checkLink: (() => void) | undefined;
  hub: ChannelHub | undefined;
  readonly online = new Set<string>();
  connected = false;
  private stopped = false;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private websocketRetry: NodeJS.Timeout | undefined;
  private retryingWebSocket = false;
  /** A token is spent once; it lives only in memory until the relay accepts it. */
  token: string | undefined;
  request = false;
  /** The relay said it hands out passes for one more machine (older relays never do). */
  invites = false;
  private nextInviteRef = 1;
  private readonly inviteWaiters = new Map<number, { resolve: (pass: { secret: string; expiresAt: string }) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly runtime: RelayRuntime, readonly id: string) {
    this.usePoll = runtime.handlers.preferPoll === true;
    // On a network where WebSockets went silent, a restart (every update is one) tried them again and lost minutes:
    // two silent stretches of 90 to 120 s each before polling took over, with requests to peers hanging meanwhile.
    if (!this.usePoll && websocketsWentSilent(runtime.db, id, SILENT_MEMORY_MS)) {
      this.usePoll = true;
      this.silentFallback = true;
    }
  }

  /** A request is waiting on this link: find out now whether the relay still answers, not at the silence limit. */
  probe(): void { this.checkLink?.(); }

  /** On another network, what was learned about WebSockets on the last one no longer holds: test them again sooner. */
  networkChanged(): void {
    if (!this.silentFallback && !this.wentSilent) return;
    this.silentFallback = false;
    this.wentSilent = 0;
    if (!this.websocketRetry) return;
    clearTimeout(this.websocketRetry);
    this.websocketRetry = undefined;
    this.scheduleWebSocketRetry();
  }

  get membership(): RelayMembership | undefined { return membership(this.runtime.db, this.id); }

  start(): void {
    this.stopped = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.connect();
  }

  stop(reason = "Stopped"): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.websocketRetry) clearTimeout(this.websocketRetry);
    this.timer = undefined;
    this.websocketRetry = undefined;
    this.retryingWebSocket = false;
    this.teardown(reason);
    this.ws?.close(1000, reason.slice(0, 120));
    this.ws = undefined;
  }

  /** Background sync may be what found the old link dead; the requests arriving over the new one are not its own (peer-presence.ts). */
  private connect(): void { outsideBackground(() => this.openLink()); }

  private openLink(): void {
    const current = this.membership;
    if (!current || this.stopped) return;
    const ws: FrameSocket = this.usePoll
      ? new PollClient(relayPollUrl(current.origin), this.runtime.handlers.pollRetryMs)
      : new WebSocket(relayConnectUrl(current.origin), { maxPayload: MAX_FRAME, perMessageDeflate: false, handshakeTimeout: 15_000 });
    this.ws = ws;
    let opened = false;
    let failure = "";
    let noNetwork = false;
    const transport = this.usePoll ? "poll" : "websocket";
    let lastHeard = Date.now();
    let silent = false;
    const silenceLimit = this.runtime.handlers.silenceLimitMs ?? SILENCE_LIMIT_MS;
    const heard = (): void => {
      lastHeard = Date.now();
      this.refreshWorkspaceLease(lastHeard);
      // A WebSocket still heard well past the silence limit works on this network again.
      if (transport === "websocket" && this.connected && ws === this.ws && lastHeard - this.admittedAt > silenceLimit * 2) {
        // Recorded so that a restart no longer starts on long-polling (websocketsWentSilent).
        if (this.wentSilent || this.silentFallback) this.record("websocket", "stable", "WebSocket stayed up past the silence limit");
        this.wentSilent = 0;
        this.silentFallback = false;
      }
    };
    // A NAT that drops an idle mapping or a relay host that loses power sends no close; notice the silence.
    const watchdog = setInterval(() => {
      if (Date.now() - lastHeard > silenceLimit) {
        silent = true;
        failure = `No relay frames for ${Math.round(silenceLimit / 1000)} seconds`;
        ws.terminate();
      }
    }, silenceLimit / 3);
    watchdog.unref();
    let probe: NodeJS.Timeout | undefined;
    const probeMs = this.runtime.handlers.probeAnswerMs ?? PROBE_ANSWER_MS;
    this.checkLink = () => {
      if (transport !== "websocket" || ws !== this.ws || !this.connected || probe) return;
      const askedAt = Date.now();
      try { (ws as WebSocket).ping(); } catch { return; }
      let extended = false;
      const judge = (): void => {
        probe = undefined;
        if (ws !== this.ws || lastHeard >= askedAt) return;
        // This machine's own frames still queued: the ping may not have left yet, so give it one more stretch.
        if (!extended && (ws as WebSocket).bufferedAmount > 0) { extended = true; probe = setTimeout(judge, probeMs); probe.unref(); return; }
        silent = true;
        failure = `No answer from the relay for ${Math.round(probeMs / 1000)} seconds while a request waited`;
        ws.terminate();
      };
      probe = setTimeout(judge, probeMs);
      probe.unref();
    };
    ws.on("open", () => { opened = true; this.failedToOpen = 0; heard(); });
    ws.on("ping", heard);
    ws.on("pong", heard);
    const handshake: AdmissionHandshake = { origin: current.origin, machineNonce: randomBytes(32).toString("base64url"), relayNonce: "", relayPublicKey: "" };
    ws.on("message", (data: Buffer | Buffer[], isBinary: boolean) => {
      heard();
      if (ws !== this.ws || !isBinary) return;
      const frame = Buffer.isBuffer(data) ? data : Buffer.concat(data);
      try {
        if (this.hub) { this.hub.handleFrame(frame); return; }
        const decoded = decodeFrame(frame);
        if (decoded.type === FRAME_CONTROL) this.admissionStep(ws, handshake, decoded.message);
      } catch (error) {
        failure = error instanceof Error ? transportError(error) : "Relay protocol error";
        updateMembership(this.runtime.db, this.id, { lastError: failure });
        this.runtime.changed();
        ws.close(1008, "Protocol error");
      }
    });
    ws.on("close", (code?: number) => {
      clearInterval(watchdog);
      if (probe) clearTimeout(probe);
      probe = undefined;
      if (ws !== this.ws) return;
      if (!this.stopped && !this.retryingWebSocket) {
        const detail = failure || `Closed (${code ?? "unknown"})${opened ? " after opening" : " before opening"}`;
        this.record(transport, "closed", detail);
      }
      if (!this.stopped) {
        // A proxy that blocks WebSockets fails every attempt before it opens: switch transports.
        if (this.retryingWebSocket) {
          // Keep the probe flag while the old polling session closes. Only the
          // WebSocket attempt can complete or fail the probe.
          if (transport === "websocket") {
            this.retryingWebSocket = false;
            this.usePoll = true;
            this.record("poll", "fallback", "WebSocket retry failed");
          }
        } else if (!opened && noNetwork) {
          // No network, as right after waking: nothing was learned about WebSockets here, so keep the transport.
        } else if (!opened && ++this.failedToOpen >= 2) {
          this.usePoll = !this.usePoll;
          this.failedToOpen = 0;
          this.record(this.usePoll ? "poll" : "websocket", "fallback", `Switching from ${transport}`);
        } else if (opened && silent && transport === "websocket" && (this.silentFallback || ++this.wentSilent >= 2)) {
          // Opened, then nothing arrived: a VPN or proxy that passes the handshake but not the traffic.
          // Reconnecting the same way only repeats it, so poll. One silent re-test returns straight here.
          this.usePoll = true;
          this.silentFallback = true;
          this.wentSilent = 0;
          this.record("poll", "fallback", SILENT_FALLBACK_DETAIL);
        }
      }
      this.teardown("Relay connection closed");
      this.ws = undefined;
      this.scheduleReconnect();
    });
    ws.on("error", (error: Error) => {
      if (ws !== this.ws) return;
      failure = transportError(error);
      noNetwork = NO_NETWORK.test(`${(error as NodeJS.ErrnoException).code ?? ""} ${failure}`);
      updateMembership(this.runtime.db, this.id, { lastError: failure });
      this.record(transport, "error", failure);
    });
    // Long-polling with acknowledgements rides out a failed request; the channels stay open meanwhile.
    ws.on("interrupted", (error: Error) => { if (ws === this.ws) this.record("poll", "interrupted", transportError(error)); });
    ws.on("resumed", () => { if (ws === this.ws) { heard(); this.record("poll", "resumed"); } });
  }

  /** The exchange before a relay admits this machine: hello, then auth, then pending, welcome or denied. */
  private admissionStep(ws: FrameSocket, handshake: AdmissionHandshake, message: ControlMessage): void {
    if (message.t === "hello") { this.answerHello(ws, handshake, message); return; }
    if (!handshake.relayNonce) throw new RelayChannelError("The relay did not introduce itself");
    if (message.t === "pending" || message.t === "welcome") this.acceptAnswer(ws, handshake, message);
    else if (message.t === "denied") this.acceptRefusal(message);
  }

  private answerHello(ws: FrameSocket, handshake: AdmissionHandshake, message: Extract<ControlMessage, { t: "hello" }>): void {
    const pinned = this.membership?.fingerprint;
    if (typeof message.relayPublicKey !== "string" || typeof message.nonce !== "string" || !UUID.test(String(message.relayNodeId))) throw new RelayChannelError("The relay's introduction is malformed");
    handshake.relayPublicKey = message.relayPublicKey;
    handshake.relayNonce = message.nonce;
    this.relayNodeId = message.relayNodeId;
    if (pinned && clusterPublicKeyFingerprint(handshake.relayPublicKey) !== pinned) throw new RelayChannelError("The relay's key does not match the one this machine pinned");
    ws.send(encodeControl({
      t: "auth", nodeId: this.runtime.nodeId, publicKey: this.runtime.identity.publicKey, name: this.runtime.handlers.nodeName(), nonce: handshake.machineNonce,
      signature: signClusterMessage(this.runtime.db, this.runtime.nodeId, "relay-auth", authPayload(handshake.relayNonce, handshake.machineNonce, handshake.origin, this.runtime.nodeId)),
      ...(this.token ? { token: this.token } : {}), ...(this.request ? { request: true } : {}),
      ...(this.membership?.requestNonce ? { requestNonce: this.membership.requestNonce } : {}),
      gateway: this.membership?.phoneSignIn ?? true,
    }));
  }

  private acceptAnswer(ws: FrameSocket, handshake: AdmissionHandshake, message: Extract<ControlMessage, { t: "pending" | "welcome" }>): void {
    const status = message.t === "pending" ? "pending" : "admitted";
    if (!verifyClusterMessage(handshake.relayPublicKey, "relay-welcome", welcomePayload(handshake.relayNonce, handshake.machineNonce, this.runtime.nodeId, status), message.signature)) {
      throw new RelayChannelError("The relay's answer is not signed by its key");
    }
    const fingerprint = clusterPublicKeyFingerprint(handshake.relayPublicKey);
    if (message.t === "pending") {
      // The code is computed here from this machine's own view (its key, the relay key it
      // pinned, its request nonce), never taken from the relay's message.
      const nonce = this.membership?.requestNonce;
      const code = nonce ? pairingCode(clusterPublicKeyFingerprint(this.runtime.identity.publicKey), fingerprint, this.runtime.nodeId, nonce) : null;
      updateMembership(this.runtime.db, this.id, { status: "pending", fingerprint, pairingCode: code, lastError: null });
      this.runtime.changed();
      return;
    }
    const wasAdmitted = this.membership?.status === "admitted";
    this.token = undefined;
    this.request = false;
    // The relay picks the name; it must be a plain DNS label, since it becomes part of the phone address.
    if (typeof message.name !== "string" || !RELAY_NAME_PATTERN.test(message.name)) throw new RelayChannelError("The relay sent an invalid machine name");
    updateMembership(this.runtime.db, this.id, {
      status: "admitted", fingerprint, name: message.name, environment: String(message.environment ?? "").slice(0, 40), pairingCode: null, lastError: null,
      lastConnectedAt: new Date().toISOString(), relayNodeId: this.relayNodeId ?? null,
    });
    this.relayListing = typeof message.relayName === "string" && RELAY_NAME_PATTERN.test(message.relayName) ? { name: message.relayName, phone: message.relayPhone !== false } : undefined;
    this.relayPublicKey = handshake.relayPublicKey;
    this.invites = message.invites === true;
    this.attempt = 0;
    this.connected = true;
    this.admittedAt = Date.now();
    this.hub = new ChannelHub({
      send: (out) => { if (ws.readyState === WebSocket.OPEN) ws.send(out); },
      onIncoming: (incoming) => this.runtime.acceptIncoming(incoming, this.id),
      onControl: (control) => this.handleControl(control),
    });
    this.sendWatch();
    this.record(ws instanceof PollClient ? "poll" : "websocket", "connected");
    if (ws instanceof PollClient) this.scheduleWebSocketRetry();
    else {
      this.retryingWebSocket = false;
      if (this.websocketRetry) clearTimeout(this.websocketRetry);
      this.websocketRetry = undefined;
    }
    this.runtime.changed();
    if (!wasAdmitted) this.runtime.handlers.membershipsChanged();
  }

  private acceptRefusal(message: Extract<ControlMessage, { t: "denied" }>): void {
    const status = message.code === "revoked" ? "revoked" : message.code === "suspended" ? "suspended" : "denied";
    const reason = String(message.reason ?? "Refused").slice(0, 300);
    updateMembership(this.runtime.db, this.id, { status, lastError: reason });
    this.record(this.ws instanceof PollClient ? "poll" : "websocket", "refused", `${message.code}: ${reason}`);
    this.token = undefined;
    this.request = false;
    // Refusals are decisions; only the operator's change and the user's retry reconnect.
    if (message.code !== "unavailable") this.stopped = true;
    this.runtime.changed();
    this.runtime.handlers.membershipsChanged();
  }

  /** The relay's node ID from its introduction; phone gateway channels must come from it. */
  relayNodeId: string | undefined;

  private refreshWorkspaceLease(now = Date.now()): void {
    const current = this.membership;
    if (!this.connected || this.workspaceRevision < 0 || !current?.relayNodeId || now < this.nextWorkspaceHeartbeat) return;
    // Set first: a write that cannot get the database lock waits five seconds, and the next
    // frame must not wait again. The lease outlasts a missed heartbeat.
    this.nextWorkspaceHeartbeat = now + 30_000;
    try { recordRelaySharingHeartbeat(this.runtime.db, current.relayNodeId, true, now); }
    catch (error) { console.warn("Relay sharing heartbeat not saved", error instanceof Error ? error.message : error); }
  }

  private teardown(reason: string): void {
    if (this.runtime.handlers.workspaceSharing && this.membership?.relayNodeId) recordRelaySharingHeartbeat(this.runtime.db, this.membership.relayNodeId, false);
    this.nextWorkspaceHeartbeat = 0;
    const wasConnected = this.connected;
    this.connected = false;
    this.invites = false;
    for (const [ref, waiter] of this.inviteWaiters) { clearTimeout(waiter.timer); this.inviteWaiters.delete(ref); waiter.reject(new RelayRuntimeError(503, "The relay connection closed")); }
    this.hub?.closeAll(reason);
    this.hub = undefined;
    this.online.clear();
    this.listings.clear();
    this.workspaceRevision = -1;
    if (wasConnected) this.runtime.changed();
  }

  private record(transport: "websocket" | "poll", event: string, detail = ""): void {
    // Never persist authentication frames, relay URLs with query strings, or user payloads.
    const safe = detail.replace(/https?:\/\/\S+/g, "[url]").replace(/(token|secret|password|authorization)=\S+/gi, "$1=[redacted]");
    recordRelayTransportEvent(this.runtime.db, this.id, transport, event, safe);
    if (event === "error" || event === "closed" || event === "fallback" || event === "refused") console.warn(`Relay ${this.id} ${transport} ${event}: ${safe}`);
  }

  /**
   * `busySince` is when a due test first found requests in flight. A busy machine always has some,
   * so the test waits for a quiet moment only for one more retry interval, then goes ahead:
   * the interrupted requests are retried, while staying on long-polling slows every one of them.
   */
  private scheduleWebSocketRetry(busySince = 0): void {
    if (this.websocketRetry || this.stopped || !this.usePoll || !this.connected) return;
    const interval = (this.runtime.handlers.websocketRetryMs ?? WEBSOCKET_RETRY_MS) * (this.silentFallback ? SILENT_WEBSOCKET_RETRY_FACTOR : 1);
    this.websocketRetry = setTimeout(() => {
      this.websocketRetry = undefined;
      if (this.stopped || !this.usePoll || !this.connected) return;
      // One relay session per machine: switching transports disconnects the old session.
      // Prefer a moment with no active channels over interrupting an in-flight request.
      const busy = (this.hub?.openChannels ?? 0) > 0;
      const waited = busySince ? Date.now() - busySince : 0;
      if (busy && waited < interval) { this.scheduleWebSocketRetry(busySince || Date.now()); return; }
      this.retryingWebSocket = true;
      this.usePoll = false;
      this.record("websocket", "retry", busy ? "Testing WebSocket after polling fallback, with requests in flight" : "Testing WebSocket after polling fallback");
      this.ws?.close(1000, "Testing WebSocket");
    }, busySince ? Math.min(WEBSOCKET_RETRY_BUSY_CHECK_MS, interval / 10) : interval);
    this.websocketRetry.unref();
  }

  /** Tries a relay that is out of reach now instead of at the end of its long wait; a failure keeps the long wait. */
  retryIfUnreachable(): boolean {
    if (this.stopped || !this.timer || this.attempt <= UNREACHABLE_AFTER) return false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.connect();
    return true;
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = relayReconnectDelay(this.attempt) * (this.runtime.handlers.reconnectScale ?? 1);
    this.attempt += 1;
    this.timer = setTimeout(() => { this.timer = undefined; this.connect(); }, delay * (0.75 + Math.random() * 0.5));
    this.timer.unref();
  }

  sendWatch(): void {
    if (!this.hub || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(encodeControl({ t: "watch", nodeIds: this.runtime.watchedIds() }));
  }

  sendGateway(enabled: boolean): void {
    if (this.hub && this.ws?.readyState === WebSocket.OPEN) this.ws.send(encodeControl({ t: "gateway", enabled }));
  }

  /** Asks the relay for a one-time pass that lets one more machine connect to it. */
  requestInvite(timeoutMs = 8_000): Promise<{ secret: string; expiresAt: string }> {
    if (!this.invites || !this.hub || this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new RelayRuntimeError(409, "This relay does not hand out passes"));
    const ref = this.nextInviteRef++, ws = this.ws;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.inviteWaiters.delete(ref); reject(new RelayRuntimeError(504, "The relay did not answer")); }, timeoutMs);
      timer.unref();
      this.inviteWaiters.set(ref, { resolve, reject, timer });
      ws.send(encodeControl({ t: "invite-request", ref }));
    });
  }

  private handleControl(message: ControlMessage): void {
    if (message.t === "workspace-sharing-invitation" || message.t === "workspace-sharing-snapshot") {
      if (!this.runtime.handlers.workspaceSharing) return;
      try {
        const current = this.membership;
        if (!current || current.status !== "admitted" || !current.relayNodeId || !current.fingerprint) throw new Error("Relay not authenticated");
        const db = this.runtime.db, groupId = relaySharingGroupId(current.relayNodeId);
        ensureMembershipSchema(db);
        ensureRelaySharingGroupSchema(db);
        if (message.t === "workspace-sharing-invitation") {
          const invitation = message.invitation;
          if (invitation.body.clusterId !== groupId || invitation.body.manager.nodeId !== current.relayNodeId) throw new Error("Unexpected relay sharing group");
          if (db.prepare("SELECT 1 FROM sharing_memberships WHERE cluster_id=? AND node_id=?").get(groupId, this.runtime.nodeId)) {
            this.ws?.send(encodeControl({ t: "workspace-sharing-refresh" }));
          } else {
            // A fresh signed invitation replaces an interrupted, uncommitted handshake.
            db.prepare("DELETE FROM cluster_v2_membership_joins WHERE cluster_id=?").run(groupId);
            const request = prepareMembershipJoin(db, { nodeId: this.runtime.nodeId, name: this.runtime.handlers.nodeName(), url: virtualRelayUrl(this.runtime.nodeId) }, invitation, current.fingerprint, randomUUID());
            db.prepare("INSERT OR IGNORE INTO relay_sharing_groups VALUES(?,?)").run(current.relayNodeId, groupId);
            this.ws?.send(encodeControl({ t: "workspace-sharing-join", request, secret: invitation.secret }));
          }
        } else {
          if (message.snapshot.body.clusterId !== groupId || message.snapshot.signerNodeId !== current.relayNodeId) throw new Error("Unexpected relay sharing group");
          if (!this.relayPublicKey || !verifyClusterMessage(this.relayPublicKey, "membership-snapshot", JSON.stringify(message.snapshot.body), message.snapshot.signature)) throw new Error("Invalid relay sharing signature");
          recordRelaySharingHeartbeat(db, current.relayNodeId, true);
          this.nextWorkspaceHeartbeat = Date.now() + 30_000;
          applyMembershipSnapshot(db, this.runtime.nodeId, message.snapshot);
          recordMembershipEndpoints(db, message.snapshot);
          db.prepare("INSERT OR IGNORE INTO relay_sharing_groups VALUES(?,?)").run(current.relayNodeId, groupId);
          this.runtime.refreshWatch();
          this.runtime.changed();
          if (this.workspaceRevision !== message.snapshot.body.revision) {
            this.workspaceRevision = message.snapshot.body.revision;
            // A reconnect can reuse the same membership revision while local projects changed offline.
            reconcileOwnedResourceTopology(db, this.runtime.nodeId, groupId);
            this.runtime.emit("workspace-sharing-ready");
          }
        }
      } catch (error) { console.warn(`Relay workspace sharing rejected: ${(error as Error).message}`); }
      return;
    }
    if (message.t === "skill-policy") {
      try {
        const current = this.membership;
        if (!current || !this.relayPublicKey) throw new Error("Relay not authenticated");
        this.runtime.emit(receiveRelayPolicy(this.runtime.db, current, this.relayPublicKey, message.statement) ? "skill-policy-changed" : "skill-policy-received");
      } catch (error) { console.warn(`Relay skill policy rejected: ${(error as Error).message}`); }
      return;
    }
    if (message.t === "invite-answer") {
      const waiter = this.inviteWaiters.get(message.ref);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.inviteWaiters.delete(message.ref);
      if (typeof message.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(message.secret)) waiter.resolve({ secret: message.secret, expiresAt: String(message.expiresAt ?? "") });
      else waiter.reject(new RelayRuntimeError(409, typeof message.error === "string" ? message.error.slice(0, 200) : "The relay refused"));
      return;
    }
    if (message.t === "presence") {
      applyPresence(message, this.runtime, this.online, this.listings);
      this.runtime.changed();
      return;
    }
    if (message.t === "admin") {
      if (message.event === "renamed" && typeof message.name === "string" && RELAY_NAME_PATTERN.test(message.name)) updateMembership(this.runtime.db, this.id, { name: message.name });
      if (message.event === "suspended" || message.event === "revoked") { updateMembership(this.runtime.db, this.id, { status: message.event }); this.stopped = true; }
      this.runtime.changed();
      if (message.event !== "renamed") this.runtime.handlers.membershipsChanged();
    }
  }
}

export class RelayRuntime extends EventEmitter {
  readonly identity: LocalRelayIdentity;
  private readonly connections = new Map<string, RelayConnection>();
  private readonly extraWatched = new Set<string>();
  /** The peers the relays were last asked to report. */
  private watched = new Set<string>();
  private localHub: ChannelHub | undefined;
  private readonly localOnline = new Set<string>();
  private readonly localListings = new Map<string, PeerListing>();
  /** The relay that last carried a channel to each peer, tried first next time. */
  private readonly lastRoutes: Map<string, string>;

  constructor(readonly db: DatabaseSync, readonly nodeId: string, private readonly httpServer: Server, readonly handlers: RuntimeHandlers, readonly relayServer: RelayServer) {
    super();
    // Every channel waiting for a route listens for changes.
    this.setMaxListeners(0);
    this.identity = localRelayIdentity(db, nodeId);
    this.lastRoutes = lastPeerRoutes(db);
  }

  start(): void {
    for (const item of listMemberships(this.db)) {
      if (item.status === "revoked" || item.status === "denied" || item.status === "suspended") continue;
      this.connectionFor(item.id).start();
    }
    this.localHub = this.relayServer.attachLocalMachine({
      onIncoming: (incoming) => this.acceptIncoming(incoming, LOCAL_RELAY_ID),
      onControl: (message) => {
        if (message.t !== "presence") return;
        applyPresence(message, this, this.localOnline, this.localListings);
        this.changed();
      },
    });
    this.refreshWatch();
  }

  stop(): void {
    for (const connection of this.connections.values()) connection.stop("Shutting down");
    this.connections.clear();
  }

  /** Something visible changed: listeners refresh status. */
  changed(): void { this.emit("changed"); }

  private connectionFor(id: string): RelayConnection {
    let connection = this.connections.get(id);
    if (!connection) { connection = new RelayConnection(this, id); this.connections.set(id, connection); }
    return connection;
  }

  // ------------------------------------------------------------ memberships

  /** Adds a relay from a token link (`https://<relay>/enroll#<fingerprint>.<secret>`). */
  addWithToken(link: string): RelayMembership {
    const { origin, fingerprint, secret } = parseEnrollLink(link);
    const existing = membershipByOrigin(this.db, origin);
    if (existing && existing.fingerprint && existing.fingerprint !== fingerprint) throw new RelayRuntimeError(409, "This relay's key differs from the one this machine pinned");
    if (this.relayServer.enabled && normalizeRelayOrigin(this.relayServer.origin) === origin) throw new RelayRuntimeError(409, "This machine is that relay");
    const item = existing ?? createMembership(this.db, origin, fingerprint);
    updateMembership(this.db, item.id, { status: "connecting", fingerprint, lastError: null });
    const connection = this.connectionFor(item.id);
    connection.stop("Reconnecting with a token");
    connection.token = secret;
    connection.start();
    this.changed();
    return membership(this.db, item.id)!;
  }

  /** Asks a relay to admit this machine; the operator approves it after comparing the pairing code. */
  requestAccess(originInput: string): RelayMembership {
    let origin: string;
    try { origin = normalizeRelayOrigin(originInput); } catch { throw new RelayRuntimeError(400, "Enter the relay's HTTPS address"); }
    if (this.relayServer.enabled && normalizeRelayOrigin(this.relayServer.origin) === origin) throw new RelayRuntimeError(409, "This machine is that relay");
    const item = membershipByOrigin(this.db, origin) ?? createMembership(this.db, origin, null);
    // A fresh secret nonce per request makes the pairing code impossible to precompute.
    updateMembership(this.db, item.id, { status: "connecting", lastError: null, requestNonce: item.requestNonce ?? randomBytes(32).toString("base64url") });
    const connection = this.connectionFor(item.id);
    connection.stop("Requesting access");
    connection.request = true;
    connection.start();
    this.changed();
    return membership(this.db, item.id)!;
  }

  private addresses = localAddressSignature();

  /**
   * Called from the node's tick. A relay out of reach waits up to 15 minutes between tries; when this
   * machine woke or its addresses changed (a VPN connected), the network differs and it is tried at once.
   */
  networkTick(slept: boolean, addresses = localAddressSignature()): number {
    const changed = addresses !== this.addresses;
    this.addresses = addresses;
    if (changed) for (const connection of this.connections.values()) connection.networkChanged();
    if (!slept && !changed) return 0;
    let retried = 0;
    for (const connection of this.connections.values()) if (connection.retryIfUnreachable()) retried += 1;
    return retried;
  }

  reconnect(id: string): void {
    const item = membership(this.db, id);
    if (!item) throw new RelayRuntimeError(404, "Relay not found");
    const connection = this.connectionFor(id);
    connection.stop("Reconnecting");
    if (item.status === "denied" && item.requestNonce) connection.request = true;
    updateMembership(this.db, id, { status: item.status === "admitted" ? "admitted" : "connecting", lastError: null });
    connection.start();
    this.changed();
  }

  leave(id: string): void {
    if (id === LOCAL_RELAY_ID) throw new RelayRuntimeError(409, "Turn relay serving off in the Relay tab instead");
    if (!membership(this.db, id)) throw new RelayRuntimeError(404, "Relay not found");
    this.connections.get(id)?.stop("Left the relay");
    this.connections.delete(id);
    deleteMembership(this.db, id);
    this.changed();
    this.handlers.membershipsChanged();
  }

  setPhoneSignIn(id: string, enabled: boolean): void {
    if (id === LOCAL_RELAY_ID) { this.relayServer.setLocalPhoneSignIn(enabled); this.changed(); return; }
    if (!membership(this.db, id)) throw new RelayRuntimeError(404, "Relay not found");
    updateMembership(this.db, id, { phoneSignIn: enabled });
    this.connections.get(id)?.sendGateway(enabled);
    this.changed();
  }

  /** Runtime status for the settings UI. */
  status(): Array<RelayMembership & { connected: boolean; onlinePeers: number }> {
    return listMemberships(this.db).map((item) => {
      const connection = this.connections.get(item.id);
      return { ...item, connected: Boolean(connection?.connected), onlinePeers: connection?.online.size ?? 0 };
    });
  }

  /**
   * The relays this machine can be reached on, each with a one-time pass when its relay gives
   * one. A machine being brought in joins them to reach this one; without a pass it has to ask
   * the relay's operator for access.
   */
  async invitePasses(): Promise<Array<{ origin: string; link: string | null; note: string | null }>> {
    const passes: Array<{ origin: string; link: string | null; note: string | null }> = [];
    if (this.relayServer.enabled) {
      const origin = normalizeRelayOrigin(this.relayServer.origin);
      try { passes.push({ origin, link: enrollLink(origin, this.relayServer.fingerprint, this.relayServer.invitePass(this.nodeId).secret), note: null }); }
      catch (error) { passes.push({ origin, link: null, note: (error as Error).message }); }
    }
    for (const item of listMemberships(this.db)) {
      if (item.status !== "admitted" || !item.fingerprint) continue;
      const connection = this.connections.get(item.id);
      if (!connection?.connected) continue;
      try { passes.push({ origin: item.origin, link: enrollLink(item.origin, item.fingerprint, (await connection.requestInvite()).secret), note: null }); }
      catch (error) { passes.push({ origin: item.origin, link: null, note: (error as Error).message }); }
    }
    return passes;
  }

  localStatus(): { connected: boolean; onlinePeers: number } {
    return { connected: this.relayServer.enabled, onlinePeers: this.localOnline.size };
  }

  hasAdmittedRelay(): boolean {
    return this.relayServer.enabled || listMemberships(this.db).some((item) => item.status === "admitted");
  }

  // ------------------------------------------------------------ presence and routing

  watchList(): string[] {
    const ids = new Set([...this.handlers.knownPeers(), ...this.extraWatched]);
    ids.delete(this.nodeId);
    return [...ids].filter((id) => UUID.test(id));
  }

  /** Re-sends every relay the peers to watch, after clusters or twins changed. */
  refreshWatch(): void {
    this.watched = new Set(this.watchList());
    for (const connection of this.connections.values()) connection.sendWatch();
    if (this.localHub && this.relayServer.enabled) this.localHub.sendControl({ t: "watch", nodeIds: this.watchedIds() });
  }

  /** Whether the relays were asked to report this peer. Reports about any other machine are ignored. */
  isWatched(nodeId: string): boolean { return this.watched.has(nodeId); }
  watchedIds(): string[] { return [...this.watched]; }

  /** Makes sure presence is tracked for a peer that a request is about to reach. Peers
      learned after the relays were last told (a cluster just joined) are added then. */
  ensureWatched(nodeId: string): void {
    if (!UUID.test(nodeId) || nodeId === this.nodeId || this.watched.has(nodeId)) return;
    if (!this.handlers.knownPeers().includes(nodeId)) this.extraWatched.add(nodeId);
    this.refreshWatch();
  }

  /**
   * Relays through which a peer is online right now, best first. There is nothing to choose
   * by hand: the relay that last carried a channel to the peer comes first, then the others
   * in the order they were added. A relay that is gone simply stops reporting the peer.
   */
  routes(nodeId: string): RelayRoute[] {
    const out: RelayRoute[] = [];
    if (this.localHub && this.relayServer.enabled && this.relayServer.isOnline(nodeId) && nodeId !== this.nodeId) out.push({ membershipId: LOCAL_RELAY_ID, hub: this.localHub });
    for (const item of listMemberships(this.db)) {
      const connection = this.connections.get(item.id);
      if (connection?.hub && connection.online.has(nodeId)) out.push({ membershipId: item.id, hub: connection.hub });
    }
    const last = this.lastRoutes.get(nodeId);
    const index = out.findIndex((route) => route.membershipId === last);
    if (index > 0) out.unshift(...out.splice(index, 1));
    return out;
  }

  hasRoute(nodeId: string): boolean { return this.routes(nodeId).length > 0; }

  /** Whether a relay has carried a channel to this peer before: the way it is reached when its own address does not work. */
  reachedBefore(nodeId: string): boolean { return this.lastRoutes.has(nodeId); }

  /** False when this machine serves no relay and has no live relay connection: every peer is direct. */
  hasAnyRelay(): boolean {
    if (this.relayServer.enabled) return true;
    for (const connection of this.connections.values()) if (connection.hub) return true;
    return false;
  }

  /**
   * Opens an encrypted channel to a peer. It tries each relay that reports the peer, best
   * first, and remembers the one that worked. A peer this machine just started watching may
   * not be reported yet, so the stream waits briefly for a relay to report it.
   */
  openStream(nodeId: string, kind: Exclude<ChannelKind, "gateway">): RelayStream {
    this.ensureWatched(nodeId);
    const stream = new RelayStream(kind, {
      initiator: true, identity: this.identity, expectRemote: expectPinnedPeer(this.db, nodeId), prologue: channelPrologue(kind, this.nodeId, nodeId),
    });
    const tried = new Set<string>();
    let current: string | undefined;
    const tryOpen = (): boolean => {
      const route = this.routes(nodeId).find((candidate) => !tried.has(candidate.membershipId));
      if (!route) return false;
      tried.add(route.membershipId);
      current = route.membershipId;
      stream.relayRoute = {
        membershipId: current,
        transport: current === LOCAL_RELAY_ID ? "local" : this.connections.get(current)!.ws instanceof PollClient ? "poll" : "websocket",
      };
      route.hub.openWith(stream, nodeId, kind);
      // Through some VPNs a WebSocket that opened stops delivering frames: find out now, not at the silence limit.
      if (current !== LOCAL_RELAY_ID) this.connections.get(current)?.probe();
      return true;
    };
    // A relay that cannot reach the peer after all hands the stream to the next one.
    stream.retryOpen = () => tryOpen();
    // Nothing is sent to the peer before the channel is ready, so a caller may safely try another way.
    const openTimer = setTimeout(() => {
      if (!stream.destroyed && stream.connecting) stream.fail(new RelayChannelError("The relay did not open a channel to that machine in time"));
    }, this.handlers.channelOpenMs ?? CHANNEL_OPEN_MS);
    openTimer.unref();
    stream.once("relay-ready", () => { clearTimeout(openTimer); if (current) this.rememberRoute(nodeId, current); });
    stream.once("close", () => clearTimeout(openTimer));
    if (tryOpen()) return stream;
    const stopWaiting = (): void => { clearTimeout(timer); this.off("changed", onChange); };
    const onChange = (): void => { if (stream.destroyed) stopWaiting(); else if (tryOpen()) stopWaiting(); };
    const timer = setTimeout(() => { stopWaiting(); stream.fail(new RelayChannelError("No relay can reach that machine right now")); }, ROUTE_WAIT_MS);
    timer.unref();
    this.on("changed", onChange);
    stream.once("close", stopWaiting);
    return stream;
  }

  private rememberRoute(nodeId: string, membershipId: string): void {
    if (this.lastRoutes.get(nodeId) === membershipId) return;
    this.lastRoutes.set(nodeId, membershipId);
    recordPeerRoute(this.db, nodeId, membershipId);
  }

  /** Phone addresses on one relay: this machine, the relay machine, and the peers this machine knows there. */
  phoneDirectory(membershipId: string): Array<{ nodeId: string; name: string; phone: boolean; kind: "this" | "relay" | "peer" }> {
    if (membershipId === LOCAL_RELAY_ID) {
      const self = this.relayServer.selfListing();
      return [
        ...(self ? [{ nodeId: this.nodeId, ...self, kind: "this" as const }] : []),
        ...[...this.localListings].filter(([nodeId]) => this.localOnline.has(nodeId)).map(([nodeId, listing]) => ({ nodeId, ...listing, kind: "peer" as const })),
      ];
    }
    const item = membership(this.db, membershipId);
    const connection = this.connections.get(membershipId);
    if (!item || item.status !== "admitted") return [];
    const entries: Array<{ nodeId: string; name: string; phone: boolean; kind: "this" | "relay" | "peer" }> = [];
    if (item.name) entries.push({ nodeId: this.nodeId, name: item.name, phone: item.phoneSignIn, kind: "this" });
    if (connection?.relayListing && item.relayNodeId) entries.push({ nodeId: item.relayNodeId, ...connection.relayListing, kind: "relay" });
    for (const [nodeId, listing] of connection?.listings ?? []) {
      if (nodeId !== item.relayNodeId && connection?.online.has(nodeId)) entries.push({ nodeId, ...listing, kind: "peer" });
    }
    return entries;
  }

  /** Decides about a channel another machine (or the relay's phone gateway) opened to this one. */
  acceptIncoming(incoming: IncomingChannel, membershipId: string): RelayStream | string {
    if (incoming.kind === "gateway") {
      const webhook = incoming.purpose === "webhook";
      const phone = membershipId === LOCAL_RELAY_ID ? this.relayServer.enabled && this.relayServer.localPhoneSignIn() : membership(this.db, membershipId)?.phoneSignIn === true;
      if (!phone && !webhook) return "Phone sign-in is off on this machine";
      const expected = membershipId === LOCAL_RELAY_ID ? this.nodeId : this.connections.get(membershipId)?.relayNodeId;
      if (expected && incoming.from !== expected) return "Gateway channels come only from the relay";
      const stream = new RelayStream("gateway", undefined);
      stream.remoteAddress = typeof incoming.clientIp === "string" ? incoming.clientIp.slice(0, 64) : undefined;
      stream.webhookOnly = webhook;
      stream.once("relay-ready", () => this.httpServer.emit("connection", stream));
      // An upgrade refusal leaves the stream with no listener of Node's; a relay that goes away then must not crash the node.
      stream.on("error", () => undefined);
      return stream;
    }
    if (!UUID.test(incoming.from) || incoming.from === this.nodeId) return "Invalid peer";
    const stream = new RelayStream(incoming.kind, {
      initiator: false, identity: this.identity, expectRemote: expectAnnouncedPeer(this.db, incoming.from, incoming.fromKey),
      prologue: channelPrologue(incoming.kind, incoming.from, this.nodeId),
    });
    // A machine on an older release may still ask for a tunnel to an external sync tool: there is none here.
    if (incoming.kind !== "peer") return "This machine shares no files with that peer";
    stream.once("relay-ready", () => this.httpServer.emit("connection", stream));
    stream.on("error", () => undefined);
    return stream;
  }
}

/** Applies a presence report. Only peers this machine asked about are taken, so a relay cannot add machines or phone addresses. */
function applyPresence(message: Extract<ControlMessage, { t: "presence" }>, runtime: RelayRuntime, online: Set<string>, listings: Map<string, PeerListing>): void {
  for (const nodeId of Array.isArray(message.offline) ? message.offline : []) { online.delete(nodeId); listings.delete(nodeId); }
  for (const nodeId of Array.isArray(message.online) ? message.online : []) {
    if (typeof nodeId !== "string" || !runtime.isWatched(nodeId)) continue;
    online.add(nodeId);
    runtime.handlers.peerOnline(nodeId);
  }
  for (const [nodeId, listing] of Object.entries(message.listings ?? {})) {
    if (online.has(nodeId) && listing && typeof listing.name === "string" && RELAY_NAME_PATTERN.test(listing.name)) listings.set(nodeId, { name: listing.name, phone: listing.phone === true });
  }
}

export class RelayRuntimeError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

export function parseEnrollLink(link: string): { origin: string; fingerprint: string; secret: string } {
  let url: URL;
  try { url = new URL(link.trim()); } catch { throw new RelayRuntimeError(400, "Paste the whole relay link"); }
  const [fingerprint, secret, ...rest] = url.hash.slice(1).split(".");
  if (url.pathname !== "/enroll" || rest.length || !/^[0-9a-f]{64}$/.test(fingerprint ?? "") || !/^[A-Za-z0-9_-]{43}$/.test(secret ?? "")) {
    throw new RelayRuntimeError(400, "This is not a relay link");
  }
  let origin: string;
  try { origin = normalizeRelayOrigin(url.origin); } catch { throw new RelayRuntimeError(400, "Relay links must use HTTPS"); }
  return { origin, fingerprint, secret };
}

export function enrollLink(origin: string, fingerprint: string, secret: string): string {
  return `${origin}/enroll#${fingerprint}.${secret}`;
}

export { pairingCode };
