import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";

// OpenAI listens and speaks when chosen in Settings → Voice; a Hebrew reply never goes to Kokoro.

const dataDir = await mkdtemp(path.join(os.tmpdir(), "joint-bob-voice-engines-"));
process.env.PI_WEB_DATA_DIR = dataDir;
const database = openNodeDatabase(path.join(dataDir, "node.db"));
database.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT); CREATE TABLE project_aliases (alias_id TEXT PRIMARY KEY, project_id TEXT);");
database.exec("INSERT INTO workspaces VALUES ('work'); INSERT INTO projects VALUES ('project-a', 'work');");
database.close();
const secrets = await import("../src/secrets.js");
const { replyEngine, speakReply } = await import("../src/server/story-voice.js");
const { transcribeWithOpenAI, transcriptionEngine, transcriptionUnavailable } = await import("../src/server/speech-to-text.js");
const { DEFAULT_VOICE_SETTINGS } = await import("../src/voice-settings.js");

test.after(() => rm(dataDir, { recursive: true, force: true }));

interface Call { url: string; init: RequestInit }
function fakeFetch(respond: (call: Call) => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  return { calls, fetch: (async (url: string, init: RequestInit) => { const call = { url: String(url), init }; calls.push(call); return respond(call); }) as typeof fetch };
}

test("without keys nothing listens or speaks, and the reason names the missing key", () => {
  assert.equal(transcriptionEngine("project-a", { ...DEFAULT_VOICE_SETTINGS, listen: "openai" }), null);
  assert.match(transcriptionUnavailable("project-a", { ...DEFAULT_VOICE_SETTINGS, listen: "openai" }), /no OpenAI key/);
  assert.equal(replyEngine("project-a", "hello", "auto"), null);
});

test("an attached OpenAI key transcribes with the chosen model and language and speaks Hebrew", async () => {
  const account = await secrets.saveSecretAccount({ label: "OpenAI", provider: "openai", variables: [{ name: "OPENAI_API_KEY", kind: "value", value: "fixture-openai-key" }] });
  await secrets.setScopeSecretAccounts("project", "project-a", [account.id]);
  assert.equal(transcriptionEngine("project-a", DEFAULT_VOICE_SETTINGS), "openai");
  assert.equal(transcriptionEngine("project-a", { ...DEFAULT_VOICE_SETTINGS, listen: "elevenlabs" }), null);

  const listen = fakeFetch(() => Response.json({ text: " שלום עולם " }));
  const text = await transcribeWithOpenAI("fixture-openai-key", Buffer.from("sound"), "voice.webm", "audio/webm", { openaiListenModel: "gpt-4o-mini-transcribe", language: "he" }, listen.fetch);
  assert.equal(text, "שלום עולם");
  assert.match(listen.calls[0].url, /\/v1\/audio\/transcriptions$/);
  assert.equal((listen.calls[0].init.headers as Record<string, string>).authorization, "Bearer fixture-openai-key");
  const form = listen.calls[0].init.body as FormData;
  assert.deepEqual([form.get("model"), form.get("language"), (form.get("file") as File).name], ["gpt-4o-mini-transcribe", "he", "voice.webm"]);
  const auto = fakeFetch(() => Response.json({ text: "hi" }));
  await transcribeWithOpenAI("fixture-openai-key", Buffer.from("sound"), "voice.webm", "audio/webm", { openaiListenModel: "whisper-1", language: "auto" }, auto.fetch);
  assert.equal((auto.calls[0].init.body as FormData).has("language"), false);
  const refused = fakeFetch(() => Response.json({ error: { message: "bad key" } }, { status: 401 }));
  await assert.rejects(transcribeWithOpenAI("k", Buffer.from("s"), "v.webm", "audio/webm", DEFAULT_VOICE_SETTINGS, refused.fetch), /OpenAI refused the audio \(401\): bad key/);

  // Kokoro is chosen but not installed here, and could not say Hebrew anyway: OpenAI speaks.
  assert.equal(replyEngine("project-a", "מה שלומך?", "kokoro"), "openai");
  const speak = fakeFetch(() => new Response(new Uint8Array([1, 2, 3])));
  const audio = await speakReply("project-a", "מה שלומך?", speak.fetch, undefined, { reply: "openai", openaiVoice: "nova" });
  assert.deepEqual([...audio!], [1, 2, 3]);
  assert.match(speak.calls[0].url, /\/v1\/audio\/speech$/);
  assert.deepEqual(JSON.parse(String(speak.calls[0].init.body)), { model: "gpt-4o-mini-tts", voice: "nova", input: "מה שלומך?", response_format: "mp3" });
});
