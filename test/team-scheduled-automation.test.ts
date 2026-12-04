import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './assistant-team-fixture.js';
import { getClusterNode } from '../src/cluster.js';
import { cronStore } from '../src/cron.js';
import { executeCronRun } from '../src/server/cron.js';
import { listTeamRequests } from '../src/assistant-teams/assignments.js';
import { listTeamAgents } from '../src/assistant-teams/store.js';

// A schedule a team approved belongs to a member. Its run used to go to that assistant alone, outside the team, where
// it failed with "Assistant could not classify this message" and never reached the team chat.
test("a team member's schedule asks the team, so its run shows in the team chat", async () => {
  const f = await fixture();
  const coordinator = (await listTeamAgents(f.team.id))[0];
  const node = await getClusterNode();
  const task = cronStore().create({ projectId: f.team.projectId, name: 'Morning briefing', prompt: 'Brief me on every channel', engine: 'pi',
    assistantId: coordinator.assistantId, creatorAccountId: f.member.accountId, sessionId: null, ownerNodeId: node.id, enabled: true, runInWorktree: false,
    schedule: { frequency: 'daily', hour: 9, minute: 0, weekday: 0, timezone: 'UTC' } });
  try {
    const run = cronStore().claim(task.id, node.id, task.nextRun)!;
    await executeCronRun(task, run);
    const finished = cronStore().history(task.id)[0];
    assert.equal(finished.status, 'succeeded', finished.error ?? '');
    const request = (await listTeamRequests(f.member)).find(view => view.text.includes('Brief me on every channel'));
    assert.ok(request, 'the run is a request in the team chat');
    assert.equal(request.browser, true);
    assert.match(request.subject?.title ?? '', /^Morning briefing · /, 'each run is its own conversation, named after the schedule');
    assert.equal(request.assignments[0].role, coordinator.role);

    // Running the same run again finds the same request instead of starting a second one.
    await executeCronRun(task, run);
    assert.equal((await listTeamRequests(f.member)).filter(view => view.text.includes('Brief me on every channel')).length, 1);
  } finally { cronStore().delete(task.id); }
});
