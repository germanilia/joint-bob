import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeUiFixture } from './native-ui-fixture.js';
import { api, signIn } from '../dev-nodes.js';

// The Teams page on a phone: no team picker above the chat (the Teams place is for that), a face beside every message,
// a first load that fails says so and recovers by itself, and the microphone is never left on.
test('the phone team chat has no team picker, shows avatars, recovers a failed load and lets the microphone go', { timeout: 240_000 }, async t => {
  const { page, environment, node } = await nativeUiFixture(t);
  const auth = await signIn(environment, node);
  const cluster = await api<any>(node, auth, 'POST', '/clusters', { name: 'Ninjas' });
  const teamId = (await api<any>(node, auth, 'POST', '/assistant-teams', { clusterId: cluster.body.snapshot.body.clusterId })).body.team.id;
  const at = new Date(Date.now() - 60_000).toISOString();
  const requests = [{ id: 'a'.repeat(64), shortId: 'aaaaaa', text: 'Which hotel did we pick?', requestedBy: 'x', chatId: 'browser', createdAt: at, browser: true, state: 'done',
    subject: { id: 'subject-trip', title: 'Plan the trip' },
    assignments: [{ id: 'chief-1', role: 'chief', delegated: false, state: 'completed', reason: null, conversationId: null, result: 'The one by the river.', startedAt: at, finishedAt: at }] }];
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => phone.close());
  await phone.addCookies([{ name: node.cookieName, value: auth.cookie.split('=')[1], url: node.url }]);
  // A microphone the browser takes a moment to open, counting what it opened and what was let go.
  await phone.addInitScript({ content: `
    window.mic = { opened: 0, stopped: 0 };
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => setTimeout(() => {
      window.mic.opened++;
      resolve({ getTracks: () => [{ stop() { window.mic.stopped++; } }] });
    }, 700));
    window.MediaRecorder = class extends EventTarget {
      constructor() { super(); this.mimeType = 'audio/webm'; }
      start() {}
      stop() { this.dispatchEvent(new Event('stop')); }
    };` });
  const mobile = await phone.newPage();
  let calls = 0;
  await mobile.route(`**/api/team-hub/${teamId}/requests**`, route => ++calls === 1
    ? route.fulfill({ status: 500, json: { error: 'host is slow' } })
    : route.fulfill({ json: { requests } }));
  await mobile.goto(`${node.url}/teams/${teamId}`);
  await mobile.getByText(/The conversation did not load: .*Trying again/).waitFor({ timeout: 90_000 });
  await mobile.getByText('The one by the river.').waitFor({ timeout: 30_000 });

  assert.equal(await mobile.getByTestId('team-phone-select').isVisible(), false, 'no team picker on the Teams page');
  // The round buttons sit inside the message pill without touching each other, focus ring included.
  await mobile.getByTestId('team-work-message').focus();
  await mobile.keyboard.press('Tab');
  const fit = await mobile.evaluate(`(() => {
    const ring = e => { const b = e.getBoundingClientRect(), s = getComputedStyle(e), out = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
      return { left: b.left - Math.max(out, 0), right: b.right + Math.max(out, 0), top: b.top - Math.max(out, 0), bottom: b.bottom + Math.max(out, 0) }; };
    const row = document.querySelector('.team-send-row').getBoundingClientRect(), mic = document.querySelector('.team-send-row .team-mic'), send = document.querySelector('[data-testid="team-work-send"]');
    return { focused: document.activeElement === mic, row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom }, mic: ring(mic), send: ring(send) };
  })()`) as any;
  assert.equal(fit.focused, true, 'Tab reaches the microphone');
  assert.ok(fit.mic.right <= fit.send.left, `the microphone's ring stays clear of the send button: ${JSON.stringify(fit)}`);
  for (const box of [fit.mic, fit.send]) assert.ok(box.left >= fit.row.left && box.right <= fit.row.right - 2 && box.top >= fit.row.top + 2 && box.bottom <= fit.row.bottom - 2, `inside the pill: ${JSON.stringify(fit)}`);
  assert.equal(await mobile.locator('.team-msg-row.is-me .team-avatar').count(), 1, 'my message has my face');
  assert.equal(await mobile.locator('.team-msg-row:not(.is-me) .team-avatar').count(), 1, 'the answer has the member\'s face');
  const [mine, theirs] = await Promise.all(['.team-msg-row.is-me', '.team-msg-row:not(.is-me)'].map(selector => mobile.locator(`${selector} .team-avatar`).boundingBox()));
  const [mineBubble, theirBubble] = await Promise.all(['.team-msg-row.is-me', '.team-msg-row:not(.is-me)'].map(selector => mobile.locator(`${selector} .team-msg`).boundingBox()));
  assert.ok(mine!.x > mineBubble!.x, 'my face is right of my message');
  assert.ok(theirs!.x < theirBubble!.x, 'a member\'s face is left of its message');

  // Pressed again while the browser is still opening the microphone: cancelled, and what it opened is let go.
  const mic = mobile.getByTestId('team-voice-record');
  await mic.click();
  await mic.click();
  await mobile.waitForFunction(() => (window as any).mic.opened === 1, undefined, { timeout: 10_000 });
  await mobile.waitForTimeout(300);
  assert.deepEqual(await mobile.evaluate(() => (window as any).mic), { opened: 1, stopped: 1 }, 'the microphone is not left on');
  assert.equal(await mobile.getByTestId('team-voice-recording').isVisible(), false);
  // A normal recording still works, and its cancel lets the microphone go.
  await mic.click();
  await mobile.getByTestId('team-voice-recording').waitFor({ state: 'visible' });
  await mobile.getByTestId('team-voice-cancel').click();
  assert.deepEqual(await mobile.evaluate(() => (window as any).mic), { opened: 2, stopped: 2 });
  assert.equal(await mobile.locator('.team-send-row.is-recording').count(), 0, 'the button is back to a microphone');
  await mobile.waitForTimeout(600);
  if (process.env.TEAM_PHONE_SHOT) await mobile.screenshot({ path: process.env.TEAM_PHONE_SHOT });
});
