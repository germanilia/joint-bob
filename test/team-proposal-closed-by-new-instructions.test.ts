import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { readTeamWork, startTeamRequest } from '../src/assistant-teams/assignments.js';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { proposalDatabase } from '../src/assistant-teams/proposals.js';
import { reportToTeam } from '../src/assistant-teams/reports.js';

// Sending other instructions while the Chief's proposal waits for approval answers it: the proposal is closed and its
// card leaves the screen, and the Chief's turn stops waiting. A proposal waiting for someone else stays.
test('new instructions close the proposal still waiting for the same person', async () => {
  const f = await fixture(), db = await proposalDatabase();
  const asked = await startTeamRequest(f.member, null, 'Set up the release crew', randomUUID(), null);
  const chief = (await getTeamAssignment(asked.assignments[0].id!))!;
  db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify({ ...chief, state: 'waiting_for_human' }), chief.id);
  const work = JSON.parse((db.prepare('SELECT record FROM assistant_team_work WHERE assignment_id=?').get(chief.id) as { record: string }).record);
  db.prepare('UPDATE assistant_team_work SET record=? WHERE assignment_id=?').run(JSON.stringify({ ...work, reason: 'awaiting_proposal_approval' }), chief.id);
  const proposal = (requestedBy: string) => {
    const id = randomUUID();
    const record = { id, teamId: f.team.id, assignmentId: chief.id, rootId: chief.rootId, requestedBy, proposedByRole: chief.role, summary: 'Add a release member', rationale: 'Releases need an owner.', changes: [], previews: [], state: 'pending', createdAt: new Date().toISOString() };
    db.prepare('INSERT INTO assistant_team_proposals (id, team_id, assignment_id, root_id, state, record) VALUES (?, ?, ?, ?, ?, ?)').run(id, f.team.id, chief.id, chief.rootId, 'pending', JSON.stringify(record));
    return id;
  };
  const mine = proposal(f.member.accountId), theirs = proposal('someone-else');
  const state = (id: string) => (db.prepare('SELECT state FROM assistant_team_proposals WHERE id=?').get(id) as { state: string }).state;

  // An automation's report or run is filed under the owner's account, but it is not the person answering.
  await reportToTeam(f.team.id, { text: 'The webhook "Error alert" finished (succeeded).', from: 'automation "Error alert"' });
  await startTeamRequest(f.member, null, 'Nightly check', randomUUID(), null, false, false, true);
  assert.equal(state(mine), 'pending', 'an automation closes no proposal waiting for the person');

  await startTeamRequest(f.member, null, 'Actually, just add a QA member', randomUUID(), null);
  assert.equal(state(mine), 'cancelled', 'my proposal is closed by my new instructions');
  assert.equal(state(theirs), 'pending', 'a proposal waiting for someone else stays');
  assert.equal((await getTeamAssignment(chief.id))!.state, 'waiting_for_human', 'the Chief still waits for the other decision');

  db.prepare("UPDATE assistant_team_proposals SET record=json_set(record,'$.requestedBy',?) WHERE id=?").run(f.member.accountId, theirs);
  await startTeamRequest(f.member, null, 'Forget that, ship it as is', randomUUID(), null);
  assert.equal(state(theirs), 'cancelled');
  assert.equal((await getTeamAssignment(chief.id))!.state, 'completed', 'the Chief no longer waits for an answer');
  assert.equal((await readTeamWork(f.team.id)).find(w => w.assignmentId === chief.id)!.reason, 'proposal_superseded');
});
