import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AuthSession } from '../src/auth.js';
import { requireTeamMember } from '../src/assistant-teams/access.js';
import { assignmentDatabase, getTeamRequestView, startTeamRequest } from '../src/assistant-teams/assignments.js';
import { getTeam, saveTeamSettings } from '../src/assistant-teams/store.js';
import { startTeamVoiceRequest, teamReplySpeech, TEAM_VOICE_MAX_BYTES, type Speak, type Transcribe } from '../src/assistant-teams/voice.js';
import { fixture } from './assistant-team-fixture.js';
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from './dev-nodes.js';

// A request spoken in a team's chat in the app: its words are what the team is asked, and only its answer is read back.

const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

/** A conversation of the app's own, so a request goes straight to it and nothing asks the decision model where it belongs. */
async function conversation(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  const id = randomUUID();
  await assignmentDatabase();
  f.db.prepare('INSERT INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(id, f.team.id, 'browser', null, JSON.stringify({ id, teamId: f.team.id, title: 'Trip', summary: '' }));
  return id;
}

/** The answer arrives: the coordinator's part is done with this result. */
function answer(f: Awaited<ReturnType<typeof fixture>>, assignmentId: string, result: string): void {
  const row = f.db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(assignmentId) as { record: string };
  f.db.prepare('UPDATE assistant_team_work SET phase=?, record=? WHERE assignment_id=?').run('done', JSON.stringify({ ...JSON.parse(row.record), phase: 'done', result }), assignmentId);
  f.db.prepare("UPDATE assistant_team_assignments SET record=json_set(record,'$.state','completed') WHERE id=?").run(assignmentId);
}

test('a spoken request is sent as its transcript, marked as spoken, and its answer is read back in the team voice', async () => {
  const f = await fixture();
  const subjectId = await conversation(f);
  const heard: unknown[] = [];
  const transcribe: Transcribe = async (projectId, audio, name, mimeType) => { heard.push({ projectId, bytes: audio.length, name, mimeType }); return '  Book a table for two on Saturday  '; };
  const request = await startTeamVoiceRequest(f.member, { role: null, audio: WEBM, mimeType: 'audio/webm;codecs=opus', requestId: randomUUID(), subjectId }, transcribe);
  assert.deepEqual(heard, [{ projectId: f.team.projectId, bytes: WEBM.length, name: 'voice.webm', mimeType: 'audio/webm' }]);
  assert.equal(request.text, 'Book a table for two on Saturday', 'the words are the message');
  assert.equal(request.voice, true);
  assert.equal(request.assignments[0].prompt, 'Book a table for two on Saturday', 'the note to answer for the ear is not shown as the person\'s words');
  assert.equal((await getTeamRequestView(f.team.id, request.id))?.voice, true, 'the mark is kept with the request');

  const settings = await getTeam(f.team.id);
  await saveTeamSettings(f.member, { ...settings.settings, voiceProvider: 'kokoro', kokoroVoice: 'am_michael' }, settings.revision, null);
  const said: { text: string; provider: string; voice: string }[] = [];
  const speak: Speak = async (_projectId, text, settings, voice) => { said.push({ text, provider: voice.reply, voice: settings.hostVoice }); return Buffer.from(`mp3:${said.length}`); };
  await assert.rejects(teamReplySpeech(f.member, request.id, speak), { status: 409, message: 'The answer has not arrived yet' });
  answer(f, request.assignments[0].id!, '**Done.** Table booked at 20:00.\n\n```\ncode is not read\n```\nSee https://example.com');
  const audio = await teamReplySpeech(f.member, request.id, speak);
  assert.equal(audio.toString(), 'mp3:1');
  assert.deepEqual(said, [{ text: 'Done. Table booked at 20:00. See', provider: 'kokoro', voice: 'am_michael' }], 'plain spoken words in the team\'s chosen voice');
  await teamReplySpeech(f.member, request.id, speak);
  assert.equal(said.length, 1, 'an answer is spoken once and replayed');
});

test('a long spoken answer is read in parts, and a typed request keeps a text-only answer', async () => {
  const f = await fixture();
  const subjectId = await conversation(f);
  const spoken = await startTeamVoiceRequest(f.member, { role: null, audio: WEBM, mimeType: 'audio/webm', requestId: randomUUID(), subjectId }, async () => 'Tell me everything');
  answer(f, spoken.assignments[0].id!, Array.from({ length: 400 }, (_, i) => `Sentence number ${i} is here.`).join(' '));
  const parts: string[] = [];
  const audio = await teamReplySpeech(f.member, spoken.id, async (_projectId, text) => { parts.push(text); return Buffer.from('x'); });
  assert.ok(parts.length >= 3, `spoken in parts: ${parts.length}`);
  assert.ok(parts.every(part => part.length <= 2000));
  assert.equal(audio.length, parts.length, 'the parts are joined into one recording');

  const typed = await startTeamRequest(f.member, null, 'Typed question', randomUUID(), subjectId);
  assert.equal(typed.voice, undefined);
  answer(f, typed.assignments[0].id!, 'A typed answer.');
  let asked = false;
  await assert.rejects(teamReplySpeech(f.member, typed.id, async () => { asked = true; return Buffer.from('x'); }), { status: 409 });
  assert.equal(asked, false, 'nothing is spoken for a typed request');
  await assert.rejects(teamReplySpeech(f.member, 'f'.repeat(64)), { status: 404 });
});

test('a recording is checked before anything listens to it, and nobody outside the team may send one', async () => {
  const f = await fixture();
  const subjectId = await conversation(f);
  let listened = 0;
  const transcribe: Transcribe = async () => { listened += 1; return 'words'; };
  const input = (audio: Buffer, mimeType = 'audio/webm') => ({ role: null, audio, mimeType, requestId: randomUUID(), subjectId });
  await assert.rejects(startTeamVoiceRequest(f.member, input(Buffer.concat([WEBM, Buffer.alloc(TEAM_VOICE_MAX_BYTES)])), transcribe), { status: 413 });
  await assert.rejects(startTeamVoiceRequest(f.member, input(Buffer.from('not audio at all')), transcribe), { status: 415 });
  await assert.rejects(startTeamVoiceRequest(f.member, input(WEBM, 'audio/flac'), transcribe), { status: 415 });
  await assert.rejects(startTeamVoiceRequest(f.member, input(WEBM, 'text/plain'), transcribe), { status: 415 });
  assert.equal(listened, 0, 'refused recordings are never transcribed');
  await assert.rejects(startTeamVoiceRequest(f.member, input(WEBM), async () => null), { status: 409, message: /Nothing here can transcribe speech. Choose an engine in Settings → Voice/ });
  await assert.rejects(startTeamVoiceRequest(f.member, input(WEBM), async () => '   '), { status: 422 });
  await assert.rejects(startTeamVoiceRequest(f.member, input(WEBM), async () => { throw new Error('engine down'); }), { status: 502, message: /could not be transcribed: engine down/ });

  // The routes take the person through requireTeamMember, as every other team route does.
  const outsider: AuthSession = { ...f.session, id: randomUUID(), userId: randomUUID(), accountId: randomUUID(), username: 'outsider' };
  await assert.rejects(requireTeamMember(outsider, f.team.id), { status: 403 });
});

test('the voice routes refuse a signed-out caller, an oversized or false recording, and a machine that cannot listen', { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-voice-'));
  const environment = await seedDevEnvironment(root, 1), node = environment.nodes[0];
  const child = await startDevNode(environment, node);
  try {
    const auth = await signIn(environment, node);
    const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Voice' });
    const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
    const url = `/assistant-teams/${teamId}/voice-requests`;
    const body = { audio: WEBM.toString('base64'), mimeType: 'audio/webm', role: null, requestId: randomUUID() };
    const signedOut = await fetch(`${node.url}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(signedOut.status, 401);
    assert.equal((await fetch(`${node.url}/api/assistant-teams/${teamId}/requests/${'a'.repeat(64)}/voice`)).status, 401);
    const oversized = await api<any>(node, auth, 'POST', url, { ...body, audio: 'A'.repeat(Math.ceil(TEAM_VOICE_MAX_BYTES / 3) * 4 + 4) });
    assert.equal(oversized.status, 400);
    assert.match(oversized.body.error, /larger than 10 MB/);
    assert.equal((await api<any>(node, auth, 'POST', url, { ...body, audio: Buffer.from('plain text').toString('base64') })).status, 415);
    assert.equal((await api<any>(node, auth, 'POST', '/assistant-teams/no-such-team/voice-requests', body)).status, 404);
    const unheard = await api<any>(node, auth, 'POST', url, body);
    assert.equal(unheard.status, 409, JSON.stringify(unheard.body));
    assert.match(unheard.body.error, /Nothing here can transcribe speech. Choose an engine in Settings → Voice/);
    assert.equal((await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/requests/${'a'.repeat(64)}/voice`)).status, 404);
    assert.equal((await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/requests/not-a-request/voice`)).status, 400);
  } finally {
    await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});

test('a machine that cannot listen, or a recording with no words, is a warning in the chat with no error report', async () => {
  const source = await readFile('public/app/control-team-work.js', 'utf8');
  assert.match(source, /\/voice-requests`, \{ method: 'POST', quietStatuses: \[409, 422\], body \}/);
  assert.match(source, /if \(!\[409, 422\]\.includes\(err\.status\)\) throw err;\s*toast\(err\.cause\.message, 8000, 'warning'\)/);
});
