import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// While a new team is being created the page says so with a spinner, and the cover goes once the team opens.
test('creating a team shows a progress cover until the team opens', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  assert.equal((await api<any>(node, auth, 'POST', '/clusters', { name: 'Cover cluster' })).status, 201);
  // Creating is slow on a real cluster, where every machine is asked first.
  await page.route('**/api/assistant-teams', async (route: any) => {
    if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 3_000));
    await route.continue();
  });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-new').click();
  const access = page.getByTestId('team-wizard-access');
  assert.equal(await access.inputValue(), '');
  await access.selectOption({ label: 'Cover cluster' });
  await page.getByTestId('team-wizard-name').fill('Cover team');
  await page.getByTestId('team-wizard-next').click();
  await page.getByTestId('team-wizard-next').click();
  await page.getByTestId('team-wizard-create').click();
  const cover = page.getByTestId('team-creating');
  await cover.waitFor({ state: 'visible', timeout: 10_000 });
  assert.match(await cover.innerText(), /Creating your team…/);
  assert.equal(await cover.locator('.team-spinner').count(), 1);
  if (process.env.TC_SHOT) await page.screenshot({ path: process.env.TC_SHOT });
  await cover.waitFor({ state: 'hidden', timeout: 90_000 });
  await page.waitForFunction(() => (document.querySelector('[data-testid="team-select"]') as HTMLSelectElement | null)?.value, undefined, { timeout: 60_000 });
});
