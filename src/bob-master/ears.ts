import { WebSocket } from "ws";
import { realtimeCredential } from "../secrets.js";

// Bob's ears on OpenAI Live. The Mac app pipes the microphone here as 24 kHz mono 16-bit samples and gets back the
// words as they are heard, and the moments an instruction is complete. The model's voice is never played: Bob writes.

const bytesPerSecond = 48_000;
// Sound kept while no line is open, so the words that open one are not lost.
const kept = 3 * bytesPerSecond;
// A line with no words for this long closes. An open line is billed by the minute.
const restAfter = 15;

const instructions = "You are the ears of an assistant that operates the person's Mac. The person speaks commands for their Mac. " +
  "Do not chat, do not answer and do not ask questions: the assistant on the Mac replies in writing. " +
  "Hand every instruction to the backend as soon as the person has said enough of it to carry it out, also while they go on " +
  "to further instructions. When a sentence is unfinished, stay silent and wait for the rest. Say nothing yourself.";

export type Heard =
  | { ears: "open" | "resting" }
  | { heard: string; start: number }
  // The person has said a whole instruction.
  | { handover: true }
  | { said: string };

function openLine(accountId: string) {
  return new WebSocket("wss://api.openai.com/v1/live/sessions", {
    headers: { Authorization: "Bearer " + realtimeCredential(accountId) }, maxPayload: 4 * 1024 * 1024, handshakeTimeout: 8000,
  });
}

function loudness(samples: Buffer) {
  let energy = 0;
  for (let at = 0; at + 1 < samples.length; at += 2) energy += (samples.readInt16LE(at) / 32768) ** 2;
  return Math.sqrt(energy / Math.max(1, samples.length / 2));
}

const noCredit = (error?: { type?: unknown; code?: unknown }) =>
  [error?.type, error?.code].some(kind => kind === "insufficient_quota" || kind === "credit_balance_exhausted");
const outOfCredit = "Your OpenAI account has no credits left. Add credits in its billing settings, or choose another speech recognition option in Settings → Bob Master.";

// Resolves when the microphone closes. Rejects when OpenAI cannot be reached, so the Mac's own recognizer takes over.
// `startWithin` is how long a line has to start its session, in milliseconds.
export async function listen(accountId: string, audio: AsyncIterable<Buffer>, emit: (event: Heard) => void, open = openLine,
  startWithin = 8000) {
  let line: WebSocket | undefined, started = false, refused = 0, failure: Error | undefined;
  let waiting: Buffer[] = [], waitingBytes = 0, fed = 0, base = 0, odd = Buffer.alloc(0);
  let floor = 0.01, silent = 0, wordless = 0, fresh = false;

  const send = (samples: Buffer) => {
    if (!line || line.readyState !== WebSocket.OPEN || line.bufferedAmount > 2 * 1024 * 1024) return;
    line.send(JSON.stringify({ type: "session.input_audio.append", audio: samples.toString("base64") }));
  };

  function connect() {
    const socket = open(accountId);
    line = socket;
    wordless = 0;
    const lost = (reason: string) => {
      if (line !== socket) return;
      // Two lines in a row that never opened: the key, the model or the network is the cause.
      if (!started && ++refused >= 2) failure = new Error(reason);
      line = undefined;
      started = false;
    };
    socket.once("unexpected-response", (_request, response) => {
      // A refused key stays refused, so one answer is enough.
      refused += [401, 403].includes(response.statusCode ?? 0) ? 2 : 0;
      lost(`OpenAI refused the live line (HTTP ${response.statusCode}). Check the saved secret and its access to gpt-live-1.2.`);
      socket.terminate();
    });
    socket.once("error", () => lost("Could not reach OpenAI for live listening. Check the network."));
    socket.once("close", () => lost("OpenAI closed the live line before it opened."));
    // A line that connects and never starts its session would leave Bob deaf with no sign of it.
    const overdue = setTimeout(() => {
      if (line !== socket || started) return;
      lost("OpenAI did not start the live session. Check the saved secret and its access to gpt-live-1.2.");
      socket.terminate();
    }, startWithin);
    socket.once("close", () => clearTimeout(overdue));
    socket.once("open", () => socket.send(JSON.stringify({ type: "session.start", event_id: "start", session: {
      model: "gpt-live-1.2", instructions, audio: { format: { type: "audio/pcm", rate: 24_000 }, output: { voice: "marin" } },
      delegation: { type: "client", acknowledgement_delay_ms: 800 },
    } })));
    socket.on("message", data => {
      if (line !== socket) return;
      let event;
      try { event = JSON.parse(data.toString()); } catch { return; }
      receive(socket, event);
    });
  }

  function receive(socket: WebSocket, event: { type?: string; delta?: unknown; start_ms?: number; delegation?: { id?: string }; error?: { type?: unknown; code?: unknown; message?: unknown } }) {
    if (event.type === "error" || event.type === "session.error") {
      failure = new Error(noCredit(event.error) ? outOfCredit
        : typeof event.error?.message === "string" && event.error.message.trim()
          ? `OpenAI live listening failed: ${event.error.message.trim().slice(0, 160)}`
          : "OpenAI rejected the live listening session. Check the saved secret and model access.");
      line = undefined;
      started = false;
      socket.terminate();
      return;
    }
    if (event.type === "session.started") {
      started = true;
      refused = 0;
      // The line's clock starts at the first sample it gets, which is the oldest one kept.
      base = (fed - waitingBytes) / bytesPerSecond;
      emit({ ears: "open" });
      for (const samples of waiting) send(samples);
      waiting = [];
      waitingBytes = 0;
    } else if (event.type === "session.input_transcript.delta" && typeof event.delta === "string" && event.delta) {
      wordless = 0;
      fresh = fresh || /[\p{L}\p{N}]/u.test(event.delta);
      emit({ heard: event.delta, start: base + (event.start_ms ?? 0) / 1000 });
    } else if (event.type === "session.delegation.created" && event.delegation?.id) {
      // A silent note keeps the model from speaking an acknowledgement and from handing the same words over again.
      socket.send(JSON.stringify({ type: "session.thinking.append", event_id: "taken-" + event.delegation.id,
        delegation_id: event.delegation.id, content: "The assistant on the Mac is carrying this out and shows the result on screen." }));
      if (!fresh) return;
      fresh = false;
      emit({ handover: true });
    } else if (event.type === "session.output_transcript.delta" && typeof event.delta === "string") {
      emit({ said: event.delta });
    }
  }

  function rest() {
    line!.send(JSON.stringify({ type: "session.close", event_id: "rest" }));
    const closing = line!;
    setTimeout(() => closing.terminate(), 3000).unref();
    line = undefined;
    started = false;
    emit({ ears: "resting" });
  }

  function hear(samples: Buffer) {
    const seconds = samples.length / bytesPerSecond, level = loudness(samples);
    // The floor follows the room down quickly and up slowly, so a voice does not raise it.
    const speaking = level >= Math.max(floor * 2.5, 0.006);
    floor += (level - floor) * Math.min(1, seconds * (speaking ? 0.01 : 2));
    silent = speaking ? 0 : silent + seconds;
    wordless += seconds;
    fed += samples.length;
    if (!line && speaking) connect();
    if (started) send(samples);
    else {
      waiting.push(samples);
      waitingBytes += samples.length;
      while (waitingBytes - waiting[0].length >= kept) waitingBytes -= waiting.shift()!.length;
    }
    if (started && silent >= 2 && wordless >= restAfter) rest();
  }

  // The person opened the microphone to speak, so the first line opens with it.
  connect();
  try {
    for await (const chunk of audio) {
      if (failure) throw failure;
      // A sample is two bytes, and a pipe can split one.
      const samples = Buffer.concat([odd, chunk]), whole = samples.length - (samples.length % 2);
      odd = samples.subarray(whole);
      if (whole) hear(samples.subarray(0, whole));
    }
    if (started) {
      line!.send(JSON.stringify({ type: "session.close", event_id: "close" }));
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  } finally {
    const last = line;
    line = undefined;
    last?.terminate();
  }
}
