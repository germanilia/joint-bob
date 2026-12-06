import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { startTeamRequest } from '../src/assistant-teams/assignments.js';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { listTeamTelegramGroups, postToTeamTelegramGroups } from '../src/assistant-teams/telegram-posts.js';

// A team linked to several Telegram groups: the Chief sees them and posts to the ones it chooses, or to all.

test('the Chief lists the linked groups and posts to chosen ones or to every one, each message once', async () => {
  const f = await fixture(), sent: Record<string, unknown>[] = [], original = globalThis.fetch;
  f.db.prepare('INSERT INTO assistant_team_telegram_groups VALUES(?,?)').run(f.team.id, '-2');
  globalThis.fetch = async (url, init) => {
    const method = /\/bot[^/]+\/(\w+)$/.exec(String(url))?.[1], body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (method === 'getChat') return Response.json(body.chat_id === '-1' ? { ok: true, result: { title: 'Ops' } } : { ok: false });
    if (method === 'sendMessage') { sent.push(body); return Response.json({ ok: true, result: { message_id: 500 + sent.length } }); }
    return Response.json({ ok: true, result: true });
  };
  try {
    assert.deepEqual(await listTeamTelegramGroups(f.team.id), [{ chatId: '-1', title: 'Ops' }, { chatId: '-2', title: null }]);
    const request = await startTeamRequest(f.member, null, 'Announce the release', randomUUID(), null);
    const chief = (await getTeamAssignment(request.assignments[0].id!))!;

    assert.deepEqual(await postToTeamTelegramGroups(chief, 'Release 3 is out', ['-2']), ['-2']);
    assert.deepEqual(sent.map(m => [m.chat_id, m.text, m.reply_parameters]), [['-2', 'Release 3 is out', undefined]]);
    assert.deepEqual(await postToTeamTelegramGroups(chief, 'Maintenance tonight', null), ['-1', '-2']);
    assert.deepEqual(sent.slice(1).map(m => m.chat_id).sort(), ['-1', '-2'], 'every linked group');
    await postToTeamTelegramGroups(chief, 'Release 3 is out', ['-2']);
    assert.equal(sent.length, 3, 'the same message to the same group is posted once');
    await assert.rejects(postToTeamTelegramGroups(chief, 'x', ['-99']), { status: 400, message: /Not a group of this team: -99/ });
  } finally { globalThis.fetch = original; }
});
