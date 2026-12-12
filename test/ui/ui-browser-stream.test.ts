import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { webkit, type Page } from "playwright-core";
import type { BrowserSessionView } from "../../src/browser-types.js";
import { api, signIn } from "../dev-nodes.js";
import { nativeUiFixture } from "./native-ui-fixture.js";

const website = `<style>
  body{margin:0}canvas{position:absolute;inset:0}button{position:absolute;top:24px;left:24px;width:140px;height:65px;border:0;background:#e22}
</style><canvas></canvas><button>Change color</button><script>
const canvas = document.querySelector('canvas'); canvas.width=innerWidth; canvas.height=innerHeight;
const draw = canvas.getContext('2d'); const tile = document.createElement('canvas');
tile.width = tile.height = 256; const t = tile.getContext('2d'); let seed = 123;
for (let y=0;y<256;y+=6) for(let x=0;x<256;x+=6) {
  seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
  t.fillStyle = 'hsl('+x+',32%,'+(50 + seed%12)+'%)'; t.fillRect(x,y,6,6);
}
const pattern = draw.createPattern(tile,'repeat'); let moving = true;
function paint(time) {
  draw.resetTransform(); draw.translate(-(time%256),0); draw.fillStyle=pattern;
  draw.fillRect(0,0,innerWidth+256,innerHeight);
  if(moving) requestAnimationFrame(paint);
}
requestAnimationFrame(paint);
document.querySelector('button').onclick = event => { moving = false; event.target.style.background='#1e3'; };
</script>`;

// Throttle frames in order: each shares the same 8 Mbit/s link. The fixed
// one-way delay is also applied to input and acknowledgements.
async function throttleViewer(page: Page) {
  const result = { bytes: 0, longestFrameQueueMs: 0 };
  await page.routeWebSocket(/\/ws\?mode=browser/, viewer => {
    const server = viewer.connectToServer();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (send: () => void, ms: number) => {
      const timer = setTimeout(() => { timers.delete(timer); send(); }, ms);
      timers.add(timer);
    };
    const clear = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); };
    let available = 0;
    viewer.onMessage(data => later(() => server.send(data), 25));
    server.onMessage(data => {
      const bytes = Buffer.byteLength(data);
      const frame = typeof data === "string" ? data.startsWith('{"type":"browserFrame"') : data.subarray(0, 22).toString().startsWith('{"type":"browserFrame"');
      if (frame) result.bytes += bytes;
      const now = performance.now();
      const waiting = Math.max(0, available - now);
      if (frame) result.longestFrameQueueMs = Math.max(result.longestFrameQueueMs, waiting);
      available = now + waiting + bytes / 1000;
      later(() => viewer.send(data), available - now + 25);
    });
    viewer.onClose((code, reason) => { clear(); server.close({ code, reason }); });
    server.onClose((code, reason) => { clear(); viewer.close({ code, reason }); });
  });
  return result;
}

test("scaled browser frames paint in the real viewer on fast and throttled links", { timeout: 90_000 }, async t => {
  const { page: chromePage, environment, node } = await nativeUiFixture(t);
  const executablePath = process.env.JOINT_BOB_TEST_WEBKIT_EXECUTABLE;
  const safari = executablePath ? await webkit.launch({ headless: true, executablePath, env: { ...process.env, HOME: environment.home } }) : undefined;
  if (safari) t.after(() => safari.close());
  const server = http.createServer((_req, res) => res.setHeader("content-type", "text/html").end(website));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = await signIn(environment, node);
  const cookies = auth.cookie.split("; ").map(cookie => ({ name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1), url: node.url }));
  const browser = safari ?? chromePage.context().browser()!;

  for (const legacy of [true, false]) {
    for (const slow of [false, true]) {
      const identity = { projectId: node.projects[0].id, conversationId: randomUUID(), appNodeId: node.nodeId, engine: "pi" };
      const started = await api<{ session: BrowserSessionView }>(node, auth, "POST", `/browser/sessions?nodeId=${node.nodeId}`, { ...identity, url });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const session = started.body.session;
      const context = await browser.newContext({ viewport: { width: 960, height: 900 }, serviceWorkers: "block" });
      await context.addCookies(cookies);
      try {
        const page = await context.newPage();
        if (legacy) await page.addInitScript(() => {
          window.WebSocket = class extends WebSocket {
            constructor(url: string | URL, protocols?: string | string[]) {
              const address = new URL(url);
              address.searchParams.delete("frameWidth");
              super(address, protocols);
            }
          };
        });
        const link = slow ? await throttleViewer(page) : null;
        await page.goto(`${node.url}/browser.html?${new URLSearchParams({ ...identity, browserSessionId: session.id, nodeId: session.nodeId })}`);
        await page.getByTestId("browser-take-control").click();
        await page.getByTestId("browser-control-status").filter({ hasText: "Human control" }).waitFor();
        const screen = page.getByTestId("browser-screen");
        await screen.scrollIntoViewIfNeeded();
        const size = await screen.evaluate((element: HTMLImageElement) => ({ width: element.naturalWidth, height: element.naturalHeight }));
        if (legacy) assert.equal(size.width, 1512);
        else assert.ok(size.width > 0 && size.width <= 960, JSON.stringify(size));
        const box = (await screen.boundingBox())!;
        const at = performance.now();
        await page.mouse.click(box.x + 60 * box.width / 1512, box.y + 55 * box.height / 945);
        await page.waitForFunction(() => {
          const frame = document.querySelector<HTMLImageElement>('[data-testid="browser-screen"]')!;
          const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
          const drawing = canvas.getContext("2d")!;
          drawing.drawImage(frame, 60 * frame.naturalWidth / 1512, 55 * frame.naturalHeight / 945, 1, 1, 0, 0, 1, 1);
          const [r, g, b] = drawing.getImageData(0, 0, 1, 1).data;
          return g > 160 && r < 100 && b < 100;
        }, undefined, { timeout: 15_000 });
        t.diagnostic(JSON.stringify({ engine: browser.browserType().name(), stream: legacy ? "legacy" : "latest", link: slow ? "8 Mbps / 50 ms RTT" : "loopback", clickToVisibleMs: Math.round(performance.now() - at), jpeg: size, ...(link && { queuedMs: Math.round(link.longestFrameQueueMs), frameKiB: Math.round(link.bytes / 1024) }) }));
        if (!legacy && !slow) {
          await page.setViewportSize({ width: 660, height: 900 });
          await page.waitForFunction(() => {
            const frame = document.querySelector<HTMLImageElement>('[data-testid="browser-screen"]')!;
            return frame.naturalWidth > 0 && frame.naturalWidth <= 704;
          });
        }
      } finally {
        await context.close();
        await api(node, auth, "POST", `/browser/sessions/${session.id}/command?nodeId=${node.nodeId}`, { action: "close" });
      }
    }
  }
});
