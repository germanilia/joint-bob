import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './assistant-team-fixture.js';
import { acceptTeamAssignment, assignmentDatabase, noticeTeamSignIn, routeTeamAssignment } from '../src/assistant-teams/assignments.js';
import { deliverTeamOutbox, listTeamOutbox } from '../src/assistant-teams/delivery.js';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { getTeam, getTeamAssignment } from '../src/assistant-teams/store.js';

// A member's browser that waits for a sign-in says so in the Telegram group the request came from, with where to sign in.
test('a sign-in a member waits for is posted to the group as a reply to the request, once', async () => {
  const f = await fixture(), original = globalThis.fetch, sends: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    sends.push({ method: String(url).split('/').at(-1), ...body });
    return Response.json({ ok: true, result: String(url).endsWith('/sendMessage') ? { message_id: 800 + sends.length } : true });
  }) as typeof fetch;
  try {
    const source = await f.message('/qa check the billing page');
    const [assignment] = await acceptTeamAssignment(f.member, source, ['qa'], null);
    await routeTeamAssignment(assignment.id, { kind: 'new' });
    const routed = (await getTeamAssignment(assignment.id))!;
    const { destination } = await teamAssignmentDestination(routed);
    const session = { projectId: (await getTeam(f.team.id)).projectId, conversationId: destination.sessionId };
    const request = { id: 'login-1', expectedOrigin: 'https://console.aws.amazon.com' };

    await noticeTeamSignIn(session, request);
    assert.ok(!(await listTeamOutbox(f.team.id)).some(row => row.kind === 'signin'), 'work that is not running waits for no one');

    const db = await assignmentDatabase();
    db.prepare('UPDATE assistant_team_assignments SET record=? WHERE id=?').run(JSON.stringify({ ...routed, state: 'running' }), routed.id);
    await noticeTeamSignIn(session, request);
    await noticeTeamSignIn(session, request);
    await deliverTeamOutbox(f.team.id);
    // The notice is delivered beside the caller; wait for Telegram to have it.
    for (let i = 0; i < 100 && !sends.some(send => /sign in/.test(send.text ?? '')); i++) await new Promise(resolve => setTimeout(resolve, 20));
    const posted = sends.filter(send => send.method === 'sendMessage' && /sign in/.test(send.text));
    assert.equal(posted.length, 1, 'the same sign-in is posted once');
    assert.match(posted[0].text, /^qa needs you to sign in to console\.aws\.amazon\.com\. Open its conversation in Joint Bob to sign in\.$/,
      'a machine without an address Telegram can open names where to go instead of a link');
    assert.equal(posted[0].reply_parameters.message_id, source.telegramMessageId, 'it answers the request it holds up');
    assert.equal(posted[0].chat_id, '-1');

    await noticeTeamSignIn({ projectId: session.projectId, conversationId: 'not-a-team-conversation' }, { id: 'login-2', expectedOrigin: 'https://example.com' });
    assert.equal((await listTeamOutbox(f.team.id)).filter(row => row.kind === 'signin').length, 1, 'a browser outside the team posts nothing');
  } finally { globalThis.fetch = original; }
});
