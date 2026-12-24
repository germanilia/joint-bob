import assert from 'node:assert/strict';
import { openControlCenter } from "./open-control-center.js";
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

test('New team asks where memory lives; Storage shows the place and the check; Memory keeps each member’s short-term notes', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'jb-ui-storage-')), repo = path.join(scratch, 'memory.git');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repo]);
  const auth = await signIn(environment, node);
  assert.equal((await api<any>(node, auth, 'POST', '/clusters', { name: 'Storage cluster' })).status, 201);
  assert.equal((await api<any>(node, auth, 'POST', '/secrets/accounts', { label: 'Memory repo', provider: 'github', variables: [{ name: 'GH_TOKEN', kind: 'value', value: 'synthetic-ui-token' }] })).status, 201);
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  await openControlCenter(page);
  await page.getByTestId('team-sidebar-new').click();

  await page.getByTestId('team-wizard-name').fill('Archive team');
  await page.getByTestId('team-wizard-next').click();
  await page.getByTestId('team-store-path').fill('team-memory');
  await page.getByTestId('team-store-test').click();
  await page.getByTestId('team-store-test-status').filter({ hasText: 'Use a full folder path' }).waitFor();
  assert.equal(await page.locator('.toast', { hasText: 'storage-test' }).count(), 0, 'a refused setting raises no toast and so no error report');
  await page.getByTestId('team-store-path').fill('');
  await page.getByTestId('team-store-git').check();
  assert.equal(await page.getByTestId('team-wizard-next').isDisabled(), true, 'a place that was not tested cannot be used');
  await page.getByTestId('team-store-repo').fill(repo);
  assert.deepEqual(await page.getByTestId('team-store-account').locator('option').allInnerTexts(), ['Memory repo'], 'accounts are listed by label');
  await page.getByTestId('team-store-test').click();
  await page.getByTestId('team-store-test-status').getByText('✓ Folder writable · repository reachable').waitFor({ timeout: 30_000 });
  await page.getByTestId('team-wizard-next').click();
  await page.getByTestId('team-wizard-create').click();

  await page.waitForFunction(() => (document.querySelector('[data-testid="team-select"]') as HTMLSelectElement | null)?.value, undefined, { timeout: 90_000 });
  const teamId = await page.getByTestId('team-select').inputValue();
  let storage = await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/storage`);
  for (let attempt = 0; attempt < 100 && !storage.body.storage.store.git; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    storage = await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/storage`);
  }
  assert.equal(storage.body.storage.store.git?.repo, repo, JSON.stringify(storage.body));
  assert.match(execFileSync('git', ['--git-dir', repo, 'show', `main:teams/${teamId}/memory/INDEX.md`], { encoding: 'utf8' }), /memory/, 'the folder was pushed to the repository');

  await page.getByTestId('team-tab-memory').click();
  const memory = page.getByTestId('team-memory-view').getByTestId('team-short-term');
  await memory.getByTestId('team-short-term-chip-chief').waitFor();
  await memory.getByTestId('team-short-term-input').fill('Remember the Friday demo');
  await memory.getByTestId('team-short-term-add').click();
  await memory.getByTestId('team-short-term-note').getByText('Remember the Friday demo').waitFor();
  const notes = await api<any>(node, auth, 'GET', `/assistant-teams/${teamId}/memory/short-term?role=chief`);
  assert.deepEqual(notes.body.notes.map((note: any) => note.text), ['Remember the Friday demo']);
  await page.getByTestId('team-tab-assistants').click();
  await page.getByTestId('team-member-short-term').getByText('Remember the Friday demo').waitFor({ timeout: 30_000 });

  await page.getByTestId('team-tab-storage').click();
  assert.match(await page.getByTestId('team-storage-where').innerText(), new RegExp(`git: ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  await page.getByTestId('team-storage-check').click();
  await page.getByTestId('team-storage-check-result').getByText(/This machine: all files match/).waitFor({ timeout: 30_000 });
});
