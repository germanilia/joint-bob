import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// The paperclip in a team's chat attaches files; they show above the box and travel with the message.
test('a file attached in the team chat is sent with the message', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'remote-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Chief', coordinator: true, ready: true }, { role: 'qa', name: 'Quinn', coordinator: false, ready: true }] };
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
  const box = page.getByTestId('team-work-message');
  await box.waitFor({ state: 'visible', timeout: 60_000 });
  assert.equal(await page.getByTestId('team-attach').isVisible(), true, 'the paperclip is beside the box');

  const setup = '# Setup\n\nYou are the qa member.\n';
  await page.getByTestId('team-file-input').setInputFiles([{ name: 'setup.md', mimeType: 'text/markdown', buffer: Buffer.from(setup) }, { name: 'extra.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  const chips = page.getByTestId('team-files').locator('.team-file');
  assert.deepEqual(await chips.evaluateAll(nodes => nodes.map(n => n.firstChild!.textContent)), ['setup.md', 'extra.txt']);
  await chips.nth(1).locator('.team-file-remove').click();
  assert.equal(await chips.count(), 1, 'a chosen file can be removed before sending');

  await box.fill('@qa add the members in this file');
  await page.getByTestId('team-work-send').click();
  for (let i = 0; i < 50 && !bodies.length; i++) await page.waitForTimeout(100);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].role, 'qa');
  assert.equal(bodies[0].message, 'add the members in this file');
  assert.deepEqual(bodies[0].files.map((f: any) => [f.name, f.mimeType, Buffer.from(f.data, 'base64').toString()]), [['setup.md', 'text/markdown', setup]]);
  assert.equal(await page.getByTestId('team-files').isVisible(), false, 'the files leave the box once sent');

  // A file on its own is sent with words that name it.
  await page.getByTestId('team-file-input').setInputFiles([{ name: 'only.md', mimeType: 'text/markdown', buffer: Buffer.from('y') }]);
  await page.getByTestId('team-work-send').click();
  for (let i = 0; i < 50 && bodies.length < 2; i++) await page.waitForTimeout(100);
  assert.equal(bodies[1].message, 'See the attached file.');
});
