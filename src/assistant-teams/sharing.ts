import { asNode } from '../account-context.js';
import { getClusterNode } from '../cluster.js';
import { getSharingCluster } from '../cluster-sharing-policy.js';
import { registerLocalSharingResource, updateResourceSharing } from '../cluster-sharing.js';
import { setWorkspaceSharing, workspaceSharingDestinations } from '../workspace-sharing.js';
import { isLocalTeamScope, teamMembershipRevision } from './access.js';
import { sharedClusterIds } from './shared-clusters.js';
import { announceTeamChange, getTeam, teamDatabase, TeamError } from './store.js';

// A team can be shared with other clusters its host machine is in. Their members then use it as its own cluster's members do:
// each is still admitted only through the verified membership of one of those clusters (access.ts). The team's project and
// workspace are shared with the same clusters, so its conversations reach their machines; unsharing takes them away again
// and deletes nothing on the host.

export interface TeamSharing { clusters: { id: string; name: string; own: boolean; shared: boolean }[] }

/** The host's clusters, each with whether the team is shared with it. Only a cluster whose signed membership names this machine is offered. */
export async function teamSharing(teamId: string): Promise<TeamSharing> {
  const team = await getTeam(teamId), db = await teamDatabase(), local = (await getClusterNode()).id;
  const shared = sharedClusterIds(db, teamId);
  const clusters = isLocalTeamScope(team.clusterId) ? [] : [{ id: team.clusterId, name: getSharingCluster(db, team.clusterId).name, own: true, shared: true }];
  for (const cluster of asNode(() => workspaceSharingDestinations(db, local).clusters)) {
    if (cluster.id === team.clusterId || !await hostIsMember(cluster.id)) continue;
    clusters.push({ id: cluster.id, name: cluster.name, own: false, shared: shared.includes(cluster.id) });
  }
  return { clusters };
}
const hostIsMember = (clusterId: string): Promise<boolean> => teamMembershipRevision(clusterId).then(() => true, () => false);

/** Replaces the clusters a team is shared with. Its own cluster always stays; any other must be one the host is a verified member of. */
export async function setTeamSharing(teamId: string, clusterIds: string[]): Promise<TeamSharing> {
  const team = await getTeam(teamId), db = await teamDatabase(), local = (await getClusterNode()).id;
  if (team.hostNodeId !== local) throw new TeamError('A team is shared from the machine that hosts it', 403);
  if (!isLocalTeamScope(team.clusterId) && !clusterIds.includes(team.clusterId)) throw new TeamError('A team always stays in its own cluster', 400);
  const offered = (await teamSharing(teamId)).clusters.map(cluster => cluster.id);
  if (clusterIds.some(id => !offered.includes(id))) throw new TeamError('The team machine is not a member of that cluster', 403);
  const workspace = db.prepare('SELECT workspace_id id FROM projects WHERE id=?').get(team.projectId) as { id: string };
  db.exec('SAVEPOINT team_sharing');
  try {
    db.prepare('DELETE FROM assistant_team_shared_clusters WHERE team_id=?').run(teamId);
    const insert = db.prepare('INSERT INTO assistant_team_shared_clusters VALUES(?,?)');
    for (const id of clusterIds) if (id !== team.clusterId) insert.run(teamId, id);
    // The team's workspace and project follow: its conversations are read on the shared clusters' machines too.
    asNode(() => setWorkspaceSharing(db, local, workspace.id, { clusterIds, nodeIds: [], relayIds: [] }));
    const policy = registerLocalSharingResource(db, local, { kind: 'project', id: team.projectId });
    updateResourceSharing(db, local, 'project', team.projectId, policy.generation, clusterIds.map(clusterId => ({ clusterId, projectId: null })));
    db.exec('RELEASE team_sharing');
  } catch (error) { db.exec('ROLLBACK TO team_sharing; RELEASE team_sharing'); throw error; }
  announceTeamChange(teamId);
  return teamSharing(teamId);
}
