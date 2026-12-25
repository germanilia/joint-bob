// The desktop workspace (Paper · Editorial, phase 4): the left column with places and the three groups, the
// project picker, the conversation header with its chips and ⋯ menu, and the details column. Every action the
// old desktop panels and toolbar offered must still be reachable here. Spec: "Layout › Desktop workspace" in
// docs/superpowers/specs/2026-11-10-ui-redo-paper-design.md.
import assert from "node:assert/strict";
import { openControlCenter } from "./open-control-center.js";
import { type ChildProcess } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import { launchChrome, WORKSPACE_COLUMN_KEY } from "./launch-chrome.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";
import { auditContrast, auditFit, pagerLeftovers, setTheme, THEMES } from "./left-column-audit.js";
import { reach, showProjects } from "./workspace-menus.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let page: Page;
const pageErrors: string[] = [];
let reviewCount = 0;

/** A new answer after the last review puts a conversation under To review. */
async function answerAgain(name: string, secondsLater: number) {
  const file = path.join(environment.home, ".pi", "sessions", `${name}.jsonl`);
  const last = JSON.parse((await readFile(file, "utf8")).trim().split("\n").at(-1)!) as { id: string };
  const at = Date.now() + secondsLater * 1000;
  const user = { type: "message", id: `${name}-again-u`, parentId: last.id, timestamp: new Date(at - 30_000).toISOString(), message: { role: "user", content: [{ type: "text", text: "Check it once more." }], timestamp: at - 30_000 } };
  const answer = { type: "message", id: `${name}-again-a`, parentId: user.id, timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Checked: it works. Shall I push it?" }], timestamp: at } };
  await appendFile(file, `${JSON.stringify(user)}\n${JSON.stringify(answer)}\n`);
}

const frames = () => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const visible = (testid: string) => page.getByTestId(testid).isVisible();

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-workspace-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1", env: { ...process.env, HOME: environment.home } });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", reducedMotion: "reduce" });
  page.setDefaultTimeout(20_000);
  // This suite exercises the workspace, not Bob's default landing page.
  await page.addInitScript(() => localStorage.setItem("joint-bob-start-view", "last"));
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  // A person who never chose a column starts in Inbox. (launchChrome starts the suite in Projects only when the key
  // is missing, so a value the page does not know stands for "never chose".)
  await page.evaluate((key) => localStorage.setItem(key, "unset"), WORKSPACE_COLUMN_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  // Signing in sets the review baseline (the first read of what waits for review); answers after it wait for review.
  const baseline = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reviews/pending" && response.ok());
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached" });
  await baseline;
  // Start with a fresh listing after editing fixture transcripts, without relying on filesystem watch timing.
  await stopDevNode(server);
  for (const [name, seconds] of [["short-one", 1], ["canvas-picker-readability", 2], ["terraform-state-locking", 3], ["thread-based-agent-builder", 4], ["flow-runner-tool-evaluation", 5]] as const) await answerAgain(name, seconds);
  server = await startDevNode(environment, node);
  await page.reload({ waitUntil: "domcontentloaded" });
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

test("the app is a sidebar of places, a list and the content: Inbox lists Needs you, Running and To review with their counts", async () => {
  await page.getByTestId("workspace-side").waitFor();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), WORKSPACE_COLUMN_KEY), "unset", "nothing was chosen yet");
  // Home is a page of its own; the list of conversations comes with Inbox.
  await page.getByTestId("home-page").waitFor();
  assert.equal(await page.getByTestId("workspace-nav-home-button").getAttribute("aria-pressed"), "true");
  assert.equal(await visible("workspace-nav-home-button"), true);
  assert.equal(await visible("workspace-inbox-button"), true);
  for (const id of ["projects-open-control-center-button", "workspace-nav-home-button", "workspace-projects-button", "workspace-automations-button", "workspace-more-button", "settings-open-button", "workspace-person-button", "workspace-new-button", "workspace-search-rail-button"]) {
    assert.equal(await visible(id), true, `${id} is in the column`);
  }
  assert.deepEqual(
    await page.locator('[data-testid="workspace-places"] .ws-place > .ws-place-label').allInnerTexts(),
    ["Home", "Projects", "Inbox", "Automations", "Control panel", "More"],
  );
  assert.equal(await visible("workspace-groups"), false, "Home has no list beside it");
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
  // The conversations answered again after their last review wait under To review.
  await page.getByTestId("workspace-group-count-review").filter({ hasText: /^[1-9]\d*$/ }).waitFor();
  reviewCount = Number(await page.getByTestId("workspace-group-count-review").innerText());
  assert.ok(reviewCount >= 3, `the answered conversations are counted (${reviewCount})`);
  assert.equal(await page.getByTestId("workspace-group-count-needs-you").innerText(), "0");
  assert.equal(await page.getByTestId("workspace-group-count-running").innerText(), "0");
  assert.ok(await page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').count() >= 1);
  // The project panels wait behind Projects.
  assert.equal(await page.locator("#projectsPanel").isVisible(), false);
  assert.equal(await page.locator("#chatsPanel").isVisible(), false);
  // Bob floats over the page instead of having a place; his pages and Costs open from More, beside the bar.
  assert.equal(await page.getByTestId("projects-open-control-center-button").evaluate((node) => Boolean(node.closest("[data-testid=workspace-places]"))), false);
  await page.getByTestId("workspace-more-button").click();
  const more = page.getByTestId("workspace-more-menu");
  assert.deepEqual(await more.locator(".control-tab:visible").allInnerTexts(), ["Dashboards", "Assistants"]);
  assert.equal(await more.getByTestId("usage-open").isVisible(), true);
  // The menu is placed after it opens, and takes the focus once it is in its place.
  await more.locator(":focus").waitFor();
  const [bar, flyout] = [(await page.getByTestId("workspace-side").boundingBox())!, (await more.boundingBox())!];
  assert.ok(flyout.x >= bar.x + bar.width - 16, "the menu opens beside the bar, not over its rows");
  await page.keyboard.press("Escape");
  // The column never scrolls: it is exactly the window's height.
  const scroll = await page.evaluate(() => ({ document: document.scrollingElement!.scrollHeight, window: innerHeight, groups: [document.querySelector("#workspaceGroups")!.scrollHeight, document.querySelector("#workspaceGroups")!.clientHeight] }));
  assert.ok(scroll.document <= scroll.window, `the page does not scroll (${scroll.document} > ${scroll.window})`);
  const groupsBox = (await page.getByTestId("workspace-groups").boundingBox())!;
  assert.ok(groupsBox.y + groupsBox.height <= scroll.window, "the groups keep to the column, which is the window's height (and scroll in it when the window is short)");
});

test("a group shows the rows that fit and Show all lists every row, one long scroll, in the middle", async () => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await frames();
  const shown = await page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').count();
  // The column shows the first ten of a group, scrolling for them on a short window; Show all has the rest.
  assert.ok(shown === Math.min(10, reviewCount), `the column shows the first ten (${shown} of ${reviewCount})`);
  await page.getByTestId("workspace-show-all-review").click();
  await page.getByTestId("workspace-group-page").waitFor();
  assert.equal(await page.getByTestId("workspace-group-title").innerText(), "To review");
  assert.equal(await page.locator("#chatPanel").isVisible(), false, "the list takes the middle");
  // Every row of the group is there to scroll to (no pager); the list scrolls inside the page when it is longer than it.
  assert.equal(await page.getByTestId("workspace-group-pager").count(), 0, "no pager");
  const rows = await page.getByTestId("workspace-group-page-row").count();
  assert.equal(rows, reviewCount, "every row of the group is drawn (a short list is one chunk)");
  const scrolls = await page.getByTestId("workspace-group-list").evaluate((element) => ({ overflow: getComputedStyle(element).overflowY, over: element.scrollHeight - element.clientHeight }));
  assert.equal(scrolls.overflow, "auto");
  if (scrolls.over > 0) {
    await page.getByTestId("workspace-group-list").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    assert.equal(await page.getByTestId("workspace-group-page-row").last().isVisible(), true, "the last row can be scrolled into view");
  }
  await page.getByTestId("workspace-group-tab-running").click();
  assert.equal(await page.getByTestId("workspace-group-title").innerText(), "Running");
  await page.getByTestId("workspace-group-tab-review").click();
  await page.getByTestId("workspace-group-page-row").first().click();
  await page.getByTestId("workspace-group-page").waitFor({ state: "hidden" });
  await page.locator("#messages .message").first().waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Mark reviewed clears To review without closing or marking the conversation done", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const group = page.getByTestId("workspace-group-review");
  const first = group.getByTestId("workspace-group-row").first();
  const row = group.locator(`[data-key="${await first.getAttribute("data-key")}"]`);
  const title = await row.locator("b").innerText();
  const project = await row.locator(".ws-row-project").innerText();
  await row.click();
  const chatTitle = page.locator("#sessionTitle", { hasText: title });
  await chatTitle.waitFor();
  assert.equal(await page.getByTestId("chat-project-name").innerText(), project);
  assert.equal(await row.isVisible(), true, "opening the conversation does not review it");

  const reviewed = page.getByTestId("chat-mark-reviewed-button");
  const [reviewedBox, doneBox] = await Promise.all([reviewed.boundingBox(), page.getByTestId("chat-done-button").boundingBox()]);
  assert.ok(reviewedBox && doneBox && Math.abs(reviewedBox.y - doneBox.y) < 4 && reviewedBox.x < doneBox.x, "Mark reviewed is right beside Mark done in the header");
  await reviewed.click();
  await row.waitFor({ state: "detached" });
  assert.equal(await chatTitle.isVisible(), true, "review leaves the chat open");
  assert.equal(await page.getByTestId("conversation-feedback-submit").isVisible(), false, "review does not ask how to close the conversation");
  assert.equal(await page.getByTestId("chat-done-button").getAttribute("aria-label"), "Mark done");
  const earlier = page.getByTestId("workspace-group-earlier").getByTestId("workspace-group-row");
  await earlier.filter({ hasText: title }).waitFor();
});

test("the Inbox row menu can mark a conversation reviewed without opening it", async () => {
  const group = page.getByTestId("workspace-group-review");
  const first = group.locator('[data-testid="workspace-group-row"]:not(.sel)').first();
  const row = group.locator(`[data-key="${await first.getAttribute("data-key")}"]`);
  const activeTitle = await page.locator("#sessionTitle").innerText();
  await row.hover();
  await row.getByTestId("inbox-row-menu").click();
  const reviewed = page.getByTestId("inbox-row-mark-reviewed");
  assert.equal(await reviewed.isVisible(), true, "the Inbox offers Mark reviewed");
  const done = page.getByTestId("inbox-row-done");
  const [reviewedBox, doneBox] = await Promise.all([reviewed.boundingBox(), done.boundingBox()]);
  assert.ok(reviewedBox && doneBox && Math.abs(reviewedBox.y - doneBox.y) < 2, "Mark reviewed shares its row with Mark done");
  await reviewed.click();
  await row.waitFor({ state: "detached" });
  assert.equal(await page.locator("#sessionTitle").innerText(), activeTitle);
});

test("the conversation header: title over one quiet line, tools, Listen, Mark done and ⋯ beside them, and the four choices in the message box", async () => {
  const head = page.getByTestId("chat-head-actions");
  for (const id of ["activity-overview-button", "chat-done-button", "chat-activity-toggle", "chat-more-button"]) assert.equal(await head.getByTestId(id).count(), 1, `${id} is in the header`);
  // Middles of each control, in order: title, Mark done, ⋯, then the three choices. (No named helpers inside evaluate: the
  // test runner's compiler would wrap them in a function the page does not have.)
  const middles = await page.evaluate((selectors) => selectors.map((selector) => {
    const box = document.querySelector(selector)!.getBoundingClientRect();
    return Math.round(box.top + box.height / 2);
  }), ["#sessionTitle", "#chatDoneButton", "#chatMoreMenu > summary", "#chatHarnessSelect", "#modelButton", "#chatNodeSelect"]);
  const line = { title: middles[0], done: middles[1], more: middles[2], chips: middles.slice(3) };
  assert.ok(Math.abs(line.title - line.done) <= 14 && Math.abs(line.done - line.more) <= 2, `title, Mark done and ⋯ share a line (${JSON.stringify(line)})`);
  assert.equal(await page.locator("#composer .composer-row > #chatToolbar").count(), 1, "the choices sit in the message box");
  assert.ok(new Set(line.chips).size === 1 && line.chips[0] > await page.locator("#messageInput").evaluate((input) => input.getBoundingClientRect().bottom), "on one line under the words");
  // Agent, model, effort, machine, in that order.
  const order = await page.evaluate(() => ["#chatHarnessSelect", "#modelButton", "#reasoningLevelSelect", "#chatNodeSelect"]
    .map((selector) => document.querySelector(selector)!).filter((element) => element.getClientRects().length).map((element) => element.getBoundingClientRect().left));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the chips read agent, model, effort, machine");
  // Context, time and cost are quiet meta on the title's second line.
  assert.equal(await page.locator("#chatTopbar .chat-title-block > #chatMeta").count(), 1);
  assert.equal(await page.getByTestId("chat-meta").locator("#turnTimer").count(), 1);
  assert.equal(await page.getByTestId("chat-meta").locator("#contextUsage").count(), 1);

  // What opens beside the conversation is one group of icons; every other action is in ⋯.
  for (const id of ["chat-open-terminal-button", "chat-open-browser-button", "chat-files-button", "chat-git-button"]) assert.equal(await page.getByTestId("chat-head-tools").getByTestId(id).isVisible(), true, `${id} is in the header`);
  await page.getByTestId("chat-more-button").click();
  for (const id of ["chat-rename-button", "chat-more-dashboard-button", "chat-automations-button", "chat-session-menu-button", "chat-share-button", "chat-pin-button", "chat-personal-assistant-button"]) {
    assert.equal(await visible(id), true, `${id} is in the ⋯ menu`);
  }
  // Notify and Auto respond are the details column's two switches, so the menu does not repeat them.
  for (const id of ["chat-notify-button", "chat-auto-respond-button"]) assert.equal(await visible(id), false, `${id} is not repeated in the ⋯ menu`);
  assert.equal(await page.locator("#chatMoreMenu #chatInstallButton, #chatMoreMenu [data-testid='chat-install-button']").count(), 1, "Install stays in the menu (shown when the browser offers it)");
  await page.getByTestId("chat-rename-button").click();
  await page.locator("dialog[open]").first().waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#chatMoreMenu[open]").count(), 0, "choosing an action closes the menu");
  // Above the message box: a hint that "/" lists the commands (help, skills, model…), and Resources.
  assert.equal(await visible("chat-help-button"), false);
  assert.match(await page.locator("#commandStrip").evaluate((strip) => getComputedStyle(strip, "::before").content), /Type \/ for commands/);
  assert.equal(await visible("chat-resources-button"), true);
});

test("the title, the worktree, the project and the state stay clear of Listen, Mark reviewed and Mark done at every width", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  if (!(await visible("activity-panel"))) await page.getByTestId("chat-activity-toggle").click();
  for (const width of [1100, 1200, 1280, 1366, 1440, 1512, 1600, 1728]) {
    await page.setViewportSize({ width, height: 900 });
    await frames();
    // The fullest the row gets: a long title, a worktree and a conversation that waits for review, with the details
    // column docked. Set and measured in one step, so a listing refresh cannot put the row back in between.
    const row = await page.evaluate(() => {
      document.querySelector("#sessionTitle")!.textContent = "PR review and merge of the quality gates change";
      const worktree = document.querySelector<HTMLElement>("#conversationWorktreeIndicator")!;
      worktree.hidden = false;
      document.querySelector<HTMLButtonElement>("#chatMarkReviewedButton")!.disabled = false;
      worktree.textContent = "Worktree: pr-review-646";
      const actions = Math.round(document.querySelector("#chatHeadTools")!.getBoundingClientRect().left);
      const ends = ["#sessionTitle", "#conversationWorktreeIndicator", "#chatProjectName", "#connectionStatus"].map((selector) => {
        const element = document.querySelector(selector)!;
        return element.getClientRects().length ? Math.round(element.getBoundingClientRect().right) : 0;
      });
      return { actions, ends, title: Math.round(document.querySelector("#sessionTitle")!.getBoundingClientRect().width), reviewed: document.querySelector("#chatMarkReviewedButton")!.getClientRects().length };
    });
    assert.equal(row.reviewed, 1, "Mark reviewed is in the header");
    assert.ok(row.ends.every((end) => end <= row.actions), `${width}px: nothing in the title row runs under the header's buttons (${JSON.stringify(row)})`);
    assert.ok(row.title >= 80, `${width}px: the title keeps a readable width (${row.title}px)`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
});

async function openDetailsConversation() {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator(".session-card").first().click();
  await page.locator("#messages .message.assistant").first().waitFor();
}

test("the details column: unified Activity monitor, Ask, inline Git with sub-tabs, top-level Story, and Files in ⋯", async () => {
  await openDetailsConversation();
  if (!(await page.locator("#activityPanel").isVisible())) await page.getByTestId("chat-activity-toggle").click();
  for (const id of ["activity-activity-tab", "activity-chat-tab", "details-git-tab", "details-story-tab"]) assert.equal(await visible(id), true, `${id} is a top-level segment`);
  assert.equal(await page.getByTestId("activity-chat-tab").innerText(), "Ask");
  assert.equal(await page.locator("#detailsFilesTab, #detailsTasksTab, #detailsMoreButton").count(), 0, "Files, Tasks and More tabs are gone");

  // Unified Activity monitor holds live metrics, running tasks, steps, switches and summary.
  assert.equal(await visible("activity-monitor-strip"), true, "Activity shows live monitor strip");
  assert.equal(await visible("activity-tasks"), true, "Activity unifies inline background tasks");
  assert.equal(await page.getByTestId("activity-tasks").getByTestId("background-tasks-open").isVisible(), true, "Tasks history trigger lives in unified Activity");
  assert.equal(await visible("activity-summary"), true, "Activity shows the summary");

  // Inline Git hub shows Pipelines, PRs and Changed files on screen with sub-tabs, no separate modal required.
  await page.getByTestId("details-git-tab").click();
  assert.equal(await visible("details-git"), true);
  assert.equal(await visible("activity-body"), false);
  for (const sub of ["details-git-sub-all", "details-git-sub-changes", "details-git-sub-prs", "details-git-sub-pipelines", "details-git-sub-history", "details-git-sub-reviews"]) {
    assert.equal(await visible(sub), true, `${sub} is a Git sub-tab`);
  }
  assert.equal(await visible("details-git-pipelines-card"), true, "Pipelines show on screen by default");
  assert.equal(await visible("details-git-prs-card"), true, "Pull requests show on screen by default");
  assert.equal(await visible("details-git-changes-card"), true, "Changed files show on screen by default");
  await page.getByTestId("chat-git-button").click();
  await page.locator("#gitReviewDialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#gitReviewDialog[open]").waitFor({ state: "detached" });

  // Top-level Story pane opens directly inline.
  await page.getByTestId("details-story-tab").click();
  assert.equal(await visible("details-story"), true);
  assert.equal(await visible("details-story-host"), true);
  assert.equal(await page.getByTestId("details-story").getByTestId("activity-story-button").isVisible(), true);

  // Ask opens directly in the column.
  await page.getByTestId("activity-chat-tab").click();
  assert.equal(await visible("conversation-chat"), true, "Ask side chat opens in the column");
  assert.equal(await visible("details-story"), false);
  await page.getByTestId("activity-activity-tab").click();
  assert.equal(await visible("activity-body"), true);

  // The switches show the conversation's state and work its own controls.
  assert.equal(await visible("details-auto-respond-switch"), true);
  assert.equal(await page.getByTestId("details-notify-switch").getAttribute("aria-checked"), await page.getByTestId("chat-notify-button").getAttribute("aria-pressed"));
  await page.getByTestId("details-auto-respond-switch").click();
  await page.locator("#autoRespondDialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#autoRespondDialog[open]").waitFor({ state: "detached" });
  // Browser, Terminal, Share and Schedule live once, in the ⋯ menu: the column has no row of buttons for them.
  assert.equal(await page.locator("#detailsLinks, #detailsFoot").count(), 0);
  await page.getByTestId("chat-more-button").click();
  await page.getByTestId("chat-automations-button").click();
  await page.getByTestId("automation-editor").waitFor();
  await page.getByTestId("automation-back").click();
  await page.getByTestId("automation-editor").waitFor({ state: "detached" });
  // Automations live on Bob's Automations page: leaving the editor shows that list, and the conversation is opened again.
  await page.locator("body.view-control").waitFor();
  await openDetailsConversation();
  if (!(await page.locator("#activityPanel").isVisible())) await page.getByTestId("chat-activity-toggle").click();
  // It collapses like the activity pane did, and the header brings it back.
  await page.getByTestId("chat-activity-toggle").click();
  await page.locator("#activityPanel").waitFor({ state: "hidden" });
  await page.getByTestId("chat-activity-toggle").click();
  await page.locator("#activityPanel").waitFor();
});

test("the details column is tabs and content only, keyboard arrows walk all four tabs, and every theme draws them readably", async () => {
  await openDetailsConversation();
  if (!(await page.locator("#activityPanel").isVisible())) await page.getByTestId("chat-activity-toggle").click();
  await page.getByTestId("activity-activity-tab").click();
  // The test runner wraps named functions in a helper the page does not have.
  await page.evaluate("window.__name = (value) => value");
  // Under the segments comes the content: no row of buttons, no footer. The two switches sit before Summary.
  const rows = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    return {
      segments: rect("#activityPanel .activity-tabs"), body: rect("#activityBody"), when: rect("#activityWhenStops"), summary: rect("#activitySummary"),
      buttons: document.querySelectorAll("#activityPanel .activity-panel-header button:not([role=tab]):not(.activity-panel-close):not(.activity-mode)").length,
    };
  });
  assert.ok(rows.body.top >= rows.segments.bottom && rows.body.top - rows.segments.bottom <= 16, `the content is right under the segments (${rows.segments.bottom} → ${rows.body.top})`);
  assert.equal(rows.buttons, 0, "no row of buttons sits between the segments and the content");
  assert.ok(rows.when.top < rows.summary.top, "the switches come before the summary");
  assert.equal(await page.locator("#activityWhenStops [role=switch]").count(), 2);

  // Story is a top-level segment visible at both normal and zoomed text sizes; Podcast playback stays in the top header.
  for (const zoom of ["1", "1.3"]) {
    await page.evaluate((value) => document.documentElement.style.setProperty("--ui-zoom-activity", value), zoom);
    await frames();
    if (!(await page.locator("#activityPanel").isVisible())) await page.getByTestId("chat-activity-toggle").click();
    await page.getByTestId("details-story-tab").click();
    assert.equal(await page.getByTestId("details-story-tab").getAttribute("aria-selected"), "true");
    assert.equal(await visible("details-story"), true);
    assert.equal(await visible("activity-overview-button"), true, `Listen stays in top bar at text size ${zoom}`);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty("--ui-zoom-activity"));

  // ArrowLeft and ArrowRight walk all four top-level segments.
  await page.getByTestId("details-story-tab").click();
  await page.getByTestId("details-story-tab").press("ArrowLeft");
  assert.equal(await visible("details-git"), true, "Left from Story opens Git");
  await page.getByTestId("details-git-tab").press("ArrowLeft");
  assert.equal(await visible("conversation-chat"), true, "Left from Git opens Ask");
  await page.getByTestId("activity-chat-tab").press("ArrowLeft");
  assert.equal(await visible("activity-body"), true, "Left from Ask opens Activity");
  await page.getByTestId("details-git-tab").click();

  // Contrast, measured: every label at least 4.5:1 on its own fill, and the knob of a switch at least 3:1 on its track, in
  // every theme.
  const themes: Array<[string, string]> = [["light", ""], ["light", "sepia"], ["dark", ""], ["dark", "midnight"], ["dark", "graphite"]];
  const before = await page.evaluate(() => [document.documentElement.dataset.theme ?? "", document.documentElement.dataset.palette ?? ""]);
  for (const [theme, palette] of themes) {
    await page.evaluate(([name, tone]) => {
      document.documentElement.dataset.theme = name;
      if (tone) document.documentElement.dataset.palette = tone; else delete document.documentElement.dataset.palette;
    }, [theme, palette]);
    // Colours ease from one theme to the next; measure them once they have arrived.
    await page.waitForTimeout(400);
    const weak = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgba = (colour: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = colour; context.fillRect(0, 0, 1, 1); const data = context.getImageData(0, 0, 1, 1).data; return [data[0], data[1], data[2], data[3] / 255]; };
      const over = (top: number[], under: number[]) => [0, 1, 2].map((index) => top[index] * top[3] + under[index] * (1 - top[3])).concat(1);
      const fillOf = (element: Element | null) => {
        const chain: Element[] = [];
        for (let node = element; node; node = node.parentElement) chain.unshift(node);
        return chain.reduce((colour, node) => over(rgba(getComputedStyle(node).backgroundColor), colour), [255, 255, 255, 1]);
      };
      const light = (colour: number[]) => { const part = (value: number) => { const unit = value / 255; return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; }; return 0.2126 * part(colour[0]) + 0.7152 * part(colour[1]) + 0.0722 * part(colour[2]); };
      const ratio = (one: number[], other: number[]) => { const [high, low] = [light(one), light(other)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
      const found: string[] = [];
      const text = (selector: string) => {
        for (const element of document.querySelectorAll<HTMLElement>(selector)) {
          if (!element.getClientRects().length || element.matches(":disabled")) continue;
          const fill = fillOf(element);
          const value = ratio(over(rgba(getComputedStyle(element).color), fill), fill);
          if (value < 4.5) found.push(`${selector} text ${value.toFixed(2)}`);
        }
      };
      // Fills set the controls apart, not outlines: the knob of a switch that is off is what has to show.
      const knob = (selector: string) => {
        for (const element of document.querySelectorAll<HTMLElement>(selector)) {
          const track = fillOf(element);
          const value = ratio(over(rgba(getComputedStyle(element, "::after").backgroundColor), track), track);
          if (value < 3) found.push(`${selector} knob ${value.toFixed(2)}`);
        }
      };
      text("#activityPanel .activity-tabs > button");
      text("#activityPanel .ws-pane-actions > button");
      text("#activityWhenStops .ws-switch-row");
      knob("#activityWhenStops .ws-switch-row[aria-checked=false] .ws-switch");
      return found;
    });
    assert.deepEqual(weak, [], `${palette || theme}: the column's controls are readable`);
  }
  await page.evaluate(([name, tone]) => {
    if (name) document.documentElement.dataset.theme = name; else delete document.documentElement.dataset.theme;
    if (tone) document.documentElement.dataset.palette = tone; else delete document.documentElement.dataset.palette;
  }, before);
  await page.getByTestId("activity-activity-tab").click();
});

const box = (selector: string) => page.locator(selector).evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width) };
});

test("Projects lists the projects, and the chosen project's conversations take the same column", async () => {
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.locator("#projectsPanel").waitFor();
  assert.equal(await page.locator("#chatsPanel").isVisible(), false, "one list at a time");
  const side = await box("#workspaceSide");
  const projects = await box("#projectsPanel");
  const chat = await box("#chatPanel");
  assert.ok(projects.width >= 280 && projects.width <= 348, `the list is ${projects.width}px wide`);
  assert.ok(side.bottom <= projects.top + 1 && projects.right <= side.right + 1 && side.right <= chat.left + 1, "one bar: the list under the places, the conversation beside them");
  for (const id of ["project-list-search-input", "all-project-issues-button", "project-create-button"]) assert.equal(await visible(id), true, `${id} is in the list`);
  await page.locator(".project-card", { hasText: "Internal Assistant" }).click();
  await page.locator("#chatsPanel").waitFor();
  assert.equal(await page.locator("#projectsPanel").isVisible(), false, "the conversations replace the projects");
  const conversations = await box("#chatsPanel");
  assert.equal(conversations.left, projects.left, "in the same column");
  assert.equal(conversations.width, projects.width);
  assert.equal(await page.locator("#chatsPanel #projectName").innerText(), "Internal Assistant", "headed by its project");
  for (const id of ["conversation-list-search-input", "conversation-filters-toggle", "chats-filter-all-button", "show-done-conversations-toggle", "conversations-tab", "notes-tab", "chats-mark-all-reviewed-button", "session-create-button", "session-create-claude-button"]) {
    assert.equal(await visible(id), true, `${id} is in the project's list`);
  }
  // The places are one column of rows with their whole names.
  const places = await page.getByTestId("workspace-places").locator(":scope > .ws-place").evaluateAll((items) => items.map((item) => {
    const label = item.querySelector(".ws-place-label");
    const rect = item.getBoundingClientRect();
    return { left: Math.round(rect.left), top: Math.round(rect.top), cut: label.scrollWidth > label.clientWidth, shown: label.getClientRects().length > 0 };
  }));
  assert.ok(places.every((place) => place.shown && !place.cut), "every place shows its whole name");
  assert.equal(new Set(places.map((place) => place.left)).size, 2, "the places are two to a line");
  assert.equal(new Set(places.map((place) => place.top)).size, Math.ceil(places.length / 2));
  // The list is one long scroll inside its column (no pages); its rows share one height.
  for (const list of ["#sessionList"]) {
    const rows = await page.locator(`${list} .list-row`).evaluateAll((items, selector) => {
      const host = document.querySelector<HTMLElement>(selector);
      const frame = host.getBoundingClientRect();
      const clip = parseFloat((host.style.clipPath.match(/inset\(0(?:px)? 0(?:px)? ([\d.]+)px/) ?? [])[1] ?? "0");
      return items.map((item) => item.getBoundingClientRect()).filter((rect) => rect.height > 0 && rect.bottom > frame.top + 1 && rect.top < frame.bottom - clip - 1)
        .map((rect) => ({ whole: rect.top >= frame.top - 1 && rect.bottom <= frame.bottom - clip + 1, height: Math.round(rect.height), top: Math.round(rect.top - frame.top), room: Math.round(frame.height - clip) }));
    }, list);
    assert.ok(rows.length >= 2, `${list}: several rows fit (${rows.length})`);
    // A title alone, or a title and a second line when there is more to say than who answered and when.
    assert.ok(new Set(rows.map((row) => row.height)).size <= 2 && Math.min(...rows.map((row) => row.height)) <= 44, `${list}: rows are one line or two: ${rows.map((row) => row.height)}`);
    assert.equal(await page.locator(list).evaluate((host) => getComputedStyle(host).overflowY), "auto", `${list} scrolls`);
    assert.equal(await page.getByTestId("session-list-pager").count(), 0, `${list} has no pager`);
  }
  // ⋮ is always in view; the pin comes with the pointer or the keyboard (a pinned row keeps it); a resting row keeps its height.
  const row = page.locator("#sessionList > .list-row").first();
  await page.mouse.move(900, 500);
  await page.getByTestId("chat-message-input").focus();
  const shown = (selector: string) => row.locator(selector).evaluate((button) => getComputedStyle(button).opacity === "1");
  assert.equal(await shown("[data-testid='session-menu-button']"), true, "a resting row shows its ⋮");
  assert.equal(await shown(".pin-button"), false, "a resting row shows no pin");
  const resting = await row.evaluate((item) => item.getBoundingClientRect().height);
  await row.locator(".session-card").hover();
  await page.waitForTimeout(250);
  assert.equal(await shown("[data-testid='session-menu-button']"), true, "⋮ shows under the pointer");
  assert.equal(await shown(".pin-button"), true, "the pin shows under the pointer");
  assert.equal(await row.evaluate((item) => item.getBoundingClientRect().height), resting, "the row keeps its height");
  assert.equal(await row.evaluate((item) => item.querySelector(".session-card > strong").getBoundingClientRect().right <= item.querySelector(".pin-button").getBoundingClientRect().left), true, "the title ends before the pin and ⋮");
  await page.mouse.move(900, 500);
  await row.locator(".session-card").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("pin-button")), true, "Tab reaches the pin from the row");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.testid), "session-menu-button", "and then ⋮");
  await page.getByTestId("chat-message-input").focus();
  // The filters fold behind one button beside the search box, so the list keeps the column; the button counts the
  // filters that are on. The suite starts with them open (launch-chrome.ts); a person starts with them folded.
  const filters = page.getByTestId("conversation-filters-toggle");
  assert.equal(await filters.getAttribute("aria-expanded"), "true");
  const listHeight = () => page.locator("#sessionList").evaluate((list) => list.getBoundingClientRect().height);
  const open = await listHeight();
  await page.getByTestId("show-done-conversations-toggle").check();
  await filters.click();
  assert.equal(await filters.getAttribute("aria-expanded"), "false");
  for (const id of ["chats-filter-all-button", "show-done-conversations-toggle", "chats-mark-all-reviewed-button"]) {
    assert.equal(await visible(id), false, `${id} folds away`);
  }
  assert.equal(await visible("conversation-list-search-input"), true, "the search box stays");
  assert.ok(await listHeight() >= open + 60, "the list takes the room the filters had");
  assert.equal(await page.getByTestId("conversation-filters-count").textContent(), "1", "a filter that is on shows on the folded button");
  assert.equal(await page.evaluate(() => localStorage.getItem("joint-bob-conversation-filters-shown")), "0", "the choice is kept");
  await filters.click();
  await page.getByTestId("show-done-conversations-toggle").uncheck();
  assert.equal(await page.getByTestId("conversation-filters-count").isVisible(), false);
  await page.getByTestId("notes-tab").click();
  await page.getByTestId("quick-notes-section").waitFor();
  await page.getByTestId("conversations-tab").click();
  // Back shows the projects again. The recent projects take the list's place on Home, one click away.
  await page.getByTestId("chats-back-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await page.locator(".project-card", { hasText: "Joint Bob" }).click();
  await page.locator("#projectName", { hasText: "Joint Bob" }).waitFor();
  const recent = page.getByTestId("workspace-recent-project");
  assert.equal(await recent.first().isVisible(), false, "one list at a time");
  await page.getByTestId("workspace-nav-home-button").click();
  await recent.filter({ hasText: "Joint Bob" }).waitFor();
  const group = page.locator(".bar-project", { hasText: "Internal Assistant" });
  if (await group.getByTestId("bar-project-all").count() === 0) await group.getByTestId("workspace-recent-project").click();
  await group.getByTestId("bar-project-all").click();
  await page.locator("#projectName", { hasText: "Internal Assistant" }).waitFor();
  await page.locator("#sessionList .session-card", { hasText: "Thread-Based Agent Builder" }).waitFor();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), WORKSPACE_COLUMN_KEY), "projects", "the column remembers the choice");

  // The bar and its list fold together to the rail; the place opens them again.
  await page.getByTestId("workspace-sidebar-toggle").click();
  assert.ok((await box("#workspaceSide")).width < 80, "the bar folds to the rail");
  assert.equal(await visible("conversation-list-search-input"), false, "with its list");
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  assert.ok((await box("#workspaceSide")).width > 240, "a place with a list opens the bar");
  await page.locator(".project-card", { hasText: "Internal Assistant" }).click();
  await page.getByTestId("conversation-list-search-input").waitFor();
  const [bar, list, middle] = [await box("#workspaceSide"), await box("#chatsPanel"), await page.locator("main:visible, #homePage:visible").first().boundingBox()];
  assert.ok(list.top >= bar.bottom && list.right <= bar.right + 1, "the list is under the places, in the same bar");
  assert.ok(middle!.x <= bar.right + 24, "nothing stands between the bar and the content");

  // Inbox brings its groups back into the same column.
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
  assert.equal(await page.locator("#chatsPanel").isVisible(), false, "one list at a time");
});

test("every project and conversation row has its ⋯ in view without hover, apart from the pin, and the open menu keeps off the pin", async () => {
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await showProjects(page);
  for (const [list, row] of [["#projectList", ".list-row"], ["#sessionList", ".list-row-main"]] as const) {
    if (list === "#sessionList") await page.locator(".project-card", { hasText: "Internal Assistant" }).click();
    await page.locator(`${list} ${row}`).first().waitFor();
    const geometry = await page.locator(`${list} ${row}`).first().evaluate((element) => {
      const more = element.querySelector<HTMLElement>(".row-menu-button")!, pin = element.querySelector<HTMLElement>(".pin-button")!;
      const rowBox = element.getBoundingClientRect(), moreBox = more.getBoundingClientRect(), pinBox = pin.getBoundingClientRect();
      return { opacity: Number(getComputedStyle(more).opacity), more: moreBox.toJSON(), pin: pinBox.toJSON(), rowRight: rowBox.right, height: rowBox.height };
    });
    assert.equal(geometry.opacity, 1, `${list}: ⋯ shows without hover`);
    assert.ok(geometry.more.right <= geometry.rowRight + 1, `${list}: ⋯ is inside the row`);
    assert.ok(geometry.pin.right <= geometry.more.left + 1 || geometry.pin.left >= geometry.more.right - 1, `${list}: the pin has its own slot beside ⋯ (${JSON.stringify([geometry.pin, geometry.more])})`);
    // Pointing at the row changes neither its height nor where ⋯ is.
    await page.locator(`${list} ${row}`).first().hover();
    const hovered = await page.locator(`${list} ${row}`).first().evaluate((element) => ({ height: element.getBoundingClientRect().height, more: element.querySelector(".row-menu-button")!.getBoundingClientRect().left }));
    assert.equal(hovered.height, geometry.height, `${list}: the row keeps its height on hover`);
    assert.equal(hovered.more, geometry.more.left, `${list}: ⋯ does not move on hover`);
    // The open menu is under, over or beside ⋯, never over the pin.
    await page.locator(`${list} ${row}`).first().locator(".row-menu-button").click();
    const menu = await page.locator("#rowMenu").boundingBox();
    const pin = await page.locator(`${list} ${row}`).first().locator(".pin-button").boundingBox();
    assert.ok(menu && pin, "the menu and the pin are there");
    const meets = menu.x < pin.x + pin.width && menu.x + menu.width > pin.x && menu.y < pin.y + pin.height && menu.y + menu.height > pin.y;
    assert.equal(meets, false, `${list}: the open menu does not cover the pin`);
    assert.ok(menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= 1440 && menu.y + menu.height <= 900, `${list}: the menu stays in the window`);
    await page.keyboard.press("Escape");
    await page.locator("#rowMenu").waitFor({ state: "hidden" });
  }
});

test("New › Conversation… offers the project picker", async () => {
  await page.getByTestId("workspace-new-button").click();
  await page.getByTestId("workspace-new-conversation").click();
  await page.getByTestId("new-session-name-dialog").waitFor();
  assert.equal(await visible("new-session-project-select"), true, "Conversation… (any project) offers the project picker");
  await page.getByTestId("new-session-name-cancel-button").click();
});

test("New offers each signed-in agent with no project open, and asks for the project", async () => {
  // A machine that just joined its twins has projects and nothing open yet.
  const opened = await page.evaluate(async () => {
    const { state } = await import("/app/state.js");
    const before = state.activeProjectId;
    state.activeProjectId = null;
    return before;
  });
  try {
    await page.getByTestId("workspace-new-button").click();
    const pi = page.getByTestId("workspace-new-pi");
    assert.equal(await pi.isEnabled(), true, "the agent is not greyed out for want of a project");
    assert.match(await pi.innerText(), /Any project/);
    await pi.click();
    await page.getByTestId("new-session-name-dialog").waitFor();
    assert.equal(await visible("new-session-project-select"), true, "the dialog asks which project");
    assert.equal(await page.getByTestId("new-session-harness-select").inputValue(), "pi");
    await page.getByTestId("new-session-name-cancel-button").click();
  } finally {
    await page.evaluate(async (id) => { (await import("/app/state.js")).state.activeProjectId = id; }, opened);
  }
});

test("New, ⋯ and the places reach every action the old panels had", async () => {
  await page.getByTestId("workspace-new-button").click();
  for (const id of ["workspace-new-conversation", "workspace-new-note", "workspace-new-project", "workspace-new-pi", "workspace-new-claude"]) assert.equal(await visible(id), true, `${id} is in New`);
  await page.getByTestId("workspace-new-project").click();
  await page.locator("#projectDialog[open], dialog[open]").first().waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("workspace-more-button").click();
  for (const id of ["pending-reviews-open-button", "recent-sessions-open-button", "running-conversations-open-button", "projects-open-notes-button", "workspace-issues-button", "projects-open-assistants-button"]) assert.equal(await visible(id), true, `${id} is in ⋯`);
  await page.getByTestId("recent-sessions-open-button").click();
  await page.getByTestId("recent-sessions-dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("recent-sessions-dialog").waitFor({ state: "hidden" });

  await page.getByTestId("workspace-automations-button").click();
  await page.locator("#controlCenterPanel").waitFor();
  assert.equal(await page.locator('[data-testid="control-center-tabs"] [aria-selected="true"]').innerText(), "Automations");
  assert.equal(await page.getByTestId("workspace-automations-button").getAttribute("class").then((value) => value?.includes("on")), true);
  // Bob's page shares the shell (the left column stays beside it) and keeps its exit rule: Esc twice leaves.
  assert.equal(await visible("workspace-side"), true, "the column stays beside Bob's page");
  await page.locator("body").press("Escape");
  await page.getByTestId("control-exit-prompt").waitFor();
  await page.locator("body").press("Escape");
  await page.waitForFunction(() => !document.body.classList.contains("view-control"));
  assert.equal(await visible("workspace-side"), true, "leaving Bob's page brings the column back");
  await openControlCenter(page);
  await page.waitForFunction(() => document.body.classList.contains("view-control"));
  assert.equal(await visible("workspace-side"), true, "the column stays when Bob's button opens his page");
  await page.locator("body").press("Escape");
  await page.getByTestId("control-exit-prompt").waitFor();
  await page.locator("body").press("Escape");
  await page.waitForFunction(() => !document.body.classList.contains("view-control"));

  await (await reach(page, "usage-open")).click();
  await page.locator("#usageDialog[open]").waitFor();
  await page.getByTestId("usage-close").click();
  // Settings is the gear at the end of the person's row, beside the palette: an icon with a name for readers, no row of its own.
  const foot = await page.evaluate(() => {
    // No named helper in here: the test loader wraps one in a call the page does not have.
    const [footBox, palette, gearBox] = ["#workspaceFoot", "#workspacePersonButton > svg", "#settingsButton"].map((selector) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect);
    const gear = document.querySelector<HTMLElement>("#settingsButton")!;
    const label = [...gear.childNodes].filter((node) => !(node as HTMLElement).classList?.contains("shortcut-hint")).map((node) => node.textContent ?? "").join("").trim();
    return { foot: footBox, palette, gear: gearBox, text: label, label: gear.getAttribute("aria-label"), title: gear.title, hint: gear.dataset.shortcutHint };
  });
  assert.equal(foot.text, "", "the gear carries no visible label");
  assert.deepEqual([foot.label, foot.title, foot.hint], ["Settings", "Settings", "settings"]);
  assert.deepEqual([foot.gear.width, foot.gear.height], [foot.palette.width, foot.palette.height], "the gear is the palette's size");
  assert.ok(foot.gear.left >= foot.palette.right && foot.gear.left - foot.palette.right <= 8, "the gear sits right after the palette");
  assert.ok(Math.abs((foot.gear.top + foot.gear.bottom) / 2 - (foot.palette.top + foot.palette.bottom) / 2) <= 1, "on the same line");
  assert.ok(foot.foot.height <= 60, `the foot is one row, got ${foot.foot.height}px`);
  await page.getByTestId("settings-open-button").click();
  await page.getByTestId("settings-dialog").waitFor();
  await page.getByTestId("settings-cancel-button").click();
  // The person: name, machine and theme; it opens the theme picker.
  assert.match(await page.getByTestId("workspace-person-detail").innerText(), /theme$/);
  await page.getByTestId("workspace-person-button").click();
  await page.getByTestId("appearance-dialog").waitFor();
  await page.getByTestId("appearance-theme-sepia").click();
  assert.match(await page.getByTestId("workspace-person-detail").innerText(), /Sepia theme/);
  await page.getByTestId("appearance-reset-button").click();
  await page.getByTestId("appearance-close-button").click();
});

test("a place is a page of its own: Automations gives way to Inbox and comes back", async () => {
  const heading = page.getByRole("heading", { name: "Automations", exact: true });
  await page.getByTestId("workspace-automations-button").click();
  await heading.waitFor();
  assert.equal(await visible("workspace-groups"), false, "the Inbox list is not beside another place");

  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
  assert.equal(await heading.isVisible(), false, "nothing of Automations is left above the Inbox");

  await page.getByTestId("workspace-automations-button").click();
  await heading.waitFor();
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
});

test("the search icon opens the workspace search, and it can hand the words to Bob", async () => {
  await page.getByTestId("workspace-search-rail-button").click();
  await page.getByTestId("spotlight-input").pressSequentially("terra");
  await page.getByTestId("spotlight-dialog").waitFor();
  assert.equal(await page.getByTestId("spotlight-input").inputValue(), "terra");
  await page.getByTestId("spotlight-option").filter({ hasText: "Terraform state locking" }).first().waitFor();
  const bob = page.getByTestId("spotlight-option").filter({ hasText: "Ask Bob" });
  await bob.click();
  await page.waitForFunction(() => document.body.classList.contains("bob-floating"));
  assert.equal(await page.getByTestId("control-chat-input").inputValue(), "terra");
  await page.getByTestId("control-chat-fold").click();
  await page.getByTestId("workspace-inbox-button").click();
});

test("[ folds the column to a rail of icons and back", async () => {
  // The groups are Inbox's: the places before this test may have left Projects open.
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
  await page.keyboard.press("Control+Alt+BracketLeft");
  await page.waitForFunction(() => document.body.classList.contains("projects-collapsed"));
  await frames();
  const width = await page.getByTestId("workspace-side").evaluate((side) => side.getBoundingClientRect().width);
  assert.ok(width < 80, `the rail is narrow (${width}px)`);
  assert.equal(await visible("projects-open-control-center-button"), true, "Bob stays reachable");
  await page.getByTestId("workspace-sidebar-toggle").click();
  await page.getByTestId("workspace-groups").waitFor();
});

test("between 701 and 1023 px the details push the conversation and the bar folds; the phone keeps its own layout", async () => {
  // Inbox brings its list back.
  await page.getByTestId("workspace-inbox-button").click();
  // Choosing another project closed the conversation, so the middle is Home: a row of the column opens one again.
  await page.waitForTimeout(200);
  if (await page.getByTestId("home-page").isVisible()) await page.getByTestId("workspace-group-row").first().click();
  await page.locator("#chatPanel").waitFor();
  await page.setViewportSize({ width: 820, height: 800 });
  await frames();
  assert.equal(await visible("workspace-side"), true);
  assert.equal(await page.locator(".mobile-nav").isVisible(), false);
  if (!(await page.locator("#activityPanel").isVisible())) await page.getByTestId("chat-activity-toggle").click();
  for (const width of [1200, 1024, 820, 701]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(200);
    const [thread, composer, details] = [await box("#messages"), await box(".composer"), await box("#activityPanel")];
    assert.ok(details.left >= thread.right && details.left >= composer.right, `${width}px: the details push the conversation, they never cover it (${thread.right}, ${composer.right} → ${details.left})`);
    assert.ok(thread.width >= 320, `${width}px: the conversation stays readable (${thread.width}px)`);
  }
  assert.equal(await page.locator("body.ws-auto-rail").count(), 1, "the bar gives them its room");
  // Opening the bar again on a window without the room closes the details instead of covering anything.
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-groups").waitFor();
  assert.equal(await page.locator("#activityPanel").isVisible(), false, "the details give way to the list");
  const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `nothing runs off the side (${overflow}px)`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.body.classList.contains("focus-ui"));
  assert.equal(await visible("workspace-side"), false, "the phone has no left column");
  // The controls the desktop moved are back where the phone's menus look for them.
  assert.equal(await page.locator(".chat-toolbar-actions #backgroundTasksButton").count(), 1);
  assert.equal(await page.locator(".chat-more-actions #chatFilesButton").count(), 1);
  assert.equal(await page.locator(".chat-more-actions #chatDoneButton").count(), 1);
  assert.equal(await page.locator(".chat-actions #abortButton").count(), 1);
  assert.equal(await page.locator(".activity-tabs #activityChatTab").count(), 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => !document.body.classList.contains("focus-ui"));
  assert.equal(await page.getByTestId("chat-head-actions").locator("#chatDoneButton").count(), 1, "and move back on the desktop");
});

test("the left bar never clips and stays whole at every width while there is room, every place reachable, the conversation keeps its room", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await frames();
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await showProjects(page);
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator("#sessionList .list-row").first().waitFor();
  for (const width of [1440, 1380, 1200, 1100, 1054, 1000, 900, 800, 701]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(250);
    await frames();
    const state = await page.evaluate(() => {
      const side = document.querySelector<HTMLElement>('[data-testid="workspace-side"]')!;
      const box = side.getBoundingClientRect();
      const roots = [side, document.querySelector<HTMLElement>('[data-testid="workspace-foot"]')!];
      const crossing: string[] = [];
      for (const root of roots) {
        for (const element of root.querySelectorAll<HTMLElement>("*")) {
          const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
          if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") continue;
          if (rect.right > box.right + 1 || rect.left < -1) crossing.push(`${element.tagName}.${String(element.className).slice(0, 24)} ${Math.round(rect.left)}–${Math.round(rect.right)}`);
        }
      }
      const places = [...document.querySelectorAll<HTMLElement>('[data-testid="workspace-places"] > .ws-place')].map((place) => {
        const rect = place.getBoundingClientRect();
        return { name: place.getAttribute("aria-label") || place.getAttribute("title") || place.textContent?.trim(), whole: rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= box.right + 1 };
      });
      const rail = document.body.classList.contains("ws-auto-rail") || document.body.classList.contains("projects-collapsed");
      return { right: Math.round(box.right), rail, crossing, places, chat: Math.round(document.querySelector("#chatPanel")!.getBoundingClientRect().width), searchIcon: getComputedStyle(document.querySelector("#workspaceSearchRailButton")!).display !== "none" };
    });
    assert.deepEqual(state.crossing, [], `${width}px: nothing crosses the column's right edge`);
    // Inbox, Projects, Automations and Costs: Bob left the places to head the conversation list.
    assert.ok(state.places.length >= 4 && state.places.every((place) => place.whole), `${width}px: every place is whole and in view: ${JSON.stringify(state.places)}`);
    if (width >= 800) assert.equal(state.rail, false, `${width}px: one bar fits beside the conversation`);
    assert.ok(state.chat >= 420, `${width}px: the conversation keeps its room (${state.chat})`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await frames();
  await page.getByTestId("workspace-sidebar-toggle").click();
  await page.waitForFunction(() => document.body.classList.contains("projects-collapsed"));
  // The rail's search opens the workspace search.
  await page.getByTestId("workspace-search-rail-button").click();
  await page.getByTestId("spotlight-dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("workspace-sidebar-toggle").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await frames();
});

test("the left columns hold their width at every window width and in every theme: no pager, chips that wrap, workspace labels, Inbox-like project rows", async () => {
  // Five workspaces with projects (some coloured, some pinned) and sixty-four conversations in the open project.
  const session = await signIn(environment, node);
  const colours = ["green", "blue", "violet", "magenta", "amber", "red", "teal", "orange"];
  const made: string[] = [];
  let next = 0;
  for (const label of ["Work", "Side Projects", "Research Lab With A Long Workspace Name", "Archive"]) {
    const saved = await api<{ workspace: { id: string } }>(node, session, "PUT", "/workspaces", { label });
    assert.equal(saved.status, 200, `${label} is saved`);
    for (let index = 0; index < 4; index++) {
      const colour = index % 3 === 2 ? undefined : colours[next++ % colours.length];
      const created = await api<{ project: { id: string } }>(node, session, "POST", "/projects", { name: `${label.split(" ")[0]} project ${index} with a rather long name`, type: saved.body.workspace.id, ...(colour ? { color: colour } : {}) });
      assert.equal(created.status, 201, "the project is made");
      made.push(created.body.project.id);
    }
  }
  for (const id of made.filter((_, index) => index % 4 === 0)) await api(node, session, "PUT", "/pins", { kind: "project", projectId: id, pinned: true });
  const open = projectNamed(node, "Internal Assistant");
  for (let index = 0; index < 64; index++) {
    const id = `layout-seed-${index}`, at = Date.parse("2026-10-01T09:00:00Z") + index * 3_600_000;
    const rows = [
      { type: "session", version: 3, id, timestamp: new Date(at).toISOString(), cwd: open.path },
      { type: "session_info", name: `Seeded conversation ${index} about a fairly long subject line`, timestamp: new Date(at).toISOString() },
      { type: "message", id: `${id}-0`, parentId: null, timestamp: new Date(at + 60_000).toISOString(), message: { role: "user", content: [{ type: "text", text: `Question ${index}` }], timestamp: at + 60_000 } },
      { type: "message", id: `${id}-1`, parentId: `${id}-0`, timestamp: new Date(at + 120_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: `Answer ${index}.` }], timestamp: at + 120_000 } },
    ];
    await writeFile(path.join(environment.home, ".pi", "sessions", `${id}.jsonl`), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  }
  await page.evaluate(() => { localStorage.setItem("joint-bob-workspace-column", "projects"); localStorage.setItem("joint-bob-conversation-filters-shown", "1"); localStorage.setItem("joint-bob-project-filters-open", "1"); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload({ waitUntil: "domcontentloaded" });
  // The project that was open is open again, with its conversations in the column.
  await page.locator("#sessionList .list-row").nth(20).waitFor();
  await page.evaluate("window.__name = (value) => value");
  assert.ok(await page.locator("#projectList .project-group").count() >= 5, "several workspaces");
  assert.ok(await page.locator("#projectList .list-row[data-color]").count() >= 8, "several coloured projects");

  // Filters on, and a three-digit count in every chip: the chips wrap, nothing leaves its column or scrolls sideways.
  await page.getByTestId("show-done-conversations-toggle").check();
  await page.locator("#chatFilters [data-filter-count]").evaluateAll((counts) => counts.forEach((count) => { count.textContent = "999"; }));
  for (const width of [701, 800, 1000, 1100, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300);
    // A window with no room for both folded the bar; it opens on its button.
    if (await page.locator("body.ws-auto-rail").count()) await page.getByTestId("workspace-sidebar-toggle").click();
    assert.deepEqual(await auditFit(page), [], `${width} px: every row, chip and bar stays inside its column`);
    assert.deepEqual(await pagerLeftovers(page), [], `${width} px: no pager`);
    const chips = await page.locator("#chatFilters button").evaluateAll((buttons) => buttons.map((button) => { const rect = button.getBoundingClientRect(); return { height: Math.round(rect.height), right: rect.right }; }));
    assert.ok(chips.every((chip) => chip.height >= 28), `${width} px: the chips are at least 28 px high`);
    const row = await page.locator("#conversationListPane > .conversation-search-row").evaluate((element) => {
      const frame = document.querySelector("#chatsPanel")!.getBoundingClientRect(), toggle = element.querySelector("#conversationFiltersToggle, [data-testid=conversation-filters-toggle]")!.getBoundingClientRect(), badge = element.querySelector("[data-testid=conversation-filters-count]")!.getBoundingClientRect();
      return { toggleRight: toggle.right <= frame.right, badgeRight: badge.width === 0 || badge.right <= frame.right };
    });
    assert.deepEqual(row, { toggleRight: true, badgeRight: true }, `${width} px: the filters button and its badge stay in the search row`);
  }
  // Folded, the button counts the filters that are on; its badge overhangs the button's corner and stays in the column.
  await page.setViewportSize({ width: 701, height: 900 });
  await page.waitForTimeout(300);
  if (await page.locator("body.ws-auto-rail").count()) await page.getByTestId("workspace-sidebar-toggle").click();
  await page.getByTestId("conversation-filters-toggle").click();
  await page.getByTestId("conversation-filters-count").waitFor();
  assert.deepEqual(await auditFit(page), [], "701 px, filters folded: the badge stays in the column");
  await page.getByTestId("conversation-filters-toggle").click();
  await page.setViewportSize({ width: 1440, height: 900 });

  // Each workspace is headed like the Inbox's groups: a quiet 12.5 px label, its count in plain text
  // and a chevron with a hit area of 20 px, set off from the one above by space.
  await showProjects(page);
  assert.deepEqual(await auditFit(page), [], "the projects stay inside the same column");
  const bars = await page.locator("#projectList .project-group").evaluateAll((groups) => groups.map((group, index) => {
    const bar = group.querySelector<HTMLElement>(":scope > summary")!, label = bar.querySelector<HTMLElement>("span")!, count = bar.querySelector<HTMLElement>(".project-group-count")!;
    const style = getComputedStyle(bar), chevron = getComputedStyle(bar, "::before"), dot = getComputedStyle(label, "::before"), column = getComputedStyle(document.querySelector("#projectsPanel")!);
    const previous = group.previousElementSibling ? getComputedStyle(group).marginTop : "0px";
    return {
      fill: style.backgroundColor, page: getComputedStyle(document.body).backgroundColor, size: style.fontSize, weight: Number(getComputedStyle(label).fontWeight), width: bar.getBoundingClientRect().width, listWidth: group.getBoundingClientRect().width,
      pill: count.getBoundingClientRect().height >= 18 && getComputedStyle(count).borderTopLeftRadius !== "0px", chevron: [parseFloat(chevron.width), parseFloat(chevron.height)], dot: dot.content, hue: group.getAttribute("data-color"), previous, index, panel: column.backgroundColor,
    };
  }));
  for (const bar of bars) {
    assert.notEqual(bar.fill, "rgba(0, 0, 0, 0)", "the label covers the rows scrolling under it");
    assert.equal(bar.size, "12.5px");
    assert.ok(bar.weight >= 600, `the name is semibold (${bar.weight})`);
    assert.ok(Math.abs(bar.width - bar.listWidth) <= 1, "the label is as wide as the list");
    assert.equal(bar.pill, false, "the count is plain text, as in the Inbox");
    assert.ok(bar.chevron[0] >= 20 && bar.chevron[1] >= 20, `the chevron has a 20 px hit area (${bar.chevron})`);
    assert.equal(bar.dot, "none", "colour is left to the projects under it");
    if (bar.index > 0) assert.equal(bar.previous, "10px", "space, not a line, sets one workspace off from the one above");
  }
  assert.equal(new Set(bars.map((bar) => bar.hue)).size, bars.length, "each workspace has its own colour");
  // A group folds on its bar; the bar is a button to the keyboard (a native summary).
  const first = page.locator("#projectList .project-group").first();
  await first.locator("> summary").click();
  assert.equal(await first.evaluate((group) => (group as HTMLDetailsElement).open), false);
  await first.locator("> summary").click();
  assert.equal(await first.evaluate((group) => (group as HTMLDetailsElement).open), true);

  // Rows are plain like the Inbox's; a project's colour is the dot before its name. The open row and the pointer have
  // states of their own.
  const rows = await page.locator("#projectList .list-row").evaluateAll((items) => items.slice(0, 40).map((item) => {
    const style = getComputedStyle(item), dot = getComputedStyle(item, "::before");
    return { coloured: item.hasAttribute("data-color"), fill: style.backgroundColor, dot: dot.content !== "none" ? parseFloat(dot.width) : 0, dotColour: dot.backgroundColor, active: item.classList.contains("active") };
  }));
  const plain = rows.filter((row) => !row.coloured && !row.active), coloured = rows.filter((row) => row.coloured && !row.active);
  assert.ok(plain.length > 2 && coloured.length > 2);
  assert.ok([...plain, ...coloured].every((row) => row.fill === "rgba(0, 0, 0, 0)" && row.dot === 8), "every row is plain with a dot before its name");
  assert.ok(coloured.every((row) => row.dotColour !== plain[0].dotColour), "a coloured project's dot is in its colour");
  const colouredRow = page.locator("#projectList .list-row[data-color]:not(.active)").first();
  const resting = await colouredRow.evaluate((item) => getComputedStyle(item).backgroundColor);
  await colouredRow.hover();
  const hovered = await colouredRow.evaluate((item) => getComputedStyle(item).backgroundColor);
  assert.notEqual(hovered, resting, "the pointer lightens the row");
  await page.mouse.move(700, 450);
  await colouredRow.locator(".project-card").click();
  await page.getByTestId("chats-back-button").waitFor();
  await showProjects(page);
  await page.locator("#projectList .list-row[data-color].active").waitFor();
  await page.mouse.move(700, 450);
  await page.waitForTimeout(250);
  const selected = await page.locator("#projectList .list-row[data-color].active").evaluate((item) => ({ fill: getComputedStyle(item).backgroundColor, shadow: getComputedStyle(item).boxShadow }));
  assert.notEqual(selected.fill, resting, "the open row is lifted off the column");
  assert.notEqual(selected.fill, hovered, "and is not the pointer's state");

  // Contrast, measured, in every theme: every piece of text in the three columns reads at least 4.5:1.
  for (const place of ["projects", "inbox"]) {
    if (place === "inbox") { await page.getByTestId("workspace-inbox-button").click(); await page.getByTestId("workspace-groups").waitFor(); }
    for (const [name, theme, palette] of THEMES) {
      await setTheme(page, theme, palette);
      assert.deepEqual(await auditContrast(page), [], `${name} (${place}): the left columns' text is readable`);
    }
  }
  await setTheme(page, "", "");
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  await showProjects(page);
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().click();
  await page.locator("#sessionList .list-row").first().waitFor();

  // The phone's conversation list: the chips and the search row stay on the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.body.classList.contains("focus-ui"));
  await page.waitForTimeout(300);
  assert.deepEqual(await pagerLeftovers(page), [], "the phone has no pager either");
  const phone = await page.evaluate(() => {
    const out: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>("#chatFilters, #chatFilters button, #conversationListPane .conversation-search-row, #conversationListPane .conversation-search-row > *")) {
      const rect = element.getBoundingClientRect();
      if (rect.width && (rect.right > innerWidth + 0.5 || rect.left < -0.5)) out.push(`${element.id || element.className} ${Math.round(rect.left)}–${Math.round(rect.right)}`);
    }
    return { out, overflow: document.scrollingElement!.scrollWidth - innerWidth };
  });
  assert.deepEqual(phone.out, [], "the phone's chips and search row stay on the screen");
  assert.ok(phone.overflow <= 0, "and the page does not scroll sideways");
  // The phone's list of projects: its groups and rows are as wide as the screen, not wider.
  await page.locator("button:visible", { hasText: /^Projects$/ }).first().click();
  await page.locator("#projectList .project-group .list-row").first().waitFor({ state: "visible" });
  const projects = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>("#projectList")!;
    return { sideways: list.scrollWidth - list.clientWidth, right: Math.max(...[...list.querySelectorAll<HTMLElement>(".project-group, .project-group-summary, .list-row, .row-menu-button")].map((element) => element.getBoundingClientRect().right)), width: innerWidth };
  });
  assert.ok(projects.sideways <= 0, `the phone's project list does not scroll sideways (${projects.sideways}px)`);
  assert.ok(projects.right <= projects.width, `its rows end inside the screen (${projects.right} > ${projects.width})`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => !document.body.classList.contains("focus-ui"));
});

test("the workspace raised no page errors", () => {
  assert.deepEqual(pageErrors, []);
});
