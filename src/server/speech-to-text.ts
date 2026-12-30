import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolveDataDirectory } from "../data-directory.js";
import { elevenLabsKey, openAiKey } from "../secrets.js";
import { getVoiceSettings, type ListenEngine, type VoiceSettings } from "../voice-settings.js";
import { elevenLabsApi, localVoiceLoaderFile, localVoiceStatus, openAiApi, startLocalVoiceInstall } from "./story-voice.js";

// Speech to text, by the engine chosen in Settings → Voice: Whisper on this machine, or the project's own OpenAI or
// ElevenLabs key. Automatic takes the first of those that is ready.

const ELEVEN_MODEL = "scribe_v2";
const SPEAKERS_TIMEOUT_MS = 10 * 60_000;
const ELEVEN_TIMEOUT_MS = 180_000;
/** Whisper takes about as long as the audio on four cores, and it reads at most 10 minutes. The first use also downloads the model. */
const LOCAL_TIMEOUT_MS = 20 * 60_000;
const LOCAL_WORKER = fileURLToPath(new URL("../../bin/joint-bob-transcribe.mjs", import.meta.url));

/** The recordings browsers make (MediaRecorder), each with the bytes it starts with. */
const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  'audio/webm': bytes => bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  'audio/ogg': bytes => bytes.toString('latin1', 0, 4) === 'OggS',
  'audio/mp4': bytes => bytes.toString('latin1', 4, 8) === 'ftyp',
  'audio/wav': bytes => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE',
  'audio/mpeg': bytes => bytes.toString('latin1', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0),
};
/** Whether the bytes are a recording of the given type, as browsers make them. */
export const isBrowserRecording = (type: string, bytes: Buffer): boolean => Boolean(SIGNATURES[type]?.(bytes));

export type TranscriptionEngine = ListenEngine;
const OPENAI_TIMEOUT_MS = 180_000;

const keyOf = (found: { key: string } | { conflict: number } | undefined): string | undefined => found && "key" in found ? found.key : undefined;

/** The engine that transcribes for this project now, or null when the chosen one (or, on automatic, every one) is not ready. */
export function transcriptionEngine(projectId: string, settings: VoiceSettings = getVoiceSettings()): TranscriptionEngine | null {
  const local = localVoiceStatus();
  const ready: Record<TranscriptionEngine, () => boolean> = {
    local: () => local.allowed && local.installed,
    openai: () => Boolean(keyOf(openAiKey(projectId))),
    elevenlabs: () => Boolean(keyOf(elevenLabsKey(projectId))),
  };
  const order: TranscriptionEngine[] = settings.listen === "auto" ? ["local", "openai", "elevenlabs"] : [settings.listen];
  return order.find(engine => ready[engine]()) ?? null;
}

/** Why nothing transcribes for this project, said so the person knows what to change. */
export function transcriptionUnavailable(projectId: string, settings: VoiceSettings = getVoiceSettings()): string {
  const local = localVoiceStatus();
  if (settings.listen === "local") {
    if (!local.allowed) return `This computer cannot run Whisper: ${local.reason} Choose OpenAI in Settings → Voice.`;
    return local.installError ? `Installing Whisper failed: ${local.installError} Try again in Settings → Voice.` : "Whisper is being installed on this computer. Try again in a few minutes.";
  }
  if (settings.listen === "openai") return "This project has no OpenAI key. Add a secret account of type OpenAI (Settings → Secrets) and attach it to the project.";
  if (settings.listen === "elevenlabs") return "This project has no ElevenLabs key. Add a secret account of type ElevenLabs (Settings → Secrets) and attach it to the project.";
  return "Nothing here can transcribe speech. Choose an engine in Settings → Voice: Whisper on this computer, or attach an OpenAI or ElevenLabs key to the project.";
}

export async function transcribeWithOpenAI(apiKey: string, audio: Buffer, name: string, mimeType: string, settings: Pick<VoiceSettings, "openaiListenModel" | "language">, fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append("model", settings.openaiListenModel);
  if (settings.language !== "auto") form.append("language", settings.language);
  form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), name);
  const response = await fetchImpl(`${openAiApi()}/v1/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS) });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(`OpenAI refused the audio (${response.status}): ${body?.error?.message ?? response.statusText}`);
  }
  const { text } = await response.json() as { text?: unknown };
  if (typeof text !== "string") throw new Error("OpenAI returned no transcript");
  return text.trim();
}

export async function transcribeWithElevenLabs(apiKey: string, audio: Buffer, name: string, mimeType: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append("model_id", ELEVEN_MODEL);
  form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), name);
  const response = await fetchImpl(`${elevenLabsApi()}/v1/speech-to-text`, { method: "POST", headers: { "xi-api-key": apiKey }, body: form, signal: AbortSignal.timeout(ELEVEN_TIMEOUT_MS) });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: { message?: string } | string } | null;
    throw new Error(`ElevenLabs refused the audio (${response.status}): ${typeof body?.detail === "string" ? body.detail : body?.detail?.message ?? response.statusText}`);
  }
  const { text } = await response.json() as { text?: unknown };
  if (typeof text !== "string") throw new Error("ElevenLabs returned no transcript");
  return text.trim();
}

/** Whisper stays loaded this long after a recording, so a spoken conversation does not load it again for every sentence. */
const LOCAL_KEPT_MS = 2 * 60_000;
let worker: { child: ChildProcessWithoutNullStreams; lines: Interface; lastError: string; idle?: NodeJS.Timeout } | undefined;

function localWorker(): NonNullable<typeof worker> {
  if (worker) return worker;
  const child = spawn(process.execPath, [LOCAL_WORKER, localVoiceLoaderFile(), path.join(resolveDataDirectory(), "whisper-models")]);
  const started = { child, lines: createInterface({ input: child.stdout }), lastError: "" };
  child.stderr.on("data", (chunk) => { started.lastError = String(chunk).trim().split("\n").at(-1) || started.lastError; });
  // A write to one that just ended fails here; the recording's own promise says so.
  child.stdin.on("error", () => undefined);
  child.once("close", () => { if (worker?.child === child) worker = undefined; });
  worker = started;
  return started;
}

/** Ended with a kill: on a Mac the speech runtime aborts when it exits by itself. */
function endLocalWorker(): void {
  worker?.child.kill("SIGKILL");
  worker = undefined;
}
process.once("exit", endLocalWorker);

function runLocalWorker(file: string, language: VoiceSettings["language"]): Promise<string> {
  const current = localWorker();
  clearTimeout(current.idle);
  return new Promise<string>((resolve, reject) => {
    const settle = () => { clearTimeout(limit); current.lines.off("line", answered); current.child.off("close", closed); };
    const closed = () => { settle(); reject(new Error(`Whisper stopped: ${current.lastError || "it ended early"}`)); };
    const answered = (line: string) => {
      settle();
      current.idle = setTimeout(endLocalWorker, LOCAL_KEPT_MS);
      current.idle.unref();
      const answer = JSON.parse(line) as { text: string; cut: boolean } | { error: string };
      if ("error" in answer) { reject(new Error(answer.error)); return; }
      resolve(`${answer.text.trim()}${answer.cut ? "\n[Only the first 10 minutes were transcribed.]" : ""}`);
    };
    const limit = setTimeout(endLocalWorker, LOCAL_TIMEOUT_MS);
    current.lines.once("line", answered);
    current.child.once("close", closed);
    current.child.stdin.write(`${JSON.stringify({ file, language })}\n`);
  });
}

// One at a time: each run uses every core, and running them together would only slow them all down.
let queue: Promise<unknown> = Promise.resolve();

async function transcribeLocally(audio: Buffer, language: VoiceSettings["language"]): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "joint-bob-voice-"));
  try {
    const file = path.join(folder, "audio");
    await writeFile(file, audio, { mode: 0o600 });
    const words = queue.then(() => runLocalWorker(file, language));
    queue = words.catch(() => undefined);
    return await words;
  } finally { await rm(folder, { recursive: true, force: true }); }
}

/** The words in some audio, or null when nothing here can transcribe it. Empty when it holds no speech. */
export async function transcribeAudio(projectId: string, audio: Buffer, name: string, mimeType: string): Promise<string | null> {
  const settings = getVoiceSettings(), engine = transcriptionEngine(projectId, settings);
  if (engine === "local") return transcribeLocally(audio, settings.language);
  if (engine === "openai") return transcribeWithOpenAI(keyOf(openAiKey(projectId))!, audio, name, mimeType, settings);
  if (engine === "elevenlabs") return transcribeWithElevenLabs(keyOf(elevenLabsKey(projectId))!, audio, name, mimeType);
  // Whisper chosen but not here yet: it is installed now, so the next recording can use it.
  if (settings.listen === "local") startLocalVoiceInstall().catch(() => undefined);
  return null;
}

/** A whole meeting as turns, each with the voice that spoke it, or null without the project's ElevenLabs key. */
export async function transcribeSpeakers(projectId: string, audio: Buffer, name: string, mimeType: string, fetchImpl: typeof fetch = fetch): Promise<Array<{ speaker: string; text: string }> | null> {
  const apiKey = keyOf(elevenLabsKey(projectId));
  if (!apiKey) return null;
  const form = new FormData();
  form.append("model_id", ELEVEN_MODEL);
  form.append("diarize", "true");
  form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), name);
  const response = await fetchImpl(`${elevenLabsApi()}/v1/speech-to-text`, { method: "POST", headers: { "xi-api-key": apiKey }, body: form, signal: AbortSignal.timeout(SPEAKERS_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`ElevenLabs refused the recording (${response.status})`);
  const { words } = await response.json() as { words: Array<{ text: string; type: string; speaker_id?: string | null }> };
  const turns: Array<{ speaker: string; text: string }> = [];
  for (const word of words) {
    if (word.type === "audio_event") continue;
    const speaker = word.speaker_id ?? turns.at(-1)?.speaker ?? "speaker_0";
    if (turns.at(-1)?.speaker === speaker) turns.at(-1)!.text += word.text;
    else turns.push({ speaker, text: word.text });
  }
  return turns.map((turn) => ({ speaker: turn.speaker, text: turn.text.trim() })).filter((turn) => turn.text);
}

export const canSeparateSpeakers = (projectId: string): boolean => Boolean(keyOf(elevenLabsKey(projectId)));
