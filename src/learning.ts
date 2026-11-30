import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { actingAccount } from "./account-context.js";
import { accountInCluster } from "./cluster-accounts.js";
import { ensureClusterSharingPolicySchema, listSharingMemberships } from "./cluster-sharing-policy.js";
import { resolveDataDirectory } from "./data-directory.js";
import { openNodeDatabase } from "./node-database.js";
import { isKnowledgeSlug, KnowledgeError, normalizedRuleText } from "./project-knowledge.js";
import { enqueueReplicationEvent, ensureReplicationSchema, type ReplicationEvent } from "./replication.js";

export const LEARNING_EVENT = "cluster.learning";
export const lessonText = z.string().trim().min(1).max(600).regex(/^[^\r\n]+$/, "Use one line per lesson");
export const lessonInput = z.object({ subject: z.string().refine(isKnowledgeSlug, "Use a lowercase subject with hyphens"), text: lessonText, evidence: lessonText }).strict();
const lessonRecord = lessonInput.extend({
  id: z.string().uuid(), clusterId: z.string().uuid().nullable(), contributor: z.string().uuid(),
  updatedAt: z.string().datetime(), editor: z.string().uuid(), deleted: z.boolean(),
});
export type LearningLesson = z.infer<typeof lessonRecord>;

let database: DatabaseSync | undefined;
export function learningDatabase(): DatabaseSync {
  if (database) return database;
  database = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  database.exec("PRAGMA busy_timeout = 5000");
  ensureLearningSchema(database);
  ensureReplicationSchema(database);
  ensureClusterSharingPolicySchema(database);
  return database;
}

function ensureLearningSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS learning_settings (singleton INTEGER PRIMARY KEY CHECK(singleton=1), contributes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS learning_lessons (cluster_id TEXT NOT NULL, id TEXT NOT NULL, updated_at TEXT NOT NULL, editor TEXT NOT NULL, lesson TEXT NOT NULL, PRIMARY KEY(cluster_id,id));`);
}

export function learningContributes(db = learningDatabase()): boolean {
  return Boolean((db.prepare("SELECT contributes FROM learning_settings WHERE singleton=1").get() as { contributes: number } | undefined)?.contributes);
}

export function setLearningContribution(contributes: boolean, db = learningDatabase()): void {
  db.prepare("INSERT INTO learning_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET contributes=excluded.contributes").run(Number(contributes));
}

export function generalLessons(clusterIds: Array<string | null>, db = learningDatabase()): LearningLesson[] {
  const list = db.prepare("SELECT lesson FROM learning_lessons WHERE cluster_id=? ORDER BY updated_at DESC, id");
  return clusterIds.flatMap((clusterId) => (list.all(clusterId ?? "") as Array<{ lesson: string }>).map(({ lesson }) => JSON.parse(lesson) as LearningLesson));
}

/** This node can apply local lessons and lessons from clusters the acting person belongs to. */
export function activeGeneralLessons(db = learningDatabase()): LearningLesson[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='cluster_node'").get()) return [];
  const node = db.prepare("SELECT id FROM cluster_node WHERE singleton=1").get() as { id: string } | undefined;
  if (!node) return [];
  const account = actingAccount();
  if (account?.isRemoteLogin) return [];
  const clusters = listSharingMemberships(db, node.id).filter(({ clusterId }) => !account || accountInCluster(db, account.accountId, clusterId));
  return generalLessons([null, ...clusters.map(({ clusterId }) => clusterId)], db).filter(({ deleted }) => !deleted);
}

function persist(db: DatabaseSync, lesson: LearningLesson): void {
  db.prepare(`INSERT INTO learning_lessons VALUES(?,?,?,?,?) ON CONFLICT(cluster_id,id) DO UPDATE SET
    updated_at=excluded.updated_at, editor=excluded.editor, lesson=excluded.lesson
    WHERE (excluded.updated_at,excluded.editor) > (learning_lessons.updated_at,learning_lessons.editor)`)
    .run(lesson.clusterId ?? "", lesson.id, lesson.updatedAt, lesson.editor, JSON.stringify(lesson));
}

export function applyLearningEvent(db: DatabaseSync, event: ReplicationEvent): void {
  const lesson = lessonRecord.parse(event.payload);
  if (!lesson.clusterId || lesson.editor !== event.originNodeId || event.entityKey !== `${lesson.clusterId}:${lesson.id}` || event.operation !== (lesson.deleted ? "delete" : "upsert")) throw new Error("Invalid learning event");
  ensureLearningSchema(db);
  persist(db, lesson);
}

/** Write and queue together. An automatic lesson won't restore a removed rule or duplicate an active one. */
export function addGeneralLesson(nodeId: string, clusterId: string | null, input: z.infer<typeof lessonInput>, automatic = false, db = learningDatabase()): LearningLesson | null {
  const normalized = normalizedRuleText(input.text);
  if (automatic && generalLessons([clusterId], db).some(({ text }) => normalizedRuleText(text) === normalized)) return null;
  const lesson = lessonRecord.parse({ ...input, id: randomUUID(), clusterId, contributor: nodeId, editor: nodeId, updatedAt: new Date().toISOString(), deleted: false });
  writeLesson(db, lesson);
  return lesson;
}

export function changeGeneralLesson(nodeId: string, clusterId: string | null, id: string, updatedAt: string, text: string | null, db = learningDatabase()): LearningLesson {
  return writeTransaction(db, () => {
    const current = generalLessons([clusterId], db).find((entry) => entry.id === id && !entry.deleted);
    if (!current) throw new KnowledgeError(404, "Lesson not found");
    if (current.updatedAt !== updatedAt) throw new KnowledgeError(409, "This lesson changed. Refresh and try again.");
    const lesson = lessonRecord.parse({ ...current, text: text ?? current.text, deleted: text === null, editor: nodeId,
      updatedAt: new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString() });
    saveLesson(db, lesson);
    return lesson;
  });
}

function writeTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = write(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}

function saveLesson(db: DatabaseSync, lesson: LearningLesson): void {
  persist(db, lesson);
  if (lesson.clusterId) enqueueReplicationEvent(db, { originNodeId: lesson.editor, entityType: LEARNING_EVENT, entityKey: `${lesson.clusterId}:${lesson.id}`, operation: lesson.deleted ? "delete" : "upsert", payload: lesson });
}

function writeLesson(db: DatabaseSync, lesson: LearningLesson): void {
  writeTransaction(db, () => saveLesson(db, lesson));
}

/** Project files have no per-rule revision. Check the content that the person saw. */
export function projectLessonRevision(rule: { text: string; evidence: string }): string {
  return createHash("sha256").update(JSON.stringify([rule.text, rule.evidence])).digest("hex");
}
