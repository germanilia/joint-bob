import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterV2Database } from '../src/cluster-v2-store.js';
import { requireClusterMember } from '../src/assistant-teams/access.js';
import { listTeams, teamDatabase } from '../src/assistant-teams/store.js';
import { operate } from '../src/server/routes/assistant-teams.js';
import { fixture } from './assistant-team-fixture.js';

// A database from before keeps its teams; the rule of one team per cluster and host goes. Runs first: the table is made once per process.
test('an older team table loses its one-team-per-cluster rule and keeps its teams', async () => {
  const db = await clusterV2Database();
  db.exec(`CREATE TABLE assistant_teams (
    id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, host_node_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE,
    executor_account_id TEXT NOT NULL, settings TEXT NOT NULL, revision INTEGER NOT NULL, UNIQUE(cluster_id,host_node_id))`);
  db.prepare('INSERT INTO assistant_teams VALUES(?,?,?,?,?,?,?)').run('old-team', 'c1', 'h1', 'p1', 'a1', '{"askThreshold":0.8,"actThreshold":0.95}', 3);
  await teamDatabase();
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name='assistant_teams'").get() as { sql: string }).sql;
  assert.doesNotMatch(sql.replace(/\s/g, ''), /UNIQUE\(cluster_id,host_node_id\)/);
  assert.deepEqual({ ...db.prepare('SELECT id, cluster_id, revision, name FROM assistant_teams WHERE id=?').get('old-team') }, { id: 'old-team', cluster_id: 'c1', revision: 3, name: null });
  db.prepare("INSERT INTO assistant_teams (id,cluster_id,host_node_id,project_id,executor_account_id,settings,revision) VALUES('second','c1','h1','p2','a1','{}',1)").run();
  db.prepare("DELETE FROM assistant_teams WHERE cluster_id='c1'").run();
});

test('a cluster can have several teams, each in its own project', async () => {
  const f = await fixture();
  const actor = await requireClusterMember(f.session, f.team.clusterId);
  const { team: second } = await operate(actor, 'create', { name: 'Second' }) as { team: { id: string; projectId: string; clusterId: string } };
  assert.equal(second.clusterId, f.team.clusterId);
  assert.notEqual(second.projectId, f.team.projectId);
  const { team: third } = await operate(actor, 'create', { name: 'Third' }) as { team: { id: string } };
  assert.deepEqual((await listTeams(actor)).map(team => team.id), [f.team.id, second.id, third.id]);
});
