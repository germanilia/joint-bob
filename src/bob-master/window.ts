// One local request per connection. No lookup text in browser URLs, disk files or broadcasts.
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Step } from "./core.js";

export const windowSocket = (directory: string) => join(directory, ".bm.sock");

export function navigateWindow(directory: string, step: Step, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: windowSocket(directory), signal });
    // A busy page answers late, and a late answer is still an answer.
    socket.setTimeout(10_000, () => socket.destroy(new Error("Joint Bob did not confirm navigation. Check the open window.")));
    socket.once("connect", () => socket.end(JSON.stringify(step)));
    socket.setEncoding("utf8");
    let answer = "";
    socket.on("data", chunk => { answer += chunk; });
    socket.on("end", () => {
      if (/^(?:unavailable|(?:accepted|standalone)(?::(?:opened|choices|none))?)$/.test(answer)) resolve(answer);
      else if (answer === "ambiguous") reject(new Error("Several Joint Bob sessions are visible. Keep only the intended one visible."));
      else reject(new Error("Check the open Joint Bob window. Navigation was not confirmed."));
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve("unavailable");
      else reject(error);
    });
  });
}
