import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export function connectCodex(
  child: ChildProcessWithoutNullStreams,
  onEvent: (method: string, params: unknown) => void,
  onRequest: (method: string, params: unknown) => Promise<unknown>,
  timeouts: { initialize?: number } = {},
) {
  let nextId = 0, failure: Error | undefined;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  function fail(error: Error) {
    if (failure) return;
    failure = error;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  }
  const closed = new Promise<void>((resolve) => child.once("close", (code, signal) => {
    fail(new Error(`Codex app server exited (${signal ?? code})`));
    resolve();
  }));
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stderr.resume();
  function send(message: object) {
    if (failure) throw failure;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  function reply(message: object) {
    if (!failure) send(message);
  }
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    if (failure || !line.trim()) return;
    try {
      const message = JSON.parse(line);
      if (typeof message.method === "string") {
        if (message.id === undefined) onEvent(message.method, message.params);
        else void Promise.resolve().then(() => onRequest(message.method, message.params)).then(
          (result) => reply({ id: message.id, result }),
          (error: unknown) => reply({ id: message.id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } }),
        ).catch(fail);
        return;
      }
      const request = pending.get(message.id);
      if (!request) throw new Error(`Unexpected Codex reply ID: ${String(message.id)}`);
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(`Codex RPC ${message.error.code}: ${message.error.message}`));
      else request.resolve(message.result);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      child.kill();
    }
  });
  function request<T>(method: string, params: object, timeoutMs = 30_000): Promise<T> {
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(new Error(`Codex app-server request timed out: ${method}`));
        child.kill();
      }, timeoutMs);
      pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try { send({ id, method, params }); }
      catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
  }
  return { request, closed, async initialize(experimental = false) {
    // On AgentCore the CLI and the app install at run start, so the first answer can take minutes.
    await request("initialize", { clientInfo: { name: "joint-bob", version: "1" }, ...(experimental ? { capabilities: { experimentalApi: true } } : {}) }, timeouts.initialize ?? 30_000);
    send({ method: "initialized" });
  } };
}

