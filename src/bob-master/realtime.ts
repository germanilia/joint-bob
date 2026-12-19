import { WebSocket } from "ws";
import { realtimeCredential } from "../secrets.js";
import { ModelOutput } from "./output.js";

type Line = { key: string; socket: WebSocket; session: Promise<void> };
// The connection a waiting process opened ahead of its request. The handshake and the session take about a second.
let prepared: Line | undefined;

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
    socket.once("error", () => reject(new Error("Could not connect to OpenAI Realtime. Check the secret, model and network.")));
    socket.once("close", () => reject(new Error("OpenAI Realtime disconnected before the plan was complete.")));
  });
  // A prepared connection can fail before any request uses it. The request that takes it reports the failure.
  session.catch(() => undefined);
  return session;
}

function connect(model: string, accountId: string): Line {
  const socket = new WebSocket("wss://api.openai.com/v1/realtime?model=" + encodeURIComponent(model), {
    headers: { Authorization: "Bearer " + realtimeCredential(accountId) },
    maxPayload: 1024 * 1024, handshakeTimeout: 8000,
  });
  return { key: model + "\n" + accountId, socket, session: sessionReady(socket) };
}

export function prepareRealtime(model: string, accountId: string) {
  prepared ??= connect(model, accountId);
}

// `image` is a JPEG in base64: a picture of the window the question is about.
export function askRealtime(model: string, accountId: string, prompt: string, output: ModelOutput, signal?: AbortSignal, image?: string) {
  signal?.throwIfAborted();
  const waiting = prepared?.key === model + "\n" + accountId && prepared.socket.readyState <= WebSocket.OPEN ? prepared : undefined;
  if (!waiting) prepared?.socket.terminate();
  prepared = undefined;
  const line = waiting ?? connect(model, accountId);
  const timeout = AbortSignal.timeout(45_000);
  return realtimeAnswer(line.socket, prompt, signal ? AbortSignal.any([signal, timeout]) : timeout, output, image, line.session);
}

// An account that has run out of credit refuses every request, so Bob names that cause and not the secret or the model.
const noCredit = (error?: { type?: unknown; code?: unknown }) =>
  [error?.type, error?.code].some(kind => kind === "insufficient_quota" || kind === "credit_balance_exhausted");
const outOfCredit = "Your OpenAI account has no credits left. Add credits in its billing settings, or choose another planning model in Settings → Bob Master.";

export async function realtimeAnswer(socket: WebSocket, prompt: string, signal: AbortSignal, output = new ModelOutput(),
  image?: string, session = sessionReady(socket)) {
  let text = "";
  const content: object[] = [{ type: "input_text", text: prompt }];
  if (image) content.push({ type: "input_image", image_url: "data:image/jpeg;base64," + image });
  const request = { type: "response.create", response: {
    // Each question stands alone, so an earlier picture or answer is never billed or read again.
    conversation: "none", output_modalities: ["text"],
    instructions: "Call submit_response once with the requested JSON object as its arguments.",
    tools: [{ type: "function", name: "submit_response", description: "Return the requested JSON object.",
      parameters: { type: "object", additionalProperties: true } }],
    tool_choice: { type: "function", name: "submit_response" },
    input: [{ type: "message", role: "user", content }],
  } };
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    const receive = (data: Buffer) => {
      if (signal.aborted) return;
      try {
        const event = JSON.parse(data.toString());
        if (event.type === "response.function_call_arguments.delta") {
          if (typeof event.delta !== "string") throw new Error("Invalid Realtime response.");
          text += event.delta;
          const value = output.read(text);
          if (value === undefined) return;
          resolve(value);
        } else if (event.type === "response.function_call_arguments.done") {
          resolve(output.finish(event.arguments ?? text));
        } else if (event.type === "response.done") {
          if (event.response?.status === "failed") {
            throw new Error(noCredit(event.response.status_details?.error) ? outOfCredit
              : "OpenAI Realtime could not answer. Check the model access and usage limits of the saved secret.");
          }
          // The smaller models can answer in plain text where a function call was asked for.
          resolve(output.finish(text || spoken(event.response)));
        } else if (event.type === "error") {
          reject(new Error(noCredit(event.error) ? outOfCredit : "OpenAI Realtime rejected the request. Check the saved secret and model access."));
        } else return;
      } catch (error) { reject(error); }
      socket.off("message", receive);
    };
    socket.on("message", receive);
    // The session covers a connection that fails before it is ready. One that drops in the middle of an answer fails here.
    socket.once("close", () => reject(new Error("OpenAI Realtime disconnected before the plan was complete.")));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    session.then(() => { if (!signal.aborted) socket.send(JSON.stringify(request)); }, reject);
  }).finally(() => {
    socket.removeAllListeners("message");
    socket.terminate();
  });
}

function spoken(response: unknown): string {
  const output = (response as { output?: { type?: string; content?: { text?: string }[] }[] } | undefined)?.output ?? [];
  return output.filter(item => item.type === "message").flatMap(item => item.content ?? []).map(part => part.text ?? "").join("");
}
