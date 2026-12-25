import { WebSocket } from "ws";
import { realtimeCredential } from "../secrets.js";
import { ModelOutput, Unanswered, watchSilence, pictures, type Pictures } from "./output.js";
import { normalizeStructuredArgs, openAiToolFor, type PlannerSchema } from "./schemas.js";

type Line = { key: string; socket: WebSocket; session: Promise<void> };
const IDLE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 25_000;

// The connection a waiting process opened ahead of its request. The handshake and the session take about a second.
let prepared: Line | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
}

function storeIdle(line: Line) {
  if (prepared || line.socket.readyState !== WebSocket.OPEN) {
    line.socket.terminate();
    return;
  }
  prepared = line;
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    if (prepared === line) closeRealtime();
  }, IDLE_MS);
  idleTimer.unref();
}

export function closeRealtime() {
  clearIdleTimer();
  const existing = prepared;
  prepared = undefined;
  existing?.socket.terminate();
}

// Resolves once the service has opened the session on this connection.
function sessionReady(socket: WebSocket) {
  const session = new Promise<void>((resolve, reject) => {
    const receive = (data: Buffer) => {
      let type: unknown;
      try { type = JSON.parse(data.toString()).type; } catch { return; }
      if (type !== "session.created") return;
      socket.off("message", receive);
      resolve();
    };
    socket.on("message", receive);
    socket.once("error", () => reject(new Unanswered("Could not connect to OpenAI Realtime. Check the secret, model and network.")));
    socket.once("close", () => reject(new Unanswered("OpenAI Realtime disconnected before the plan was complete.")));
  });
  // A prepared connection can fail before any request uses it. The request that takes it reports the failure.
  session.catch(() => undefined);
  return session;
}

function connect(model: string, accountId: string, apiKey?: string, scopeKey = ""): Line {
  const socket = new WebSocket("wss://api.openai.com/v1/realtime?model=" + encodeURIComponent(model), {
    headers: { Authorization: "Bearer " + (apiKey ?? realtimeCredential(accountId)) },
    maxPayload: 1024 * 1024, handshakeTimeout: 8000,
  });
  return { key: model + "\n" + accountId + "\n" + scopeKey, socket, session: sessionReady(socket) };
}

export function prepareRealtime(model: string, accountId: string, apiKey?: string, scopeKey = "") {
  const key = model + "\n" + accountId + "\n" + scopeKey;
  if (prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN) return;
  closeRealtime();
  prepared = connect(model, accountId, apiKey, scopeKey);
  idleTimer = setTimeout(() => {
    if (prepared?.key === key) closeRealtime();
  }, IDLE_MS);
  idleTimer.unref();
}

// `image`: a picture of the window the question is about, or several.
export function askRealtime(
  model: string,
  accountId: string,
  prompt: string,
  output: ModelOutput,
  signal?: AbortSignal,
  image?: Pictures,
  schema?: PlannerSchema,
  reuse = false,
  silence?: number,
  apiKey?: string,
  scopeKey = "",
) {
  signal?.throwIfAborted();
  const key = model + "\n" + accountId + "\n" + scopeKey;
  clearIdleTimer();
  const waiting = prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN ? prepared : undefined;
  if (!waiting) prepared?.socket.terminate();
  prepared = undefined;
  const line = waiting ?? connect(model, accountId, apiKey, scopeKey);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const onReuse = reuse
    ? (socket: WebSocket) => storeIdle({ key, socket, session: Promise.resolve() })
    : undefined;
  return realtimeAnswer(line.socket, prompt, active, output, image, line.session, schema, onReuse, silence);
}

// An account that has run out of credit refuses every request, so Bob names that cause and not the secret or the model.
const noCredit = (error?: { type?: unknown; code?: unknown }) =>
  [error?.type, error?.code].some(kind => kind === "insufficient_quota" || kind === "credit_balance_exhausted");
const outOfCredit = "Your OpenAI account has no credits left. Add credits in its billing settings, or choose another planning model in Settings → Bob Master.";

function drainAndReuse(socket: WebSocket, sawDone: boolean, onReuse: (socket: WebSocket) => void) {
  if (socket.readyState !== WebSocket.OPEN) {
    socket.terminate();
    return;
  }
  if (sawDone) {
    onReuse(socket);
    return;
  }
  const timer = setTimeout(() => {
    cleanup();
    socket.terminate();
  }, 2_000);
  timer.unref();
  const onMessage = (data: Buffer) => {
    let type: unknown;
    try { type = JSON.parse(data.toString()).type; } catch { return; }
    if (type !== "response.done") return;
    cleanup();
    onReuse(socket);
  };
  const onStop = () => {
    cleanup();
    socket.terminate();
  };
  const cleanup = () => {
    clearTimeout(timer);
    socket.off("message", onMessage);
    socket.off("close", onStop);
    socket.off("error", onStop);
  };
  socket.on("message", onMessage);
  socket.once("close", onStop);
  socket.once("error", onStop);
}

export async function realtimeAnswer(
  socket: WebSocket,
  prompt: string,
  signal: AbortSignal,
  output = new ModelOutput(),
  image?: Pictures,
  session = sessionReady(socket),
  schema?: PlannerSchema,
  onReuse?: (socket: WebSocket) => void,
  silence?: number,
) {
  let text = "";
  let succeeded = false;
  let sawDone = false;
  const content: object[] = [{ type: "input_text", text: prompt }, ...pictures(image).map(data => ({ type: "input_image", image_url: "data:image/jpeg;base64," + data }))];
  const request = {
    type: "response.create",
    response: {
      // Each question stands alone, so an earlier picture or answer is never billed or read again.
      conversation: "none",
      output_modalities: ["text"],
      instructions: "Call submit_response once with the requested JSON object as its arguments.",
      tools: [openAiToolFor(schema)],
      tool_choice: { type: "function", name: "submit_response" },
      input: [{ type: "message", role: "user", content }],
    },
  };
  let abortListener: (() => void) | undefined;
  let receiveListener: ((data: Buffer) => void) | undefined;
  let closeListener: (() => void) | undefined;
  let errorListener: (() => void) | undefined;
  let endWatch: (() => void) | undefined;
  return new Promise<unknown>((resolve, reject) => {
    const finishOk = (value: unknown) => {
      succeeded = true;
      resolve(normalizeStructuredArgs(value, schema));
    };
    abortListener = () => reject(signal.reason);
    receiveListener = (data: Buffer) => {
      if (signal.aborted) return;
      try {
        const event = JSON.parse(data.toString());
        if (event.type === "response.function_call_arguments.delta") {
          if (typeof event.delta !== "string") throw new Error("Invalid Realtime response.");
          text += event.delta;
          const value = output.read(text);
          if (value === undefined) return;
          finishOk(value);
        } else if (event.type === "response.function_call_arguments.done") {
          finishOk(output.finish(event.arguments ?? text));
        } else if (event.type === "response.done") {
          sawDone = true;
          if (event.response?.status === "failed") {
            throw noCredit(event.response.status_details?.error) ? new Error(outOfCredit)
              : new Unanswered("OpenAI Realtime could not answer. Check the model access and usage limits of the saved secret.");
          }
          // The smaller models can answer in plain text where a function call was asked for.
          finishOk(output.finish(text || spoken(event.response)));
        } else if (event.type === "error") {
          const detail = typeof event.error?.message === "string"
            ? event.error.message.replace(/\s+/g, " ").trim().slice(0, 160) : "";
          reject(new Error(noCredit(event.error) ? outOfCredit
            : detail ? `OpenAI Realtime rejected the request (${detail}). Check the saved secret and model access.`
            : "OpenAI Realtime rejected the request. Check the saved secret and model access."));
        } else return;
      } catch (error) { reject(error); }
      if (receiveListener) socket.off("message", receiveListener);
    };
    closeListener = () => reject(new Unanswered("OpenAI Realtime disconnected before the plan was complete."));
    errorListener = () => reject(new Unanswered("OpenAI Realtime encountered a connection error."));
    endWatch = watchSilence(socket, silence, () => reject(new Unanswered("OpenAI Realtime stopped answering. Try again.")));
    socket.on("message", receiveListener);
    // The session covers a connection that fails before it is ready. One that drops in the middle of an answer fails here.
    socket.once("close", closeListener);
    socket.once("error", errorListener);
    signal.addEventListener("abort", abortListener, { once: true });
    if (signal.aborted) return abortListener();
    session.then(() => { if (!signal.aborted) socket.send(JSON.stringify(request)); }, reject);
  }).finally(() => {
    endWatch?.();
    if (abortListener) signal.removeEventListener("abort", abortListener);
    if (receiveListener) socket.off("message", receiveListener);
    if (closeListener) socket.off("close", closeListener);
    if (errorListener) socket.off("error", errorListener);
    if (succeeded && onReuse) drainAndReuse(socket, sawDone, onReuse);
    else socket.terminate();
  });
}

function spoken(response: unknown): string {
  const output = (response as { output?: { type?: string; content?: { text?: string }[] }[] } | undefined)?.output ?? [];
  return output.filter(item => item.type === "message").flatMap(item => item.content ?? []).map(part => part.text ?? "").join("");
}
