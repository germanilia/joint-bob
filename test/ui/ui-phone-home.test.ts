// The phone (Paper · Editorial, phase 5): Home with the greeting and the three groups, the tabs Inbox · Automations · Projects ·
// Settings, the New button, a conversation's chips and its details sheet. Every action the old phone menu and its Tools
// submenu offered must still be reachable. Spec: "Layout › Phone" in docs/superpowers/specs/2026-11-10-ui-redo-paper-design.md.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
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
const pageErrors: string[] = [];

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
const view = () => page.evaluate(() => ["projects", "sessions", "chat", "board", "control"].find((name) => document.body.classList.contains(`view-${name}`)));

/** Controls under 44 px, text under 13 px and sideways scrolling on the visible screen. */
// A string, so the test's compiler adds no helpers the page does not have.
async function phoneProblems(): Promise<string[]> {
  return page.evaluate(`(() => {
    const out = [];
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) return null;
      const hit = document.elementFromPoint(Math.min(innerWidth - 1, r.x + r.width / 2), r.y + r.height / 2);
      return hit && (el.contains(hit) || hit.contains(el)) ? r : null;
    };
    for (const el of document.querySelectorAll("button, a, select, input:not([type=hidden]), textarea, [role=button], [role=switch]")) {
      if (el.closest(".sr-only, #messages")) continue;
      const r = shown(el);
      if (r && (r.height < 43.5 || r.width < 43.5)) out.push("target " + (el.id || el.dataset.testid || el.className) + " " + Math.round(r.width) + "x" + Math.round(r.height));
    }
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest("#messages, .sr-only, svg, .app-boot") || ![...el.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim())) continue;
      if (shown(el) && parseFloat(getComputedStyle(el).fontSize) < 13) out.push("text " + getComputedStyle(el).fontSize + " " + el.textContent.trim().slice(0, 20));
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push("sideways " + document.documentElement.scrollWidth);
    return out;
  })()`);
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-phone-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce" });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  // A person who never chose starts on Home (launchChrome starts the suite in Projects only when the key is missing).
  await page.evaluate((key) => localStorage.setItem(key, "unset"), WORKSPACE_COLUMN_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#loginDialog[open]").waitFor({ timeout: 30_000 });
  const baseline = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reviews/pending" && response.ok());
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached" });
  await baseline;
  for (const [name, seconds] of [["short-one", 1], ["canvas-picker-readability", 2], ["terraform-state-locking", 3]] as const) await answerAgain(name, seconds);
  await page.reload({ waitUntil: "domcontentloaded" });
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

test("Home greets by the time of day, counts what waits and shows the three groups over the tabs", async () => {
  await page.getByTestId("phone-home").waitFor();
  // The name joins the greeting once the account has loaded.
  await page.getByTestId("phone-greeting").filter({ hasText: /^Good (morning|afternoon|evening), / }).waitFor();
  await page.getByTestId("workspace-group-count-review").filter({ hasText: /^[1-9]\d*$/ }).waitFor();
  const review = await page.getByTestId("workspace-group-count-review").innerText();
  assert.match(await page.getByTestId("phone-counts").innerText(), new RegExp(`^\\d+ needs? you · \\d+ running · ${review} to review$`));
  assert.ok(await page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').count() >= 1);
  // Earlier lists every other conversation too.
  await page.getByTestId("workspace-group-count-earlier").filter({ hasText: /^[1-9]\d*$/ }).waitFor();
  assert.equal(await page.locator("#projectsPanel").isVisible(), false, "the project list waits behind Projects");
  assert.equal(await page.getByTestId("phone-tab-inbox").getAttribute("aria-current"), "page");
  for (const id of ["phone-tab-inbox", "phone-tab-automations", "phone-tab-projects", "phone-tab-settings", "phone-new-button", "phone-search-input", "focus-controls-button"]) {
    assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is on Home`);
  }
  // Every conversation of a group is listed in one scroll (up to the first chunk of 40), with no Show all.
  assert.equal(await page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').count(), Math.min(Number(review), 40), "every To review conversation is listed");
  assert.equal(await page.locator('[data-testid^="workspace-show-all-"]').count(), 0, "Home has no Show all");
  assert.deepEqual(await phoneProblems(), []);
});

test("a group's heading folds it away on a tap, and the Automations tab opens the automations", async () => {
  const rows = page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]');
  await rows.first().waitFor();
  const toggle = page.getByTestId("workspace-group-toggle-review");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.ok((await toggle.boundingBox())!.height >= 43.5, "the heading is a 44 px target");
  await toggle.tap();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').length === 0);
  assert.equal(await page.getByTestId("workspace-group-toggle-review").getAttribute("aria-expanded"), "false");
  assert.ok(await page.getByTestId("workspace-group-count-review").isVisible(), "a folded group still says how many it holds");
  await page.getByTestId("workspace-group-toggle-review").tap();
  await rows.first().waitFor();
  await page.getByTestId("phone-mode-automations").tap();
  await page.getByTestId("control-phone-view-title").filter({ hasText: "Automations" }).waitFor();
  await page.getByTestId("phone-tab-inbox").tap();
  await page.getByTestId("phone-home").waitFor();
});

test("the phone bottom bar opens Automations and marks its tab active", async () => {
  await page.getByTestId("phone-tab-automations").tap();
  await page.getByTestId("control-phone-view-title").filter({ hasText: "Automations" }).waitFor();
  assert.equal(await page.getByTestId("phone-tab-automations").getAttribute("aria-current"), "page");
  const tab = (await page.getByTestId("phone-tab-automations").boundingBox())!;
  assert.ok(tab.width >= 44 && tab.x + tab.width <= 390, "the new tab fits and remains tappable");
  await page.getByTestId("phone-tab-inbox").tap();
  await page.getByTestId("phone-home").waitFor();
});

test("filters that hide what needs you are named on Home, and Show all clears them", async () => {
  const hiddenProject = { id: "p-hidden", name: "Other project" };
  const card = (id: string, projectId: string, projectName: string) => ({
    projectId, projectName, conversationId: id, sessionId: id, path: `/${id}`, title: `Conversation ${id}`, column: "needs-you", agentId: "claude", agentLabel: "Claude", agentModel: null,
    executionNodeId: null, updatedAt: new Date().toISOString(), turnRunning: false, backgroundRunning: false, summary: null, autoRespondActive: false, startedBy: "you", pendingReviews: [], autoRespondStop: null,
  });
  const board = { projects: [{ id: "p-shown", name: "Shown project" }, hiddenProject], cards: [card("one", "p-shown", "Shown project"), card("two", hiddenProject.id, hiddenProject.name), card("three", hiddenProject.id, hiddenProject.name)] };
  const pattern = "**/api/control-center/board*";
  await page.route(pattern, (route) => route.fulfill({ json: board }));
  try {
    await page.evaluate(() => localStorage.setItem("joint-bob-inbox-projects", JSON.stringify(["p-shown"])));
    await page.reload({ waitUntil: "domcontentloaded" });
    // Home opens on the board kept from before the reload; the note counts this board once it has been read.
    await page.waitForFunction(() => /hide 2 conversations/.test(document.querySelector('[data-testid="workspace-filter-note"]')?.textContent ?? ""));
    assert.match(await page.getByTestId("inboxHome-filter").innerText(), /Filter · 1/);
    await page.getByTestId("workspace-filter-note-show-all").tap();
    await page.getByTestId("workspace-filter-note").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => localStorage.getItem("joint-bob-inbox-projects")), "[]");
  } finally {
    await page.unroute(pattern);
    await page.reload({ waitUntil: "domcontentloaded" });
  }
});

test("New offers the desktop's New menu, and search opens the workspace search", async () => {
  await page.getByTestId("phone-new-button").tap();
  await page.getByTestId("workspace-new-menu").waitFor();
  for (const id of ["workspace-new-conversation", "workspace-new-note", "workspace-new-project"]) assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is offered`);
  const sheet = await page.getByTestId("workspace-new-menu").boundingBox();
  assert.ok(sheet && Math.round(sheet.y + sheet.height) === 844 && sheet.width === 390, `New rises as a sheet: ${JSON.stringify(sheet)}`);
  await page.keyboard.press("Escape");
  await page.getByTestId("workspace-new-menu").waitFor({ state: "hidden" });
  await page.getByTestId("phone-search-input").tap();
  await page.locator("#spotlightDialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#spotlightDialog[open]").waitFor({ state: "detached" });
});

test("the Automations tab opens automations and Bob remains in the phone menu", async () => {
  await page.getByTestId("phone-home").waitFor();
  assert.equal(await page.getByTestId("phone-tab-bob").count(), 0, "Bob is not a bottom tab");
  await page.getByTestId("focus-controls-button").tap();
  await page.getByTestId("focus-control-center").tap();
  await page.getByTestId("control-chat-input").waitFor({ state: "visible" });
  await page.getByTestId("phone-tab-inbox").tap();
  await page.getByTestId("phone-home").waitFor();
  await page.getByTestId("phone-tab-automations").tap();
  await page.getByTestId("automations-list").waitFor();
  assert.equal(await page.getByTestId("phone-tab-automations").getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("control-phone-view-title").textContent(), "Automations");
  await page.getByTestId("control-phone-view-back").tap();
  await page.getByTestId("automations-list").waitFor({ state: "hidden" });
  await page.getByTestId("control-chat-input").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("phone-tab-automations").getAttribute("aria-current"), null);
  await page.getByTestId("phone-tab-inbox").tap();
  await page.getByTestId("phone-home").waitFor();
});

test("a conversation opened on Home goes back to Home, and its details sheet holds every action", async () => {
  // Every view the page passes through is recorded: a project's own list must never flash by on the way.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seenViews: string[] }).seenViews = seen;
    new MutationObserver(() => {
      const current = ["projects", "sessions", "chat", "control"].find((name) => document.body.classList.contains(`view-${name}`)) ?? "";
      if (seen.at(-1) !== current) seen.push(current);
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  });
  await page.locator('[data-testid="workspace-group-review"] [data-testid="workspace-group-row"]').first().tap();
  await page.locator("body.view-chat").waitFor();
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("#messageInput")!.disabled);
  assert.equal(await page.getByTestId("phone-tabs").isVisible(), true, "a conversation keeps the tabs");
  for (const id of ["phone-chip-harness", "phone-chip-model", "phone-chip-node"]) assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is under the title`);
  await page.getByTestId("phone-chip-harness").tap();
  // A tap acts once the double-tap window has passed, so wait for the list.
  await page.getByTestId("phone-chip-harness-option").first().waitFor();
  assert.ok(await page.getByTestId("phone-chip-harness-option").count() >= 1, "the agent chip lists the agents");
  await page.keyboard.press("Escape");
  await page.getByTestId("focus-controls-button").tap();
  await page.locator("#focusControls").waitFor();
  for (const id of ["focus-activity", "focus-files", "focus-git", "focus-tasks", "focus-harness", "focus-model", "focus-effort", "focus-node", "focus-auto-respond", "focus-notify", "focus-mark-reviewed", "focus-mark-done", "focus-add-secret",
    "focus-tool-chat-open-terminal-button", "focus-tool-chat-open-browser-button", "focus-tool-chat-rename-button", "focus-tool-chat-share-button", "focus-tool-chat-automations-button", "focus-tool-chat-more-dashboard-button", "focus-tool-chat-session-menu-button",
    "focus-new-conversation", "focus-new-note", "focus-recents", "focus-running", "focus-reviews", "focus-projects", "focus-conversations", "focus-control-center", "focus-usage-open", "focus-control-panel", "focus-settings"]) {
    assert.equal(await page.getByTestId(id).count(), 1, `${id} is in the details sheet`);
  }
  assert.equal(await page.getByTestId("focus-notify").getAttribute("role"), "switch");
  assert.equal(await page.getByTestId("focus-mark-done").isVisible(), true, "Mark done stays in sight at the foot of the sheet");
  // Mark reviewed and Mark done split one row.
  const [reviewedBox, doneBox] = await Promise.all([page.getByTestId("focus-mark-reviewed").boundingBox(), page.getByTestId("focus-mark-done").boundingBox()]);
  assert.ok(reviewedBox && doneBox && Math.abs(reviewedBox.y - doneBox.y) < 2 && reviewedBox.x + reviewedBox.width <= doneBox.x + 1, "Mark reviewed sits beside Mark done");
  await page.getByTestId("focus-close").tap();
  await page.locator("#focusControls").waitFor({ state: "hidden" });
  assert.deepEqual(await phoneProblems(), []);
  await page.getByTestId("chat-back-button").tap();
  await page.getByTestId("phone-home").waitFor();
  assert.equal(await view(), "projects");
  assert.ok(!(await page.evaluate(() => (window as unknown as { seenViews: string[] }).seenViews)).includes("sessions"), "the project's conversation list never showed");
});

test("the menu reaches Bob, and the tabs reach Projects and Settings", async () => {
  await page.getByTestId("focus-controls-button").tap();
  await page.getByTestId("focus-control-center").tap();
  await page.locator("body.view-control").waitFor();
  assert.equal(await page.getByTestId("control-chat").isVisible(), true, "Bob's chat fills the page");
  await page.getByTestId("phone-tab-projects").tap();
  await page.locator("body.view-projects .project-card").first().waitFor();
  assert.equal(await page.getByTestId("phone-home").isVisible(), false);
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().tap();
  await page.locator("body.view-sessions #sessionList .session-card").first().waitFor();
  assert.equal(await page.getByTestId("phone-tab-projects").getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("notes-tab").isVisible(), true, "a project keeps its Notes");
  await page.getByTestId("phone-tab-settings").tap();
  await page.locator("#settingsDialog[open]").waitFor();
  await page.waitForFunction(() => document.querySelector("#phoneTabs")!.parentElement!.id === "settingsDialog");
  assert.equal(await page.getByTestId("phone-tab-settings").isVisible(), true, "the section list carries the tabs");
  await page.getByTestId("settings-tab-account").tap();
  await page.locator('#settingsForm[data-mobile-view="panel"]').waitFor();
  assert.equal(await page.getByTestId("phone-tabs").isVisible(), true, "a Settings section also shows the tabs");
  await page.getByTestId("settings-back-button").tap();
  await page.getByTestId("phone-tab-inbox").tap();
  await page.locator("#settingsDialog[open]").waitFor({ state: "detached" });
  await page.getByTestId("phone-home").waitFor();
  assert.deepEqual(pageErrors, []);
});

test("desktop keeps its workspace: no phone tabs, Home or chips", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await frames();
  for (const id of ["phone-tabs", "phone-home", "phone-new-button", "phone-chips"]) assert.equal(await page.getByTestId(id).isVisible(), false, `${id} is phone-only`);
  assert.equal(await page.getByTestId("workspace-side").isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
});

test("Home loads as the shape of its list and shows the system messages above the filters", async () => {
  await page.route("**/api/control-center/system", (route) => route.fulfill({ json: { messages: [
    { id: "guardian", severity: "warn", title: "Guardian is off", short: "Production steps are not checked", where: "Settings → Guardian", why: "An agent can deploy without asking.", steps: ["Open Settings → Guardian."], action: { label: "Open Guardian settings", open: "settings-guardian" } },
  ] } }));
  // The board answers late: until then Home shows the shape of what is coming.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/control-center/board*", async (route) => { await held; await route.continue(); });
  // A first visit: nothing kept from an earlier one (board-snapshot.js).
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith("jb.board-snapshot.v1:")) localStorage.removeItem(key); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("workspace-loading").waitFor();
  assert.equal(await page.getByTestId("phone-counts").evaluate((node) => node.classList.contains("loading")), true);
  assert.equal(await page.getByTestId("inboxHome-tools").isVisible(), false, "no filters over an empty list");
  assert.equal(await page.locator('[data-testid^="workspace-group-count-"]').count(), 0, "no headings with … under them");
  release();
  await page.getByTestId("workspace-group-count-review").waitFor();
  await page.getByTestId("workspace-loading").waitFor({ state: "detached" });
  await page.getByTestId("inboxHome-tools").waitFor();
  await page.unroute("**/api/control-center/board*");
  // Opened again while the board answers late, Home shows the board it read last instead of the shape.
  let releaseAgain = () => {};
  const heldAgain = new Promise<void>((resolve) => { releaseAgain = resolve; });
  await page.route("**/api/control-center/board*", async (route) => { await heldAgain; await route.continue(); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("workspace-group-count-review").waitFor();
  assert.equal(await page.getByTestId("workspace-loading").count(), 0, "no loading shape over a kept board");
  releaseAgain();
  await page.unroute("**/api/control-center/board*");

  // The system messages are one line between the search and the filters; it opens what to fix.
  const line = page.getByTestId("inbox-system-line");
  await line.waitFor();
  const search = (await page.getByTestId("phone-search-input").boundingBox())!;
  const tools = (await page.getByTestId("inboxHome-tools").boundingBox())!;
  const box = (await line.boundingBox())!;
  assert.ok(box.y >= search.y + search.height && box.y + box.height <= tools.y + 1, "between the search and the filters");
  await line.tap();
  const dialog = page.getByTestId("inbox-system-dialog");
  await dialog.waitFor();
  const frame = (await dialog.boundingBox())!;
  assert.ok(frame.x >= 0 && frame.x + frame.width <= 390, "the dialog fits the phone");
  await page.getByTestId("inbox-system-close").tap();
  assert.deepEqual(await phoneProblems(), []);
  await page.unroute("**/api/control-center/system");
});
