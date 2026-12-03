import test from 'node:test';
import { getTeamAssignment } from '../src/assistant-teams/store.js';
import { routeTeamAssignment } from '../src/assistant-teams/assignments.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { teamAssignmentDestination } from '../src/assistant-teams/runtime.js';
import { listTeamAgents } from '../src/assistant-teams/store.js';
import { BrowserStore } from '../src/browser-store.js';
import { getPersonalAssistantById, personalAssistantDatabase } from '../src/personal-assistants.js';
import { grantMemberOwnConversation } from '../src/server/routes/assistant-team-ux.js';
import { fixture } from './assistant-team-fixture.js';
import { getTeam, saveTeamSettings } from '../src/assistant-teams/store.js';
import {
  deleteTeamMemory,
  listTeamMemoryChanges,
  listTeamMemoryTopics,
  readTeamMemoryTopic,
  revertTeamMemory,
  writeTeamMemory,
} from '../src/assistant-teams/memory.js';
import { decideTeamAutomationRequest, teamAutomationDatabase } from '../src/assistant-teams/automations.js';
import { cronStore } from '../src/cron.js';
import { TEAM_AUTOMATION_MEMBER_TOOLS, TEAM_MEMORY_TOOLS } from '../src/assistant-teams/tools.js';
import { acceptTeamAssignment } from '../src/assistant-teams/assignments.js';
import { readAssignmentExecutionDetail } from '../src/assistant-teams/proposals.js';
import { createTeamAccessRequest, listTeamAccessRequests, resolveTeamAccessRequest } from '../src/assistant-teams/access-requests.js';

test('team custom name, allowBob, and voiceProvider/kokoroVoice persist across saveTeamSettings', async () => {
  const f = await fixture();
  const initial = await getTeam(f.team.id);
  assert.equal(initial.name, null);

  const updated = await saveTeamSettings(
    f.member,
    { askThreshold: 0.75, actThreshold: 0.9, allowBob: false, voiceProvider: 'kokoro', kokoroVoice: 'am_michael' },
    initial.revision,
    'Home Chief of Staff',
  );
  assert.equal(updated.name, 'Home Chief of Staff');
  assert.equal(updated.settings.allowBob, false);
  assert.equal(updated.settings.voiceProvider, 'kokoro');
  assert.equal(updated.settings.kokoroVoice, 'am_michael');

  const reloaded = await getTeam(f.team.id);
  assert.equal(reloaded.name, 'Home Chief of Staff');
  assert.equal(reloaded.settings.voiceProvider, 'kokoro');
  assert.equal(reloaded.settings.allowBob, false);
});

test('team and member memory support full CRUD (create, read, update, list all scopes, delete, revert)', async () => {
  const f = await fixture();

  // Create collective team memory and member-scoped memory
  await writeTeamMemory(f.member, {
    topic: 'routing-rules',
    expectedRevision: 0,
    description: 'Shared routing rules',
    body: 'Bills go to /finance.',
    sourceMessageIds: [],
    scope: 'team',
  });
  await writeTeamMemory(
    f.member,
    {
      topic: 'accounts',
      expectedRevision: 0,
      description: 'Finance accounts',
      body: 'Read-only bank check.',
      sourceMessageIds: [],
      scope: 'member',
    },
    'qa',
  );

  // List all scopes returns both collective and per-member topics with role metadata
  const allTopics = await listTeamMemoryTopics(f.member, 0, 50, 'all');
  assert.equal(allTopics.length, 2);
  const teamTopic = allTopics.find(t => t.name === 'routing-rules');
  const memberTopic = allTopics.find(t => t.name === 'accounts');
  assert.equal(teamTopic?.scope, 'team');
  assert.equal(teamTopic?.role, null);
  assert.equal(memberTopic?.scope, 'member');
  assert.equal(memberTopic?.role, 'qa');

  // Update member topic
  const updated = await writeTeamMemory(
    f.member,
    {
      topic: 'accounts',
      expectedRevision: 1,
      description: 'Finance accounts',
      body: 'Read-only bank check + Gmail invoices.',
      sourceMessageIds: [],
      scope: 'member',
    },
    'qa',
  );
  assert.equal(updated.revision, 2);

  // Delete member topic and confirm it disappears from active list
  const deleted = await deleteTeamMemory(f.member, 'accounts', 2, 'qa');
  assert.equal(deleted.revision, 3);
  const afterDelete = await listTeamMemoryTopics(f.member, 0, 50, 'all');
  assert.equal(afterDelete.some(t => t.name === 'accounts'), false);
  const readDeleted = await readTeamMemoryTopic(f.member, 'accounts', 'qa');
  assert.equal(readDeleted.text, '');

  // Revert deletion restores the topic cleanly
  const changes = await listTeamMemoryChanges(f.member, 0, 20);
  const deleteChange = changes.find(c => c.topic === 'accounts' && c.revision === 3);
  assert.ok(deleteChange);
  await revertTeamMemory(f.member, deleteChange.id, 3);
  const restored = await readTeamMemoryTopic(f.member, 'accounts', 'qa');
  assert.match(restored.body, /Gmail invoices/);

  // Tool catalog exposes team_memory_delete
  assert.ok(TEAM_MEMORY_TOOLS.some(t => t.name === 'team_memory_delete'));
});

test('readAssignmentExecutionDetail returns redacted assignment details and handles missing conversation cleanly', async () => {
  const f = await fixture();
  const [assignment] = await acceptTeamAssignment(f.member, await f.message('/qa check build logs'), ['qa'], null);
  const detail = await readAssignmentExecutionDetail(f.team.id, assignment.id);
  assert.equal(detail.assignmentId, assignment.id);
  assert.equal(detail.role, 'qa');
  assert.equal(detail.delegated, false);
  assert.equal(detail.projectId, f.team.projectId);
  assert.ok(Array.isArray(detail.toolCalls));
});

test('team_request_access creates, deduplicates, guards roles, and resolves inline access requests', async () => {
  const f = await fixture();
  assert.ok(TEAM_AUTOMATION_MEMBER_TOOLS.some(t => t.name === 'team_request_access'));

  const [qaAssignment] = await acceptTeamAssignment(f.member, await f.message('/qa check WhatsApp'), ['qa'], null);

  // Specialist can request browser_login for itself
  const loginReq = await createTeamAccessRequest(qaAssignment.id, {
    kind: 'browser_login',
    label: 'WhatsApp Web',
    why: 'Need persistent WhatsApp session for chat summaries.',
    url: 'https://web.whatsapp.com',
  });
  assert.equal(loginReq.targetRole, 'qa');
  assert.equal(loginReq.state, 'pending');

  // Identical pending request deduplicates cleanly
  const dup = await createTeamAccessRequest(qaAssignment.id, {
    kind: 'browser_login',
    label: 'whatsapp web',
    why: 'Duplicate check',
    url: 'https://web.whatsapp.com',
  });
  assert.equal(dup.id, loginReq.id);

  // Specialist cannot request access for another role
  await assert.rejects(
    () => createTeamAccessRequest(qaAssignment.id, {
      role: 'bob',
      kind: 'secret',
      label: 'Other key',
      why: 'Should be blocked',
      variableNames: ['OTHER_API_KEY'],
    }),
    /own role/,
  );

  // Chief can request secret access for a specialist role
  const [chiefAssignment] = await acceptTeamAssignment(f.member, await f.message('/bob set up qa'), ['bob'], null);
  const secretReq = await createTeamAccessRequest(chiefAssignment.id, {
    role: 'qa',
    kind: 'secret',
    label: 'Jira API Token',
    why: 'Read sprint tickets for /qa.',
    variableNames: ['JIRA_URL', 'JIRA_TOKEN'],
  });
  assert.equal(secretReq.targetRole, 'qa');
  assert.deepEqual(secretReq.variableNames, ['JIRA_URL', 'JIRA_TOKEN']);

  const listed = await listTeamAccessRequests(f.team.id);
  assert.equal(listed.length, 2);

  const granted = await resolveTeamAccessRequest(f.team.id, loginReq.id, 'granted', f.member.accountId, { resourceId: 'prof-123' });
  assert.equal(granted.state, 'granted');
  assert.equal(granted.resourceId, 'prof-123');
});

async function memberWithLogin() {
  const f = await fixture();
  const [assignment] = await acceptTeamAssignment(f.member, await f.message('/qa check WhatsApp'), ['qa'], null);
  const agent = (await listTeamAgents(f.team.id)).find(item => item.role === 'qa')!;
  const profile = (await getPersonalAssistantById(agent.assistantId))!;
  const store = new BrowserStore();
  const login = store.createProfile(f.team.projectId, `Synthetic login ${randomUUID()}`, true);
  (await personalAssistantDatabase()).prepare('INSERT INTO personal_assistant_logins (assistant_id, profile_id, created_at) VALUES (?,?,?)').run(profile.id, login.id, new Date().toISOString());
  return { f, assignment, profile, store, login };
}

test('a member can open its logins in a new conversation before its first turn there', async () => {
  const { assignment, store, login } = await memberWithLogin();
  await routeTeamAssignment(assignment.id, { kind: 'new' });
  const { destination } = await teamAssignmentDestination((await getTeamAssignment(assignment.id))!);
  assert.ok(store.profileGrants(login.id).some(grant => grant.scope === 'conversation' && grant.conversationId === destination.sessionId), 'the login is attached before the turn runs');
  store.close();
});

test('opening an attached login restores the grant lost with the member\'s own conversation', async () => {
  const { f, profile, store, login } = await memberWithLogin();
  const access = { nodeId: f.team.hostNodeId, projectId: f.team.projectId, conversationId: profile.sessionId, workspaceId: null };
  await grantMemberOwnConversation(profile, f.team.projectId, login.id);
  store.dropConversationGrants(f.team.projectId, profile.sessionId);
  assert.equal(store.profileUsable(login.id, access), false, 'deleting the conversation drops the grant');
  await grantMemberOwnConversation(profile, f.team.projectId, login.id);
  assert.equal(store.profileUsable(login.id, access), true);
  store.close();
});

test('a schedule the Chief approves names a harness, so the machine\'s scheduler can still read every schedule', async () => {
  const f = await fixture();
  const target = (await listTeamAgents(f.team.id))[0];
  const id = randomUUID();
  const request = { id, teamId: f.team.id, assignmentId: randomUUID(), rootId: randomUUID(), requestedByRole: target.role, targetRole: target.role, name: 'Morning briefing', trigger: 'schedule',
    instructions: 'Deliver the briefing', schedule: { frequency: 'daily', hour: 9, minute: 0, weekday: 0, timezone: 'UTC' }, scheduleSummary: null, rationale: 'Asked for daily', enabled: true, pauseOnFailure: false, secretAccountIds: [], state: 'pending_chief', createdAt: new Date().toISOString() };
  (await teamAutomationDatabase()).prepare('INSERT INTO assistant_team_automation_requests (id, team_id, assignment_id, root_id, requested_by_role, state, record) VALUES (?,?,?,?,?,?,?)')
    .run(id, f.team.id, request.assignmentId, request.rootId, request.requestedByRole, request.state, JSON.stringify(request));
  const decided = await decideTeamAutomationRequest(f.team.id, id, 'approve', { kind: 'chief', role: target.role });
  assert.equal(decided.state, 'approved', decided.error);
  const task = cronStore().list().find(entry => entry.id === decided.automationId);
  assert.equal(task?.assistantId, target.assistantId);
  assert.ok(task?.engine);
});
