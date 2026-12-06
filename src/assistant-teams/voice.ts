import { createHash } from 'node:crypto';
import { getStorySettings, KOKORO_VOICES, type StorySettings } from '../story-settings.js';
import { isBrowserRecording, transcribeAudio, transcriptionUnavailable } from '../server/speech-to-text.js';
import { getVoiceSettings, type VoiceSettings } from '../voice-settings.js';
import { speakReply, speechParts } from '../server/story-voice.js';
import { telegramSpoken } from '../webhook-telegram.js';
import { requireTeamExecution, type TeamMember } from './access.js';
import { getTeamRequestView, startTeamRequest, type TeamRequestView } from './assignments.js';
import { getTeam, TeamError, type TeamRole } from './store.js';

// A request spoken in a team's chat in the app, and its answer read back. Both happen on the team's own machine, where its
// project's voice engines are: Whisper or the project's ElevenLabs key to listen, the team's chosen voice to speak.

export const TEAM_VOICE_MAX_BYTES = 10 * 1024 * 1024;
/** A long answer is read up to here; the whole of it stays in the chat as text. */
const SPOKEN_CHARS = 6_000;
/** Each part is one call to the voice engine, short enough for ElevenLabs to take in one request. */
const PART_CHARS = 2_000;
const NO_SPEAKER = 'Nothing on the team machine can read the answer aloud. Choose a voice there in Settings → Voice: local voice, or an OpenAI or ElevenLabs key attached to the team project.';

export interface TeamVoiceInput { role: TeamRole | null; audio: Buffer; mimeType: string; requestId: string; subjectId: string | null }
export type Transcribe = (projectId: string, audio: Buffer, name: string, mimeType: string) => Promise<string | null>;
export type Speak = (projectId: string, text: string, settings: StorySettings, voice: Pick<VoiceSettings, 'reply' | 'openaiVoice'>) => Promise<Buffer | null>;

/** The recording's words become the person's message, marked as spoken. Checked and authorized before anything listens to it. */
export async function startTeamVoiceRequest(member: TeamMember, input: TeamVoiceInput, transcribe: Transcribe = transcribeAudio): Promise<TeamRequestView> {
  const type = input.mimeType.split(';')[0].trim().toLowerCase();
  if (input.audio.length > TEAM_VOICE_MAX_BYTES) throw new TeamError('The recording is larger than 10 MB', 413);
  if (!isBrowserRecording(type, input.audio)) throw new TeamError('The recording is not audio this chat takes', 415);
  await requireTeamExecution(member.teamId, member.accountId);
  const team = await getTeam(member.teamId);
  let words: string | null;
  try { words = await transcribe(team.projectId, input.audio, `voice.${type.split('/')[1]}`, type); }
  catch (error) { throw new TeamError(`The recording could not be transcribed: ${error instanceof Error ? error.message : String(error)}`, 502); }
  if (words === null) throw new TeamError(transcriptionUnavailable(team.projectId), 409);
  if (!words.trim()) throw new TeamError('No words were heard in the recording', 422);
  return startTeamRequest(member, input.role, words.trim().slice(0, 20_000), input.requestId, input.subjectId, true);
}

const speakWithTeamVoice: Speak = (projectId, text, settings, voice) => speakReply(projectId, text, fetch, settings, voice);
/** Answers already spoken, so playing one again or opening the chat elsewhere does not make it again. The newest few are kept. */
const spoken = new Map<string, Promise<Buffer | null>>();
const KEPT_ANSWERS = 20;

/** The spoken answer to a request that was spoken. Typed requests are answered in text only. */
export async function teamReplySpeech(member: TeamMember, requestId: string, speak: Speak = speakWithTeamVoice): Promise<Buffer> {
  const view = await getTeamRequestView(member.teamId, requestId);
  if (!view) throw new TeamError('Unknown team request', 404);
  if (!view.voice) throw new TeamError('This request was typed, so its answer is not spoken', 409);
  const answer = view.assignments.find(part => !part.delegated && part.result)?.result;
  if (!answer) throw new TeamError('The answer has not arrived yet', 409);
  const key = createHash('sha256').update(JSON.stringify([member.teamId, requestId, answer])).digest('hex');
  let audio = spoken.get(key);
  if (!audio) {
    audio = speakAnswer(member.teamId, answer, speak);
    spoken.set(key, audio);
    audio.catch(() => spoken.delete(key));
    if (spoken.size > KEPT_ANSWERS) spoken.delete(spoken.keys().next().value!);
  }
  const bytes = await audio;
  if (!bytes) throw new TeamError(NO_SPEAKER, 409);
  return bytes;
}

/** The answer as plain spoken sentences, in parts, in the team's own voice; null when no engine can say it. */
async function speakAnswer(teamId: string, answer: string, speak: Speak): Promise<Buffer | null> {
  const team = await getTeam(teamId), story = getStorySettings();
  const kokoroVoice = KOKORO_VOICES.find(voice => voice === team.settings.kokoroVoice);
  const settings = { ...story, hostVoice: kokoroVoice ?? story.hostVoice };
  // The team's own engine and OpenAI voice when it chose them; this machine's Settings → Voice otherwise.
  const node = getVoiceSettings();
  const voice = { reply: team.settings.voiceProvider ?? node.reply, openaiVoice: team.settings.openaiVoice ?? node.openaiVoice };
  const parts = speechParts(telegramSpoken(answer).speech.slice(0, SPOKEN_CHARS), PART_CHARS);
  if (!parts.length) throw new TeamError('This answer has nothing that can be read aloud', 409);
  const audio: Buffer[] = [];
  for (const part of parts) {
    const bytes = await speak(team.projectId, part, settings, voice);
    if (!bytes) return null;
    audio.push(bytes);
  }
  return Buffer.concat(audio);
}
