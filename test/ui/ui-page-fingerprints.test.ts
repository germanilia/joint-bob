import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { signIn } from '../dev-nodes.js';

// 2026-12-13: through a 30–120 KB/s relay the page took 4–10 s on every load, asking again for each of its ~250 files.
test('every script the app loads, and every stylesheet its page links, comes by its fingerprint and is kept, and the import map is allowed', { timeout: 180_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const refused: string[] = [];
  page.on('console', (message: any) => { if (/Content Security Policy|importmap|import map/i.test(message.text())) refused.push(message.text()); });
  const loaded: Array<{ url: URL; cacheControl: string }> = [];
  page.on('response', (response: any) => {
    const url = new URL(response.url());
    if (url.origin === new URL(node.url).origin && /\.(m?js|css)$/.test(url.pathname) && url.pathname !== '/sw.js') {
      loaded.push({ url, cacheControl: response.headers()['cache-control'] ?? '' });
    }
  });
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(node.url);
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  // Loaded on demand, by a relative dynamic import.
  await page.evaluate(() => import('/app/settings.js'));
  assert.ok(loaded.some(entry => entry.url.pathname === '/app/settings.js'), 'the module loaded on demand was seen');
  assert.ok(loaded.length > 100, `the app's files were seen (${loaded.length})`);
  // A stylesheet a script adds later (control-telegram.css) is outside the import map, and is checked again as before.
  const source = await (await page.request.get(node.url)).text();
  const linked = new Set([...source.matchAll(/<link rel="stylesheet" href="([^"?]+)/g)].map(match => match[1]));
  assert.ok(linked.size > 5, 'the page links its stylesheets');
  assert.ok(loaded.some(entry => entry.url.pathname === '/vendor/codemirror/lib/codemirror.js'), 'the editor\'s files were seen');
  const preloads = [...source.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map(match => match[1]);
  assert.ok(preloads.length > 100, `the page preloads the modules it imports statically (${preloads.length})`);
  assert.ok(!preloads.some(url => url.startsWith('/app/command-sharing.js')), 'a module only loaded on demand is not preloaded');
  assert.ok(preloads.some(url => url.startsWith('/app/settings.js?v=')), 'a module also imported statically is');
  const unnamed = loaded.filter(entry => (!entry.url.pathname.endsWith('.css') || linked.has(entry.url.pathname)) && !entry.url.searchParams.get('v')).map(entry => entry.url.pathname);
  assert.deepEqual(unnamed, [], 'every file is asked for by its fingerprint');
  const revalidated = loaded.filter(entry => entry.url.searchParams.get('v') && !entry.cacheControl.includes('immutable')).map(entry => `${entry.url.pathname}${entry.url.search} ${entry.cacheControl}`);
  assert.deepEqual(revalidated, [], 'and kept without asking again');
  assert.deepEqual(refused, []);
  const modules = await page.evaluate(() => performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname === '/app/api.js').map(entry => entry.name));
  assert.equal(new Set(modules).size, 1, 'one copy of a shared module, so its state is shared');
});
