import assert from "node:assert/strict";
import { openControlCenter } from "./open-control-center.js";
import test from "node:test";
import type { Page } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";

const REVIEW = { id: "r1", title: "Claude wants to run a command", subject: "aws ecs update-service --force-new-deployment --cluster julian-prod", detail: "Production or destructive steps · 98%", expiresAt: "2026-11-05T10:10:00Z" };

const card = (overrides: Record<string, unknown>) => ({
  projectId: "p1", projectName: "Contigos · Julian", conversationId: "c1", sessionId: "c1", path: "/c1", title: "Prod 5xx", column: "running", agentId: "claude", agentLabel: "Claude", agentModel: null,
  executionNodeId: null, updatedAt: "2026-11-05T10:00:00Z", turnRunning: true, backgroundRunning: false, summary: null, autoRespondActive: false, startedBy: "you", pendingReviews: [], autoRespondStop: null, controlledBy: null, ...overrides,
});

const TIMELINE = [
  { id: "g1", role: "system", text: "Julian wants to run: aws ecs update-service --force-new-deployment", via: null, projectId: "p1", projectName: "Contigos · Julian", importance: "needs-ok", actions: [{ id: "guardian.allow", label: "Allow once", style: "warn", data: {} }, { id: "guardian.block", label: "Block", data: {} }], createdAt: "2026-11-05T09:00:00Z" },
  { id: "q1", role: "bob", text: "Which database should the billing job use?", via: null, projectId: null, projectName: null, importance: "needs-you", actions: [], createdAt: "2026-11-05T09:05:00Z" },
];

async function signIn(page: Page, node: { url: string }, environment: { username: string; password: string }, url = node.url) {
  await page.goto(url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  await page.locator(".project-card").first().waitFor();
  await page.waitForFunction(() => !document.body.classList.contains("booting"));
  // Boot resets the view as its last step; open the control center only after that.
  await page.waitForFunction(async () => (await import("/app/state.js")).state.preferencesLoaded);
  await page.waitForTimeout(500);
}

/** Everything inside Bob's chat must sit inside the screen, and the page itself must not scroll sideways. */
async function sideways(page: Page) {
  return page.evaluate(() => {
    // The chip rows scroll sideways on their own (one row, as a phone's chips do); what they scroll is not sticking out.
    const outside = [...document.querySelectorAll("#controlChat *")].filter((element) => {
      if (element.closest(".phone-strip, #controlChatFilters")) return false;
      const box = element.getBoundingClientRect();
      return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
    }).map((element) => `${element.tagName.toLowerCase()}.${element.className}`);
    return { page: document.documentElement.scrollWidth - innerWidth, chat: document.querySelector("#controlChat")!.scrollWidth - document.querySelector("#controlChat")!.clientWidth, outside };
  });
}

test("Bob's phone shortcuts open Automations, Scheduled and Done without clipping the selected chip", { timeout: 90_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route(/\/api\/control-center\/board(?:\?|$)/, (route) => route.fulfill({ json: {
    projects: [{ id: "p1", name: "Sample project" }],
    cards: [card({})],
    earlier: [
      card({ conversationId: "scheduled", title: "Scheduled fixture", scheduled: true, turnRunning: false }),
      card({ conversationId: "done", title: "Done fixture", done: true, turnRunning: false }),
    ],
  } }));
  await signIn(page, node, environment);
  await page.getByTestId("focus-controls-button").click();
  await page.getByTestId("focus-control-center").click();

  const running = page.getByTestId("control-phone-chip-running");
  await running.click();
  const paddingAboveChip = await running.evaluate(async (chip) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return chip.getBoundingClientRect().top - chip.parentElement!.getBoundingClientRect().top;
  });
  assert.ok(paddingAboveChip >= 2, "the selected chip's 2px ring fits above the button");

  await page.getByTestId("control-phone-filter").click();
  await page.getByTestId("control-phone-automations").click();
  await page.getByTestId("automations-list").waitFor({ state: "visible" });
  await page.getByTestId("control-phone-view-back").click();
  assert.equal(await page.getByTestId("control-phone-sheet").isVisible(), false);

  for (const [id, title] of [["scheduled", "Scheduled"], ["done", "Done"]]) {
    await page.getByTestId(`control-phone-${id}`).click();
    await page.getByTestId("workspace-group-page").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("workspace-group-title").textContent(), title);
    await page.getByTestId("workspace-group-list").getByText(`${title} fixture`, { exact: true }).waitFor();
    await page.getByTestId("workspace-group-close").click();
    assert.equal(await page.getByTestId("phone-tab-automations").getAttribute("aria-current"), null);
  }
});

test("on a phone the control center is Bob's chat, with chips, an agents sheet and approvals", { timeout: 240_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, node, environment);

  // A real conversation from the seeded projects, shown as a running card the sheet can open.
  const real = await page.evaluate(`(async () => {
    const { projects } = await (await fetch('/api/projects')).json();
    for (const project of projects) {
      const { sessions } = await (await fetch('/api/projects/' + project.id + '/sessions')).json();
      if (sessions.length) { const session = sessions[0]; return { projectId: project.id, projectName: project.name, conversationId: session.conversationId ?? session.id, sessionId: session.id, path: session.path, title: session.title }; }
    }
    throw new Error('no seeded conversation');
  })()`) as { projectId: string; projectName: string; conversationId: string; sessionId: string; path: string; title: string };

  await page.evaluate(`(() => {
    const originalFetch = window.fetch;
    const card = ${card.toString()};
    const real = ${JSON.stringify(real)};
    const review = ${JSON.stringify(REVIEW)};
    window.__timeline = ${JSON.stringify(TIMELINE)};
    window.__decisions = [];
    window.__lease = [];
    window.__held = null;
    window.__actions = [];
    window.__extra = [];
    window.__card = card;
    window.__approved = false;
    window.__sent = [];
    window.__board = () => ({
      projects: [{ id: 'p1', name: 'Contigos · Julian' }, { id: real.projectId, name: real.projectName }],
      cards: [
        card({ conversationId: 'c1', sessionId: 'c1', column: 'needs-you', pendingReviews: window.__approved ? [] : [review] }),
        card({ conversationId: 'c2', sessionId: 'c2', title: 'Replace the build script', column: 'needs-you', turnRunning: false, autoRespondStop: { kind: 'stop-instruction', reason: 'A plan waits for approval' } }),
        { ...card({}), ...real, column: 'running', summary: 'Running the UI tests', autoRespondActive: true, controlledBy: window.__held },
        card({ conversationId: 'c4', sessionId: 'c4', title: 'Community Plus billing', summary: 'Reading the Stripe webhook handler' }),
        card({ conversationId: 'c5', sessionId: 'c5', title: 'Review counter fixed', column: 'review', turnRunning: false, summary: 'Fixed and tested' }),
        ...window.__extra,
      ].filter((entry) => entry.column !== 'needs-you' || entry.pendingReviews.length || entry.autoRespondStop || entry.reviewCheck?.needsYou),
    });
    window.fetch = async (...args) => {
      const path = new URL(String(args[0]), location.href).pathname;
      const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (path === '/api/control-center/board') { window.__boards = (window.__boards || 0) + 1; return reply(window.__board()); }
      if (path === '/api/control-center/summary') return reply({ waiting: 2 });
      if (path === '/api/control-center/guardian/decide') {
        window.__decisions.push(JSON.parse(args[1].body));
        window.__approved = true;
        return reply({ ok: true });
      }
      if (path === '/api/control-center/lease') {
        const body = JSON.parse(args[1].body);
        window.__lease.push(body.action);
        window.__held = body.action === 'take' ? 'you' : null;
        return reply({ leased: body.action === 'take' });
      }
      if (path === '/api/control-center/bob/messages') return reply({ messages: window.__timeline, waiting: 2 });
      if (path === '/api/control-center/bob/action') { window.__actions.push(JSON.parse(args[1].body)); return reply({ messages: [] }); }
      if (path === '/api/control-center/bob/message') {
        const body = JSON.parse(args[1].body);
        window.__sent.push(body);
        const make = (role, text) => ({ id: 'm' + window.__timeline.length, role, text, via: null, importance: 'fyi', actions: [], createdAt: new Date().toISOString(), projectId: body.projectId ?? null, projectName: body.projectId ? 'Contigos · Julian' : null });
        // Each message has its own id, as the server's do.
        const user = make('user', body.message);
        window.__timeline.push(user);
        const answer = make('bob', 'Two agents are running.');
        window.__timeline.push(answer);
        return reply({ action: 'answer', user, reply: answer, projectId: body.projectId ?? null });
      }
      return originalFetch(...args);
    };
    window.dispatchEvent(new CustomEvent('control-center-changed'));
  })()`);

  // The entry: the Focus menu has a Control center tile (with the count of what waits), in every view.
  await page.getByTestId("focus-controls-button").click();
  await page.getByTestId("focus-control-center").waitFor({ state: "visible" });
  await page.getByTestId("focus-control-center").getByTestId("control-phone-waiting").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("focus-control-center").getByTestId("control-phone-waiting").textContent(), "2", "the entry shows how many things wait for you");
  await page.getByTestId("focus-control-center").click();
  await page.locator("body.view-control").waitFor();

  // Only the chat shows: no board, no tabs, no desktop header, and the chat takes the whole screen.
  await page.getByTestId("control-phone-chip-ok").waitFor();
  assert.equal(await page.getByTestId("control-chat").isVisible(), true);
  for (const hidden of ["control-center-tabs", "control-center-close-button", "control-chat-resize", "control-chat-side"]) {
    assert.equal(await page.getByTestId(hidden).isVisible(), false, `${hidden} is not shown on a phone`);
  }
  const chat = (await page.getByTestId("control-chat").boundingBox())!;
  assert.ok(chat.width >= 359 && chat.x <= 1, `the chat fills the screen: ${JSON.stringify(chat)}`);
  assert.equal(await page.getByTestId("focus-control-center").isVisible(), false, "the entry is not offered inside the control center");

  // The header shows Bob's state; the composer has the project and agent chips, and send.
  assert.equal(await page.getByTestId("control-chat-monitor").textContent(), "Monitoring");
  // Bob is one of the phone's tabs, so his head has no Back; Monitoring and Settings are in its ⋯ sheet.
  assert.equal(await page.getByTestId("control-phone-back").isVisible(), false);
  assert.equal(await page.getByTestId("control-chat-project").isVisible(), true);
  assert.equal(await page.getByTestId("control-phone-agent").isVisible(), true);
  assert.equal(await page.getByTestId("control-chat-send").isVisible(), true);
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), true);

  // The chips count what waits and what runs, from the board.
  const chipTexts = await page.getByTestId("control-phone-strip").locator("button").allTextContents();
  assert.deepEqual(chipTexts, ["1 needs your OK", "1 needs you", "2 running", "1 to review", "▦ Dashboards"]);

  // Approvals and questions are cards in the timeline with buttons a thumb can reach.
  const entries = page.getByTestId("control-chat-entry");
  await entries.first().waitFor();
  assert.equal(await entries.count(), 2);
  const approval = entries.first();
  assert.match(await approval.innerText(), /Needs OK[\s\S]*aws ecs update-service/);
  assert.equal(await approval.evaluate((element) => getComputedStyle(element).borderTopStyle), "solid", "an approval is drawn as a card");
  const allowOnce = approval.getByRole("button", { name: "Allow once" });
  assert.ok((await allowOnce.boundingBox())!.height >= 34, "buttons are big enough to tap");
  await allowOnce.click();
  await page.waitForFunction("window.__actions.length === 1");
  assert.deepEqual(await page.evaluate("window.__actions"), [{ messageId: "g1", actionId: "guardian.allow" }]);

  // The sheet: rows grouped by what they need, each with its one action; it covers the lower part of the chat, not the page.
  await page.getByTestId("control-phone-chip-running").click();
  await page.getByTestId("control-phone-sheet").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("control-phone-chip-running").getAttribute("aria-pressed"), "true");
  assert.deepEqual(await page.getByTestId("control-phone-list").locator("[data-testid^=control-phone-group-]").allTextContents().then((texts) => texts.map((text) => text.replace(/\s+/g, " ").trim())), ["Needs your OK 1", "Needs you 1", "Running 2", "To review 1"]);
  const rows = page.getByTestId("control-phone-row");
  assert.equal(await rows.count(), 5);
  assert.equal(await page.locator('[data-testid="control-phone-row"][data-group="ok"]').getByTestId("control-phone-allow").count(), 1);
  assert.equal(await page.locator('[data-testid="control-phone-row"][data-group="ok"]').getByTestId("control-phone-block").count(), 1);
  assert.match(await page.locator('[data-testid="control-phone-row"][data-group="ok"]').innerText(), /aws ecs update-service --force-new-deployment/);
  assert.equal(await page.locator('[data-group="you"]').getByTestId("control-phone-answer").count(), 1);
  assert.match(await page.locator('[data-group="you"]').innerText(), /A plan waits for approval/);
  assert.equal(await page.locator('[data-group="review"]').getByTestId("control-phone-review").count(), 1);
  assert.equal(await page.locator(`[data-key="${real.projectId}:${real.conversationId}"]`).getByTestId("control-phone-open").count(), 1);
  assert.equal(await page.locator(`[data-key="${real.projectId}:${real.conversationId}"]`).getByTestId("control-phone-take-control").count(), 1);
  const list = page.getByTestId("control-phone-list");
  assert.equal(await list.evaluate((element) => getComputedStyle(element).overflowY), "auto", "the sheet is one list that scrolls");
  const none = await sideways(page);
  assert.deepEqual(none, { page: 0, chat: 0, outside: [] }, "nothing sticks out sideways with the sheet open");

  // Answering a review from the sheet is the Guardian decision the board's button makes.
  await page.locator('[data-group="ok"]').getByTestId("control-phone-allow").click();
  await page.waitForFunction("window.__decisions.length === 1");
  assert.deepEqual(await page.evaluate("window.__decisions"), [{ projectId: "p1", conversationId: "c1", reviewId: "r1", decision: "allow" }]);
  await page.getByTestId("control-phone-chip-ok").waitFor({ state: "detached" });
  assert.equal(await page.locator('[data-group="ok"]').count(), 0, "the answered review leaves the sheet");
  assert.equal(await rows.count(), 4);

  // Escape closes the sheet before it can leave the control center.
  await page.keyboard.press("Escape");
  await page.getByTestId("control-phone-sheet").waitFor({ state: "hidden" });
  assert.equal(await page.locator("body.view-control").count(), 1);

  // Take control opens the conversation over the chat, with the banner and its message box, and closes the sheet.
  await page.getByTestId("control-phone-chip-running").click();
  await page.locator(`[data-key="${real.projectId}:${real.conversationId}"]`).getByTestId("control-phone-take-control").click();
  await page.getByTestId("control-lease-banner").waitFor({ state: "visible" });
  assert.equal(await page.locator("body.view-control.control-popup").count(), 1, "the conversation is open over the control center");
  await page.locator("#composer").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("control-phone-sheet").isVisible(), false);
  assert.deepEqual(await page.evaluate("window.__lease"), ["take"]);

  // Closing it gives it back to Bob.
  await page.getByTestId("control-popup-close").click();
  await page.getByTestId("control-popup-bar").waitFor({ state: "hidden" });
  await page.waitForFunction(() => (window as unknown as { __lease: string[] }).__lease.length === 2);
  assert.deepEqual(await page.evaluate("window.__lease"), ["take", "release"]);
  await page.getByTestId("control-phone-chip-running").click();
  const mine = page.locator(`[data-key="${real.projectId}:${real.conversationId}"]`);
  await mine.getByTestId("control-phone-take-control").waitFor();

  // Open shows the conversation with the person in control, and closing gives it back.
  await mine.getByTestId("control-phone-open").click();
  await page.getByTestId("control-popup-bar").waitFor({ state: "visible" });
  await page.locator("#composer").waitFor({ state: "visible" });
  await page.getByTestId("control-popup-close").click();
  await page.getByTestId("control-popup-bar").waitFor({ state: "hidden" });
  await page.waitForFunction(() => (window as unknown as { __lease: string[] }).__lease.length === 4);
  assert.deepEqual(await page.evaluate("window.__lease"), ["take", "release", "take", "release"]);
  assert.equal(await page.locator("body.view-control").count(), 1);

  // Many agents: the sheet is one long list that scrolls (no pages); every agent is reachable by scrolling it.
  await page.evaluate(`(() => {
    window.__extra = Array.from({ length: 14 }, (_, index) => window.__card({ conversationId: 'x' + index, sessionId: 'x' + index, title: 'Agent number ' + index, summary: 'Working on step ' + index }));
    window.dispatchEvent(new CustomEvent('control-center-changed'));
  })()`);
  await page.waitForFunction(() => document.querySelector('[data-testid="control-phone-chip-running"]')?.getAttribute("data-count") === "16");
  await page.getByTestId("control-phone-chip-running").click();
  await page.getByTestId("control-phone-list").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("control-phone-pager").count(), 0, "no pager");
  assert.ok(await page.getByTestId("control-phone-row").count() >= 16, "every running agent has its row");
  assert.equal(await list.evaluate((element) => element.scrollHeight > element.clientHeight), true, "sixteen agents scroll");
  assert.deepEqual(await sideways(page), { page: 0, chat: 0, outside: [] });
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  assert.equal(await page.getByTestId("control-phone-row").last().isVisible(), true, "the last agent comes into view");
  const place = await list.evaluate((element) => element.scrollTop);
  await page.evaluate("window.dispatchEvent(new CustomEvent('control-center-changed'))");
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await list.evaluate((element) => element.scrollTop)) - place) < 4, "a refresh keeps the place in the list");
  await page.getByTestId("control-phone-sheet-close").click();
  await page.getByTestId("control-phone-sheet").waitFor({ state: "hidden" });

  // Bob's check can put a conversation under Needs you without auto respond stopping: its row says what Bob found.
  await page.evaluate(`(() => {
    window.__extra = [window.__card({ conversationId: 'c6', sessionId: 'c6', title: 'Pick the deploy region', column: 'needs-you', turnRunning: false, reviewCheck: { verdict: 'needs-user', reason: 'It asks which region to deploy to', by: 'Bob', pushes: 0, pushPending: false, needsYou: true, checkedAt: '2026-11-05T10:00:00Z' } })];
    window.dispatchEvent(new CustomEvent('control-center-changed'));
  })()`);
  await page.waitForFunction(() => document.querySelector('[data-testid="control-phone-chip-you"]')?.getAttribute("data-count") === "2");
  await page.getByTestId("control-phone-chip-you").click();
  await page.locator('[data-key="p1:c6"]').waitFor({ state: "visible" });
  assert.match(await page.locator('[data-key="p1:c6"]').innerText(), /It asks which region to deploy to/);
  await page.getByTestId("control-phone-sheet-close").click();
  await page.getByTestId("control-phone-sheet").waitFor({ state: "hidden" });

  // The agent chip opens Bob's settings as a screen of their own; it fits the screen and its ‹ goes back to the chat.
  await page.getByTestId("control-phone-agent").click();
  await page.getByTestId("control-chat-settings").waitFor({ state: "visible" });
  assert.deepEqual(await sideways(page), { page: 0, chat: 0, outside: [] });
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), false, "the settings have the screen");
  await page.getByTestId("bob-settings-back").click();
  await page.getByTestId("control-chat-settings").waitFor({ state: "hidden" });

  // Dashboards cover the chat, with the way back. They are in the ⋯ sheet of Bob's head.
  const openDashboards = async () => {
    await page.locator("#focusControlsButton").click();
    await page.getByTestId("focus-action-dashboards").click();
  };
  await openDashboards();
  await page.getByTestId("control-dashboards-list").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("control-phone-view-title").textContent(), "Project dashboards");
  assert.equal(await page.getByTestId("control-chat-input").evaluate((input) => {
    const box = input.getBoundingClientRect();
    return Boolean(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("#controlViews"));
  }), true, "the dashboards view covers the chat");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  // "Ask Bob for a dashboard" writes into the message box, so it brings the chat forward.
  await page.getByTestId("control-dashboards-new").click();
  await page.getByTestId("control-phone-view-back").waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("control-chat-input").inputValue(), "Create a dashboard for ");
  assert.equal(await page.getByTestId("control-dashboards-list").isVisible(), false);
  await page.getByTestId("control-chat-input").fill("");
  await openDashboards();
  await page.getByTestId("control-dashboards-list").waitFor({ state: "visible" });
  await page.getByTestId("control-phone-view-back").click();
  await page.getByTestId("control-dashboards-list").waitFor({ state: "hidden" });

  // Sending reaches Bob with the chosen project.
  await page.getByTestId("control-chat-project").selectOption({ label: "Contigos · Julian" });
  await page.getByTestId("control-chat-input").fill("what is running?");
  await page.getByTestId("control-chat-send").click();
  await page.getByTestId("control-chat-messages").getByText("Two agents are running.").waitFor();
  const sent = await page.evaluate("window.__sent") as Array<{ message: string; projectId: string; appearance?: { settings: unknown } }>;
  assert.deepEqual(sent.map(({ message, projectId }) => ({ message, projectId })), [{ message: "what is running?", projectId: "p1" }]);
  assert.ok(sent[0].appearance?.settings, "the display settings go along, for Bob's display agent");

  // While agents run the board is drawn again every few seconds, with what each turn does now. What the phone shows stays put
  // when it did not change, so a tap is not lost and an open list stays open.
  await page.evaluate(() => {
    const w = window as unknown as { __board: () => { cards: Array<Record<string, unknown>> }; __boards: number };
    const base = w.__board;
    w.__board = () => { const board = base(); board.cards = board.cards.map((card) => card.column === "running" ? { ...card, activity: `step ${Date.now()}` } : card); return board; };
    w.__boards = 0;
    (document.querySelector('[data-testid="control-phone-chip-running"]') as unknown as { kept: boolean }).kept = true;
    (document.querySelector("#controlChatFilterProject option") as unknown as { kept: boolean }).kept = true;
  });
  for (let refresh = 0; refresh < 3; refresh += 1) {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("running-changed")));
    await page.waitForFunction((count) => (window as unknown as { __boards: number }).__boards > count, refresh);
  }
  assert.equal(await page.evaluate(() => (document.querySelector('[data-testid="control-phone-chip-running"]') as unknown as { kept?: boolean }).kept), true, "the chip was not drawn again");
  assert.equal(await page.evaluate(() => (document.querySelector("#controlChatFilterProject option") as unknown as { kept?: boolean }).kept), true, "the project list was not filled again");
  // A tap held as long as a finger holds it opens the sheet while the board keeps refreshing.
  const chip = (await page.getByTestId("control-phone-chip-running").boundingBox())!;
  await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2);
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("running-changed")));
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.getByTestId("control-phone-sheet").waitFor({ state: "visible" });
  await page.getByTestId("control-phone-sheet-close").click();

  // Needs me shows only what needs the person.
  await page.getByTestId("control-phone-filter").click();
  await page.getByTestId("control-chat-importance-important").click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="control-chat-entry"]')].every((entry) => ["needs-ok", "needs-you", "urgent"].includes(entry.getAttribute("data-importance") ?? "")));

  // Another tab leaves the control center, and the app icon's shortcut comes straight to it.
  await page.getByTestId("phone-tab-inbox").click();
  assert.equal(await page.locator("body.view-control").count(), 0);
  await page.waitForFunction(async () => (await (await fetch("/api/preferences")).json()).mobileView !== "control");
  await page.goto(`${node.url}/?action=control-center`);
  await page.locator("body.view-control").waitFor();
  await page.getByTestId("control-chat-input").waitFor({ state: "visible" });
  assert.deepEqual(errors, []);
});

test("a screen between a phone and a desktop reaches the control center from the left column, and keeps it when the window changes", { timeout: 240_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await signIn(page, node, environment);

  // On a desktop Bob's page is his chat, beside the left column.
  await openControlCenter(page);
  await page.locator("body.bob-chat-page").waitFor();
  assert.equal(await page.getByTestId("control-phone-strip").isVisible(), false, "the phone strip is not shown on a desktop");
  assert.equal(await page.getByTestId("control-phone-back").isVisible(), false);
  assert.equal(await page.locator("#workspaceMoreMenu").getByTestId("control-center-tabs").count(), 1, "his pages are under More in the column");

  // Narrowing the window keeps the control center and turns it into Bob's chat.
  await page.setViewportSize({ width: 820, height: 900 });
  await page.getByTestId("control-phone-strip").waitFor({ state: "visible" });
  assert.equal(await page.locator("body.view-control").count(), 1);
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), true);
  // 701–1023 px is the desktop workspace: the left column stays and the control center keeps its narrow layout in the
  // middle (no app menu or bottom navigation there).
  assert.equal(await page.getByTestId("workspace-side").isVisible(), true);
  const monitor = (await page.getByTestId("control-chat-monitor").boundingBox())!;
  const panel = (await page.locator("#controlCenterPanel").boundingBox())!;
  assert.ok(monitor.x + monitor.width <= panel.x + panel.width, `the header stays inside the middle: ${JSON.stringify({ monitor, panel })}`);
  assert.ok(panel.y + panel.height <= 900, "the chat ends inside the window");
  assert.deepEqual(await sideways(page), { page: 0, chat: 0, outside: [] });

  // Bob, in the left column, comes back to it.
  await page.getByTestId("control-phone-back").click();
  assert.equal(await page.locator("body.view-control").count(), 0);
  await openControlCenter(page);
  await page.locator("body.view-control").waitFor();

  // Back to a desktop: Bob's page, with his pages as a sub-menu in the column; "Bob" is his chat.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(".ws-more-places").getByTestId("control-tab-my-dashboard").waitFor({ state: "attached" });
  await openControlCenter(page);
  await page.locator("body.bob-chat-page").waitFor();
  assert.equal(await page.getByTestId("control-phone-strip").isVisible(), false);
});
