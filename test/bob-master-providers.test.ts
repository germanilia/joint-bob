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
