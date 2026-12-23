import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { openNodeDatabase } from '../../src/node-database.js';
import { api, signIn } from '../dev-nodes.js';
import { nativeUiFixture } from './native-ui-fixture.js';

test('a login name another member uses is a warning in the sign-in form and the access card, with no error report', { timeout: 240_000 }, async t => {
  // The refusal comes before any browser starts, so the node is given none.
  const { page, environment, node } = await nativeUiFixture(t, () => ({ JOINT_BOB_BROWSER_EXECUTABLE: '/missing/browser' }));
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Login names' });
  const team = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team;
  const { addNodeMembers } = await import('../team-members-fixture.js');
  const members = await addNodeMembers((method, route, body) => api<any>(node, auth, method, route, body), node.projects.map((p: any) => p.id), team.id,
    [{ role: 'lead' }, { role: 'mail' }], 'lead', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  await api(node, auth, 'GET', `/assistant-teams/${team.id}/access-requests`);
  await api(node, auth, 'GET', `/assistant-teams/${team.id}/members/mail/connections`);

  const NAME = 'Synthetic chat', URL = 'https://example.com/';
  const cardId = randomUUID(), profileId = randomUUID(), now = new Date().toISOString();
  const record = { id: cardId, teamId: team.id, assignmentId: 'synthetic', rootId: 'synthetic', requestedByRole: 'lead', targetRole: 'mail', kind: 'browser_login', label: NAME, url: URL, why: 'Read the chat.', state: 'pending', createdAt: now };
  // A direct write beside the running node can be refused at once, whatever the busy timeout.
  const write = async (sql: string, ...values: string[]) => {
    for (let attempt = 0; ; attempt++) {
      const db = openNodeDatabase(path.join(node.dataDir, 'node.db'));
      try { db.exec('PRAGMA busy_timeout=5000'); db.prepare(sql).run(...values); return; }
      catch (error) { if (attempt === 9 || !/locked/.test(String(error))) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      finally { db.close(); }
    }
  };
  await write("INSERT INTO browser_profiles (id, projectId, label, createdAt, updatedAt, stateEncrypted, persistent) VALUES (?,?,?,?,?,'',1)", profileId, team.projectId, NAME, now, now);
  await write('INSERT INTO personal_assistant_logins (assistant_id, profile_id, created_at) VALUES (?,?,?)', members.lead.id, profileId, now);
  await write('INSERT INTO assistant_team_access_requests (id, team_id, state, record, created_at) VALUES (?,?,?,?,?)', cardId, team.id, 'pending', JSON.stringify(record), now);

  const problems: string[] = [], reports: string[] = [], refusals: number[] = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/api/client-errors')) reports.push(JSON.parse(request.postData() ?? '{}').message); });
  page.on('response', response => { if (response.url().endsWith('/members/mail/logins')) refusals.push(response.status()); });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId(`team-sidebar-item-${team.id}`).click();
  await page.getByTestId('team-work').waitFor({ state: 'visible' });

  const message = `This team already has a saved login named "${NAME}". Choose another name, or attach the saved login.`;
  const toasts = page.locator('.toast').filter({ hasText: 'already has a saved login' });
  const expectWarning = async (surface: string, button: string, refused: number) => {
    const answered = page.waitForResponse(response => response.url().endsWith('/members/mail/logins'));
    await page.getByTestId(button).click();
    await (await answered).finished();
    // The page enables the button only after it has handled the refusal, so any toast or report has been raised by then.
    await page.waitForFunction(id => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.disabled === false, button);
    await toasts.waitFor();
    assert.equal(await toasts.locator('.toast-message').textContent(), message, surface);
    assert.equal(await toasts.getAttribute('data-severity'), 'warning', surface);
    assert.equal(await page.locator('.toast[data-severity="error"]').count(), 0, `${surface}: no error toast`);
    assert.deepEqual(refusals, Array(refused).fill(409), `${surface}: the server refused it`);
    assert.deepEqual(reports, [], `${surface}: no error report`);
    assert.equal(await page.getByTestId('team-inline-browser-modal').count(), 0, `${surface}: no sign-in browser`);
    await toasts.getByTestId('toast-close-button').click();
    await toasts.waitFor({ state: 'detached' });
  };

  await expectWarning('access card', `team-access-grant-${cardId}`, 1);

  await page.evaluate(async id => { await (await import('/app/control-team-modals.js' as string)).openMemberConnectionsModal(id, 'mail'); }, team.id);
  await page.getByTestId('team-conn-tab-browser').click();
  await page.getByTestId('team-login-label').fill(NAME);
  await page.getByTestId('team-login-url').fill(URL);
  await expectWarning('sign-in form', 'team-login-start', 2);
  assert.equal(await page.getByTestId('team-login-label').inputValue(), NAME, 'what was typed is kept');

  // Control: a real failure of the same request is still an error with a report, so the counter above does count.
  await page.route('**/members/mail/logins', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Synthetic failure"}' }));
  const reported = page.waitForRequest(request => request.url().endsWith('/api/client-errors'));
  await page.getByTestId('team-login-start').click();
  await reported;
  assert.match(reports.join('\n'), /Synthetic failure/);
  assert.deepEqual(problems, []);
});
