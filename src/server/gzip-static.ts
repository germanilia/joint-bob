import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { RequestHandler } from "express";
import { assetFingerprint } from "./app-page.js";

const gzipAsync = promisify(gzip);
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".webmanifest"]);
const compressed = new Map<string, { tag: string; body: Buffer }>();

/**
 * Serves the app's own text files gzipped to browsers that accept it. The first screen is about
 * 2.3 MB of HTML, CSS and JavaScript, which took 25 to 80 seconds over the relay's link
 * (about 30 KB/s) and about a fifth of that compressed. Each file is compressed once and kept
 * until it changes. Anything else falls through to the plain static handler.
 */
export function gzipStatic(root: string): RequestHandler {
  const base = path.resolve(root);
  return async (request, response, next) => {
    try {
      if ((request.method !== "GET" && request.method !== "HEAD") || !request.acceptsEncodings("gzip")) { next(); return; }
      let urlPath: string;
      try { urlPath = decodeURIComponent(request.path); } catch { next(); return; }
      const file = path.join(base, urlPath.endsWith("/") ? `${urlPath}index.html` : urlPath);
      if (!file.startsWith(base + path.sep) || !COMPRESSIBLE.has(path.extname(file))) { next(); return; }
      const info = await stat(file).catch(() => undefined);
      if (!info?.isFile()) { next(); return; }
      const tag = `"${info.size}-${Math.floor(info.mtimeMs)}-gz"`;
      let entry = compressed.get(file);
      if (entry?.tag !== tag) {
        entry = { tag, body: await gzipAsync(await readFile(file)) };
        compressed.set(file, entry);
      }
      // A URL carrying this content's fingerprint (the app page names its files so, see app-page.ts) is kept by the
      // browser without asking again. Any other is revalidated like the static handler's; send() answers 304 when the validators match.
      const wanted = request.query.v;
      const kept = typeof wanted === "string" && wanted === await assetFingerprint(file);
      response.set({ ETag: tag, "Last-Modified": info.mtime.toUTCString(), "Cache-Control": kept ? "public, max-age=31536000, immutable" : "public, max-age=0", Vary: "Accept-Encoding", "Content-Encoding": "gzip" });
      response.type(path.extname(file)).send(entry.body);
    } catch (error) {
      next(error);
    }
  };
}
