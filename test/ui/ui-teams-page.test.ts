import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// /teams is a page of its own: the teams down the side, the chosen team's chat beside them, and an address that names it.
test('the Teams page lists every team and opens the chat of the one chosen, on a wide screen and on a phone', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const teamIds: string[] = [];
  for (const name of ['Ninjas', 'Research']) {
    const cluster = await api<any>(node, auth, 'POST', '/clusters', { name });
    teamIds.push((await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id);
  }
  const shots = process.env.TEAMS_PAGE_SHOTS;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);

  await page.goto(`${node.url}/teams`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.waitForURL(`${node.url}/teams/${teamIds[0]}`);
  const side = page.getByTestId('workspace-side');
  assert.equal(await side.getByTestId('team-sidebar-list').getByRole('button').count(), 2);
  assert.equal(await page.getByTestId('workspace-inbox-button').isVisible(), false, 'only the teams are listed');
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png') });
  await page.getByTestId(`team-sidebar-item-${teamIds[1]}`).click();
  await page.waitForURL(`${node.url}/teams/${teamIds[1]}`);

  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  const mobile = await phone.newPage();
  await mobile.goto(`${node.url}/teams`);
  const list = mobile.getByTestId('team-sidebar-list');
  await list.getByRole('button').first().waitFor({ state: 'visible', timeout: 90_000 });
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-list.png') });
  await mobile.getByTestId(`team-sidebar-item-${teamIds[1]}`).click();
  await mobile.getByTestId('team-work').waitFor({ state: 'visible' });
  await mobile.waitForURL(`${node.url}/teams/${teamIds[1]}`);
  assert.equal(await list.isVisible(), false, 'the chat covers the list');
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-chat.png') });
  // Back returns to the list, not out of the page.
  await mobile.evaluate(() => { history.replaceState({ backStep: -1 }, ''); history.pushState({ backStep: 0 }, ''); history.back(); });
  await list.waitFor({ state: 'visible' });
  await mobile.waitForURL(`${node.url}/teams`);
});

// A team's link opened on a phone goes straight to its chat, and offers to install that team on the home screen.
test('a phone opening a team link never shows the Inbox first, and the page names the team as an app of its own', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  const mobile = await phone.newPage();
  // Every frame after the page is revealed, note whether it is on the Inbox.
  await mobile.addInitScript(() => {
    (window as any).inboxSeen = false;
    const watch = () => { if (document.body && !document.body.classList.contains('booting') && document.body.classList.contains('view-projects')) (window as any).inboxSeen = true; requestAnimationFrame(watch); };
    requestAnimationFrame(watch);
  });
  // A slower machine: the team takes a few seconds to arrive, as on a busy homeserver.
  await mobile.route(/\/api\/(assistant-teams|team-hub|projects|workspaces)(\?|\/|$)/, async route => { await new Promise(resolve => setTimeout(resolve, 3_000)); await route.continue(); });
  await mobile.goto(`${node.url}/teams/${teamId}`);
  await mobile.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  assert.equal(await mobile.evaluate(() => (window as any).inboxSeen), false, 'the Inbox showed before the team');
  assert.equal(await mobile.getByTestId('phone-tabs').isVisible(), false, 'no app tabs under a team');

  const link = await mobile.locator('link[rel="manifest"]').getAttribute('href');
  assert.equal(link, `/team/${teamId}/manifest.webmanifest`);
  const response = await phone.request.get(`${node.url}/team/${teamId}/manifest.webmanifest`);
  const body = await response.json();
  assert.equal(body.id, `/teams/${teamId}`, 'its own id, apart from the Joint Bob app');
  assert.equal(body.start_url, `/teams/${teamId}`);
  // Any other page still names the Joint Bob app.
  await mobile.goto(`${node.url}/teams`);
  assert.equal(await mobile.locator('link[rel="manifest"]').getAttribute('href'), '/manifest.webmanifest');
});
