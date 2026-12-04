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
  for (const step of ['team-wizard-next', 'team-wizard-next', 'team-wizard-create']) await page.getByTestId(step).click();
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

test('the phone New menu creates a team, and the Teams tab switches back to it', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api(node, auth, 'POST', '/clusters', { name: 'Phone setup' });
  assert.equal(cluster.status, 201);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('phone-tab-inbox').click();
  await page.getByTestId('phone-new-button').click();
  await page.getByTestId('workspace-new-team').click({ timeout: 5_000 });
  for (const step of ['team-wizard-next', 'team-wizard-next', 'team-wizard-create']) await page.getByTestId(step).click();
  await page.getByTestId('team-live-view').waitFor();
  const teamId = await page.getByTestId('team-select').inputValue();
  assert.ok(teamId);
  const teamsTab = page.getByTestId('phone-tab-teams');
  assert.equal(await teamsTab.getAttribute('aria-current'), 'page');

  await page.getByTestId('phone-tab-inbox').click();
  await page.getByTestId('focus-controls-button').click();
  await page.getByTestId('focus-control-center').click();
  await page.getByTestId('control-chat').waitFor();
  assert.equal(await teamsTab.getAttribute('aria-current'), null);
  assert.equal(await page.getByTestId('team-select').inputValue(), '');
  await page.getByTestId('phone-tab-projects').click();
  await teamsTab.click();
  await page.getByTestId('team-live-view').waitFor();
  assert.equal(await page.getByTestId('team-select').inputValue(), teamId);
  assert.equal(await teamsTab.getAttribute('aria-current'), 'page');
});

test('the phone Teams tab lets you choose among multiple teams', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const teams = new Map<string, string>();
  for (const name of ['Phone design team', 'Phone support team']) {
    const cluster = await api<{ snapshot: { body: { clusterId: string } } }>(node, auth, 'POST', '/clusters', { name });
    assert.equal(cluster.status, 201);
    const created = await api<{ team: { id: string } }>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
    assert.equal(created.status, 201);
    teams.set(name, created.body.team.id);
  }
  await page.setViewportSize({ width: 320, height: 700 });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  const teamsTab = page.getByTestId('phone-tab-teams');
  await teamsTab.click();
  const chooser = page.getByTestId('choice-dialog');
  await chooser.getByText('Phone design team', { exact: true }).waitFor();
  await chooser.getByText('Phone support team', { exact: true }).click();
  await chooser.getByTestId('choice-accept-button').click();
  await page.getByTestId('team-live-view').waitFor();
  assert.equal(await page.getByTestId('team-select').inputValue(), teams.get('Phone support team'));
  assert.equal(await teamsTab.getAttribute('aria-current'), 'page');
});
