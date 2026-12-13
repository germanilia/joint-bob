import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Request } from "express";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/**
 * A text body kept gzipped, and compressed with Brotli too once a browser that accepts it has asked.
 *
 * On 2026-12-13 a first load of the app through the Contigos relay sent 1.24 MB gzipped at about 83 KB/s. Brotli at its
 * best quality makes the app's files 16% smaller than gzip (1.39 MB against 1.65 MB in all), but takes about 7 s of CPU
 * for all of them. So it is made in the background, one file at a time, and never holds up an answer or the gzip work
 * of a page load: the first request for a file gets gzip, and later ones get Brotli.
 */
export class CompressedBody {
  private brotli?: Buffer;
  private pending?: Buffer;

  private constructor(readonly gzip: Buffer, raw: Buffer) { this.pending = raw; }

  static async of(raw: Buffer): Promise<CompressedBody> {
    return new CompressedBody(await gzipAsync(raw), raw);
  }

  /** The smallest body this request accepts, or undefined when it accepts neither. */
  pick(request: Request): { encoding: "br" | "gzip"; body: Buffer } | undefined {
    if (request.acceptsEncodings("br") === "br") {
      if (this.brotli) return { encoding: "br", body: this.brotli };
      if (this.pending) {
        const raw = this.pending;
        this.pending = undefined;
        brotliLater(raw).then(body => { this.brotli = body; }, () => {});
      }
    }
    return request.acceptsEncodings("gzip") === "gzip" ? { encoding: "gzip", body: this.gzip } : undefined;
  }
}

let brotliQueue: Promise<unknown> = Promise.resolve();

function brotliLater(raw: Buffer): Promise<Buffer> {
  const job = brotliQueue.then(() => brotliAsync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }));
  brotliQueue = job.catch(() => undefined);
  return job;
}

/** Resolves once every Brotli copy asked for so far is made. For tests. */
export function brotliSettled(): Promise<unknown> {
  return brotliQueue;
}
