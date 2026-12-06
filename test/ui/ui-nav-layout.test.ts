// The desktop navigation layouts (public/app/nav-layout.js): the app asks until one is chosen, each keeps the places,
// projects and conversations reachable, and the search finds places and actions by typing.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { type Browser, type Page } from "playwright-core";
import { launchChrome, NAV_LAYOUT_KEY } from "./launch-chrome.js";
import { projectNamed, seedDevEnvironment, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "../dev-nodes.js";

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: ChildProcess;
let browser: Browser;
let page: Page;
const pageErrors: string[] = [];
const shots = process.env.NAV_SHOTS;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-ui-nav-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  server = await startDevNode(environment, node);
  browser = await launchChrome({ headless: process.env.HEADED !== "1", env: { ...process.env, HOME: environment.home } });
  page = await browser.newPage({ viewport: { width: 1600, height: 960 }, serviceWorkers: "block", reducedMotion: "reduce" });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator("#loginDialog[open]").waitFor({ state: "detached" });
  // launchChrome chooses classic wherever nothing is chosen; a value the page does not know stands for "never chose".
  await page.evaluate((key) => localStorage.setItem(key, "unset"), NAV_LAYOUT_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
}, { timeout: 120_000 });

after(async () => {
  if (browser) await browser.close();
  if (server) await stopDevNode(server);
  if (root) await rm(root, { recursive: true, force: true });
});

const bodyHas = (name: string) => page.evaluate((value) => document.body.classList.contains(value), name);
const shot = async (name: string) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

async function choose(id: string) {
  await page.keyboard.press("Control+KeyK");
  await page.getByTestId("spotlight-input").fill("change layout");
  await page.getByTestId("spotlight-option").filter({ hasText: "Change layout" }).first().click();
  await page.getByTestId(`settings-nav-layout-${id}`).click();
  await page.keyboard.press("Escape");
  await page.locator("#settingsDialog[open]").waitFor({ state: "detached" }).catch(() => {});
  await page.evaluate(() => (document.querySelector("#settingsDialog") as HTMLDialogElement | null)?.close());
}

async function openProject() {
  await page.keyboard.press("Control+KeyK");
  await page.getByTestId("spotlight-input").fill("Joint Bob");
  await page.getByTestId("spotlight-option").and(page.locator('[data-kind="project"]')).filter({ hasText: "Joint Bob" }).first().click();
  await page.locator("#sessionList .session-card").first().waitFor();
}

test("the app asks for a layout until one is chosen, then remembers it", async () => {
  await page.getByTestId("nav-chooser").waitFor();
  for (const id of ["top", "command", "dock", "tree", "classic"]) assert.equal(await page.getByTestId(`nav-chooser-${id}`).isVisible(), true, id);
  await shot("chooser");
  await page.getByTestId("nav-chooser-later").click();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), NAV_LAYOUT_KEY), "unset", "putting it off chooses nothing");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("nav-chooser-top").click();
  await page.getByTestId("nav-bar").waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("nav-bar").waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await page.getByTestId("nav-chooser").isVisible(), false);
});

test("top bar: sections and their menus, with the column's places gone", async () => {
  await page.getByTestId("nav-projects").click();
  await openProject();
  assert.equal(await page.getByTestId("workspace-projects-button").isVisible(), false);
  assert.equal(await page.locator("#projectsPanel").isVisible(), true);
  await shot("top");
  await page.getByTestId("nav-dashboards").click();
  await page.getByTestId("nav-menu-my-dashboard").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("nav-agents").click();
  await page.getByTestId("nav-menu-bob").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("nav-inbox").click();
  await page.waitForFunction(() => document.body.classList.contains("ws-column-inbox"));
  assert.equal(await page.locator("#workspaceGroups").isVisible(), true);
  await shot("top-inbox");
  await page.getByTestId("nav-account").click();
  await page.getByTestId("nav-menu-settings").click();
  await page.locator("#settingsDialog[open]").waitFor();
  await page.evaluate(() => (document.querySelector("#settingsDialog") as HTMLDialogElement).close());
  await page.getByTestId("nav-projects").click();
});

test("command bar: only the conversations beside the conversation", async () => {
  await choose("command");
  await openProject();
  assert.equal(await page.locator("#projectsPanel").isVisible(), false);
  assert.equal(await page.locator("#chatsPanel").isVisible(), true);
  const box = await page.locator("#chatsPanel").boundingBox();
  assert.ok(box && box.x < 20, "the conversations are the first column");
  await shot("command");
  await page.getByTestId("nav-search").click();
  await page.getByTestId("spotlight-tile").filter({ hasText: "Automations" }).waitFor();
  await shot("command-search");
  await page.keyboard.press("Escape");
});

test("bottom dock: the places sit under the projects", async () => {
  await choose("dock");
  const projects = await page.locator("#projectsPanel").boundingBox();
  const dock = await page.getByTestId("nav-dock").boundingBox();
  assert.ok(projects && dock && dock.y >= projects.y + projects.height - 1);
  assert.ok(projects.height > 700, `the projects have the column's height (${projects.height})`);
  assert.equal(await page.locator('[data-testid="nav-dock"] [data-testid="inbox-system"]').count(), 1, "the system messages stay in sight");
  const create = await page.locator("#workspaceNewButton").boundingBox();
  const search = await page.getByTestId("nav-search").boundingBox();
  assert.ok(create && search && Math.abs(create.y - search.y) < 12, "the head is one line");
  await shot("dock");
  await page.getByTestId("nav-more").click();
  await page.getByTestId("nav-menu-automations").waitFor();
  assert.deepEqual(await page.locator(".nav-menu-heading").allTextContents(), ["Teams", ""], "teams are set apart from the pages");
  // Every entry has a picture of its own, not the stand-in dots.
  const dotted = await page.locator('#navMenu button').evaluateAll((buttons) => buttons.filter((button) => button.querySelector("path")?.getAttribute("d") === "M5 12h.01M12 12h.01M19 12h.01").map((button) => button.textContent));
  assert.deepEqual(dotted, []);
  await shot("dock-more");
  await page.keyboard.press("Escape");
});

test("tree: the conversations are inside the open project and survive the list being drawn again", async () => {
  await choose("tree");
  await openProject();
  assert.equal(await page.locator("#projectList #chatsPanel").count(), 1);
  assert.equal(await page.locator("#chatsPanel").isVisible(), true);
  const search = page.getByTestId("conversation-list-search-input");
  await search.fill("canvas");
  await search.focus();
  // Typing in the project search draws the project list anew.
  await page.evaluate(async () => {
    const path = "/app/project-list.js";
    (await import(path)).renderProjects();
  });
  assert.equal(await page.locator("#projectList #chatsPanel").count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "conversation-list-search-input");
  await search.fill("");
  await shot("tree");
  await page.locator("#projectList .project-card").filter({ hasText: "Infra Scripts" }).click();
  await page.locator("#sessionList .session-card").filter({ hasText: "Terraform" }).waitFor();
  assert.equal(await page.locator("#projectList .project-card.active").locator("xpath=ancestor::div[contains(@class,'list-row')][1]/following-sibling::*[1][@id='chatsPanel']").count(), 1);
});

// The menus are children of the column the layouts empty; a rule that hid them there left both buttons doing nothing.
for (const id of ["top", "command", "dock", "tree"]) test(`${id}: New and More open their menus`, async () => {
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [NAV_LAYOUT_KEY, id]);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(`body.nav-${id}`).waitFor();
  await page.getByTestId("nav-brand").locator(".ws-version").filter({ hasText: /^v\d+\.\d+\.\d+/ }).waitFor();
  for (const name of ["new", "more"]) {
    await page.getByTestId(`workspace-${name}-button`).click();
    const menu = page.getByTestId(`workspace-${name}-menu`);
    await menu.waitFor({ state: "visible" });
    const box = await menu.boundingBox();
    assert.ok(box && box.width > 100 && box.height > 40, `the ${name} menu is drawn in ${id}`);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }
});

test("classic puts everything back where it was", async () => {
  await choose("classic");
  assert.equal(await bodyHas("nav-fixed"), false);
  assert.equal(await page.getByTestId("nav-bar").count(), 0);
  assert.equal(await page.getByTestId("nav-dock").count(), 0);
  assert.equal(await page.locator(".shell > #chatsPanel").count(), 1);
  assert.equal(await page.locator(".ws-brand > #workspaceNewButton").count(), 1);
  assert.equal(await page.locator(".ws-brand > #workspaceMoreButton").count(), 1);
  assert.equal(await page.getByTestId("workspace-projects-button").isVisible(), true);
});

test("Ctrl+K finds actions by typing", async () => {
  await page.keyboard.press("Control+KeyK");
  await page.getByTestId("spotlight-input").fill("new project");
  await page.getByTestId("spotlight-option").and(page.locator('[data-kind="action"]')).filter({ hasText: "New project" }).first().click();
  await page.locator("dialog[open]").first().waitFor();
  await page.keyboard.press("Escape");
  assert.ok(projectNamed(node, "Joint Bob"));
});

test("the phone keeps its own interface whatever was chosen", async () => {
  await choose("tree");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => !document.body.classList.contains("nav-fixed"));
  assert.equal(await page.locator(".shell > #chatsPanel").count(), 1);
  await shot("phone");
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.waitForFunction(() => document.body.classList.contains("nav-tree"));
  assert.deepEqual(pageErrors, []);
});
