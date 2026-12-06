import { z } from "zod";
import { save, settingsDatabase, value } from "./settings-store.js";

// How this machine listens to recordings and speaks replies: in the app's chats, a team's chat and Telegram.
// Every engine but the local one uses the key of the project it works for.

const SETTINGS_KEY = "voice";

export const LISTEN_ENGINES = ["auto", "local", "openai", "elevenlabs"] as const;
export const REPLY_ENGINES = ["auto", "kokoro", "openai", "elevenlabs"] as const;
export const OPENAI_LISTEN_MODELS = ["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"] as const;
export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"] as const;
/** The languages recordings are expected in; auto lets the engine tell. */
export const VOICE_LANGUAGES = ["auto", "en", "he"] as const;

export const voiceSettingsSchema = z.object({
  /** auto: this computer's Whisper when installed, then OpenAI, then ElevenLabs, by the keys the project has. */
  listen: z.enum(LISTEN_ENGINES),
  openaiListenModel: z.enum(OPENAI_LISTEN_MODELS),
  language: z.enum(VOICE_LANGUAGES),
  /** auto: this computer's Kokoro for English, then OpenAI, then ElevenLabs. */
  reply: z.enum(REPLY_ENGINES),
  openaiVoice: z.enum(OPENAI_VOICES),
}).strict();
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
export type ListenEngine = Exclude<VoiceSettings["listen"], "auto">;
export type ReplyEngine = Exclude<VoiceSettings["reply"], "auto">;

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { listen: "auto", openaiListenModel: "gpt-4o-transcribe", language: "auto", reply: "auto", openaiVoice: "coral" };

export function getVoiceSettings(): VoiceSettings {
  const stored = value(SETTINGS_KEY);
  if (!stored) return { ...DEFAULT_VOICE_SETTINGS };
  const parsed = voiceSettingsSchema.safeParse(JSON.parse(stored));
  return parsed.success ? parsed.data : { ...DEFAULT_VOICE_SETTINGS };
}

export function updateVoiceSettings(input: unknown): VoiceSettings {
  const settings = voiceSettingsSchema.parse(input);
  save(settingsDatabase(), SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}
