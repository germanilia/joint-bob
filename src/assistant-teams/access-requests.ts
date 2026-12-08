// Conversational in-chat access requests for Assistant Teams:
// Chief or any specialist can request a missing secret, persistent browser login, MCP server, or skill.
// The UI renders an inline action card right in Team Chat; granted access writes directly into Joint Bob's
// real Secrets, Browser Profiles, MCP, and Skills stores so everything stays persistent, editable, and revocable.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { announceTeamChange, getTeam, getTeamAssignment, listTeamAgents, TEAM_ROLE_PATTERN, teamCoordinator, teamDatabase, TeamError } from './store.js';
import { deliverTeamOutbox, deliveryDatabase, enqueueTeamOutput, noticeSubject } from './delivery.js';
import { teamDefaultChat, telegramDatabase } from './telegram-store.js';

export type TeamAccessKind = 'secret' | 'browser_login' | 'mcp' | 'skill';
export type TeamAccessRequestState = 'pending' | 'granted' | 'declined';

export interface TeamAccessRequest {
  id: string;
  teamId: string;
  assignmentId: string;
  rootId: string;
  requestedByRole: string;
  targetRole: string;
  kind: TeamAccessKind;
  label: string;
  why: string;
  url?: string;
  variableNames?: string[];
  mcpServer?: string;
  skillName?: string;
  state: TeamAccessRequestState;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resourceId?: string;
  note?: string;
}

const accessRequestInputSchema = z.object({
  role: z.string().regex(TEAM_ROLE_PATTERN).optional(),
  kind: z.enum(['secret', 'browser_login', 'mcp', 'skill']),
  label: z.string().trim().min(1).max(120),
  why: z.string().trim().min(1).max(600),
  url: z.string().trim().url().refine(value => /^https?:\/\//i.test(value), 'HTTP(S) URL required').optional(),
  variableNames: z.array(z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,63}$/)).min(1).max(12).optional(),
  mcpServer: z.string().trim().min(1).max(120).optional(),
  skillName: z.string().trim().min(1).max(120).optional(),
}).strict().superRefine((input, ctx) => {
  if (input.kind === 'secret' && !input.variableNames?.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'variableNames is required for kind="secret"', path: ['variableNames'] });
  }
  if (input.kind === 'browser_login' && !input.url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'url is required for kind="browser_login"', path: ['url'] });
  }
  if (input.kind === 'mcp' && !input.mcpServer) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'mcpServer is required for kind="mcp"', path: ['mcpServer'] });
  }
});

let ready = false;
async function accessDb(): Promise<DatabaseSync> {
  const db = await teamDatabase();
  if (!ready) {
    db.exec(`CREATE TABLE IF NOT EXISTS assistant_team_access_requests (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      state TEXT NOT NULL,
      record TEXT NOT NULL,
      created_at TEXT NOT NULL
    );`);
    ready = true;
  }
  return db;
}

function parseRow(row: { record: string } | undefined): TeamAccessRequest | null {
  return row ? JSON.parse(row.record) as TeamAccessRequest : null;
}

export async function listTeamAccessRequests(teamId: string, limit = 30): Promise<TeamAccessRequest[]> {
  const db = await accessDb();
  const rows = db.prepare('SELECT record FROM assistant_team_access_requests WHERE team_id=? ORDER BY created_at DESC LIMIT ?')
    .all(teamId, Math.max(1, Math.min(limit, 100))) as Array<{ record: string }>;
  return rows.map(row => JSON.parse(row.record) as TeamAccessRequest);
}

export async function getTeamAccessRequest(teamId: string, requestId: string): Promise<TeamAccessRequest | null> {
  const db = await accessDb();
  return parseRow(db.prepare('SELECT record FROM assistant_team_access_requests WHERE id=? AND team_id=?').get(requestId, teamId) as { record: string } | undefined);
}

export async function createTeamAccessRequest(assignmentId: string, rawInput: unknown): Promise<TeamAccessRequest> {
  const assignment = await getTeamAssignment(assignmentId);
  if (!assignment) throw new TeamError('Unknown team assignment', 404);
  const input = accessRequestInputSchema.parse(rawInput);
  const team = await getTeam(assignment.teamId);
  const coordinator = await teamCoordinator(team);
  const targetRole = input.role ?? assignment.role;
  if (assignment.role !== coordinator && targetRole !== assignment.role) {
    throw new TeamError('Specialists may only request access for their own role', 403);
  }
  const agents = await listTeamAgents(assignment.teamId);
  if (!agents.some(item => item.role === targetRole)) {
    throw new TeamError(`Role /${targetRole} is not on this team`, 404);
  }

  const db = await accessDb();
  const pendingRows = db.prepare("SELECT record FROM assistant_team_access_requests WHERE team_id=? AND state='pending'")
    .all(assignment.teamId) as Array<{ record: string }>;
  const existing = pendingRows
    .map(row => JSON.parse(row.record) as TeamAccessRequest)
    .find(item => item.targetRole === targetRole && item.kind === input.kind && item.label.toLowerCase() === input.label.toLowerCase());
  if (existing) return existing;

  const request: TeamAccessRequest = {
    id: randomUUID(),
    teamId: assignment.teamId,
    assignmentId: assignment.id,
    rootId: assignment.rootId,
    requestedByRole: assignment.role,
    targetRole,
    kind: input.kind,
    label: input.label,
    why: input.why,
    ...(input.url ? { url: input.url } : {}),
    ...(input.variableNames ? { variableNames: input.variableNames } : {}),
    ...(input.mcpServer ? { mcpServer: input.mcpServer } : {}),
    ...(input.skillName ? { skillName: input.skillName } : {}),
    state: 'pending',
    createdAt: new Date().toISOString(),
  };
  db.prepare('INSERT INTO assistant_team_access_requests (id, team_id, state, record, created_at) VALUES (?,?,?,?,?)')
    .run(request.id, request.teamId, request.state, JSON.stringify(request), request.createdAt);
  // Notify the team's Telegram group so the person knows input is waiting without opening the app.
  const KIND_LABELS: Record<TeamAccessKind, string> = { secret: 'Key needed', browser_login: 'Sign in', mcp: 'Allow tools', skill: 'Allow skill' };
  const chosenChat = await teamDefaultChat(request.teamId);
  const targetChats = chosenChat
    ? [chosenChat]
    : ((await telegramDatabase()).prepare('SELECT chat_id chatId FROM assistant_team_telegram_groups WHERE team_id=?').all(request.teamId) as { chatId: string }[]).map(row => row.chatId);
  if (targetChats.length) {
    const outboxDb = await deliveryDatabase();
    const text = `${request.requestedByRole}: ${KIND_LABELS[request.kind]} — ${request.label}. ${request.why} Open the app to grant or decline.`;
    for (const chatId of targetChats) {
      const id = `${request.id}:access:${chatId}`;
      enqueueTeamOutput(outboxDb, { id, teamId: request.teamId, rootId: request.rootId, kind: 'signin', text, assignmentId: request.assignmentId, role: request.requestedByRole, subjectId: noticeSubject(outboxDb, request.teamId, id, chatId, text), chatId, threadId: null, replyTo: 0, requestedBy: assignment.requestedBy });
    }
    void deliverTeamOutbox(request.teamId).catch(error => console.warn(`Could not deliver access request notice to Telegram: ${error instanceof Error ? error.message : error}`));
  }
  announceTeamChange(request.teamId, [request.id]);
  return request;
}

export async function resolveTeamAccessRequest(
  teamId: string,
  requestId: string,
  decision: 'granted' | 'declined',
  resolvedBy: string,
  details: { resourceId?: string; note?: string } = {},
): Promise<TeamAccessRequest> {
  const db = await accessDb();
  const existing = await getTeamAccessRequest(teamId, requestId);
  if (!existing) throw new TeamError('Unknown access request', 404);
  if (existing.state !== 'pending') return existing;
  const updated: TeamAccessRequest = {
    ...existing,
    state: decision,
    resolvedAt: new Date().toISOString(),
    resolvedBy,
    ...(details.resourceId ? { resourceId: details.resourceId } : {}),
    ...(details.note ? { note: details.note } : {}),
  };
  db.prepare('UPDATE assistant_team_access_requests SET state=?, record=? WHERE id=? AND team_id=?')
    .run(updated.state, JSON.stringify(updated), requestId, teamId);
  announceTeamChange(teamId, [updated.id]);
  return updated;
}
