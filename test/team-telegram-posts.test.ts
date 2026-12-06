import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { startTeamRequest } from '../src/assistant-teams/assignments.js';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { listTeamTelegramGroups, postToTeamTelegramGroups } from '../src/assistant-teams/telegram-posts.js';
import { directTeamTargets, listTeamHistory, teamReplyRoute } from '../src/assistant-teams/conversations.js';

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

test('a reply in the group to what the Chief posted is addressed to the Chief and continues that post, with the post in view', async () => {
  const f = await fixture(), original = globalThis.fetch;
  let next = 700;
  globalThis.fetch = async (url) => Response.json({ ok: true, result: /sendMessage$/.test(String(url)) ? { message_id: ++next } : true });
  try {
    const request = await startTeamRequest(f.member, null, 'Tell the errors group about the outage', randomUUID(), null);
    const chief = (await getTeamAssignment(request.assignments[0].id!))!;
    await postToTeamTelegramGroups(chief, 'The payments API failed between 10:00 and 10:20', ['-1']);
    const posted = next;
    const history = await listTeamHistory(f.team.id, '-1', null, 50);
    assert.ok(history.some(m => m.output && m.telegramMessageId === posted && /payments API failed/.test(m.text)), 'the post is kept in the group\'s history');
    const reply = await f.message('what caused it?', { reply_to_message: { message_id: posted } });
    assert.deepEqual(await directTeamTargets(reply), [chief.role], 'a reply to the post is addressed to the Chief');
    const route = await teamReplyRoute(reply);
    assert.equal(route?.kind, 'continue', 'the reply continues the post\'s conversation');
  } finally { globalThis.fetch = original; }
});
