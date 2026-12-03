import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from './dev-nodes.js';
import { addNodeMembers } from './team-members-fixture.js';

test('a team member can only attach a saved login it is allowed to use', { timeout: 180_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-login-attach-'));
  const environment = await seedDevEnvironment(path.join(root, 'node'), 1), node = environment.nodes[0];
  const child = await startDevNode(environment, node);
  t.after(async () => { await stopDevNode(child); await rm(root, { recursive: true, force: true }); });
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Attach team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  const team = created.body.team;
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map(project => project.id), team.id,
    [{ role: 'lead' }, { role: 'mail' }], 'lead', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });

  const other = node.projects[0].id;
  const seeded = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
    const { BrowserStore } = await import('./src/browser-store.ts');
    const store = new BrowserStore();
    const own = store.createProfile(${JSON.stringify(team.projectId)}, 'Synthetic team login', true);
    const shared = store.createProfile(${JSON.stringify(other)}, 'Synthetic shared login', true);
    store.grantProfileAccess(shared.id, { scope: 'project', projectId: ${JSON.stringify(team.projectId)} });
    const foreign = store.createProfile(${JSON.stringify(other)}, 'Synthetic unrelated login', true);
    store.close();
    console.log(JSON.stringify({ own: own.id, shared: shared.id, foreign: foreign.id }));
  `], { env: { ...process.env, HOME: environment.home, NODE_ENV: 'test', JOINT_BOB_DATA_DIR: node.dataDir } });
  const profiles = JSON.parse(seeded.stdout.trim().split('\n').at(-1)!);

  const base = `/assistant-teams/${team.id}/members/mail`;
  const attach = (profileId: string) => api<any>(node, auth, 'POST', `${base}/logins/attach`, { profileId });
  const refused = await attach(profiles.foreign);
  assert.equal(refused.status, 404, JSON.stringify(refused.body));
  assert.match(refused.body.error, /isn't available to this member/);
  for (const profileId of [profiles.own, profiles.shared]) {
    const accepted = await attach(profileId);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  }
  const connections = await api<any>(node, auth, 'GET', `${base}/connections`);
  assert.deepEqual(connections.body.logins.map((login: any) => login.profileId).sort(), [profiles.own, profiles.shared].sort());
});
