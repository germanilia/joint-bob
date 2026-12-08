import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type WebSocket from "ws";
import { confinedToRuntime, currentRuntime } from "../account-runtime.js";
import { getClusterNode } from "../cluster.js";
import { getConversationOwnership, type ConversationEngine } from "../conversation-ownership.js";
import { privateConversationVisible } from "../conversation-privacy.js";
import { getHarness, refreshHarnessSessions } from "../harnesses.js";
import { HarnessDeleteMessageError, type HarnessMessageFallbackMatch } from "../harnesses/delete-message.js";
import { withProjectRuntime } from "../project-runtime.js";
import type { ProjectRecord } from "../types.js";
import { disposeHarnessSession, findHarnessSession, harnessSessionBusy } from "./harness-sessions.js";
import { assertProjectEditable } from "./projects.js";
import { broadcastToProject, send } from "./realtime.js";
import { listProjectSessionsWithReviewState, requireLocalConversationOwner } from "./sessions-helpers.js";

export { HarnessDeleteMessageError as ConversationDeleteMessageError } from "../harnesses/delete-message.js";

export interface DeleteConversationMessageInput {
  engine: ConversationEngine;
  sessionId: string;
  messageId?: string;
  segmentIndex?: number;
  match?: HarnessMessageFallbackMatch;
}

function isWithin(filePath: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(filePath));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function deleteLocalConversationMessage(
  project: ProjectRecord,
  input: DeleteConversationMessageInput,
  viewer = { userId: "", username: "" },
): Promise<{ removedCount: number }> {
  return withProjectRuntime(project.id, () => deleteMessageInRuntime(project, input, viewer));
}

async function deleteMessageInRuntime(
  project: ProjectRecord,
  input: DeleteConversationMessageInput,
  viewer: { userId: string; username: string },
): Promise<{ removedCount: number }> {
  await assertProjectEditable(project);
  const local = await getClusterNode();
  const sessions = await listProjectSessionsWithReviewState(project, viewer.userId, viewer.username).catch((error) => {
    if (error instanceof SyntaxError) throw new HarnessDeleteMessageError(409, "Conversation transcript is incomplete or invalid");
    throw error;
  });
  const source = sessions.find((session) =>
    (session.harnessId === input.engine && session.id === input.sessionId)
    || session.segments?.some((segment) => segment.engine === input.engine && segment.sessionId === input.sessionId),
  );
  if (!source || !privateConversationVisible(input.sessionId)) throw new HarnessDeleteMessageError(404, "Conversation not found");
  if (source.readOnly) throw new HarnessDeleteMessageError(409, "Conversation is read-only");
  await requireLocalConversationOwner(input.engine, input.sessionId);
  const ownership = await getConversationOwnership(input.engine, input.sessionId);
  if (ownership && (ownership.ownerNodeId !== local.id || ownership.status !== "owned")) {
    throw new HarnessDeleteMessageError(409, "Conversation owner changed; retry on its owner");
  }

  const segments = source.segments?.length
    ? source.segments
    : [{ engine: source.harnessId, sessionId: source.id, path: source.path, draft: source.draft }];

  const openSessions = segments
    .map((segment) => findHarnessSession(project.id, segment.engine, segment.sessionId))
    .filter((shared): shared is NonNullable<typeof shared> => Boolean(shared));
  if (openSessions.some((shared) => harnessSessionBusy(shared))) {
    throw new HarnessDeleteMessageError(409, "Cannot delete a message while the conversation is running");
  }

  const target = input.segmentIndex !== undefined ? segments[input.segmentIndex] : segments.at(-1);
  if (!target || target.draft) throw new HarnessDeleteMessageError(404, "Message not found in conversation");

  const adapter = getHarness(target.engine);
  if (!adapter.deleteMessage) throw new HarnessDeleteMessageError(409, "This provider does not support deleting messages");
  const deleteFn = await adapter.deleteMessage();
  const targetLive = findHarnessSession(project.id, target.engine, target.sessionId)?.session;
  const result = deleteFn({
    sessionId: target.sessionId,
    sessionPath: target.path,
    messageId: input.messageId,
    match: input.match,
    live: targetLive,
  });

  const root = adapter.sync.transcriptRoot();
  if (!isWithin(result.file, root) || !confinedToRuntime(currentRuntime(), result.file)) {
    throw new HarnessDeleteMessageError(409, "Conversation transcript is outside the configured transcript root");
  }

  const temporary = `${result.file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, result.contents, { flag: "wx", mode: 0o600 });
    await rename(temporary, result.file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }

  const clients = new Set<WebSocket>();
  for (const shared of openSessions) {
    for (const client of shared.clients) clients.add(client);
    disposeHarnessSession(shared);
  }
  await refreshHarnessSessions(project.id, [result.file]);
  for (const client of clients) send(client, { type: "sessionFileChanged" });
  broadcastToProject(project.id, { type: "sessionsChanged" });
  return { removedCount: result.removedCount };
}
