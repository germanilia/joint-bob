import type { NextFunction, Request, Response } from "express";
import { NotFoundError } from "../../not-found.js";
import { ProjectFolderError } from "../../project-runtime.js";
import { z } from "zod";
import { appVersion, readChangelog } from "../../changelog.js";
import { ProjectDirectoryImportError } from "../../project-directory-import.js";
import { RelayChannelError } from "../../relay/stream.js";
import { getClusterNode } from "../../cluster.js";
import { clusterV2Database } from "../../cluster-v2-store.js";
import { isActiveUpdateTwin } from "../../twin-updates.js";
import { isTrustedTwin } from "../../cluster-sharing-policy.js";
import { startHarnessUpdates } from "../../harness-updater.js";
import { answerAutomaticUpdatePrompt, automaticUpdatePrompt, checkForLatestRelease, installLocalRelease, latestFleetRun, ReleaseFeedError, releaseForVersion, selfUpdateSupported, setAutoUpdate, startFleetUpdate, UpdateRefusalError, updateInventoryView, updateStatusView } from "../../updater.js";
import { WorkspaceError } from "../../store.js";
import { TaskWorkspaceError } from "../../task-workspaces.js";
import { sendError } from "../http-auth.js";
import { ProjectLockedError } from "../projects.js";
import { ConversationTransferError } from "../sessions-helpers.js";
import { prepareForUpdate } from "../realtime.js";
import { app } from "../state.js";

app.get("/api/changelog", (_request, response) => {
  response.json({ version: appVersion(), entries: readChangelog() });
});

app.post("/api/update/prepare", (_request, response) => {
  sendError(response, 403, "Legacy update preparation is forbidden");
});

const emptyObjectSchema = z.object({}).strict();

app.post("/api/cluster/v2/update/prepare", async (request, response, next) => {
  try {
    const node = await getClusterNode();
    if (response.locals.machineProtocol !== 2 || response.locals.machineNodeId !== node.id) {
      sendError(response, 403, "Only this node may prepare itself for update");
      return;
    }
    emptyObjectSchema.parse(request.body);
    const recoveryCount = await prepareForUpdate();
    response.json({ ready: true, recoveryCount });
  } catch (error) {
    if (error instanceof UpdateRefusalError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

const updateStatusResponse = (response: Response): void => {
  response.json(updateStatusView());
};

app.get("/api/update/status", (_request, response) => {
  updateStatusResponse(response);
});

app.get("/api/update/prompt", (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json({ prompt: automaticUpdatePrompt() });
});

const updatePromptSchema = z.object({
  id: z.string().uuid(),
  postponeHours: z.union([z.literal(0), z.literal(1), z.literal(4), z.literal(24)]),
}).strict();

app.post("/api/update/prompt", (request, response, next) => {
  try {
    const { id, postponeHours } = updatePromptSchema.parse(request.body);
    answerAutomaticUpdatePrompt(id, postponeHours);
    response.json({ accepted: true });
  } catch (error) {
    if (error instanceof UpdateRefusalError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.post("/api/update/check", async (_request, response, next) => {
  try {
    await checkForLatestRelease(true);
    updateStatusResponse(response);
  } catch (error) { next(error); }
});

app.post("/api/update/harnesses", (_request, response) => {
  startHarnessUpdates();
  response.status(202).json(updateStatusView());
});

const updateSettingsSchema = z.object({ autoUpdate: z.boolean() }).strict();

app.put("/api/update/settings", (request, response, next) => {
  try {
    const payload = updateSettingsSchema.parse(request.body);
    if (!selfUpdateSupported()) { sendError(response, 409, "Self-update is only available on an installed node, not a development checkout"); return; }
    setAutoUpdate(payload.autoUpdate);
    updateStatusResponse(response);
  } catch (error) { next(error); }
});

const installSchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/).optional() }).strict();

app.post("/api/update/install", async (request, response, next) => {
  try {
    if (!selfUpdateSupported()) { sendError(response, 409, "Self-update is only available on an installed node, not a development checkout"); return; }
    const payload = installSchema.parse(request.body);
    const release = payload.version
      ? await releaseForVersion(payload.version)
      : (await checkForLatestRelease(false)).release;
    if (!release) { sendError(response, 502, "No release is available from the update feed"); return; }
    const job = installLocalRelease(release);
    response.status(202).json({ job, status: updateStatusView() });
  } catch (error) {
    if (error instanceof ReleaseFeedError) { sendError(response, 502, error.message); return; }
    if (error instanceof UpdateRefusalError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.post("/api/update/install-all", async (_request, response, next) => {
  try {
    const run = await startFleetUpdate();
    response.status(202).json(run);
  } catch (error) {
    if (error instanceof ReleaseFeedError) { sendError(response, 502, error.message); return; }
    if (error instanceof UpdateRefusalError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

app.get("/api/update/install-all", (_request, response) => {
  response.json(latestFleetRun());
});

/** A twin's view of this node for its Settings > Updates list. */
app.post("/api/cluster/v2/update/inventory", async (_request, response, next) => {
  try {
    const [node, database] = await Promise.all([getClusterNode(), clusterV2Database()]);
    if (response.locals.machineProtocol !== 2 || !isTrustedTwin(database, node.id, response.locals.machineNodeId as string)) {
      sendError(response, 403, "An active direct twin relationship is required");
      return;
    }
    response.json({ version: appVersion(), updates: updateInventoryView() });
  } catch (error) { next(error); }
});

const remoteInstallSchema = z.object({
  relationshipId: z.string().uuid(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
}).strict();

app.post("/api/cluster/v2/update/install", async (request, response, next) => {
  try {
    const payload = remoteInstallSchema.parse(request.body);
    const [node, database] = await Promise.all([getClusterNode(), clusterV2Database()]);
    const senderNodeId = response.locals.machineNodeId as string;
    if (response.locals.machineProtocol !== 2 || !isActiveUpdateTwin(database, node.id, senderNodeId, payload.relationshipId)) {
      sendError(response, 403, "An active direct twin relationship is required");
      return;
    }
    if (!selfUpdateSupported()) { sendError(response, 409, "Self-update is only available on an installed node, not a development checkout"); return; }
    const release = await releaseForVersion(payload.version);
    if (!isActiveUpdateTwin(database, node.id, senderNodeId, payload.relationshipId)) {
      sendError(response, 403, "An active direct twin relationship is required");
      return;
    }
    const job = installLocalRelease(release);
    response.status(202).json({ accepted: true, jobId: job.id, targetVersion: job.targetVersion });
  } catch (error) {
    if (error instanceof ReleaseFeedError) { sendError(response, 502, error.message); return; }
    if (error instanceof UpdateRefusalError) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

/** The application's final error handler; server.ts installs it once every route is registered. */
export function answerRouteError(error: unknown, request: Request, response: Response, _next: NextFunction): void {
  // body-parser's abort: the client went away mid-upload, so there is nobody to answer and nothing to fix.
  if ((error as { type?: unknown } | null)?.type === "request.aborted") {
    console.warn(`${request.method} ${request.path} aborted by the client`);
    return;
  }
  if (response.headersSent) {
    // The requester's relay channel closed mid-response: the relay form of a client disconnect,
    // which Express already ignores on TCP sockets. A cut-off transcript download resumes on the next pull.
    if (error instanceof RelayChannelError) console.warn(`${request.method} ${request.path} stopped: the requester's relay connection closed (${error.message})`);
    else console.error("%s %s failed after its response started", request.method, request.path, error);
    response.end();
    return;
  }
  // body-parser marks client mistakes (malformed JSON, oversized bodies) with their own 4xx status.
  const exposed = error as { status?: unknown; expose?: unknown; message?: unknown } | null;
  // Rejected changes are logged so a save that failed behind a dialog can be traced. Field
  // paths and Zod's messages carry no submitted values; polled reads are left out as noise.
  if (exposed?.expose === true && typeof exposed.status === "number" && exposed.status >= 400 && exposed.status < 500) {
    const message = typeof exposed.message === "string" ? exposed.message : "Bad request";
    if (request.method !== "GET") console.warn(`Rejected ${request.method} ${request.path} (${exposed.status}): ${message}`);
    sendError(response, exposed.status, message);
    return;
  }
  if (error instanceof z.ZodError) {
    if (request.method !== "GET") console.warn(`Rejected ${request.method} ${request.path} (400): ${error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")}`);
    sendError(response, 400, error.issues.map((issue) => issue.message).join(", "));
    return;
  }
  const message = error instanceof Error ? error.message : "Unexpected server error";
  if (error instanceof NotFoundError) { sendError(response, 404, message); return; }
  if (error instanceof ProjectFolderError) { sendError(response, error.statusCode, message); return; }
  if (error instanceof WorkspaceError) {
    sendError(response, 400, message);
    return;
  }
  const conflict = error instanceof ConversationTransferError || error instanceof TaskWorkspaceError || error instanceof ProjectDirectoryImportError || error instanceof ProjectLockedError;
  if (!conflict) console.error("Unhandled %s %s error", request.method, request.path, error);
  sendError(response, conflict ? 409 : 500, message);
}
