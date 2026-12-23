import assert from "node:assert/strict";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";

const BOARD = {
  projects: [{ id: "p1", name: "Snapshot project" }],
  cards: [{
    projectId: "p1", projectName: "Snapshot project", conversationId: "kept-1", sessionId: "kept-1", path: "/kept-1", title: "Kept from the last visit", column: "needs-you",
    agentId: "claude", agentLabel: "Claude", agentModel: null, executionNodeId: null, updatedAt: "2026-12-09T10:00:00Z", turnRunning: false, backgroundRunning: false,
    summary: null, autoRespondActive: false, startedBy: "you", pendingReviews: [], autoRespondStop: null,
  }],
};

test("Home and the Inbox open on the board kept from the last visit while the machine has not answered yet, and signing out forgets it", async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  // The board answers with one waiting conversation; once it has been drawn, the page is opened again with the board read held.
  let holdBoard = false;
  await page.route("**/api/control-center/board*", async (route) => {
    if (holdBoard) return; // never answered: the page has only what it kept
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(BOARD) });
  });
  await page.goto(node.url);
  await page.locator("#loginDialog[open]").waitFor();
  await page.locator("#loginUsernameInput").fill(environment.username);
  await page.locator("#loginPasswordInput").fill(environment.password);
  await page.locator("#loginSubmitButton").click();
  // The Inbox is where the board is read and drawn; the page reopens on it after the reload too.
  await page.waitForFunction(async () => (await import("/app/state.js")).state.preferencesLoaded);
  await page.locator("#workspaceInboxButton").click();
  const row = page.getByTestId("workspace-group-needs-you").getByTestId("workspace-group-row").filter({ hasText: "Kept from the last visit" });
  await row.waitFor();
  const kept = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("jb.board-snapshot.v1:")));
  assert.equal(kept.length, 1, "the board read was written down for this account");

  holdBoard = true;
  await page.reload();
  // The app opens on Home, which shows the kept conversation; the Inbox beside it shows it too.
  await page.locator("#homePage").getByText("Kept from the last visit").first().waitFor({ timeout: 10_000 });
  await page.locator("#workspaceInboxButton").click();
  await row.waitFor({ timeout: 10_000 });
  assert.equal(await page.getByTestId("workspace-group-count-needs-you").textContent(), "1");

  await page.evaluate(async () => (await import("/app/auth.js")).showSignedOut());
  const left = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("jb.board-snapshot.v1:")));
  assert.deepEqual(left, [], "nothing of the person's board stays in the browser after sign-out");
});
