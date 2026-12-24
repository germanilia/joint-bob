import type { Page } from "playwright-core";

/** Bob on the whole page: his floating button opens his window, and on a computer the window opens the page. */
export async function openControlCenter(page: Page) {
  const button = page.getByTestId("projects-open-control-center-button");
  const hisPage = page.locator("body.bob-chat-page");
  // A reload may already have opened his page, which has no button.
  await page.waitForFunction(() => document.body.classList.contains("bob-chat-page") || document.querySelector("#openControlCenterButton")!.getClientRects().length > 0);
  if (await hisPage.count()) return;
  await button.click();
  const wholePage = page.getByTestId("bob-open-page");
  if (await wholePage.isVisible()) await wholePage.click();
}
