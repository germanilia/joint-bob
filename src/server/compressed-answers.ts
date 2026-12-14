import { constants, createBrotliCompress, createGzip } from "node:zlib";
import type { NextFunction, Request, Response } from "express";

/** Smaller answers go as they are: compressing them saves less than it costs. */
const MIN_BYTES = 1024;
/** Larger answers go as they are too, so one answer never holds two very large copies in memory. */
const MAX_BYTES = 64 * 1024 * 1024;
const COMPRESSIBLE = /^\s*(?:application\/(?:[\w.+-]+\+)?json|text\/(?:plain|csv|markdown|html))\s*(?:;|$)/i;

/**
 * Compresses the API answers a signed-in browser reads, while they are made.
 *
 * On 2026-12-14 the board on relay.dev.contigos.ai was 3.1 MB of JSON and a project's conversation list 2 MB, both sent as
 * they were. At the 100–200 KB/s a laptop got to that node, the board took 60 s to arrive. Every request of the page
 * shares one HTTP/2 connection, so Settings, the automation editor and even /api/health waited behind it for 4–10 s.
 * Compressed, the same JSON is about a fifth of its size or less.
 *
 * Only answers to a person's own sign-in are compressed. Machines read each other's answers through the relay transport,
 * which hands the bytes over undecoded, and through proxies that copy headers; those keep plain answers.
 * Streamed answers (event streams, files piped out) are not touched: only bodies given to `send`/`json` whole are.
 */
export function compressBrowserAnswers(request: Request, response: Response, next: NextFunction): void {
  const send = response.send;
  response.send = function compressedSend(this: Response, ...args: unknown[]): Response {
    const body = args[0];
    if (args.length !== 1 || !compressible(request, response, body)) return send.apply(this, args as [unknown]);
    const raw = typeof body === "string" ? Buffer.from(body, "utf8") : body as Buffer;
    // Tagged from the plain body, as Express would, so a page's If-None-Match still gets a 304 without compressing anything.
    const etagFn = request.app.get("etag fn") as ((body: Buffer, encoding: BufferEncoding) => string | undefined) | undefined;
    if (!response.get("ETag") && typeof etagFn === "function") {
      const tag = etagFn(raw, "utf8");
      if (tag) response.set("ETag", tag);
    }
    if (request.fresh) return send.call(this, body);
    // Browsers list gzip first at equal weight; Brotli is preferred whenever it is accepted.
    const encoding = request.acceptsEncodings("br") === "br" ? "br" : request.acceptsEncodings("gzip") === "gzip" ? "gzip" : undefined;
    if (!encoding) return send.call(this, body);
    // The headers go out now, as `send` would send them: routes check `headersSent` right after a send to decide
    // whether to answer themselves (dashboardRoute does). The body follows as the compressor makes it, off the event loop.
    const type = String(response.get("Content-Type"));
    if (typeof body === "string" && !/;\s*charset=/i.test(type)) response.set("Content-Type", `${type}; charset=utf-8`);
    response.vary("Accept-Encoding");
    response.set("Content-Encoding", encoding);
    response.removeHeader("Content-Length");
    response.writeHead(response.statusCode);
    // Fast settings (the answer is waiting): Brotli 4 is about gzip -6's size, in about its time.
    const compressor = encoding === "br"
      ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
      : createGzip({ level: 6 });
    compressor.once("error", () => response.destroy());
    compressor.pipe(response);
    compressor.end(raw);
    return this;
  } as Response["send"];
  next();
}

function compressible(request: Request, response: Response, body: unknown): boolean {
  if (request.method === "HEAD") return false;
  // A person's own sign-in; a live request another machine forwards for one of them is machine traffic.
  if (!response.locals.authSession || response.locals.liveRelay) return false;
  if (typeof body !== "string" && !Buffer.isBuffer(body)) return false;
  const length = typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.length;
  if (length < MIN_BYTES || length > MAX_BYTES) return false;
  if (response.statusCode < 200 || response.statusCode === 204 || response.statusCode === 304) return false;
  if (response.get("Content-Encoding")) return false;
  if (/\bno-transform\b/i.test(String(response.get("Cache-Control") ?? ""))) return false;
  return COMPRESSIBLE.test(String(response.get("Content-Type") ?? ""));
}

