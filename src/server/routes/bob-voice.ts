import { z } from "zod";
import { bobSpokenText } from "../bob-speech.js";
import { sendError } from "../http-auth.js";
import { projectsWithSharedNames } from "../projects.js";
import { isBrowserRecording, transcribeAudio, transcriptionEngine, transcriptionUnavailable } from "../speech-to-text.js";
import { replyEngine, speakReply } from "../story-voice.js";
import { app } from "../state.js";

// Talking with Bob (public/app/bob-voice.js): what the person said as words, and Bob's answer as speech. The engines are the
// ones of Settings → Voice. A key belongs to a project, and Bob belongs to none, so the first project that has one is used.

const MAX_BYTES = 10 * 1024 * 1024;
const listenSchema = z.object({
  audio: z.string().min(1).max(Math.ceil(MAX_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  mimeType: z.string().min(1).max(100),
}).strict();

async function projectWith(engine: (projectId: string) => unknown): Promise<string> {
  const projects = await projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false });
  return projects.find((project) => engine(project.id))?.id ?? "";
}

app.post("/api/control-center/bob/listen", async (request, response, next) => {
  try {
    const parsed = listenSchema.safeParse(request.body);
    if (!parsed.success) { sendError(response, 400, "Invalid recording"); return; }
    const type = parsed.data.mimeType.split(";")[0].trim().toLowerCase(), audio = Buffer.from(parsed.data.audio, "base64");
    if (!isBrowserRecording(type, audio)) { sendError(response, 415, "The recording is not audio Bob takes"); return; }
    const projectId = await projectWith((id) => transcriptionEngine(id));
    let words: string | null;
    try { words = await transcribeAudio(projectId, audio, `voice.${type.split("/")[1]}`, type); }
    catch (error) { sendError(response, 502, `I could not make out the recording: ${error instanceof Error ? error.message : String(error)}`); return; }
    if (words === null) { sendError(response, 409, transcriptionUnavailable(projectId)); return; }
    response.json({ text: words.trim() });
  } catch (error) { next(error); }
});

app.post("/api/control-center/bob/speak", async (request, response, next) => {
  try {
    const parsed = z.object({ text: z.string().trim().min(1).max(2_000) }).strict().safeParse(request.body);
    if (!parsed.success) { sendError(response, 400, "Invalid text to say"); return; }
    const text = bobSpokenText(parsed.data.text);
    if (!text) { response.status(204).send(); return; }
    let audio: Buffer | null;
    try { audio = await speakReply(await projectWith((id) => replyEngine(id, text)), text); }
    catch (error) { sendError(response, 502, `I could not say that aloud: ${error instanceof Error ? error.message : String(error)}`); return; }
    // The page then speaks with the computer's own voice.
    if (!audio) { sendError(response, 409, "No voice is set up in Settings → Voice"); return; }
    response.type("audio/mpeg").send(audio);
  } catch (error) { next(error); }
});
