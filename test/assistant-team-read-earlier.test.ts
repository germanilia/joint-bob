import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './assistant-team-fixture.js';
import { acceptTeamAssignment, routeTeamAssignment } from '../src/assistant-teams/assignments.js';
import { deliverTeamOutbox } from '../src/assistant-teams/delivery.js';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { getTeam, getTeamAssignment, type TeamRoute } from '../src/assistant-teams/store.js';
import { callTeamTool } from '../src/assistant-teams/tools.js';
import { promptEnded, promptStarted } from '../src/assistant-collaboration/bridge-tools.js';
import { beginPersonalAssistantTurn, finishPersonalAssistantTurn } from '../src/personal-assistants.js';

async function coordinatorTurn(f: Awaited<ReturnType<typeof fixture>>, text: string, route: TeamRoute) {
  const source = await f.message(text);
  const [assignment] = await acceptTeamAssignment(f.member, source, [(await getTeam(f.team.id)).coordinatorRole!], null);
  await deliverTeamOutbox(f.team.id);
  await routeTeamAssignment(assignment.id, route);
  const live = (await getTeamAssignment(assignment.id))!;
  const { profile, destination } = await teamAssignmentDestination(live);
  await beginPersonalAssistantTurn(f.team.executorAccountId, profile.id, live.requestId, `${destination.engine}:${destination.sessionId}`, text, 'assistant');
  promptStarted(f.team.projectId, destination.sessionId, live.requestId);
  const identity = {
    account: { accountId: f.member.accountId, username: f.member.username, role: null, homeNodeId: f.member.homeNodeId, isRemoteLogin: false },
    projectId: f.team.projectId, conversationId: destination.sessionId, engine: destination.engine as 'pi',
  };
  const end = async () => {
    await finishPersonalAssistantTurn(f.team.executorAccountId, profile.id, live.requestId, '');
    promptEnded(f.team.projectId, destination.sessionId, live.requestId);
  };
  return { live, identity, end };
}

// "What is the status?" is a new request: the coordinator must be able to read what it handed out before, in that conversation only.
test('the coordinator reads work it delegated in an earlier request of the same conversation', async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ ok: true, result: { message_id: 700001 } });
  try {
    const first = await coordinatorTurn(f, 'Check everyone has access', { kind: 'new' });
    const delegated = await callTeamTool(first.identity, 'team_delegate', { role: 'qa', message: 'verify access' });
    assert.notEqual(delegated.isError, true, JSON.stringify(delegated));
    const childId = JSON.parse((delegated.content[0] as { text: string }).text).id as string;
    await first.end();

    const status = await coordinatorTurn(f, 'What is the status?', { kind: 'continue', subjectId: (await getTeamAssignment(first.live.id))!.subjectId! });
    const read = await callTeamTool(status.identity, 'team_read_assignment', { assignmentId: childId, includeTrace: false });
    assert.notEqual(read.isError, true, JSON.stringify(read));
    assert.match((read.content[0] as { text: string }).text, new RegExp(childId));
    await status.end();

    const elsewhere = await coordinatorTurn(f, 'Something unrelated', { kind: 'new' });
    const refused = await callTeamTool(elsewhere.identity, 'team_read_assignment', { assignmentId: childId });
    assert.equal(refused.isError, true, 'another conversation stays closed');
    await elsewhere.end();
  } finally { globalThis.fetch = originalFetch; }
});
