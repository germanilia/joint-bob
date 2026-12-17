import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { askPlanner, checkCandidate, rankCandidates } from "../src/bob-master/providers.js";

async function input(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test("Ollama receives a JSON-only request and obeys cancellation", async () => {
  const controller = new AbortController();
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/api/chat");
    const body = await input(request);
    assert.equal(body.model, "local-fixture");
    assert.equal(body.format, "json");
    if (JSON.stringify(body.messages).includes("cancel fixture")) { controller.abort(); return; }
    response.end(JSON.stringify({ message: { content: '{"reply":"ready"}' } }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const config = { provider: "ollama", model: "local-fixture", endpoint: `http://127.0.0.1:${address.port}` } as const;
  try {
    assert.deepEqual(await askPlanner(config, "ping"), { reply: "ready" });
    await assert.rejects(askPlanner(config, "cancel fixture", controller.signal), { name: "AbortError" });
    await assert.rejects(askPlanner({ ...config, endpoint: "http://example.test" }, "ping"), /HTTPS/);
  } finally { server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("a typed decision provider must identify a single workflow and can abstain", async () => {
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/v1/systemone");
    const body = await input(request);
    const answers = Object.fromEntries(Object.keys(body.questions as Record<string, unknown>).map(key => [
      key, { noul: key === "check" ? .5 : key === "option0" || String(body.state).includes("ambiguous") ? .91 : .1 },
    ]));
    response.end(JSON.stringify({ answers }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const config = { provider: "laya", endpoint: `http://127.0.0.1:${address.port}` } as const;
  const workflows = [{ id: "calendar", description: "Start the day" }, { id: "music", description: "Play a song" }];
  try {
    assert.equal(await rankCandidates(config, "start work", workflows), "calendar");
    assert.equal(await rankCandidates(config, "ambiguous", workflows), undefined);
    assert.equal(await checkCandidate(config, "Finished?", "Partial evidence"), undefined);
  } finally { server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("desktop decisions consume complete streamed JSON objects without waiting for the provider to close", async () => {
  const server = createServer(async (request, response) => {
    const body = await input(request);
    if (!body.stream) { response.writeHead(400).end(); return; }
    const ollama = request.url === "/api/chat";
    response.setHeader("Content-Type", ollama ? "application/x-ndjson" : "text/event-stream");
    for (const content of ['{"kind":"pr', 'ess","index":', '2}']) {
      const line = ollama ? JSON.stringify({ message: { content } }) : "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n";
      response.write(line + "\n");
    }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    for (const provider of ["ollama", "openai-compatible"] as const) {
      const config = { provider, model: "test", endpoint: "http://127.0.0.1:" + address.port };
      assert.deepEqual(await askPlanner(config, "action", AbortSignal.timeout(2000), true), { kind: "press", index: 2 });
    }
  } finally { server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("initial planning accepts complete streamed plans before the server closes", async () => {
  const { resolveMasterRequest, masterSettingsSchema } = await import("../src/bob-master/core.js");
  const server = createServer(async (request, response) => {
    if (!(await input(request)).stream) { response.writeHead(400).end(); return; }
    response.setHeader("Content-Type", "application/x-ndjson");
    for (const content of ['{"steps":[{"kind":"open","target":"Notes"}', ']}']) {
      response.write(JSON.stringify({ message: { content } }) + "\n");
    }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const planner = { provider: "ollama", model: "test", endpoint: "http://127.0.0.1:" + address.port };
    const reply = await resolveMasterRequest("Bring up my notebook", masterSettingsSchema.parse({ planner }), [], undefined, AbortSignal.timeout(2000));
    assert.deepEqual(reply.steps, [{ kind: "open", target: "Notes" }]);
  } finally { server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("connection and pool output completes on the first whole object and cancels the remaining turn", async () => {
  const { streamMasterAnswer } = await import("../src/bob-master/connections.js");
  let cancelled = false;
  const result = await streamMasterAnswer(async (onText, signal) => {
    signal.addEventListener("abort", () => { cancelled = true; });
    onText('{"steps":[{"kind":"open","target":"Notes"}');
    assert.equal(signal.aborted, false);
    onText('{"steps":[{"kind":"open","target":"Notes"}]}');
    return new Promise<never>(() => {});
  }, AbortSignal.timeout(1000));
  assert.equal(cancelled, true);
  assert.deepEqual(result, { steps: [{ kind: "open", target: "Notes" }] });
  await assert.rejects(streamMasterAnswer(() => new Promise<never>(() => {}), AbortSignal.timeout(100)), /timeout/i);
});
