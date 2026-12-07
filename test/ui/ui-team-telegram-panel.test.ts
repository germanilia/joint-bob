import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// The team's Telegram panel saves whether the team answers only what is addressed to it.
test('the Telegram panel saves whether the team answers only messages addressed to it', { timeout: 300_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.getByTestId('team-tab-telegram').click();
  const choice = page.getByTestId('team-telegram-listening');
  await choice.waitFor({ state: 'visible', timeout: 60_000 });
  assert.match(await page.locator('.team-telegram').first().innerText(), /Connect the team's bot first/, 'without a bot the panel says what comes first');
  await page.getByTestId('team-telegram-listening-addressed').check();
  const listening = async () => (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/telegram`)).body.listening;
  for (let i = 0; i < 50 && await listening() !== 'addressed'; i++) await page.waitForTimeout(200);
  assert.equal(await listening(), 'addressed');
  await page.getByTestId('team-telegram-listening-addressed').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('team-telegram-listening-addressed').isChecked(), true, 'shown as saved after the panel is drawn again');
  if (process.env.TG_SHOT) { await choice.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.TG_SHOT }); }
});
