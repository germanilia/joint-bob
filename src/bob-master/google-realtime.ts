import { WebSocket } from "ws";
import { googleRealtimeCredential } from "../secrets.js";
import { ModelOutput, Unanswered, watchSilence } from "./output.js";
import { extractGeminiToolArgs, geminiLiveTools, geminiToolNameFor, normalizeStructuredArgs, type PlannerSchema } from "./schemas.js";

export const GOOGLE_REALTIME_MODELS = [
  "gemini-4-live",
  "gemini-3.8-live",
  "gemini-3.1-flash-live-preview",
] as const;

const GEMINI_LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const IDLE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 25_000;

type Line = { key: string; socket: WebSocket; setup: Promise<void> };

// Gemini Live has no conversation:"none", so each request consumes a clean pre-warmed socket.
let prepared: Line | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
}

export function closeGoogleRealtime() {
  clearIdleTimer();
  const existing = prepared;
  prepared = undefined;
  existing?.socket.terminate();
}

function closeReason(code: number, rawReason: Buffer): Error {
  const detail = rawReason.toString("utf8").replace(/\s+/g, " ").trim().slice(0, 160);
  if (code === 1008 || /api[_ ]?key|unauth|permission|forbidden/i.test(detail)) {
    return new Error("Google AI Studio rejected the key or model access. Check Settings → Secrets and the selected Gemini Live model.");
  }
  if (/quota|resource[_ ]?exhausted|429|rate[_ ]?limit|billing/i.test(detail)) {
    return new Error("Google AI Studio quota or billing limit reached. Check your API usage limits, or choose another planning model in Settings → Bob Master.");
  }
  if (code === 1007) {
    return new Error(detail ? `Google Realtime rejected the request (${detail}).` : "Google Realtime rejected the request.");
  }
  return new Unanswered("Google Realtime disconnected before the plan was complete.");
}

function setupPayload(model: string) {
  return {
    setup: {
      // responseModalities must stay AUDIO (live models reject TEXT with close 1007), and thinkingBudget is unsupported.
      model: "models/" + model,
      generationConfig: { responseModalities: ["AUDIO"] },
      systemInstruction: {
        parts: [{ text: "You are a structured JSON backend. For every user message, always call the single tool named in the user prompt with the requested structured answer. Never reply with speech or audio alone." }],
      },
      tools: geminiLiveTools(),
    },
  };
}

function setupReady(socket: WebSocket, model: string) {
  const setup = new Promise<void>((resolve, reject) => {
    const sendSetup = () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(setupPayload(model)));
    };
    const receive = (data: Buffer) => {
      let msg: { setupComplete?: unknown };
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg.setupComplete) return;
      socket.off("message", receive);
      resolve();
    };
    socket.on("message", receive);
    if (socket.readyState === WebSocket.OPEN) sendSetup();
    else socket.once("open", sendSetup);
    socket.once("error", () => reject(new Unanswered("Could not connect to Google Realtime. Check the secret, model and network.")));
    socket.once("close", (code, reason) => reject(closeReason(code, reason)));
  });
  setup.catch(() => undefined);
  return setup;
}

function connect(model: string, accountId: string): Line {
  const socket = new WebSocket(GEMINI_LIVE_URL, {
    headers: { "x-goog-api-key": googleRealtimeCredential(accountId) },
    maxPayload: 4 * 1024 * 1024,
    handshakeTimeout: 8000,
  });
  return { key: model + "\n" + accountId, socket, setup: setupReady(socket, model) };
}

export function prepareGoogleRealtime(model: string, accountId: string) {
  const key = model + "\n" + accountId;
  if (prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN) return;
  closeGoogleRealtime();
  prepared = connect(model, accountId);
  idleTimer = setTimeout(() => {
    if (prepared?.key === key) closeGoogleRealtime();
  }, IDLE_MS);
  idleTimer.unref();
}

export function askGoogleRealtime(
  model: string,
  accountId: string,
  prompt: string,
  output: ModelOutput,
  signal?: AbortSignal,
  image?: string,
  schema?: PlannerSchema,
  autoWarm = false,
  silence?: number,
) {
  signal?.throwIfAborted();
  const key = model + "\n" + accountId;
  clearIdleTimer();
  const waiting = prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN ? prepared : undefined;
  if (!waiting) prepared?.socket.terminate();
  prepared = undefined;
  const line = waiting ?? connect(model, accountId);
  // Pre-warm the next clean session immediately in persistent mode so back-to-back steps skip the handshake.
  if (autoWarm && !signal?.aborted) prepareGoogleRealtime(model, accountId);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return googleRealtimeAnswer(line.socket, model, prompt, active, output, image, line.setup, schema, silence);
}

interface GeminiMessage {
  toolCall?: { functionCalls?: { name?: string; args?: Record<string, unknown> }[] };
  serverContent?: {
    turnComplete?: boolean;
    modelTurn?: { parts?: { text?: string; thought?: boolean }[] };
  };
  error?: { message?: string; status?: string };
}

export async function googleRealtimeAnswer(
  socket: WebSocket,
  model: string,
  prompt: string,
  signal: AbortSignal,
  output = new ModelOutput(),
  image?: string,
  setup = setupReady(socket, model),
  schema?: PlannerSchema,
  silence?: number,
) {
  const toolName = geminiToolNameFor(schema);
  const parts: object[] = [{ text: `Call ${toolName} once. ${prompt}` }];
  // Send screenshots inside clientContent inlineData; live models ignored frames sent via realtimeInput.video.
  if (image) parts.push({ inlineData: { mimeType: "image/jpeg", data: image } });
  const request = {
    clientContent: {
      turns: [{ role: "user", parts }],
      turnComplete: true,
    },
  };
  let text = "";
  let nudged = false;
  let abortListener: (() => void) | undefined;
  let receiveListener: ((data: Buffer) => void) | undefined;
  let closeListener: ((code: number, reason: Buffer) => void) | undefined;
  let errorListener: (() => void) | undefined;
  let endWatch: (() => void) | undefined;
  return new Promise<unknown>((resolve, reject) => {
    abortListener = () => reject(signal.reason);
    receiveListener = (data: Buffer) => {
      if (signal.aborted) return;
      let msg: GeminiMessage;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.error) {
        reject(closeReason(1007, Buffer.from(msg.error.message ?? msg.error.status ?? "")));
        return;
      }
      const call = msg.toolCall?.functionCalls?.[0];
      if (call) {
        try { resolve(extractGeminiToolArgs(call, schema, output)); }
        catch (error) { reject(error); }
        return;
      }
      for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
        if (!part.thought && typeof part.text === "string") text += part.text;
      }
      if (msg.serverContent?.turnComplete) {
        if (text.trim()) {
          try {
            const parsed = output.read(text);
            if (parsed !== undefined) { resolve(normalizeStructuredArgs(parsed, schema)); return; }
          } catch (error) { reject(error); return; }
        }
        if (!nudged && socket.readyState === WebSocket.OPEN) {
          nudged = true;
          text = "";
          socket.send(JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: `Do not speak. Call ${toolName} once now with the structured JSON result.` }] }],
              turnComplete: true,
            },
          }));
          return;
        }
        try { resolve(normalizeStructuredArgs(output.finish(text), schema)); }
        catch (error) { reject(error); }
      }
    };
    closeListener = (code: number, reason: Buffer) => reject(closeReason(code, reason));
    errorListener = () => reject(new Unanswered("Google Realtime encountered a connection error."));
    endWatch = watchSilence(socket, silence, () => reject(new Unanswered("Google Realtime stopped answering. Try again.")));
    socket.on("message", receiveListener);
    socket.once("close", closeListener);
    socket.once("error", errorListener);
    signal.addEventListener("abort", abortListener, { once: true });
    if (signal.aborted) return abortListener();
    setup.then(() => { if (!signal.aborted) socket.send(JSON.stringify(request)); }, reject);
  }).finally(() => {
    endWatch?.();
    if (abortListener) signal.removeEventListener("abort", abortListener);
    if (receiveListener) socket.off("message", receiveListener);
    if (closeListener) socket.off("close", closeListener);
    if (errorListener) socket.off("error", errorListener);
    socket.terminate();
  });
}
