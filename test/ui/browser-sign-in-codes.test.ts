import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { BrowserRuntime } from "../../src/browser-runtime.js";
import { saveAgentSignInCodes } from "../../src/agent-sign-in-codes.js";
import { chromeExecutable } from "./launch-chrome.js";
import { waitForAssertion } from "../async-assertion.js";

const agent = { kind: "agent" as const };

test("an allowed agent completes a sign-in code itself; CAPTCHA still waits for the person", { timeout: 60_000 }, async t => {
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.url === "/captcha") return void response.end('<iframe title="reCAPTCHA" src="about:blank?recaptcha"></iframe>');
    if (request.url === "/ready") return void response.end("<h1>Account ready</h1>");
    response.end('<form action="/ready"><input id="otp" autocomplete="one-time-code"><button>Verify</button></form>');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const runtime = new BrowserRuntime({ capability: async () => ({ supported: true, available: true, executable: await chromeExecutable(), reason: null }) });
  t.after(async () => { saveAgentSignInCodes(false); await runtime.close(); server.closeAllConnections(); server.close(); });

  saveAgentSignInCodes(true);
  const session = await runtime.create({ projectId: randomUUID(), conversationId: randomUUID(), appNodeId: randomUUID(), engine: "pi", url: `${origin}/otp`, profileName: randomUUID() });
  const execute = (command: any) => runtime.execute(session.id, command, agent) as Promise<any>;
  await waitForAssertion(async () => assert.equal(await execute({ action: "evaluate", expression: "Boolean(document.querySelector('#otp'))" }), true), 15_000);
  // Detection runs right after load; give it time to (not) pause.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  assert.equal((await runtime.get(session.id)).loginRequest, null, "an allowed code page leaves the browser with the agent");
  await execute({ action: "fill", selector: "#otp", text: "123456" });
  await execute({ action: "clickElement", selector: "button" });
  await waitForAssertion(async () => assert.match((await runtime.get(session.id)).tabs[0].url, /\/ready/), 10_000);

  await execute({ action: "navigate", url: `${origin}/captcha` });
  await waitForAssertion(async () => assert.ok((await runtime.get(session.id)).loginRequest, "CAPTCHA still waits for the person"), 15_000);
});

test("without the setting a sign-in code page waits for the person", { timeout: 60_000 }, async t => {
  const server = http.createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end('<input autocomplete="one-time-code"><button>Verify</button>');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const runtime = new BrowserRuntime({ capability: async () => ({ supported: true, available: true, executable: await chromeExecutable(), reason: null }) });
  t.after(async () => { await runtime.close(); server.closeAllConnections(); server.close(); });
  saveAgentSignInCodes(false);
  const session = await runtime.create({ projectId: randomUUID(), conversationId: randomUUID(), appNodeId: randomUUID(), engine: "pi", url: `${origin}/otp`, profileName: randomUUID() });
  await waitForAssertion(async () => assert.ok((await runtime.get(session.id)).loginRequest), 15_000);
});
