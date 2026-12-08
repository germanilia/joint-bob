import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './assistant-team-fixture.js';
import { getTeamAssignment, renameTeam, teamRolesSync, type TeamAssignment } from '../src/assistant-teams/store.js';
import { assignmentDatabase, cancelAllTeamWork, delegateToSubteam, publishTeamResult, readTeamWork, startTeamRequest } from '../src/assistant-teams/assignments.js';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { beginPersonalAssistantTurn } from '../src/personal-assistants.js';
import { promptEnded, promptStarted } from '../src/assistant-collaboration/bridge-tools.js';
import { linkSubteam, listSubteams, unlinkSubteam } from '../src/assistant-teams/subteams.js';
import { callTeamTool, listTeamTools } from '../src/assistant-teams/tools.js';

/** A live coordinator turn in the team, as the runtime makes it: only such a turn may hand work on. */
async function liveChief(f: Awaited<ReturnType<typeof fixture>>, text: string) {
  const db = await assignmentDatabase(), subjectId = randomUUID();
  db.prepare('INSERT INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId, f.team.id, 'browser', null, JSON.stringify({ id: subjectId, teamId: f.team.id, title: text, summary: '' }));
  const view = await startTeamRequest(f.member, null, text, randomUUID(), subjectId);
  const chief = (await getTeamAssignment(view.assignments[0].id!))!;
  const resolved = await teamAssignmentDestination(chief);
  await beginPersonalAssistantTurn(f.team.executorAccountId, resolved.profile.id, chief.requestId, `pi:${resolved.destination.sessionId}`, 'fixture', 'assistant');
  promptStarted(f.team.projectId, resolved.destination.sessionId, chief.requestId);
  const identity = { account: { accountId: f.member.accountId, username: f.member.username, role: null, homeNodeId: f.member.homeNodeId, isRemoteLogin: false }, projectId: f.team.projectId, conversationId: resolved.destination.sessionId, engine: 'pi' as const };
  return { chief, identity, end: () => promptEnded(f.team.projectId, resolved.destination.sessionId, chief.requestId) };
}
/** The sub-team's request for handed-down work, and its coordinator's assignment there. */
async function handedDown(subteamId: string): Promise<TeamAssignment[]> {
  const db = await assignmentDatabase();
  return (db.prepare('SELECT record FROM assistant_team_assignments WHERE team_id=? ORDER BY rowid').all(subteamId) as { record: string }[]).map(row => JSON.parse(row.record) as TeamAssignment);
}
function finish(db: Awaited<ReturnType<typeof assignmentDatabase>>, a: TeamAssignment, text: string) {
  const w = JSON.parse((db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(a.id) as { record: string }).record);
  db.prepare("UPDATE assistant_team_work SET phase='done', record=? WHERE assignment_id=?").run(JSON.stringify({ ...w, phase: 'done', result: text }), a.id);
  db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify({ ...a, state: 'completed' }), a.id);
}

test('a sub-team is linked one way, on the same machine, never in a loop', async () => {
  const above = await fixture(), below = await fixture();
  await renameTeam(above.team.id, 'Contigos'); await renameTeam(below.team.id, 'RnD');
  await assert.rejects(linkSubteam(above.team.id, above.team.id), /its own sub-team/);
  assert.deepEqual((await linkSubteam(above.team.id, below.team.id)).map(team => team.name), ['RnD']);
  await assert.rejects(linkSubteam(below.team.id, above.team.id), /already hands work to this team/, 'no loop');
  assert.deepEqual(await unlinkSubteam(above.team.id, below.team.id), []);
});

test('the Chief hands work to a sub-team; its Chief answers back, and a copy goes to the sub-team’s own group', async () => {
  const above = await fixture(), below = await fixture(), original = globalThis.fetch, sent: string[] = [];
  globalThis.fetch = async (_url, init) => { const body = JSON.parse(String(init?.body ?? '{}')); if (body.text) sent.push(`${body.chat_id}:${body.text}`); return Response.json({ ok: true, result: { message_id: 9000 + sent.length } }); };
  try {
    await renameTeam(above.team.id, 'Contigos'); await renameTeam(below.team.id, 'RnD');
    await linkSubteam(above.team.id, below.team.id);
    const { chief, identity, end } = await liveChief(above, 'Plan the new prototype');
    const names = (await listTeamTools(identity)).map(tool => tool.name);
    assert.ok(['team_list_subteams', 'team_delegate_subteam', 'team_subteam_memory'].every(name => names.includes(name)), names.join(','));
    const listed = JSON.parse((await callTeamTool(identity, 'team_list_subteams', {})).content[0].text as string);
    assert.deepEqual(listed.subteams.map((team: { name: string }) => team.name), ['RnD']);

    const handed = await delegateToSubteam(chief.id, 'rnd', 'Build a first prototype of the sign-in page');
    assert.equal(handed.subteamId, below.team.id);
    assert.deepEqual(await delegateToSubteam(chief.id, 'RnD', 'Build a first prototype of the sign-in page'), handed, 'the same hand-off is made once');
    const there = (await handedDown(below.team.id)).filter(a => !a.parentId);
    assert.equal(there.length, 1, 'one request in the sub-team');
    assert.equal(there[0].role, teamRolesSync(await assignmentDatabase(), below.team.id).coordinator, 'its own Chief takes it');
    const message = (await readTeamWork(below.team.id)).find(w => w.assignmentId === there[0].id)!.message;
    assert.match(message, /Contigos's Chief asks:\nBuild a first prototype/);
    assert.match(message, /end your answer with the question/);

    const db = await assignmentDatabase();
    finish(db, there[0], 'The prototype is in the sign-in branch.');
    await publishTeamResult(there[0].id);
    const answered = (await readTeamWork(above.team.id)).find(w => w.assignmentId === handed.id)!;
    assert.equal(answered.phase, 'done');
    assert.equal(answered.result, 'RnD: The prototype is in the sign-in branch.');
    assert.equal((await getTeamAssignment(handed.id))!.state, 'completed');
    assert.ok(sent.some(text => text.includes('The prototype is in the sign-in branch.')), `the sub-team's group hears it: ${sent.join(' | ')}`);

    // Work the sub-team drops still answers the team above, so its Chief does not wait forever.
    const second = await delegateToSubteam(chief.id, 'RnD', 'Also write its tests');
    await cancelAllTeamWork(below.team.id);
    const dropped = (await readTeamWork(above.team.id)).find(w => w.assignmentId === second.id)!;
    assert.equal(dropped.phase, 'done');
    assert.match(dropped.result!, /^RnD: its work on this was cancelled there/);
    end();
    assert.deepEqual((await listSubteams(below.team.id)), [], 'the sub-team hands nothing up');
  } finally { globalThis.fetch = original; }
});

test('a request sent to the sub-team directly is its own work, answered in its own place', async () => {
  const above = await fixture(), below = await fixture();
  await linkSubteam(above.team.id, below.team.id);
  const db = await assignmentDatabase(), subjectId = randomUUID();
  db.prepare('INSERT INTO assistant_team_subjects VALUES(?,?,?,?,?)').run(subjectId, below.team.id, 'browser', null, JSON.stringify({ id: subjectId, teamId: below.team.id, title: 'direct', summary: '' }));
  const view = await startTeamRequest(below.member, null, 'Check the build', randomUUID(), subjectId);
  const own = (await getTeamAssignment(view.assignments[0].id!))!;
  finish(db, own, 'The build is green.');
  await publishTeamResult(own.id);
  assert.equal((await readTeamWork(above.team.id)).length, 0, 'nothing reaches the team above');
});
