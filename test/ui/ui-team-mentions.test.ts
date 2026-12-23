import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// "@" in the team's message box lists its members; a message that starts with @role goes to that member.
test('typing @ picks a team member and sends the message to it', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'remote-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Chief', coordinator: true, ready: true }, { role: 'qa', name: 'Quinn', coordinator: false, ready: true }, { role: 'developer', name: 'Dev', coordinator: false, ready: true }] };
  const bodies: any[] = [];
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote], unreachable: [] } }));
  await page.route('**/api/team-hub/remote-team/requests', (route: any) => route.fulfill({ json: { requests: [] } }));
  await page.route('**/api/team-hub/remote-team/proposals', (route: any) => route.fulfill({ json: { proposals: [] } }));
  await page.route('**/api/team-hub/remote-team/assign', (route: any) => { bodies.push(route.request().postDataJSON()); return route.fulfill({ json: { request: null } }); });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-item-remote-team').click();
  const box = page.getByTestId('team-work-message'), list = page.getByTestId('team-mentions');
  await box.waitFor({ state: 'visible', timeout: 60_000 });

  await box.click();
  await box.pressSequentially('@');
  await list.waitFor({ state: 'visible' });
  assert.deepEqual(await list.locator('.team-mention').evaluateAll(nodes => nodes.map(n => n.firstChild!.textContent)), ['@chief', '@qa', '@developer']);
  await box.pressSequentially('q');
  assert.deepEqual(await list.locator('.team-mention').evaluateAll(nodes => nodes.map(n => n.firstChild!.textContent)), ['@qa']);
  await box.press('Enter');
  assert.equal(await box.inputValue(), '@qa ', 'Enter picks the member and does not send');
  assert.equal(await list.isVisible(), false);
  assert.equal(bodies.length, 0);
  await box.pressSequentially('check PR 12');
  await box.press('Enter');
  await page.waitForFunction(() => !(document.querySelector('[data-testid="team-work-message"]') as HTMLTextAreaElement).value);
  for (let i = 0; i < 50 && !bodies.length; i++) await page.waitForTimeout(100);
  assert.deepEqual(bodies[0], { role: 'qa', message: 'check PR 12' });

  await box.fill('@chief plan the release');
  await page.getByTestId('team-work-send').click();
  for (let i = 0; i < 50 && bodies.length < 2; i++) await page.waitForTimeout(100);
  assert.deepEqual(bodies[1], { role: null, message: 'plan the release' }, 'the Chief is reached as with no one chosen');
});
