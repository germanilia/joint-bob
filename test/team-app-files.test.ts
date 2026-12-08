// Files attached in a team's chat in the app reach the team whole, saved in its project; the person and the group see them by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fixture } from './assistant-team-fixture.js';
import { readTeamWork, recoverTeamWork, startTeamRequest } from '../src/assistant-teams/assignments.js';
import { postAppMessageToTeamGroup } from '../src/assistant-teams/app-group.js';
import { isTeamTextFile, saveTeamAppFiles, TEAM_APP_FILE_BYTES } from '../src/assistant-teams/app-files.js';
import { getProject } from '../src/store.js';

const SETUP = '# Setup\n\n## B. Member instructions\n\nYou are the qa member.\n';
const file = (name: string, mimeType: string, content: string | Buffer) => ({ name, mimeType, data: Buffer.from(content).toString('base64') });

function fakeTelegram() {
  const original = globalThis.fetch, sends: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/setMessageReaction')) return Response.json({ ok: true, result: true });
    if (!String(url).includes('/sendMessage')) throw new Error('synthetic outage');
    sends.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { message_id: 700 + sends.length } });
  }) as typeof fetch;
  return { sends, restore: () => { globalThis.fetch = original; } };
}

test('a text file is read by its name even when it arrives labelled only as bytes', () => {
  assert.ok(isTeamTextFile('RND-TEAM-SETUP.md', 'application/octet-stream'));
  assert.ok(isTeamTextFile('notes', 'text/plain'));
  assert.ok(isTeamTextFile('config', 'application/json'));
  assert.ok(!isTeamTextFile('photo.png', 'image/png'));
  assert.ok(!isTeamTextFile('archive.zip', 'application/zip'));
});

test('attached files are saved in the team project, text files with their text', async () => {
  const f = await fixture(), requestId = randomUUID();
  const saved = await saveTeamAppFiles(f.team.id, requestId, [file('setup.md', 'application/octet-stream', SETUP), file('photo.png', 'image/png', 'png'), file('bundle.zip', 'application/zip', 'zip')]);
  const project = await getProject(f.team.projectId);
  for (const attachment of saved) assert.ok(attachment.path!.startsWith(`${project!.path}/.joint-bob-attachments/team-app/${requestId}/`));
  assert.equal(await readFile(saved[0].path!, 'utf8'), SETUP);
  assert.equal(saved[0].extractedText, SETUP);
  assert.equal(saved[1].extractedText, undefined);
  assert.equal(saved[1].problem, undefined, 'an image needs no note');
  assert.match(saved[2].problem!, /open it from its path/);
  await assert.rejects(saveTeamAppFiles(f.team.id, randomUUID(), [file('big.bin', 'application/octet-stream', Buffer.alloc(TEAM_APP_FILE_BYTES + 1))]), (error: any) => error.status === 413);
});

test('in the app a request shows its files by name and the member reads them whole', async () => {
  const f = await fixture(), requestId = randomUUID();
  const attachments = await saveTeamAppFiles(f.team.id, requestId, [file('setup.md', 'text/markdown', SETUP)]);
  const request = await startTeamRequest(f.member, 'qa', 'Add the members in this file', requestId, null, false, false, false, null, null, attachments);
  assert.equal(request.text, 'Add the members in this file\n📎 setup.md');
  const work = (await readTeamWork(f.team.id)).find(w => w.message.includes('Add the members'))!;
  assert.ok(work.message.includes('You are the qa member.'), 'the member gets the file text');
  assert.ok(work.message.includes(attachments[0].path!), 'and its path');
});

test('with a team group the file is named in the group and the member reads it whole', async () => {
  const f = await fixture(), telegram = fakeTelegram();
  try {
    const requestId = randomUUID();
    const attachments = await saveTeamAppFiles(f.team.id, requestId, [file('setup.md', 'application/octet-stream', SETUP)]);
    await postAppMessageToTeamGroup(f.member, '-1', { role: 'qa', message: 'Add the members in this file', requestId, subjectId: null, attachments });
    assert.equal(telegram.sends[0].text, 'assignment (app): /qa Add the members in this file\n📎 setup.md', 'the group sees the name, not the contents');
    await recoverTeamWork(f.team.id);
    let work;
    for (let i = 0; i < 100 && !work; i++) { work = (await readTeamWork(f.team.id)).find(w => w.message.includes('Add the members')); if (!work) await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.ok(work, 'the call became work');
    assert.ok(work.message.includes('You are the qa member.'), 'the member gets the file text');
  } finally { telegram.restore(); }
});
