// Reports to a team: Joint Bob, an automation or any agent tells the team's coordinator (the Chief) that something
// happened, for example a bug fixed. The Chief writes a short note, which goes to the team's Telegram groups and stays
// in the team's "Reports" conversation in the app. A report link lets anything outside send one with a plain POST.
import { createHash, randomBytes } from 'node:crypto';
import { requireTeamExecution } from './access.js';
import { assignmentDatabase, startTeamRequest, type TeamRequestView } from './assignments.js';
import { getTeam, teamDatabase, TeamError } from './store.js';

export const REPORT_MAX_CHARS = 20_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** `chatId`: the one linked Telegram group the Chief's note goes to. */
/** `instructions`: how the sender wants the note written, set by the person on the automation. */
export interface TeamReport { text: string; from?: string; id?: string; chatId?: string; instructions?: string }

/** Hands a report to the team's Chief. The same `id` from the same sender is one report, however often it is sent. */
export async function reportToTeam(teamId: string, report: TeamReport): Promise<TeamRequestView> {
  const text = report.text.trim();
  if (!text) throw new TeamError('A report needs a message', 400);
  if (text.length > REPORT_MAX_CHARS) throw new TeamError(`A report is at most ${REPORT_MAX_CHARS} characters`, 413);
  const team = await getTeam(teamId);
  const member = await requireTeamExecution(teamId, team.executorAccountId);
  const subjectId = `reports-${teamId}`;
  const db = await assignmentDatabase();
  db.prepare('INSERT OR IGNORE INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId, teamId, 'browser', null, JSON.stringify({ id: subjectId, teamId, title: 'Reports', summary: '' }));
  const from = report.from?.trim().slice(0, 120);
  const requestId = report.id ? uuidOf(`${teamId}:${from ?? ''}:${report.id}`) : uuidOf(`${teamId}:${randomBytes(16).toString('hex')}`);
  const how = report.instructions?.trim() ? `\n\nHow to write the note (set on the automation by its owner):\n${report.instructions.trim()}` : '';
  return startTeamRequest(member, null, `Report${from ? ` from ${from}` : ''}:\n${text}${how}`, requestId, subjectId, false, true, false, report.chatId ?? null);
}

function uuidOf(value: string): string {
  const h = hash(value);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function linkDatabase() {
  const db = await teamDatabase();
  db.exec('CREATE TABLE IF NOT EXISTS assistant_team_report_links (team_id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL)');
  return db;
}

/** A new secret for the team's report link; the one before stops working. Only its hash is kept. */
export async function createTeamReportLink(teamId: string): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  (await linkDatabase()).prepare('INSERT OR REPLACE INTO assistant_team_report_links VALUES(?,?,?)').run(teamId, hash(secret), new Date().toISOString());
  return secret;
}

export async function revokeTeamReportLink(teamId: string): Promise<boolean> {
  return (await linkDatabase()).prepare('DELETE FROM assistant_team_report_links WHERE team_id=?').run(teamId).changes > 0;
}

export async function teamReportLinkCreatedAt(teamId: string): Promise<string | null> {
  const row = (await linkDatabase()).prepare('SELECT created_at createdAt FROM assistant_team_report_links WHERE team_id=?').get(teamId) as { createdAt: string } | undefined;
  return row?.createdAt ?? null;
}

/** The team a report link's secret belongs to, or null for a secret no team has. */
export async function teamOfReportSecret(secret: string): Promise<string | null> {
  const row = (await linkDatabase()).prepare('SELECT team_id teamId FROM assistant_team_report_links WHERE hash=?').get(hash(secret)) as { teamId: string } | undefined;
  return row?.teamId ?? null;
}

// Report-back links: the Chief hands one to work it passes outside the team (another agent, an automation), so the
// result comes back to the Chief once it is done. Each link takes one report and stops working after 30 days.
const RETURN_DAYS = 30;

async function returnDatabase() {
  const db = await teamDatabase();
  db.exec('CREATE TABLE IF NOT EXISTS assistant_team_report_returns (hash TEXT PRIMARY KEY, team_id TEXT NOT NULL, about TEXT NOT NULL, created_at TEXT NOT NULL)');
  return db;
}

/** A one-time secret whose report reaches the team's Chief together with what the work was about. */
export async function createTeamReturnLink(teamId: string, about: string): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  const db = await returnDatabase();
  db.prepare('DELETE FROM assistant_team_report_returns WHERE created_at<?').run(new Date(Date.now() - RETURN_DAYS * 86400000).toISOString());
  db.prepare('INSERT INTO assistant_team_report_returns VALUES(?,?,?,?)').run(hash(secret), teamId, about.trim().slice(0, 2000), new Date().toISOString());
  return secret;
}

/** Uses up a report-back secret: its team and what the work was about, or null when it is unknown, used or expired. */
export async function takeTeamReturnSecret(secret: string): Promise<{ teamId: string; about: string } | null> {
  const db = await returnDatabase();
  const row = db.prepare('DELETE FROM assistant_team_report_returns WHERE hash=? AND created_at>=? RETURNING team_id teamId, about').get(hash(secret), new Date(Date.now() - RETURN_DAYS * 86400000).toISOString()) as { teamId: string; about: string } | undefined;
  return row ?? null;
}
