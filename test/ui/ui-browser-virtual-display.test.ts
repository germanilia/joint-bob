import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { BrowserRuntime } from "../../src/browser-runtime.js";
import { waitForAssertion } from "../async-assertion.js";

function virtualDisplays(): string[] {
  return execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).split("\n")
    .map(line => line.trim().match(/^(\d+)\s+(?:\/usr\/bin\/)?Xvfb\s+(:\d+)\b.* -nolisten tcp\b.* -auth \S+/))
    .filter(match => match !== null).map(match => match[2]).sort();
}

test("Ubuntu runs each Bob browser on its own graphical display and removes it on close", {
  skip: process.platform !== "linux" || process.env.JOINT_BOB_TEST_BROWSER_DISPLAY !== "virtual",
  timeout: 45_000,
}, async t => {
  assert.equal(process.env.DISPLAY, undefined, "Do not provide a host X11 display to this test");
  assert.equal(process.env.WAYLAND_DISPLAY, undefined, "Do not provide a host Wayland display to this test");
  const originalDisplays = virtualDisplays();
  const measureNewDisplays = () => virtualDisplays().filter(display => !originalDisplays.includes(display));
  const server = http.createServer((_request, response) => response.end("<h1>Loopback browser fixture</h1>"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const runtime = new BrowserRuntime();
  t.after(() => runtime.close());
  const start = { projectId: randomUUID(), engine: "pi", conversationId: randomUUID(), appNodeId: randomUUID(), url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  const first = await runtime.create({ ...start, profileName: "First test profile" });
  assert.equal(measureNewDisplays().length, 1, "Starting a browser must start an authenticated graphics server");
  const second = await runtime.create({ ...start, profileName: "Second test profile" });
  assert.equal(new Set(measureNewDisplays()).size, 2, "Browsers must not share an input display");
  const agent = { kind: "agent" as const };
  await runtime.execute(first.id, { action: "evaluate", expression: "document.cookie = 'fixture=remembered; Max-Age=3600; Path=/'" }, agent);
  assert.equal(await runtime.execute(second.id, { action: "evaluate", expression: "document.cookie" }, agent), "");
  await runtime.execute(first.id, { action: "close" }, agent);
  await waitForAssertion(async () => assert.equal(measureNewDisplays().length, 1), 5_000);
  const reopened = await runtime.create({ ...start, profileId: first.profileId });
  assert.equal(await runtime.execute(reopened.id, { action: "evaluate", expression: "document.cookie" }, agent), "fixture=remembered");
  await runtime.close();
  await waitForAssertion(async () => assert.deepEqual(measureNewDisplays(), []), 5_000);

  const failing = new BrowserRuntime({ capability: async () => ({ supported: true, available: true, executable: "/bin/false", reason: null }) });
  try {
    await assert.rejects(failing.create({ ...start, profileName: "Failed launch" }), /Browser start failed on this node/);
    await waitForAssertion(async () => assert.deepEqual(measureNewDisplays(), []), 5_000);
  } finally { await failing.close(); }
});
