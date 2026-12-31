import { z } from "zod";
import { AidlcProgressError, AIDLC_STAGE_STATUSES, readAidlcProgress, reportAidlcStage, setAidlcTrack } from "../../aidlc/progress.js";
import { getProject } from "../../store.js";
import { publishAidlcProgress } from "../aidlc-progress.js";
import { findConversationFolder } from "../harness-sessions.js";
import { sendError } from "../http-auth.js";
import { app } from "../state.js";

const reportSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("stage"), stage: z.string().min(1).max(60), status: z.enum(AIDLC_STAGE_STATUSES), note: z.string().trim().max(200).optional() }).strict(),
  z.object({ action: z.literal("track"), track: z.string().regex(/^[a-z_-]{1,40}$/), depth: z.enum(["minimal", "standard", "comprehensive"]).optional() }).strict(),
]);

app.post("/api/aidlc-progress/agent", async (request, response, next) => {
  try {
    const { projectId, conversationId } = response.locals.aidlcAgent as { projectId: string; conversationId: string };
    const report = reportSchema.parse(request.body);
    const project = await getProject(projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    // A worktree conversation has its own folder, which is where AWS's files and state are.
    const folder = findConversationFolder(projectId, conversationId) ?? project.path;
    if (report.action === "stage") reportAidlcStage(projectId, conversationId, folder, report.stage, report.status, report.note);
    if (report.action === "track") setAidlcTrack(projectId, conversationId, folder, report.track, report.depth);
    if (report.action !== "status") publishAidlcProgress(projectId, conversationId);
    const progress = readAidlcProgress(projectId, conversationId);
    response.json(progress
      ? { track: progress.track, depth: progress.depth, stages: progress.stages.filter((stage) => stage.inTrack).map(({ slug, name, phase, status }) => ({ slug, name, phase, status })) }
      : { track: null, stages: [] });
  } catch (error) {
    if (error instanceof AidlcProgressError) { sendError(response, 400, error.message); return; }
    next(error);
  }
});
