import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './assistant-team-fixture.js';
import { assignmentDatabase, publishTeamResult, readTeamWork, recoverTeamWork, startTeamAutomationRequest } from '../src/assistant-teams/assignments.js';
import { postAppMessageToTeamGroup, teamChatView } from '../src/assistant-teams/app-group.js';
import { listTeamOutbox } from '../src/assistant-teams/delivery.js';
import { ingestTeamTelegramUpdate } from '../src/assistant-teams/telegram.js';
import { teamDefaultChat, telegramDatabase } from '../src/assistant-teams/telegram-store.js';
import { reportToTeam } from '../src/assistant-teams/reports.js';
import { getTeam, listTeamAgents, saveTeamSettings, teamRolesSync } from '../src/assistant-teams/store.js';

// With a default Telegram group, the team's chat in the app and the group are one conversation.

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail(`timed out waiting for ${what}`);
}

function fakeTelegram() {
  const original = globalThis.fetch, sends: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/setMessageReaction')) { sends.push({ ...JSON.parse(String(init?.body)), text: '' }); return Response.json({ ok: true, result: true }); }
    if (!String(url).includes('/sendMessage')) throw new Error('synthetic outage');
    sends.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { message_id: 500 + sends.length } });
  }) as typeof fetch;
  return { sends, restore: () => { globalThis.fetch = original; } };
}

test('an app message goes to the default group with its writer\'s name and is handled as a group message', async () => {
  const f = await fixture(), telegram = fakeTelegram();
  try {
    const team = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...team.settings, telegramListening: 'addressed', telegramDefaultChat: '-1' }, team.revision);
    assert.equal(await teamDefaultChat(f.team.id), '-1');

    const chatting = randomUUID();
    const posted = await postAppMessageToTeamGroup(f.member, '-1', { role: null, message: 'Lunch at one?', requestId: chatting, subjectId: null });
    assert.deepEqual(telegram.sends[0], { chat_id: '-1', text: 'assignment (app): Lunch at one?' });
    assert.equal((await postAppMessageToTeamGroup(f.member, '-1', { role: null, message: 'Lunch at one?', requestId: chatting, subjectId: null })).telegramMessageId, posted.telegramMessageId);
    assert.equal(telegram.sends.length, 1, 'the same request is posted once');
    await recoverTeamWork(f.team.id);
    assert.equal((await readTeamWork(f.team.id)).length, 0, 'untagged, a team that answers only what is addressed to it leaves it alone, as in the group');

    const asked = await postAppMessageToTeamGroup(f.member, '-1', { role: 'qa', message: 'inspect the outage', requestId: randomUUID(), subjectId: null });
    assert.equal(telegram.sends[1].text, 'assignment (app): /qa inspect the outage', 'a member chosen in the app is called as in the group');
    await recoverTeamWork(f.team.id);
    await until(() => telegram.sends.some(send => send.reaction), 'the seen mark');
    assert.equal(telegram.sends.find(send => send.reaction).message_id, asked.telegramMessageId, 'the team marks the posted message as seen in the group');
    const work = await readTeamWork(f.team.id);
    assert.equal(work.length, 1);

    // Someone in the group who never enrolled is part of the conversation too.
    await ingestTeamTelegramUpdate(f.team.id, { update_id: 9001, message: { message_id: 9001, chat: { id: -1, type: 'supergroup' }, from: { id: 8, first_name: 'Dana' }, date: 2, text: 'I can do lunch' } });
    const view = await teamChatView(f.member);
    assert.equal(view.defaultChat, '-1');
    assert.deepEqual(view.messages.filter(entry => !entry.role).map(entry => [entry.author, entry.mine, entry.text]), [['assignment', true, 'Lunch at one?'], ['Dana', false, 'I can do lunch']]);
    assert.ok(!view.messages.some(entry => entry.text.includes('inspect the outage')), 'a request shows once, as a request');
    const rootId = (await assignmentDatabase()).prepare("SELECT id FROM assistant_team_roots WHERE team_id=? AND json_extract(record,'$.source.id')=?").get(f.team.id, asked.id) as { id: string };
    assert.deepEqual(view.authors[rootId.id], { name: 'assignment', mine: true, messageId: asked.id });
  } finally { telegram.restore(); }
});

test('an automation\'s answer is posted to the default group, and a team without one keeps it in the app', async () => {
  const f = await fixture(), telegram = fakeTelegram();
  try {
    const db = await assignmentDatabase(), coordinator = teamRolesSync(db, f.team.id).coordinator!;
    const assistantId = (await listTeamAgents(f.team.id)).find(agent => agent.role === coordinator)!.assistantId;
    const finish = async (requestId: string) => {
      const view = (await startTeamAutomationRequest(assistantId, f.member.accountId, 'Daily report · 7 Dec', 'Write the daily report', requestId))!;
      const row = db.prepare('SELECT id,record FROM assistant_team_assignments WHERE team_id=? AND json_extract(record,\'$.rootId\')=?').get(f.team.id, view.id) as { id: string; record: string };
      // Team work is not started here, so nothing runs it: the turn is finished as a model would.
      db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(row.record), state: 'completed' }), row.id);
      const work = JSON.parse((db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(row.id) as { record: string }).record);
      db.prepare("UPDATE assistant_team_work SET phase='done',record=? WHERE assignment_id=?").run(JSON.stringify({ ...work, phase: 'done', result: 'All green.', reason: null, error: undefined }), row.id);
      await publishTeamResult(row.id);
      return row.id;
    };
    const kept = await finish(randomUUID());
    assert.ok(!(await listTeamOutbox(f.team.id)).some(row => row.assignmentId === kept), 'without a default group the answer stays in the app');
    const team = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...team.settings, telegramDefaultChat: '-1' }, team.revision);
    const posted = await finish(randomUUID());
    const notice = (await listTeamOutbox(f.team.id)).find(row => row.assignmentId === posted);
    assert.equal(notice?.chatId, '-1');
    assert.equal(notice?.text, `Daily report · 7 Dec\n\n${coordinator}: All green.`);
    assert.equal(notice?.state, 'sent');
    assert.ok(!(await teamChatView(f.member)).messages.some(entry => entry.text.includes('All green.')), 'the announced answer is already in requests, not duplicated as a group message');
  } finally { telegram.restore(); }
});

test('a report sent to one chosen group is posted only there, even with a team chat group', async () => {
  const f = await fixture(), telegram = fakeTelegram();
  try {
    (await telegramDatabase()).prepare('INSERT INTO assistant_team_telegram_groups VALUES(?,?)').run(f.team.id, '-2');
    const team = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...team.settings, telegramDefaultChat: '-1' }, team.revision);
    const db = await assignmentDatabase();
    const finish = async (view: { id: string }) => {
      const row = db.prepare('SELECT id,record FROM assistant_team_assignments WHERE team_id=? AND json_extract(record,\'$.rootId\')=?').get(f.team.id, view.id) as { id: string; record: string };
      db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(row.record), state: 'completed' }), row.id);
      const work = JSON.parse((db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(row.id) as { record: string }).record);
      db.prepare("UPDATE assistant_team_work SET phase='done',record=? WHERE assignment_id=?").run(JSON.stringify({ ...work, phase: 'done', result: 'Three errors in the API logs.', reason: null, error: undefined }), row.id);
      await publishTeamResult(row.id);
      return (await listTeamOutbox(f.team.id)).filter(entry => entry.assignmentId === row.id && entry.kind === 'notice').map(entry => entry.chatId);
    };
    assert.deepEqual(await finish(await reportToTeam(f.team.id, { text: 'Log errors found', id: 'run-1', from: 'automation "Log errors"', chatId: '-2' })), ['-2'], 'only the chosen group gets it');
    assert.deepEqual(await finish(await reportToTeam(f.team.id, { text: 'Log errors found', id: 'run-2', from: 'automation "Log errors"' })), ['-1'], 'without a choice the team chat group gets it');
  } finally { telegram.restore(); }
});

test('an app message longer than Telegram allows goes to the group in parts, and the team reads it whole', async () => {
  const f = await fixture(), telegram = fakeTelegram();
  try {
    const team = await getTeam(f.team.id);
    await saveTeamSettings(f.member, { ...team.settings, telegramDefaultChat: '-1' }, team.revision);
    const long = Array.from({ length: 120 }, (_, i) => `Line ${i}: ${'detail '.repeat(10)}`).join('\n');
    assert.ok(long.length > 4096);
    const posted = await postAppMessageToTeamGroup(f.member, '-1', { role: null, message: long, requestId: randomUUID(), subjectId: null });
    const parts = telegram.sends.filter(send => send.text);
    assert.ok(parts.length >= 2, 'sent in parts');
    for (const part of parts) assert.ok(part.text.length <= 4096);
    assert.equal(parts.map(part => part.text).join('\n').replace(/^assignment \(app\): /, '').replace(/\s+/g, ' '), long.replace(/\s+/g, ' ').trim(), 'nothing is lost between the parts');
    assert.equal(posted.telegramMessageId, 501, 'the first part is the message replies answer');
    assert.ok(parts.slice(1).every(part => part.reply_parameters.message_id === 501), 'later parts follow the first');
    const view = await teamChatView(f.member);
    assert.equal(view.messages.find(entry => entry.id === posted.id)?.text, long, 'the team keeps the whole text');
    // One word longer than a part is cut rather than refused.
    await postAppMessageToTeamGroup(f.member, '-1', { role: null, message: 'x'.repeat(9000), requestId: randomUUID(), subjectId: null });
    assert.ok(telegram.sends.slice(parts.length).every(send => send.text.length <= 4096));
    // A hard cut falling inside an emoji keeps it whole: each part is valid text and together they are the message.
    const sentBefore = telegram.sends.length, emojis = `x${'😀'.repeat(3000)}`;
    await postAppMessageToTeamGroup(f.member, '-1', { role: null, message: emojis, requestId: randomUUID(), subjectId: null });
    const emojiParts = telegram.sends.slice(sentBefore).map(send => send.text as string);
    assert.ok(emojiParts.length >= 2 && emojiParts.every(part => part.isWellFormed()), 'no emoji is split between parts');
    assert.equal(emojiParts.join(''), `assignment (app): ${emojis}`);
  } finally { telegram.restore(); }
});
