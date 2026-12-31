// Sends a conversation's AI-DLC progress to the pages that have it open, over the chat connection, so it also reaches a
// conversation running on another machine.
import type { WebSocket } from "ws";
import { readAidlcProgress, startAidlcProgress } from "../aidlc/progress.js";
import type { ChatMessage } from "../types.js";
import { harnessSessions, type SharedHarnessSession } from "./harness-sessions.js";
import { send } from "./realtime.js";

/** What each open conversation was last told, so a tool call that changed nothing says nothing. */
const told = new WeakMap<SharedHarnessSession, string>();

export function pushAidlcProgress(shared: SharedHarnessSession): void {
  const progress = readAidlcProgress(shared.projectId, shared.conversationId);
  if (!progress) return;
  const message = JSON.stringify(progress);
  if (told.get(shared) === message) return;
  told.set(shared, message);
  for (const client of shared.clients) send(client, { type: "aidlcProgress", progress });
}

export function publishAidlcProgress(projectId: string, conversationId: string): void {
  for (const shared of harnessSessions.values()) {
    if (shared.projectId === projectId && shared.conversationId === conversationId) pushAidlcProgress(shared);
  }
}

/** For a page that just opened the conversation. A record this machine lacks is rebuilt from the launch message. */
export function sendAidlcProgress(shared: SharedHarnessSession, socket: WebSocket, messages: ChatMessage[]): void {
  const first = messages.find((message) => message.role === "user");
  if (first) startAidlcProgress(shared.projectId, shared.conversationId, shared.cwd, first.text, first.timestamp);
  const progress = readAidlcProgress(shared.projectId, shared.conversationId);
  if (progress) send(socket, { type: "aidlcProgress", progress });
}
