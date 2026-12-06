import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// /teams is a page of its own: the teams down the side, the chosen team's chat beside them, and an address that names it.
test('the Teams page lists every team and opens the chat of the one chosen, on a wide screen and on a phone', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const teamIds: string[] = [];
  for (const name of ['Ninjas', 'Research']) {
    const cluster = await api<any>(node, auth, 'POST', '/clusters', { name });
    teamIds.push((await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id);
  }
  const shots = process.env.TEAMS_PAGE_SHOTS;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);

  await page.goto(`${node.url}/teams`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.waitForURL(`${node.url}/teams/${teamIds[0]}`);
  const side = page.getByTestId('workspace-side');
  assert.equal(await side.getByTestId('team-sidebar-list').getByRole('button').count(), 2);
  assert.equal(await page.getByTestId('workspace-inbox-button').isVisible(), false, 'only the teams are listed');
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png') });
  await page.getByTestId(`team-sidebar-item-${teamIds[1]}`).click();
  await page.waitForURL(`${node.url}/teams/${teamIds[1]}`);

  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  const mobile = await phone.newPage();
  await mobile.goto(`${node.url}/teams`);
  const list = mobile.getByTestId('team-sidebar-list');
  await list.getByRole('button').first().waitFor({ state: 'visible', timeout: 90_000 });
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-list.png') });
  await mobile.getByTestId(`team-sidebar-item-${teamIds[1]}`).click();
  await mobile.getByTestId('team-work').waitFor({ state: 'visible' });
  await mobile.waitForURL(`${node.url}/teams/${teamIds[1]}`);
  assert.equal(await list.isVisible(), false, 'the chat covers the list');
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-chat.png') });
  // Back returns to the list, not out of the page.
  await mobile.evaluate(() => { history.replaceState({ backStep: -1 }, ''); history.pushState({ backStep: 0 }, ''); history.back(); });
  await list.waitFor({ state: 'visible' });
  await mobile.waitForURL(`${node.url}/teams`);
});

// A team's link opened on a phone goes straight to its chat, and offers to install that team on the home screen.
test('a phone opening a team link never shows the Inbox first, and the page names the team as an app of its own', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  const mobile = await phone.newPage();
  // Every frame after the page is revealed, note whether it is on the Inbox.
  await mobile.addInitScript(() => {
    (window as any).inboxSeen = false;
    const watch = () => { if (document.body && !document.body.classList.contains('booting') && document.body.classList.contains('view-projects')) (window as any).inboxSeen = true; requestAnimationFrame(watch); };
    requestAnimationFrame(watch);
  });
  // A slower machine: the team takes a few seconds to arrive, as on a busy homeserver.
  await mobile.route(/\/api\/(assistant-teams|team-hub|projects|workspaces)(\?|\/|$)/, async route => { await new Promise(resolve => setTimeout(resolve, 3_000)); await route.continue(); });
  await mobile.goto(`${node.url}/teams/${teamId}`);
  await mobile.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  assert.equal(await mobile.evaluate(() => (window as any).inboxSeen), false, 'the Inbox showed before the team');
  assert.equal(await mobile.getByTestId('phone-tabs').isVisible(), false, 'no app tabs under a team');

  const link = await mobile.locator('link[rel="manifest"]').getAttribute('href');
  assert.equal(link, `/team/${teamId}/manifest.webmanifest`);
  const response = await phone.request.get(`${node.url}/team/${teamId}/manifest.webmanifest`);
  const body = await response.json();
  assert.equal(body.id, `/teams/${teamId}`, 'its own id, apart from the Joint Bob app');
  assert.equal(body.start_url, `/teams/${teamId}`);
  // Any other page still names the Joint Bob app.
  await mobile.goto(`${node.url}/teams`);
  assert.equal(await mobile.locator('link[rel="manifest"]').getAttribute('href'), '/manifest.webmanifest');
});

// 5 December: the evening briefing's answer came half an hour after it was asked, below the question and above
// everything said since, where it was easy to miss. An answer now lands where it arrived: at the bottom.
test('an answer that arrives after later messages shows at the bottom of the chat', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  const view = (id: string, text: string, createdAt: string, finishedAt: string, result: string) => ({
    id, shortId: id.slice(0, 6), text, state: 'completed', createdAt, subject: null,
    assignments: [{ id: `${id}-chief`, role: 'chief', delegated: false, state: 'completed', result, startedAt: createdAt, finishedAt }],
  });
  // Newest first, as the server lists them.
  const requests = [
    view('bbbbbb-quick', 'What is on tomorrow?', '2026-12-05T18:10:00.000Z', '2026-12-05T18:12:00.000Z', 'Two meetings.'),
    view('aaaaaa-brief', 'Coordinate the evening briefing', '2026-12-05T18:00:00.000Z', '2026-12-05T18:30:00.000Z', '# Evening briefing'),
  ];
  await page.route(`**/api/team-hub/${teamId}/requests**`, route => route.fulfill({ json: { requests } }));
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByText('Evening briefing', { exact: true }).waitFor({ state: 'visible', timeout: 90_000 });
  const order = await page.getByTestId('team-work').locator('.team-turn').evaluateAll(nodes => nodes.map(node => node.textContent ?? '').filter(text => text.trim()));
  const index = (needle: string) => order.findIndex(text => text.includes(needle));
  assert.ok(index('Coordinate the evening briefing') < index('What is on tomorrow?'), 'questions stay where they were asked');
  assert.ok(index('Two meetings.') < index('Evening briefing'), 'the quick answer comes first');
  assert.equal(index('Answer to: Coordinate the evening briefing'), order.length - 1, `the late answer is last and names its request: ${JSON.stringify(order.map(text => text.slice(0, 60)))}`);
});

// On a phone the Teams page reads larger and moves between its places with a frosted bar at the bottom, in place of the
// row of tabs at the top; a message can be spoken, and its answer comes back read aloud.
test('a phone has the four places at the bottom, larger type, and sends a voice message whose answer is read aloud', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  const trip = { id: 'subject-trip', title: 'Plan the trip' };
  const view = (id: string, text: string, minutesAgo: number, result: string, extra = {}) => {
    const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    return { id: id.padEnd(64, '0'), shortId: id.slice(0, 6), text, requestedBy: 'x', chatId: 'browser', createdAt: at, browser: true, state: 'done', subject: trip, ...extra,
      assignments: [{ id: `${id}-chief`, role: 'chief', delegated: false, state: 'completed', reason: null, conversationId: null, result, startedAt: at, finishedAt: at }] };
  };
  const requests = [view('aaaaaa', 'Which hotel did we pick?', 30, 'The one by the river.')];
  const posted: any[] = [];
  const shots = process.env.TEAMS_PAGE_SHOTS;
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  // A microphone that records four bytes of WebM.
  await phone.addInitScript({ content: `
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() { window.micStopped = (window.micStopped || 0) + 1; } }] });
    window.MediaRecorder = class extends EventTarget {
      constructor() { super(); this.mimeType = 'audio/webm'; }
      start() {}
      stop() { const event = new Event('dataavailable'); event.data = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm' }); this.dispatchEvent(event); this.dispatchEvent(new Event('stop')); }
    };` });
  const mobile = await phone.newPage();
  await mobile.route(`**/api/team-hub/${teamId}/requests**`, route => route.fulfill({ json: { requests } }));
  await mobile.route(`**/api/assistant-teams/${teamId}/voice-requests`, async route => {
    posted.push(route.request().postDataJSON());
    const spoken = view('bbbbbb', 'Book a table for two', 0, 'Booked for eight.', { voice: true });
    requests.unshift(spoken);
    await route.fulfill({ json: { request: spoken } });
  });
  await mobile.route(`**/api/assistant-teams/${teamId}/requests/*/voice`, route => route.fulfill({ body: Buffer.from('ID3 not really audio'), contentType: 'audio/mpeg' }));
  await mobile.goto(`${node.url}/teams/${teamId}`);
  await mobile.getByText('The one by the river.').waitFor({ state: 'visible', timeout: 90_000 });

  // The bar holds the four places and nothing ends under it; the row of tabs is gone.
  const bar = mobile.getByTestId('team-phone-bar');
  assert.deepEqual(await bar.getByRole('button').allTextContents(), ['Teams', 'Threads', 'Chat', 'Settings']);
  assert.equal(await mobile.getByTestId('team-workspace-tabs').isVisible(), false, 'no row of tabs on a phone');
  const barBox = (await bar.boundingBox())!;
  assert.equal(Math.round(barBox.y + barBox.height), 844, 'the bar sits on the bottom edge');
  assert.match(await bar.evaluate(node => getComputedStyle(node).backdropFilter), /blur/);
  const composer = (await mobile.getByTestId('team-work-message').boundingBox())!;
  assert.ok(composer.y + composer.height <= barBox.y, 'the message box is above the bar');
  assert.equal(await mobile.getByTestId('team-place-chat').getAttribute('aria-current'), 'page');
  // Type to read on a phone.
  const size = (locator: ReturnType<typeof mobile.locator>) => locator.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  assert.ok(await size(mobile.locator('.team-msg-reply .markdown').first()) >= 17, 'the answers');
  assert.ok(await size(mobile.locator('.team-msg-me').first()) >= 17, 'the messages');
  assert.ok(await size(mobile.getByTestId('team-work-message')) >= 17, 'the message box');
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-bar-chat.png') });

  // Threads lists the conversations; choosing one shows its chat.
  await mobile.getByTestId('team-place-threads').click();
  await mobile.getByTestId('team-threads-view').waitFor({ state: 'visible' });
  assert.equal(await mobile.getByTestId('team-work').isVisible(), false);
  await mobile.getByTestId('team-thread-subject-trip').click();
  await mobile.getByTestId('team-work').waitFor({ state: 'visible' });
  await mobile.getByText('In: Plan the trip').waitFor({ state: 'visible' });
  assert.equal(await mobile.getByTestId('team-place-chat').getAttribute('aria-current'), 'page');

  // Settings lists the team's sections; Back climbs from a section to Settings, to the chat, then to the team list.
  await mobile.getByTestId('team-place-settings').click();
  await mobile.getByTestId('team-hub-view').waitFor({ state: 'visible' });
  await mobile.getByTestId('team-hub-memory').click();
  await mobile.getByTestId('team-memory-view').waitFor({ state: 'visible' });
  assert.equal(await mobile.getByTestId('team-place-settings').getAttribute('aria-current'), 'page', 'a section is part of Settings');
  let backs = 0;
  const back = () => mobile.evaluate(step => { history.replaceState({ backStep: -step - 1 }, ''); history.pushState({ backStep: -step }, ''); history.back(); }, backs++);
  await back();
  await mobile.getByTestId('team-hub-view').waitFor({ state: 'visible' });
  await back();
  await mobile.getByTestId('team-work').waitFor({ state: 'visible' });
  await back();
  await mobile.getByTestId('team-sidebar-list').waitFor({ state: 'visible' });
  assert.equal(await mobile.getByTestId('team-place-teams').getAttribute('aria-current'), 'page');
  await mobile.getByTestId('team-place-chat').click();
  await mobile.getByTestId('team-work').waitFor({ state: 'visible' });

  // A tap records until the next tap; Cancel throws the recording away.
  const mic = mobile.getByTestId('team-voice-record');
  await mic.click();
  await mobile.getByTestId('team-voice-recording').waitFor({ state: 'visible' });
  assert.equal(await mobile.getByTestId('team-work-message').isVisible(), false, 'the recording takes the message box\'s place');
  await mobile.getByTestId('team-voice-time').filter({ hasText: '0:01' }).waitFor();
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-recording.png') });
  await mobile.getByTestId('team-voice-cancel').click();
  await mobile.getByTestId('team-work-message').waitFor({ state: 'visible' });
  assert.equal(posted.length, 0, 'a cancelled recording is not sent');
  assert.equal(await mobile.evaluate(() => (window as any).micStopped), 1, 'the microphone is released');
  await mic.click();
  await mobile.getByTestId('team-voice-recording').waitFor({ state: 'visible' });
  await mic.click();
  await mobile.getByTestId('team-voice-mark').waitFor({ state: 'visible' });
  assert.equal(posted.length, 1);
  assert.deepEqual({ ...posted[0], requestId: typeof posted[0].requestId }, { audio: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString('base64'), mimeType: 'audio/webm', role: null, requestId: 'string' });
  // The answer to a spoken message comes with its reading; a typed one has none.
  await mobile.getByTestId('team-voice-audio').waitFor({ state: 'attached' });
  assert.equal(await mobile.getByTestId('team-voice-reply').count(), 1);
  if (shots) await mobile.screenshot({ path: path.join(shots, 'phone-voice-answer.png') });

  // A wide screen keeps its row of tabs and has no bar.
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  assert.equal(await page.getByTestId('team-workspace-tabs').isVisible(), true);
  assert.equal(await page.getByTestId('team-phone-bar').isVisible(), false);
});

// The page is the team's own in every navigation layout: a chosen dock, bar or tree does not replace its list of teams.
test('a team link on a wide screen shows its teams down the side whatever navigation layout was chosen', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  await page.context().addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  await page.addInitScript(() => localStorage.setItem('joint-bob-nav-layout', 'dock'));
  await page.goto(`${node.url}/teams/${teamId}`);
  await page.getByTestId('team-work').waitFor({ state: 'visible', timeout: 90_000 });
  await page.getByTestId(`team-sidebar-item-${teamId}`).waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('nav-dock').isVisible(), false, 'the dock of the chosen layout is not drawn');
  assert.equal(await page.evaluate(() => document.body.classList.contains('nav-dock')), false);
  // The rest of the app keeps the chosen layout.
  await page.goto(node.url);
  await page.getByTestId('nav-dock').waitFor({ state: 'visible', timeout: 90_000 });
});
