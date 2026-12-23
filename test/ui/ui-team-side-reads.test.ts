import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// 2026-12-12: through a 30–120 KB/s link to the Contigos relay, a team chat stayed on "Loading the conversation…"
// because it waited for its three side lists as well as the conversation itself.
test('a team conversation shows while its side lists have not answered, and an unchanged read comes back as a 304', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'remote-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Chief', coordinator: true, ready: true }] };
  const done = { id: 'a1b2c3'.padEnd(64, '0'), shortId: 'a1b2c3', text: 'Summarise the release notes', requestedBy: 'x', chatId: 'browser', createdAt: new Date().toISOString(), browser: true, state: 'done',
    assignments: [{ role: 'chief', state: 'done', delegated: false, reason: null, conversationId: null, result: 'Done.' }] };
  const held: any[] = [];
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote], unreachable: [] } }));
  await page.route('**/api/team-hub/remote-team/requests', (route: any) => route.fulfill({ json: { requests: [done] } }));
  for (const side of ['proposals', 'automations', 'access-requests']) await page.route(`**/api/team-hub/remote-team/${side}`, (route: any) => { held.push(route); });
  t.after(() => Promise.all(held.map(route => route.abort().catch(() => {}))));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-item-remote-team').click();
  await page.getByText('Summarise the release notes').first().waitFor({ state: 'visible', timeout: 30_000 });
  assert.ok(held.length >= 3, 'the side lists were asked for and are still unanswered');
  assert.equal(await page.getByText('Loading the conversation…').count(), 0);

  const statuses: number[] = [];
  page.on('response', (response: any) => { if (new URL(response.url()).pathname === '/api/health') statuses.push(response.status()); });
  const [first, second] = await page.evaluate(async () => {
    const { api } = await import('/app/api.js');
    return [await api('/api/health'), await api('/api/health')];
  });
  assert.deepEqual(second, first, 'the 304 gives back the kept answer');
  assert.deepEqual(statuses, [200, 304], 'the browser lets the 304 through to the page');
});
