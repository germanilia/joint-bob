import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { handleTeamTelegramWebhook } from '../src/server/routes/assistant-team-telegram.js';
import { confirmTeamGroup, issueTeamGroupChallenge } from '../src/assistant-teams/telegram.js';

// Every setup step sent to the team's bot gets an answer in Telegram, so a step that did not work is never silent.
test('the team bot answers /start and /bind with what happened and what to do next', async () => {
  const f = await fixture(), sent: { chat_id: string; text: string }[] = [], original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (/sendMessage$/.test(String(url))) sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  let id = 100;
  const say = (text: string, chat: { id: number; type: string }, from = 7) =>
    handleTeamTelegramWebhook(f.team.id, 'secret', { update_id: ++id, message: { message_id: id, chat, from: { id: from, first_name: 'human' }, date: 1, text } });
  const last = () => sent.at(-1)!;
  try {
    await say('/start', { id: 7, type: 'private' });
    assert.match(last().text, /open the enrollment link/);
    await assert.rejects(say('/start notacode', { id: 7, type: 'private' }));
    assert.match(last().text, /expired or was already used/);

    await say('/start@fixture_bot', { id: -9, type: 'group' });
    assert.equal(last().chat_id, '-9');
    assert.match(last().text, /not linked to the team yet/);

    const challenge = await issueTeamGroupChallenge(f.member);
    await assert.rejects(say(`/bind ${challenge.code}`, { id: -9, type: 'group' }, 8));
    assert.match(last().text, /First enroll your own Telegram account/, 'someone not enrolled is told to enroll first');
    await say(`/bind@fixture_bot ${challenge.code}`, { id: -9, type: 'supergroup' });
    assert.match(last().text, /press .Confirm. next to it/);
    assert.equal(await confirmTeamGroup(f.member, challenge.id), '-9');
    const count = sent.length;
    await say('hello team', { id: 7, type: 'private' });
    assert.equal(sent.length, count, 'an ordinary private message gets no setup directions');
  } finally { globalThis.fetch = original; }
});
