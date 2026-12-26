// The relay core in one process: a relay and three machines, each with its own node
// database and identity, talking over real WebSockets on loopback (RELAY-PLAN.md §9).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { getOrCreateClusterIdentity, pinClusterPublicKey } from "../src/cluster-identity.js";
import { FRAME_DATA, decodeFrame, encodeControl, pairingCode, virtualRelayUrl } from "../src/relay/protocol.js";
import { RelayServer } from "../src/relay/relay-server.js";
import { LOCAL_RELAY_ID, RelayRuntime, localAddressSignature, relayReconnectDelay } from "../src/relay/runtime.js";
import { createRelayToken, ensureRelaySchema, lastPeerRoutes, listMemberships, listRelayTransportEvents, recordRelayTransportEvent, relayMachine, saveServingSettings, SILENT_FALLBACK_DETAIL, websocketsWentSilent } from "../src/relay/store.js";
import { ChannelHub } from "../src/relay/hub.js";
import { RelayStream, relayPeerOf } from "../src/relay/stream.js";
import { streamBody } from "../src/response-stream.js";
import { peerFetch, peerUsesRelay, peerWebSocket, setRelayTransport } from "../src/relay/transport.js";
import { PollClient } from "../src/relay/poll.js";
import { beforePeerRequest, inBackground, markPeerUnreachable, PeerUnreachableError } from "../src/peer-presence.js";
import { WebSocket, WebSocketServer } from "ws";
import { ensurePeerEndpointSchema } from "../src/cluster-peer-endpoints.js";
import { clusterPublicKeyFingerprint } from "../src/cluster-identity.js";
import { setTrustedTwin } from "../src/cluster-sharing-policy.js";
import { onRelayPeersChanged } from "../src/relay/events.js";

interface Machine {
  name: string;
  nodeId: string;
  db: DatabaseSync;
  server: Server;
  runtime: RelayRuntime;
  requests: Array<{ url: string; peer: string | undefined; transport: string | undefined; remoteAddress: string | undefined }>;
}

async function eventually(check: () => void | Promise<void>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { await check(); return; } catch (error) { if (Date.now() > deadline) throw error; }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

const root = await mkdtemp(path.join(os.tmpdir(), "relay-transport-"));
const relayDb = new DatabaseSync(path.join(root, "relay.db"));
const relayNodeId = randomUUID();
const relayHttp = http.createServer();
const relayPort = await listen(relayHttp);
const origin = `http://localhost:${relayPort}`;
ensureRelaySchema(relayDb);
saveServingSettings(relayDb, { enabled: true, origin, environment: "test", requestsEnabled: true, maxMachines: 100, monthlyCapBytes: 0, alertTopic: "", ownMachinesOnly: false });
const relay = new RelayServer(relayDb, relayNodeId, () => "relay node", () => undefined);
relay.reload();
const sessionFrames: Buffer[] = [];
// Record every DATA payload the relay routes, to prove it only ever sees ciphertext.
const route = (relay as unknown as { handleSessionFrame(session: unknown, frame: Buffer): void });
const originalRoute = route.handleSessionFrame.bind(relay);
route.handleSessionFrame = (session, frame) => { if (frame[0] === FRAME_DATA) sessionFrames.push(Buffer.from(frame)); originalRoute(session, frame); };
relayHttp.on("request", (request, response) => { if (!relay.handleRequest(request, response)) response.writeHead(200).end("relay node itself"); });
relayHttp.on("upgrade", (request, socket, head) => { if (!relay.handleUpgrade(request, socket, head)) socket.destroy(); });

const machines: Machine[] = [];
const endlessClosed: string[] = [];
/** `/held` requests stay unanswered until a test lets them through, so a burst overlaps the way a phone's module requests do. */
const held = { now: 0, peak: 0, open: false, waiting: [] as Array<() => void> };
function letHeldThrough(): void {
  held.open = true;
  for (const answer of held.waiting.splice(0)) answer();
}
async function machine(name: string, known: () => string[], overrides: Partial<ConstructorParameters<typeof RelayRuntime>[3]> = {}): Promise<Machine> {
  const nodeId = randomUUID();
  const db = new DatabaseSync(path.join(root, `${nodeId}.db`));
  ensureRelaySchema(db);
  const requests: Machine["requests"] = [];
  const server = http.createServer((request: IncomingMessage, response: ServerResponse) => {
    requests.push({ url: request.url ?? "", peer: relayPeerOf(request.socket)?.nodeId, transport: (request.socket as RelayStream).relayTransport, remoteAddress: request.socket.remoteAddress });
    if (request.url === "/bad-status") {
      // A hostile machine answering its phone gateway with a status Node's server refuses to send.
      request.socket.write("HTTP/1.1 099 Broken\r\nContent-Length: 0\r\n\r\n");
      request.socket.end();
      return;
    }
    if (request.url === "/truncated") {
      response.writeHead(200, { "Content-Length": "100" });
      response.write("partial");
      setImmediate(() => response.destroy());
      return;
    }
    if (request.url === "/endless") {
      request.resume();
      // Streams until the reader goes away; the test checks this side notices.
      const chunk = Buffer.alloc(64 * 1024, 0x62);
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      response.on("close", () => { endlessClosed.push(name); });
      const write = (): void => { while (!response.destroyed && response.write(chunk)) { /* fill until backpressure */ } if (!response.destroyed) response.once("drain", write); };
      write();
      return;
    }
    if (request.url === "/events") {
      // An event stream: open until the page goes away, as the social and team views keep theirs.
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      response.write("data: open\n\n");
      return;
    }
    if (request.url?.startsWith("/held")) {
      held.now += 1;
      held.peak = Math.max(held.peak, held.now);
      const answer = (): void => { held.now -= 1; response.writeHead(200).end("held"); };
      if (held.open) answer(); else held.waiting.push(answer);
      return;
    }
    if (request.url === "/big") {
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      let sent = 0;
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      const write = (): void => {
        while (sent < 40) { sent += 1; if (!response.write(chunk)) { response.once("drain", write); return; } }
        response.end();
      };
      write();
      return;
    }
    if (request.url === "/ask-away-peer") {
      // Whether this request may reach a peer that stopped answering: only background sync may not.
      const away = randomUUID();
      markPeerUnreachable(away);
      let refused = false;
      try { beforePeerRequest(away); } catch (error) { refused = error instanceof PeerUnreachableError; }
      response.end(JSON.stringify({ refused }));
      return;
    }
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ from: name, echo: body, secret: "plaintext-marker-1234" })));
  });
  const ownRelay = new RelayServer(db, nodeId, () => name, () => undefined);
  const runtime = new RelayRuntime(db, nodeId, server, {
    knownPeers: known,
    peerOnline: () => undefined,
    membershipsChanged: () => undefined,
    nodeName: () => name,
    ...overrides,
  }, ownRelay);
  runtime.start();
  const created = { name, nodeId, db, server, runtime, requests };
  machines.push(created);
  return created;
}

function token(label: string): string {
  const { secret } = createRelayToken(relayDb, { label, uses: 1, ttlMs: 60_000 });
  return `${origin}/enroll#${relay.fingerprint}.${secret}`;
}

function pin(from: Machine, to: Machine): void {
  pinClusterPublicKey(from.db, to.nodeId, getOrCreateClusterIdentity(to.db, to.nodeId).publicKey);
}

test.after(async () => {
  setRelayTransport(undefined);
  for (const item of machines) item.runtime.stop();
  relay.reload();
  relayHttp.close();
  await rm(root, { recursive: true, force: true });
});

let a: Machine;
let b: Machine;

test("machines join with a token, get unique names and see each other online", async () => {
  a = await machine("office mac", () => b ? [b.nodeId] : []);
  b = await machine("office mac", () => [a.nodeId]);
  a.runtime.addWithToken(token("a"));
  await eventually(() => assert.equal(listMemberships(a.db)[0]?.status, "admitted"));
  b.runtime.addWithToken(token("b"));
  await eventually(() => assert.equal(listMemberships(b.db)[0]?.status, "admitted"));
  assert.equal(listMemberships(a.db)[0].name, "office-mac");
  assert.equal(listMemberships(b.db)[0].name, "office-mac-2", "the second machine with the same name gets a suffix");
  assert.equal(listMemberships(a.db)[0].fingerprint, relay.fingerprint, "the relay key is pinned");
  a.runtime.refreshWatch();
  b.runtime.refreshWatch();
  await eventually(() => { assert.ok(a.runtime.hasRoute(b.nodeId)); assert.ok(b.runtime.hasRoute(a.nodeId)); });
});

test("relay transport errors survive reconnects and history stays bounded", async () => {
  const id = listMemberships(a.db)[0].id;
  recordRelayTransportEvent(a.db, id, "websocket", "error", "handshake timeout");
  for (let i = 0; i < 110; i++) recordRelayTransportEvent(a.db, id, "poll", "connected");
  const events = listRelayTransportEvents(a.db, id);
  assert.equal(events.length, 100);
  assert.equal(events[0].transport, "poll");
  assert.ok(!events.some((entry) => entry.detail === "handshake timeout"));
  recordRelayTransportEvent(a.db, id, "websocket", "error", "retry failed");
  assert.equal(listRelayTransportEvents(a.db, id)[0].detail, "retry failed");
});

test("a used token cannot admit another machine", async () => {
  const link = token("once");
  const first = await machine("first", () => []);
  first.runtime.addWithToken(link);
  await eventually(() => assert.equal(listMemberships(first.db)[0]?.status, "admitted"));
  const second = await machine("second", () => []);
  second.runtime.addWithToken(link);
  await eventually(() => assert.equal(listMemberships(second.db)[0]?.status, "denied"));
  assert.match(listMemberships(second.db)[0].lastError ?? "", /invalid, used or expired/);
});

test("peerFetch reaches a relay-only machine through an encrypted channel the relay cannot read", async () => {
  pin(a, b);
  pin(b, a);
  setRelayTransport(a.runtime);
  sessionFrames.length = 0;
  const response = await peerFetch(`${virtualRelayUrl(b.nodeId)}/hello`, { method: "POST", body: "ping-body-5678", headers: { "Content-Type": "text/plain" } });
  assert.equal(response.status, 200);
  const body = await response.json() as { from: string; echo: string; secret: string };
  assert.deepEqual(body, { from: "office mac", echo: "ping-body-5678", secret: "plaintext-marker-1234" });
  const seen = b.requests.at(-1)!;
  assert.equal(seen.peer, a.nodeId, "the receiver knows which machine proved itself on the channel");
  assert.equal(seen.transport, "peer");
  assert.ok(sessionFrames.length > 0, "the request went through the relay");
  const routed = Buffer.concat(sessionFrames.map((frame) => decodeFrame(frame).type === FRAME_DATA ? (decodeFrame(frame) as { payload: Buffer }).payload : Buffer.alloc(0)));
  assert.equal(routed.includes("ping-body-5678"), false, "the request body is not visible to the relay");
  assert.equal(routed.includes("plaintext-marker-1234"), false, "the response is not visible to the relay");
});

test("a large response flows through the channel's flow control intact", async () => {
  setRelayTransport(a.runtime);
  const response = await peerFetch(`${virtualRelayUrl(b.nodeId)}/big`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, 40 * 64 * 1024);
  assert.ok(bytes.every((value) => value === 0x61));
});

function peerFailureLogs(context: TestContext): () => Array<Record<string, any>> {
  const messages: string[] = [];
  context.mock.method(console, "warn", (message: string) => { if (message.startsWith("{")) messages.push(message); });
  return () => messages.map((message) => JSON.parse(message)).filter((entry) => entry.event === "relay_peer_request_failed");
}

test("peer response timeouts log one private timing record and preserve the caller's error", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  Object.assign(held, { now: 0, peak: 0, open: false });
  const controller = new AbortController();
  const reason = new DOMException("SECRET_ABORT_REASON", "TimeoutError");
  const rejected = assert.rejects(peerFetch(`${virtualRelayUrl(b.nodeId)}/held/SECRET_PATH?token=SECRET_QUERY`, {
    method: "POST", body: "SECRET_BODY", headers: { Authorization: "SECRET_AUTH", Cookie: "SECRET_COOKIE" }, signal: controller.signal,
  }), (error) => error === reason);
  try {
    await eventually(() => assert.equal(held.waiting.length, 1));
    controller.abort(reason);
    await rejected;
    await eventually(() => assert.equal(failures().length, 1));
    const entry = failures()[0];
    assert.equal(entry.peerId, b.nodeId);
    assert.equal(entry.phase, "response");
    assert.equal(entry.code, "TIMEOUT");
    assert.equal(entry.transport, "websocket");
    assert.equal(entry.membershipId, listMemberships(a.db)[0].id);
    for (const key of ["durationMs", "queueMs", "channelMs", "sendMs", "responseMs"]) assert.ok(entry[key] >= 0, key);
    assert.equal(entry.bodyMs, null);
    assert.equal(entry.reusedSocket, false);
    assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(JSON.stringify(entry).includes("SECRET_"), false, "no paths, queries, bodies, headers or error messages are logged");
  } finally { controller.abort(reason); letHeldThrough(); await rejected; }
});

test("an aborted request waiting for an HTTP pool slot reports queue time without inventing a channel", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  Object.assign(held, { now: 0, peak: 0, open: false });
  const occupied = Array.from({ length: 16 }, () => peerFetch(`${virtualRelayUrl(b.nodeId)}/held`).then((answer) => answer.text()));
  const controller = new AbortController();
  try {
    await eventually(() => assert.equal(held.waiting.length, 16));
    const rejected = assert.rejects(peerFetch(`${virtualRelayUrl(b.nodeId)}/queued`, { signal: controller.signal }), /SECRET_CANCEL/);
    controller.abort(new Error("SECRET_CANCEL"));
    await rejected;
    assert.equal(failures().length, 1);
    const entry = failures()[0];
    assert.equal(entry.phase, "queue");
    assert.equal(entry.code, "ABORTED");
    assert.ok(entry.queueMs >= 0);
    for (const key of ["channelMs", "sendMs", "responseMs", "bodyMs", "transport", "membershipId"]) assert.equal(entry[key], null, key);
    assert.equal(JSON.stringify(entry).includes("SECRET_CANCEL"), false);
  } finally { controller.abort(); letHeldThrough(); await Promise.all(occupied); }
});

test("a failed peer identity handshake reports channel setup and the actual polling route", async (context) => {
  const failures = peerFailureLogs(context);
  const client = await machine("diagnostic-unpinned", () => [b.nodeId], { preferPoll: true });
  try {
    client.runtime.addWithToken(token("diagnostic-unpinned"));
    await eventually(() => assert.ok(client.runtime.hasRoute(b.nodeId)));
    setRelayTransport(client.runtime);
    await assert.rejects(peerFetch(`${virtualRelayUrl(b.nodeId)}/private-path`), /fetch failed/);
    assert.equal(failures().length, 1);
    const entry = failures()[0];
    assert.equal(entry.phase, "channel");
    assert.equal(entry.code, "UNKNOWN", "the existing identity check throws an uncoded Error, whose message stays private");
    assert.equal(entry.transport, "poll");
    assert.equal(entry.membershipId, listMemberships(client.db)[0].id);
    assert.ok(entry.channelMs >= 0);
    assert.equal(entry.sendMs, null);
    assert.equal(entry.responseMs, null);
  } finally { setRelayTransport(undefined); client.runtime.stop(); }
});

test("a peer with no available relay reports channel failure with no invented route", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  await assert.rejects(peerFetch(`${virtualRelayUrl(randomUUID())}/absent`, { signal: AbortSignal.timeout(10_000) }), /fetch failed/);
  assert.equal(failures().length, 1);
  const entry = failures()[0];
  assert.equal(entry.phase, "channel");
  assert.equal(entry.code, "ERELAYCHANNEL");
  assert.equal(entry.membershipId, null);
  assert.equal(entry.transport, null);
  assert.equal(entry.responseMs, null);
});

test("successful peer requests stay quiet, clean up abort listeners and measure reused channels separately", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  const controller = new AbortController();
  for (let index = 0; index < 12; index++) {
    const answer = await peerFetch(`${virtualRelayUrl(b.nodeId)}/hello`, { signal: controller.signal });
    assert.equal(answer.status, 200);
    await answer.text();
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.deepEqual(failures(), []);
  Object.assign(held, { now: 0, peak: 0, open: false });
  const rejected = assert.rejects(peerFetch(`${virtualRelayUrl(b.nodeId)}/held`, { signal: controller.signal }), /aborted/);
  try {
    await eventually(() => assert.equal(held.waiting.length, 1));
    controller.abort();
    await rejected;
    assert.equal(failures().length, 1);
    assert.equal(failures()[0].phase, "response");
    assert.equal(failures()[0].reusedSocket, true);
    assert.equal(failures()[0].channelMs, 0);
  } finally { controller.abort(); letHeldThrough(); await rejected; }
});

test("an abort after response headers reports body transfer once, without the abort reason", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  const controller = new AbortController();
  try {
    const answer = await peerFetch(`${virtualRelayUrl(b.nodeId)}/endless`, { signal: controller.signal });
    const rejected = assert.rejects(answer.arrayBuffer());
    controller.abort(new Error("SECRET_BODY_ABORT"));
    await rejected;
    assert.equal(failures().length, 1);
    assert.equal(failures()[0].phase, "body");
    assert.ok(failures()[0].bodyMs >= 0);
    assert.equal(JSON.stringify(failures()).includes("SECRET_BODY_ABORT"), false);
  } finally { controller.abort(); setRelayTransport(undefined); }
});

for (const finishUpload of [false, true]) {
  test(`an early response keeps body timing correct when upload ${finishUpload ? "finishes later" : "is unfinished"}`, async (context) => {
    const failures = peerFailureLogs(context);
    setRelayTransport(a.runtime);
    const controller = new AbortController();
    let upload!: ReadableStreamDefaultController;
    let uploadClosed = false;
    const body = new ReadableStream({ start(stream) { upload = stream; stream.enqueue(new Uint8Array([1, 2, 3])); } });
    const incoming = new Promise<IncomingMessage>((resolve) => b.server.once("request", resolve));
    try {
      const answer = await peerFetch(`${virtualRelayUrl(b.nodeId)}/endless`, { method: "POST", body, signal: controller.signal });
      const rejected = assert.rejects(answer.arrayBuffer());
      if (finishUpload) {
        const request = await incoming;
        const received = new Promise((resolve) => request.once("end", resolve));
        upload.close(); uploadClosed = true;
        await received;
      }
      controller.abort();
      await rejected;
      assert.equal(failures().length, 1);
      assert.equal(failures()[0].phase, "body");
      assert.ok(failures()[0].bodyMs >= 0);
      assert.equal(failures()[0].responseMs, finishUpload ? 0 : null, "an early answer never creates a negative response wait");
    } finally { if (!uploadClosed) upload.close(); controller.abort(); setRelayTransport(undefined); }
  });
}

test("a peer that drops while its answer is streamed to a browser ends that answer, not the node", async () => {
  setRelayTransport(a.runtime);
  let fetched!: Promise<globalThis.Response>;
  const front = http.createServer((_request, response) => {
    fetched = peerFetch(`${virtualRelayUrl(b.nodeId)}/endless`);
    void fetched.then(async (answer) => {
      response.writeHead(answer.status);
      await streamBody(answer.body!, response);
    });
  });
  const port = await listen(front);
  const incoming = new Promise<IncomingMessage>((resolve) => b.server.once("request", resolve));
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/`);
    const reader = answer.body!.getReader();
    assert.equal((await reader.read()).done, false, "the answer had started");
    (await incoming).socket.destroy();
    await assert.rejects(async () => { while (!(await reader.read()).done); });
    await fetched;
  } finally { front.close(); setRelayTransport(undefined); }
});

test("a truncated peer response logs its body failure without a caller abort", async (context) => {
  const failures = peerFailureLogs(context);
  setRelayTransport(a.runtime);
  // A fast close can arrive before the HTTP response has been wrapped as a fetch Response.
  await assert.rejects(async () => {
    const answer = await peerFetch(`${virtualRelayUrl(b.nodeId)}/truncated`);
    await answer.arrayBuffer();
  });
  assert.equal(failures().length, 1);
  assert.equal(failures()[0].phase, "body");
  assert.equal(failures()[0].code, "ECONNRESET");
  assert.ok(failures()[0].bodyMs >= 0);
});

test("a machine refuses to talk to a peer whose key it has not pinned", async () => {
  const c = await machine("unpinned", () => [b.nodeId]);
  c.runtime.addWithToken(token("c"));
  await eventually(() => assert.equal(listMemberships(c.db)[0]?.status, "admitted"));
  c.runtime.refreshWatch();
  await eventually(() => assert.ok(c.runtime.hasRoute(b.nodeId)));
  const stream = c.runtime.openStream(b.nodeId, "peer");
  const error = await new Promise<Error>((resolve) => stream.once("error", resolve));
  assert.match(error.message, /no pinned key/);
});

test("access requests wait for the operator, who sees the same pairing code", async () => {
  const d = await machine("requester", () => []);
  d.runtime.requestAccess(origin);
  await eventually(() => assert.equal(listMemberships(d.db)[0]?.status, "pending"));
  const shown = listMemberships(d.db)[0].pairingCode;
  const pending = relayMachine(relayDb, d.nodeId)!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.pairingCode, shown, "both sides show the same code");
  const nonce = listMemberships(d.db)[0].requestNonce!;
  assert.equal(shown, pairingCode(clusterPublicKeyFingerprint(getOrCreateClusterIdentity(d.db, d.nodeId).publicKey), relay.fingerprint, d.nodeId, nonce), "the machine computes its own code");
  relay.approve(d.nodeId, "test operator");
  await eventually(() => assert.equal(listMemberships(d.db)[0]?.status, "admitted"));
  assert.equal(listMemberships(d.db)[0].name, "requester");
});

test("the phone gateway proxies a named machine's UI and marks the request as a gateway request", async () => {
  const name = listMemberships(a.db)[0].name!;
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port: relayPort, path: "/api/health", headers: { Host: `${name}.localhost:${relayPort}`, "X-Forwarded-For": "203.0.113.9" } }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", reject);
    request.end();
  });
  assert.equal(answer.status, 200, answer.body);
  const seen = a.requests.at(-1)!;
  assert.equal(seen.transport, "gateway");
  assert.equal(seen.peer, undefined, "a gateway request carries no machine identity");
  assert.equal(seen.remoteAddress, "203.0.113.9", "behind a loopback proxy the phone's forwarded address is used");
});

test("phone sign-in off makes the machine's name answer 404", async () => {
  const membershipId = listMemberships(b.db)[0].id;
  b.runtime.setPhoneSignIn(membershipId, false);
  const name = listMemberships(b.db)[0].name!;
  await eventually(async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port: relayPort, path: "/", headers: { Host: `${name}.localhost:${relayPort}` } }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
      request.on("error", reject);
      request.end();
    });
    assert.equal(status, 404);
  });
  b.runtime.setPhoneSignIn(membershipId, true);
});

test("a gateway channel ended by an upgrade refusal survives its relay going away", async () => {
  const stream = a.runtime.acceptIncoming({ channel: 1, from: a.nodeId, fromKey: "", kind: "gateway", purpose: "webhook" }, LOCAL_RELAY_ID);
  assert.ok(stream instanceof RelayStream);
  // Node removes its own error listener when it hands an upgrade to the app, which may refuse it with end().
  const closed = new Promise((resolve) => stream.once("close", resolve));
  stream.destroy(new Error("Shutting down"));
  await closed;
});

test("revoking a machine disconnects it and keeps its name reserved", async () => {
  const e = await machine("revoked", () => []);
  e.runtime.addWithToken(token("e"));
  await eventually(() => assert.equal(listMemberships(e.db)[0]?.status, "admitted"));
  const name = listMemberships(e.db)[0].name!;
  relay.setStatus(e.nodeId, "revoked", "test operator");
  await eventually(() => assert.equal(listMemberships(e.db)[0]?.status, "revoked"));
  assert.equal(relay.isOnline(e.nodeId), false);
  const f = await machine("revoked", () => []);
  f.runtime.addWithToken(token("f"));
  await eventually(() => assert.equal(listMemberships(f.db)[0]?.status, "admitted"));
  assert.notEqual(listMemberships(f.db)[0].name, name, "a revoked machine's name is not handed out again");
});

test("a peer whose direct URL is down is reached through a shared relay", async () => {
  // A knows B by a direct URL that nothing listens on, as when a Tailscale address is unreachable.
  const closed = http.createServer();
  const deadPort = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
  ensurePeerEndpointSchema(a.db);
  a.db.prepare("INSERT OR REPLACE INTO cluster_v2_peer_endpoints(context_kind,context_id,node_id,name,url) VALUES('twin',?,?,?,?)").run(randomUUID(), b.nodeId, "b", `http://127.0.0.1:${deadPort}`);
  setRelayTransport(a.runtime);
  const response = await peerFetch(`http://127.0.0.1:${deadPort}/fallback`, { method: "POST", body: "via-relay" }, b.nodeId);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { echo: string }).echo, "via-relay");
  assert.equal(b.requests.at(-1)?.transport, "peer", "the request arrived on a relay channel");
});

// A machine on an older release may still ask for a tunnel for the sync tool it used. The relay knows no
// such channel, so it is refused; a peer channel between the same two machines works.
test("a channel of a kind the relay does not know is refused, even from a pinned peer", async () => {
  const g = await machine("tunnel-source", () => []);
  const h = await machine("tunnel-target", () => []);
  for (const item of [g, h]) item.runtime.addWithToken(token(item.name));
  await eventually(() => { assert.equal(listMemberships(g.db)[0]?.status, "admitted"); assert.equal(listMemberships(h.db)[0]?.status, "admitted"); });
  pin(g, h);
  pin(h, g);
  g.runtime.ensureWatched(h.nodeId);
  await eventually(() => assert.ok(g.runtime.hasRoute(h.nodeId)));

  const tunnel = g.runtime.openStream(h.nodeId, "tunnel" as "peer");
  const outcome = await new Promise<string>((resolve) => {
    tunnel.once("relay-ready", () => resolve("opened"));
    tunnel.once("error", (error: Error) => resolve(error.message));
  });
  assert.match(outcome, /Invalid request/);
  assert.equal(h.requests.length, 0, "nothing of the refused channel reaches the machine's HTTP server");

  const peer = g.runtime.openStream(h.nodeId, "peer");
  await new Promise<void>((resolve, reject) => { peer.once("relay-ready", resolve); peer.once("error", reject); });
  peer.destroy();
});

test("a machine that cannot use WebSockets connects by long-polling and still reaches peers both ways", async () => {
  const polled = await machine("behind-proxy", () => [b.nodeId], { preferPoll: true });
  polled.runtime.addWithToken(token("polled"));
  await eventually(() => assert.equal(listMemberships(polled.db)[0]?.status, "admitted"));
  pin(polled, b);
  pin(b, polled);
  polled.runtime.refreshWatch();
  await eventually(() => assert.ok(polled.runtime.hasRoute(b.nodeId)));
  setRelayTransport(polled.runtime);
  const outbound = await peerFetch(`${virtualRelayUrl(b.nodeId)}/from-poll`, { method: "POST", body: "over-long-poll" });
  assert.equal((await outbound.json() as { echo: string }).echo, "over-long-poll");
  const big = await peerFetch(`${virtualRelayUrl(b.nodeId)}/big`);
  assert.equal(Buffer.from(await big.arrayBuffer()).length, 40 * 64 * 1024, "flow control works over long-polling too");
  b.runtime.ensureWatched(polled.nodeId);
  await eventually(() => assert.ok(b.runtime.hasRoute(polled.nodeId)));
  setRelayTransport(b.runtime);
  const inbound = await peerFetch(`${virtualRelayUrl(polled.nodeId)}/to-poll`, { method: "POST", body: "pushed-to-poller" });
  assert.equal((await inbound.json() as { echo: string; from: string }).echo, "pushed-to-poller");
});

// 2026-12-10: behind a VPN that silences WebSockets, the proxy in front of a relay answered a poll with 502 every few
// minutes, and each one closed the whole session: every request and conversation open to that machine failed at once.
test("long-polling keeps its channels through failed requests, even ones the relay had already answered", async () => {
  const polled = await machine("flaky-proxy", () => [b.nodeId], { preferPoll: true });
  polled.runtime.addWithToken(token("flaky-proxy"));
  await eventually(() => assert.equal(listMemberships(polled.db)[0]?.status, "admitted"));
  pin(polled, b);
  pin(b, polled);
  polled.runtime.refreshWatch();
  await eventually(() => assert.ok(polled.runtime.hasRoute(b.nodeId)));
  setRelayTransport(polled.runtime);
  const id = listMemberships(polled.db)[0].id;
  const connection = (polled.runtime as any).connections.get(id);
  const client = connection.ws;
  assert.equal(client.acks, true, "the relay agreed to acknowledgements");
  // Every third request is acted on by the relay and its answer then lost: a receive whose frames the relay handed
  // out, or a send it delivered. Sent again, neither may lose or repeat a frame, or the encrypted channels break.
  const real = client.request.bind(client);
  let calls = 0;
  client.request = async (...args: unknown[]) => {
    const answer = await real(...args);
    calls += 1;
    if (calls % 3 === 0) throw Object.assign(new Error("Relay poll failed (HTTP 502)"), { status: 502 });
    return answer;
  };
  try {
    const body = "x".repeat(300 * 1024);
    const echoed = await peerFetch(`${virtualRelayUrl(b.nodeId)}/through-flaky-proxy`, { method: "POST", body });
    assert.equal((await echoed.json() as { echo: string }).echo, body);
    const big = await peerFetch(`${virtualRelayUrl(b.nodeId)}/big`);
    assert.equal(Buffer.from(await big.arrayBuffer()).length, 40 * 64 * 1024);
    assert.ok(calls >= 6, `${calls} requests`);
    assert.equal(connection.ws, client, "one session carried everything");
    const events = listRelayTransportEvents(polled.db, id);
    assert.ok(events.some((entry) => entry.event === "interrupted"));
    assert.ok(events.some((entry) => entry.event === "resumed"));
    assert.ok(!events.some((entry) => entry.transport === "poll" && entry.event === "closed"));
  } finally {
    client.request = real;
  }
});

test("against a relay that does not know acknowledgements, long-polling closes on a failed request as before", async () => {
  const prototype = PollClient.prototype as unknown as { request: (query: string, ...rest: unknown[]) => Promise<unknown> };
  const original = prototype.request;
  // An older relay ignores `acks=1` and answers without it.
  prototype.request = function (this: unknown, query: string, ...rest: unknown[]) { return original.call(this, query.replace("&acks=1", ""), ...rest); };
  try {
    const client = await machine("older-relay", () => [b.nodeId], { preferPoll: true, reconnectScale: 0.01 });
    client.runtime.addWithToken(token("older-relay"));
    await eventually(() => assert.equal(listMemberships(client.db)[0]?.status, "admitted"));
    pin(client, b);
    pin(b, client);
    client.runtime.refreshWatch();
    await eventually(() => assert.ok(client.runtime.hasRoute(b.nodeId)));
    setRelayTransport(client.runtime);
    const id = listMemberships(client.db)[0].id;
    const connection = (client.runtime as any).connections.get(id);
    const dropped = connection.ws;
    assert.equal(dropped.acks, false);
    dropped.request = () => Promise.reject(Object.assign(new Error("Relay poll failed (HTTP 502)"), { status: 502 }));
    await peerFetch(`${virtualRelayUrl(b.nodeId)}/to-older-relay`, { method: "POST", body: "{}", signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    await eventually(() => assert.ok(connection.ws && connection.ws !== dropped && connection.connected));
    assert.ok(!listRelayTransportEvents(client.db, id).some((entry) => entry.event === "interrupted"));
  } finally {
    prototype.request = original;
  }
});

// Background sync that found the relay gone reconnected inside its own context, and every request
// that later arrived over that connection, a person's takeover included, was then refused peers as background sync.
test("a relay connection that background sync found dead and reopened still takes ordinary requests", async () => {
  const client = await machine("background-reconnect", () => [b.nodeId], { preferPoll: true, reconnectScale: 0.01, pollRetryMs: 300 });
  client.runtime.addWithToken(token("background-reconnect"));
  await eventually(() => assert.equal(listMemberships(client.db)[0]?.status, "admitted"));
  pin(client, b);
  pin(b, client);
  client.runtime.refreshWatch();
  await eventually(() => assert.ok(client.runtime.hasRoute(b.nodeId)));
  const id = listMemberships(client.db)[0].id;
  const connection = (client.runtime as any).connections.get(id);
  const dropped = connection.ws;
  dropped.request = () => Promise.reject(new Error("Relay poll failed (HTTP 502)"));
  inBackground(() => client.runtime.refreshWatch());
  await eventually(() => assert.ok(connection.ws && connection.ws !== dropped && connection.connected));
  b.runtime.ensureWatched(client.nodeId);
  await eventually(() => assert.ok(b.runtime.hasRoute(client.nodeId)));
  setRelayTransport(b.runtime);
  const answer = await peerFetch(`${virtualRelayUrl(client.nodeId)}/ask-away-peer`, { method: "POST", body: "{}" });
  assert.deepEqual(await answer.json(), { refused: false });
});

test("polling retries WebSocket and returns only after in-flight channels finish", async () => {
  const client = await machine("poll-recovery", () => [b.nodeId], { preferPoll: true, websocketRetryMs: 600 });
  client.runtime.addWithToken(token("poll-recovery"));
  await eventually(() => assert.equal(listMemberships(client.db)[0]?.status, "admitted"));
  client.runtime.refreshWatch();
  await eventually(() => assert.equal(client.runtime.hasRoute(b.nodeId), true));
  pin(client, b);
  const id = listMemberships(client.db)[0].id;
  // A held HTTP request delays the transport switch once the retry is due.
  const stream = client.runtime.openStream(b.nodeId, "peer");
  await new Promise<void>((resolve) => stream.once("relay-ready", resolve));
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal((client.runtime as any).connections.get(id).ws.constructor.name, "PollClient");
  stream.destroy();
  await eventually(() => assert.equal((client.runtime as any).connections.get(id).ws?.constructor.name, "WebSocket"));
  await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.transport === "websocket" && entry.event === "connected")));
  assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.event === "retry"));
});

test("a machine that always has requests in flight still returns from polling to WebSocket", async () => {
  const client = await machine("poll-busy", () => [b.nodeId], { preferPoll: true, websocketRetryMs: 150 });
  client.runtime.addWithToken(token("poll-busy"));
  await eventually(() => assert.equal(listMemberships(client.db)[0]?.status, "admitted"));
  client.runtime.refreshWatch();
  await eventually(() => assert.equal(client.runtime.hasRoute(b.nodeId), true));
  pin(client, b);
  const id = listMemberships(client.db)[0].id;
  // This channel never closes, as on a machine whose sync and open conversations always hold some.
  const stream = client.runtime.openStream(b.nodeId, "peer");
  stream.on("error", () => {});
  try {
    await new Promise<void>((resolve) => stream.once("relay-ready", resolve));
    await eventually(() => assert.equal((client.runtime as any).connections.get(id).ws?.constructor.name, "WebSocket"));
    await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.transport === "websocket" && entry.event === "connected")));
    assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.event === "retry" && entry.detail.endsWith("with requests in flight")));
  } finally { stream.destroy(); client.runtime.stop(); }
});

test("a machine with no network keeps its transport instead of moving to long-polling", async () => {
  // As right after waking: the relay's name does not resolve, which says nothing about WebSockets.
  const offline = await machine("no-network", () => [], { reconnectScale: 0.002 });
  try {
    const membership = offline.runtime.addWithToken(`https://relay-unresolvable.invalid/enroll#${relay.fingerprint}.${"a".repeat(43)}`);
    const events = () => listRelayTransportEvents(offline.db, membership.id);
    await eventually(() => assert.ok(events().filter((entry) => entry.event === "closed").length >= 4), 20_000);
    assert.ok(events().some((entry) => /ENOTFOUND|EAI_AGAIN/.test(entry.detail)), JSON.stringify(events()[0]));
    assert.deepEqual(events().filter((entry) => entry.event === "fallback"), []);
    assert.ok(events().every((entry) => entry.transport === "websocket"));
  } finally { offline.runtime.stop(); }
});

test("failed WebSocket re-probe restores polling and tries again later", async () => {
  const other = await secondRelay();
  const original = other.server.handleUpgrade;
  let blockWebSocket = true;
  other.server.handleUpgrade = function (request, socket, head) {
    if (blockWebSocket) { socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); return true; }
    return original.call(this, request, socket, head);
  };
  const client = await machine("retry-failure", () => [], { preferPoll: true, websocketRetryMs: 150 });
  try {
    client.runtime.addWithToken(other.token("retry-failure"));
    const id = listMemberships(client.db)[0].id;
    await eventually(() => assert.equal((client.runtime as any).connections.get(id).connected, true));
    await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.transport === "websocket" && entry.event === "error")));
    await eventually(() => assert.equal((client.runtime as any).connections.get(id).ws?.constructor.name, "PollClient"));
    blockWebSocket = false;
    await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.transport === "websocket" && entry.event === "connected")));
    const events = listRelayTransportEvents(client.db, id);
    assert.ok(events.some((entry) => entry.transport === "poll" && entry.event === "connected"), "polling reconnected after failed re-probe");
    assert.equal(events.filter((entry) => entry.transport === "websocket" && entry.event === "error").length, 1, "one failed probe returns straight to polling");
    assert.ok(events.some((entry) => entry.event === "fallback" && entry.detail === "WebSocket retry failed"));
  } finally { client.runtime.stop(); other.close(); }
});

test("peerWebSocket opens a WebSocket to a relay-only peer through the relay", async () => {
  const sockets = new WebSocketServer({ server: b.server, path: "/ws" });
  sockets.on("connection", (socket, request) => {
    const peer = relayPeerOf(request.socket)?.nodeId;
    socket.on("message", (data) => socket.send(`${peer}:${String(data)}`));
  });
  setRelayTransport(a.runtime);
  const client = peerWebSocket(`wss://${b.nodeId}.relay.invalid/ws?mode=test`, { headers: { Authorization: "unused" } });
  await new Promise<void>((resolve, reject) => { client.once("open", () => resolve()); client.once("error", reject); });
  client.send("hello-socket");
  const reply = await new Promise<string>((resolve) => client.once("message", (data) => resolve(String(data))));
  assert.equal(reply, `${a.nodeId}:hello-socket`, "the receiving side sees the proven machine on the socket's channel");
  client.close();
  sockets.close();
});

test("when the reader aborts mid-transfer, the sending side's response closes instead of hanging", async () => {
  setRelayTransport(a.runtime);
  endlessClosed.length = 0;
  const controller = new AbortController();
  const response = await peerFetch(`${virtualRelayUrl(b.nodeId)}/endless`, { signal: controller.signal });
  const reader = response.body!.getReader();
  await reader.read();
  controller.abort();
  await reader.cancel().catch(() => undefined);
  await eventually(() => assert.deepEqual(endlessClosed, ["office mac"]), 10_000);
});

test("a refused machine on long-polling learns why instead of retrying forever", async () => {
  const link = token("spent");
  const first = await machine("first-poll", () => []);
  first.runtime.addWithToken(link);
  await eventually(() => assert.equal(listMemberships(first.db)[0]?.status, "admitted"));
  const refused = await machine("refused-poll", () => [], { preferPoll: true });
  refused.runtime.addWithToken(link);
  await eventually(() => assert.equal(listMemberships(refused.db)[0]?.status, "denied"));
  assert.match(listMemberships(refused.db)[0].lastError ?? "", /invalid, used or expired/);
});

test("a direct address that silently drops packets falls back to the relay quickly", async () => {
  ensurePeerEndpointSchema(a.db);
  // TEST-NET-1 is never routed: a connect either hangs or fails, like an offline Tailscale host.
  const blackHole = "http://192.0.2.1:9";
  a.db.prepare("INSERT OR REPLACE INTO cluster_v2_peer_endpoints(context_kind,context_id,node_id,name,url) VALUES('twin',?,?,?,?)").run(randomUUID(), b.nodeId, "b", blackHole);
  setRelayTransport(a.runtime);
  a.runtime.ensureWatched(b.nodeId);
  await eventually(() => assert.ok(a.runtime.hasRoute(b.nodeId)));
  const started = Date.now();
  const response = await peerFetch(`${blackHole}/probe`, { method: "POST", body: "around-the-hole" }, b.nodeId);
  assert.equal((await response.json() as { echo: string }).echo, "around-the-hole");
  assert.ok(Date.now() - started < 8_000, `took ${Date.now() - started} ms; the direct connect timeout was waited out`);
});

/** A working direct address for `peer`: requests land in the same handler its relay channels use. */
async function directAddress(t: TestContext, peer: Machine): Promise<string> {
  const direct = http.createServer((request, response) => peer.server.emit("request", request, response));
  const port = await listen(direct);
  t.after(() => { direct.closeAllConnections(); direct.close(); });
  return `http://127.0.0.1:${port}`;
}

// 2026-12-10: the homeserver, the home Mac and Contigos answered on the tailnet in 0.06–0.65 s while hundreds of
// requests relayed to them timed out. Relay-first (2026-11-03) is kept only until the peer's own address answers.
test("a peer's own address is used once it answers a check; until then the relay carries the request", async (t) => {
  const direct = await directAddress(t, b);
  setRelayTransport(a.runtime);
  a.runtime.ensureWatched(b.nodeId);
  await eventually(() => assert.ok(a.runtime.hasRoute(b.nodeId)));
  assert.equal(peerUsesRelay(b.nodeId, direct), true);
  const first = await peerFetch(`${direct}/before-the-check`, { method: "POST", body: "before-the-check" }, b.nodeId);
  assert.equal((await first.json() as { echo: string }).echo, "before-the-check");
  assert.equal(b.requests.at(-1)?.transport, "peer", "nothing has checked the address yet: the relay carries it");
  await eventually(async () => {
    await (await peerFetch(`${direct}/after-the-check`, {}, b.nodeId)).arrayBuffer();
    assert.deepEqual({ url: b.requests.at(-1)?.url, transport: b.requests.at(-1)?.transport }, { url: "/after-the-check", transport: undefined }, "it answered: requests go to it");
  });
  assert.equal(peerUsesRelay(b.nodeId, direct), false);
});

test("a peer's own address that stops answering hands its requests back to the relay", async () => {
  const server = http.createServer((request, response) => b.server.emit("request", request, response));
  const direct = `http://127.0.0.1:${await listen(server)}`;
  setRelayTransport(a.runtime);
  a.runtime.ensureWatched(b.nodeId);
  await eventually(() => assert.ok(a.runtime.hasRoute(b.nodeId)));
  await eventually(async () => {
    await (await peerFetch(`${direct}/direct`, {}, b.nodeId)).arrayBuffer();
    assert.equal(b.requests.at(-1)?.transport, undefined);
  });
  // The address goes away (a VPN switched on, the tailnet down): the request still arrives, through the relay.
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const response = await peerFetch(`${direct}/address-gone`, { method: "POST", body: "address-gone" }, b.nodeId);
  assert.equal((await response.json() as { echo: string }).echo, "address-gone");
  assert.equal(b.requests.at(-1)?.transport, "peer");
  assert.equal(peerUsesRelay(b.nodeId, direct), true, "and the relay stays first for a while");
});

test("when the relay does not open a channel in time, the request goes to the peer's own address, which stays first for a while", async (t) => {
  const p = await machine("open-timeout", () => [b.nodeId], { channelOpenMs: 300 });
  t.after(() => { setRelayTransport(undefined); p.runtime.stop(); });
  p.runtime.addWithToken(token("open-timeout"));
  await eventually(() => assert.equal(listMemberships(p.db)[0]?.status, "admitted"));
  p.runtime.refreshWatch();
  await eventually(() => assert.ok(p.runtime.hasRoute(b.nodeId)));
  const direct = await directAddress(t, b);
  // A relay link that went quiet: the request to open a channel leaves, and no answer comes back.
  const hub = (p.runtime as any).connections.get(listMemberships(p.db)[0].id).hub;
  const send = hub.options.send;
  hub.options.send = () => undefined;
  setRelayTransport(p.runtime);
  const started = Date.now();
  const first = await peerFetch(`${direct}/around-the-silence`, { method: "POST", body: "around-the-silence" }, b.nodeId);
  assert.equal((await first.json() as { echo: string }).echo, "around-the-silence");
  assert.equal(b.requests.at(-1)?.transport, undefined, "it arrived on the peer's own address");
  assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
  hub.options.send = send;
  await (await peerFetch(`${direct}/still-direct`, {}, b.nodeId)).arrayBuffer();
  assert.deepEqual(b.requests.at(-1) && { url: b.requests.at(-1)!.url, transport: b.requests.at(-1)!.transport }, { url: "/still-direct", transport: undefined }, "the relay is not tried first again right away");
});

test("a WebSocket that opens and then goes silent, as through some VPNs, moves the machine to long-polling", async (t) => {
  const other = await secondRelay();
  const original = other.server.handleUpgrade;
  other.server.handleUpgrade = function (request, socket, head) {
    // The handshake and the first frames pass; after that nothing more reaches the machine.
    setTimeout(() => {
      (socket as any).write = (...args: unknown[]) => { const done = args.find((item) => typeof item === "function") as (() => void) | undefined; if (done) process.nextTick(done); return true; };
    }, 300);
    return original.call(this, request, socket, head);
  };
  const client = await machine("goes-silent", () => [], { silenceLimitMs: 900, websocketRetryMs: 60_000 });
  t.after(() => { client.runtime.stop(); other.close(); });
  client.runtime.addWithToken(other.token("goes-silent"));
  const id = listMemberships(client.db)[0].id;
  await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.event === "fallback" && entry.detail === "WebSocket went silent after opening")), 15_000);
  const silentWebSockets = listRelayTransportEvents(client.db, id).filter((entry) => entry.transport === "websocket" && entry.detail.startsWith("No relay frames"));
  assert.equal(silentWebSockets.length, 2, "two silent WebSockets in a row, then polling");
  await eventually(() => assert.ok(listRelayTransportEvents(client.db, id).some((entry) => entry.transport === "poll" && entry.event === "connected")));
  assert.equal((client.runtime as any).connections.get(id).usePoll, true);
});

test("a request waiting on a WebSocket that went silent finds out in seconds, not at the silence limit", async (t) => {
  const other = await secondRelay();
  const sockets: unknown[] = [];
  const silenced = new Set<unknown>();
  const original = other.server.handleUpgrade;
  other.server.handleUpgrade = function (request, socket, head) {
    sockets.push(socket);
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean;
    (socket as any).write = (...args: unknown[]) => {
      if (!silenced.has(socket)) return write(...args);
      // As through the VPN: the relay's frames are taken and never arrive.
      const done = args.find((item) => typeof item === "function") as (() => void) | undefined;
      if (done) process.nextTick(done);
      return true;
    };
    return original.call(this, request, socket, head);
  };
  let q: Machine | undefined;
  const p = await machine("probe-p", () => q ? [q.nodeId] : [], { probeAnswerMs: 1_000 });
  t.after(() => { setRelayTransport(undefined); p.runtime.stop(); q?.runtime.stop(); other.close(); });
  p.runtime.addWithToken(other.token("probe-p"));
  await eventually(() => assert.equal(listMemberships(p.db)[0]?.status, "admitted"));
  const linkOfP = sockets.at(-1);
  q = await machine("probe-q", () => [p.nodeId]);
  q.runtime.addWithToken(other.token("probe-q"));
  await eventually(() => assert.equal(listMemberships(q!.db)[0]?.status, "admitted"));
  pin(p, q);
  p.runtime.refreshWatch();
  await eventually(() => assert.ok(p.runtime.hasRoute(q!.nodeId)));
  setRelayTransport(p.runtime);
  const id = listMemberships(p.db)[0].id;
  silenced.add(linkOfP);
  const started = Date.now();
  // The default silence limit is 90 s; the request's own ping finds the dead link.
  await peerFetch(`${virtualRelayUrl(q.nodeId)}/into-the-silence`, {}, q.nodeId).then((response) => response.arrayBuffer(), () => undefined);
  assert.ok(Date.now() - started < 6_000, `the request waited ${Date.now() - started} ms`);
  assert.ok(listRelayTransportEvents(p.db, id).some((entry) => entry.transport === "websocket" && entry.event === "closed" && entry.detail.startsWith("No answer from the relay")));
  await eventually(() => assert.ok(p.runtime.hasRoute(q!.nodeId)));
  assert.equal((await peerFetch(`${virtualRelayUrl(q.nodeId)}/after-the-silence`, {}, q.nodeId)).status, 200, "the new link carries the next request");
});

test("a silent fallback is remembered for half a day, until a WebSocket stays up", () => {
  const db = new DatabaseSync(":memory:");
  ensureRelaySchema(db);
  const id = randomUUID();
  assert.equal(websocketsWentSilent(db, id, 60_000), false);
  recordRelayTransportEvent(db, id, "poll", "fallback", SILENT_FALLBACK_DETAIL);
  recordRelayTransportEvent(db, id, "poll", "connected");
  assert.equal(websocketsWentSilent(db, id, 60_000), true);
  assert.equal(websocketsWentSilent(db, id, 60_000, Date.now() + 120_000), false, "too long ago");
  recordRelayTransportEvent(db, id, "websocket", "stable", "WebSocket stayed up past the silence limit");
  assert.equal(websocketsWentSilent(db, id, 60_000), false);
  assert.equal(websocketsWentSilent(db, randomUUID(), 60_000), false, "per relay");
});

test("after WebSockets went silent, a restart starts on long-polling, and another network tests them again sooner", async () => {
  const c = await machine("remembers-silence", () => []);
  c.runtime.addWithToken(token("remembers-silence"));
  await eventually(() => assert.equal(listMemberships(c.db)[0]?.status, "admitted"));
  const id = listMemberships(c.db)[0].id;
  const restart = (): any => {
    c.runtime.stop();
    c.runtime = new RelayRuntime(c.db, c.nodeId, c.server, { knownPeers: () => [], peerOnline: () => undefined, membershipsChanged: () => undefined, nodeName: () => c.name }, new RelayServer(c.db, c.nodeId, () => c.name, () => undefined));
    c.runtime.start();
    return (c.runtime as any).connections.get(id);
  };
  recordRelayTransportEvent(c.db, id, "poll", "fallback", SILENT_FALLBACK_DETAIL);
  let connection = restart();
  assert.equal(connection.usePoll, true, "starts on long-polling");
  assert.equal(connection.silentFallback, true, "and tests WebSockets rarely");
  await eventually(() => assert.deepEqual([listRelayTransportEvents(c.db, id)[0].transport, listRelayTransportEvents(c.db, id)[0].event], ["poll", "connected"]));
  c.runtime.networkTick(false, "en0=192.0.2.10");
  assert.equal(connection.silentFallback, false, "on another network WebSockets are tested at the usual interval");
  recordRelayTransportEvent(c.db, id, "websocket", "stable", "WebSocket stayed up past the silence limit");
  connection = restart();
  assert.equal(connection.usePoll, false, "a WebSocket that stayed up since is used again");
  await eventually(() => assert.deepEqual([listRelayTransportEvents(c.db, id)[0].transport, listRelayTransportEvents(c.db, id)[0].event], ["websocket", "connected"]));
});

test("a request reaches only the peer the caller named, whatever URL it was given", async () => {
  setRelayTransport(a.runtime);
  // A relay-only URL naming a different node than the intended peer is refused, not followed.
  await assert.rejects(peerFetch(`${virtualRelayUrl(b.nodeId)}/hello`, {}, randomUUID()), /fetch failed/);
  // Without a named peer, a direct URL is only ever tried directly: no relay fallback by URL lookup.
  const closed = http.createServer();
  const deadPort = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
  await assert.rejects(peerFetch(`http://127.0.0.1:${deadPort}/hello`), /fetch failed/);
});

test("an access request filed under someone else's node ID cannot lock that machine out", async () => {
  const victim = await machine("victim", () => []);
  const squatterDb = new DatabaseSync(path.join(root, `squatter-${randomUUID()}.db`));
  const squatterKey = getOrCreateClusterIdentity(squatterDb, randomUUID()).publicKey;
  // A pending request with the victim's node ID but another key, as an attacker could file.
  const { upsertPendingMachine } = await import("../src/relay/store.js");
  upsertPendingMachine(relayDb, victim.nodeId, squatterKey, "victim", "000000");
  victim.runtime.addWithToken(token("victim"));
  await eventually(() => assert.equal(listMemberships(victim.db)[0]?.status, "admitted"));
  assert.equal(relayMachine(relayDb, victim.nodeId)?.publicKey, getOrCreateClusterIdentity(victim.db, victim.nodeId).publicKey, "the token holder's key wins");
});

test("a removed key cannot come back under a new node ID", async () => {
  const removed = await machine("comeback", () => []);
  removed.runtime.addWithToken(token("comeback"));
  await eventually(() => assert.equal(listMemberships(removed.db)[0]?.status, "admitted"));
  relay.setStatus(removed.nodeId, "revoked", "test operator");
  await eventually(() => assert.equal(listMemberships(removed.db)[0]?.status, "revoked"));
  // Same key, new node ID: copy the identity row under a fresh ID.
  const otherId = randomUUID();
  const cloneDb = new DatabaseSync(path.join(root, `${otherId}.db`));
  const row = removed.db.prepare("SELECT public_key, private_key_encrypted FROM cluster_v2_identity WHERE singleton=1").get() as { public_key: string; private_key_encrypted: string };
  cloneDb.exec("CREATE TABLE cluster_v2_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), node_id TEXT UNIQUE NOT NULL, public_key TEXT NOT NULL, private_key_encrypted TEXT NOT NULL)");
  cloneDb.prepare("INSERT INTO cluster_v2_identity VALUES (1, ?, ?, ?)").run(otherId, row.public_key, row.private_key_encrypted);
  ensureRelaySchema(cloneDb);
  const clone = new RelayRuntime(cloneDb, otherId, http.createServer(), {
    knownPeers: () => [],
    peerOnline: () => undefined, membershipsChanged: () => undefined, nodeName: () => "comeback",
  }, new RelayServer(cloneDb, otherId, () => "comeback", () => undefined));
  clone.start();
  try {
    clone.addWithToken(token("comeback-again"));
    await eventually(() => assert.equal(listMemberships(cloneDb)[0]?.status, "revoked"));
  } finally { clone.stop(); }
});

test("a machine answering its gateway with an invalid status gets a 502, and the relay keeps running", async () => {
  const name = listMemberships(a.db)[0].name!;
  const ask = (target: string): Promise<number> => new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port: relayPort, path: target, headers: { Host: `${name}.localhost:${relayPort}` } }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    request.on("error", reject);
    request.end();
  });
  const warnings: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args[0]); };
  try {
    assert.equal(await ask("/bad-status"), 502);
    assert.equal(await ask("/api/health"), 200, "the relay still serves");
  } finally { console.warn = warn; }
  assert.deepEqual(warnings, [], "the bad answer is handled, not thrown");
});

/** One phone request to machine A's `/held` from a fixed address; `abandon` hangs up without waiting for the answer. */
function heldRequest(address: string): { status: Promise<number>; abandon: () => void } {
  const name = listMemberships(a.db)[0].name!;
  const request = http.request({ host: "127.0.0.1", port: relayPort, path: "/held", agent: false, headers: { Host: `${name}.localhost:${relayPort}`, "X-Forwarded-For": address } });
  const status = new Promise<number>((resolve, reject) => {
    request.on("response", (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    request.on("error", reject);
  });
  request.end();
  return { status, abandon: () => { status.catch(() => undefined); request.destroy(); } };
}

const gatewayQueue = relay as unknown as { gatewayByIp: Map<string, number>; gatewayWaiting: Map<string, unknown[]>; gatewayWaitMs: number };

test("a phone loading more modules at once than its share gets every one, the extra ones in turn", async () => {
  Object.assign(held, { now: 0, peak: 0, open: false });
  const requests = Array.from({ length: 70 }, () => heldRequest("203.0.113.70"));
  await eventually(() => assert.equal(held.waiting.length, 32));
  await eventually(() => assert.equal(gatewayQueue.gatewayWaiting.get("203.0.113.70")?.length, 38));
  letHeldThrough();
  const statuses = await Promise.all(requests.map((request) => request.status));
  assert.deepEqual(statuses.filter((status) => status !== 200), [], "a refused module would leave the app on its loading screen");
  assert.equal(held.peak, 32, "one address still reaches the machine with at most its share at once");
  await eventually(() => assert.equal(gatewayQueue.gatewayByIp.has("203.0.113.70"), false, "every slot is given back"));
});

test("a waiting phone request that hangs up gives up its place, and one that waits too long is refused", async () => {
  Object.assign(held, { now: 0, peak: 0, open: false });
  const running = Array.from({ length: 32 }, () => heldRequest("203.0.113.71"));
  await eventually(() => assert.equal(held.waiting.length, 32));
  const impatient = heldRequest("203.0.113.71");
  await eventually(() => assert.equal(gatewayQueue.gatewayWaiting.get("203.0.113.71")?.length, 1));
  impatient.abandon();
  await eventually(() => assert.equal(gatewayQueue.gatewayWaiting.has("203.0.113.71"), false));

  const patience = gatewayQueue.gatewayWaitMs;
  gatewayQueue.gatewayWaitMs = 50;
  try { assert.equal(await heldRequest("203.0.113.71").status, 429, "it is told to come back, not left hanging"); } finally { gatewayQueue.gatewayWaitMs = patience; }
  assert.equal(gatewayQueue.gatewayWaiting.has("203.0.113.71"), false);
  const neighbour = heldRequest("203.0.113.72");
  await eventually(() => assert.equal(held.waiting.length, 33, "another address is not held back"));

  letHeldThrough();
  assert.deepEqual((await Promise.all([...running, neighbour].map((request) => request.status))).filter((status) => status !== 200), []);
  await eventually(() => assert.equal(gatewayQueue.gatewayByIp.size, 0, "every slot is given back"));
});

test("a page's WebSockets and event streams take none of its address's request slots, and have their own limit", async () => {
  const name = listMemberships(a.db)[0].name!;
  const address = "203.0.113.74";
  const host = `${name}.localhost:${relayPort}`;
  const sockets = new WebSocketServer({ server: a.server, path: "/live" });
  const live = relay as unknown as { gatewayLiveByIp: Map<string, number>; gatewayLiveCap: number };
  const open = (): Promise<WebSocket> => new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${relayPort}/live`, { headers: { Host: host, "X-Forwarded-For": address } });
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
  const stream = (): Promise<{ close: () => void }> => new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port: relayPort, path: "/events", agent: false, headers: { Host: host, "X-Forwarded-For": address } }, (response) => {
      response.once("data", () => resolve({ close: () => request.destroy() }));
    });
    request.on("error", reject);
    request.end();
  });
  const opened: WebSocket[] = [];
  const streams: Array<{ close: () => void }> = [];
  try {
    for (let index = 0; index < 40; index += 1) opened.push(await open());
    for (let index = 0; index < 4; index += 1) streams.push(await stream());
    assert.equal(live.gatewayLiveByIp.get(address), 44, "each open page connection is counted as live");
    assert.equal(gatewayQueue.gatewayByIp.has(address), false, "and holds no request slot");

    // With all of them open, the address still loads a page's worth of modules at once.
    Object.assign(held, { now: 0, peak: 0, open: false });
    const requests = Array.from({ length: 32 }, () => heldRequest(address));
    await eventually(() => assert.equal(held.waiting.length, 32));
    assert.equal(gatewayQueue.gatewayWaiting.has(address), false, "nothing waits behind the live connections");
    letHeldThrough();
    assert.deepEqual((await Promise.all(requests.map((request) => request.status))).filter((status) => status !== 200), []);

    // Past its own limit a WebSocket is refused at once rather than queued behind requests.
    const cap = live.gatewayLiveCap;
    live.gatewayLiveCap = 44;
    try { await assert.rejects(open(), /429/); } finally { live.gatewayLiveCap = cap; }
  } finally {
    for (const socket of opened) socket.terminate();
    for (const each of streams) each.close();
    sockets.close();
  }
  await eventually(() => assert.equal(live.gatewayLiveByIp.has(address), false, "every live place is given back"));
  await eventually(() => assert.equal(gatewayQueue.gatewayByIp.has(address), false));
});

/** A second relay in the same process, for routing between relays. */
async function secondRelay(options: { ownMachinesOnly?: boolean } = {}): Promise<{ server: RelayServer; db: DatabaseSync; origin: string; port: number; token: (label: string) => string; close: () => void }> {
  const db = new DatabaseSync(path.join(root, `relay-${randomUUID()}.db`));
  const nodeId = randomUUID();
  const httpServer = http.createServer();
  const port = await listen(httpServer);
  const relayOrigin = `http://localhost:${port}`;
  ensureRelaySchema(db);
  saveServingSettings(db, { enabled: true, origin: relayOrigin, environment: "second", requestsEnabled: true, maxMachines: 100, monthlyCapBytes: 0, alertTopic: "", ownMachinesOnly: options.ownMachinesOnly ?? false });
  const server = new RelayServer(db, nodeId, () => "second relay", () => undefined);
  server.reload();
  httpServer.on("request", (request, response) => { if (!server.handleRequest(request, response)) response.writeHead(200).end("second relay"); });
  httpServer.on("upgrade", (request, socket, head) => { if (!server.handleUpgrade(request, socket, head)) socket.destroy(); });
  return {
    server, db, origin: relayOrigin, port,
    token: (label) => `${relayOrigin}/enroll#${server.fingerprint}.${createRelayToken(db, { label, uses: 1, ttlMs: 60_000 }).secret}`,
    close: () => { saveServingSettings(db, { enabled: false, origin: relayOrigin, environment: "", requestsEnabled: true, maxMachines: 100, monthlyCapBytes: 0, alertTopic: "", ownMachinesOnly: false }); server.reload(); httpServer.close(); },
  };
}

test("the relay that last worked is tried first, and a peer that leaves it is reached through another relay", async () => {
  const other = await secondRelay();
  let p!: Machine;
  let q!: Machine;
  p = await machine("route-p", () => q ? [q.nodeId] : []);
  q = await machine("route-q", () => p ? [p.nodeId] : []);
  try {
    for (const item of [p, q]) { item.runtime.addWithToken(token(item.name)); item.runtime.addWithToken(other.token(item.name)); }
    await eventually(() => {
      for (const item of [p, q]) assert.deepEqual(listMemberships(item.db).map((entry) => entry.status), ["admitted", "admitted"]);
    });
    pin(p, q);
    p.runtime.refreshWatch();
    await eventually(() => assert.equal(p.runtime.routes(q.nodeId).length, 2, "both relays report the peer"));
    setRelayTransport(p.runtime);
    assert.equal((await peerFetch(`${virtualRelayUrl(q.nodeId)}/first`, {}, q.nodeId)).status, 200);
    const [first, second] = listMemberships(p.db);
    const remembered = lastPeerRoutes(p.db).get(q.nodeId);
    assert.ok(remembered === first.id || remembered === second.id, "the working relay is remembered");
    assert.equal(p.runtime.routes(q.nodeId)[0].membershipId, remembered, "and tried first");
    // The peer leaves the remembered relay, as when that relay is replaced or gone.
    const qOnRemembered = listMemberships(q.db).find((entry) => entry.origin === listMemberships(p.db).find((item) => item.id === remembered)!.origin)!;
    q.runtime.leave(qOnRemembered.id);
    await eventually(() => assert.equal(p.runtime.routes(q.nodeId).length, 1));
    assert.equal((await peerFetch(`${virtualRelayUrl(q.nodeId)}/second`, {}, q.nodeId)).status, 200, "reached through the remaining relay");
    assert.notEqual(lastPeerRoutes(p.db).get(q.nodeId), remembered, "the new working relay is remembered");
  } finally { other.close(); }
});

test("a relay that cannot reach the peer after all hands the channel to the next relay", async () => {
  const sent: Buffer[] = [];
  const hub = new ChannelHub({ send: (frame) => sent.push(frame), onIncoming: () => "no" });
  const stream = new RelayStream("peer", undefined);
  let retried = 0;
  stream.retryOpen = () => { retried += 1; return true; };
  hub.openWith(stream, randomUUID(), "peer");
  hub.handleFrame(encodeControl({ t: "open-failed", ref: 1, error: "That machine is not connected to this relay" }));
  assert.equal(retried, 1);
  assert.equal(stream.destroyed, false, "the stream survives for the next relay");
  stream.destroy();
});

test("connected machines see phone addresses for themselves, the relay, and only the peers they already know", async () => {
  let p!: Machine;
  let q!: Machine;
  p = await machine("phone-p", () => q ? [q.nodeId] : []);
  q = await machine("phone-q", () => p ? [p.nodeId] : []);
  const stranger = await machine("phone-stranger", () => []);
  for (const item of [p, q, stranger]) item.runtime.addWithToken(token(item.name));
  await eventually(() => { for (const item of [p, q, stranger]) assert.equal(listMemberships(item.db)[0]?.status, "admitted"); });
  p.runtime.refreshWatch();
  const membershipId = listMemberships(p.db)[0].id;
  await eventually(() => {
    const directory = p.runtime.phoneDirectory(membershipId);
    assert.deepEqual(directory.map((entry) => entry.kind).sort(), ["peer", "relay", "this"]);
    assert.equal(directory.find((entry) => entry.kind === "this")?.name, listMemberships(p.db)[0].name);
    assert.equal(directory.find((entry) => entry.kind === "peer")?.name, listMemberships(q.db)[0].name);
    assert.equal(directory.find((entry) => entry.kind === "relay")?.nodeId, relayNodeId);
  });
  assert.equal(p.runtime.phoneDirectory(membershipId).some((entry) => entry.nodeId === stranger.nodeId), false, "machines this one does not know are never listed");
  // A relay that reports a machine nobody asked about is ignored, so it cannot add rows or routes.
  const connection = (p.runtime as unknown as { connections: Map<string, { handleControl(message: unknown): void }> }).connections.get(membershipId)!;
  connection.handleControl({ t: "presence", online: [stranger.nodeId], offline: [], listings: { [stranger.nodeId]: { name: "forged", phone: true } } });
  assert.equal(p.runtime.phoneDirectory(membershipId).some((entry) => entry.nodeId === stranger.nodeId || entry.name === "forged"), false, "a relay cannot add machines to the phone list");
  assert.equal(p.runtime.hasRoute(stranger.nodeId), false, "nor routes to machines this one never asked about");
  // A peer that turns phone sign-in off shows as such right away.
  q.runtime.setPhoneSignIn(listMemberships(q.db)[0].id, false);
  await eventually(() => assert.equal(p.runtime.phoneDirectory(membershipId).find((entry) => entry.kind === "peer")?.phone, false));
});

test("a relay limited to its owner's machines admits its twins and refuses everyone else", async () => {
  const limited = await secondRelay({ ownMachinesOnly: true });
  try {
    const twin = await machine("owner-twin", () => []);
    const outsider = await machine("outsider", () => []);
    limited.db.exec("CREATE TABLE IF NOT EXISTS sharing_twins(left_node_id TEXT NOT NULL, right_node_id TEXT NOT NULL, PRIMARY KEY(left_node_id,right_node_id), CHECK(left_node_id < right_node_id))");
    const [left, right] = [limited.server.nodeId, twin.nodeId].sort();
    limited.db.prepare("INSERT INTO sharing_twins VALUES(?,?)").run(left, right);
    twin.runtime.addWithToken(limited.token("twin"));
    outsider.runtime.addWithToken(limited.token("outsider"));
    await eventually(() => {
      assert.equal(listMemberships(twin.db)[0]?.status, "admitted");
      assert.equal(listMemberships(outsider.db)[0]?.status, "denied");
    });
    assert.match(listMemberships(outsider.db)[0].lastError ?? "", /owner's machines/);
    // Removing the twin raises the peers-changed signal, and the relay then drops the former twin.
    let signalled = false;
    const stopListening = onRelayPeersChanged(() => { signalled = true; });
    try { setTrustedTwin(limited.db, limited.server.nodeId, twin.nodeId, false); } finally { stopListening(); }
    assert.equal(signalled, true, "removing a twin tells the relay that its peers changed");
    limited.server.enforceOwnMachinesOnly();
    assert.equal(limited.server.isOnline(twin.nodeId), false, "a machine that is no longer a twin is disconnected at once");
    // When it reconnects it is refused.
    await eventually(() => assert.equal(listMemberships(twin.db)[0]?.status, "denied"));
  } finally { limited.close(); }
});

test("a relay out of reach is tried rarely, and at once when the machine wakes or its network changes", async () => {
  // The first tries stay quick for a relay that only blinked; after eight failures in a row the wait grows to 15 minutes.
  assert.deepEqual([0, 3, 6, 7].map(relayReconnectDelay), [1_000, 8_000, 60_000, 60_000]);
  assert.deepEqual([8, 9, 10, 11, 12, 40].map(relayReconnectDelay), [120_000, 240_000, 480_000, 900_000, 900_000, 900_000]);
  // Only routable IPv4 addresses count: container link-local addresses come and go without a new network.
  const lan = { address: "10.0.0.5", netmask: "255.0.0.0", family: "IPv4" as const, mac: "", internal: false, cidr: null };
  const vpn = { ...lan, address: "172.16.4.9" };
  const noise = { address: "fe80::1", netmask: "", family: "IPv6" as const, mac: "", internal: false, cidr: null, scopeid: 1 };
  assert.equal(localAddressSignature({ en0: [lan], veth1: [noise] }), localAddressSignature({ en0: [lan] }));
  assert.notEqual(localAddressSignature({ en0: [lan], utun9: [vpn] }), localAddressSignature({ en0: [lan] }));

  // A relay behind a VPN that is down: nothing listens at its address.
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const gone = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
  await new Promise((resolve) => closed.close(resolve));
  const away = await machine("away", () => [], { reconnectScale: 0.002 });
  const membership = away.runtime.addWithToken(`${gone}/enroll#${relay.fingerprint}.${"a".repeat(43)}`);
  const tries = (): number => listRelayTransportEvents(away.db, membership.id).filter((entry) => entry.event === "closed").length;
  // Ten failures put it in the long wait (15 minutes, here scaled to about two seconds).
  await eventually(() => assert.ok(tries() >= 10, `only ${tries()} tries`), 20_000);
  const before = tries();
  assert.equal(away.runtime.networkTick(false), 0, "nothing changed, so the long wait stands");
  assert.equal(away.runtime.networkTick(false, "utun9=172.16.4.9"), 1, "a new address tries the relay now");
  await eventually(() => assert.ok(tries() > before), 500);
  await eventually(() => assert.equal(away.runtime.networkTick(true, "utun9=172.16.4.9"), 1, "waking tries it now"), 5_000);
});

test("a malformed request target from the network is passed on instead of crashing the relay", async () => {
  for (const target of ["//a:b", "//[::1"]) {
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port: relayPort, path: target }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
      request.on("error", reject);
      request.end();
    });
    assert.equal(status, 200, `${target} reaches the node's own handler`);
  }
});
