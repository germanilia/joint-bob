import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// On a phone the New team dialog scrolls; its fields never slide under the Back and Next footer.
test('New team on a phone: the memory fields and Test connection stay above the footer', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  assert.equal((await api<any>(node, auth, 'POST', '/clusters', { name: 'Phone cluster' })).status, 201);
  assert.equal((await api<any>(node, auth, 'POST', '/secrets/accounts', { label: 'Memory repo', provider: 'github', variables: [{ name: 'GH_TOKEN', kind: 'value', value: 'synthetic-ui-token' }] })).status, 201);
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-new').click();
  await page.getByTestId('team-wizard-name').fill('Phone team');
  await page.getByTestId('team-wizard-next').click();
  await page.getByTestId('team-store-git').check();
  await page.setViewportSize({ width: 412, height: 760 });
  const box = async (testid: string) => (await page.getByTestId(testid).boundingBox())!;
  const footer = (await page.locator('.team-wizard-footer').boundingBox())!;
  for (const field of ['team-store-account', 'team-store-test']) assert.ok((await box(field)).y + (await box(field)).height <= footer.y + 1, `${field} ends above the footer`);
  if (process.env.WIZARD_SHOT) await page.screenshot({ path: process.env.WIZARD_SHOT });
});
