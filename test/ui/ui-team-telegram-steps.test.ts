import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// With the bot connected, the Telegram panel walks through enrolling and linking a group,
// and Confirm appears by itself once Telegram answers.
test('the Telegram panel guides enrollment and group linking step by step', { timeout: 300_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/telegram`);
  const db = new DatabaseSync(path.join(node.dataDir, 'node.db'));
  try {
    db.prepare('INSERT INTO assistant_team_telegram VALUES(?,?,?,?,?,?)').run(teamId, '42', 'steps_bot', 'no-such-account', createHash('sha256').update('hook-key').digest('hex'), 0);
  } finally { db.close(); }
  const hook = (text: string, chat: { id: number; type: string }) => fetch(`${node.url}/hooks/teamtelegram-${teamId}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-key' },
    body: JSON.stringify({ update_id: Date.now(), message: { message_id: 1, date: 1, text, chat, from: { id: 555, first_name: 'Ilia' } } }),
  });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.getByTestId('team-tab-telegram').click();
  const panel = page.locator('.team-telegram').first();
  await page.getByTestId('team-enroll').waitFor({ state: 'visible', timeout: 60_000 });
  assert.match(await panel.innerText(), /1\. Bot: @steps_bot[\s\S]*2\. Your Telegram account[\s\S]*3\. Groups[\s\S]*add @steps_bot to the group first[\s\S]*No group is linked yet/);
  assert.match(await panel.innerText(), /send \/setprivacy to @BotFather/, 'a bot that cannot read the group says how to fix it');
  assert.equal(await page.getByTestId('team-group').isDisabled(), true, 'a group is linked only after enrolling');

  await page.getByTestId('team-enroll').click();
  const link = (await page.getByTestId('team-enrollment-link').getAttribute('href'))!;
  assert.equal((await hook(`/start ${new URL(link).searchParams.get('start')}`, { id: 555, type: 'private' })).status, 200);
  await page.getByRole('button', { name: 'Confirm Ilia' }).click({ timeout: 30_000 });
  await panel.getByText(/Enrolled as Ilia/).waitFor({ timeout: 30_000 });

  const issued = page.waitForResponse(r => r.url().endsWith('/telegram/group') && r.request().method() === 'POST');
  await page.getByTestId('team-group').click();
  const code = (await (await issued).json()).code;
  await panel.getByText(`/bind ${code}`, { exact: true }).waitFor();
  assert.equal((await hook(`/bind@steps_bot ${code}`, { id: -5, type: 'supergroup' })).status, 200);
  await page.getByRole('button', { name: 'Confirm group -5' }).click({ timeout: 30_000 });
  const linked = panel.getByTestId('team-telegram-group--5');
  await linked.getByText('· the team chat', { exact: true }).waitFor({ timeout: 30_000 });
  assert.match(await linked.innerText(), /^Linked: Group -5/, 'the first linked group becomes the team chat by itself');
  assert.match(await panel.innerText(), /one conversation[\s\S]*Anyone in the group can talk to the team/);
  await page.getByTestId('team-tab-live').click();
  await page.getByPlaceholder('Message the team and its Telegram group…').waitFor({ timeout: 30_000 });
  assert.equal(await page.getByTestId('team-work-role').inputValue(), '', 'a message in the shared chat tags no one unless chosen, as in the group');
  assert.deepEqual(await page.getByTestId('team-work-role').locator('option').first().innerText(), 'No one tagged');
  await page.getByTestId('team-tab-telegram').click();
  await page.getByTestId('team-group-default--5').click();
  await linked.getByRole('button', { name: 'Make it the team chat' }).waitFor({ timeout: 30_000 });
  assert.equal((await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/telegram`)).body.defaultChat, null, 'the group is kept apart from the app');
  await page.getByTestId('team-group-default--5').click();
  await linked.getByText('· the team chat', { exact: true }).waitFor({ timeout: 30_000 });
  // The panel settles: nothing is drawn again once no answer from Telegram is awaited.
  const drawn = await panel.evaluate(node => new Promise<number>(resolve => {
    let changes = 0; const watch = new MutationObserver(list => { changes += list.length; });
    watch.observe(node.parentElement!, { childList: true, subtree: true });
    setTimeout(() => { watch.disconnect(); resolve(changes); }, 7000);
  }));
  assert.equal(drawn, 0, 'no redraw loop');
  if (process.env.TG_SHOT) await panel.screenshot({ path: process.env.TG_SHOT });

  // Unlink asks once more, then the group is gone and the app's chat is no longer the group's.
  const unlink = page.getByTestId('team-group-unlink--5');
  await unlink.click();
  assert.equal(await unlink.innerText(), 'Unlink this group? Click again');
  await unlink.click();
  await panel.getByText('No group is linked yet.').waitFor({ timeout: 30_000 });
  const after = (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/telegram`)).body;
  assert.deepEqual([after.groups, after.defaultChat], [[], null]);
});
