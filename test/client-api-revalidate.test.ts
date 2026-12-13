import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile("public/app/api.js", "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

function client(fetch: (path: string, init: RequestInit) => Promise<Response>, token = "session-a") {
  const state = { csrfToken: token };
  const window = new EventTarget();
  const requests = runInNewContext(`${source}\n({ api })`, {
    fetch, Error, TypeError, window, CustomEvent, Event, clearTimeout, setTimeout, JSON,
    console: { warn: () => {} }, state, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
  });
  return { ...requests, state };
}

// 2026-12-12: through a 30–120 KB/s link to the Contigos relay, pages downloaded the same lists every few seconds.
test("a read asks whether its last answer changed and reuses it on 304, each caller getting its own copy", async () => {
  const seen: Array<{ path: string; ifNoneMatch: string | null; cacheControl: string | null }> = [];
  let body = { requests: [{ id: "r1", state: "running" }] };
  const etagOf = () => `W/"${JSON.stringify(body).length}-${body.requests[0].state}"`;
  const request = client(async (path, init) => {
    const headers = new Headers(init.headers);
    seen.push({ path, ifNoneMatch: headers.get("If-None-Match"), cacheControl: headers.get("Cache-Control") });
    if (headers.get("If-None-Match") === etagOf()) return new Response(null, { status: 304 });
    return new Response(JSON.stringify(body), { status: 200, headers: { ETag: etagOf(), "Content-Type": "application/json" } });
  });
  const first = await request.api("/api/team-hub/t/requests");
  assert.deepEqual(first, body);
  assert.equal(seen[0].ifNoneMatch, null, "nothing kept yet");

  first.requests[0].state = "mutated by a caller";
  const second = await request.api("/api/team-hub/t/requests");
  assert.equal(seen[1].ifNoneMatch, etagOf(), "the kept ETag is sent");
  assert.equal(seen[1].cacheControl, "max-age=0", "so the browser does not add no-cache, which would rule out a 304");
  assert.deepEqual(second, { requests: [{ id: "r1", state: "running" }] }, "the 304 gives the kept answer, untouched by the first caller");

  body = { requests: [{ id: "r1", state: "done" }] };
  assert.deepEqual(await request.api("/api/team-hub/t/requests"), body, "a changed answer comes in full");
  assert.deepEqual(await request.api("/api/team-hub/t/requests"), body);
  assert.equal(seen.length, 4);
});

test("writes, answers without an ETag and another session's reads are never answered from what was kept", async () => {
  const seen: Array<string | null> = [];
  const request = client(async (_path, init) => {
    seen.push(new Headers(init.headers).get("If-None-Match"));
    if ((init.method ?? "GET").toUpperCase() !== "GET") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ETag: '"w"' } });
    return new Response(JSON.stringify({ n: seen.length }), { status: 200, headers: _path.includes("plain") ? {} : { ETag: '"x"' } });
  });
  await request.api("/api/plain");
  await request.api("/api/plain");
  assert.deepEqual(seen, [null, null], "no ETag, nothing to ask about");
  await request.api("/api/save", { method: "POST", body: "{}" });
  await request.api("/api/save", { method: "POST", body: "{}" });
  assert.deepEqual(seen.slice(2), [null, null], "a write is always sent as it is");
  await request.api("/api/list");
  request.state.csrfToken = "session-b";
  await request.api("/api/list");
  assert.deepEqual(seen.slice(4), [null, null], "a new sign-in starts with nothing kept");
});

test("what is kept stays within its size: the oldest answers go first, and an answer too large is not kept", async () => {
  const seen: Array<{ path: string; ifNoneMatch: string | null }> = [];
  const big = "x".repeat(900_000);
  const request = client(async (path, init) => {
    const ifNoneMatch = new Headers(init.headers).get("If-None-Match");
    seen.push({ path, ifNoneMatch });
    if (ifNoneMatch === `"${path}"`) return new Response(null, { status: 304 });
    const body = path === "/api/huge" ? "y".repeat(1_100_000) : big;
    return new Response(JSON.stringify({ body }), { status: 200, headers: { ETag: `"${path}"` } });
  });
  for (let index = 0; index < 10; index++) await request.api(`/api/list-${index}`);
  await request.api("/api/huge");
  seen.length = 0;
  await request.api("/api/huge");
  await request.api("/api/list-9");
  await request.api("/api/list-0");
  assert.deepEqual(seen.map(entry => entry.ifNoneMatch), [null, '"/api/list-9"', null], "the newest is kept, the oldest went to make room, the huge one was never kept");
});

// 2026-12-13: Safari evaluated the page's import cycle so that a module called api() before api.js's body had run, and
// reading a module-level const then threw "Cannot access 'keptAnswers' before initialization": the app never started.
test("api() works when it is called before the rest of api.js has run, as Safari does in the page's import cycle", async () => {
  const window = new EventTarget();
  const fetch = async () => new Response(JSON.stringify({ version: "1.0.0" }), { status: 200, headers: { ETag: '"h"' } });
  const early = runInNewContext(`const early = api("/api/health");\n${source}\n({ early, api })`, {
    fetch, Error, TypeError, window, CustomEvent, Event, clearTimeout, setTimeout, JSON,
    console: { warn: () => {} }, state: { csrfToken: "session-a" }, showSignedOut: () => {}, recordFailure: () => {}, requestStarted: () => () => {}, TextDecoderStream,
  });
  assert.deepEqual(await early.early, { version: "1.0.0" });
  assert.deepEqual(await early.api("/api/health"), { version: "1.0.0" }, "and what it kept is still used after the module has run");
});
