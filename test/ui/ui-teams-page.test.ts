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
