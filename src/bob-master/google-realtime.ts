import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { googleRealtimeCredential } from "../secrets.js";
import { ModelOutput, tellWait, Unanswered, watchSilence, pictures, type Pictures } from "./output.js";
import { extractGeminiToolArgs, geminiLiveTools, geminiToolNameFor, normalizeStructuredArgs, type PlannerSchema } from "./schemas.js";

export const GOOGLE_REALTIME_MODELS = [
  "gemini-4-live",
  "gemini-3.8-live",
  "gemini-3.1-flash-live-preview",
] as const;

// Asked with the same forms once the live models refuse: each has a limit of its own, and what a live one counts 4,700 tokens for, these count
// 1,400 for. On a key of Google's free tier the live models take four decisions about a window in a minute (65,000 tokens, 2026-12-25).
const TEXT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
// One in two of their answers takes longer than this. The next is asked beside it then.
const SLOW_MS = 2_500;
// What is asked about a picture of a window. Its answer is short, and the live one gave 35 of 38 within that time too. Of the text models the
// second one judges a window as well as the live ones, and in half the time of the first: 34 and 29 of 38 right, 1.2 and 2.6 s (2026-12-25).
const ofPictures: (PlannerSchema | undefined)[] = ["moves", "readWindow"];

const GEMINI_LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const GEMINI_TEXT_URL = "https://generativelanguage.googleapis.com/v1beta/models/";
const IDLE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 25_000;
// Gemini Live likes to say its answer aloud before it fills in the form, and a closing answer took up to 14 seconds.
// A new message cuts it off, and the form then comes in about half a second. Forbidding it to speak in the
// instruction made it quicker still, but it then left fields out and pressed again what was already done.
const NUDGES = 3;
// Google counts tokens per minute for each Live model by itself, and a busy minute reaches the limit: a decision about a
// window counts 14,000. The next model then goes on, so that the work does not stop in the middle. A model at its limit
// refuses, or says nothing at all. One that says nothing may also be slow: the next is asked beside it, and the first
// answer counts.
const LIMIT_MS = 60_000;
const atLimit = new Map<string, number>();
class AtLimit extends Error {}
// With every model at its limit Bob waits and asks again, and the person reads why. The limit clears within a minute.
const AGAIN_MS = 10_000, WAIT_MS = 65_000;

// Now and then Gemini writes what it thinks into a field of the form, behind a mark of its own: "<ctrl94>thought …" was to be the text of an email.
const thinking = /<ctrl\d+>/;

function inReach(model: string, accountId: string, ofPicture = false) {
  return [model, ...GOOGLE_REALTIME_MODELS.filter(other => other !== model), ...ofPicture ? [...TEXT_MODELS].reverse() : TEXT_MODELS]
    .filter(one => (atLimit.get(one + "\n" + accountId) ?? 0) < Date.now());
}

type Ask<T> = (model: string, over: AbortSignal, silent: () => void) => Promise<T>;

export async function withinLimits<T>(model: string, accountId: string, ask: Ask<T>, signal?: AbortSignal, again = AGAIN_MS, most = WAIT_MS, ofPicture = false): Promise<T> {
  const end = Date.now() + most;
  while (true) {
    try { return await firstAnswer(model, accountId, ask, ofPicture); }
    catch (error) {
      if (!(error instanceof AtLimit) || Date.now() + again > end) throw error;
      tellWait(again);
      await sleep(again, undefined, { signal });
    }
  }
}

async function firstAnswer<T>(model: string, accountId: string, ask: Ask<T>, ofPicture: boolean): Promise<T> {
  const free = inReach(model, accountId, ofPicture), left = free.length ? free : [model], over = new AbortController();
  let asked = 0, repeated = false;
  try {
    return await new Promise<T>((resolve, reject) => {
      const next = () => {
        const using = left.shift();
        if (!using) return false;
        const full = () => atLimit.set(using + "\n" + accountId, Date.now() + LIMIT_MS);
        // A live model at its limit may say nothing. A text model names its limit: this one is slow, or its answer never comes (3 of 150), so once it gets a second try at the end.
        const silent = () => {
          if (!TEXT_MODELS.includes(using)) full();
          else if (!repeated) { repeated = true; left.push(using); }
          next();
        };
        asked++;
        ask(using, over.signal, silent).then(answer => {
          atLimit.delete(using + "\n" + accountId);
          resolve(answer);
        }, error => {
          asked--;
          if (over.signal.aborted) return;
          if (error instanceof AtLimit) full();
          // One that would not fill in its form, or wrote its thoughts into it, does the same again when it is asked again.
          if ((error instanceof AtLimit || error instanceof Unanswered || asked) && next() || asked) return;
          reject(error);
        });
        return true;
      };
      next();
    });
  } finally { over.abort(); }
}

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

// Google says which limit it is only where it answers over HTTP.
const freeTier = "This Google key is on the free tier, which allows few requests a minute. Turn on billing for it in Google AI Studio, or ask again in a minute.";

export function closeReason(code: number, rawReason: Buffer): Error {
  if (/free[ _]tier/i.test(rawReason.toString("utf8"))) return new AtLimit(freeTier);
  const detail = rawReason.toString("utf8").replace(/\s+/g, " ").trim().slice(0, 160);
  if (code === 1008 || /api[_ ]?key|unauth|permission|forbidden/i.test(detail)) {
    return new Error("Google AI Studio rejected the key or model access. Check Settings → Secrets and the selected Gemini Live model.");
  }
  if (/quota|resource[_ ]?exhausted|429|rate[_ ]?limit|billing/i.test(detail)) {
    return new AtLimit("Google AI Studio quota or billing limit reached. The limit per minute clears by itself: ask again in a minute. Otherwise check your API usage limits, or choose another planning model in Settings → Bob Master.");
  }
  if (code === 1007) {
    return new Error(detail ? `Google Realtime rejected the request (${detail}).` : "Google Realtime rejected the request.");
  }
  return new Unanswered("Google Realtime disconnected before the plan was complete.");
}

function setupPayload(model: string, schema?: PlannerSchema) {
  return {
    setup: {
      // responseModalities must stay AUDIO (live models reject TEXT with close 1007), and thinkingBudget is unsupported.
      model: "models/" + model,
      generationConfig: { responseModalities: ["AUDIO"] },
      systemInstruction: {
        parts: [{ text: "You are a structured JSON backend. For every user message, always call the single tool named in the user prompt with the requested structured answer. Never reply with speech or audio alone." }],
      },
      tools: geminiLiveTools(schema),
    },
  };
}

function setupReady(socket: WebSocket, model: string, schema?: PlannerSchema) {
  const setup = new Promise<void>((resolve, reject) => {
    const sendSetup = () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(setupPayload(model, schema)));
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

const lineKey = (model: string, accountId: string, scopeKey: string, schema?: PlannerSchema) => [model, accountId, scopeKey, geminiToolNameFor(schema)].join("\n");

function connect(model: string, accountId: string, apiKey?: string, scopeKey = "", schema?: PlannerSchema): Line {
  const socket = new WebSocket(GEMINI_LIVE_URL, {
    headers: { "x-goog-api-key": apiKey ?? googleRealtimeCredential(accountId) },
    maxPayload: 4 * 1024 * 1024,
    handshakeTimeout: 8000,
  });
  return { key: lineKey(model, accountId, scopeKey, schema), socket, setup: setupReady(socket, model, schema) };
}

// Only the chosen model gets a line in advance. Once Google has refused one, it refuses the second of two lines that open
// together, and at times both: with a spare line each, the other models refused after five answers, and without one they
// gave 34 in a row (measured).
export const googleRealtimeReady = () => prepared !== undefined && prepared.socket.readyState <= WebSocket.OPEN;

export function prepareGoogleRealtime(model: string, accountId: string, apiKey?: string, scopeKey = "", schema?: PlannerSchema) {
  const key = lineKey(model, accountId, scopeKey, schema);
  if (inReach(model, accountId)[0] !== model || prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN) return;
  closeGoogleRealtime();
  prepared = connect(model, accountId, apiKey, scopeKey, schema);
  idleTimer = setTimeout(() => {
    if (prepared?.key === key) closeGoogleRealtime();
  }, IDLE_MS);
  idleTimer.unref();
}

// What is asked while Bob works in a window, and the question that follows it there. Moves by sight are followed by the next ones.
const nextInWindow: Partial<Record<PlannerSchema, PlannerSchema>> = {
  interact: "interact", email: "interact", text: "interact", readPage: "interact", readWindow: "interact", table: "interact", moves: "moves",
};

export function askGoogleRealtime(
  chosen: string,
  accountId: string,
  prompt: string,
  output: ModelOutput,
  signal?: AbortSignal,
  image?: Pictures,
  schema?: PlannerSchema,
  autoWarm = false,
  silence?: number,
  apiKey?: string,
  scopeKey = "",
) {
  return withinLimits(chosen, accountId, async (model, over, silent) => {
    signal?.throwIfAborted();
    const active = AbortSignal.any([over, AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]);
    if (TEXT_MODELS.includes(model)) return googleTextAnswer(model, apiKey ?? googleRealtimeCredential(accountId), prompt, active, output, image, schema, silent);
    const key = lineKey(model, accountId, scopeKey, schema);
    clearIdleTimer();
    const open = prepared?.key === key && prepared.socket.readyState <= WebSocket.OPEN ? prepared : undefined;
    if (!open) prepared?.socket.terminate();
    prepared = undefined;
    const line = open ?? connect(model, accountId, apiKey, scopeKey, schema);
    // Pre-warm the next clean session immediately in persistent mode so back-to-back steps skip the handshake. What is asked
    // for in a window, such as a table, is followed by the next decision there.
    if (autoWarm && !signal?.aborted) prepareGoogleRealtime(chosen, accountId, apiKey, scopeKey, schema && nextInWindow[schema] || "plan");
    return googleRealtimeAnswer(line.socket, model, prompt, active, output, image, line.setup, schema, silence, silent);
  }, signal, undefined, undefined, ofPictures.includes(schema));
}

const inline = (image?: Pictures) => pictures(image).map(data => ({ inlineData: { mimeType: "image/jpeg", data } }));

// One question to a model that answers over HTTP, in the form the live models fill in.
export async function googleTextAnswer(model: string, apiKey: string, prompt: string, signal: AbortSignal, output = new ModelOutput(), image?: Pictures, schema?: PlannerSchema,
  silent: () => void = () => undefined, url = GEMINI_TEXT_URL) {
  const parts = [{ text: prompt }, ...inline(image)], late = setTimeout(silent, SLOW_MS);
  try {
    const response = await fetch(url + model + ":generateContent", { method: "POST", redirect: "error", signal, headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts }], tools: geminiLiveTools(schema), toolConfig: { functionCallingConfig: { mode: "ANY" } },
        generationConfig: { thinkingConfig: { thinkingLevel: "minimal" } } }) });
    const body = await response.json() as GeminiAnswer, call = body.candidates?.[0]?.content?.parts?.find(part => part.functionCall)?.functionCall;
    if (!response.ok) throw closeReason(1011, Buffer.from(body.error?.message ?? ""));
    if (!call) throw new Unanswered("Google gave no answer. Try again.");
    return extractGeminiToolArgs(call, schema, output);
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof TypeError || error instanceof SyntaxError ? new Unanswered("Could not connect to Google. Check the network.") : error;
  } finally { clearTimeout(late); }
}

interface GeminiAnswer {
  candidates?: { content?: { parts?: { functionCall?: { name?: string; args?: Record<string, unknown> } }[] } }[];
  error?: { message?: string };
}

interface GeminiMessage {
  toolCall?: { functionCalls?: { name?: string; args?: Record<string, unknown> }[] };
  serverContent?: {
    turnComplete?: boolean;
    modelTurn?: { parts?: { text?: string; thought?: boolean; inlineData?: unknown }[] };
  };
  error?: { message?: string; status?: string };
}

export async function googleRealtimeAnswer(
  socket: WebSocket,
  model: string,
  prompt: string,
  signal: AbortSignal,
  output = new ModelOutput(),
  image?: Pictures,
  given?: Promise<void>,
  schema?: PlannerSchema,
  silence?: number,
  silent: () => void = () => undefined,
) {
  const toolName = geminiToolNameFor(schema), setup = given ?? setupReady(socket, model, schema);
  // Send screenshots inside clientContent inlineData; live models ignored frames sent via realtimeInput.video. Work by sight
  // has two of them at times, and what is asked about them follows them: 10 of 11 answers were right that way and 2 of 10 the other.
  const asked = { text: `Call ${toolName} once. ${prompt}` }, parts: object[] = schema === "moves" ? [...inline(image), asked] : [asked, ...inline(image)];
  const request = {
    clientContent: {
      turns: [{ role: "user", parts }],
      turnComplete: true,
    },
  };
  let text = "";
  let nudges = 0;
  let cutOff = false;
  const nudge = () => {
    nudges++;
    text = "";
    socket.send(JSON.stringify({
      clientContent: {
        turns: [{ role: "user", parts: [{ text: `Do not speak. Call ${toolName} once now with the structured JSON result.` }] }],
        turnComplete: true,
      },
    }));
  };
  let abortListener: (() => void) | undefined;
  let receiveListener: ((data: Buffer) => void) | undefined;
  let closeListener: ((code: number, reason: Buffer) => void) | undefined;
  let errorListener: (() => void) | undefined;
  let endWatch: (() => void) | undefined;
  let handedOn = false;
  // Has the next model asked beside this one, which may still answer first.
  const handOn = () => {
    if (handedOn) return;
    handedOn = true;
    endWatch?.();
    silent();
  };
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
        if (thinking.test(JSON.stringify(call.args))) return reject(new Unanswered("Google Realtime wrote what it thinks into its answer. Try again."));
        try { resolve(extractGeminiToolArgs(call, schema, output)); }
        catch (error) { reject(error); }
        return;
      }
      if (cutOff) {
        // The rest of the answer that was cut off, up to its own end.
        cutOff = !msg.serverContent?.turnComplete;
        return;
      }
      const spoken = msg.serverContent?.modelTurn?.parts ?? [];
      const aloud = spoken.some(part => part.inlineData);
      // One that goes on speaking did so for 13 s and gave no form at the end. About a picture no interruption brought the form within two seconds (none of 5).
      if (aloud && (nudges === NUDGES || ofPictures.includes(schema))) handOn();
      if (aloud && nudges < NUDGES) {
        cutOff = !msg.serverContent?.turnComplete;
        nudge();
        return;
      }
      for (const part of spoken) {
        if (!part.thought && typeof part.text === "string") text += part.text;
      }
      if (msg.serverContent?.turnComplete) {
        if (text.trim()) {
          try {
            const parsed = output.read(text);
            if (parsed !== undefined) { resolve(normalizeStructuredArgs(parsed, schema)); return; }
          } catch (error) { reject(error); return; }
        }
        if (nudges < NUDGES && socket.readyState === WebSocket.OPEN) { nudge(); return; }
        try { resolve(normalizeStructuredArgs(output.finish(text), schema)); }
        catch (error) { reject(error); }
      }
    };
    closeListener = (code: number, reason: Buffer) => reject(closeReason(code, reason));
    errorListener = () => reject(new Unanswered("Google Realtime encountered a connection error."));
    const late = ofPictures.includes(schema) ? setTimeout(handOn, SLOW_MS) : undefined;
    endWatch = late ? () => clearTimeout(late) : watchSilence(socket, silence, handOn);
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
