import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// The team's report link is made in Settings, shown once, accepts a POST, and can be turned off.
test('the report link is made, shown once, takes a report, and is turned off', { timeout: 300_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.getByTestId('team-tab-settings').click();
  await page.getByTestId('team-report-link-make').click();
  const url = page.locator('[data-testid="team-report-link"] .team-link-url').first();
  await url.waitFor({ state: 'visible', timeout: 30_000 });
  const path = new URL(await url.innerText()).pathname;
  assert.match(path, /\/teamreport-[A-Za-z0-9_-]{43}$/);
  const secret = path.slice(path.lastIndexOf('/') + 1);
  const sent = await fetch(`${node.url}/hooks/${secret}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'Deploy finished' });
  // A new team has no members to take the report yet, but the link is known.
  assert.deepEqual({ status: sent.status, body: await sent.json() }, { status: 409, body: { error: 'This team has no members yet' } });
  if (process.env.TR_SHOT) await page.screenshot({ path: process.env.TR_SHOT });

  await page.getByTestId('team-report-link-revoke').click();
  await page.getByTestId('team-report-link-revoke').click();
  await page.getByTestId('team-report-link-make').filter({ hasText: 'Make a report link' }).waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await page.locator('[data-testid="team-report-link"] .team-link-url').count(), 0, 'the link is not shown again');
  assert.equal((await fetch(`${node.url}/hooks/${secret}`, { method: 'POST', body: 'late' })).status, 404);
});
