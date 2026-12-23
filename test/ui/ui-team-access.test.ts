import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { openNodeDatabase } from '../../src/node-database.js';
import { api, signIn } from '../dev-nodes.js';
import { chromeExecutable } from './launch-chrome.js';
import { nativeUiFixture } from './native-ui-fixture.js';

// A synthetic website to sign in to; nothing leaves this machine.
async function website(t: test.TestContext): Promise<string> {
  const server = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<h1>Synthetic inbox</h1>'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
}

test('access cards in the team chat leave the member with one working key and a free sign-in', { timeout: 240_000 }, async t => {
  const site = await website(t);
  const executable = await chromeExecutable();
  const { page, environment, node } = await nativeUiFixture(t, () => ({ JOINT_BOB_BROWSER_EXECUTABLE: executable }));
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Access team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  const teamId = created.body.team.id;
  const { addNodeMembers } = await import('../team-members-fixture.js');
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map((p: any) => p.id), teamId,
    [{ role: 'lead' }, { role: 'mail' }], 'lead', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  await api(node, auth, 'GET', `/assistant-teams/${teamId}/access-requests`);
  const ask = (fields: Record<string, unknown>) => {
    const id = randomUUID(), createdAt = new Date().toISOString();
    const record = { id, teamId, assignmentId: 'synthetic', rootId: 'synthetic', requestedByRole: 'lead', targetRole: 'mail', why: 'Read the mail.', state: 'pending', createdAt, ...fields };
    const db = openNodeDatabase(path.join(node.dataDir, 'node.db'));
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('INSERT INTO assistant_team_access_requests (id, team_id, state, record, created_at) VALUES (?,?,?,?,?)').run(id, teamId, 'pending', JSON.stringify(record), createdAt);
    db.close();
    return id;
  };
  const connections = async () => (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/members/mail/connections`)).body;
  const requestState = async (id: string) => (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/access-requests`)).body.requests.find((item: any) => item.id === id).state;

  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId(`team-sidebar-item-${teamId}`).click();
  await page.getByTestId('team-work').waitFor({ state: 'visible' });

  const sendKey = async (label: string, value: string) => {
    const id = ask({ kind: 'secret', label, variableNames: ['MAIL_TOKEN'] });
    const card = page.getByTestId(`team-access-card-${id}`);
    await card.locator('input[data-var-name="MAIL_TOKEN"]').fill(value);
    await page.getByTestId(`team-access-grant-${id}`).click();
    await card.waitFor({ state: 'detached' });
    assert.equal(await requestState(id), 'granted');
  };
  await sendKey('Mail key', 'synthetic-broken');
  await sendKey('Mail key again', 'synthetic-good');
  assert.deepEqual((await connections()).attachedSecrets.map((secret: any) => secret.label), ['Mail key again'], 'the second key took the place of the first');

  // An unfilled sign-in form is a warning: an error toast would also send an error report.
  await page.evaluate(async id => { await (await import('/app/control-team-modals.js' as string)).openMemberConnectionsModal(id, 'mail'); }, teamId);
  await page.getByTestId('team-conn-tab-browser').click();
  await page.getByTestId('team-login-start').click();
  const unfilled = page.locator('.toast').filter({ hasText: 'Pick a preset or enter a session name and URL.' });
  await unfilled.waitFor();
  assert.equal(await unfilled.getAttribute('data-severity'), 'warning');
  await page.getByTestId('team-modal-close').click();

  const loginId = ask({ kind: 'browser_login', label: 'Synthetic inbox', url: site });
  const dialog = page.getByTestId('team-inline-browser-modal');
  await page.getByTestId(`team-access-grant-${loginId}`).click();
  await dialog.waitFor();
  await dialog.getByTestId('team-modal-close').click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(1000);
  assert.equal(await requestState(loginId), 'pending', 'closing the popup is not a sign-in');
  // The member's connections start and reopen a login without an access card.
  await page.evaluate(async id => { await (await import('/app/control-team-modals.js' as string)).openMemberConnectionsModal(id, 'mail'); }, teamId);
  const panel = page.getByTestId('team-connections-modal');
  await panel.getByTestId('team-conn-tab-browser').click();
  await panel.getByTestId('team-login-label').fill('Second inbox');
  await panel.getByTestId('team-login-url').fill(site);
  await panel.getByTestId('team-login-start').click();
  await dialog.waitFor();
  await dialog.getByTestId('team-browser-done').click();
  await dialog.waitFor({ state: 'detached' });
  const second = (await connections()).logins.find((item: any) => item.label === 'Second inbox');
  assert.equal(second?.state, 'idle');
  await panel.getByTestId(`team-login-open-${second.profileId}`).click();
  await dialog.waitFor();
  await dialog.getByTestId('team-browser-done').click();
  await dialog.waitFor({ state: 'detached' });
  await panel.getByTestId('team-modal-close').click();

  await page.getByTestId(`team-access-grant-${loginId}`).click();
  await dialog.waitFor();
  await dialog.getByTestId('team-browser-done').click();
  await dialog.waitFor({ state: 'detached' });
  await page.getByTestId(`team-access-card-${loginId}`).waitFor({ state: 'detached' });
  assert.equal(await requestState(loginId), 'granted');
  const granted = (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/access-requests`)).body.requests.find((item: any) => item.id === loginId);
  const login = (await connections()).logins.find((item: any) => item.profileId === granted.resourceId);
  assert.equal(login?.state, 'idle', `the signed-in browser is closed, so the member's work can open the login: ${JSON.stringify(login)}`);

  // Deleting the member's own conversation drops its grants while the login stays attached.
  const base = `/assistant-teams/${teamId}/members/mail/logins`;
  const dropGrants = () => {
    const db = openNodeDatabase(path.join(node.dataDir, 'node.db'));
    db.exec('PRAGMA busy_timeout=5000');
    assert.ok(db.prepare("DELETE FROM browser_profile_grants WHERE profileId=? AND scope='conversation'").run(granted.resourceId).changes);
    db.close();
  };
  dropGrants();
  const opened = await api<any>(node, auth, 'POST', `${base}/${granted.resourceId}/open`, {});
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  await api(node, auth, 'POST', `${base}/${granted.resourceId}/signed-in`, {});
  dropGrants();
  const again = await api<any>(node, auth, 'POST', base, { label: 'Synthetic inbox', url: site });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.deepEqual(problems, []);
});
