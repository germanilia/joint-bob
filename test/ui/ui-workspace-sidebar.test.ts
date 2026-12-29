import assert from "node:assert/strict";
import { openControlCenter } from "./open-control-center.js";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("the desktop sidebar resizes, collapses, and restores its width", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.addInitScript(() => localStorage.setItem("jointBobAppearance", JSON.stringify({ theme: "dracula" })));
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  const inbox = page.getByTestId("workspace-inbox-button");
  await inbox.click();
  assert.equal(await page.locator("html").getAttribute("data-palette"), "dracula");

  const side = page.getByTestId("workspace-side");
  const toggle = page.getByTestId("workspace-sidebar-toggle");
  const resize = page.getByTestId("workspace-sidebar-resize");
  const width = async () => Math.round((await side.boundingBox())!.width);
  const start = await width();
  assert.ok(await toggle.isVisible(), "the toggle is available in Inbox");
  assert.ok(await resize.isVisible(), "the expanded sidebar has a resize separator");
  const gripStyle = () => resize.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return { height: style.height, color: style.backgroundColor };
  });
  const idleGrip = await gripStyle();
  const grip = (await resize.boundingBox())!;
  assert.ok(parseFloat(idleGrip.height) < grip.height, "the visible grip is shorter than the separator");
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  const hoverGrip = await gripStyle();
  assert.equal(hoverGrip.height, idleGrip.height, "hover keeps the grip compact");
  assert.notEqual(hoverGrip.color, idleGrip.color, "hover still indicates that the grip is interactive");
  await page.mouse.down();
  await page.mouse.move(x + 100, y, { steps: 5 });
  assert.equal(await width(), start + 100, "the sidebar follows the pointer before release");
  assert.equal((await gripStyle()).height, idleGrip.height, "dragging keeps the grip compact");
  await page.mouse.up();
  await page.mouse.move(0, 0);
  assert.equal((await gripStyle()).height, idleGrip.height, "the grip stays compact after dragging");

  await page.keyboard.press("Tab");
  await resize.focus();
  assert.ok(await resize.evaluate((element) => element.matches(":focus-visible")));
  assert.equal((await gripStyle()).height, idleGrip.height, "keyboard focus keeps the grip compact");
  assert.equal(await resize.evaluate((element) => getComputedStyle(element).outlineStyle), "none");
  assert.notEqual((await gripStyle()).color, idleGrip.color, "keyboard focus highlights the grip");

  await inbox.focus();
  const keyboardOutline = () => inbox.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, color: style.outlineColor };
  });
  const outline = await keyboardOutline();
  assert.equal(outline.style, "solid", "buttons keep a visible keyboard focus ring");
  await page.evaluate(() => document.documentElement.style.setProperty("--accent", "red"));
  assert.deepEqual(await keyboardOutline(), outline, "button focus rings are independent of the theme accent");
  await page.evaluate(() => document.documentElement.style.removeProperty("--accent"));

  await resize.press("ArrowRight");
  const saved = await width();
  assert.ok(saved > start + 100, "keyboard resizing also moves the separator");

  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.ok(await width() < 80, "collapse leaves an icon rail");
  assert.ok(await inbox.isVisible(), "navigation stays available in the rail");
  assert.ok(await page.evaluate(() => {
    const toggle = document.querySelector('[data-testid="workspace-sidebar-toggle"]')!.getBoundingClientRect();
    const mark = document.querySelector('[data-testid="workspace-home-button"]')!.getBoundingClientRect();
    return toggle.bottom <= mark.top;
  }), "the rail leads with the expand button, above the mark");
  assert.ok(await resize.isHidden(), "the rail cannot be resized until expanded");
  await toggle.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.equal(await width(), saved);

  await page.reload({ waitUntil: "domcontentloaded" });
  await inbox.click();
  assert.equal(await width(), saved, "the width survives reload");
  await page.setViewportSize({ width: 900, height: 844 });
  assert.ok(await width() < saved, "a narrower window limits the sidebar width");
  await page.setViewportSize({ width: 1740, height: 900 });
  assert.equal(await width(), saved, "widening the window restores the preferred size");
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  assert.ok(await toggle.isVisible(), "Projects uses the same sidebar toggle");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await toggle.isHidden());
  assert.ok(await resize.isHidden());
});

test("the bar holds one list at a time, and Projects remembers its fold", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();

  const home = page.getByTestId("workspace-nav-home-button");
  const projectsPlace = page.getByTestId("workspace-projects-button");
  const projects = page.getByTestId("projects-section-toggle");
  const projectList = page.locator("#projectList");
  const projectSearch = page.getByTestId("project-list-search-input");
  const newProject = page.getByTestId("project-create-button");

  await home.click();
  await page.getByTestId("home-page").waitFor();
  await page.getByTestId("workspace-recent-project").first().waitFor();

  await projectsPlace.click();
  await page.getByTestId("workspace-recent-all").click();
  await projectList.getByText("Joint Bob", { exact: true }).waitFor();
  assert.ok(await page.getByTestId("workspace-recent-project").first().isHidden(), "one list at a time");
  assert.equal(await projects.getAttribute("aria-expanded"), "true");
  await projects.press("Enter");
  assert.equal(await projects.getAttribute("aria-expanded"), "false");
  assert.ok(await projectList.isHidden());
  assert.ok(await projectSearch.isHidden());
  assert.ok(await newProject.isHidden());
  assert.equal(await page.getByTestId("workspace-sidebar-toggle").getAttribute("aria-expanded"), "true");

  await page.reload({ waitUntil: "domcontentloaded" });
  await projectsPlace.click();
  await page.getByTestId("workspace-recent-all").click();
  assert.equal(await projects.getAttribute("aria-expanded"), "false");
  assert.ok(await projectList.isHidden());
  await projects.click();
  await projectList.getByText("Joint Bob", { exact: true }).waitFor();
  assert.ok(await newProject.isVisible());

  await page.reload({ waitUntil: "domcontentloaded" });
  await projectsPlace.click();
  await page.getByTestId("workspace-recent-all").click();
  assert.equal(await projects.getAttribute("aria-expanded"), "true");
});

test("the collapsed sidebar on Bob's page is an icon rail with nothing spilling out", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await openControlCenter(page);
  await page.waitForFunction(() => document.body.classList.contains("bob-desk") && Boolean(document.querySelector(".ws-more-places > #controlTabs .control-tab")));

  await page.getByTestId("workspace-sidebar-toggle").click();
  const spills = await page.evaluate(() => {
    const side = document.getElementById("workspaceSide")!.getBoundingClientRect();
    const items = [...document.querySelectorAll("#workspaceSide :is(.ws-place, .control-tab, .ws-bob-mark, .control-icon-badge, .control-tab-badge)")];
    return items.flatMap((item) => {
      const box = item.getBoundingClientRect();
      if (!box.width || !box.height) return [];
      const outside = box.left < side.left || box.right > side.right;
      const text = item.matches(".control-tab") && [...item.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent!.trim()) && getComputedStyle(item).fontSize !== "0px";
      return outside || text ? [`${item.className} ${Math.round(box.left)}-${Math.round(box.right)} in ${Math.round(side.left)}-${Math.round(side.right)}`] : [];
    });
  });
  if (process.env.SIDEBAR_SHOT) await page.screenshot({ path: process.env.SIDEBAR_SHOT });
  assert.deepEqual(spills, [], "every rail item is an icon inside the rail");
});

test("New creates empty workspaces and shows them in the Projects sidebar", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.route("**/api/harnesses", (route) => route.fulfill({ json: { harnesses: [
    { id: "pi", label: "Pi", newSessionPath: "/new", runtimeConfigured: true, ready: true },
    { id: "codex", label: "OpenAI Codex", newSessionPath: "/codex/new", runtimeConfigured: true, ready: true },
  ] } }));
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();

  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  const sidebar = page.locator("#projectList");
  await sidebar.getByText("Joint Bob", { exact: true }).waitFor();
  const iconColor = (selector: string) => page.locator(selector).evaluate((icon) => getComputedStyle(icon).fill);
  const toolbarPi = await iconColor("#newSessionHarnesses .pi");
  assert.equal(await iconColor("#newSessionHarnesses .codex"), toolbarPi);

  for (const [newButton, label] of [
    ["workspace-new-button", "Desktop workspace"],
    ["phone-new-button", "Phone workspace"],
  ]) {
    if (newButton === "phone-new-button") await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId(newButton).click();
    const menuPi = await iconColor("#workspaceNewHarnesses .pi");
    assert.equal(await iconColor("#workspaceNewHarnesses .codex"), menuPi);
    await page.getByRole("menuitem", { name: "Workspace", exact: true }).click({ timeout: 5_000 });
    const dialog = page.getByRole("dialog", { name: "New workspace", exact: true });
    await dialog.getByLabel("Workspace name").fill(label);
    if (newButton === "workspace-new-button") await dialog.getByLabel("Workspace name").press("Enter");
    else await dialog.getByRole("button", { name: "Create workspace", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    if (newButton === "phone-new-button") await page.getByTestId("phone-tab-projects").click();
    const emptyWorkspaces = sidebar.getByTestId("empty-workspaces");
    const name = emptyWorkspaces.getByText(label, { exact: true });
    await emptyWorkspaces.waitFor();
    assert.equal(await emptyWorkspaces.getAttribute("open"), null, "empty workspaces start collapsed");
    await emptyWorkspaces.locator("summary").press("Enter");
    await name.waitFor();
    assert.equal(await sidebar.getByTestId("project-group").filter({ hasText: label }).count(), 0);
    await emptyWorkspaces.locator("summary").press("Enter");
    await name.waitFor({ state: "hidden" });
  }

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("phone-tab-projects").click();
  const emptyWorkspaces = sidebar.getByTestId("empty-workspaces");
  await emptyWorkspaces.locator("summary").press("Enter");
  await emptyWorkspaces.getByText("Desktop workspace", { exact: true }).waitFor();
  await emptyWorkspaces.getByText("Phone workspace", { exact: true }).waitFor();
});

test("the left bar's Recents opens any project's conversation in one click and stays", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  const place = page.getByTestId("workspace-projects-button"), rows = page.getByTestId("sidebar-recent");
  const project = (name: string) => page.locator(".bar-project", { has: page.getByTestId("workspace-recent-project").filter({ hasText: name }) });
  const unfold = async (name: string) => {
    const row = project(name).getByTestId("workspace-recent-project");
    if (await row.getAttribute("aria-expanded") === "false") await row.click();
  };
  await place.click();
  await page.getByTestId("workspace-recent").waitFor();
  assert.equal(await rows.count(), 0, "nothing was opened yet");

  // Two projects are unfolded beside each other: a conversation of either is one click.
  for (const [index, name] of ["Internal Assistant", "Joint Bob"].entries()) {
    await unfold(name);
    const conversation = project(name).getByTestId("bar-project-conversation").first();
    await conversation.click();
    await page.waitForFunction((wanted) => document.querySelector("#chatPanel .chat-project-name")?.textContent?.includes(wanted), name);
    await rows.nth(index).waitFor();
    assert.equal(await place.getAttribute("aria-pressed"), "true", "the bar keeps its list");
    assert.equal(await project("Internal Assistant").getByTestId("bar-project-conversation").first().isVisible(), true);
  }
  const shown = await rows.allTextContents();
  assert.deepEqual([/Joint Bob$/.test(shown[0]), /Internal Assistant$/.test(shown[1])], [true, true], shown.join(" | "));
  await rows.nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll("#sidebarRecentsList .sidebar-recent")[1]?.classList.contains("on"));
  assert.deepEqual(await rows.allTextContents(), shown, "opening a listed conversation moves no row");

  // From another page too, and the way to everything a project has.
  await page.getByTestId("workspace-automations-button").click();
  await page.locator("body.view-control").waitFor();
  await rows.first().click();
  await page.locator("body:not(.view-control) #chatPanel").waitFor();
  await project("Joint Bob").getByTestId("bar-project-all").click();
  await page.locator("#projectName", { hasText: "Joint Bob" }).waitFor();
  await page.getByTestId("conversation-list-search-input").waitFor();
  await place.click();
  await page.getByTestId("sidebar-recents-toggle").click();
  assert.equal(await rows.first().isVisible(), false);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("sidebar-recents").waitFor();
  assert.equal(await rows.first().isVisible(), false, "it stays folded");
  await page.getByTestId("sidebar-recents-all").click();
  await page.getByTestId("recent-sessions-dialog").waitFor();
});

test("the left bar groups projects by workspace, finds, shows more in place, and keeps Recents above an open project", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  const at = (id: string) => page.getByTestId(id), projects = at("workspace-recent-project"), rows = at("bar-project-conversation");
  await at("workspace-projects-button").click();
  await rows.first().waitFor();

  // The workspace is a heading over its projects; it folds, and stays so.
  const workspace = at("bar-workspace").filter({ hasText: "Personal" });
  const before = await projects.count();
  await workspace.click();
  assert.equal(await projects.count(), 0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await workspace.waitFor();
  assert.equal(await workspace.getAttribute("aria-expanded"), "false");
  await workspace.click();
  assert.equal(await projects.count(), before);

  // More of a project's conversations, where they are.
  const internal = page.locator(".bar-project", { has: projects.filter({ hasText: "Internal Assistant" }) });
  if (await projects.filter({ hasText: "Internal Assistant" }).getAttribute("aria-expanded") === "false") await projects.filter({ hasText: "Internal Assistant" }).click();
  assert.equal(await internal.getByTestId("bar-project-conversation").count(), 5);
  await internal.getByTestId("bar-show-more").click();
  assert.ok(await internal.getByTestId("bar-project-conversation").count() > 5);

  // Finding looks in the names of the projects and the titles of their conversations, folded or not.
  await at("bar-find").fill("canvas picker");
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="bar-project-conversation"]').length === 1);
  assert.equal(await projects.innerText(), "Joint Bob");
  await at("bar-find").press("Escape");
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid="workspace-recent-project"]').length === count, before);

  // The view menu: without workspaces, and it is remembered.
  await at("bar-view").click();
  await at("bar-view-workspaces").click();
  assert.equal(await at("bar-workspace").count(), 0);
  assert.equal(await projects.count(), before);

  // Each line has its own menu, by its button and by the right button.
  await internal.locator(".bar-project-head").getByTestId("bar-row-menu").click();
  await at("project-menu-pin").waitFor();
  await page.keyboard.press("Escape");
  await rows.first().click({ button: "right" });
  await at("inbox-row-folder").waitFor();
  await page.keyboard.press("Escape");

  // Inside a project the recent conversations stay above its list, and lead back out of it.
  await rows.first().click();
  await at("sidebar-recent").first().waitFor();
  await internal.getByTestId("bar-project-all").click();
  await page.getByTestId("conversation-list-search-input").waitFor();
  assert.equal(await at("sidebar-recent").first().isVisible(), true);
  await at("sidebar-recent").first().click();
  await at("workspace-recent").waitFor();
  assert.equal(await at("sidebar-recent").first().isVisible(), true);
  assert.equal(await at("sidebar-recents").evaluate((node) => node.previousElementSibling?.id), "barFind", "back in its place");
});

test("project names, status dots and row menus of the bar keep one column each", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.getByTestId("workspace-nav-home-button").click();
  await page.getByTestId("workspace-recent-project").first().waitFor();
  const edges = await page.evaluate(`(async () => {
    const { conversationRow } = await import("/app/recents-bar.js");
    const card = (title, column) => ({ title, column, projectId: "p", conversationId: title });
    const menu = () => undefined;
    document.querySelector("#sidebarRecents").hidden = false;
    const list = document.querySelector("#sidebarRecentsList");
    list.replaceChildren(
      conversationRow(card("Running", "running"), { note: "MOL", testid: "column-row", onOpen: menu, onMenu: menu }),
      conversationRow(card("Waiting", "needs-you"), { note: "Joint Bob", testid: "column-row", onOpen: menu, onMenu: menu }),
      conversationRow(card("Done", "done"), { note: "Joint Bob", testid: "column-row", onOpen: menu, onMenu: menu }),
      conversationRow(card("No status"), { note: "Contigos", testid: "column-row", onOpen: menu, onMenu: menu }),
      conversationRow(card("No status or menu"), { note: "adlc poc", testid: "column-row", onOpen: menu }),
    );
    const right = (selector) => [...list.querySelectorAll(selector)].map((element) => Math.round(element.getBoundingClientRect().right));
    return { notes: right("small"), dots: right(".ws-dot"), menus: right(".bar-more") };
  })()`) as { notes: number[]; dots: number[]; menus: number[] };
  if (process.env.JOINT_BOB_TEST_SHOT) await page.screenshot({ path: process.env.JOINT_BOB_TEST_SHOT, clip: { x: 0, y: 0, width: 420, height: 620 } });
  assert.equal(edges.notes.length, 5);
  for (const [name, column] of Object.entries(edges)) assert.equal(new Set(column).size, 1, `${name} end at one edge: ${column.join(", ")}`);
  assert.ok(edges.notes[0] < edges.dots[0] && edges.dots[0] < edges.menus[0]);
});

test("the sidebar marks done conversations and can hide them in both lists", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  const at = (id: string) => page.getByTestId(id);
  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await at("login-username-input").fill(environment.username);
  await at("login-password-input").fill(environment.password);
  await at("login-submit-button").click();
  await at("workspace-projects-button").click();

  const project = at("workspace-recent-project").filter({ hasText: "Internal Assistant" });
  const rows = page.locator(".bar-project", { has: project }).getByTestId("bar-project-conversation");
  if (await project.getAttribute("aria-expanded") === "false") await project.click();
  const otherTitle = await rows.nth(1).locator("span").innerText();
  const otherRecent = at("sidebar-recent").filter({ has: page.getByText(otherTitle, { exact: true }) });
  await rows.nth(1).click();
  await otherRecent.waitFor();
  const title = await rows.first().locator("span").innerText();
  const projectRow = rows.filter({ has: page.getByText(title, { exact: true }) });
  const recentRow = at("sidebar-recent").filter({ has: page.getByText(title, { exact: true }) });
  await projectRow.click();
  await recentRow.waitFor();
  await at("chat-done-button").click();
  const saved = page.waitForResponse((response) => response.url().endsWith("/sessions/done") && response.request().method() === "PUT");
  await at("conversation-feedback-submit").click();
  assert.ok((await saved).ok(), "the Done mark was saved before reload");

  const done = (row: typeof projectRow) => row.getByRole("img", { name: "Done", exact: true });
  await done(projectRow).waitFor({ timeout: 5_000 });
  await done(recentRow).waitFor();

  const toggleHideDone = async (wasHidden: boolean) => {
    await at("bar-view").click();
    const toggle = at("bar-view-hide-done");
    assert.equal(await toggle.getAttribute("aria-pressed"), String(wasHidden));
    await toggle.click();
  };
  await toggleHideDone(false);
  await projectRow.waitFor({ state: "detached" });
  await recentRow.waitFor({ state: "detached" });
  await otherRecent.waitFor();
  await rows.first().waitFor();
  assert.equal(await at("bar-view").evaluate((button) => button.classList.contains("on")), true);

  await page.reload({ waitUntil: "domcontentloaded" });
  await at("workspace-projects-button").click();
  await rows.first().waitFor();
  await otherRecent.waitFor();
  await projectRow.waitFor({ state: "detached" });
  await recentRow.waitFor({ state: "detached" });

  await toggleHideDone(true);
  await done(projectRow).waitFor();
  await done(recentRow).waitFor();
});
