/**
 * Short-term memory: what one member keeps in mind right now. Each note belongs to one member and is given only to
 * that member, with every request it works on. Notes are pruned by age and count, as set in the team's Storage tab.
 */
import { randomBytes } from 'node:crypto';
import { conversationDatabase } from './conversations.js';
import { readTeamStorage } from './memory-storage.js';
import { teamMemoryRedactor } from './memory.js';
import { announceTeamChange, TEAM_ROLE_PATTERN, TeamError } from './store.js';

export interface ShortTermNote { id: string; role: string; text: string; createdAt: string }
async function database() {
  const db = await conversationDatabase();
  db.exec('CREATE TABLE IF NOT EXISTS assistant_team_short_term (team_id TEXT NOT NULL, role TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(team_id, role, id))');
  return db;
}
function checkRole(role: string): void { if (!TEAM_ROLE_PATTERN.test(role)) throw new TeamError('Invalid role', 400); }

async function prune(teamId: string, role: string, now = Date.now()): Promise<void> {
  const { maxItems, days } = (await readTeamStorage(teamId)).shortTerm, db = await database();
  db.prepare('DELETE FROM assistant_team_short_term WHERE team_id=? AND role=? AND created_at<?').run(teamId, role, new Date(now - days * 86_400_000).toISOString());
  db.prepare('DELETE FROM assistant_team_short_term WHERE team_id=? AND role=? AND rowid NOT IN (SELECT rowid FROM assistant_team_short_term WHERE team_id=? AND role=? ORDER BY created_at DESC, rowid DESC LIMIT ?)').run(teamId, role, teamId, role, maxItems);
}

/** A member's notes, newest first, after dropping the ones past their age or over the count. */
export async function listShortTermNotes(teamId: string, role: string): Promise<ShortTermNote[]> {
  checkRole(role);
  await prune(teamId, role);
  const rows = (await database()).prepare('SELECT id, role, text, created_at FROM assistant_team_short_term WHERE team_id=? AND role=? ORDER BY created_at DESC, rowid DESC').all(teamId, role) as Array<{ id: string; role: string; text: string; created_at: string }>;
  return rows.map(row => ({ id: row.id, role: row.role, text: row.text, createdAt: row.created_at }));
}

export async function addShortTermNote(teamId: string, role: string, raw: string): Promise<ShortTermNote> {
  checkRole(role);
  const text = (await teamMemoryRedactor())(raw.replace(/\s+/g, ' ').trim());
  if (!text || text.length > 1000) throw new TeamError('A short-term note is one line of up to 1000 characters', 400);
  const note = { id: randomBytes(4).toString('hex'), role, text, createdAt: new Date().toISOString() };
  (await database()).prepare('INSERT INTO assistant_team_short_term VALUES(?,?,?,?,?)').run(teamId, role, note.id, text, note.createdAt);
  await prune(teamId, role);
  announceTeamChange(teamId);
  return note;
}

export async function dropShortTermNote(teamId: string, role: string, id: string): Promise<void> {
  checkRole(role);
  if (!(await database()).prepare('DELETE FROM assistant_team_short_term WHERE team_id=? AND role=? AND id=?').run(teamId, role, id).changes) throw new TeamError('Short-term note not found', 404);
  announceTeamChange(teamId);
}
