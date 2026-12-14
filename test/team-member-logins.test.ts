import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openNodeDatabase } from '../src/node-database.js';
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from './dev-nodes.js';

test('a login name another member of the team uses is refused in words, and the member\'s own name reopens its login', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-member-logins-'));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const env = await seedDevEnvironment(root, 1), node = env.nodes[0];
    server = await startDevNode(env, node, { JOINT_BOB_BROWSER_EXECUTABLE: '/missing/browser' });
    const auth = await signIn(env, node);
    const call = (method: string, route: string, body?: unknown) => api<any>(node, auth, method, route, body);
    const cluster = await call('POST', '/clusters', { name: 'Login team' });
    const team = (await call('POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team;
    const member = async (role: string) => (await call('POST', `/assistant-teams/${team.id}/chief`, { mode: 'create', name: role, role })).body.assistantId as string;
    await member('chat');
    const mailId = await member('mail');
    await call('GET', `/assistant-teams/${team.id}/members/mail/connections`);

    const addProfile = (label: string) => {
      const id = randomUUID(), now = new Date().toISOString();
      const db = openNodeDatabase(path.join(node.dataDir, 'node.db'));
      db.exec('PRAGMA busy_timeout=5000');
      db.prepare("INSERT INTO browser_profiles (id, projectId, label, createdAt, updatedAt, stateEncrypted, persistent) VALUES (?,?,?,?,?,'',1)").run(id, team.projectId, label, now, now);
      db.close();
      return id;
    };
    const mailLogin = addProfile('Synthetic inbox');
    addProfile('Synthetic chat');
    const db = openNodeDatabase(path.join(node.dataDir, 'node.db'));
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('INSERT INTO personal_assistant_logins (assistant_id, profile_id, created_at) VALUES (?,?,?)').run(mailId, mailLogin, new Date().toISOString());
    db.close();

    const logins = `/assistant-teams/${team.id}/members/mail/logins`;
    const taken = await call('POST', logins, { label: 'Synthetic chat', url: 'https://example.com' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error, 'This team already has a saved login named "Synthetic chat". Choose another name, or attach the saved login.');
    const again = await call('POST', logins, { label: 'Synthetic inbox', url: 'https://example.com' });
    assert.equal(again.status, 503);
    assert.match(again.body.error, /Browser executable unavailable/, "the member's own login is reopened (this machine has no browser to show it in)");
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test('a login name already in use is a warning, with no error report', async () => {
  for (const file of ['public/app/control-team-modals.js', 'public/app/control-team-work.js']) {
    const source = await readFile(file, 'utf8');
    assert.match(source, /\/logins`, \{\s*method: 'POST',\s*quietStatuses: \[409\]/, file);
    assert.match(source, /toast\(err\.cause\.message, 8000, 'warning'\)/, file);
  }
});
