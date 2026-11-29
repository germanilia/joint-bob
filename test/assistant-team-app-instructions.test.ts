import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './assistant-team-fixture.js';
import { teamExecutionEvidence } from '../src/assistant-teams/conversations.js';
import { listTeamAgents, teamCoordinator, getTeam } from '../src/assistant-teams/store.js';
import type { TeamAssignment } from '../src/assistant-teams/store.js';

test('a request typed in the app carries the coordinator instructions after the person\'s words', async () => {
  const f = await fixture();
  const coordinator = await teamCoordinator(await getTeam(f.team.id));
  const specialist = (await listTeamAgents(f.team.id)).find(member => member.role !== coordinator)!;
  const assignment = (role: string) => ({ teamId: f.team.id, role, sourceMessageId: randomUUID(), subjectId: randomUUID() }) as TeamAssignment;
  const chief = await teamExecutionEvidence(assignment(coordinator!), 'Help me set up this team.');
  assert.ok(chief.startsWith('Help me set up this team.\n'), chief.slice(0, 80));
  assert.match(chief, /Connecting services:/);
  assert.equal(await teamExecutionEvidence(assignment(specialist.role), 'Check the mail.'), 'Check the mail.');
});
