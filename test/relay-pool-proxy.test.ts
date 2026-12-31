import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { gzipSync, zstdCompressSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { getOrCreateClusterIdentity } from "../src/cluster-identity.js";
import { ensureMembershipSchema } from "../src/cluster-membership.js";
import { addSharingMember, createSharingCluster } from "../src/cluster-sharing-policy.js";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { createSessionModelRuntime } from "../src/provider-profiles/pi.js";
import { classifyPoolAttemptFailure, PoolAttemptFailure } from "../src/provider-profiles/pool-execution.js";
import { forwardToProvider, relayGaveNoAnswer, RelayRouteRefused, relayOutageTimingForTests, relayProxyCredential, relayWaitsEndOn, RelayWaitStopped, streamAnswer } from "../src/provider-profiles/relay-proxy.js";
import type { ProviderProfile } from "../src/provider-profiles/store.js";

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }
async function serve(answer: (seen: Seen, response: http.ServerResponse) => void, port = 0): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => { const entry = { method: request.method!, url: request.url!, headers: request.headers, body: Buffer.concat(chunks) }; seen.push(entry); answer(entry, response); });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}
/** A port nothing listens on, the way a relay that is restarting looks. */
async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const jwt = (claims: object) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

test("the relay sends only model routes on, with its own sign-in in place of the member's placeholder", async () => {
  const upstream = await serve((_seen, response) => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
  try {
    const body = Buffer.from(JSON.stringify({ model: "claude-sonnet-4", messages: [] }));
    const answer = await forwardToProvider("claude", "relay-access", { path: "/v1/messages?beta=true", body: body.toString("base64"),
      headers: { authorization: "Bearer sk-ant-oat01-placeholder", cookie: "session=member", "x-api-key": "member-key", "anthropic-beta": "oauth-2025-04-20", "content-type": "application/json" } },
    AbortSignal.timeout(5_000), upstream.url);
    assert.equal(answer.status, 200);
    const [sent] = upstream.seen;
    assert.equal(sent.url, "/v1/messages?beta=true");
    assert.equal(sent.headers.authorization, "Bearer relay-access", "the relay's own sign-in replaces the placeholder");
    assert.equal(sent.headers.cookie, undefined);
    assert.equal(sent.headers["x-api-key"], undefined);
    assert.equal(sent.headers["anthropic-beta"], "oauth-2025-04-20");
    assert.deepEqual(sent.body, body);

    for (const path of ["/api/oauth/claude_cli/create_api_key", "//attacker.example/v1/messages", "/v1/messages/../../api/oauth/profile", "/v1/files"]) {
      await assert.rejects(forwardToProvider("claude", "relay-access", { path, headers: {}, body: "" }, AbortSignal.timeout(5_000), upstream.url), RelayRouteRefused, path);
    }
    await assert.rejects(forwardToProvider("openai-codex", jwt({}), { path: "/v1/messages", headers: {}, body: "" }, AbortSignal.timeout(5_000), upstream.url), RelayRouteRefused);
    assert.equal(upstream.seen.length, 1, "a refused route never reaches the provider");

    const codexAccess = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "real-account" } });
    const encodedRequest = zstdCompressSync(JSON.stringify({ model: "fixture-model", input: [] }));
    await forwardToProvider("openai-codex", codexAccess, { path: "/backend-api/codex/responses", body: encodedRequest.toString("base64"),
      headers: { authorization: "Bearer placeholder", "chatgpt-account-id": "joint-bob-relay", "content-encoding": "zstd" } }, AbortSignal.timeout(5_000), upstream.url);
    const codex = upstream.seen[1];
    assert.equal(codex.headers["content-encoding"], "zstd", "the provider must know the unchanged request bytes are compressed");
    assert.deepEqual(codex.body, encodedRequest);
    assert.equal(codex.headers.authorization, `Bearer ${codexAccess}`);
    assert.equal(codex.headers["chatgpt-account-id"], "real-account", "the account comes from the relay's sign-in, not the placeholder");
  } finally { await upstream.close(); }
});

test("streamed decoded answers do not retain their upstream compression header", async () => {
  const text = "event: message_stop\n\n";
  const upstream = await serve((_seen, response) => response.writeHead(200, { "content-encoding": "gzip", "content-type": "text/event-stream" }).end(gzipSync(text)));
  const proxy = await serve((_seen, response) => {
    void fetch(upstream.url).then(answer => streamAnswer(answer, response)).catch(error => response.destroy(error));
  });
  try {
    const answer = await fetch(proxy.url);
    assert.equal(answer.headers.get("content-encoding"), null, "fetch already decompressed the provider response");
    assert.equal(await answer.text(), text);
  } finally { await proxy.close(); await upstream.close(); }
});

describeMemberProxy();

function describeMemberProxy(): void {
  const clusterId = randomUUID(), relayNodeId = randomUUID(), poolId = randomUUID();
  let relay: Awaited<ReturnType<typeof serve>>;
  let checkStatus = 200;
  const answerAsRelay = (seen: Seen, response: http.ServerResponse): void => {
    const input = JSON.parse(seen.body.toString("utf8")) as { request?: { path: string; headers: Record<string, string>; body: string } };
    if (!input.request) { response.writeHead(checkStatus, { "content-type": "application/json" }).end(JSON.stringify(checkStatus === 200 ? { ready: true } : { error: "Not signed in on the relay" })); return; }
    response.writeHead(200, { "content-type": "text/event-stream", "request-id": "relay-request" });
    response.write("event: message_start\n\n");
    setTimeout(() => response.end("event: message_stop\n\n"), 20);
  };
  /** Moves the relay to another address, as a restart that has not come back yet; returns the undo. */
  const pointRelayAt = async (url: string): Promise<() => void> => {
    const db = await clusterV2Database(), move = db.prepare("UPDATE cluster_v2_membership_nodes SET url=? WHERE cluster_id=? AND node_id=?");
    move.run(url, clusterId, relayNodeId);
    return () => { move.run(relay.url, clusterId, relayNodeId); };
  };
  before(async () => {
    relay = await serve(answerAsRelay);
    const local = await getClusterNode(), db = await clusterV2Database();
    getOrCreateClusterIdentity(db, local.id);
    ensureMembershipSchema(db);
    createSharingCluster(db, { id: clusterId, name: "Relay group" }, relayNodeId);
    addSharingMember(db, clusterId, relayNodeId, local.id, 1);
    db.prepare("INSERT INTO cluster_v2_membership_nodes VALUES(?,?,?,?,?,NULL)").run(clusterId, relayNodeId, "Relay", relay.url, "relay-key");
  });
  after(() => relay.close());
  const member = (provider: "claude" | "openai-codex") => {
    const profile: ProviderProfile = { id: randomUUID(), owner: "", label: `Team ${provider}`, provider, createdAt: "", shared: false };
    return { profile, context: { profileId: profile.id, provider, label: profile.label, poolId, clusterId, poolOwnerNodeId: relayNodeId } };
  };

  test("a member machine without the sign-in sends its turn's requests through the relay, which streams the answers back", async () => {
    const { profile, context } = member("claude");
    const credential = await relayProxyCredential(profile, context);
    assert.match(credential.access, /^sk-ant-oat01-[A-Za-z0-9_-]{43}$/);
    assert.match(credential.proxyBaseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const check = JSON.parse(relay.seen.at(-1)!.body.toString("utf8"));
    assert.deepEqual(check, { clusterId, poolId, profileId: profile.id }, "the relay is asked before the turn starts, and no sign-in comes back");
    assert.ok(relay.seen.at(-1)!.headers.authorization, "the request to the relay is signed");
    assert.equal((await relayProxyCredential(profile, context)).access, credential.access, "the same pool member keeps its placeholder");

    assert.equal((await fetch(`${credential.proxyBaseUrl}/api/hello`, { method: "HEAD" })).status, 200, "Claude's reachability check is answered here");
    const before = relay.seen.length;
    const stranger = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", headers: { authorization: "Bearer sk-ant-oat01-guess" }, body: "{}" });
    assert.equal(stranger.status, 401);
    assert.equal(relay.seen.length, before, "an unknown token never reaches the relay");

    const body = zstdCompressSync(JSON.stringify({ model: "claude-sonnet-4", stream: true, messages: [{ role: "user", content: "hi" }] }));
    const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages?beta=true`, { method: "POST", body,
      headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json", "content-encoding": "zstd", "anthropic-version": "2023-06-01" } });
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("content-type"), "text/event-stream");
    assert.equal(answer.headers.get("request-id"), "relay-request");
    assert.equal(await answer.text(), "event: message_start\n\nevent: message_stop\n\n");
    const forwarded = JSON.parse(relay.seen.at(-1)!.body.toString("utf8")) as { request: { path: string; headers: Record<string, string>; body: string } };
    assert.equal(forwarded.request.path, "/v1/messages?beta=true");
    assert.deepEqual(Buffer.from(forwarded.request.body, "base64"), body);
    assert.equal(forwarded.request.headers["content-encoding"], "zstd", "the member-to-host hop preserves the encoded request header");
    assert.equal(forwarded.request.headers.authorization, undefined, "the placeholder stays on this machine");
    assert.equal(forwarded.request.headers.host, undefined);
    assert.equal(forwarded.request.headers["anthropic-version"], "2023-06-01");
  });

  test("a relay that refuses or cannot be reached stops the member before its turn starts, so the pool moves on", async () => {
    const { profile, context } = member("claude");
    checkStatus = 409;
    await assert.rejects(relayProxyCredential(profile, context), (error: unknown) => error instanceof PoolAttemptFailure && error.reason === "auth" && !error.started && /Not signed in on the relay/.test(error.message));
    checkStatus = 503;
    await assert.rejects(relayProxyCredential(profile, context), (error: unknown) => error instanceof PoolAttemptFailure && error.reason === "unavailable");
    checkStatus = 200;
    await assert.rejects(relayProxyCredential(profile, { ...context, poolOwnerNodeId: randomUUID() }), (error: unknown) => error instanceof PoolAttemptFailure && error.reason === "unavailable" && !relayGaveNoAnswer(error), "a relay that is not a member of the group is never asked");
  });

  test("a relay that does not answer is waited for until it is back, and the turn then starts", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ firstRetryMs: 100, maxRetryMs: 200 });
    const port = await freePort(), undo = await pointRelayAt(`http://127.0.0.1:${port}`);
    let back: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      const started = Date.now();
      const pending = relayProxyCredential(profile, context);
      await pause(500);
      back = await serve(answerAsRelay, port);
      const credential = await pending;
      assert.ok(Date.now() - started >= 500, "the check waited for the relay instead of failing");
      assert.match(credential.access, /^sk-ant-oat01-/);
      assert.ok(back.seen.length >= 1, "the relay was asked again once it was back");
    } finally { undo(); restore(); await back?.close(); }
  });

  test("a relay that answers that it is still starting is waited for, before a turn and inside one", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ firstRetryMs: 50, maxRetryMs: 50 });
    let refusals = 0;
    const starting = await serve((seen, response) => {
      if (refusals > 0) { refusals -= 1; response.writeHead(503, { "content-type": "application/json", "retry-after": "5" }).end(JSON.stringify({ error: "This node is starting" })); return; }
      answerAsRelay(seen, response);
    });
    const undo = await pointRelayAt(starting.url);
    try {
      refusals = 2;
      const credential = await relayProxyCredential(profile, context);
      assert.equal(starting.seen.length, 3, "the check was repeated until the relay was ready");
      refusals = 2;
      const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      assert.equal(answer.status, 200, "the harness never saw the relay starting");
      assert.equal(await answer.text(), "event: message_start\n\nevent: message_stop\n\n");
      assert.equal(starting.seen.length, 6);
    } finally { undo(); restore(); await starting.close(); }
  });

  test("a relay preparing an update is waited for, before a turn and inside one", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ firstRetryMs: 50, maxRetryMs: 50 });
    let refusals = 0;
    const updating = await serve((seen, response) => {
      if (refusals > 0) { refusals -= 1; response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "Server update in progress" })); return; }
      answerAsRelay(seen, response);
    });
    const undo = await pointRelayAt(updating.url);
    try {
      refusals = 2;
      const credential = await relayProxyCredential(profile, context);
      assert.equal(updating.seen.length, 3, "the check was repeated until the relay answered");
      refusals = 2;
      const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      assert.equal(answer.status, 200, "the harness never saw the relay's update");
      assert.equal(await answer.text(), "event: message_start\n\nevent: message_stop\n\n");
      assert.equal(updating.seen.length, 6);
    } finally { undo(); restore(); await updating.close(); }
  });

  test("an empty 502, 503 or 504 from in front of the relay is waited out", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ firstRetryMs: 50, maxRetryMs: 50 });
    const statuses: number[] = [];
    const down = await serve((seen, response) => {
      const status = statuses.shift();
      if (status) { response.writeHead(status).end(); return; }
      answerAsRelay(seen, response);
    });
    const undo = await pointRelayAt(down.url);
    try {
      const credential = await relayProxyCredential(profile, context);
      statuses.push(502, 503, 504);
      const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      assert.equal(answer.status, 200, "the harness never saw the gateway errors");
      assert.equal(down.seen.length, 5);
    } finally { undo(); restore(); await down.close(); }
  });

  test("a relay still starting after the whole wait fails the turn as a relay that gave no answer", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ waitMs: 200, firstRetryMs: 50, maxRetryMs: 50 });
    const starting = await serve((_seen, response) => { response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "This node is starting" })); });
    const undo = await pointRelayAt(starting.url);
    try {
      await assert.rejects(relayProxyCredential(profile, context),
        (error: unknown) => error instanceof PoolAttemptFailure && error.reason === "unavailable" && !error.started && relayGaveNoAnswer(classifyPoolAttemptFailure(error, false)));
      assert.ok(starting.seen.length > 1, "it was asked again first");
    } finally { undo(); restore(); await starting.close(); }
  });

  test("a provider's own 503 is the turn's answer and is not repeated", async () => {
    const { profile, context } = member("claude");
    const credential = await relayProxyCredential(profile, context);
    const busy = await serve((_seen, response) => response.writeHead(503, { "content-type": "application/json", "retry-after": "5" }).end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })));
    const undo = await pointRelayAt(busy.url);
    try {
      const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      assert.equal(answer.status, 503);
      assert.equal(answer.headers.get("retry-after"), "5");
      assert.match(await answer.text(), /Overloaded/);
      assert.equal(busy.seen.length, 1);
    } finally { undo(); await busy.close(); }
  });

  test("a provider's 503 that quotes the startup text is passed through without a retry", async () => {
    const { profile, context } = member("claude");
    const credential = await relayProxyCredential(profile, context);
    // A short wait: a mistaken retry fails here instead of holding the test for minutes.
    const restore = relayOutageTimingForTests({ waitMs: 300, firstRetryMs: 50, maxRetryMs: 50 });
    const body = JSON.stringify({ type: "error", error: { type: "api_error", message: "This node is starting" } });
    const busy = await serve((_seen, response) => response.writeHead(503, { "content-type": "application/json", "retry-after": "5" }).end(body));
    const undo = await pointRelayAt(busy.url);
    try {
      const answer = await fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      assert.equal(answer.status, 503);
      assert.equal(answer.headers.get("retry-after"), "5");
      assert.equal(await answer.text(), body);
      assert.equal(busy.seen.length, 1);
    } finally { undo(); restore(); await busy.close(); }
  });

  test("Stop ends a wait for the relay, and the pool does not move on to the next member", async () => {
    const { profile, context } = member("claude");
    const restore = relayOutageTimingForTests({ firstRetryMs: 10_000 });
    const undo = await pointRelayAt(`http://127.0.0.1:${await freePort()}`);
    try {
      const stop = new AbortController(), started = Date.now();
      const pending = relayWaitsEndOn(stop.signal, () => relayProxyCredential(profile, context));
      setTimeout(() => stop.abort("user-stop"), 200);
      await assert.rejects(pending, (error: unknown) => error instanceof RelayWaitStopped && !(error instanceof PoolAttemptFailure));
      assert.ok(Date.now() - started < 2_000, "Stop did not wait out the retry");
    } finally { undo(); restore(); }
  });

  test("a relay that stays away fails the turn after the wait, and the pool's next member on it does not wait again", async () => {
    const claude = member("claude"), codex = member("openai-codex");
    const restore = relayOutageTimingForTests({ waitMs: 400, firstRetryMs: 50, maxRetryMs: 100 });
    const undo = await pointRelayAt(`http://127.0.0.1:${await freePort()}`);
    try {
      let started = Date.now();
      await assert.rejects(relayProxyCredential(claude.profile, claude.context),
        (error: unknown) => error instanceof PoolAttemptFailure && error.reason === "unavailable" && !error.started && /relay holding Team claude/.test(error.message)
          && relayGaveNoAnswer(classifyPoolAttemptFailure(error, false)));
      assert.ok(Date.now() - started >= 400, "the first member waited");
      started = Date.now();
      await assert.rejects(relayProxyCredential(codex.profile, codex.context), PoolAttemptFailure);
      assert.ok(Date.now() - started < 300, "the same relay's outage was already waited out");
    } finally { undo(); restore(); }
  });

  test("a model request in a running turn is held while the relay restarts, then answered", async () => {
    const { profile, context } = member("claude");
    const credential = await relayProxyCredential(profile, context);
    const restore = relayOutageTimingForTests({ firstRetryMs: 100, maxRetryMs: 200 });
    const port = await freePort(), undo = await pointRelayAt(`http://127.0.0.1:${port}`);
    let back: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      const answering = fetch(`${credential.proxyBaseUrl}/v1/messages`, { method: "POST", body: "{}",
        headers: { authorization: `Bearer ${credential.access}`, "content-type": "application/json" } });
      await pause(500);
      back = await serve(answerAsRelay, port);
      const answer = await answering;
      assert.equal(answer.status, 200, "the harness never saw the relay away");
      assert.equal(await answer.text(), "event: message_start\n\nevent: message_stop\n\n");
    } finally { undo(); restore(); await back?.close(); }
  });

  test("Pi sends a relay member's model requests to the relay proxy", async () => {
    const claude = member("claude"), codex = member("openai-codex");
    const anthropic = await relayProxyCredential(claude.profile, claude.context);
    const chatgpt = await relayProxyCredential(codex.profile, codex.context);
    assert.match(chatgpt.proxyBaseUrl, /\/backend-api$/);
    const claims = JSON.parse(Buffer.from(chatgpt.access.split(".")[1], "base64url").toString("utf8"));
    assert.equal(claims["https://api.openai.com/auth"].chatgpt_account_id, "joint-bob-relay", "Pi finds an account in the placeholder; the relay sets the real one");
    const credentials = { anthropic, "openai-codex": chatgpt } as Record<string, typeof anthropic>;
    const runtime = await createSessionModelRuntime(async (provider) => credentials[provider],
      async () => [{ providerId: "anthropic", type: "oauth" }, { providerId: "openai-codex", type: "oauth" }]);
    const claudeAuth = await runtime.getAuth(runtime.getModels("anthropic")[0]);
    assert.equal(claudeAuth?.auth.apiKey, anthropic.access);
    assert.equal(claudeAuth?.auth.baseUrl, anthropic.proxyBaseUrl);
    assert.equal((await runtime.getAuth("openai-codex"))?.auth.baseUrl, chatgpt.proxyBaseUrl);

    const before = relay.seen.length;
    const reply = await runtime.complete(runtime.getModels("anthropic")[0], { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] });
    assert.ok(relay.seen.length > before, `Pi's request reached the relay (${reply.stopReason})`);
    const forwarded = JSON.parse(relay.seen.at(-1)!.body.toString("utf8")) as { request: { path: string } };
    assert.match(forwarded.request.path, /^\/v1\/messages/);

    const beforeCodex = relay.seen.length;
    const codexReply = await runtime.complete(runtime.getModels("openai-codex")[0],
      { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }, { transport: "sse" });
    assert.ok(relay.seen.length > beforeCodex, `Codex's request reached the relay (${codexReply.stopReason}: ${codexReply.errorMessage})`);
    const codexForwarded = JSON.parse(relay.seen.at(-1)!.body.toString("utf8")) as { request: { path: string } };
    assert.equal(codexForwarded.request.path, "/backend-api/codex/responses");
  });
}

test("a local sign-in cannot bypass the mandatory pool's credential host",  async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const { createProviderProfile, providerProfile } = await import("../src/provider-profiles/store.js");
  const { openAIAuthPath, profileAccessCredential } = await import("../src/provider-profiles/service.js");
  const { withPoolProfile } = await import("../src/provider-profiles/context.js");
  const owner = `pool-member-${randomUUID()}`;
  const profile = createProviderProfile(owner, { provider: "openai-codex", label: "Own sign-in" });
  assert.ok(providerProfile(owner, profile.id));
  await mkdir(path.dirname(openAIAuthPath(profile)), { recursive: true, mode: 0o700 });
  await writeFile(openAIAuthPath(profile), JSON.stringify({ "openai-codex": { type: "oauth", access: "member-own-access", refresh: "member-own-refresh", expires: Date.now() + 3 * 60 * 60_000 } }), { mode: 0o600 });
  const context = { profileId: profile.id, provider: "openai-codex" as const, label: profile.label, poolId: randomUUID(), clusterId: randomUUID(), poolOwnerNodeId: randomUUID() };
  await assert.rejects(withPoolProfile(context, () => profileAccessCredential(profile)), /cannot be reached/, "an unavailable authorized host must never fall back to a local sign-in");
});
