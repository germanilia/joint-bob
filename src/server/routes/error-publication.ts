import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AuthSession } from "../../auth.js";
import { getClusterNode } from "../../cluster.js";
import { getConversationOwnership } from "../../conversation-ownership.js";
import { privateConversationVisible } from "../../conversation-privacy.js";
import { getConversationRecord } from "../../conversation-records.js";
import { ErrorPublicationError, getSystemError, listErrorDestinations, manualError, publishManualError, recentSystemErrors, removeErrorDestination, saveErrorDefaults, saveErrorDestination, type PublishableError } from "../../error-publication.js";
import { getProject, projectVisible } from "../../store.js";
import { listTurnFailures, turnFailureId } from "../../turn-failures.js";
import { isNodeAdmin, requireAdmin } from "../admin.js";
import { sendError } from "../http-auth.js";
import { listRuntimePeers, runtimeFetch } from "../runtime-peers.js";
import { registeredHarnessIdSchema } from "../schemas.js";
import { listReviewScopeSessions } from "../sessions-helpers.js";
import { app } from "../state.js";

const base = "/api/error-publication";
const failurePath = "/api/projects/:projectId/sessions/error-publication";
const peerPath = "/api/cluster/sessions/error-publication";
const id = z.string().uuid();
const failureSchema = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), engine: registeredHarnessIdSchema, sessionId: z.string().min(1).max(240) });
const inputSchema = failureSchema.extend({ destinationId: id.optional(), includeLink: z.boolean().optional() }).strict();
type Failure = z.infer<typeof failureSchema>;

app.get(`${base}/destinations`, (_request, response) => {
  const auth = response.locals.authSession as AuthSession | undefined;
  if (!auth) { sendError(response, 404, "Not found"); return; }
  response.json(listErrorDestinations(isNodeAdmin(auth)));
});
app.put(`${base}/destinations`, requireAdmin, (request, response) => {
  response.json(saveErrorDestination(request.body));
});
app.delete(`${base}/destinations/:id`, requireAdmin, (request, response) => {
  removeErrorDestination(id.parse(request.params.id));
  response.status(204).end();
});
app.put(`${base}/defaults`, requireAdmin, (request, response) => {
  response.json(saveErrorDefaults(request.body));
});
app.post(`${base}/destinations/:id/test`, requireAdmin, async (request, response) => {
  const report = manualError("system", randomUUID(), "This is a test from Joint Bob. No error occurred.", new Date().toISOString());
  response.json(await publishManualError(report, id.parse(request.params.id), true));
});
app.get(`${base}/system-errors`, requireAdmin, (_request, response) => {
  response.json({ errors: recentSystemErrors() });
});
app.post(`${base}/system-errors/:id/publish`, requireAdmin, async (request, response) => {
  const report = getSystemError(id.parse(request.params.id));
  if (!report) { sendError(response, 404, "System error not found"); return; }
  const { destinationId } = z.object({ destinationId: id }).strict().parse(request.body);
  response.json(await publishManualError(report, destinationId));
});

function localFailure(input: Failure): PublishableError | undefined {
  const { engine, sessionId, id } = input;
  const failure = listTurnFailures(engine, sessionId).find(item => turnFailureId(engine, sessionId, item) === id);
  return failure && manualError("conversation", id, failure.error, failure.failedAt, engine);
}

async function remoteFailure(projectId: string, input: Failure): Promise<PublishableError | undefined> {
  const owner = await getConversationOwnership(input.engine, input.sessionId);
  if (!owner) return undefined;
  const peer = (await listRuntimePeers(projectId)).find(candidate => candidate.id === owner.ownerNodeId);
  if (!peer) return undefined;
  const url = new URL(peerPath, peer.url);
  for (const [key, value] of Object.entries({ projectId, id: input.id, sessionId: input.sessionId, engine: input.engine })) url.searchParams.set(key, value);
  let reply: globalThis.Response;
  try { reply = await runtimeFetch(url, { signal: AbortSignal.timeout(8_000) }); }
  catch { throw new ErrorPublicationError("The conversation's machine did not answer. Try again when it is reachable.", 503); }
  if (!reply.ok) { await reply.body?.cancel(); return undefined; }
  const report = z.object({ id: failureSchema.shape.id, scope: z.literal("conversation"), cause: z.enum(["provider", "infrastructure", "application", "unknown"]),
    summary: z.string().max(600), at: z.string().datetime(), node: z.string().max(255), version: z.string().max(80), source: registeredHarnessIdSchema }).parse(await reply.json());
  return report.id === input.id ? report : undefined;
}

// The signed runtime guard checks project sharing and private-conversation travel before dispatch.
app.get(peerPath, async (request, response) => {
  if (!response.locals.machineAuth) { sendError(response, 404, "Not found"); return; }
  const { projectId, ...input } = failureSchema.extend({ projectId: z.string().min(1).max(240) }).strict().parse(request.query);
  const record = await getConversationRecord(projectId, input.engine, input.sessionId);
  const report = record && localFailure(input);
  if (!report) { sendError(response, 404, "Conversation error not found"); return; }
  response.json(report);
});

app.post(failurePath, async (request, response) => {
  const auth = response.locals.authSession as AuthSession | undefined;
  const input = inputSchema.parse(request.body);
  const project = auth && await getProject(request.params.projectId);
  if (!auth || !project || !await projectVisible(project.id) || !privateConversationVisible(input.sessionId)) {
    sendError(response, 404, "Conversation not found"); return;
  }
  const sessions = await listReviewScopeSessions(project, auth.userId, auth.accountId);
  const session = sessions.find(item => (item.id === input.sessionId && item.harnessId === input.engine) || item.segments?.some(segment => segment.sessionId === input.sessionId && segment.engine === input.engine));
  const record = session ? undefined : await getConversationRecord(project.id, input.engine, input.sessionId);
  const conversationId = session?.conversationId ?? record?.conversationId ?? session?.id;
  if (!conversationId || !privateConversationVisible(conversationId)) { sendError(response, 404, "Conversation not found"); return; }
  const report = localFailure(input) ?? await remoteFailure(project.id, input);
  if (!report) { sendError(response, 404, "This saved error is not available on this machine or its conversation owner."); return; }
  const node = await getClusterNode();
  const link = URL.parse("/", node.url);
  if (link && input.includeLink !== false) {
    link.searchParams.set("projectId", project.id);
    link.searchParams.set("sessionId", conversationId);
    report.link = link.toString();
  }
  if (input.destinationId) response.json(await publishManualError(report, input.destinationId));
  else response.json(report);
});

app.use((error: unknown, _request: import("express").Request, response: import("express").Response, next: import("express").NextFunction) => {
  if (error instanceof ErrorPublicationError) sendError(response, error.status, error.message);
  else next(error);
});
