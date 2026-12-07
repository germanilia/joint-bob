import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api } from '../dev-nodes.js';
import { editorTab, fillSetup, newAutomation, saveAutomation, signInToApp } from './automation-editor-driver.js';
// A saved automation on the machine that hosts a team can report each ended run to that team.
test('an automation is set to report its runs to a team hosted on its machine', { timeout: 300_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  await signInToApp(page, node.url, environment.username, environment.password);
  const { signIn } = await import('../dev-nodes.js');
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;

  await page.getByTestId('projects-open-control-center-button').click();
  await page.getByTestId('control-tab-automations').waitFor({ state: 'attached' });
  await page.getByTestId('workspace-automations-button').click();
  await newAutomation(page);
  await page.getByTestId('automation-trigger-schedule').click();
  await fillSetup(page, 'Nightly fix', 'Fix what broke');
  await editorTab(page, 'run');
  assert.equal(await page.getByTestId('automation-team-report').isVisible(), false, 'not offered before the automation is saved');
  await saveAutomation(page);
  await editorTab(page, 'run');
  const choice = page.getByTestId('automation-team-report');
  await choice.waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await page.getByTestId('automation-reporting').locator('h3').innerText(), 'Report each run', 'reporting has its own place in the Run tab');
  assert.equal(await page.getByTestId('automation-team-report-how').isVisible(), false, 'instructions are asked for once a team is chosen');
  await choice.selectOption(teamId);
  await page.getByTestId('automation-team-report-how').fill('Post only when there are new errors, as a short list with counts.');
  await saveAutomation(page);
  const list = await api<any>(node, auth, 'GET', '/control-center/automations');
  const item = list.body.rows.find((row: any) => row.name === 'Nightly fix');
  assert.ok(item, `the automation is listed: ${JSON.stringify(list.body).slice(0, 300)}`);
  const saved = await api<any>(node, auth, 'GET', `/control-center/automations/schedule/${item.id}/team-report`);
  assert.equal(saved.body.teamId, teamId);
  assert.equal(saved.body.instructions, 'Post only when there are new errors, as a short list with counts.', 'the instructions are saved with the choice');
  if (process.env.TR_SHOT) await page.screenshot({ path: process.env.TR_SHOT });
});
