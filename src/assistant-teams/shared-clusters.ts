import type { DatabaseSync } from 'node:sqlite';

// Local scopes are account-bound and cannot be supplied as cluster UUIDs by peers.
export const localTeamScope = (accountId: string) => 'local:' + accountId;
export const isLocalTeamScope = (scope: string) => scope.startsWith('local:');

// A team belongs to one cluster and may be shared with others its host is in. Members of a shared cluster use the team
// exactly as its own cluster's members do. These reads have no imports, so the project and sharing stores can ask them.

// Asked for every project of every list a page loads: reading sqlite_master each time was 3% of a busy Mac's main thread
// (2026-12-11). A table, once made, stays (a rebuild renames its copy into place), so only its existence is kept.
const tables = new WeakMap<DatabaseSync, Set<string>>();
const exists = (db: DatabaseSync, table: string): boolean => {
  const known = tables.get(db);
  if (known?.has(table)) return true;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return false;
  if (known) known.add(table); else tables.set(db, new Set([table]));
  return true;
};
const column = (rows: unknown[]): string[] => rows.map(row => String(Object.values(row as Record<string, unknown>)[0]));

/** The clusters a team is shared with, beyond its own. */
export function sharedClusterIds(db: DatabaseSync, teamId: string): string[] {
  if (!exists(db, 'assistant_team_shared_clusters')) return [];
  return column(db.prepare('SELECT cluster_id FROM assistant_team_shared_clusters WHERE team_id=? ORDER BY cluster_id').all(teamId));
}

/** The clusters whose members may open a team's project: its own first, then those it is shared with. Undefined for an ordinary project. */
export function teamProjectClusterIds(db: DatabaseSync, projectId: string): string[] | undefined {
  if (!exists(db, 'assistant_team_projects')) return undefined;
  const own = db.prepare('SELECT cluster_id FROM assistant_team_projects WHERE project_id=?').get(projectId) as { cluster_id: string } | undefined;
  if (!own) return undefined;
  const team = db.prepare('SELECT id FROM assistant_teams WHERE project_id=?').get(projectId) as { id: string } | undefined;
  return [own.cluster_id, ...team ? sharedClusterIds(db, team.id) : []];
}

/** The teams a cluster's members may use: its own and those shared with it. */
export function teamIdsOfCluster(db: DatabaseSync, clusterId: string): string[] {
  if (!exists(db, 'assistant_teams')) return [];
  const own = column(db.prepare('SELECT id FROM assistant_teams WHERE cluster_id=?').all(clusterId));
  if (!exists(db, 'assistant_team_shared_clusters')) return own;
  return [...own, ...column(db.prepare('SELECT team_id FROM assistant_team_shared_clusters WHERE cluster_id=?').all(clusterId))];
}
