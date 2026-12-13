import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import http, { type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { gzipStatic } from "../src/server/gzip-static.js";

test("text files are served gzipped to browsers that accept it, and revalidate with their tag", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gzip-static-"));
  const text = "body { color: red; }\n".repeat(500);
  await writeFile(path.join(root, "styles.css"), text);
  await writeFile(path.join(root, "index.html"), "<!doctype html><p>hi</p>");
  await writeFile(path.join(root, "icon.png"), "png bytes");
  await mkdir(path.join(root, "sub"));
  const app = express();
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000 }));
  app.use(gzipStatic(root));
  app.use((_request, response) => { response.status(404).send("fell through"); });
  const server: Server = await new Promise((resolve) => { const started = app.listen(0, "127.0.0.1", () => resolve(started)); });
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const raw = async (url: string, headers: Record<string, string> = {}) => {
      const response = await fetch(base + url, { headers: { "Accept-Encoding": "gzip", ...headers } });
      return { response, bytes: Buffer.from(await response.arrayBuffer()) };
    };
    const css = await raw("/styles.css");
    assert.equal(css.response.headers.get("content-encoding"), "gzip");
    assert.match(css.response.headers.get("content-type") ?? "", /text\/css/);
    assert.equal(css.response.headers.get("vary"), "Accept-Encoding");
    assert.ok(Number(css.response.headers.get("content-length")) < text.length / 5, "much smaller on the wire");
    assert.equal(css.bytes.toString("utf8"), text, "the client decodes it back to the file");
    const tag = css.response.headers.get("etag")!;
    // As a browser's cache revalidates (fetch would add Cache-Control: no-cache and force a full answer).
    const revalidated: number = await new Promise((resolve, reject) => {
      http.get(base + "/styles.css", { headers: { "Accept-Encoding": "gzip", "If-None-Match": tag } }, (reply) => { reply.resume(); resolve(reply.statusCode!); }).on("error", reject);
    });
    assert.equal(revalidated, 304);
    assert.match((await raw("/")).response.headers.get("content-type") ?? "", /text\/html/, "a folder is its index.html");
    assert.equal((await raw("/icon.png")).response.status, 404, "other types are left to the static handler");
    assert.equal((await raw("/sub/")).response.status, 404);
    assert.equal((await raw("/..%2f..%2fetc%2fpasswd.css")).response.status, 404, "never outside the folder");
    const plain = await fetch(base + "/styles.css", { headers: { "Accept-Encoding": "identity" } });
    assert.equal(plain.status, 404, "a client that does not accept gzip is not served here");
  } finally {
    server.close();
  }
});

// 2026-12-13: a first load through the Contigos relay sent 1.24 MB gzipped at about 83 KB/s; Brotli is about 16% smaller.
test("a browser that accepts Brotli gets it once its copy is made in the background, and gzip until then", async () => {
  const { brotliSettled } = await import("../src/server/compressed-body.js");
  const { brotliDecompressSync } = await import("node:zlib");
  const root = await mkdtemp(path.join(os.tmpdir(), "brotli-static-"));
  const text = Array.from({ length: 400 }, (_, index) => `export const value${index} = "${index.toString(36).repeat(index % 7 + 1)}";\n`).join("");
  await writeFile(path.join(root, "app.js"), text);
  const app = express();
  app.use(rateLimit({ windowMs: 60_000, limit: 1_000 }));
  app.use(gzipStatic(root));
  const server: Server = await new Promise((resolve) => { const started = app.listen(0, "127.0.0.1", () => resolve(started)); });
  try {
    const port = (server.address() as { port: number }).port;
    const get = (encodings: string): Promise<{ encoding: string | undefined; etag: string | undefined; bytes: Buffer }> => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/app.js", headers: { "Accept-Encoding": encodings } }, (reply) => {
        const chunks: Buffer[] = [];
        reply.on("data", (chunk) => chunks.push(chunk)).on("end", () => resolve({ encoding: reply.headers["content-encoding"], etag: reply.headers.etag, bytes: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
    const first = await get("gzip, deflate, br, zstd");
    assert.equal(first.encoding, "gzip", "nothing waits for Brotli");
    await brotliSettled();
    const second = await get("gzip, deflate, br, zstd");
    assert.equal(second.encoding, "br");
    assert.equal(brotliDecompressSync(second.bytes).toString("utf8"), text);
    assert.ok(second.bytes.length < first.bytes.length, `smaller than gzip (${second.bytes.length} < ${first.bytes.length})`);
    assert.notEqual(second.etag, first.etag, "each encoding has its own tag");
    assert.equal((await get("gzip")).encoding, "gzip", "a client without Brotli still gets gzip");
  } finally {
    server.close();
  }
});
