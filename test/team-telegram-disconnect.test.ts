import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { recoverTeamWork, listTeamRequests, cancelAllTeamWork } from '../src/assistant-teams/assignments.js';
import { deleteTeam, getTeam, saveTeamSettings } from '../src/assistant-teams/store.js';
import { teamTelegramConnection } from '../src/assistant-teams/telegram-store.js';
import { disconnectTeamTelegram } from '../src/server/routes/assistant-team-telegram.js';

/** Telegram answers; the decision model is down. Each call is recorded by the method or address it went to. */
function fakeNetwork(calls: string[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = /\/bot[^/]+\/(\w+)$/.exec(String(url))?.[1];
    if (!method) { calls.push('decision'); throw new Error('synthetic outage'); }
    calls.push(method);
    return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: 700 + calls.length, ...JSON.parse(String(init?.body)) } : true });
  };
  return () => { globalThis.fetch = original; };
}

test('a team set to answer only what is addressed to it leaves the rest of the group alone', async () => {
  const f = await fixture(), calls: string[] = [], restore = fakeNetwork(calls);
  try {
    const team = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...team.settings, telegramListening: 'addressed' }, team.revision);
    await f.message('lunch at one?'); await recoverTeamWork(f.team.id);
    assert.deepEqual(calls, [], 'an unaddressed message is neither read by the decision model nor answered');
    await f.message('/qa check the sign-in page'); await recoverTeamWork(f.team.id);
    assert.equal((await listTeamRequests(f.member)).length, 1, 'a call to a role still starts work');

    const current = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...current.settings, telegramListening: 'all' }, current.revision);
    calls.length = 0;
    await f.message('can someone look at the report'); await recoverTeamWork(f.team.id);
    // The decision model reads it; with that model down here, the group is told it cannot be read.
    assert.ok(calls.includes('sendMessage'), `an unaddressed message is taken up when the team reads everything: ${calls.join(', ')}`);
  } finally { restore(); }
});

test('a team bot is disconnected with its groups and token, its enrolled people stay, and deleting a team disconnects it', async () => {
  const f = await fixture(), calls: string[] = [], restore = fakeNetwork(calls);
  try {
    assert.equal(await disconnectTeamTelegram(f.team.id), true);
    assert.ok(calls.includes('deleteWebhook'), 'Telegram is told to stop calling');
    assert.equal(await teamTelegramConnection(f.team.id), undefined);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM assistant_team_telegram_groups WHERE team_id=?').get(f.team.id)!.n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM assistant_team_telegram_members WHERE team_id=?').get(f.team.id)!.n, 1);
    assert.equal(await disconnectTeamTelegram(f.team.id), false, 'nothing is left to disconnect');

    const other = await fixture();
    await deleteTeam(other.member, async teamId => { await disconnectTeamTelegram(teamId); await cancelAllTeamWork(teamId); });
    await assert.rejects(getTeam(other.team.id), /Unknown team/);
    assert.equal(await teamTelegramConnection(other.team.id), undefined);
  } finally { restore(); }
});
