import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// A cluster whose other machine is offline is still offered for a new team, after a warning that it may already have one.
test('an offline machine does not stop a new team: the person is warned and chooses', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [], unreachable: [clusterId] } }));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-new').click();
  const dialog = page.getByTestId('confirm-dialog');
  await dialog.waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await page.locator('#confirmTitle').innerText(), 'A machine of this cluster is offline');
  await page.getByTestId('confirm-cancel-button').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.locator('.toast-error').allInnerTexts(), [], 'no "already has a team" error');
});
