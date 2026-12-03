import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';
import { addNodeMembers } from '../team-members-fixture.js';

test('send, stop and run again in the team chat', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Send team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map((p: any) => p.id), created.body.team.id,
    [{ role: 'lead' }, { role: 'qa' }], 'lead', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/?team=${created.body.team.id}&tab=live`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-role"] option').length === 2);
  await page.getByTestId('team-work-role').selectOption('qa');
  await page.getByTestId('team-work-message').fill('Check the sign-in page');
  // Enter sends from a keyboard.
  await page.getByTestId('team-work-message').press('Enter');
  const row = page.locator('[data-testid="team-work-requests"] article[data-state="stopped"]');
  await row.waitFor();
  assert.match(await row.innerText(), /Check the sign-in page/);
  assert.match(await row.innerText(), /qa: (its machine or model was not ready|stopped without a result)/);
  assert.equal(await page.getByTestId('team-work-message').inputValue(), '');
  const id = (await row.getAttribute('title'))!.split(' ')[0].slice(1);
  assert.equal(await page.getByTestId(`team-work-cancel-${id}`).innerText(), 'Dismiss', 'a request that already ended has nothing to stop');
  await page.getByTestId(`team-work-cancel-${id}`).click();
  await page.locator('[data-testid="team-work-requests"] article[data-state="cancelled"]').waitFor();
  await page.getByTestId(`team-work-retry-${id}`).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="team-work-requests"] article').length === 2);
  // Oldest first: the cancelled one stays above the one run again.
  assert.equal(await page.locator('[data-testid="team-work-requests"] article').first().getAttribute('data-state'), 'cancelled');
});

test('past work can still be inspected after the team update stream disconnects', { timeout: 120_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Trace team' });
  const created = await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId });
  assert.equal(created.status, 201);
  const teamId = created.body.team.id;
  await addNodeMembers((method, route, body) => api<any>(node, auth, method as any, route, body), node.projects.map(p => p.id), teamId,
    [{ role: 'qa' }], 'qa', { harnessId: 'pi', provider: 'dev-environment', modelId: 'dev-model', reasoning: 'off' });
  assert.equal((await api(node, auth, 'POST', `/team-hub/${teamId}/assign`, { role: 'qa', message: 'Trace this check' })).status, 200);
  await page.addInitScript(url => {
    window.EventSource = new Proxy(window.EventSource, {
      construct(Target, [input, options]) {
        const stream = new Target(input, options);
        if (stream.url.endsWith(url)) window.addEventListener('test-disconnect-team-updates', () => stream.dispatchEvent(new Event('error')), { once: true });
        return stream;
      },
    });
  }, `/api/assistant-teams/${teamId}/events`);
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/?team=${teamId}&tab=assistants`);
  const inspect = page.getByRole('button', { name: 'Inspect execution →', exact: true });
  await inspect.waitFor({ timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new Event('test-disconnect-team-updates')));
  assert.match(await page.getByTestId('team-error').textContent() ?? '', /Team updates disconnected/);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const traceLoaded = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith(`/api/assistant-teams/${teamId}/assignments/`) && url.pathname.endsWith('/trace');
  });
  await inspect.click();
  assert.deepEqual(errors, []);
  const response = await traceLoaded;
  assert.equal(response.status(), 200, await response.text());
  await page.getByTestId('team-execution-modal').getByRole('heading', { name: 'Tool calls (0)' }).waitFor();
});
