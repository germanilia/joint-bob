// Desktop Home and Bob's page (Paper · Editorial, phase 6): Home's greeting, its Needs you cards with Answer, Push it
// on, Done and Open, the Running and Ready to review lists; Bob's page with his chat in the middle and "What Bob looks
// after" on the right, each row opening its tab and "‹ Bob's chat" coming back; the phone's Home with the same cards.
// The board is answered by the test, so the cards are known. Spec: docs/superpowers/specs/2026-11-10-ui-redo-paper-design.md.
import assert from "node:assert/strict";
import { openControlCenter } from "./open-control-center.js";
import { reach } from "./workspace-menus.js";
import { type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import { launchChrome, WORKSPACE_COLUMN_KEY } from "./launch-chrome.js";
import { seedDevEnvironment, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let page: Page;
const pushes: unknown[] = [];

const card = (id: string, column: string, extra: Record<string, unknown> = {}) => ({
  projectId: "p1", projectName: "Joint Bob", conversationId: id, sessionId: id, path: `/x/${id}`, title: `Conversation ${id}`, column,
  harnessId: "pi", agentId: "pi", agentLabel: "Pi", agentModel: null, executionNodeId: null, updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  turnRunning: column === "running", backgroundRunning: false, summary: null, activity: column === "running" ? "Running the tests" : null,
  autoRespondActive: false, startedBy: "you", pendingReviews: [], autoRespondStop: null, controlledBy: null, reviewCheck: null, ...extra,
});
const cards = [
  card("n1", "needs-you", { summary: "**Goal** Ship the ticket form.\n\n**Current state** Waiting on the link decision.", reviewCheck: { needsYou: true, reason: "Keep the ticket form link, or drop it?" } }),
  card("n2", "needs-you", { pendingReviews: [{ id: "r1", title: "Deploy", subject: "npm run deploy", detail: "", expiresAt: new Date(Date.now() + 600_000).toISOString() }] }),
  card("r1", "running"),
  card("v1", "review", { summary: "**Current state** Twelve files changed, tests pass." }),
];

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-home-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", reducedMotion: "reduce" });
  page.setDefaultTimeout(20_000);
  // Bob's page draws the Live agents board as a list by default; this file checks the cards (the list: ui-control-list.test.ts).
  await page.addInitScript(() => localStorage.setItem("jointBobLiveLayout", "cards"));
  // The app opens on Bob; the tests below start from Home, so reopen the view that was left (the workspace column key below).
  await page.addInitScript(() => localStorage.setItem("joint-bob-start-view", "last"));
  await page.route("**/api/control-center/board*", (route) => route.fulfill({ json: { cards, projects: [{ id: "p1", name: "Joint Bob", color: null }] } }));
  await page.route("**/api/control-center/cards/push", async (route) => { pushes.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); });
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  await page.evaluate((key) => localStorage.setItem(key, "inbox"), WORKSPACE_COLUMN_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached" });
});

after(async () => {
  await browser?.close();
  if (server) await stopDevNode(server);
  await rm(root, { recursive: true, force: true });
});

test("Home greets, counts, and shows Needs you as cards with their actions, then Running and Ready to review", async () => {
  await page.getByTestId("home-page").waitFor();
  assert.match(await page.getByTestId("home-greeting").innerText(), /^Good (morning|afternoon|evening)/);
  await page.waitForFunction(() => /2 conversations need you\. 1 agent is working\. 1 to review\./.test(document.querySelector('[data-testid="home-counts"]')?.textContent ?? ""));
  const cardsShown = page.getByTestId("home-card");
  assert.equal(await cardsShown.count(), 2);
  const first = cardsShown.filter({ hasText: "Conversation n1" });
  assert.match(await first.innerText(), /Keep the ticket form link, or drop it\?/);
  for (const testid of ["home-card-answer", "home-card-push", "home-card-done", "home-card-open"]) assert.equal(await first.getByTestId(testid).isVisible(), true, testid);
  // A step Guardian holds is answered with its own two buttons.
  const held = cardsShown.filter({ hasText: "Conversation n2" });
  assert.equal(await held.getByTestId("home-card-allow").isVisible(), true);
  assert.equal(await held.getByTestId("home-card-block").isVisible(), true);
  // Push it on asks what to tell it, then pushes with those words.
  await first.getByTestId("home-card-push").click();
  await first.getByTestId("home-card-push-box").locator("textarea").fill("Keep it as an option");
  await first.getByTestId("home-card-push-send").click();
  await first.getByTestId("home-card-push-box").waitFor({ state: "detached" });
  assert.deepEqual(pushes.at(-1), { projectId: "p1", conversationId: "n1", note: "Keep it as an option" });
  assert.match(await page.getByTestId("home-run-list").innerText(), /Conversation r1[\s\S]*Running the tests/);
  assert.equal(await page.getByTestId("home-review-list").getByTestId("home-row-review").count(), 1);
});

test("hovering a Needs you card swaps its question for the whole summary in place, scrolling when long", async () => {
  const cardsShown = page.getByTestId("home-card");
  const withSummary = cardsShown.filter({ hasText: "Conversation n1" });
  const without = cardsShown.filter({ hasText: "Conversation n2" });
  const summary = withSummary.locator(".ws-wait-summary");
  const question = withSummary.locator(".ws-wait-question");
  await page.mouse.move(0, 0);
  assert.equal(await summary.isVisible(), false, "hidden until hovered");
  assert.equal(await question.isVisible(), true);
  await withSummary.getByTestId("home-card-done").hover();
  await summary.waitFor();
  assert.match(await summary.innerText(), /Ship the ticket form[\s\S]*Waiting on the link decision/);
  assert.equal(await question.isVisible(), false, "the summary takes the question's place");
  assert.equal(await withSummary.getByTestId("home-card-done").isVisible(), true, "the buttons stay");
  // Long summaries stop at a height and scroll.
  await summary.evaluate((node) => { node.append(...Array.from({ length: 40 }, (_, index) => Object.assign(document.createElement("p"), { textContent: `Line ${index}` }))); });
  const [height, scrolls] = await summary.evaluate((node) => [node.clientHeight, node.scrollHeight > node.clientHeight] as const);
  assert.ok(height <= 240 && scrolls, `capped (${height}) and scrollable`);
  // A card without a summary keeps its question.
  await without.hover();
  assert.equal(await summary.isVisible(), false, "gone when the mouse leaves");
  assert.equal(await without.locator(".ws-wait-question").isVisible(), true);
  assert.equal(await without.locator(".ws-wait-summary").count(), 1);
  assert.equal(await without.locator(".ws-wait-summary").isVisible(), false);
});

test("Home nav button sits above Inbox and Home lets you pick Activity, Automations, Clusters, and Dashboards", async () => {
  // Home button sits directly above Inbox in the left sidebar.
  const homeNav = page.getByTestId("workspace-nav-home-button");
  const inboxNav = page.getByTestId("workspace-inbox-button");
  await homeNav.waitFor({ state: "visible" });
  const homeBox = (await homeNav.boundingBox())!;
  const inboxBox = (await inboxNav.boundingBox())!;
  assert.ok(homeBox.y + homeBox.height <= inboxBox.y + 2, `Home button (${homeBox.y}) sits above Inbox (${inboxBox.y})`);

  // Pressing Home from Projects or Bob's page brings the user back to Home.
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.getByTestId("home-page").waitFor({ state: "hidden" });
  await homeNav.click();
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  assert.equal(await homeNav.getAttribute("aria-pressed"), "true");

  // Mock Automations, Clusters, and Dashboards data to verify each selectable Home module.
  const toggledAutomations: Array<{ url: string; body: unknown }> = [];
  let nightBuildEnabled = true;
  await page.route("**/api/control-center/automations", (route) => route.fulfill({
    json: {
      rows: [
        {
          id: "auto-1", kind: "schedule", name: "Nightly build", detail: "Runs tests", enabled: nightBuildEnabled, editable: true,
          projectName: "Joint Bob", projectIds: ["p1"], nodeId: "node-local", nodeName: "Ilia's MacBook", when: "Daily at 03:00",
          last: { state: nightBuildEnabled ? "failed" : "paused", at: new Date(Date.now() - 10 * 60_000).toISOString(), detail: "Exit code 1" },
        },
        {
          id: "auto-2", kind: "bob", name: "Morning report", detail: "", enabled: true, editable: true,
          projectName: "All projects", projectIds: [], nodeId: "node-local", nodeName: "Ilia's MacBook", when: "Daily at 08:00",
          last: { state: "ok", at: new Date(Date.now() - 30 * 60_000).toISOString(), detail: "Sent" },
        },
      ],
      projects: [{ id: "p1", name: "Joint Bob" }],
      errors: [],
      timezone: "UTC",
    },
  }));
  await page.route("**/api/control-center/automations/*/*/enabled", async (route) => {
    const body = route.request().postDataJSON() as { enabled: boolean };
    nightBuildEnabled = body.enabled;
    toggledAutomations.push({ url: route.request().url(), body });
    await route.fulfill({ json: { row: { id: "auto-1", enabled: nightBuildEnabled } } });
  });
  await page.route("**/api/cluster/node", (route) => route.fulfill({
    json: { node: { id: "node-local", name: "Ilia's MacBook", url: "https://macbook.tail.ts.net" } },
  }));
  await page.route("**/api/clusters", (route) => route.fulfill({
    json: {
      clusters: [{
        id: "cluster-1", name: "Contigos Prod", managerNodeId: "node-local", autoShareProjects: true, pendingDeliveries: 0,
        subscriptionPool: { name: "Team Pool" },
        members: [
          { nodeId: "node-local", name: "Ilia's MacBook", url: "https://macbook.tail.ts.net" },
          { nodeId: "node-ec2", name: "Contigos EC2", url: "https://ec2.tail.ts.net" },
        ],
      }],
    },
  }));
  await page.route("**/api/twins", (route) => route.fulfill({
    json: { relationships: [{ relationshipId: "twin-1", status: "active", peer: { nodeId: "node-ec2", name: "Contigos EC2", url: "https://ec2.tail.ts.net" } }] },
  }));
  await page.route("**/api/relays", (route) => route.fulfill({
    json: {
      relays: [{ id: "relay-1", origin: "https://relay.example.com", name: "Home Relay", status: "admitted", connected: true, onlinePeers: 2 }],
      local: null,
    },
  }));
  await page.route("**/api/cluster/inventory", (route) => route.fulfill({
    json: { local: { id: "node-local" }, remote: [{ peerId: "node-ec2", name: "Contigos EC2", url: "https://ec2.tail.ts.net", reachable: true }] },
  }));
  await page.route("**/api/control-center/dashboards/overview", (route) => route.fulfill({
    json: {
      accountId: "acct-1",
      dashboards: [{ id: "ov-1", title: "Daily Pulse", status: "ready", isDefault: true, changing: false, hostProjectId: "p1" }],
    },
  }));
  await page.route("**/api/dashboards?*", (route) => route.fulfill({
    json: {
      entity: { kind: "account", id: "acct-1" },
      label: "All my projects",
      hostProjectId: "p1",
      displayedId: "ov-1",
      dashboards: [{
        id: "ov-1", title: "Daily Pulse", entity: { kind: "account", id: "acct-1" }, hostProjectId: "p1",
        origin: "own", ownerNodeId: "node-local", canEdit: true, refreshMethod: "script", active: true, saved: true,
        approved: true, definitionDigest: "abc", hasDraft: false, draftHasPage: true, draftVersion: 1,
        lastRefresh: { ok: true, at: new Date(Date.now() - 5 * 60_000).toISOString() }, running: null,
      }],
    },
  }));
  const refreshedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  let dashboardDigest = "abc";
  let projectDashboardBuilding = true;
  await page.route("**/api/dashboards/ov-1?*", (route) => route.fulfill({
    json: {
      dashboard: {
        id: "ov-1", title: "Daily Pulse", entity: { kind: "account", id: "acct-1" }, hostProjectId: "p1",
        origin: "own", ownerNodeId: "node-local", canEdit: true, definitionDigest: dashboardDigest, saved: true, active: true,
        approved: true, running: null, refreshMethod: "script", hasDraft: false, draftHasPage: true,
        lastRefresh: { ok: true, at: refreshedAt },
      },
      messages: [],
      runLog: "",
    },
  }));
  await page.route("**/api/dashboards/ov-1/frame*", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body><h1>Pulse ${dashboardDigest}</h1><input aria-label="Note"></body></html>`,
  }));
  await page.route("**/api/control-center/dashboards", (route) => route.fulfill({
    json: {
      dashboards: [{
        id: "proj-dash-1", title: "Release Health", group: "project", projectId: "p1", projectName: "Joint Bob",
        hostProjectId: "p1", entity: { kind: "project", id: "p1" }, status: projectDashboardBuilding ? "building" : "ready", madeBy: "bob", refreshMethod: "script",
        publishedAt: new Date(Date.now() - 12 * 60_000).toISOString(), origin: "own", approved: true, canChange: true,
      }],
    },
  }));

  // Home already read the real (empty) lists before these routes existed; reload so every module reads the mocks.
  await page.reload();
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  // Option C Glance Strip shows live summaries across the other places; Focus Tabs jump into each.
  await page.getByTestId("home-glance-strip").waitFor({ state: "visible" });
  await page.getByTestId("home-tab-automations").click();
  await page.getByTestId("home-section-automations").waitFor({ state: "visible" });
  await page.getByTestId("home-automations-list").waitFor();
  assert.match(await page.getByTestId("home-section-automations").innerText(), /Nightly build[\s\S]*Failed/);
  // Toggling an automation switch calls the enabled API and refreshes its status.
  await page.getByTestId("home-automation-row").filter({ hasText: "Nightly build" }).getByTestId("home-automation-toggle").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="home-automation-row"][data-id="auto-1"] [data-testid="home-automation-toggle"]')?.getAttribute("aria-checked") === "false");
  assert.equal(toggledAutomations.length, 1);
  assert.deepEqual(toggledAutomations[0].body, { enabled: false });

  await page.getByTestId("home-glance-clusters").click();
  await page.getByTestId("home-section-clusters").waitFor({ state: "visible" });
  await page.getByTestId("home-cluster-card").waitFor();
  assert.match(await page.getByTestId("home-section-clusters").innerText(), /Contigos Prod[\s\S]*Contigos EC2[\s\S]*Home Relay/);

  await page.getByTestId("home-tab-dashboard").click();
  await page.getByTestId("home-section-dashboard").waitFor({ state: "visible" });
  const dashboard = page.getByTestId("home-dashboard-frame").contentFrame();
  const projectCard = page.getByTestId("home-dashboard-card").filter({ hasText: "Release Health" });
  await projectCard.getByText("Bob is building it…").waitFor();
  await dashboard.getByRole("heading", { name: "Pulse abc" }).waitFor();

  // Polling another dashboard must not reload the open report or discard its state.
  const note = dashboard.getByRole("textbox", { name: "Note" });
  await note.fill("keep this");
  projectDashboardBuilding = false;
  await projectCard.getByText(/^Refreshed /).waitFor();
  assert.equal(await note.inputValue(), "keep this", "polling reloaded the unchanged overview frame");

  // A new published definition still loads into the frame.
  dashboardDigest = "updated";
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("control-center-changed")));
  await dashboard.getByRole("heading", { name: "Pulse updated" }).waitFor();

  // Editing the dashboard opens Joint Bob's interactive Dashboard Editor (creator mode).
  await page.getByTestId("home-dashboard-edit").click();
  await page.getByTestId("dashboard-creator").waitFor({ state: "visible" });
  await page.locator("#dashboardClose").click();
  await page.getByTestId("dashboard-creator").waitFor({ state: "hidden" });

  // Customize Home popover selects which modules appear in "All selected" and persists across reload.
  await page.getByTestId("home-customize-button").click();
  await page.getByTestId("home-customize-popover").waitFor({ state: "visible" });
  for (const id of ["automations", "clusters", "dashboard"]) await page.getByTestId(`home-toggle-${id}`).check();
  await page.keyboard.press("Escape");
  await page.getByTestId("home-customize-popover").waitFor({ state: "hidden" });

  // Selection persists across reload.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("home-tab-all").getAttribute("aria-selected"), "true");
  await page.getByTestId("home-customize-button").click();
  for (const id of ["activity", "automations", "clusters", "dashboard"]) {
    assert.equal(await page.getByTestId(`home-toggle-${id}`).isChecked(), true, `${id} stays enabled after reload`);
  }

  // Deselecting everything shows the empty-selection prompt, and restoring Activity resets cleanly for later tests.
  for (const id of ["activity", "automations", "clusters", "dashboard"]) await page.getByTestId(`home-toggle-${id}`).uncheck();
  await page.keyboard.press("Escape");
  await page.getByTestId("home-empty-selection").waitFor({ state: "visible" });
  await page.getByTestId("home-empty-enable-activity").click();
  await page.getByTestId("home-empty-selection").waitFor({ state: "hidden" });
  await page.getByTestId("home-section-activity").waitFor({ state: "visible" });
  for (const route of ["**/api/control-center/automations", "**/api/control-center/automations/*/*/enabled", "**/api/cluster/node", "**/api/clusters", "**/api/twins", "**/api/relays", "**/api/cluster/inventory", "**/api/control-center/dashboards/overview", "**/api/dashboards?*", "**/api/dashboards/ov-1?*", "**/api/dashboards/ov-1/frame*", "**/api/control-center/dashboards"]) {
    await page.unroute(route);
  }
});

/** Waits until the account's preferences hold this view (saving is debounced). */
async function savedView(view: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await page.evaluate(async () => (await (await fetch("/api/preferences")).json()).controlCenter.view) === view) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`the saved view never became ${view}`);
}

test("Bob floats over every page: his window stays while the person moves around, says what he sees and sends it with a message", async () => {
  await page.waitForFunction(() => /needs? you/.test(document.querySelector('[data-testid="home-counts"]')?.textContent ?? ""));
  const button = page.getByTestId("projects-open-control-center-button");
  await button.click();
  const chat = page.getByTestId("control-chat");
  await chat.waitFor({ state: "visible" });
  assert.equal(await button.isVisible(), false, "his window takes the button's place");
  assert.equal(await page.getByTestId("home-page").isVisible(), true, "the page under it stays");
  await page.getByTestId("bob-sees").filter({ hasText: "Bob sees: Home" }).waitFor();
  await page.getByTestId("workspace-automations-button").click();
  await page.getByTestId("bob-sees").filter({ hasText: "Bob sees: Automations" }).waitFor();
  assert.equal(await chat.isVisible(), true, "the window stays open on another page");
  let screen: string | undefined;
  await page.route("**/api/control-center/bob/message", async (route) => { screen = route.request().postDataJSON().screen; await route.fulfill({ status: 400, json: { error: "Not sent in this test" } }); });
  await page.getByTestId("control-chat-input").fill("What is this page?");
  await page.getByTestId("control-chat-send").click();
  await page.waitForFunction(() => document.querySelector("#controlChatMessages")!.textContent!.includes("Not sent in this test"));
  assert.equal(screen, "the Automations page");
  await page.unroute("**/api/control-center/bob/message");
  await page.getByTestId("control-chat-input").fill("");
  await page.getByTestId("control-chat-fold").click();
  assert.equal(await chat.isVisible(), false);
  assert.equal(await button.isVisible(), true);
  await page.getByTestId("workspace-nav-home-button").click();
});

test("Bob's page: his chat is his own place, the head carries his switch and settings, his pages are a sub-menu, and the choice and the fold are kept", async () => {
  // Wait for the page to finish opening, or its restore of the saved view takes it away from Bob again.
  await page.waitForFunction(() => /needs? you/.test(document.querySelector('[data-testid="home-counts"]')?.textContent ?? ""));
  await openControlCenter(page);
  await page.locator("body.view-control.bob-desk.bob-chat-page").waitFor();
  // "Bob" opens his chat, which fills the page beside the left column: no "Ask Bob" button over it.
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), true);
  assert.equal(await page.getByTestId("control-chat-input").getAttribute("placeholder"), "Ask Bob, or give him a task…");
  assert.equal(await page.getByTestId("bob-fab-chat").isVisible(), false);
  // The sidebar stays; his page has no list beside it.
  assert.equal(await page.getByTestId("workspace-side").isVisible(), true);
  assert.equal(await page.getByTestId("workspace-groups").isVisible(), false);
  // Bob is not a place of the column: his floating button is the way to him, and it steps aside on his own page.
  assert.equal(await page.getByTestId("projects-open-control-center-button").isVisible(), false);
  assert.equal(await page.locator('[data-testid="workspace-places"] .ws-place').first().getAttribute("data-testid"), "workspace-nav-home-button");
  // Dashboards and Assistants open from More; his memory opens from his chat.
  const stage = page.locator(".ws-more-places");
  await page.getByTestId("workspace-more-button").click();
  for (const testid of ["control-tab-my-dashboard", "control-tab-assistants"]) {
    assert.equal(await stage.getByTestId(testid).isVisible(), true, testid);
  }
  for (const testid of ["control-tab-live", "control-tab-automations", "control-tab-memory", "control-tab-dashboards"]) assert.equal(await stage.getByTestId(testid).isVisible(), false, `${testid} is not a place`);
  await page.keyboard.press("Escape");
  await page.getByTestId("bob-memory-button").click();
  await page.locator("#controlView-memory").waitFor({ state: "visible" });
  await openControlCenter(page);
  await page.locator("body.bob-chat-page").waitFor();
  for (const gone of ["control-tab-clusters", "control-tab-overview", "bob-side", "control-center-board"]) assert.equal(await page.getByTestId(gone).count(), 0, `${gone} is gone`);
  // Bob's switch and his settings are in the head; the chat's own Monitoring button gives way to them.
  const pauseSwitch = page.getByTestId("bob-head-pause");
  assert.equal(await pauseSwitch.getAttribute("aria-checked"), "true");
  assert.equal(await page.getByTestId("control-chat-monitor").isVisible(), false);
  await pauseSwitch.click();
  await page.getByTestId("control-chat-paused").waitFor({ state: "visible" });
  assert.equal(await pauseSwitch.getAttribute("aria-checked"), "false");
  await pauseSwitch.click();
  await page.getByTestId("control-chat-paused").waitFor({ state: "hidden" });
  await page.getByTestId("control-chat-settings-button").click();
  await page.getByTestId("control-bob-harness").waitFor({ state: "visible" });
  await page.getByTestId("control-chat-settings-button").click();
  await page.getByTestId("control-chat-settings").waitFor({ state: "hidden" });
  // On his own page what he and the system raise sits beside the chat; the item filters stay out of the way.
  assert.equal(await page.evaluate(() => { const updates = document.querySelector("#controlChatUpdates")!; return updates.childElementCount === 0 ? updates.closest("details")!.getClientRects().length === 0 : updates.closest("details")!.getClientRects().length > 0; }), true, "his updates beside his chat when there are any");
  assert.equal(await page.getByTestId("control-chat-filters").isVisible(), false, "no item filters");
  if (process.env.BOB_PAGE_SHOT) await page.screenshot({ path: process.env.BOB_PAGE_SHOT });

  // Another of his pages hides the chat; the column and the place stay.
  await (await reach(page, "control-tab-my-dashboard")).click();
  await page.locator("#controlView-my-dashboard").waitFor({ state: "visible" });
  assert.equal(await stage.getByTestId("control-tab-my-dashboard").getAttribute("aria-selected"), "true");
  // Dashboards is one place with two lists: the person's own, and the projects'.
  await page.getByTestId("dashboard-switch-dashboards").click();
  await page.locator("#controlView-dashboards").waitFor({ state: "visible" });
  assert.equal(await stage.getByTestId("control-tab-my-dashboard").evaluate((tab) => tab.classList.contains("holds-current")), true, "the place stays marked");
  await page.getByTestId("dashboard-switch-my-dashboard").click();
  await page.locator("#controlView-my-dashboard").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), false);
  // Contextual Ask Bob actions can still open a chat window.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("bob-chat-wanted")));
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), true);
  assert.equal(await page.getByTestId("control-chat").evaluate((node) => getComputedStyle(node).position), "fixed");
  await page.getByTestId("control-chat-fold").click();
  assert.equal(await page.getByTestId("control-chat-input").isVisible(), false);
  // Automations is a place of its own; "Bob" brings back his chat.
  await page.getByTestId("workspace-automations-button").click();
  await page.locator("#controlView-automations, [data-view='automations'].control-view").first().waitFor({ state: "visible" });
  await openControlCenter(page);
  await page.locator("body.bob-chat-page").waitFor();

  // The view opened last opens again after a reload.
  await (await reach(page, "control-tab-my-dashboard")).click();
  await savedView("my-dashboard");
  await page.reload();
  await page.locator("body.view-control.bob-desk").waitFor();
  await page.locator("#controlView-my-dashboard").waitFor({ state: "visible" });
  await openControlCenter(page);
  await savedView("live");

  // Nothing here leaves Bob's page by itself; Esc twice does.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await page.getByTestId("control-exit-prompt").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.locator("body.view-control").waitFor({ state: "detached" });
});

test("the phone's Home shows what needs you as the same cards", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("phone-tab-inbox").click();
  const phoneCard = page.getByTestId("workspace-groups").getByTestId("home-card").first();
  await phoneCard.waitFor();
  for (const testid of ["home-card-answer", "home-card-push", "home-card-done", "home-card-open"]) {
    // The list redraws as the board arrives: wait for the button, then measure it in the page.
    const button = phoneCard.getByTestId(testid);
    await button.waitFor();
    const height = await button.evaluate((element) => element.getBoundingClientRect().height);
    assert.ok(height >= 44, `${testid} is a 44 px target (${height})`);
  }
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    // The list redraws as the board refreshes: measure again until every button is drawn, not caught mid-redraw.
    const measure = () => phoneCard.locator(".ws-wait-actions button:visible").evaluateAll((buttons) => buttons.map((button) => {
      const box = button.getBoundingClientRect();
      const card = button.closest(".ws-wait")!.getBoundingClientRect();
      return { label: button.getAttribute("aria-label"), fits: box.left >= card.left && box.right <= card.right && box.right <= innerWidth, width: box.width, icon: !!button.querySelector("svg"), textHidden: getComputedStyle(button.querySelector(".ws-wait-action-label") ?? button).display === "none" };
    }));
    let actions = await measure();
    for (let attempt = 0; attempt < 20 && actions.some((action) => action.width === 0); attempt += 1) {
      await page.waitForTimeout(100);
      actions = await measure();
    }
    assert.equal(actions.length, width < 375 ? 4 : 5, "Open is a tap on the card on the narrowest phones");
    for (const action of actions) {
      assert.ok(action.fits && action.width >= 44, `action fits at ${width}px: ${JSON.stringify(action)}`);
      assert.ok(action.label && action.icon, `every action has a name and an icon: ${JSON.stringify(action)}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the phone's Needs you deck: every card is one swipe away, swiping does nothing to a card, a tap shows what exactly it needs", async () => {
  const waiting = Array.from({ length: 5 }, (_, index) => card(`d${index + 1}`, "needs-you", { title: `Deck card ${index + 1}`, reviewCheck: { needsYou: true, reason: `Question ${index + 1}: which plan?`, by: "Decision model 96%" } }));
  const calls: string[] = [];
  const answers: unknown[] = [];
  await page.route("**/api/control-center/board*", (route) => route.fulfill({ json: { cards: waiting, projects: [{ id: "p1", name: "Joint Bob", color: null }] } }));
  for (const action of ["push", "done", "reply"]) await page.route(`**/api/control-center/cards/${action}`, async (route) => { calls.push(action); if (action === "reply") answers.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); });
  await page.route("**/api/control-center/cards/detail*", async (route) => {
    const conversationId = new URL(route.request().url()).searchParams.get("conversationId");
    await route.fulfill({ json: { request: "Please pick a plan", answer: `**Two plans** for ${conversationId}:\n\n- Plan A keeps the flag\n- Plan B removes it`, answerAt: null, answerCut: false, steps: [{ name: "Bash", target: "npm test", failed: false }] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("control-center-changed")));
  await page.getByTestId("phone-tab-inbox").click();
  const deck = page.getByTestId("needs-deck");
  await deck.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="needs-deck"] [data-testid="home-card"]').length === 5);
  assert.equal(await deck.getByTestId("home-card").count(), 5, "every needs-you item is in the deck");
  const position = page.getByTestId("needs-deck-position");
  assert.equal(await position.innerText(), "1 of 5");
  // The next card peeks in beside the first; nothing but the deck scrolls sideways.
  const geometry = await page.getByTestId("needs-deck-track").evaluate((track) => {
    const [first, second] = [...track.children].map((child) => child.getBoundingClientRect());
    return { firstWidth: first.width, secondLeft: second.left, view: innerWidth, page: document.documentElement.scrollWidth, scrollable: track.scrollWidth > track.clientWidth };
  });
  assert.ok(geometry.scrollable && geometry.secondLeft < geometry.view && geometry.firstWidth > geometry.view * 0.75, `the next card peeks in (${JSON.stringify(geometry)})`);
  assert.ok(geometry.page <= geometry.view, "the page does not scroll sideways");
  // Swiping (the arrow buttons, the keys) moves on without calling any card action.
  await page.getByTestId("needs-deck-next").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="needs-deck-position"]')?.textContent === "2 of 5");
  await page.getByTestId("needs-deck-track").focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector('[data-testid="needs-deck-position"]')?.textContent === "3 of 5");
  await page.getByTestId("needs-deck-previous").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="needs-deck-position"]')?.textContent === "2 of 5");
  assert.deepEqual(calls, [], "looking at cards changes nothing");
  // A background refresh keeps the card the reader is on.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("control-center-changed")));
  await page.waitForTimeout(1_200);
  assert.equal(await position.innerText(), "2 of 5");
  // A tap on the card shows exactly what it needs, without opening the conversation.
  await deck.getByTestId("home-card").nth(1).locator(".ws-wait-title").click();
  const sheet = page.getByTestId("need-sheet");
  await sheet.waitFor();
  await sheet.getByTestId("need-sheet-loading").waitFor({ state: "hidden" });
  assert.match(await sheet.getByTestId("need-sheet-ask").innerText(), /Question 2: which plan\?/);
  assert.match(await sheet.getByTestId("need-sheet-request").innerText(), /Please pick a plan/);
  assert.match(await sheet.getByTestId("need-sheet-last").innerText(), /Two plans for d2/);
  assert.equal(await sheet.getByTestId("need-sheet-last").locator("li").count(), 2, "the message is rendered as markdown");
  assert.match(await sheet.getByTestId("need-sheet-steps").innerText(), /npm test/);
  assert.equal(await page.locator("body.view-chat").count(), 0, "the conversation did not open");
  // Answer works right there.
  await sheet.getByTestId("need-sheet-answer").click();
  await sheet.getByTestId("need-sheet-box").locator("textarea").fill("Go with plan B");
  await sheet.getByTestId("need-sheet-send").click();
  await sheet.waitFor({ state: "detached" });
  assert.deepEqual(answers, [{ projectId: "p1", conversationId: "d2", message: "Go with plan B" }]);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Answer keeps its draft and asks before taking over an offline conversation", async () => {
  const waiting = card("offline", "needs-you", { title: "Offline question", reviewCheck: { needsYou: true, reason: "Which plan?" } });
  const answers: unknown[] = [];
  await page.route("**/api/control-center/board*", (route) => route.fulfill({ json: { cards: [waiting], projects: [{ id: "p1", name: "Joint Bob", color: null }] } }));
  await page.route("**/api/control-center/cards/detail*", (route) => route.fulfill({ json: { answer: "Which plan?" } }));
  await page.route("**/api/control-center/cards/reply", async (route) => {
    const reply = route.request().postDataJSON();
    answers.push(reply);
    if (!reply.offlineOwnerNodeId) {
      await route.fulfill({ status: 409, json: { error: "The owner is offline", details: { offlineOwner: { id: "mac", name: "MacBook" }, takeoverNodeName: "Homeserver" } } });
    } else await route.fulfill({ json: { ok: true } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("phone-tab-inbox").click();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("control-center-changed")));
  await page.getByTestId("needs-deck").getByText("Offline question", { exact: true }).click();
  const sheet = page.getByTestId("need-sheet");
  await sheet.waitFor();
  assert.equal(await sheet.evaluate((node) => node === document.activeElement), true, "opening the sheet rings no button");
  await sheet.getByTestId("need-sheet-answer").click();
  const draft = sheet.getByRole("textbox", { name: "Your answer" });
  await draft.fill("Go with plan B");
  const send = sheet.getByTestId("need-sheet-send");
  await send.click();
  const confirm = page.locator("#confirmDialog");
  await confirm.waitFor();
  assert.match(await confirm.innerText(), /MacBook[\s\S]*Homeserver[\s\S]*older/);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await draft.inputValue(), "Go with plan B");
  assert.equal(answers.length, 1, "cancelling does not retry the reply");
  await send.click();
  await confirm.getByRole("button", { name: "Take over and send" }).click();
  await sheet.waitFor({ state: "detached" });
  const reply = { projectId: "p1", conversationId: "offline", message: "Go with plan B" };
  assert.deepEqual(answers, [reply, reply, { ...reply, offlineOwnerNodeId: "mac" }]);
  assert.equal(await page.locator("body.view-chat").count(), 0, "answering stays in the inbox");
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a team's alert only opens its team: no card or row offers what a conversation can do", async () => {
  const alert = card("team-alert:access:1", "needs-you", {
    title: "Ninjas", harnessId: "team", agentId: "team", agentLabel: "Team", path: "", summary: "Key needed: Renew the mail key",
    team: { id: "ninjas", name: "Ninjas" }, teamAlert: { teamId: "ninjas", kind: "access", alertId: "access:1" },
  });
  const waiting = card("plain", "needs-you", { title: "Plain question", reviewCheck: { needsYou: true, reason: "Which plan?" } });
  await page.route("**/api/control-center/board*", (route) => route.fulfill({ json: { cards: [alert, waiting], projects: [{ id: "p1", name: "Joint Bob", color: null }] } }));
  const details: string[] = [];
  await page.route("**/api/control-center/cards/detail*", (route) => { details.push(route.request().url()); return route.fulfill({ status: 404, json: { error: "Conversation not found" } }); });
  // The team's page is not under test: note which team is asked for, and stop there.
  await page.evaluate(() => {
    const opened: string[] = [];
    Object.assign(window, { openedTeams: opened });
    window.addEventListener("open-team-workspace", (event) => { event.stopImmediatePropagation(); opened.push((event as CustomEvent).detail.teamId); }, { capture: true });
  });
  const opened = () => page.evaluate(() => (window as unknown as { openedTeams: string[] }).openedTeams);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("phone-tab-inbox").click();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("control-center-changed")));
  const alertCard = page.getByTestId("needs-deck").getByTestId("home-card").filter({ hasText: "Ninjas" });
  await alertCard.waitFor();
  assert.deepEqual(await alertCard.locator("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Open"]);
  await alertCard.locator(".ws-wait-title").click();
  assert.deepEqual(await opened(), ["ninjas"], "a tap on the card opens the team");
  assert.equal(await page.getByTestId("need-sheet").count(), 0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("workspace-inbox-button").click();
  const row = (title: string) => page.getByTestId("workspace-group-needs-you").getByTestId("workspace-group-row").filter({ hasText: title });
  await row("Plain question").getByTestId("inbox-row-menu").waitFor({ state: "attached" });
  assert.equal(await row("Ninjas").getByTestId("inbox-row-menu").count(), 0, "the alert's row has no conversation menu");
  // The full list has Reply and Snooze beside a conversation's row, and a box to choose it.
  await page.getByTestId("workspace-show-all-needs-you").click();
  const listed = (title: string) => page.getByTestId("workspace-group-page-row").filter({ hasText: title });
  await listed("Ninjas").waitFor();
  assert.equal(await page.getByTestId("workspace-group-page").locator(".ws-page-reply").count(), 1, "only the conversation has a quick reply");
  await page.getByTestId("inboxPage-select").click();
  await listed("Plain question").locator(".ws-check").waitFor();
  assert.equal(await listed("Ninjas").locator(".ws-check").count(), 0, "an alert cannot be chosen");
  await page.getByTestId("inboxPage-select-all").click();
  assert.equal(await page.getByTestId("inboxPage-selected-count").innerText(), "1 selected");
  await page.getByTestId("inboxPage-select").click();
  await listed("Ninjas").click();
  assert.deepEqual(await opened(), ["ninjas", "ninjas"], "a press on the row opens the team");
  assert.deepEqual(details, [], "nothing asks for the conversation of an alert");
});
