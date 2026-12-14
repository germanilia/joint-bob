import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("unchanged pending-review reads do not rebuild the board, and hidden or idle tabs pause background polling until wake", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  await page.waitForFunction(() => document.querySelectorAll("#projectList .list-row").length === 3);

  const report = await page.evaluate(`(async () => {
    const { refreshPendingReviews } = await import('/app/reviews.js');
    const { closeWatchSocket, closeSocket, handleSocketPayload } = await import('/app/socket.js');
    const { IDLE_POLL_PAUSE_MS } = await import('/app/paced.js');
    closeWatchSocket();
    closeSocket();
    await new Promise((resolve) => setTimeout(resolve, 1200));

    // 1. Prime pending reviews once, then count whether unchanged reads trigger board reloads.
    await refreshPendingReviews();
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const calls = { board: 0, sessions: 0, projects: 0 };
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      const pathname = new URL(String(args[0]), location.href).pathname;
      if (pathname === '/api/control-center/board') calls.board += 1;
      if (pathname.endsWith('/sessions')) calls.sessions += 1;
      if (pathname === '/api/projects') calls.projects += 1;
      return originalFetch(...args);
    };

    await refreshPendingReviews();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const boardOnUnchangedReviews = calls.board;

    // 2. Hidden tab defers socket invalidations until visible again.
    let hidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));

    calls.sessions = 0;
    calls.projects = 0;
    handleSocketPayload({ type: 'projectsChanged' });
    handleSocketPayload({ type: 'sessionsChanged' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const whileHidden = { sessions: calls.sessions, projects: calls.projects };

    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const afterVisible = { projects: calls.projects };

    // 3. Open visible tab left untouched past IDLE_POLL_PAUSE_MS pauses until user input.
    const realNow = Date.now.bind(Date);
    let offset = IDLE_POLL_PAUSE_MS + 10_000;
    Date.now = () => realNow() + offset;
    calls.projects = 0;
    handleSocketPayload({ type: 'projectsChanged' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const whileIdle = calls.projects;

    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const afterInput = calls.projects;
    Date.now = realNow;

    return { boardOnUnchangedReviews, whileHidden, afterVisible, whileIdle, afterInput };
  })()`) as {
    boardOnUnchangedReviews: number;
    whileHidden: { sessions: number; projects: number };
    afterVisible: { projects: number };
    whileIdle: number;
    afterInput: number;
  };

  assert.equal(report.boardOnUnchangedReviews, 0, "an unchanged pending-reviews poll must not re-fetch /api/control-center/board");
  assert.deepEqual(report.whileHidden, { sessions: 0, projects: 0 }, "hidden tabs must not fetch on background socket notices");
  assert.equal(report.afterVisible.projects, 1, "returning to the tab flushes deferred project refreshes");
  assert.equal(report.whileIdle, 0, "visible tabs left idle past IDLE_POLL_PAUSE_MS pause background refreshes");
  assert.equal(report.afterInput, 1, "user input wakes the idle tab and flushes deferred refreshes");
});
