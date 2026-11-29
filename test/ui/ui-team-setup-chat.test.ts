import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

test('New team creates the team with a Chief and opens its chat with the setup request', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Synthetic setup' });
  assert.equal(cluster.status, 201);
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-new').click();
  await page.waitForFunction(() => (document.querySelector('[data-testid="team-select"]') as HTMLSelectElement | null)?.value, undefined, { timeout: 90_000 });
  const teamId = await page.getByTestId('team-select').inputValue();
  await page.getByTestId('team-live-view').waitFor();
  const agents = await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/agents`);
  assert.deepEqual(agents.body.agents.map((agent: any) => [agent.role, agent.coordinator]), [['chief', true]]);
  let requests = await api<any>(node, auth, 'GET', `/team-hub/${teamId}/requests`);
  for (let attempt = 0; attempt < 120 && !requests.body.requests.length; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    requests = await api<any>(node, auth, 'GET', `/team-hub/${teamId}/requests`);
  }
  assert.deepEqual(requests.body.requests.map((request: any) => request.text), ['Help me set up this team.']);
});
