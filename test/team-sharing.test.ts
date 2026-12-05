import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { accountIdFor } from '../src/accounts.js';
import { api, signIn } from './dev-nodes.js';
import { signedNodeRequest } from './signed-node-request.js';
import { startTeamHubFixture } from './team-hub-fixture.js';

// A team belongs to one cluster. The administrator of its machine may share it with other clusters that machine is in; their
// people then use it in full, from the host and from their own machines, until it is unshared.
test('a team shared with a second cluster is used in full by that cluster, and only while it is shared', { timeout: 300_000 }, async () => {
  const { host, member, memberEnv, hostAuth, memberAuth, team, clusterId: second, teamClusterId: own, stop } = await startTeamHubFixture({ privateTeamCluster: true, answer: 'SHARED_TEAM_ANSWER' });
  try {
    assert.notEqual(own, second);
    const sharingPath = `/assistant-teams/${team.id}/sharing`;
    const visitor = await signIn(memberEnv, host); // the second cluster's person, signed in on the team's machine: not its administrator
    const claim = (clusterId: string) => ({ clusterId, accountId: accountIdFor(member.nodeId, 'secondhuman'), homeNodeId: member.nodeId, username: 'secondhuman' });
    const peer = async (operation: string, clusterId: string) => {
      const response = await signedNodeRequest(memberEnv, member, host, 'POST', `/api/cluster/v2/assistant-teams/${operation}`, { member: claim(clusterId), ...(operation === 'list' ? {} : { teamId: team.id }) });
      return { status: response.status, body: await response.json() as any };
    };
    const listedOnMember = async () => (await api<any>(member, memberAuth, 'GET', '/team-hub?fresh=1')).body.teams.find((entry: any) => entry.id === team.id);
    const hostReads = ['', '/agents', '/memory/topics', '/storage', '/assignments', '/sharing'];
    const visitorReads = async () => Promise.all(hostReads.map(async suffix => (await api<any>(host, visitor, 'GET', `/assistant-teams/${team.id}${suffix}`)).status));
    const visitorSeesProject = async () => (await api<any>(host, visitor, 'GET', '/projects?syncStatus=false')).body.projects.some((entry: any) => entry.id === team.projectId);

    // Before sharing: a member of the second cluster neither sees nor uses the team, from their machine or on the host.
    assert.equal(await listedOnMember(), undefined, 'the team is not listed on the member machine');
    assert.equal((await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Too early' })).status, 404);
    assert.deepEqual((await peer('list', second)).body.teams, [], 'the host lists nothing for the second cluster');
    assert.equal((await peer('get', second)).status, 403, 'the host refuses a member of a cluster the team is not shared with');
    assert.equal((await peer('requests', second)).status, 403);
    assert.equal((await peer('get', own)).status, 403, 'naming the team\'s own cluster does not help a machine that is not in it');
    assert.deepEqual(await visitorReads(), hostReads.map(() => 403), 'nothing of the team is read on the host');
    assert.equal(await visitorSeesProject(), false, 'nor its project');
    assert.equal((await api<any>(host, visitor, 'PUT', sharingPath, { clusterIds: [own, second] })).status, 403, 'an outsider cannot share the team with their own cluster');

    // What the administrator is offered: the host's clusters, the team's own already in.
    const offered = await api<any>(host, hostAuth, 'GET', sharingPath);
    assert.equal(offered.status, 200, JSON.stringify(offered.body));
    assert.equal(offered.body.canEdit, true);
    assert.deepEqual(offered.body.clusters, [{ id: own, name: 'Team only', own: true, shared: true }, { id: second, name: 'Hub fixture', own: false, shared: false }]);

    // Refused: a cluster that does not exist, one the host is not in, and leaving out the team's own cluster.
    const foreign = (await api<any>(member, memberAuth, 'POST', '/clusters', { name: 'Member only' })).body.snapshot.body.clusterId;
    for (const outside of [randomUUID(), foreign]) {
      const refused = await api<any>(host, hostAuth, 'PUT', sharingPath, { clusterIds: [own, outside] });
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.match(refused.body.error, /not a member of that cluster/);
    }
    const withoutOwn = await api<any>(host, hostAuth, 'PUT', sharingPath, { clusterIds: [second] });
    assert.equal(withoutOwn.status, 400, JSON.stringify(withoutOwn.body));
    assert.match(withoutOwn.body.error, /own cluster/);
    assert.equal(await listedOnMember(), undefined, 'a refused change shares nothing');

    // The administrator shares it with the second cluster.
    const shared = await api<any>(host, hostAuth, 'PUT', sharingPath, { clusterIds: [own, second] });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.deepEqual(shared.body.clusters.map((cluster: any) => [cluster.id, cluster.shared]), [[own, true], [second, true]]);

    // From the member's own machine, over the signed machine channel: listed, opened, sent work, answer read.
    const remote = await listedOnMember();
    assert.ok(remote, 'the team is listed on the member machine');
    assert.deepEqual([remote.local, remote.shared, remote.clusterId, remote.hostNodeId], [false, true, second, host.nodeId]);
    assert.deepEqual(remote.members.map((entry: any) => entry.role), ['lead', 'qa']);
    assert.equal((await peer('get', second)).body.team?.id, team.id, 'the host admits a verified member of the shared cluster');
    assert.equal((await peer('get', foreign)).status, 403, 'and still no one through a cluster it is not shared with');
    const sent = await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Check the shared team' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    let view: any;
    for (let i = 0; i < 400; i++) {
      view = (await api<any>(member, memberAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests.find((entry: any) => entry.id === sent.body.request.id);
      if (view?.state === 'done' || view?.state === 'stopped') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(view?.state, 'done', JSON.stringify(view));
    assert.equal(view.assignments.find((entry: any) => !entry.delegated && entry.result)?.result, 'SHARED_TEAM_ANSWER');
    // Its conversation reaches the member machine with the team's project.
    let conversation: any;
    for (let i = 0; i < 100 && !conversation; i++) {
      const project = (await api<any>(member, memberAuth, 'GET', '/projects?syncStatus=false')).body.projects.find((entry: any) => entry.id === team.projectId);
      conversation = project && (await api<any>(member, memberAuth, 'GET', `/projects/${project.id}/sessions`)).body.sessions?.find((entry: any) => entry.id === view.assignments[0].conversationId);
      if (!conversation) await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(conversation, 'the team conversation is listed on the member machine');

    // On the host, the second cluster's person uses everything: the team, its members, memory, storage and work.
    assert.deepEqual(await visitorReads(), hostReads.map(() => 200));
    assert.equal(await visitorSeesProject(), true, 'the team project, with its conversations, is theirs to open on the host');
    assert.equal((await api<any>(host, visitor, 'GET', '/team-hub?fresh=1')).body.teams.find((entry: any) => entry.id === team.id)?.local, true);
    const visitSent = await api<any>(host, visitor, 'POST', `/team-hub/${team.id}/assign`, { role: null, message: 'Visitor request' });
    assert.equal(visitSent.status, 200, JSON.stringify(visitSent.body));
    // They read who it is shared with, and still cannot change it: they are not the administrator of the team's machine.
    assert.equal((await api<any>(host, visitor, 'GET', sharingPath)).body.canEdit, false);
    const notAdmin = await api<any>(host, visitor, 'PUT', sharingPath, { clusterIds: [own] });
    assert.equal(notAdmin.status, 403, JSON.stringify(notAdmin.body));
    assert.match(notAdmin.body.error, /administrator/);
    assert.ok(await listedOnMember(), 'the refused change left it shared');
    // A person in both clusters has the team once, through its own cluster; the second cluster's list on the host carries it.
    const both = (await api<any>(host, hostAuth, 'GET', '/team-hub?fresh=1')).body.teams.filter((entry: any) => entry.id === team.id);
    assert.deepEqual(both.map((entry: any) => [entry.clusterId, entry.shared]), [[own, false]]);
    assert.ok((await api<any>(host, hostAuth, 'GET', `/assistant-teams?clusterId=${second}`)).body.teams.some((entry: any) => entry.id === team.id));
    // A team shared into a cluster does not take the place of that cluster's own team on this machine.
    const secondOwn = await api<any>(host, hostAuth, 'POST', '/assistant-teams', { clusterId: second });
    assert.equal(secondOwn.status, 201, JSON.stringify(secondOwn.body));

    // Unsharing takes it away at once; nothing is deleted on the host.
    const unshared = await api<any>(host, hostAuth, 'PUT', sharingPath, { clusterIds: [own] });
    assert.equal(unshared.status, 200, JSON.stringify(unshared.body));
    assert.equal((await peer('get', second)).status, 403, 'the host refuses the second cluster again');
    assert.equal((await peer('requests', second)).status, 403);
    assert.deepEqual((await peer('list', second)).body.teams.map((entry: any) => entry.id), [secondOwn.body.team.id], 'only the second cluster\'s own team is listed for it');
    assert.equal((await api<any>(member, memberAuth, 'POST', `/team-hub/${team.id}/assign`, { role: 'qa', message: 'Too late' })).status, 403, 'work sent from the member machine is refused by the host');
    assert.equal(await listedOnMember(), undefined, 'the team is gone from the member machine');
    assert.deepEqual(await visitorReads(), hostReads.map(() => 403));
    assert.equal(await visitorSeesProject(), false);
    let project: any = true;
    for (let i = 0; i < 100 && project; i++) {
      project = (await api<any>(member, memberAuth, 'GET', '/projects?syncStatus=false')).body.projects.find((entry: any) => entry.id === team.projectId);
      if (project) await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(project, undefined, 'the team project leaves the member machine');
    assert.equal((await api<any>(host, hostAuth, 'GET', `/assistant-teams/${team.id}`)).status, 200, 'the team stays on its host');
    const kept = (await api<any>(host, hostAuth, 'GET', `/team-hub/${team.id}/requests`)).body.requests.map((entry: any) => entry.id);
    assert.ok(kept.includes(sent.body.request.id) && kept.includes(visitSent.body.request.id), 'with the work the second cluster sent it');
  } finally { await stop(); }
});
