import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// A cluster can have several teams, so one whose other machine is offline goes straight to the new team's steps, without a warning.
test('an offline machine does not stop a new team: the steps open at once', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [], unreachable: [clusterId] } }));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-new').click();
  await page.getByTestId('team-wizard-back').waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await page.getByTestId('confirm-dialog').isVisible(), false, 'no offline warning');
  await page.getByTestId('team-wizard-back').click();
  assert.deepEqual(await page.locator('.toast-error').allInnerTexts(), [], 'no error');
});
