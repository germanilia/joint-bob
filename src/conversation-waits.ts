import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { resolveDataDirectory } from "./data-directory.js";
import { openNodeDatabase } from "./node-database.js";
import { acknowledgeSystemPrompt, enqueueSystemPrompt, systemPromptState, type QueuedPrompt } from "./prompt-queue.js";

export type WaitIdentity = Pick<QueuedPrompt, "author" | "automationProfile">;
type Status = "launching" | "waiting" | "queued" | "cancelled" | "expired" | "finished";
export interface ConversationWait {
  projectId: string;
  conversationId: string;
  id: string;
  label: string;
  deadline: number;
  startedAt: number;
  status: Status;
  turnIdentity: string;
}

let db: DatabaseSync | undefined;
function database(): DatabaseSync {
  if (db) return db;
  db = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS conversation_waits (
      projectId TEXT NOT NULL, conversationId TEXT NOT NULL, id TEXT NOT NULL,
      label TEXT NOT NULL, deadline BIGINT NOT NULL, startedAt BIGINT NOT NULL,
      status TEXT NOT NULL, turnIdentity TEXT NOT NULL, PRIMARY KEY (projectId, conversationId));`);
  return db;
}

const selection = 'SELECT projectId AS "projectId", conversationId AS "conversationId", id, label, deadline, startedAt AS "startedAt", status, turnIdentity AS "turnIdentity" FROM conversation_waits';
const key = (wait: ConversationWait) => `${wait.projectId}:${wait.conversationId}`;

export function conversationWait(projectId: string, conversationId: string): ConversationWait | undefined {
  return database().prepare(`${selection} WHERE projectId=? AND conversationId=?`).get(projectId, conversationId) as unknown as ConversationWait | undefined;
}

export function unresolvedWaits(): ConversationWait[] {
  return database().prepare(`${selection} WHERE status IN ('launching','waiting','queued')`).all() as unknown as ConversationWait[];
}

export function updateWait(wait: ConversationWait, status: Status): boolean {
  return Number(database().prepare("UPDATE conversation_waits SET status=? WHERE projectId=? AND conversationId=? AND id=? AND status=?")
    .run(status, wait.projectId, wait.conversationId, wait.id, wait.status).changes) > 0;
}

export function registerWait(wait: ConversationWait): boolean {
  const prior = conversationWait(wait.projectId, wait.conversationId);
  if (prior?.status === "queued" && systemPromptState(key(prior), prior.id) === "consumed") updateWait(prior, "finished");
  return Number(database().prepare(`INSERT INTO conversation_waits VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(projectId,conversationId) DO UPDATE SET id=excluded.id,label=excluded.label,deadline=excluded.deadline,
    startedAt=excluded.startedAt,status=excluded.status,turnIdentity=excluded.turnIdentity WHERE conversation_waits.status IN ('cancelled','expired','finished')`)
    .run(wait.projectId, wait.conversationId, wait.id, wait.label, wait.deadline, wait.startedAt, wait.status, wait.turnIdentity).changes) > 0;
}

export function conversationWaitActive(projectId: string, conversationId: string): boolean {
  const wait = conversationWait(projectId, conversationId);
  return wait !== undefined && waitIsActive(wait);
}

function waitIsActive(wait: ConversationWait): boolean {
  return wait.status === "launching" || wait.status === "waiting" || wait.status === "queued" && systemPromptState(key(wait), wait.id) === "pending";
}

export function activeWaitConversationIds(): Set<string> {
  return new Set(unresolvedWaits().filter(waitIsActive).map(wait => wait.conversationId));
}

export function conversationWaitView(projectId: string, conversationId: string): { id: string; label: string; deadline: number; status: "waiting" | "queued" | "cancelled" | "expired" } | null {
  const wait = conversationWait(projectId, conversationId);
  if (!wait || wait.status === "finished" || wait.status === "launching") return null;
  if (wait.status === "queued" && systemPromptState(key(wait), wait.id) !== "pending") return null;
  return { id: wait.id, label: wait.label, deadline: wait.deadline, status: wait.status };
}

export function queueWaitResult(wait: ConversationWait, text: string): boolean {
  const current = conversationWait(wait.projectId, wait.conversationId);
  if (current?.id !== wait.id || current.status !== wait.status) return false;
  const result = enqueueSystemPrompt(key(wait), wait.id, text, JSON.parse(wait.turnIdentity) as WaitIdentity);
  return updateWait(wait, result === "consumed" ? "finished" : "queued");
}

export function cancelWaitResult(wait: ConversationWait): boolean {
  if (wait.status === "queued" && systemPromptState(key(wait), wait.id) !== "pending") return false;
  if (!acknowledgeSystemPrompt(key(wait), wait.id)) return false;
  return updateWait(wait, "cancelled");
}

/** Gives up on a wait whose result could not be delivered, so the conversation can start another. */
export function expireWait(wait: ConversationWait): boolean {
  acknowledgeSystemPrompt(key(wait), wait.id);
  return updateWait(wait, "expired");
}
