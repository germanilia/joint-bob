import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// With a default Telegram group, the team's chat in the app shows the group: people talking there, the team's own notes,
// and who wrote each request; a message from the app is sent to the group with no one tagged unless chosen.
test('the team chat shows its Telegram group with each writer and sends to it', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await api<any>(node, auth, 'POST', `/assistant-teams/${teamId}/chief`, { mode: 'create', name: 'Splinter', role: 'chief' });
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const request = (id: string, text: string, minutes: number, result: string, title = text) => ({ id: id.repeat(64), shortId: id.repeat(6), text, requestedBy: 'x', chatId: '-5', createdAt: at(minutes), state: 'done',
    subject: { id: `subject-${id}`, title }, assignments: [{ id: `chief-${id}`, role: 'chief', delegated: false, state: 'completed', reason: null, conversationId: null, result, startedAt: at(minutes), finishedAt: at(minutes - 1) }] });
  const requests = [request('b', 'Book the hotel', 5, 'Booked by the river.', 'chief: Book the hotel'), request('a', 'Which hotel did we pick?', 20, 'The one by the river.')];
  const chat = {
    defaultChat: '-5',
    messages: [
      { id: 'm1', author: 'Dana', role: null, mine: false, text: 'I can do lunch', createdAt: at(10) },
      { id: 'm2', author: 'chief', role: 'chief', mine: false, text: 'chief: Reminder: the hotel needs a deposit.', createdAt: at(8) },
    ],
    authors: { ['a'.repeat(64)]: { name: 'Dana', mine: false }, ['b'.repeat(64)]: { name: 'assignment', mine: true } },
  };
  const sent: any[] = [];
  await page.route(`**/api/team-hub/${teamId}/requests**`, route => route.fulfill({ json: { requests, chat } }));
  await page.route(`**/api/team-hub/${teamId}/assign`, route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { message: { id: 'posted', chatId: '-5', telegramMessageId: 9 } } });
  });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work-requests').getByText('Booked by the river.').waitFor({ timeout: 90_000 });

  const said = page.getByTestId('team-group-message');
  await said.first().waitFor();
  assert.equal(await said.count(), 2);
  assert.match(await said.nth(0).innerText(), /Dana[\s\S]*I can do lunch/, 'someone in the group is shown with their name');
  const noteText = await said.nth(1).innerText();
  assert.match(noteText, /Splinter \(chief\)/, 'the chief shows its name with (chief)');
  assert.match(noteText, /Reminder: the hotel needs a deposit\./, "the team's own note shows too");
  assert.doesNotMatch(noteText, /chief:\s*Reminder/, 'the redundant role prefix is stripped from the message body');
  assert.equal(await said.nth(1).locator('.team-avatar').innerText(), 'SP', 'the avatar uses the chief name, not (chief)');
  assert.equal(await page.getByTestId(`team-turn-conversation-${'b'.repeat(6)}`).innerText(), 'Book the hotel', 'the redundant role prefix is stripped from the conversation title');
  assert.equal(await said.nth(0).locator('.team-msg-other').count(), 1, 'another person speaks from the left');
  const theirs = page.locator('.team-msg-other', { hasText: 'Which hotel did we pick?' });
  assert.match(await theirs.innerText(), /^Dana/, "another person's request carries their name");
  assert.equal(await page.locator('.team-msg-me', { hasText: 'Book the hotel' }).count(), 1, 'my request is mine');
  const order = await page.getByTestId('team-work-requests').evaluate(node => node.textContent!.indexOf('Which hotel') < node.textContent!.indexOf('I can do lunch')
    && node.textContent!.indexOf('I can do lunch') < node.textContent!.indexOf('Book the hotel'));
  assert.equal(order, true, 'the group and the requests are one timeline');

  assert.equal(await page.getByTestId('team-work-message').getAttribute('placeholder'), 'Message the team and its Telegram group…');
  assert.equal(await page.getByTestId('team-work-role').count(), 0, 'the role dropdown above the input is removed');
  await page.getByTestId('team-work-message').fill('Lunch at one?');
  await page.getByTestId('team-work-send').click();
  for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(100);
  await page.getByTestId('team-work-message').and(page.locator(':enabled')).waitFor();
  assert.equal(await page.getByTestId('team-work-message').inputValue(), '', 'a sent message leaves the box');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat, true, 'the message goes to the group');
  assert.equal(sent[0].role, null, 'no one is tagged unless chosen');
  assert.equal(sent[0].message, 'Lunch at one?');
});
