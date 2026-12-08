import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// A sent message shows once: its "Sending…" copy steps aside when the real one arrives, even while a slow refresh still runs.
test('a sent message is never on the screen twice', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'remote-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Chief', coordinator: true, ready: true }, { role: 'qa', name: 'QA', coordinator: false, ready: true }] };
  const sent = { id: 'b7c8d9'.padEnd(64, '0'), shortId: 'b7c8d9', text: 'UNIQUE_SENT_TEXT', requestedBy: 'x', chatId: 'browser', createdAt: new Date().toISOString(), browser: true, state: 'running',
    assignments: [{ role: 'chief', state: 'running', delegated: false, reason: null, conversationId: null, result: null }] };
  let assigned = false, slowNext = false;
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote], unreachable: [] } }));
  await page.route('**/api/team-hub/remote-team/requests', (route: any) => route.fulfill({ json: { requests: assigned ? [sent] : [] } }));
  // The refresh that follows the send is slow; the next timed refresh is not, and it brings the message first.
  await page.route('**/api/team-hub/remote-team/proposals', async (route: any) => {
    if (slowNext) { slowNext = false; await new Promise(resolve => setTimeout(resolve, 9_000)); }
    await route.fulfill({ json: { proposals: [] } }).catch(() => {});
  });
  await page.route('**/api/team-hub/remote-team/assign', (route: any) => { assigned = true; slowNext = true; return route.fulfill({ json: { request: sent } }); });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-item-remote-team').click();
  const box = page.getByTestId('team-work-message');
  await box.waitFor({ state: 'visible', timeout: 60_000 });
  await box.fill('UNIQUE_SENT_TEXT');
  await page.getByTestId('team-work-send').click();
  const copies = () => page.locator('.team-msg-me:visible', { hasText: 'UNIQUE_SENT_TEXT' }).count();
  let most = 0;
  for (let i = 0; i < 40; i++) { most = Math.max(most, await copies()); await page.waitForTimeout(200); }
  assert.equal(most, 1, 'the message was shown twice at some point');
  assert.equal(await copies(), 1);
});

test('a message sent to a team with a default Telegram group is never on the screen twice', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const remote = { id: 'group-team', name: 'Ninjas', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host machine', local: false, shared: false, projectId: 'p1', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Splinter', coordinator: true, ready: true }] };
  const sent = { id: 'c8d9e0'.padEnd(64, '0'), shortId: 'c8d9e0', text: '/chief GROUP_SENT_TEXT', requestedBy: 'x', chatId: '-5', createdAt: new Date().toISOString(), browser: false, state: 'running',
    assignments: [{ role: 'chief', state: 'running', delegated: false, reason: null, conversationId: null, result: null }] };
  let assigned = false, slowNext = false;
  await page.route('**/api/team-hub*', (route: any) => route.fulfill({ json: { teams: [remote], unreachable: [] } }));
  await page.route('**/api/team-hub/group-team/requests', (route: any) => route.fulfill({ json: {
    requests: assigned ? [sent] : [],
    chat: { defaultChat: '-5', messages: [], authors: assigned ? { [sent.id]: { name: 'assignment', mine: true, messageId: 'group-msg-1' } } : {} },
  } }));
  await page.route('**/api/team-hub/group-team/proposals', async (route: any) => {
    if (slowNext) { slowNext = false; await new Promise(resolve => setTimeout(resolve, 9_000)); }
    await route.fulfill({ json: { proposals: [] } }).catch(() => {});
  });
  await page.route('**/api/team-hub/group-team/assign', (route: any) => { assigned = true; slowNext = true; return route.fulfill({ json: { message: { id: 'group-msg-1', chatId: '-5', telegramMessageId: 42 } } }); });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-item-group-team').click();
  const box = page.getByTestId('team-work-message');
  await box.waitFor({ state: 'visible', timeout: 60_000 });
  await box.fill('@chief GROUP_SENT_TEXT');
  await page.getByTestId('team-work-send').click();
  const copies = () => page.locator('.team-msg-me:visible', { hasText: 'GROUP_SENT_TEXT' }).count();
  let most = 0;
  for (let i = 0; i < 40; i++) { most = Math.max(most, await copies()); await page.waitForTimeout(200); }
  assert.equal(most, 1, 'the group message was shown twice at some point');
  await page.locator('.team-msg-me:visible', { hasText: '/chief GROUP_SENT_TEXT' }).waitFor({ timeout: 15_000 });
  assert.equal(await copies(), 1);
});
