import { z } from "zod";
import {
  ASSESSMENT_EXAMPLE_FLOWS, ASSESSMENT_PERSONAS, assessmentFiles, assessmentPrompt, assessmentSchema, isGitFolder, readAssessment,
  recommendedAssessment, saveAssessment, saveTranscript, type Assessment,
} from "../../aidlc/assessment.js";
import { hasProjectAidlcConfig } from "../../aidlc/repo-files.js";
import { getProject } from "../../store.js";
import type { ProjectRecord } from "../../types.js";
import { liveQuestions, readAssessmentIntake } from "../aidlc-assessment.js";
import { readerModelSchema } from "../aidlc-intake.js";
import { sendError } from "../http-auth.js";
import { assertProjectEditable } from "../projects.js";
import { broadcastToProject, projectAudience } from "../realtime.js";
import { canSeparateSpeakers, isBrowserRecording, transcribeAudio, transcribeSpeakers, transcriptionEngine, transcriptionUnavailable } from "../speech-to-text.js";
import { app } from "../state.js";
import { mayConfigure } from "./aidlc.js";
import type { Request, Response } from "express";

/** One spoken piece, and a whole meeting: the request body takes about 56 MB. */
const PIECE_BYTES = 10 * 1024 * 1024, MEETING_BYTES = 40 * 1024 * 1024;

const recording = (max: number) => z.object({
  audio: z.string().min(1).max(Math.ceil(max / 3) * 4).regex(/^[A-Za-z0-9+/]*={0,2}$/),
  mimeType: z.string().min(1).max(100),
}).strict();

const intakeSchema = z.object({ text: z.string().trim().min(1).max(20_000), current: assessmentSchema, model: readerModelSchema.optional() }).strict();
const launchSchema = z.object({
  present: z.array(z.object({ id: z.string().max(40), name: z.string().trim().max(80).default("") }).strict()).max(20).default([]),
  flows: z.array(z.string().max(40)).max(60).default([]),
  notes: z.string().trim().max(4_000).default(""),
}).strict();
const questionsSchema = z.object({ transcript: z.string().min(1).max(400_000), asked: z.array(z.string().max(800)).max(200).default([]) }).strict();
const transcriptSchema = z.object({ text: z.string().trim().min(1).max(400_000) }).strict();

/** Runs a handler for an existing project; a refused body or a model's unusable answer is said, not thrown. */
function route(handle: (project: ProjectRecord, request: Request, response: Response) => Promise<void>) {
  return async (request: Request, response: Response, next: (error: unknown) => void) => {
    try {
      const project = await getProject(String(request.params.projectId));
      if (!project) { sendError(response, 404, "Project not found"); return; }
      await handle(project, request, response);
    } catch (error) {
      if (error instanceof z.ZodError) { sendError(response, 400, error.issues[0].message); return; }
      next(error);
    }
  };
}

async function saved(project: ProjectRecord, response: Response): Promise<Assessment | null> {
  const assessment = await readAssessment(project.path);
  if (!assessment) sendError(response, 404, "This project is not set up as an assessment");
  return assessment;
}

app.get("/api/projects/:projectId/assessment", route(async (project, _request, response) => {
  const config = await readAssessment(project.path);
  response.json({
    enabled: Boolean(config),
    softwareSetUp: hasProjectAidlcConfig(project.path),
    config: config ?? recommendedAssessment(),
    personas: ASSESSMENT_PERSONAS,
    exampleFlows: ASSESSMENT_EXAMPLE_FLOWS,
    git: await isGitFolder(project.path),
    separatesSpeakers: canSeparateSpeakers(project.id),
  });
}));

app.put("/api/projects/:projectId/assessment", route(async (project, request, response) => {
  if (!await mayConfigure(project, request, response)) return;
  const config = assessmentSchema.parse(request.body);
  if (hasProjectAidlcConfig(project.path)) { sendError(response, 409, "This project is set up to build software. Set up the assessment in another project"); return; }
  const result = await saveAssessment(project.path, config);
  broadcastToProject(project.id, { type: "aidlcChanged", projectId: project.id });
  (await projectAudience(project.id))({ type: "projectsChanged" });
  response.json({ enabled: true, config, files: assessmentFiles(config).map((file) => file.path), commitSha: result.commitSha });
}));

/** The latest reading per project: a model can take longer than a relay keeps a request open. */
const readings = new Map<string, object>();

app.post("/api/projects/:projectId/assessment/intake", route(async (project, request, response) => {
  if (!await mayConfigure(project, request, response)) return;
  const { text, current, model } = intakeSchema.parse(request.body);
  const working = { working: true };
  readings.set(project.id, working);
  const finish = (state: object) => { if (readings.get(project.id) === working) readings.set(project.id, state); };
  readAssessmentIntake(project, text, current, model).then((answers) => finish({ answers })).catch((error) => {
    console.warn("The assessment could not read the intake", error instanceof Error ? error.message : error);
    const unusable = error instanceof SyntaxError || error instanceof z.ZodError;
    finish({ error: unusable ? "The model's answer could not be used. Try again." : `The model could not read it: ${error instanceof Error ? error.message : "unknown error"}. Pick another model and read again.` });
  });
  response.status(202).json(working);
}));

app.get("/api/projects/:projectId/assessment/intake", route(async (project, request, response) => {
  if (!await mayConfigure(project, request, response)) return;
  response.json(readings.get(project.id) ?? { working: false });
}));

app.post("/api/projects/:projectId/assessment/launch-prompt", route(async (project, request, response) => {
  const assessment = await saved(project, response);
  if (assessment) response.json({ prompt: assessmentPrompt(assessment, launchSchema.parse(request.body)) });
}));

// --- Listening to the room. Always the person's choice, one recording at a time. ---

function audioOf(body: { audio: string; mimeType: string }, response: Response): { type: string; audio: Buffer } | null {
  const type = body.mimeType.split(";")[0].trim().toLowerCase(), audio = Buffer.from(body.audio, "base64");
  if (isBrowserRecording(type, audio)) return { type, audio };
  sendError(response, 415, "The recording is not audio Joint Bob takes");
  return null;
}

app.post("/api/projects/:projectId/assessment/listen", route(async (project, request, response) => {
  await assertProjectEditable(project);
  const piece = audioOf(recording(PIECE_BYTES).parse(request.body), response);
  if (!piece) return;
  let text: string | null;
  try { text = await transcribeAudio(project.id, piece.audio, `meeting.${piece.type.split("/")[1]}`, piece.type); }
  catch (error) { sendError(response, 502, `The recording could not be made out: ${error instanceof Error ? error.message : String(error)}`); return; }
  if (text === null) { sendError(response, 409, transcriptionUnavailable(project.id)); return; }
  response.json({ text: text.trim() });
}));

/** Whether listening can start: said before the microphone opens, not after a minute of talking. */
app.get("/api/projects/:projectId/assessment/listen", route(async (project, _request, response) => {
  response.json({ unavailable: transcriptionEngine(project.id) ? null : transcriptionUnavailable(project.id), separatesSpeakers: canSeparateSpeakers(project.id) });
}));

app.post("/api/projects/:projectId/assessment/speakers", route(async (project, request, response) => {
  await assertProjectEditable(project);
  const whole = audioOf(recording(MEETING_BYTES).parse(request.body), response);
  if (!whole) return;
  let turns;
  try { turns = await transcribeSpeakers(project.id, whole.audio, `meeting.${whole.type.split("/")[1]}`, whole.type); }
  catch (error) { sendError(response, 502, error instanceof Error ? error.message : String(error)); return; }
  if (!turns) { sendError(response, 409, "Separating voices needs an ElevenLabs key attached to the project"); return; }
  response.json({ turns });
}));

app.post("/api/projects/:projectId/assessment/questions", route(async (project, request, response) => {
  await assertProjectEditable(project);
  const { transcript, asked } = questionsSchema.parse(request.body);
  const assessment = await saved(project, response);
  if (!assessment) return;
  try { response.json({ questions: await liveQuestions(project, assessment, transcript, asked) }); }
  catch (error) { sendError(response, 502, `No questions could be offered: ${error instanceof Error ? error.message : String(error)}`); }
}));

app.post("/api/projects/:projectId/assessment/transcript", route(async (project, request, response) => {
  await assertProjectEditable(project);
  const { text } = transcriptSchema.parse(request.body);
  if (!await saved(project, response)) return;
  response.json({ path: await saveTranscript(project.path, text) });
}));
