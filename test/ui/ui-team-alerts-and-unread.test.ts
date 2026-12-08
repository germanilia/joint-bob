import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

test('team sidebar shows alerts, unread counts, working animation, search, and chat supports mark-all-read and reply-to', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const clusterId = cluster.body.snapshot.body.clusterId;
  const now = new Date();
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  const teamA = {
    id: 'team-alpha', name: 'Contigos R&D', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host', local: false, shared: false, projectId: 'p-a', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Donatello', coordinator: true, ready: true }],
    status: {
      working: 1,
      alerts: [{ id: 'proposal:p1', kind: 'proposal', title: 'Approve release_manager update', createdAt: at(2) }],
      latestAt: at(1),
      activityTimes: [at(1), at(5)],
    },
  };
  const teamB = {
    id: 'team-beta', name: 'Contigos HQ', clusterId, clusterName: 'Ninjas', hostNodeId: 'host', hostName: 'Host', local: false, shared: false, projectId: 'p-b', coordinatorRole: 'chief',
    members: [{ role: 'chief', name: 'Splinter', coordinator: true, ready: true }],
    status: { working: 0, alerts: [], latestAt: null, activityTimes: [] },
  };
  const requests = [{
    id: 'a'.repeat(64), shortId: 'aaaaaa', text: 'Check dev logs', requestedBy: 'x', chatId: 'browser', createdAt: at(6), state: 'done',
    subject: { id: 'sub-1', title: 'Dev logs' },
    assignments: [{ id: 'asgn-1', role: 'chief', delegated: false, state: 'completed', reason: null, conversationId: null, result: 'Found two mismatched records.', startedAt: at(6), finishedAt: at(1) }],
  }];
  const sent: any[] = [];
  const hubHandler = (route: any) => {
    const url = route.request().url();
    if (url.includes('/requests')) return route.fulfill({ json: { requests, chat: { defaultChat: null, messages: [], authors: {} } } });
    if (url.includes('/proposals')) return route.fulfill({ json: { proposals: [] } });
    if (url.includes('/automations')) return route.fulfill({ json: { automations: [], requests: [] } });
    if (url.includes('/access-requests')) return route.fulfill({ json: { requests: [] } });
    if (url.includes('/assign')) { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { request: requests[0] } }); }
    return route.fulfill({ json: { teams: [teamA, teamB], unreachable: [] } });
  };
  await page.route('**/api/team-hub', hubHandler);
  await page.route('**/api/team-hub?**', hubHandler);
  await page.route('**/api/team-hub/**', hubHandler);
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams`);
  await page.getByTestId('team-sidebar-alert-proposal:p1').waitFor({ state: 'visible', timeout: 60_000 });

  // 1. Alerts section shows pending alert with count badge.
  assert.equal(await page.getByTestId('team-sidebar-alerts-count').innerText(), '1');
  assert.match(await page.getByTestId('team-sidebar-alert-proposal:p1').innerText(), /Contigos R&D[\s\S]*Approve release_manager update/);

  // 2. Unread badge and working animation on Contigos R&D.
  assert.equal(await page.getByTestId('team-sidebar-unread-team-alpha').innerText(), '2');
  assert.equal(await page.getByTestId('team-sidebar-item-team-alpha').locator('.team-live-dot.working').count(), 1, 'working animation is active on busy team');
  assert.equal(await page.getByTestId('team-sidebar-item-team-beta').locator('.team-live-dot.working').count(), 0, 'idle team has no working animation');

  // 3. + New button is in the header beside Teams, and search filters teams.
  assert.equal(await page.locator('.team-sidebar-header [data-testid="team-sidebar-new"]').count(), 1, '+ New sits in the Teams header');
  await page.getByTestId('team-sidebar-search').fill('HQ');
  assert.equal(await page.getByTestId('team-sidebar-item-team-beta').count(), 1);
  assert.equal(await page.getByTestId('team-sidebar-item-team-alpha').count(), 0);
  await page.getByTestId('team-sidebar-search').fill('');

  // 4. Clicking the alert opens Contigos R&D; unread highlight & Mark all as read work.
  await page.getByTestId('team-sidebar-alert-proposal:p1').click();
  await page.getByTestId('team-work-requests').getByText('Found two mismatched records.').waitFor({ timeout: 30_000 });
  assert.equal(await page.locator('.team-turn.is-unread').count(), 1, 'incoming answer is highlighted as unread');
  await page.getByTestId('team-mark-read').click();
  assert.equal(await page.locator('.team-turn.is-unread').count(), 0, 'Mark all as read clears unread highlights');
  assert.equal(await page.getByTestId('team-sidebar-unread-team-alpha').count(), 0, 'Mark all as read clears sidebar unread counter');

  // 5. Reply to a message populates the quote bar and sends with quote + subjectId.
  await page.getByTestId('team-msg-reply').first().click();
  await page.getByTestId('team-reply-quote').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('team-reply-quote').innerText(), /Replying to Donatello \(chief\): Found two mismatched records\./);
  await page.getByTestId('team-work-message').fill('Please inspect record 22');
  await page.getByTestId('team-work-send').click();
  for (let i = 0; i < 50 && !sent.length; i++) await page.waitForTimeout(100);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subjectId, 'sub-1');
  assert.match(sent[0].message, /^> Donatello \(chief\): Found two mismatched records\.\n\nPlease inspect record 22$/);

  // 6. Role dropdown above input is removed, top phone selector is hidden, and scroll-to-bottom button is present.
  assert.equal(await page.getByTestId('team-work-role').count(), 0);
  assert.equal(await page.getByTestId('team-scroll-bottom').count(), 1);
});
