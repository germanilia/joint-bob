import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from './dev-nodes.js';

// The team's Settings tab sets each member's harness, model and effort, the Chief included; Auto (null) leaves it to routing.
test("a member's harness and model are set from the team settings and refused when the host lacks them", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'team-member-agents-'));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const env = await seedDevEnvironment(root, 1), node = env.nodes[0];
    server = await startDevNode(env, node);
    const auth = await signIn(env, node);
    const call = (method: string, route: string, body?: unknown) => api<any>(node, auth, method, route, body);
    const cluster = await call('POST', '/clusters', { name: 'Agents team' });
    const team = (await call('POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team;
    await call('POST', `/assistant-teams/${team.id}/chief`, { mode: 'create', name: 'Chief', role: 'chief' });
    const update = (executionSettings: unknown) => call('PUT', `/assistant-teams/${team.id}/members/chief/connections`, { executionSettings });
    const settingsOf = async () => (await call('GET', `/assistant-teams/${team.id}/agents`)).body.agents.find((agent: any) => agent.role === 'chief').profile.executionSettings;

    const missing = await update({ harnessId: 'pi', provider: 'synthetic', modelId: 'no-such-model', reasoning: 'high' });
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /no-such-model|unavailable/);

    const { harnesses } = (await call('GET', `/assistant-teams/${team.id}/catalog`)).body.catalog;
    const offered = harnesses.find((item: any) => item.ready && item.models.some((model: any) => model.thinkingLevels.length));
    if (offered) {
      const model = offered.models.find((item: any) => item.thinkingLevels.length);
      const chosen = { harnessId: offered.harnessId, provider: model.provider, modelId: model.modelId, reasoning: model.thinkingLevels[0] };
      const saved = await update(chosen);
      assert.equal(saved.status, 200, JSON.stringify({ chosen, body: saved.body }));
      assert.deepEqual(await settingsOf(), chosen);
    }

    assert.equal((await update(null)).status, 200);
    assert.equal(await settingsOf(), null, 'Auto clears the choice');
    const browser = await call('PUT', `/assistant-teams/${team.id}/members/chief/connections`, { allowBrowser: true });
    assert.equal(browser.status, 200, 'the member is updated in place, not saved as a second assistant');
  } finally {
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
