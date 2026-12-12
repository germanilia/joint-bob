import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export async function startBrowserVirtualDisplay() {
  // xvfb-run creates an authorization cookie and tears down Xvfb when its command
  // exits. Keep that command alive on stdin so even an abrupt Bob exit releases it.
  const child = spawn("/usr/bin/xvfb-run", ["--auto-servernum", "--server-args=-screen 0 4096x2304x24 -nolisten tcp",
    "/bin/sh", "-c", 'printf "%s\\n%s\\n" "$DISPLAY" "$XAUTHORITY"; exec /bin/cat >/dev/null'],
  { detached: true, stdio: ["pipe", "pipe", "inherit"] });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  child.stdin.on("error", () => {}); // The display can exit before we close stdin.
  const release = async () => {
    child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2000); });
    const exited = await Promise.race([closed.then(() => true), deadline]);
    clearTimeout(timer);
    if (!exited && child.pid !== undefined) {
      try { process.kill(-child.pid, "SIGKILL"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      await closed;
    }
  };
  const lines = createInterface({ input: child.stdout });
  try {
    const signal = AbortSignal.timeout(5000);
    const ready = new Promise<[string, string]>(resolve => {
      const values: string[] = [];
      lines.on("line", line => {
        values.push(line);
        if (values.length === 2) resolve([values[0], values[1]]);
      });
    });
    const [DISPLAY, XAUTHORITY] = await Promise.race([
      ready,
      once(child, "exit", { signal }).then(() => { throw new Error("Xvfb exited before reporting its display"); }),
    ]);
    return { env: { ...process.env, DISPLAY, XAUTHORITY }, release };
  } catch (error) {
    await release();
    throw new Error("Could not start Bob's virtual display. Install xvfb and xauth and check that Xvfb can start on this node.", { cause: error });
  } finally { lines.close(); }
}
