import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// This node has no decision model: the message still goes into a conversation without a question.
test('a message the team cannot place continues the latest conversation without asking', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const settings = (await api<any>(node, auth, 'GET', '/settings')).body; const homePath = (settings.settings ?? settings).projects?.homePath; assert.ok(homePath, Object.keys(settings).join());
  for (let index = 1; index <= 14; index++) {
    const folder = path.join(homePath, '.agent-resources', 'shared', 'skills', `sample-skill-${index}`);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), `---\nname: sample-skill-${index}\ndescription: Synthetic skill ${index} with a long description that goes on about when to use it, what it reads, and what it never does.\n---\nSample.\n`);
  }
  await api<any>(node, auth, 'POST', '/clusters', { name: 'Conversations' });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-new').click();
  for (const step of ['team-wizard-next', 'team-wizard-next', 'team-wizard-create']) await page.getByTestId(step).click();
  await page.getByTestId('team-work').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 1, undefined, { timeout: 90_000 });
  await page.getByTestId('team-work-message').fill('Summarise my week');
  await page.getByTestId('team-work-send').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 2, undefined, { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="team-work-requests"] .team-thinking')?.textContent?.includes('Finding'), undefined, { timeout: 60_000 });
  assert.equal(await page.locator('[data-testid^="team-which-"]').count(), 0);
  assert.equal(await page.locator('[data-testid^="team-conversation-"]').count(), 0, 'both messages are in one conversation');

  assert.ok(await page.locator('[data-testid="team-work-requests"] time.team-msg-time-me').last().innerText(), 'each message says when it was sent');

  // Every team screen shows its content, not a blank or a spinner left behind.
  for (const tab of ['assistants', 'memory', 'settings']) {
    await page.getByTestId(`team-tab-${tab}`).click();
    await page.waitForFunction(() => !document.querySelector('#controlViews [data-testid="team-loading"]'), undefined, { timeout: 60_000 });
  }
  await page.getByTestId('team-tab-assistants').click();
  await page.locator('[data-testid^="team-member-connect-"]').first().waitFor();
  assert.doesNotMatch(await page.locator('#controlViews').innerText(), /Instructions from Joint Bob|the team gets better by keeping/, 'member work shows what was asked, not what Joint Bob adds under it');
  await page.screenshot({ path: `${process.env.TMPDIR}/team-members.png` });
  await page.locator('[data-testid^="team-member-connect-"]').first().click();
  await page.getByTestId('team-conn-tab-skill-api').click();
  const search = page.getByTestId('team-skill-search');
  await search.waitFor({ timeout: 60_000 });
  const rows = page.locator('.team-skill-list .team-check-row');
  const total = await rows.count();
  assert.ok(total > 0);
  assert.ok(await page.locator('.team-skill-list').evaluate(list => list.clientHeight <= 320));
  await page.locator('.team-skill-list').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${process.env.TMPDIR}/team-skills.png` });
  await search.fill('zzz-no-such-skill');
  assert.equal(await rows.locator('visible=true').count(), 0);
  await page.getByText('No skill matches.').waitFor();
  await search.fill('');
  assert.equal(await rows.locator('visible=true').count(), total);

  // A request in progress says since when each asked member has been at it, and what a queued one waits for.
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const part = (id: string, role: string, state: string, more: object) => ({ id, role, state, delegated: true, reason: null, conversationId: null, result: null, ...more });
  const request = (id: string, state: string, minutes: number, text: string, assignments: object[]) => ({ id, shortId: id, text, requestedBy: 'x', chatId: 'browser', createdAt: at(minutes), browser: true, state, assignments });
  await page.route('**/api/team-hub/*/requests', route => route.fulfill({ json: { requests: [
    request('bbbbbb', 'running', 8, 'Check the other mailboxes', [
      part('a1', 'chief', 'queued', { delegated: false, reason: 'waiting_for_children' }),
      part('a2', 'outlook', 'queued', {}),
      part('a3', 'slack', 'completed', { startedAt: at(7), finishedAt: at(1) }),
    ]),
    request('aaaaaa', 'running', 20, 'Check the work mail', [
      part('a4', 'chief', 'completed', { delegated: false, result: 'Asked Outlook.', startedAt: at(20), finishedAt: at(19) }),
      part('a5', 'outlook', 'running', { startedAt: at(5) }),
    ]),
  ] } }));
  await page.getByTestId('team-modal-close').click();
  await page.getByTestId('team-tab-live').click();
  await page.getByText('Check the other mailboxes').waitFor({ timeout: 60_000 });
  const asked = await page.locator('.team-turn-delegated').allInnerTexts();
  assert.match(asked.find(line => line.includes('running'))!, /running · since .*\d{1,2}:\d{2}.* · 5 min$/);
  assert.match(asked.find(line => line.includes('completed'))!, /completed · .*\d{1,2}:\d{2}.* · took 6 min$/);
  assert.match(asked.find(line => line.includes('queued'))!, /queued · waiting for its earlier task$/);
  assert.match(await page.getByTestId('team-work').locator('.team-thinking').last().innerText(), /is thinking… 8 min$/);
  assert.match(await page.locator('.team-msg-reply .team-msg-who').first().innerText(), /\d{1,2}:\d{2}/);
  await page.screenshot({ path: `${process.env.TMPDIR}/team-times.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${process.env.TMPDIR}/team-times-phone.png` });
});
