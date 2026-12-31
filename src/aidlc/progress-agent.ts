// The capability behind `joint-bob-aidlc`: a conversation of an AI-DLC project may report where it is, and nothing else.
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { AgentCapabilityIdentity } from "../agent-capabilities.js";
import { ReusedAgentTokens } from "../agent-token-reuse.js";
import { settingsDatabase } from "../settings-store.js";
import { forgetAidlcProgress } from "./progress.js";
import { hasProjectAidlcConfig } from "./repo-files.js";

function database() {
  const db = settingsDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS aidlc_agent_tokens (
    token_hash TEXT PRIMARY KEY, project_id TEXT NOT NULL, engine TEXT NOT NULL,
    conversation_id TEXT NOT NULL, expires_at INTEGER NOT NULL
  )`);
  return db;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

function aidlcProject(projectId: string): boolean {
  const db = settingsDatabase();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()) return false;
  const project = db.prepare("SELECT path FROM projects WHERE id = ?").get(projectId) as { path: string } | undefined;
  return Boolean(project && hasProjectAidlcConfig(project.path));
}

const reusedTokens = new ReusedAgentTokens();
export function aidlcAgentEnvironment(identity: AgentCapabilityIdentity): NodeJS.ProcessEnv {
  const { projectId, engine, conversationId } = identity;
  if (!aidlcProject(projectId)) return {};
  const token = reusedTokens.token(projectId, conversationId, JSON.stringify([projectId, engine, conversationId]), () => {
    const db = database();
    db.prepare("DELETE FROM aidlc_agent_tokens WHERE expires_at <= ?").run(Date.now());
    const minted = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO aidlc_agent_tokens VALUES (?, ?, ?, ?, ?)").run(hash(minted), projectId, engine, conversationId, Date.now() + 30 * 24 * 60 * 60 * 1000);
    return minted;
  });
  return {
    JOINT_BOB_AIDLC_CLI: fileURLToPath(new URL("../../bin/joint-bob-aidlc.mjs", import.meta.url)),
    JOINT_BOB_AIDLC_URL: `http://127.0.0.1:${process.env.PORT || 8790}/api/aidlc-progress/agent`,
    JOINT_BOB_AIDLC_TOKEN: token,
  };
}

export function aidlcAgentIdentity(token: string): AgentCapabilityIdentity | undefined {
  if (!/^[a-f0-9]{64}$/.test(token)) return undefined;
  const row = database().prepare("SELECT project_id AS projectId, engine, conversation_id AS conversationId FROM aidlc_agent_tokens WHERE token_hash=? AND expires_at>?").get(hash(token), Date.now()) as AgentCapabilityIdentity | undefined;
  return row ? { ...row } : undefined;
}

/** A deleted conversation or project takes its token and its progress with it. */
export function revokeAidlcAgentTokens(projectId: string, conversationId?: string): void {
  reusedTokens.forget(projectId, conversationId);
  const db = database();
  if (conversationId) db.prepare("DELETE FROM aidlc_agent_tokens WHERE project_id=? AND conversation_id=?").run(projectId, conversationId);
  else db.prepare("DELETE FROM aidlc_agent_tokens WHERE project_id=?").run(projectId);
  forgetAidlcProgress(projectId, conversationId);
}
