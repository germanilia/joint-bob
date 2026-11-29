import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

test('send, stop and run again in the team chat', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Send team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  const { addNodeMembers } = await import('../team-members-fixture.js');
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map((p: any) => p.id), created.body.team.id,
    [{ role: 'lead' }, { role: 'qa' }], 'lead', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/?team=${created.body.team.id}&tab=live`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-role"] option').length === 2);
  await page.getByTestId('team-work-role').selectOption('qa');
  await page.getByTestId('team-work-message').fill('Check the sign-in page');
  // Enter sends from a keyboard.
  await page.getByTestId('team-work-message').press('Enter');
  const row = page.locator('[data-testid="team-work-requests"] article[data-state="stopped"]');
  await row.waitFor();
  assert.match(await row.innerText(), /Check the sign-in page/);
  assert.match(await row.innerText(), /qa: (its machine or model was not ready|stopped without a result)/);
  assert.equal(await page.getByTestId('team-work-message').inputValue(), '');
  const id = (await row.getAttribute('title'))!.split(' ')[0].slice(1);
  await page.getByTestId(`team-work-cancel-${id}`).click();
  await page.locator('[data-testid="team-work-requests"] article[data-state="cancelled"]').waitFor();
  await page.getByTestId(`team-work-retry-${id}`).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 2);
  // Oldest first: the cancelled one stays above the one run again.
  assert.equal(await page.locator('[data-testid="team-work-requests"] article').first().getAttribute('data-state'), 'cancelled');
});
