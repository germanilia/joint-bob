import { waitForAppStarted } from "./wait-in-page.js";
import { openControlCenter } from "./open-control-center.js";
import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

async function openInbox(t: Parameters<typeof nativeUiFixture>[0]) {
  const { page, environment, node } = await nativeUiFixture(t);
  const projects = node.projects.map(({ id, name }) => ({ id, name }));
  const card = (id: string, project: number, title: string) => ({
    projectId: projects[project].id, projectName: projects[project].name, conversationId: id, sessionId: id,
    path: `/${id}`, harnessId: "pi", title, updatedAt: "2026-11-18T12:00:00Z", pendingReviews: [],
  });
  await page.route(/\/api\/control-center\/board(?:\?|$)/, (route) => route.fulfill({ json: {
    projects,
    cards: [
      { ...card("need-1", 0, "First check"), column: "needs-you" },
      { ...card("need-2", 1, "Another check"), column: "needs-you" },
      { ...card("snoozed-1", 0, "Check tomorrow"), column: "snoozed" },
    ],
    earlier: [{ ...card("scheduled-1", 0, "Nightly report"), scheduled: true }, card("earlier-1", 0, "Old report")],
  } }));
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitForAppStarted(page);
  await openControlCenter(page);
  await page.getByTestId("workspace-inbox-button").click();
  await page.getByTestId("workspace-group-count-scheduled").getByText("1", { exact: true }).waitFor();
  return { page, project: projects[0].name };
}

test("a sidebar section keeps its count and Show all when collapsed, including after reload", { timeout: 90_000 }, async (t) => {
  const { page } = await openInbox(t);
  const scheduled = page.getByTestId("workspace-group-scheduled");
  const toggle = scheduled.getByRole("button", { name: "Scheduled 1", exact: true });
  const rows = scheduled.getByTestId("workspace-group-row");
  const earlier = page.getByTestId("workspace-group-earlier").getByText("Old report");
  await rows.getByText("Nightly report").waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded", { timeout: 2_000 }), "true");
  await toggle.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await rows.count(), 0);
  assert.equal(await earlier.isVisible(), true);
  await page.reload();
  await waitForAppStarted(page);
  await page.getByTestId("workspace-inbox-button").click();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await rows.count(), 0);
  assert.ok((await page.getByTestId("workspace-groups").boundingBox())!.height > 0, "Inbox keeps space below navigation");
  await scheduled.getByTestId("workspace-show-all-scheduled").click();
  await page.getByTestId("workspace-group-page-row").getByText("Nightly report").waitFor();
  await toggle.click();
  await rows.first().waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
});

test("the project picker fits the sidebar and shares its selection with Projects", { timeout: 90_000 }, async (t) => {
  const { page, project } = await openInbox(t);
  await page.getByTestId("workspace-list-filter").click();
  const inbox = page.getByTestId("inboxColumn-projects-trigger");
  const side = page.getByTestId("workspace-inbox-column");
  for (const width of [296, 460]) {
    await page.locator(".shell").evaluate((shell, width) => (shell as HTMLElement).style.setProperty("--ws-list-width", `${width}px`), width);
    assert.ok((await inbox.boundingBox())!.width >= 100, `All projects needs a readable trigger at ${width}px`);
    await inbox.click();
    const menu = (await page.getByTestId("inboxColumn-projects").locator(".searchable-select-popover").boundingBox())!;
    const lane = (await side.boundingBox())!;
    assert.ok(menu.x >= lane.x && menu.x + menu.width <= lane.x + lane.width + 1, `menu outside sidebar at ${width}px`);
    await page.keyboard.press("Escape");
  }
  await inbox.click();
  await page.getByTestId("inboxColumn-projects-options").getByRole("option", { name: project, exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByTestId("workspace-projects-button").click();
  await page.getByTestId("workspace-recent-all").click();
  const toggle = page.getByTestId("project-filters-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const picker = page.getByTestId("project-list-projects-trigger");
  await picker.waitFor();
  assert.equal(await picker.textContent(), project);
  assert.deepEqual(await page.locator("#projectList .project-card strong").allTextContents(), [project]);
  await picker.click();
  const options = page.getByTestId("project-list-projects-options").getByRole("option");
  assert.equal(await options.count(), 3, "also offers the project without Inbox cards");
  const other = page.getByTestId("project-list-projects-options").getByRole("option", { selected: false }).first();
  const otherName = await other.innerText();
  await other.click();
  assert.equal(await page.locator("#projectList .project-card").count(), 2);
  assert.ok((await inbox.textContent())!.includes(otherName));
  await page.getByTestId("project-list-projects-clear").click();
  assert.equal(await page.locator("#projectList .project-card").count(), 3);
  assert.equal(await inbox.textContent(), "All projects");
});

test("the Projects dropdown opens above the workspace headings", { timeout: 90_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  await page.goto(node.url);
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await waitForAppStarted(page);
  const heading = page.getByTestId("project-group-toggle").first();
  await heading.waitFor();
  await page.getByTestId("project-list-projects-trigger").click();
  const menu = page.getByTestId("project-list-projects").locator(".searchable-select-popover");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const popup = (await menu.boundingBox())!;
  const group = (await heading.boundingBox())!;
  const left = Math.max(popup.x, group.x), right = Math.min(popup.x + popup.width, group.x + group.width);
  const top = Math.max(popup.y, group.y), bottom = Math.min(popup.y + popup.height, group.y + group.height);
  assert.ok(left < right && top < bottom, "the open menu overlaps a workspace heading");
  assert.equal(await menu.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), {
    x: (left + right) / 2, y: (top + bottom) / 2,
  }), true, "the open menu receives clicks where it overlaps a workspace heading");
});

test("a narrow sidebar keeps the filtered Needs you heading and actions above the first row", { timeout: 90_000 }, async (t) => {
  const { page, project } = await openInbox(t);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.getByTestId("workspace-groups").evaluate((groups) => groups.style.setProperty("--ui-zoom-projects", "1.65"));
  await page.getByTestId("workspace-list-filter").click();
  await page.getByTestId("inboxColumn-projects-trigger").click();
  await page.getByTestId("inboxColumn-projects-options").getByRole("option", { name: project }).click();
  await page.keyboard.press("Escape");
  const count = page.getByTestId("workspace-group-count-needs-you");
  await count.getByText("1", { exact: true }).waitFor();
  assert.equal(await count.getAttribute("title"), "Matching filters: 1 of 2 conversations");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const box = await page.getByTestId("workspace-group-needs-you").evaluate((section) => {
    const row = section.querySelector(".ws-row")!.getBoundingClientRect();
    const header = section.querySelector(".ws-lab")!.getBoundingClientRect();
    const textBounds = [...section.querySelectorAll(".ws-lab span, .ws-lab i, .ws-lab .ws-show-all")].flatMap((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return [...text.getClientRects()].filter((rect) => rect.width && rect.height).map(({ left, right, bottom }) => ({ left, right, bottom }));
    });
    return { firstRow: row.top, left: header.left, right: header.right, textBounds };
  });
  assert.ok(box.textBounds.length >= 4, "title, filtered count, snoozed count and Show all at once");
  assert.ok(box.textBounds.every(({ left, right, bottom }) => left >= box.left && right <= box.right && bottom <= box.firstRow), JSON.stringify(box));
});
