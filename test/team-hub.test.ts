import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { api, signIn } from './dev-nodes.js';
import { startTeamHubFixture } from './team-hub-fixture.js';
import { openChat } from './queued-prompt-harness.js';
import { openNodeDatabase } from '../src/node-database.js';

// A team lives on one machine. A member of its cluster steers it from their own machine, over the signed machine channel.
test('a cluster member steers a team hosted on another machine: sees it, sends it work, reads the answer', { timeout: 180_000 }, async () => {
  const { host, member, hostEnv, memberEnv, hostAuth, memberAuth, team, requests, stop } = await startTeamHubFixture();
  try {
    // The member's own machine lists the team that the host runs, with who is on it.
    const listed = await api<any>(member, memberAuth, 'GET', '/team-hub?fresh=1');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(listed.body.unreachable, [], 'every machine of the cluster answered');
    const remote = listed.body.teams.find((entry: any) => entry.id === team.id);
    assert.ok(remote, JSON.stringify(listed.body));
    assert.equal(remote.local, false, 'the team is not on the member machine');
    assert.equal(remote.hostNodeId, host.nodeId);
    assert.deepEqual(remote.members.map((entry: any) => entry.role), ['lead', 'qa']);
    assert.equal(remote.coordinatorRole, 'lead');

    // Work sent from the member machine starts on the host, as that person, and its answer is read back.
    const sent = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Check the sign-in page' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.request.assignments[0].role, 'qa');
    let view: any;
    for (let i = 0; i < 400; i++) {
      view = (await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests.find((entry: any) => entry.id === sent.body.request.id);
      if (view?.state === 'done' || view?.state === 'stopped') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(view?.state, 'done', JSON.stringify(view));
    const finalPart = view.assignments.find((entry: any) => !entry.delegated && entry.result);
    assert.equal(finalPart?.result, 'HUB_TEAM_ANSWER');
    assert.match(JSON.stringify(requests), /Check the sign-in page/, 'the member ran on the host with the person\'s words');

    // The team's conversation is in the member's own project list, named for who did what rather than for the assistant's instructions.
    const projects = (await api<any>(member, memberAuth, 'GET', '/projects?syncStatus=false')).body.projects;
    const shared = projects.find((entry: any) => entry.name === 'Assistant team');
    assert.ok(shared, 'the team project is shared with the cluster');
    let mine: any;
    for (let i = 0; i < 100 && !mine; i++) { // the conversation record reaches the member machine a moment after the project
      mine = (await api<any>(member, memberAuth, 'GET', `/projects/${shared.id}/sessions`)).body.sessions.find((entry: any) => entry.id === view.assignments[0].conversationId);
      if (!mine) await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(mine, 'the team conversation is listed on the member machine');
    assert.equal(mine.title, 'qa: Check the sign-in page');

    // Nothing to cancel or retry once it is done, and the host says so plainly.
    const cancelled = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/cancel`, { ref: view.shortId });
    assert.equal(cancelled.status, 409, JSON.stringify(cancelled.body));
    assert.match(cancelled.body.error, /done/);
    // A role that is not on the team is refused by the host, not invented.
    assert.equal((await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'nobody', message: 'x' })).status, 404);
    // The same person signed in on the team's own machine with their own account (not through their machine) steers it as well.
    const visiting = await signIn(memberEnv, host);
    const visited = await api<any>(host, visiting, 'GET', '/team-hub?fresh=1');
    assert.equal(visited.status, 200, JSON.stringify(visited.body));
    assert.equal(visited.body.teams.find((entry: any) => entry.id === team.id)?.local, true, 'a visitor sees the team on the machine they are signed in to');
    const visitSent = await api<any>(host, visiting, 'POST', `/team-hub/${team.id}/assign`, { role: null, message: 'Visitor request' });
    assert.equal(visitSent.status, 200, JSON.stringify(visitSent.body));
    assert.equal(visitSent.body.request.assignments[0].role, 'lead', 'no role goes to the coordinator');
    // The host's own people steer it through the same hub, with nothing remote in between.
    const own = await api<any>(host, hostAuth, 'GET', '/team-hub?fresh=1');
    assert.equal(own.body.teams.find((entry: any) => entry.id === team.id)?.local, true);
    // The chat shows the same cards on both machines: access and automation requests are read and decided from either.
    for (const [node, auth] of [[member, memberAuth], [host, hostAuth]] as const) {
      const access = await api<any>(node, auth, 'GET', `/team-hub/${team.id}/access-requests`);
      assert.equal(access.status, 200, JSON.stringify(access.body));
      assert.deepEqual(access.body, { requests: [] });
      const automations = await api<any>(node, auth, 'GET', `/team-hub/${team.id}/automations`);
      assert.equal(automations.status, 200, JSON.stringify(automations.body));
      assert.deepEqual([automations.body.automations, automations.body.requests], [[], []]);
      const unknown = await api<any>(node, auth, 'POST', `/team-hub/${team.id}/automations/requests/${randomUUID()}/decide`, { decision: 'approve' });
      assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
      assert.match(unknown.body.error, /Unknown team automation request/);
    }
  } finally { await stop(); }
});

// A request that is running on the host is stopped from the member's machine: the turn is told to stop and nothing comes back.
test('a running team request is stopped from another machine, and its late answer is dropped', { timeout: 180_000 }, async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { member, memberAuth, team, requests, hostOutput, stop } = await startTeamHubFixture({ answer: 'LATE_ANSWER', hold: () => held });
  try {
    const sent = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Take your time' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    for (let i = 0; i < 300 && requests.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(requests.length, 1, 'the member is working: its model call is open');
    const running = (await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests[0];
    assert.equal(running.state, 'running');
    const cancelled = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/cancel`, { ref: null });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.request.state, 'cancelled');
    assert.equal(cancelled.body.stopFailures, 0, `the running turn was told to stop: ${hostOutput().split('\n').filter(line => /Could not stop/.test(line)).join(' | ')}`);
    release();
    await new Promise(resolve => setTimeout(resolve, 2000));
    const after = (await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests[0];
    assert.equal(after.state, 'cancelled', 'a late answer does not bring a cancelled request back');
    assert.equal(after.assignments[0].result, null);
  } finally { release(); await stop(); }
});

// fix: "Team chief turn failed Error: Assignment is not executable" (joint-bob-contigos 2.363.49, 2026-12-08).
// Cancelling stops the member's conversation while its team prompt still waits there; when a person later sends
// that conversation a message, the queue resumes and refuses the cancelled prompt. That stop is a warning, not an error report.
test('a team turn cancelled before it started is refused later without an error report', { timeout: 180_000 }, async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { host, hostAuth, member, memberAuth, team, requests, hostOutput, stop } = await startTeamHubFixture({ hold: () => held });
  const waitUntil = async (what: string, done: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 1500; i++) { if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.fail(`timed out waiting for ${what}`);
  };
  try {
    const sent = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Take your time' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await waitUntil('the request to run', async () => (await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests[0]?.state === 'running');
    const cancelled = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/cancel`, { ref: null });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    const db = openNodeDatabase(path.join(host.dataDir, 'node.db'));
    const conversation = db.prepare('SELECT project_id projectId, engine, conversation_id conversationId FROM assistant_team_conversations WHERE team_id=?').get(team.id) as { projectId: string; engine: string; conversationId: string };
    db.close();
    const chat = openChat(host.url, hostAuth.cookie, conversation.projectId, `draft:${conversation.engine}:${conversation.conversationId}`, { sessionId: conversation.conversationId });
    try {
      await waitUntil('the conversation to open', () => chat.messages.some(message => message.type === 'ready'));
      chat.socket.send(JSON.stringify({ type: 'prompt', message: 'I am back', requestId: randomUUID() }));
      release();
      await waitUntil('the cancelled turn to end', () => /Team qa turn (stopped|failed)/.test(hostOutput()));
    } finally { chat.socket.close(); }
    assert.match(hostOutput(), /Team qa turn stopped: its request was cancelled/);
    assert.doesNotMatch(hostOutput(), /Team qa turn failed/, 'a cancelled turn is never sent as an error report');
    assert.equal(requests.length, 0, 'the cancelled request never reached the model');
  } finally { release(); await stop(); }
});

// A cluster keeps one team: a member removes a spare one from their own machine. Work still running is stopped first.
test('a team is deleted from another machine with its project, stopping work that still runs', { timeout: 180_000 }, async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { host, member, hostAuth, memberAuth, team, requests, stop } = await startTeamHubFixture({ hold: () => held });
  try {
    const sent = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Busy work' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    for (let i = 0; i < 300 && requests.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests[0]?.state, 'running');

    const deleted = await api<any>(member, memberAuth, 'DELETE', `/team-hub/${team.id}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.deleted, team.id);
    // Gone on both machines' pickers, and the host no longer keeps its project or the workspace made for it.
    assert.deepEqual((await api<any>(member, memberAuth, 'GET', '/team-hub?fresh=1')).body.teams, []);
    assert.deepEqual((await api<any>(host, hostAuth, 'GET', '/team-hub?fresh=1')).body.teams, []);
    assert.equal((await api<any>(host, hostAuth, 'GET', `/assistant-teams/${team.id}`)).status, 404);
    const hostProjects = (await api<any>(host, hostAuth, 'GET', '/projects?syncStatus=false')).body.projects;
    assert.equal(hostProjects.some((entry: any) => entry.id === team.projectId), false, 'the team project is removed on the host');
    const workspaces = (await api<any>(host, hostAuth, 'GET', '/workspaces')).body;
    assert.doesNotMatch(JSON.stringify(workspaces), /"Team [0-9a-f-]+"/, 'the team workspace is removed on the host');
  } finally { release(); await stop(); }
});

// The open chat polls while its host restarts: away and still starting are one thing, a 503 the page says in place.
test('a host that is away or still starting answers the member machine with 503', { timeout: 180_000 }, async () => {
  const { host, member, memberAuth, team, down, stop } = await startTeamHubFixture();
  const starting = createServer((_request, response) => {
    response.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' }).end(JSON.stringify({ error: 'This node is starting' }));
  });
  try {
    assert.equal((await api<any>(member, memberAuth, 'GET', '/team-hub?fresh=1')).body.teams[0]?.id, team.id);
    await down('host');
    const away = await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/proposals`);
    assert.equal(away.status, 503, JSON.stringify(away.body));
    assert.match(away.body.error, /did not answer/);

    await new Promise<void>(resolve => starting.listen(host.port, '127.0.0.1', resolve));
    const waiting = await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/proposals`);
    assert.equal(waiting.status, 503, JSON.stringify(waiting.body));
    assert.equal(waiting.body.error, 'The machine that hosts the team is starting');
  } finally {
    await new Promise(resolve => starting.close(resolve));
    await stop();
  }
});

test('a host that stops answering does not hold up the member machine: its teams are given as last seen', { timeout: 180_000 }, async () => {
  const { host, member, memberAuth, team, down, stop } = await startTeamHubFixture({ memberEnv: { JOINT_BOB_TEAM_HUB_CURRENT_MS: '200' } });
  // Takes every request and never answers, as a machine that is up but swamped.
  const held: import('node:http').ServerResponse[] = [];
  const silent = createServer((_request, response) => { held.push(response); });
  try {
    assert.equal((await api<any>(member, memberAuth, 'GET', '/team-hub?fresh=1')).body.teams[0]?.id, team.id);
    await down('host');
    await new Promise<void>(resolve => silent.listen(host.port, '127.0.0.1', resolve));
    // Longer than an answer used to be kept (5 s), so this is past both the old and the shortened current window.
    await new Promise(resolve => setTimeout(resolve, 5_500));
    for (const route of ['/team-hub', '/control-center/summary', '/control-center/board']) {
      const started = Date.now();
      const answer = await api<any>(member, memberAuth, 'GET', route);
      assert.equal(answer.status, 200, `${route}: ${JSON.stringify(answer.body)}`);
      assert.ok(Date.now() - started < 3_000, `${route} waited ${Date.now() - started} ms for the host`);
      if (route === '/team-hub') assert.equal(answer.body.teams[0]?.id, team.id, 'the team as last seen');
    }
  } finally {
    for (const response of held) response.destroy();
    await new Promise(resolve => silent.close(resolve));
    await stop();
  }
});
