import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// This node has no decision model, so a message that could belong to an open conversation is asked about.
test('a message the team cannot place is asked about, and the answer files it', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  await api<any>(node, auth, 'POST', '/clusters', { name: 'Conversations' });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('team-sidebar-new').click();
  await page.getByTestId('team-work').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 1, undefined, { timeout: 90_000 });
  // With no conversation open yet, the opener started one without asking.
  assert.equal(await page.locator('[data-testid^="team-which-"]').count(), 0);
  await page.getByTestId('team-work-message').fill('Summarise my week');
  await page.getByTestId('team-work-send').click();
  const card = page.locator('[data-testid^="team-which-"]').first();
  await card.waitFor({ timeout: 60_000 });
  assert.deepEqual(await card.locator('button').allInnerTexts(), ['Team setup', 'New conversation']);
  // While one answer is on its way, a second press sends nothing: the server would refuse it.
  let routed = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/team-hub/*/route', async request => { routed += 1; await held; await request.continue(); });
  const answer = card.getByRole('button', { name: 'New conversation' });
  await answer.click();
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid^="team-which-"] button')].every(button => button.disabled));
  await answer.click({ force: true });
  await card.getByRole('button', { name: 'Team setup' }).click({ force: true });
  assert.equal(routed, 1);
  release();
  await page.waitForFunction(() => !document.querySelector('[data-testid^="team-which-"]'));
  await page.getByTestId('team-side').evaluate((side: HTMLDetailsElement) => { side.open = true; });
  await page.locator('.team-side-conversations').getByText('Summarise my week').waitFor();
  // Picking a conversation shows only it, and replies go to it without asking.
  await page.locator('[data-testid^="team-conversation-"]', { hasText: 'Team setup' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 1);
  assert.match(await page.locator('.team-reply-to').innerText(), /In: Team setup/);
  await page.getByTestId('team-work-message').fill('Call it Ilia Ops');
  await page.getByTestId('team-work-send').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 2);
  assert.equal(await page.locator('[data-testid^="team-which-"]').count(), 0);
});
