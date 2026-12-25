import type { Locator, Page } from "playwright-core";

// Repository UI tests only. The desktop workspace (public/app/workspace.js) keeps some of the old panels' buttons in
// menus: the left column's ⋯ (recent, running, reviews, notes, issues, assistants), the conversation's ⋯ (Terminal,
// Browser, Notify, Rename, …) and the details column (Files, Git and Tasks summaries; the side chat, Story and the
// Activity overview under More). `reach` opens whatever holds a button so a test can press it as a person would.

const HOLDERS: Array<[selector: string, opener: string]> = [
  ["#workspaceMoreMenu", "workspace-more-button"],
  ["#workspaceNewMenu", "workspace-new-button"],
  ["#chatMoreMenu", "chat-more-button"],
  ["#activityBody", "activity-activity-tab"],
  ["#detailsGit", "details-git-tab"],
  ["#detailsStory", "details-story-tab"],
];

/** The list of projects, in sight: an open project's conversations take the same column, and ‹ goes back to the recent ones, whose All lists every project. */
export async function showProjects(page: Page): Promise<void> {
  await page.locator(".project-card").first().waitFor({ state: "attached" });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const back = page.getByTestId("chats-back-button");
  if (await back.isVisible()) await back.click();
  const all = page.getByTestId("workspace-recent-all");
  if (await all.isVisible()) await all.click();
}

/** The button with this test id, made visible: its menu opened, or its details pane shown (opening the column first). */
export async function reach(page: Page, testid: string): Promise<Locator> {
  const target = page.getByTestId(testid).first();
  if (await target.isVisible()) return target;
  const holder = await target.evaluate((element, holders) => holders.find(([selector]) => element.closest(selector))?.[1] ?? null, HOLDERS);
  if (!holder) return target;
  if ((holder.startsWith("details-") || holder === "activity-activity-tab") && !(await page.getByTestId(holder).isVisible())) {
    await page.getByTestId("chat-activity-toggle").click();
  }
  await page.getByTestId(holder).click();
  await target.waitFor();
  return target;
}
