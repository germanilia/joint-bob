import { randomUUID } from 'node:crypto';
import type { OPENAI_VOICES } from '../voice-settings.js';
import { announceTeamChange } from './invalidation.js';
export { announceTeamChange, onTeamChange, scheduleTeamChange } from './invalidation.js';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { clusterV2Database } from '../cluster-v2-store.js';
import { getClusterNode } from '../cluster.js';
import { listLocalUsers } from '../auth.js';
import { adminAccountId } from '../ownership.js';
import { asNode } from '../account-context.js';
import { addProject, saveWorkspace } from '../store.js';
import { setWorkspaceSharing } from '../workspace-sharing.js';
import { resolveDataDirectory } from '../data-directory.js';
import { isLocalTeamScope, recheckTeamActor, requireTeamExecution, teamAdmitsCluster, type ClusterMember, type TeamMember } from './access.js';
import { TEAM_COMMANDS } from './control-text.js';

/** A free role name chosen when an assistant is picked into a team; it is also its Telegram command. */
export type TeamRole = string;
export const TEAM_ROLE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
/** The group's own commands (/status, /cancel …) are not available as role names. */
export const isReservedTeamRole = (role: string): boolean => (TEAM_COMMANDS as readonly string[]).includes(role);
export interface TeamSettings {
  askThreshold: number;
  actThreshold: number;
  allowBob?: boolean;
  voiceProvider?: 'kokoro' | 'openai' | 'elevenlabs' | null;
  /** The OpenAI voice its answers are read in, when OpenAI speaks them. */
  openaiVoice?: (typeof OPENAI_VOICES)[number];
  kokoroVoice?: string;
  /** In a Telegram group: answer only messages addressed to the team, or read the whole conversation (the default). */
  telegramListening?: 'addressed' | 'all';
  /** The linked group that is the same conversation as the team's chat in the app; null or unset keeps them apart. */
  telegramDefaultChat?: string | null;
}
export interface AssistantTeam { id: string; clusterId: string; hostNodeId: string; projectId: string; executorAccountId: string; name: string | null; settings: TeamSettings; revision: number; coordinatorRole: string | null }
export interface TeamAgent { teamId: string; role: TeamRole; assistantId: string }
export interface TeamMessage { id: string; teamId: string; accountId: string; chatId: string; telegramMessageId: number; threadId: number | null; replyToMessageId: number | null; text: string; revision: number; createdAt: string }
export interface TeamSubject { id: string; teamId: string; title: string; summary: string }
export type TeamRoute = { kind: 'new' } | { kind: 'continue'; subjectId: string } | { kind: 'clarify' };
export type AssignmentState = 'accepted' | 'queued' | 'running' | 'waiting_for_human' | 'completed' | 'failed' | 'cancelled' | 'uncertain';
export type ResultDestination = { kind: 'group'; sourceMessageId: string } | { kind: 'bob'; parentAssignmentId: string };
/** `subteamId`: work handed to a sub-team; its Chief runs it there, and its answer completes this assignment. */
export interface TeamAssignment { id: string; teamId: string; rootId: string; parentId: string | null; subjectId: string | null; role: TeamRole; requestedBy: string; sourceMessageId: string; destination: ResultDestination; state: AssignmentState; requestId: string; subteamId?: string }
export class TeamError extends Error { constructor(message: string, readonly status: number) { super(message); } }
let prepared: Promise<DatabaseSync> | undefined;
export function teamDatabase(): Promise<DatabaseSync> {
  return prepared ??= clusterV2Database().then(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS assistant_teams (
      id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, host_node_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE,
      executor_account_id TEXT NOT NULL, settings TEXT NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS assistant_team_agents (team_id TEXT NOT NULL REFERENCES assistant_teams(id), role TEXT NOT NULL, assistant_id TEXT NOT NULL UNIQUE, PRIMARY KEY(team_id,role));
    CREATE TABLE IF NOT EXISTS assistant_team_assignments (id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES assistant_teams(id), request_id TEXT NOT NULL, record TEXT NOT NULL, UNIQUE(team_id,request_id));
    CREATE TABLE IF NOT EXISTS assistant_team_projects (project_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, executor_account_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assistant_team_mcp_selection (team_id TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(team_id,role,name));
    CREATE TABLE IF NOT EXISTS assistant_team_browser_selection (team_id TEXT NOT NULL, role TEXT NOT NULL, profile_id TEXT NOT NULL, PRIMARY KEY(team_id,role));
    CREATE TABLE IF NOT EXISTS assistant_team_plugins (team_id TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, selected INTEGER NOT NULL, PRIMARY KEY(team_id,role,name));
    CREATE TABLE IF NOT EXISTS assistant_team_home_claims (cluster_id TEXT NOT NULL, account_id TEXT NOT NULL, home_node_id TEXT NOT NULL, username TEXT NOT NULL, join_sequence INTEGER NOT NULL, PRIMARY KEY(cluster_id,account_id));
    CREATE TABLE IF NOT EXISTS assistant_team_shared_clusters (team_id TEXT NOT NULL, cluster_id TEXT NOT NULL, PRIMARY KEY(team_id,cluster_id));`);
    const columns = db.prepare('PRAGMA table_info(assistant_teams)').all().map(row => (row as { name: string }).name);
    if (!columns.includes('coordinator_role')) {
      db.exec('ALTER TABLE assistant_teams ADD COLUMN coordinator_role TEXT');
      // Teams from the fixed six-role model keep Bob as their coordinator.
      db.exec("UPDATE assistant_teams SET coordinator_role='bob' WHERE id IN (SELECT team_id FROM assistant_team_agents WHERE role='bob')");
    }
    if (!columns.includes('name')) {
      db.exec('ALTER TABLE assistant_teams ADD COLUMN name TEXT');
    }
    allowSeveralTeamsPerCluster(db);
    return db;
  }).catch(error => { prepared = undefined; throw error; });
}
/** A cluster once had one team per host: the table is rebuilt without that rule, keeping every team as it was. */
function allowSeveralTeamsPerCluster(db: DatabaseSync): void {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='assistant_teams'").get() as { sql: string } | undefined;
  if (!table?.sql.replace(/\s/g, '').includes('UNIQUE(cluster_id,host_node_id)')) return;
  // Foreign keys stay off across the swap so dropping the old table does not touch the tables that refer to it.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE assistant_teams_rebuilt (
          id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, host_node_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE,
          executor_account_id TEXT NOT NULL, settings TEXT NOT NULL, revision INTEGER NOT NULL, coordinator_role TEXT, name TEXT);
        INSERT INTO assistant_teams_rebuilt (id, cluster_id, host_node_id, project_id, executor_account_id, settings, revision, coordinator_role, name)
          SELECT id, cluster_id, host_node_id, project_id, executor_account_id, settings, revision, coordinator_role, name FROM assistant_teams ORDER BY rowid;
        DROP TABLE assistant_teams;
        ALTER TABLE assistant_teams_rebuilt RENAME TO assistant_teams;`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
}
const teamColumns = 'id, cluster_id clusterId, host_node_id hostNodeId, project_id projectId, executor_account_id executorAccountId, name, settings, revision, coordinator_role coordinatorRole';
function decode(row: unknown): AssistantTeam { const value = row as Omit<AssistantTeam, 'settings'> & { settings: string }; return { ...value, settings: JSON.parse(value.settings) }; }
export async function getTeam(id: string): Promise<AssistantTeam> {
  const row = (await teamDatabase()).prepare(`SELECT ${teamColumns} FROM assistant_teams WHERE id=?`).get(id);
  if (!row) throw new TeamError('Unknown team', 404); return decode(row);
}
export async function listTeams(member: ClusterMember): Promise<AssistantTeam[]> {
  await recheckTeamActor(member);
  // The cluster's own teams, then the teams shared with it.
  return (await teamDatabase()).prepare(`SELECT ${teamColumns} FROM assistant_teams WHERE cluster_id=?1 OR id IN (SELECT team_id FROM assistant_team_shared_clusters WHERE cluster_id=?1) ORDER BY cluster_id<>?1, rowid`).all(member.clusterId).map(decode);
}
export async function selectedTeamMcp(teamId: string, role: TeamRole): Promise<string[]> {
  return (await teamDatabase()).prepare('SELECT name FROM assistant_team_mcp_selection WHERE team_id=? AND role=? ORDER BY name').all(teamId, role).map(row => (row as { name: string }).name);
}
export async function saveTeamMcpSelection(teamId: string, role: TeamRole, names: string[], expectedRevision: number): Promise<number> {
  const db = await teamDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('UPDATE assistant_teams SET revision=revision+1 WHERE id=? AND revision=?').run(teamId, expectedRevision).changes) throw new TeamError('Stale team revision', 409);
    db.prepare('DELETE FROM assistant_team_mcp_selection WHERE team_id=? AND role=?').run(teamId, role);
    const insert = db.prepare('INSERT INTO assistant_team_mcp_selection VALUES(?,?,?)');
    for (const name of names) insert.run(teamId, role, name);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  announceTeamChange(teamId);
  return expectedRevision + 1;
}
export async function selectedTeamBrowser(teamId: string, role: TeamRole): Promise<string | null> {
  const row = (await teamDatabase()).prepare('SELECT profile_id FROM assistant_team_browser_selection WHERE team_id=? AND role=?').get(teamId, role) as { profile_id: string } | undefined;
  return row?.profile_id ?? null;
}
export async function saveTeamBrowserSelection(teamId: string, role: TeamRole, profileId: string | null, expectedRevision: number): Promise<number> {
  const db = await teamDatabase(); db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('UPDATE assistant_teams SET revision=revision+1 WHERE id=? AND revision=?').run(teamId, expectedRevision).changes) throw new TeamError('Stale team revision', 409);
    db.prepare('DELETE FROM assistant_team_browser_selection WHERE team_id=? AND role=?').run(teamId, role);
    if (profileId) db.prepare('INSERT INTO assistant_team_browser_selection VALUES(?,?,?)').run(teamId, role, profileId);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  announceTeamChange(teamId); return expectedRevision + 1;
}
export async function listTeamAgents(id: string): Promise<TeamAgent[]> {
  await getTeam(id);
  return (await teamDatabase()).prepare('SELECT team_id teamId, role, assistant_id assistantId FROM assistant_team_agents WHERE team_id=? ORDER BY rowid').all(id) as unknown as TeamAgent[];
}
/** Synchronous view for ledger transactions: member roles in order and the effective coordinator. */
export function teamRolesSync(db: DatabaseSync, teamId: string): { roles: TeamRole[]; coordinator: TeamRole | null } {
  const roles = db.prepare('SELECT role FROM assistant_team_agents WHERE team_id=? ORDER BY rowid').all(teamId).map(row => String((row as { role: string }).role));
  const chosen = (db.prepare('SELECT coordinator_role role FROM assistant_teams WHERE id=?').get(teamId) as { role: string | null } | undefined)?.role ?? null;
  return { roles, coordinator: chosen && roles.includes(chosen) ? chosen : roles[0] ?? null };
}
/** A deleted assistant leaves every team it was in: its role goes, and a coordinator role falls back to the first member. */
export async function removeAssistantFromTeams(assistantId: string): Promise<string[]> {
  const db = await teamDatabase();
  const rows = db.prepare('SELECT team_id teamId, role FROM assistant_team_agents WHERE assistant_id=?').all(assistantId) as { teamId: string; role: string }[];
  for (const { teamId, role } of rows) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM assistant_team_agents WHERE team_id=? AND assistant_id=?').run(teamId, assistantId);
      db.prepare('UPDATE assistant_teams SET revision=revision+1, coordinator_role=CASE WHEN coordinator_role=? THEN NULL ELSE coordinator_role END WHERE id=?').run(role, teamId);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    announceTeamChange(teamId);
  }
  return rows.map(row => row.teamId);
}
/** The coordinator monitors, acknowledges and alone delegates. Without one, the first member does. */
export async function teamCoordinator(team: AssistantTeam): Promise<TeamRole | null> {
  const roles = (await listTeamAgents(team.id)).map(agent => agent.role);
  return team.coordinatorRole && roles.includes(team.coordinatorRole) ? team.coordinatorRole : roles[0] ?? null;
}
/** Replaces the member list in one revisioned write. Callers check who may add which assistant. */
export async function saveTeamMembers(teamId: string, members: { role: TeamRole; assistantId: string }[], coordinatorRole: TeamRole | null, expectedRevision: number): Promise<number> {
  const roles = members.map(member => member.role);
  if (roles.some(isReservedTeamRole)) throw new TeamError(`${TEAM_COMMANDS.join(', ')} are commands of the group itself and cannot be role names`, 400);
  if (roles.some(role => !TEAM_ROLE_PATTERN.test(role)) || new Set(roles).size !== roles.length || new Set(members.map(member => member.assistantId)).size !== members.length) throw new TeamError('Each member needs a unique role name (a-z, 0-9, _) and a different assistant', 400);
  if (coordinatorRole !== null && !roles.includes(coordinatorRole)) throw new TeamError('The coordinator must be a member', 400);
  const db = await teamDatabase(); db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('UPDATE assistant_teams SET revision=revision+1, coordinator_role=? WHERE id=? AND revision=?').run(coordinatorRole, teamId, expectedRevision).changes) throw new TeamError('Stale team revision', 409);
    db.prepare('DELETE FROM assistant_team_agents WHERE team_id=?').run(teamId);
    const insert = db.prepare('INSERT INTO assistant_team_agents VALUES(?,?,?)');
    for (const member of members) insert.run(teamId, member.role, member.assistantId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (String(error).includes('UNIQUE')) throw new TeamError('That assistant is already in another team', 409);
    throw error;
  }
  announceTeamChange(teamId);
  return expectedRevision + 1;
}
export async function resolveTeamExecutor(): Promise<string> {
  const accountId = adminAccountId(await teamDatabase());
  if (!accountId || !listLocalUsers().some(u => u.accountId === accountId && !u.disabled)) throw new TeamError('No enabled host execution account', 503);
  return accountId;
}
/** Always allocates a NEW project. Existing personal projects are never adopted. */
export async function prepareTeamProject(member: ClusterMember): Promise<string> {
  await recheckTeamActor(member);
  const executor = await resolveTeamExecutor();
  const project = await asNode(async () => {
    const workspace = await saveWorkspace({ label: `Team ${randomUUID().slice(0, 30)}` });
    // Shared before the project exists, so the project inherits the share: the team's cluster sees the workspace it works in.
    if (!isLocalTeamScope(member.clusterId)) setWorkspaceSharing(await clusterV2Database(), (await getClusterNode()).id, workspace.id, { clusterIds: [member.clusterId], nodeIds: [], relayIds: [] });
    return addProject('Assistant team', path.join(resolveDataDirectory(), 'assistant-teams', 'projects', randomUUID()), { type: workspace.id, teamScope: { clusterId: member.clusterId, executorAccountId: executor } });
  });
  return project.id;
}
export async function createTeam(member: ClusterMember, input: { projectId: string; executorAccountId: string; name?: string | null; allowBob?: boolean }): Promise<AssistantTeam> {
  await recheckTeamActor(member);
  const db = await teamDatabase(); const host = (await getClusterNode()).id;
  if (input.executorAccountId !== await resolveTeamExecutor()) throw new TeamError('Invalid host execution identity', 403);
  const dedicated = db.prepare('SELECT 1 FROM assistant_team_projects WHERE project_id=? AND cluster_id=? AND executor_account_id=?').get(input.projectId, member.clusterId, input.executorAccountId);
  if (!dedicated) throw new TeamError('A new dedicated team project is required', 409);
  const cleanName = input.name?.trim() ? input.name.trim().slice(0, 80) : null;
  const settings: TeamSettings = { askThreshold: .8, actThreshold: .95, ...(input.allowBob !== undefined ? { allowBob: input.allowBob } : {}) };
  const team: AssistantTeam = { id: randomUUID(), clusterId: member.clusterId, hostNodeId: host, projectId: input.projectId, executorAccountId: input.executorAccountId, name: cleanName, settings, revision: 1, coordinatorRole: null };
  try { db.prepare('INSERT INTO assistant_teams (id,cluster_id,host_node_id,project_id,executor_account_id,name,settings,revision,coordinator_role) VALUES(?,?,?,?,?,?,?,?,NULL)').run(team.id, team.clusterId, host, team.projectId, team.executorAccountId, cleanName, JSON.stringify(team.settings), 1); }
  catch (error) { if (String(error).includes('UNIQUE')) throw new TeamError('This project already holds a team', 409); throw error; }
  announceTeamChange(team.id); return team;
}
const OPEN_STATES: AssignmentState[] = ['accepted', 'queued', 'running', 'waiting_for_human'];
/**
 * Removes a team's own records on its host. `beforeDelete` lets go of what the team still holds: its Telegram bot is
 * disconnected and its unfinished work cancelled (running turns are stopped), as deleting removes its requests.
 * The caller removes the team's project and workspace.
 */
export async function deleteTeam(member: TeamMember, beforeDelete: (teamId: string) => Promise<unknown>): Promise<AssistantTeam> {
  await recheckTeamActor(member);
  const team = await getTeam(member.teamId);
  if (team.clusterId !== member.clusterId) throw new TeamError('Wrong cluster', 403);
  const db = await teamDatabase();
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'assistant_team_%'").all() as { name: string }[]).map(row => row.name);
  const hasTeamColumn = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(column => column.name === 'team_id');
  await beforeDelete(team.id);
  if (tables.includes('assistant_team_telegram') && db.prepare('SELECT 1 FROM assistant_team_telegram WHERE team_id=?').get(team.id)) throw new TeamError('The Telegram bot of this team could not be disconnected: try again', 409);
  const records = (db.prepare('SELECT record FROM assistant_team_assignments WHERE team_id=?').all(team.id) as { record: string }[]).map(row => JSON.parse(row.record) as TeamAssignment);
  if (records.some(assignment => OPEN_STATES.includes(assignment.state))) throw new TeamError('New work reached this team while it was being deleted: try again', 409);
  db.exec('BEGIN IMMEDIATE');
  try {
    // Rows keyed by an assignment or a message, not by the team, go first.
    if (tables.includes('assistant_team_work')) db.prepare('DELETE FROM assistant_team_work WHERE assignment_id IN (SELECT id FROM assistant_team_assignments WHERE team_id=?)').run(team.id);
    if (tables.includes('assistant_team_approvals')) db.prepare('DELETE FROM assistant_team_approvals WHERE assignment_id IN (SELECT id FROM assistant_team_assignments WHERE team_id=?)').run(team.id);
    if (tables.includes('assistant_team_message_versions')) db.prepare('DELETE FROM assistant_team_message_versions WHERE message_id IN (SELECT id FROM assistant_team_messages WHERE team_id=?)').run(team.id);
    // A deleted team is no longer anyone's sub-team; its own links go with its other team rows below.
    if (tables.includes('assistant_team_subteams')) db.prepare('DELETE FROM assistant_team_subteams WHERE subteam_id=?').run(team.id);
    for (const table of tables.filter(name => name !== 'assistant_teams' && hasTeamColumn(name))) db.prepare(`DELETE FROM ${table} WHERE team_id=?`).run(team.id);
    db.prepare('DELETE FROM assistant_team_projects WHERE project_id=?').run(team.projectId);
    db.prepare('DELETE FROM assistant_teams WHERE id=?').run(team.id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  announceTeamChange(team.id);
  return team;
}
export async function saveTeamSettings(member: TeamMember, settings: TeamSettings, expectedRevision: number, name?: string | null): Promise<AssistantTeam> {
  await recheckTeamActor(member);
  const team = await getTeam(member.teamId);
  if (!await teamAdmitsCluster(team.id, member.clusterId)) throw new TeamError('Wrong cluster', 403);
  if (!Number.isFinite(settings.askThreshold) || !Number.isFinite(settings.actThreshold) || settings.askThreshold < 0 || settings.askThreshold >= settings.actThreshold || settings.actThreshold > 1 || !Number.isSafeInteger(expectedRevision)) throw new TeamError('Invalid thresholds or revision', 400);
  const merged: TeamSettings = { ...team.settings, ...settings };
  const nextName = name === undefined ? team.name : (name?.trim() ? name.trim().slice(0, 80) : null);
  const db = await teamDatabase();
  if (!db.prepare('UPDATE assistant_teams SET settings=?, name=?, revision=revision+1 WHERE id=? AND revision=?').run(JSON.stringify(merged), nextName, team.id, expectedRevision).changes) throw new TeamError('Stale team revision', 409);
  announceTeamChange(team.id); return getTeam(team.id);
}
/** Sets the team's display name; used by an approved Chief proposal during the setup interview. */
export async function renameTeam(teamId: string, name: string): Promise<void> {
  const db = await teamDatabase();
  if (!db.prepare('UPDATE assistant_teams SET name=?, revision=revision+1 WHERE id=?').run(name.trim().slice(0, 80), teamId).changes) throw new TeamError('Unknown team', 404);
  announceTeamChange(teamId);
}
/** Base persistence only: dispatch and transitions belong to the assignment service. */
export async function insertTeamAssignment(assignment: TeamAssignment): Promise<void> {
  await requireTeamExecution(assignment.teamId, assignment.requestedBy);
  if (assignment.destination.kind === 'bob') {
    const parent = await getTeamAssignment(assignment.destination.parentAssignmentId);
    if (!parent || parent.teamId !== assignment.teamId || parent.id !== assignment.parentId || parent.rootId !== assignment.rootId) throw new TeamError('Invalid assignment parent', 400);
  } else if (assignment.destination.sourceMessageId !== assignment.sourceMessageId) throw new TeamError('Invalid source destination', 400);
  (await teamDatabase()).prepare('INSERT INTO assistant_team_assignments VALUES(?,?,?,?)').run(assignment.id, assignment.teamId, assignment.requestId, JSON.stringify(assignment));
  announceTeamChange(assignment.teamId);
}
export async function getTeamAssignment(id: string): Promise<TeamAssignment | undefined> {
  const row = (await teamDatabase()).prepare('SELECT record FROM assistant_team_assignments WHERE id=?').get(id) as { record: string } | undefined;
  return row ? JSON.parse(row.record) : undefined;
}
