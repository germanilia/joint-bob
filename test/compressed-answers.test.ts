import assert from "node:assert/strict";
import http, { type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import express from "express";
import { compressBrowserAnswers } from "../src/server/compressed-answers.js";

const big = { items: Array.from({ length: 2000 }, (_, index) => ({ id: `conversation-${index}`, title: "Investigate the billing gate", state: "needs-you" })) };

async function startApp() {
  const app = express();
  app.use("/api", compressBrowserAnswers);
  app.use("/api", (request, response, next) => {
    if (request.get("x-test-session")) response.locals.authSession = { accountId: "a" };
    if (request.get("x-test-live-relay")) response.locals.liveRelay = "peer";
    next();
  });
  app.get("/api/big", (_request, response) => { response.json(big); });
  app.get("/api/small", (_request, response) => { response.json({ ok: true }); });
  app.get("/api/text", (_request, response) => { response.type("text/plain").send("x".repeat(5000)); });
  app.get("/api/object-send", (_request, response) => { response.send(big); });
  // dashboardRoute's shape: the handler answers itself, then the wrapper answers only if nothing was sent.
  app.get("/api/answered-then-checked", (_request, response) => {
    response.type("html").send(`<p>${"z".repeat(5000)}</p>`);
    if (!response.headersSent) response.json(undefined);
  });
  app.get("/api/events", (_request, response) => {
    response.setHeader("Content-Type", "text/event-stream");
    response.flushHeaders();
    response.write(`data: ${"y".repeat(4000)}\n\n`);
    response.end();
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function get(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

const signedIn = { "x-test-session": "1" };

test("a signed-in browser gets large JSON compressed, tagged from the plain body", async () => {
  const app = await startApp();
  try {
    const plain = await get(app.port, "/api/big", signedIn);
    assert.equal(plain.headers["content-encoding"], undefined, "no Accept-Encoding means a plain answer");
    const plainText = plain.body.toString("utf8");
    assert.deepEqual(JSON.parse(plainText), big);

    const br = await get(app.port, "/api/big", { ...signedIn, "accept-encoding": "gzip, deflate, br, zstd" });
    assert.equal(br.status, 200);
    assert.equal(br.headers["content-encoding"], "br");
    assert.match(String(br.headers.vary), /Accept-Encoding/i);
    assert.match(String(br.headers["content-type"]), /application\/json; charset=utf-8/);
    assert.ok(br.body.length * 5 < plainText.length, `compressed ${br.body.length} of ${plainText.length} bytes`);
    assert.equal(brotliDecompressSync(br.body).toString("utf8"), plainText);
    assert.equal(br.headers.etag, plain.headers.etag, "the tag names the content, whatever its encoding");

    const gz = await get(app.port, "/api/big", { ...signedIn, "accept-encoding": "gzip" });
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.equal(gunzipSync(gz.body).toString("utf8"), plainText);

    const viaSend = await get(app.port, "/api/object-send", { ...signedIn, "accept-encoding": "gzip" });
    assert.equal(viaSend.headers["content-encoding"], "gzip", "send(object) goes through json and is compressed once");
    assert.deepEqual(JSON.parse(gunzipSync(viaSend.body).toString("utf8")), big);

    const text = await get(app.port, "/api/text", { ...signedIn, "accept-encoding": "gzip" });
    assert.equal(text.headers["content-encoding"], "gzip");
    assert.equal(gunzipSync(text.body).toString("utf8"), "x".repeat(5000));

    const checked = await get(app.port, "/api/answered-then-checked", { ...signedIn, "accept-encoding": "gzip" });
    assert.equal(checked.headers["content-encoding"], "gzip", "a compressed answer counts as sent at once");
    assert.equal(gunzipSync(checked.body).toString("utf8"), `<p>${"z".repeat(5000)}</p>`);
  } finally {
    await app.close();
  }
});

test("a revalidation with the tag answers 304 without a body", async () => {
  const app = await startApp();
  try {
    const first = await get(app.port, "/api/big", { ...signedIn, "accept-encoding": "br" });
    const again = await get(app.port, "/api/big", { ...signedIn, "accept-encoding": "br", "if-none-match": String(first.headers.etag) });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
    assert.equal(again.headers["content-encoding"], undefined);
  } finally {
    await app.close();
  }
});

test("machine traffic, small answers and event streams stay plain", async () => {
  const app = await startApp();
  try {
    const accept = { "accept-encoding": "gzip, br" };
    const unsigned = await get(app.port, "/api/big", accept);
    assert.equal(unsigned.headers["content-encoding"], undefined, "no sign-in: a machine or agent reading the API");
    assert.deepEqual(JSON.parse(unsigned.body.toString("utf8")), big);

    const relayed = await get(app.port, "/api/big", { ...accept, ...signedIn, "x-test-live-relay": "1" });
    assert.equal(relayed.headers["content-encoding"], undefined, "a live request another machine forwards");

    const small = await get(app.port, "/api/small", { ...accept, ...signedIn });
    assert.equal(small.headers["content-encoding"], undefined);
    assert.deepEqual(JSON.parse(small.body.toString("utf8")), { ok: true });

    const events = await get(app.port, "/api/events", { ...accept, ...signedIn });
    assert.equal(events.headers["content-encoding"], undefined);
    assert.match(events.body.toString("utf8"), /^data: y+/);
  } finally {
    await app.close();
  }
});
