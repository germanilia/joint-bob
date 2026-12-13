import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import type { RequestHandler } from "express";
import { assetFingerprint } from "./app-page.js";
import { CompressedBody } from "./compressed-body.js";

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".webmanifest"]);
const compressed = new Map<string, { key: string; body: CompressedBody }>();

/**
 * Serves the app's own text files gzipped to browsers that accept it. The first screen is about
 * 2.3 MB of HTML, CSS and JavaScript, which took 25 to 80 seconds over the relay's link
 * (about 30 KB/s) and about a fifth of that compressed. Each file is compressed once and kept
 * until it changes, and sent with Brotli once that copy is made (see CompressedBody). Anything else falls through to
 * the plain static handler.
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
      const key = `${info.size}-${Math.floor(info.mtimeMs)}`;
      let entry = compressed.get(file);
      if (entry?.key !== key) {
        entry = { key, body: await CompressedBody.of(await readFile(file)) };
        compressed.set(file, entry);
      }
      const chosen = entry.body.pick(request);
      if (!chosen) { next(); return; }
      // A URL carrying this content's fingerprint (the app page names its files so, see app-page.ts) is kept by the
      // browser without asking again. Any other is revalidated like the static handler's; send() answers 304 when the validators match.
      const wanted = request.query.v;
      const kept = typeof wanted === "string" && wanted === await assetFingerprint(file);
      response.set({ ETag: `"${key}-${chosen.encoding === "br" ? "br" : "gz"}"`, "Last-Modified": info.mtime.toUTCString(), "Cache-Control": kept ? "public, max-age=31536000, immutable" : "public, max-age=0", Vary: "Accept-Encoding", "Content-Encoding": chosen.encoding });
      response.type(path.extname(file)).send(chosen.body);
    } catch (error) {
      next(error);
    }
  };
}
