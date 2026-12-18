import assert from "node:assert/strict";
import test from "node:test";
import type { WebSocketRoute } from "playwright-core";
import { nativeUiFixture } from "./native-ui-fixture.js";

test("a running conversation opens with its newest replayed message already visible", { timeout: 120_000 }, async (t) => {
  const { page, environment, node } = await nativeUiFixture(t);
  let receiveReady!: (socket: WebSocketRoute) => void;
  const readySent = new Promise<WebSocketRoute>((resolve) => { receiveReady = resolve; });
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    const upstream = socket.connectToServer();
    const params = new URL(socket.url()).searchParams;
    if (!params.has("sessionId") || !params.has("sessionPath")) return;
    let openingIntercepted = false;
    upstream.onMessage((data) => {
      if (openingIntercepted) return;
      const frame = JSON.parse(String(data));
      if (frame.type !== "ready") {
        socket.send(data);
        return;
      }
      openingIntercepted = true;
      socket.send(JSON.stringify({ ...frame, liveReplayCount: 2 }));
      socket.send(JSON.stringify({ type: "assistantFinal", text: "Earlier progress from the running turn." }));
      receiveReady(socket);
    });
  });

  await page.goto(node.url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(environment.username);
  await page.getByTestId("login-password-input").fill(environment.password);
  await page.getByTestId("login-submit-button").click();
  await page.locator(".project-card", { hasText: "Internal Assistant" }).first().evaluate((button) => (button as HTMLButtonElement).click());
  await page.locator(".session-card", { hasText: "Makor deployment information" }).first().evaluate((button) => (button as HTMLButtonElement).click());

  const socket = await readySent;
  // Give the page time to paint after receiving the first replay frame.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#messages .message").count(), 0, "partial history should stay off screen");

  socket.send(JSON.stringify({ type: "assistantFinal", text: "Newest progress from the running turn." }));
  const newest = page.getByText("Newest progress from the running turn.", { exact: true });
  await newest.waitFor({ state: "visible" });
  assert.equal(await page.getByText("Earlier progress from the running turn.", { exact: true }).count(), 1);
  assert.equal(await page.locator("#messages").evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight < 32), true);

  socket.send(JSON.stringify({ type: "assistantFinal", text: "New progress sent after opening." }));
  await page.getByText("New progress sent after opening.", { exact: true }).waitFor({ state: "visible" });
});
