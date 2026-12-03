import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

/**
 * Streams another machine's answer onto a waiting response. That machine can drop midway; a bare
 * `.pipe()` leaves the stream's error without a listener, which exits the node. The headers are
 * already out by then, so the answer is cut off and the reader sees an incomplete transfer.
 */
export async function streamBody(body: NonNullable<Response["body"]>, response: ServerResponse): Promise<void> {
  try { await pipeline(Readable.fromWeb(body as WebReadableStream), response); }
  catch { response.destroy(); }
}
