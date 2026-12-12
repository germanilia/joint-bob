import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import http, { type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { gzipStatic } from "../src/server/gzip-static.js";

test("text files are served gzipped to browsers that accept it, and revalidate with their tag", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gzip-static-"));
  const text = "body { color: red; }\n".repeat(500);
  await writeFile(path.join(root, "styles.css"), text);
  await writeFile(path.join(root, "index.html"), "<!doctype html><p>hi</p>");
  await writeFile(path.join(root, "icon.png"), "png bytes");
  await mkdir(path.join(root, "sub"));
  const app = express();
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
