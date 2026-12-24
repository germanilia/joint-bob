import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// A pressed button in a team's chat shows that it is working and takes no second press until its action is done.
test('a pressed chat button shows it is working and cannot be pressed twice', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'remote-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Chief', coordinator: true, ready: true }] };
  const stopped = { id: 'c1d2e3'.padEnd(64, '0'), shortId: 'c1d2e3', text: 'Check the release', requestedBy: 'x', chatId: 'browser', createdAt: new Date().toISOString(), browser: true, state: 'stopped',
    assignments: [{ role: 'chief', state: 'uncertain', delegated: false, reason: 'dispatch_outcome_unknown', conversationId: null, result: null }] };
  const cancels: unknown[] = [];
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote], unreachable: [] } }));
  await page.route('**/api/team-hub/remote-team/requests', (route: any) => route.fulfill({ json: { requests: [stopped] } }));
  await page.route('**/api/team-hub/remote-team/cancel', async (route: any) => {
    cancels.push(route.request().postDataJSON());
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await route.fulfill({ json: { ok: true } }).catch(() => {});
  });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-item-remote-team').click();
  const dismiss = page.getByTestId('team-work-cancel-c1d2e3');
  await dismiss.waitFor({ state: 'visible', timeout: 60_000 });
  await dismiss.click();
  assert.equal(await dismiss.getAttribute('aria-busy'), 'true', 'the button shows it is working');
  assert.equal(await dismiss.isDisabled(), true);
  await dismiss.click({ force: true }).catch(() => {});
  if (process.env.TB_SHOT) await page.screenshot({ path: process.env.TB_SHOT });
  await page.waitForFunction(() => document.querySelector('[data-testid="team-work-cancel-c1d2e3"]')?.getAttribute('aria-busy') !== 'true', undefined, { timeout: 30_000 });
  assert.equal(cancels.length, 1, 'one press, one request');
});
