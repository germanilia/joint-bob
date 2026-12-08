// Sub-teams: a team can hand work to another team on the same machine, whose own Chief runs it with its own members.
// The sub-team stays a team of its own: what is asked of it directly is answered in its own chat and groups as before.
// Links go one way only (a team never hands work back up to a team above it), so work can never go round in a loop.
import { getClusterNode } from '../cluster.js';
import { getTeam, teamDatabase, TeamError, type AssistantTeam } from './store.js';

async function subteamDatabase() {
  const db = await teamDatabase();
  // team_id is the team above; deleting it removes its links with its other team rows.
  db.exec('CREATE TABLE IF NOT EXISTS assistant_team_subteams (team_id TEXT NOT NULL, subteam_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(team_id, subteam_id))');
  return db;
}

/** The name a team goes by with the Chief above it; a team without a name is called by the start of its id. */
export const teamLabel = (team: AssistantTeam) => team.name?.trim() || `Team ${team.id.slice(0, 8)}`;

export async function listSubteams(teamId: string): Promise<AssistantTeam[]> {
  const rows = (await subteamDatabase()).prepare('SELECT subteam_id id FROM assistant_team_subteams WHERE team_id=? ORDER BY rowid').all(teamId) as { id: string }[];
  const teams: AssistantTeam[] = [];
  for (const { id } of rows) teams.push(await getTeam(id));
  return teams;
}

export async function teamsAbove(teamId: string): Promise<string[]> {
  const db = await subteamDatabase(), seen: string[] = [], queue = [teamId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const { id } of db.prepare('SELECT team_id id FROM assistant_team_subteams WHERE subteam_id=?').all(current) as { id: string }[]) {
      if (!seen.includes(id)) { seen.push(id); queue.push(id); }
    }
  }
  return seen;
}

export async function linkSubteam(teamId: string, subteamId: string): Promise<AssistantTeam[]> {
  const [team, subteam] = await Promise.all([getTeam(teamId), getTeam(subteamId)]);
  if (team.id === subteam.id) throw new TeamError('A team cannot be its own sub-team', 400);
  const local = (await getClusterNode()).id;
  if (team.hostNodeId !== local || subteam.hostNodeId !== local) throw new TeamError('A sub-team must be hosted on the same machine as its team', 400);
  if ((await teamsAbove(teamId)).includes(subteamId)) throw new TeamError(`${teamLabel(subteam)} already hands work to this team, so it cannot be its sub-team`, 409);
  (await subteamDatabase()).prepare('INSERT OR IGNORE INTO assistant_team_subteams VALUES(?,?,?)').run(teamId, subteamId, new Date().toISOString());
  return listSubteams(teamId);
}

export async function unlinkSubteam(teamId: string, subteamId: string): Promise<AssistantTeam[]> {
  (await subteamDatabase()).prepare('DELETE FROM assistant_team_subteams WHERE team_id=? AND subteam_id=?').run(teamId, subteamId);
  return listSubteams(teamId);
}

/** The linked sub-team a Chief names, by its name (any case) or id. */
export async function findSubteam(teamId: string, name: string): Promise<AssistantTeam> {
  const wanted = name.trim().toLowerCase();
  const found = (await listSubteams(teamId)).find(team => team.id === name.trim() || teamLabel(team).toLowerCase() === wanted);
  if (!found) throw new TeamError(`${name} is not a sub-team of this team: see team_list_subteams`, 404);
  return found;
}
