import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
// Settings sets each member's harness, model and effort; the report link sits there too, not in the Telegram tab.
test("a member's agent is chosen in the team's Settings", { timeout: 300_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await api<any>(node, auth, 'POST', `/assistant-teams/${teamId}/chief`, { mode: 'create', name: 'Chief', role: 'chief' });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });

  await page.getByTestId('team-tab-telegram').click();
  await page.getByTestId('team-telegram-view').locator('.team-card').first().waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await page.getByTestId('team-telegram-view').getByTestId('team-report-link-make').count(), 0, 'the report link is not in the Telegram tab');

  await page.getByTestId('team-tab-channels').click();
  await page.getByTestId('team-channels-view').getByTestId('team-report-link-make').waitFor({ state: 'visible', timeout: 30_000 });

  await page.getByTestId('team-tab-settings').click();
  const settings = page.getByTestId('team-settings-view');
  await settings.getByTestId('team-settings-subtab-agents').click();
  const row = settings.getByTestId('team-agent-chief');
  await row.waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await row.getByTestId('team-agent-harness').inputValue(), '', 'a new member starts on Auto');
  assert.equal(await row.getByTestId('team-agent-model').isVisible(), false);
  await row.getByTestId('team-agent-harness').selectOption('pi');
  assert.equal(await row.getByTestId('team-agent-model').isVisible(), true);
  const model = await row.getByTestId('team-agent-model').inputValue();
  const effort = await row.getByTestId('team-agent-effort').inputValue();
  assert.ok(model.includes('|') && effort, 'a model and effort are filled in for the harness');
  await row.getByTestId('team-agent-save').click();

  const settingsOf = async () => (await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/agents`)).body.agents[0].profile.executionSettings;
  let saved = null;
  for (let i = 0; i < 50 && !saved; i++) { saved = await settingsOf(); if (!saved) await page.waitForTimeout(200); }
  const [provider, modelId] = model.split('|');
  assert.deepEqual(saved, { harnessId: 'pi', provider, modelId, reasoning: effort });
  await settings.getByTestId('team-agent-chief').getByTestId('team-agent-harness').waitFor({ state: 'visible' });
  assert.equal(await settings.getByTestId('team-agent-chief').getByTestId('team-agent-harness').inputValue(), 'pi', 'the saved choice is shown after the redraw');

  // The same selector is also available in Members & Work, and switching back to Auto clears executionSettings.
  await page.getByTestId('team-tab-assistants').click();
  const memberAgent = page.getByTestId('team-member-agent-section').getByTestId('team-agent-chief');
  await memberAgent.waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await memberAgent.getByTestId('team-agent-harness').inputValue(), 'pi');
  await memberAgent.getByTestId('team-agent-mode-auto').click();
  assert.equal(await memberAgent.getByTestId('team-agent-harness').inputValue(), '', 'Auto toggle switches back to Auto');
  await memberAgent.getByTestId('team-agent-save').click();
  for (let i = 0; i < 50 && (await settingsOf()) !== null; i++) await page.waitForTimeout(200);
  assert.equal(await settingsOf(), null, 'Auto mode saved from Members & Work clears executionSettings');
});
