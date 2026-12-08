import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

test('Channels & Settings lists the host’s clusters under “Shared with”; the administrator ticks one and saves', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const own = (await api<any>(node, auth, 'POST', '/clusters', { name: 'Own cluster' })).body.snapshot.body.clusterId;
  const other = (await api<any>(node, auth, 'POST', '/clusters', { name: 'Other cluster' })).body.snapshot.body.clusterId;
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: own, name: 'Shared team' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const teamId = created.body.team.id;
  const sharedIds = async () => (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/sharing`)).body.clusters.filter((cluster: any) => cluster.shared).map((cluster: any) => cluster.id);

  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId(`team-sidebar-item-${teamId}`).click();
  await page.getByTestId('team-tab-settings').click();
  await page.getByTestId('team-settings-subtab-sharing').click();

  const card = page.getByTestId('team-settings-view').getByTestId('team-sharing');
  await card.waitFor({ state: 'visible' });
  assert.equal(await card.locator('h3').innerText(), 'Shared with');
  assert.deepEqual(await card.locator('label').allInnerTexts(), ['Own cluster · the team\'s own cluster', 'Other cluster']);
  const ownBox = card.getByTestId(`team-share-${own}`), otherBox = card.getByTestId(`team-share-${other}`);
  assert.deepEqual([await ownBox.isChecked(), await ownBox.isDisabled()], [true, true], 'the own cluster is ticked and cannot be unticked');
  assert.deepEqual([await otherBox.isChecked(), await otherBox.isDisabled()], [false, false]);

  await otherBox.check();
  const saving = page.waitForResponse((response: any) => response.url().endsWith(`/api/assistant-teams/${teamId}/sharing`) && response.request().method() === 'PUT');
  await card.getByTestId('team-sharing-save').click();
  assert.equal((await saving).status(), 200);
  assert.deepEqual(await sharedIds(), [own, other], 'the host stores the share');

  // Shown again as saved after the page is loaded anew, and unticking takes it back.
  await page.reload();
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId(`team-sidebar-item-${teamId}`).click();
  await page.getByTestId('team-tab-settings').click();
  await page.getByTestId('team-settings-subtab-sharing').click();
  await otherBox.waitFor({ state: 'visible' });
  assert.equal(await otherBox.isChecked(), true);
  await otherBox.uncheck();
  const unsaving = page.waitForResponse((response: any) => response.url().endsWith(`/api/assistant-teams/${teamId}/sharing`) && response.request().method() === 'PUT');
  await page.getByTestId('team-settings-view').getByTestId('team-sharing-save').click();
  assert.equal((await unsaving).status(), 200);
  assert.deepEqual(await sharedIds(), [own]);
  assert.deepEqual(await page.locator('.toast-error').allInnerTexts(), [], 'no error toast');
});

test('a team reached through a cluster it is shared with offers no Delete; a team of the own cluster on another machine does', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const remote = (id: string, shared: boolean) => ({ id, name: shared ? 'Shared here' : 'Own elsewhere', clusterId: 'c1', clusterName: 'Cluster', hostNodeId: 'host', hostName: 'Host machine', local: false, shared, projectId: 'p1', members: [{ role: 'chief', coordinator: true, name: 'Chief', ready: true }] });
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote('shared-team', true), remote('own-team', false)], unreachable: [] } }));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-item-own-team').click();
  await page.getByRole('heading', { name: 'Own elsewhere', includeHidden: true }).first().waitFor({ state: 'attached' });
  assert.equal(await page.getByTestId('team-delete').count(), 1, 'a team of the own cluster can be deleted from here');
  await page.getByTestId('team-sidebar-item-shared-team').click();
  await page.getByRole('heading', { name: 'Shared here', includeHidden: true }).first().waitFor({ state: 'attached' });
  assert.equal(await page.getByTestId('team-delete').count(), 0, 'a shared team is deleted only from its own cluster');
});
