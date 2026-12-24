import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// Channels & Settings links another team on this machine as a sub-team, and removes it again.
test('Sub-teams in Channels & Settings: add a team on this machine, then remove it', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = (await api<any>(node, auth, 'POST', '/clusters', { name: 'Sub-team cluster' })).body.snapshot.body.clusterId;
  const main = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster, name: 'Contigos' })).body.team.id;
  const rnd = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster, name: 'RnD' })).body.team.id;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId(`team-sidebar-item-${main}`).click();
  await page.getByTestId('team-tab-settings').click();
  await page.getByTestId('team-settings-subtab-sharing').click();

  const card = page.getByTestId('team-settings-view').getByTestId('team-subteams');
  await card.getByText('No sub-team yet.').waitFor({ timeout: 60_000 });
  assert.deepEqual(await card.getByTestId('team-subteam-pick').locator('option').allInnerTexts(), ['RnD']);
  await card.getByTestId('team-subteam-add').click();
  await card.getByTestId(`team-subteam-${rnd}`).waitFor();
  assert.deepEqual((await api<any>(node, auth, 'GET', `/assistant-teams/${main}/subteams`)).body.subteams.map((team: any) => team.name), ['RnD']);
  assert.deepEqual((await api<any>(node, auth, 'GET', `/assistant-teams/${rnd}/subteams`)).body.candidates, [], 'the sub-team cannot take its own team as a sub-team');

  const remove = card.getByTestId(`team-subteam-remove-${rnd}`);
  await remove.click(); await remove.click();
  await card.getByText('No sub-team yet.').waitFor();
  assert.deepEqual((await api<any>(node, auth, 'GET', `/assistant-teams/${main}/subteams`)).body.subteams, []);
});
