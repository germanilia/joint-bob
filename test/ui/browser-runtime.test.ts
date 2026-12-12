import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { WebSocket, WebSocketServer } from "ws";
import { BrowserRuntime, jpegMatchesViewport } from "../../src/browser-runtime.js";

const agent = { kind: "agent" } as const;
const human = { kind: "human", id: "alice" } as const;
const other = { kind: "human", id: "bob" } as const;

test("real browser isolates profiles, enforces ownership, streams popups, retains uploads and restores native logins", { timeout: 120000 }, async () => {
  let longStarted = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/long-started") { longStarted = true; res.end("started"); return; }
    if (req.url === "/download") { res.writeHead(200, { "content-disposition": 'attachment; filename="proof.txt"' }); res.end("download-proof"); return; }
    res.setHeader("content-type", "text/html");
    res.end(`<title>Runtime fixture</title><label>Name<input id="name"></label><button onclick="window.open('/popup','login','width=520,height=400')">Popup</button><button onclick="alert('hello dialog')">Dialog</button><input type="file" id="files" multiple><input type="file" id="directory" webkitdirectory><a href="/download">Download</a>`);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(wss, "listening");
  let runtime = new BrowserRuntime();
  const start = { projectId: randomUUID(), engine: "pi" as const, conversationId: randomUUID(), appNodeId: randomUUID(), url };
  let viewer: WebSocket | undefined;
  try {
    const a = await runtime.create(start);
    assert.equal((await runtime.create(start)).id, a.id);
    await runtime.execute(a.id, { action: "takeControl" }, human);
    const switched = await runtime.create({ ...start, engine: "claude" });
    assert.equal(switched.id, a.id, "Harness switches must keep the same logical conversation browser");
    assert.equal(switched.owner, "human");
    await runtime.execute(a.id, { action: "resumeAgent" }, human);
    const moved = await runtime.create({ ...start, appNodeId: randomUUID(), profileId: a.profileId });
    assert.equal(moved.id, a.id, "Moving the agent keeps the same real browser and account");
    assert.equal(moved.nodeId, a.nodeId, "Browser physical owner stays pinned");
    const b = await runtime.create({ ...start, conversationId: randomUUID() });
    const execute = (command: any, actor: any = agent) => runtime.execute(a.id, command, actor);
    await assert.rejects(execute({ action: "fill", selector: "label=Name", text: "never disclose", expectedOrigin: "https://wrong-origin.test" }), /origin/i);
    await execute({ action: "fill", selector: "label=Name", text: "agent value", expectedOrigin: url });
    const snapshot = await execute({ action: "snapshot" });
    assert.match(JSON.stringify(snapshot), /Name/);
    await assert.rejects(execute({ action: "text", text: "bad" }, human), /control/i);
    await execute({ action: "takeControl" }, human);
    await assert.rejects(execute({ action: "takeControl" }, other), /another|owned/i);
    await assert.rejects(execute({ action: "resumeAgent" }, other), /another|owned/i);
    await execute({ action: "takeControl", force: true }, other);
    await assert.rejects(execute({ action: "text", text: "old controller" }, human), /another|owned/i);
    await execute({ action: "takeControl", force: true }, human);
    await assert.rejects(execute({ action: "takeControl" }), /human/i);
    await assert.rejects(execute({ action: "fill", selector: "#name", text: "bad" }), /human control/i);
    await execute({ action: "snapshot" });
    await execute({ action: "resumeAgent" }, human);
    const takeover = execute({ action: "takeControl" }, human);
    const queued = execute({ action: "fill", selector: "#name", text: "queued bad" });
    const rejected = assert.rejects(queued, /human control/i);
    await Promise.all([takeover, rejected]);
    await execute({ action: "resumeAgent" }, human);
    assert.equal(await execute({ action: "evaluate", expression: "document.querySelector('#name').value" }), "agent value");
    const connection = once(wss, "connection");
    viewer = new WebSocket(`ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`);
    const frames: any[] = []; viewer.on("message", raw => frames.push(JSON.parse(raw.toString())));
    await runtime.attachViewer(a.id, (await connection)[0], human);
    await waitFor(() => frames.some(frame => frame.type === "browserFrame"));
    viewer.send(JSON.stringify({ type: "browserCommand", command: { action: "fill", selector: "#name", text: "unauthorized" } }));
    await waitFor(() => frames.some(frame => frame.type === "browserError" && /control/i.test(frame.error)));
    viewer.send(JSON.stringify({ type: "browserCommand", command: { action: "click", x: -1, y: 0 } }));
    await waitFor(() => frames.filter(frame => frame.type === "browserError").length === 2);
    await execute({ action: "clickElement", selector: "role=button[name=Popup]" });
    await waitFor(async () => (await runtime.get(a.id)).tabs.length === 2);
    const popup = (await runtime.get(a.id)).activePageId!;
    await assert.rejects(execute({ action: "fill", selector: "#name", text: "wrong page", expectedPageId: a.tabs[0].id }), /page|tab/i);
    const viewport = await execute({ action: "evaluate", expression: "({width:innerWidth,height:innerHeight})" }) as any;
    assert.equal(viewport.width, 520, "popup keeps its requested natural width");
    assert.equal(viewport.height, 400, "popup keeps its requested natural height");
    await waitFor(() => frames.some(frame => frame.type === "browserFrame" && frame.pageId === popup));
    const frame = frames.find(frame => frame.type === "browserFrame" && frame.pageId === popup);
    assert.equal(frame.width, viewport.width);
    assert.equal(frame.height, viewport.height, "Popup screencast must cover its full CSS viewport without cropping");
    const imageSize = await execute({ action: "evaluate", expression: `(async () => {
      const image = new Image();
      image.src = ${JSON.stringify(`data:image/jpeg;base64,${frame.data}`)};
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    })()` });
    assert.deepEqual(imageSize, viewport, "Encoded popup frame must cover the viewport, not just claim matching metadata");
    const popupScreenshot = Buffer.from((await execute({ action: "screenshot" }) as any).data, "base64");
    assert.deepEqual({ width: popupScreenshot.readUInt32BE(16), height: popupScreenshot.readUInt32BE(20) }, viewport);
    await execute({ action: "closeTab", pageId: popup });
    await execute({ action: "takeControl" }, human);
    viewer.close(); await once(viewer, "close");
    assert.equal((await runtime.get(a.id)).owner, "human");
    await execute({ action: "resumeAgent" }, human);
    const screenshot = await execute({ action: "screenshot" }) as any;
    assert.equal(Buffer.from(screenshot.data, "base64").subarray(1, 4).toString(), "PNG");
    await execute({ action: "clickElement", selector: "#files" });
    assert.equal((await runtime.get(a.id)).fileChooser, true);
    await execute({ action: "upload", files: [{ name: "one.txt", data: Buffer.from("lazy-file-proof").toString("base64") }] });
    assert.equal(await execute({ action: "evaluate", expression: "document.querySelector('#files').files[0].text()" }), "lazy-file-proof");
    await execute({ action: "upload", selector: "#directory", files: [{ name: "folder/nested/file.txt", data: Buffer.from("directory-proof").toString("base64") }] });
    assert.equal(await execute({ action: "evaluate", expression: "document.querySelector('#directory').files[0].webkitRelativePath" }), "folder/nested/file.txt");
    await execute({ action: "clickElement", selector: "text=Dialog" });
    assert.equal((await runtime.get(a.id)).dialog?.message, "hello dialog");
    await execute({ action: "dialog", accept: true });
    await execute({ action: "clickElement", selector: "text=Download" });
    await waitFor(async () => (await runtime.get(a.id)).downloads.some(item => item.ready));
    const download = (await runtime.get(a.id)).downloads[0];
    assert.equal(await readFile((await runtime.download(a.id, download.id)).path, "utf8"), "download-proof");
    await assert.rejects(runtime.download(b.id, download.id), /download/i);
    await execute({ action: "evaluate", expression: "localStorage.setItem('login','saved-login'); document.cookie='login=cookie-proof; path=/; Max-Age=3600'" });
    const profile = await execute({ action: "saveProfile", label: "Saved login" }) as any;
    assert.equal(await runtime.execute(b.id, { action: "evaluate", expression: "localStorage.getItem('login')" }, agent), null);
    await assert.rejects(runtime.create({ ...start, projectId: "wrong", conversationId: randomUUID(), profileId: profile.id }), /profile/i);
    await execute({ action: "close" });
    assert.equal((runtime as unknown as { sessions: Map<string, unknown> }).sessions.has(a.id), false, "Ended browser must release its live context and retained command results");
    assert.equal((await runtime.get(b.id)).state, "running");
    await runtime.close(); runtime = new BrowserRuntime();
    await runtime.ready();
    assert.equal((await runtime.get(b.id)).state, "running", "Running native profiles restore automatically on restart");
    assert.equal(await readFile((await runtime.download(a.id, download.id)).path, "utf8"), "download-proof");
    const restored = await runtime.create({ ...start, profileId: profile.id });
    assert.equal(await runtime.execute(restored.id, { action: "evaluate", expression: "localStorage.getItem('login')" }, agent), "saved-login");
    const blank = await runtime.create({ ...start, conversationId: randomUUID() });
    assert.equal(await runtime.execute(blank.id, { action: "evaluate", expression: "document.cookie" }, agent), "");
    assert.match(String(await runtime.execute(restored.id, { action: "evaluate", expression: "document.cookie" }, agent)), /cookie-proof/);
    await assert.rejects(runtime.deleteProfile(profile.id, start.projectId), /in use/i);
    await runtime.execute(restored.id, { action: "close" }, agent);
    await runtime.deleteProfile(profile.id, start.projectId);
    const pending = assert.rejects(runtime.execute(blank.id, { action: "evaluate", expression: `fetch('${url}/long-started').then(() => new Promise(() => {}))` }, agent), /closed|not running|ended/i);
    await waitFor(() => longStarted);
    await runtime.execute(blank.id, { action: "takeControl" }, human);
    const live = (runtime as unknown as { sessions: Map<string, { stopSignal: AbortController }> }).sessions.get(blank.id)!;
    const closing = runtime.execute(blank.id, { action: "close" }, human).then(() => null, (error: unknown) => error);
    assert.equal(live.stopSignal.signal.aborted, true, "End browser must cancel the in-flight command before waiting for native Chrome shutdown");
    assert.equal(await closing, null, "Closing the browser must succeed");
    await pending;
    assert.equal((await runtime.get(blank.id)).state, "closed");
  } finally {
    viewer?.terminate(); for (const socket of wss.clients) socket.terminate();
    await runtime.close(); wss.close(); server.closeAllConnections(); server.close();
  }
});

test("static browser frames track phone resize, viewer reopen and restored agent viewport", { timeout: 60_000 }, async () => {
  const server = http.createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end("<h1>Static capture fixture</h1>"); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(wss, "listening");
  const runtime = new BrowserRuntime();
  const viewers: WebSocket[] = [], frames: any[] = [];
  try {
    const session = await runtime.create({ projectId: randomUUID(), engine: "pi", conversationId: randomUUID(), appNodeId: randomUUID(), url });
    await runtime.execute(session.id, { action: "takeControl" }, human);
    const attach = async () => {
      const connection = once(wss, "connection");
      const viewer = new WebSocket(`ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`); viewers.push(viewer);
      viewer.on("message", raw => { const message = JSON.parse(raw.toString()); if (message.type === "browserFrame" || message.type === "browserError") frames.push(message); });
      await runtime.attachViewer(session.id, (await connection)[0], human);
      return viewer;
    };
    const expectFrame = async (offset: number, width: number, height: number) => {
      await waitFor(() => frames.slice(offset).some(frame => frame.type === "browserFrame" && frame.width === width && frame.height === height && jpegMatchesViewport(frame.data, width, height))).catch(error => {
        throw new Error(`${error.message}; expected ${width}x${height}; frames ${JSON.stringify(frames.slice(offset).slice(-10).map(({ data, ...frame }) => frame))}`);
      });
    };
    let viewer = await attach();
    await expectFrame(0, 1512, 945);
    for (const [width, height] of [[412, 900], [412, 360], [1280, 800]]) {
      const offset = frames.length;
      await runtime.execute(session.id, { action: "setViewport", width, height }, human);
      await expectFrame(offset, width, height);
      // A viewport screenshot must not generate its own endless screencast/repaint loop.
      const settledOffset = frames.length;
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.ok(frames.length - settledOffset < 10, `static viewport generated ${frames.length - settledOffset} extra frames in 500ms`);
      const reopenOffset = frames.length;
      viewer.close(); await once(viewer, "close"); viewer = await attach();
      await expectFrame(reopenOffset, width, height);
    }
    const offset = frames.length;
    await runtime.execute(session.id, { action: "resumeAgent" }, human);
    await expectFrame(offset, 1512, 945);
    assert.deepEqual(await runtime.execute(session.id, { action: "evaluate", expression: "({width:innerWidth,height:innerHeight})" }, agent), { width: 1512, height: 945 });
  } finally {
    for (const viewer of viewers) viewer.terminate();
    for (const socket of wss.clients) socket.terminate();
    await runtime.close(); wss.close(); server.closeAllConnections(); server.close();
  }
});

test("viewer receives scaled frames and skips old images while an acknowledgement is outstanding", { timeout: 30_000 }, async (t) => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end('<body>Streaming fixture<script>let n=0; setInterval(() => document.body.style.background = `hsl(${n++ * 23} 80% 50%)`, 30)</script>');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(wss, "listening");
  const connection = once(wss, "connection");
  const viewer = new WebSocket(`ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`);
  const runtime = new BrowserRuntime();
  t.after(async () => {
    viewer.terminate(); for (const socket of wss.clients) socket.terminate();
    await runtime.close(); wss.close(); server.closeAllConnections(); server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const session = await runtime.create({ projectId: randomUUID(), engine: "pi", conversationId: randomUUID(), appNodeId: randomUUID(), url });
  const frames: Array<{ frameId: number; width: number; height: number; data: string }> = [];
  viewer.on("message", raw => { const frame = JSON.parse(raw.toString()); if (frame.type === "browserFrame") frames.push(frame); });
  await runtime.attachViewer(session.id, (await connection)[0], human, false, 768);
  await waitFor(() => frames.length > 0);
  const first = frames[0];
  assert.equal(first.width, 1512, "Pointer coordinates must still use the unscaled viewport");
  assert.equal(first.height, 945);
  assert.ok(jpegMatchesViewport(first.data, 768, 480), "The JPEG should match the requested display size");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(frames.length, 1, "Only one frame can be sent before the viewer acknowledges it");
  viewer.send(JSON.stringify({ type: "browserFrameAck", frameId: first.frameId }));
  await waitFor(() => frames.length > 1);
  assert.ok(frames[1].frameId > first.frameId + 1, "The viewer must get the latest capture, not the next queued image");
});

async function waitFor(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 15000;
  while (!(await predicate())) { if (Date.now() > deadline) throw Error("Timed out waiting for browser state/frame"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
