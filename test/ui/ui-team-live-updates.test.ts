import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
import { addNodeMembers } from '../team-members-fixture.js';

// A phone put away, a network change or a restarting server drops the update stream of the machine that hosts the team.
test('the host view of a team chat stays current after its live updates drop, and follows them again', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Live team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  const teamId = created.body.team.id;
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map((p: any) => p.id), teamId,
    [{ role: 'qa' }], 'qa', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  let down = true;
  await page.route(`**/api/assistant-teams/${teamId}/events`, route => down ? route.fulfill({ status: 503, json: { error: 'This node is starting' } }) : route.continue());
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  const dropped = page.waitForResponse(response => response.url().endsWith(`/api/assistant-teams/${teamId}/events`) && response.status() === 503, { timeout: 90_000 });
  await page.goto(`${node.url}/?team=${teamId}&tab=live`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await dropped;
  // Said by somebody else after the drop: it shows without anyone reselecting the team.
  assert.equal((await api(node, auth, 'POST', `/team-hub/${teamId}/assign`, { role: 'qa', message: 'Arrives after the drop' })).status, 200);
  await page.getByTestId('team-work-requests').getByText('Arrives after the drop').waitFor({ timeout: 15_000 });
  down = false;
  await page.waitForResponse(response => response.url().endsWith(`/api/assistant-teams/${teamId}/events`) && response.status() === 200, { timeout: 20_000 });
});
