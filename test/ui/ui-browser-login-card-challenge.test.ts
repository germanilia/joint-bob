import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { nativeUiFixture } from "./native-ui-fixture.js";
import { chromeExecutable } from "./launch-chrome.js";
import { api, signIn } from "../dev-nodes.js";
import { waitForAssertion } from "../async-assertion.js";
import { showProjects } from "./workspace-menus.js";

for (const width of [412, 1280, 3437]) {
  test(`MFA opens as a live conversation message at ${width}px`, { timeout: 120_000 }, async t => {
    const website = http.createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url === "/ready") return void res.end("<h1 id=phase>Account ready</h1>");
      const challenge = `<h1 id="phase">Security check</h1>
        <input aria-label="Synthetic challenge" autocomplete="one-time-code" style="position:absolute;left:20px;top:140px">
        <button style="position:absolute;left:20px;top:70px;width:250px;height:50px" onclick="document.querySelector('#phase').textContent='Alternative verification';this.textContent='Approve synthetic challenge';this.onclick=()=>location.href='/ready'">Use another method</button>`;
      if (req.url === "/challenge") return void res.end(challenge);
      const showChallenge = width === 1280 ? `onsubmit="event.preventDefault();setTimeout(()=>document.body.replaceChildren(document.querySelector('template').content.cloneNode(true)),350)"` : "";
      res.end(`<form action="/challenge" method="post" ${showChallenge}><label>Password<input type="password" autocomplete="current-password" name="password"></label><button>Sign in</button></form><template>${challenge}</template>`);
    });
    website.listen(0, "127.0.0.1"); await once(website, "listening");
    t.after(() => { website.closeAllConnections(); website.close(); });
    const origin = `http://127.0.0.1:${(website.address() as AddressInfo).port}`;
    const executable = await chromeExecutable();
    const { page, node, environment } = await nativeUiFixture(t, () => ({ JOINT_BOB_BROWSER_EXECUTABLE: executable }));
    const login = await signIn(environment, node);
    await page.context().addCookies(login.cookie.split("; ").map(cookie => ({ name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1), url: node.url })));
    const commands: string[] = [], viewerCommands: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/command")) commands.push(request.postDataJSON().action);
    });
    page.on("websocket", socket => socket.on("framesent", event => {
      const message = JSON.parse(String(event.payload));
      if (message.type === "browserCommand") viewerCommands.push(message.command.action);
    }));
    await page.goto(node.url);
    await showProjects(page);
    await page.locator("#projectList").getByText("Internal Assistant", { exact: true }).click();
    await page.locator("#sessionList .list-row").filter({ has: page.locator("strong", { hasText: "Short one" }) }).first().click();
    await page.locator("#sessionTitle").filter({ hasText: "Short one" }).waitFor();
    await page.setViewportSize({ width, height: 900 });
    const collapseActivity = page.getByTestId("activity-panel-close");
    if (await collapseActivity.isVisible()) await collapseActivity.click();
    const identity = await page.evaluate(async () => {
      const { state } = await import("/app/state.js");
      return { projectId: state.activeConversationProjectId || state.activeProjectId, engine: state.engine, conversationId: state.activeConversationId || state.activeSessionId, appNodeId: state.conversationLock?.nodeId || state.activeNodeId };
    });
    const started = await api<any>(node, login, "POST", `/browser/sessions?nodeId=${node.nodeId}`, { ...identity, url: origin, profileName: "Synthetic challenge login" });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const endpoint = `/browser/sessions/${started.body.session.id}`, query = `?nodeId=${node.nodeId}`;
    const session = async () => (await api<any>(node, login, "GET", endpoint + query)).body.session;
    const phase = async () => {
      const result = await api<any>(node, login, "POST", `${endpoint}/command${query}`, { action: "evaluate", expression: "document.querySelector('#phase')?.textContent" });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body.result;
    };
    try {
      await page.evaluate(() => document.dispatchEvent(new Event("browserSessionsChanged")));
      const panel = page.getByTestId("browser-login-panel");
      await panel.getByLabel("Password", { exact: true }).fill("SYNTHETIC-ONLY-PASSWORD");
      await panel.getByTestId("browser-login-submit").click();
      const screen = panel.getByTestId("browser-screen");
      await page.locator("#messages").getByTestId("browser-screen").waitFor({ state: "visible" });
      assert.equal(await panel.evaluate(element => element.classList.contains("browser-login-fullscreen")), false);
      const pending = await session();
      assert.ok(pending.loginRequest); assert.equal(pending.owner, "human");
      await panel.locator('[data-testid="browser-login-done"]:enabled').waitFor();
      assert.equal(await panel.getByTestId("browser-login-form").count(), 0);
      await panel.getByTestId("browser-login-done").click();
      await panel.getByTestId("browser-error").filter({ hasText: "Login could not be verified" }).waitFor();
      assert.equal((await session()).loginRequest.id, pending.loginRequest.id, "premature Done must keep agent paused");
      const challengeButtonPoint = async () => screen.evaluate(image => {
        const scale = image.getBoundingClientRect().width / (image as HTMLImageElement).naturalWidth;
        return { x: 145 * scale, y: 95 * scale };
      });
      // Act on the real challenge directly in the conversation, before using full screen.
      await screen.click({ position: await challengeButtonPoint() });
      await waitForAssertion(async () => assert.equal(await phase(), "Alternative verification"), 10_000);
      assert.equal((await session()).loginRequest.id, pending.loginRequest.id);
      await panel.getByTestId("browser-login-back-to-card").click();
      await panel.getByTestId("browser-login-status").filter({ hasText: "This step needs the browser" }).waitFor();
      assert.equal(await panel.locator("input").count(), 0);
      assert.equal(await panel.evaluate(element => element.classList.contains("browser-login-fullscreen")), false);
      await panel.getByTestId("browser-login-takeover").click();
      await screen.waitFor({ state: "visible" });
      await panel.locator('[data-testid="browser-login-done"]:enabled').waitFor();
      if (width < 700) await page.waitForFunction(() => document.querySelector<HTMLImageElement>('[data-testid="browser-screen"]')?.naturalWidth === innerWidth);
      if (width >= 700) {
        const assertFillsStage = async () => {
          const geometry = await screen.evaluate(image => {
            const stage = image.parentElement!, rect = image.getBoundingClientRect();
            return { width: rect.width, height: rect.height, nativeWidth: (image as HTMLImageElement).naturalWidth, nativeHeight: (image as HTMLImageElement).naturalHeight, availableWidth: stage.clientWidth, availableHeight: stage.clientHeight };
          });
          assert.ok(Math.abs(geometry.nativeWidth - geometry.availableWidth) <= 1, `remote viewport must match the available width, not upscale old pixels: ${JSON.stringify(geometry)}`);
          assert.ok(Math.abs(geometry.width - geometry.availableWidth) <= 1 && Math.abs(geometry.height - geometry.availableHeight) <= 2, `live page must fill the stage: ${JSON.stringify(geometry)}`);
          assert.ok(Math.abs(geometry.height - geometry.nativeHeight) <= 1, "remote page must render at its native resolution");
        };
        await waitForAssertion(assertFillsStage, 10_000);
        await page.setViewportSize({ width: 1900, height: 1000 });
        await waitForAssertion(assertFillsStage, 10_000);
        for (let cycle = 0; cycle < 2; cycle++) {
          await page.setViewportSize({ width: 412, height: 900 });
          await page.waitForFunction(() => document.querySelector<HTMLImageElement>('[data-testid="browser-screen"]')?.naturalWidth === 412);
          await page.setViewportSize({ width: 1900, height: 1000 });
          await waitForAssertion(assertFillsStage, 10_000);
        }
        await panel.getByTestId("browser-login-expand").click();
        await panel.getByTestId("browser-login-expand").click();
        await waitForAssertion(assertFillsStage, 10_000);
      }
      await screen.click({ position: await challengeButtonPoint() });
      await waitForAssertion(async () => assert.equal(await phase(), "Account ready"), 10_000);
      assert.deepEqual(viewerCommands.filter(action => action === "click"), ["click", "click"]);
      assert.equal(commands.filter(action => action === "submitLoginStep").length, 1, "only the credential step uses the proxy");
      assert.equal(commands.filter(action => action === "completeLogin").length, 1, "no automatic challenge completion");

      await panel.getByTestId("browser-login-back-to-card").click();
      await panel.getByTestId("browser-login-done").waitFor({ state: "visible" });
      assert.doesNotMatch(await panel.getByTestId("browser-login-status").innerText(), /no supported|unsupported/i, "signed-in page must not be presented as an unsupported login");
      await panel.getByTestId("browser-login-done").click();
      await panel.getByTestId("browser-login-status").filter({ hasText: /^Signed in\./ }).waitFor();
      const finished = await session();
      assert.equal(finished.loginRequest, null); assert.equal(finished.owner, "agent");
    } finally { await api(node, login, "POST", `${endpoint}/command${query}`, { action: "close" }); }
  });
}
