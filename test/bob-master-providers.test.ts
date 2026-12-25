import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { askJev, askPlanner, checkCandidate, rankCandidates, matchingLinks } from "../src/bob-master/providers.js";

// AbortSignal.timeout does not keep the process alive, and some of these turns wait on nothing else.
const alive = setInterval(() => {}, 1000);
after(() => clearInterval(alive));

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
  let last: unknown;
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/v1/systemone");
    const body = await input(request);
    last = body.questions;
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
    assert.deepEqual(await matchingLinks(config, "find birds", ["Bluebirds", "Home"], 2), [0]);
    assert.deepEqual(await matchingLinks(config, "ambiguous", ["Birds", "Flowers"], 1), [0]);
    assert.equal(await rankCandidates(config, "start work", workflows), "calendar");
    assert.equal(await rankCandidates(config, "ambiguous", workflows), undefined);
    assert.equal(await checkCandidate(config, "Finished?", "Partial evidence"), undefined);
    assert.equal(await checkCandidate(config, "Finished?", "Partial evidence", undefined, 0.85, 0.5), false);
    // A hard question says what counts as a yes and what as a no, each in a field of its own.
    const hard = { instructions: "Enough?", criteria: { true: "All of it is there.", false: "Something is missing." } };
    assert.equal(await checkCandidate(config, hard, "Partial evidence", undefined, 0.4), true);
    assert.deepEqual(last, { check: { type: "noul", ...hard } });
  } finally { server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("the full request reuses what Jev answered about the same words while the person spoke", async () => {
  const asked: unknown[] = [];
  const server = createServer(async (request, response) => {
    asked.push((await input(request)).state);
    if (asked.length === 1) { response.statusCode = 503; response.end(); return; }
    response.end(JSON.stringify({ answers: { fits: { noul: 0.9 } } }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const before = { ...process.env };
  Object.assign(process.env, { JOINT_BOB_TYPESAFE_ENDPOINT: "http://127.0.0.1:" + address.port, TYPESAFE_API_KEY: "test", TYPESAFE_AI_API_KEY: "test" });
  const ask = (request: string) => askJev({ provider: "jev" }, { request }, { fits: { type: "noul", instructions: "Does it fit?" } });
  try {
    // A question that failed has no answer to keep.
    await assert.rejects(ask("open notes"), /503/);
    for (let time = 0; time < 2; time++) assert.deepEqual(await ask("open notes"), { fits: { noul: 0.9 } });
    await ask("open notes and");
    assert.deepEqual(asked, ["open notes", "open notes", "open notes and"].map(request => ({ request })));
  } finally {
    process.env = before;
    server.close(); await once(server, "close");
  }
});

test("matchingLinks takes titles from 0.5 where too few reach 0.85, excluding low scores", async () => {
  const server = createServer(async (request, response) => {
    const body = await input(request);
    const scores: Record<string, number> = { option0: 0.62, option1: 0.31, option2: 0.74, option3: 0.93, option4: 0.12 };
    const answers = Object.fromEntries(Object.keys(body.questions as Record<string, unknown>).map(key => [key, { noul: scores[key] }]));
    response.end(JSON.stringify({ answers }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const config = { provider: "laya", endpoint: `http://127.0.0.1:${address.port}` } as const;
  try {
    assert.deepEqual(await matchingLinks(config, "skydive houses", ["Tiny house", "Menu", "Cliff house"], 5), [0, 2]);
    // One sure result does not stand for the five asked for, and without a number it is the answer.
    const titles = ["Tiny house", "Menu", "Cliff house", "Cliff house tour", "About"];
    assert.deepEqual(await matchingLinks(config, "cliff houses", titles, 5), [0, 2, 3]);
    assert.deepEqual(await matchingLinks(config, "cliff houses", titles, 2), [0, 3]);
    assert.deepEqual(await matchingLinks(config, "cliff houses", titles), [3]);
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

test("streamed plan runs the first complete step while a second step is still arriving", async () => {
  const { resolveMasterRequest, masterSettingsSchema } = await import("../src/bob-master/core.js");
  const early: unknown[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    const body = await input(req);
    assert.equal(body.stream, true);
    assert.equal(body.format, undefined);
    res.setHeader("Content-Type", "application/x-ndjson");
    function send(content: string) { res.write(JSON.stringify({ message: { content } }) + "\n"); }
    send('{"step":{"kind":"open","target":"No');
    send('tes"}}\n{"step":{"kind":"open","target":"Cal');
    await first;
    send('endar"}}\n{"done":true}');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const planner = { provider: "ollama", model: "test", endpoint: "http://127.0.0.1:" + address.port };
    const result = await resolveMasterRequest("Bring up Notes followed by Calendar", masterSettingsSchema.parse({ planner }),
      [], undefined, AbortSignal.timeout(3000), undefined, [], undefined, undefined, step => {
        early.push(step);
        if (early.length === 1) release();
      });
    assert.deepEqual(early, [{ kind: "open", target: "Notes" }, { kind: "open", target: "Calendar" }]);
    assert.deepEqual(result.steps, early);
  } finally { release(); server.closeAllConnections(); server.close(); await once(server, "close"); }
});

test("a subscription streams individual objects and cannot revise an already issued step", async () => {
  const { streamMasterAnswer } = await import("../src/bob-master/connections.js");
  const { ModelOutput } = await import("../src/bob-master/output.js");
  const seen: unknown[] = [];
  const first = '{"step":{"kind":"open","target":"Notes"}}';
  const result = await streamMasterAnswer(async onText => {
    onText(first);
    assert.equal(seen.length, 1);
    onText(first + '\n{"step":{"kind":"open","target":"Books"}}\n{"done":true}');
    return new Promise<never>(() => {});
  }, AbortSignal.timeout(2000), new ModelOutput(step => seen.push(step)));
  assert.equal(seen.length, 2);
  assert.deepEqual(result, { steps: seen });
  const output = new ModelOutput(() => {});
  output.read(first);
  assert.throws(() => output.read(first.replace("Notes", "Books")), /changed/);
});

test("Realtime WebSocket uses text only, accepts split deltas and stops on cancellation", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { realtimeAnswer } = await import("../src/bob-master/realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "ws://127.0.0.1:" + address.port;
  server.on("connection", client => {
    client.send(JSON.stringify({ type: "session.created" }));
    client.once("message", data => {
      const event = JSON.parse(data.toString());
      assert.equal(event.type, "response.create");
      assert.deepEqual(event.response.output_modalities, ["text"]);
      const [input] = event.response.input;
      assert.equal(input.role, "user");
      assert.equal(event.response.tool_choice.name, "submit_response");
      assert.equal(event.response.tools[0].type, "function");
      assert.equal(input.content[0].type, "input_text");
      if (input.content[0].text === "cancel") return;
      if (input.content[0].text === "drop") return client.terminate();
      if (input.content[0].text === "broke") return client.send(JSON.stringify({ type: "error", error: { type: "insufficient_quota", code: "credit_balance_exhausted" } }));
      if (input.content[0].text === "refused") return client.send(JSON.stringify({ type: "error", error: { type: "invalid_request_error" } }));
      if (input.content[0].text === "detail") return client.send(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Unknown parameter: 'response.tools[0].strict'." } }));
      assert.equal(input.content[0].text, "hello");
      for (const delta of ['{"reply":"re', 'ady"}']) client.send(JSON.stringify({ type: "response.function_call_arguments.delta", delta }));
    });
  });
  try {
    assert.deepEqual(await realtimeAnswer(new WebSocket(url), "hello", AbortSignal.timeout(2000)), { reply: "ready" });
    await assert.rejects(realtimeAnswer(new WebSocket(url), "cancel", AbortSignal.timeout(100)), /timeout/i);
    // A connection that drops in the middle of an answer fails the request at once, not when its time is up.
    await assert.rejects(realtimeAnswer(new WebSocket(url), "drop", AbortSignal.timeout(5000)), /disconnected/);
    // An account without credit is named as the cause. Any other refusal points at the secret and the model.
    await assert.rejects(realtimeAnswer(new WebSocket(url), "broke", AbortSignal.timeout(2000)), /no credits left/);
    await assert.rejects(realtimeAnswer(new WebSocket(url), "refused", AbortSignal.timeout(2000)), /rejected the request/);
    await assert.rejects(realtimeAnswer(new WebSocket(url), "detail", AbortSignal.timeout(2000)), /rejected the request \(Unknown parameter: 'response\.tools\[0\]\.strict'\.\)/);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("a connection that goes silent, drops or fails before a whole answer gets one more try on a new one", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { realtimeAnswer } = await import("../src/bob-master/realtime.js");
  const { askTwice } = await import("../src/bob-master/output.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  let connections = 0;
  server.on("connection", client => {
    const first = ++connections === 1;
    client.send(JSON.stringify({ type: "session.created" }));
    client.once("message", async data => {
      const wish = JSON.parse(data.toString()).response.input[0].content[0].text;
      const send = (event: object) => client.send(JSON.stringify(event));
      if (wish === "always silent" || first && wish === "silent") return;
      if (first && wish === "drop") return client.terminate();
      if (first && wish === "failed") return send({ type: "response.done", response: { status: "failed", status_details: { error: { type: "server_error" } } } });
      if (first && wish === "cut short") return send({ type: "response.function_call_arguments.done", arguments: '{"reply":"rea' });
      if (wish === "refused") return send({ type: "error", error: { type: "invalid_request_error" } });
      // A long answer that keeps coming is no silence, however long it takes in all.
      for (const delta of ['{"re', 'ply":', '"rea', 'dy"}']) {
        if (wish === "slow") await delay(200);
        send({ type: "response.function_call_arguments.delta", delta });
      }
    });
  });
  const ask = (wish: string, signal = AbortSignal.timeout(2000)) => {
    connections = 0;
    return askTwice(silence => realtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), wish, signal, undefined, undefined, undefined, undefined, undefined, silence), signal, 600);
  };
  try {
    for (const wish of ["silent", "drop", "failed", "cut short"]) {
      assert.deepEqual(await ask(wish), { reply: "ready" }, wish);
      assert.equal(connections, 2, wish);
    }
    assert.deepEqual(await ask("slow"), { reply: "ready" });
    assert.equal(connections, 1);
    // What the service refuses it refuses again, and a request the person stopped is over.
    await assert.rejects(ask("refused"), /rejected the request/);
    assert.equal(connections, 1);
    await assert.rejects(ask("silent", AbortSignal.timeout(300)), /timeout/i);
    assert.equal(connections, 1);
    // The second try has the time that is left.
    await assert.rejects(ask("always silent", AbortSignal.timeout(1_000)), /timeout/i);
    assert.equal(connections, 2);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("Realtime gets a picture of the window beside the question, and nothing from an earlier question", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { realtimeAnswer } = await import("../src/bob-master/realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  server.on("connection", client => {
    client.once("message", data => {
      const { response } = JSON.parse(data.toString());
      assert.equal(response.conversation, "none");
      assert.deepEqual(response.input[0].content, [{ type: "input_text", text: "which control" },
        { type: "input_image", image_url: "data:image/jpeg;base64,aGk=" }]);
      client.send(JSON.stringify({ type: "response.function_call_arguments.done", arguments: '{"kind":"press","index":2}' }));
    });
    // The question waits for the session, as it does on a connection opened ahead of it.
    setTimeout(() => client.send(JSON.stringify({ type: "session.created" })), 30);
  });
  try {
    const answer = await realtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), "which control", AbortSignal.timeout(2000), undefined, "aGk=");
    assert.deepEqual(answer, { kind: "press", index: 2 });
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("early actions reject invented targets, duplicates and commands requiring observations", async () => {
  const { resolveMasterRequest, masterSettingsSchema } = await import("../src/bob-master/core.js");
  const config = masterSettingsSchema.parse({ planner: { provider: "ollama", model: "test" } });
  const open = { kind: "open", target: "Notes" };
  for (const invalid of [
    { kind: "shortcut", target: "Save" }, { kind: "open", target: "Note" }, open,
    { kind: "browser", target: "https://example.org/" },
    { kind: "operate", target: "com.test.Notes", goal: "save" },
  ]) {
    const early: unknown[] = [];
    await assert.rejects(resolveMasterRequest("Bring up Notes followed by Calendar", config, [], {
      rank: rankCandidates,
      plan: async (_, prompt, __, ___, onStep) => {
        assert.match(prompt, /one JSON object per line/);
        onStep!(open);
        onStep!(invalid);
        return { steps: [open, invalid] };
      },
    }, undefined, undefined, [], undefined, undefined, step => early.push(step)), /supported action/);
    assert.deepEqual(early, [open]);
  }
});

test("interruption or truncated streams never replay an issued step or run a partial one", async () => {
  const { streamMasterAnswer } = await import("../src/bob-master/connections.js");
  const { ModelOutput } = await import("../src/bob-master/output.js");
  const stop = new AbortController();
  const issued: unknown[] = [];
  const first = '{"step":{"kind":"open","target":"Notes"}}';
  const partial = first + '\n{"step":{"kind":"open","target":"B';
  await assert.rejects(streamMasterAnswer(async onText => {
    onText(partial);
    stop.abort();
    onText(partial + 'ooks"}}\n{"done":true}');
    return { answer: first };
  }, stop.signal, new ModelOutput(step => issued.push(step))), { name: "AbortError" });
  assert.deepEqual(issued, [{ kind: "open", target: "Notes" }]);
  const output = new ModelOutput(() => {});
  assert.throws(() => output.finish(partial), /complete action/);
  assert.throws(() => output.read(first + '\n{"steps":[]}'), /mixed/);
});

test("Realtime text waits for an object and ignores an incomplete quoted JSON prefix", async () => {
  const { ModelOutput } = await import("../src/bob-master/output.js");
  const output = new ModelOutput();
  assert.equal(output.read('"{"'), undefined);
  assert.deepEqual(output.finish(JSON.stringify('{"reply":"ready"}')), { reply: "ready" });
});

test("OpenAI Realtime uses typed schemas without strict, preserves memory null values, and reuses the socket after response.done", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { realtimeAnswer } = await import("../src/bob-master/realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const seen: { hasStrict?: boolean; hasKind?: boolean; tool?: string; count: number } = { count: 0 };
  server.on("connection", client => {
    client.send(JSON.stringify({ type: "session.created" }));
    client.on("message", data => {
      const { response } = JSON.parse(data.toString());
      seen.count++;
      seen.hasStrict = "strict" in response.tools[0];
      seen.hasKind = Boolean(response.tools[0].parameters?.properties?.kind);
      seen.tool = response.tools[0].name;
      const text = response.input[0].content[0].text;
      if (text === "interact") {
        client.send(JSON.stringify({
          type: "response.function_call_arguments.delta",
          delta: JSON.stringify({ kind: "press", index: 1, value: null, reply: null, irreversible: false, links: null, outcome: null, expected: null, actual: null, evidence: null, reason: null }),
        }));
        setTimeout(() => client.send(JSON.stringify({ type: "response.done", response: { status: "completed" } })), 20);
      } else {
        client.send(JSON.stringify({
          type: "response.function_call_arguments.done",
          arguments: JSON.stringify({ changes: [{ key: "email-app", value: null }] }),
        }));
        client.send(JSON.stringify({ type: "response.done", response: { status: "completed" } }));
      }
    });
  });
  try {
    const socket = new WebSocket("ws://127.0.0.1:" + address.port);
    let reused: typeof socket | undefined;
    let markReady!: () => void;
    const ready = new Promise<void>(resolve => { markReady = resolve; });
    const first = await realtimeAnswer(socket, "interact", AbortSignal.timeout(2000), undefined, undefined, undefined, "interact", idle => {
      reused = idle;
      markReady();
    });
    assert.deepEqual(first, { kind: "press", index: 1, irreversible: false });
    await ready;
    assert.equal(reused, socket);
    assert.equal(seen.hasStrict, false);
    assert.equal(seen.hasKind, true);
    const memory = await realtimeAnswer(reused!, "memory", AbortSignal.timeout(2000), undefined, undefined, Promise.resolve(), "memory");
    assert.deepEqual(memory, { changes: [{ key: "email-app", value: null }] });
    assert.equal(seen.count, 2);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("Google Realtime uses header auth, AUDIO modality, inlineData images, and typed tool extraction", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { googleRealtimeAnswer } = await import("../src/bob-master/google-realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "ws://127.0.0.1:" + address.port;
  const headersSeen: (string | undefined)[] = [];
  server.on("connection", (client, req) => {
    headersSeen.push(req.headers["x-goog-api-key"] as string | undefined);
    client.on("message", data => {
      const msg = JSON.parse(data.toString());
      if (msg.setup) {
        assert.deepEqual(msg.setup.generationConfig.responseModalities, ["AUDIO"]);
        assert.equal(msg.setup.generationConfig.thinkingConfig, undefined);
        client.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      const parts = msg.clientContent.turns[0].parts;
      const prompt = parts[0].text as string;
      if (prompt.includes("cancel")) return;
      if (prompt.includes("drop")) return client.terminate();
      if (prompt.includes("quota")) return client.close(1011, "RESOURCE_EXHAUSTED quota exceeded");
      if (prompt.includes("interact")) {
        assert.deepEqual(parts[1], { inlineData: { mimeType: "image/jpeg", data: "aGk=" } });
        assert.equal(msg.realtimeInput, undefined);
        client.send(JSON.stringify({ toolCall: { functionCalls: [{ name: "submit_interact", args: { kind: "set", index: 0, value: "DAK-4291" } }] } }));
      } else if (prompt.includes("memory")) {
        client.send(JSON.stringify({ toolCall: { functionCalls: [{ name: "submit_memory", args: { changes: [{ key: "email-app" }] } }] } }));
      } else if (prompt.includes("plan")) {
        client.send(JSON.stringify({ toolCall: { functionCalls: [{ name: "submit_json", args: { json: '{"steps":[{"kind":"open","target":"Notes"}]}' } }] } }));
      }
    });
  });
  try {
    const makeSocket = () => new WebSocket(url, { headers: { "x-goog-api-key": "synthetic-key" } });
    assert.deepEqual(
      await googleRealtimeAnswer(makeSocket(), "gemini-3.8-live", "interact", AbortSignal.timeout(2000), undefined, "aGk=", undefined, "interact"),
      { kind: "set", index: 0, value: "DAK-4291" },
    );
    assert.deepEqual(
      await googleRealtimeAnswer(makeSocket(), "gemini-4-live", "memory", AbortSignal.timeout(2000), undefined, undefined, undefined, "memory"),
      { changes: [{ key: "email-app", value: null }] },
    );
    assert.deepEqual(
      await googleRealtimeAnswer(makeSocket(), "gemini-4-live", "plan", AbortSignal.timeout(2000), undefined, undefined, undefined, "plan"),
      { steps: [{ kind: "open", target: "Notes" }] },
    );
    await assert.rejects(googleRealtimeAnswer(makeSocket(), "gemini-4-live", "cancel", AbortSignal.timeout(100)), /timeout/i);
    await assert.rejects(googleRealtimeAnswer(makeSocket(), "gemini-4-live", "drop", AbortSignal.timeout(2000)), /disconnected/);
    await assert.rejects(googleRealtimeAnswer(makeSocket(), "gemini-4-live", "quota", AbortSignal.timeout(2000)), /quota or billing/i);
    assert.ok(headersSeen.every(key => key === "synthetic-key"));
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("Google Realtime asks again on the same socket after a turn without a tool call", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { googleRealtimeAnswer } = await import("../src/bob-master/google-realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "ws://127.0.0.1:" + address.port;
  let connections = 0;
  server.on("connection", client => {
    connections++;
    let mode = "";
    let turn = 0;
    client.on("message", data => {
      const msg = JSON.parse(data.toString());
      if (msg.setup) {
        assert.match(msg.setup.systemInstruction.parts[0].text, /structured JSON backend/);
        client.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      turn++;
      const text = msg.clientContent.turns[0].parts[0].text as string;
      if (turn === 1) {
        mode = text.includes("recover") ? "recover" : "fail";
        client.send(JSON.stringify({ serverContent: { turnComplete: true } }));
        return;
      }
      assert.ok(turn <= (mode === "recover" ? 2 : 4));
      assert.match(text, /Call submit_plan once now/);
      if (mode === "recover") {
        client.send(JSON.stringify({ toolCall: { functionCalls: [{ name: "submit_plan", args: { steps: [], reply: "ok" } }] } }));
      } else {
        client.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });
  try {
    const makeSocket = () => new WebSocket(url, { headers: { "x-goog-api-key": "synthetic-key" } });
    assert.deepEqual(
      await googleRealtimeAnswer(makeSocket(), "gemini-4-live", "recover", AbortSignal.timeout(2000), undefined, undefined, undefined, "plan"),
      { steps: [], reply: "ok" },
    );
    await assert.rejects(
      googleRealtimeAnswer(makeSocket(), "gemini-4-live", "fail", AbortSignal.timeout(2000), undefined, undefined, undefined, "plan"),
      /complete action/,
    );
    assert.equal(connections, 2);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("each answer of Gemini has a form of its own, and named values come as pairs", async () => {
  const { extractGeminiToolArgs, geminiLiveTools, geminiToolNameFor } = await import("../src/bob-master/schemas.js");
  for (const [schema, name] of [["plan", "submit_plan"], ["learn", "submit_flow"], ["export", "submit_export"], ["interact", "submit_interact"], ["table", "submit_table"], ["email", "submit_email"]] as const) {
    assert.equal(geminiToolNameFor(schema), name);
    // Every form counts against the limit per minute, so a question comes with its own and no other.
    assert.deepEqual(JSON.stringify(geminiLiveTools(schema)).match(/submit_[a-z]+/g), [name]);
  }
  // Written as JSON inside a string, an answer with an apostrophe was often lost on the way.
  const joke = { reply: "Why don't they? They'd rather not." };
  assert.deepEqual(extractGeminiToolArgs({ name: "submit_plan", args: joke }, "plan"), joke);
  assert.deepEqual(extractGeminiToolArgs({ name: "submit_plan", args: { steps: [{ kind: "flow", id: "a", values: [{ name: "input", value: "paper boats" }] }, { kind: "open", target: "Notes" }] } }, "plan"),
    { steps: [{ kind: "flow", id: "a", values: { input: "paper boats" } }, { kind: "open", target: "Notes" }] });
  assert.deepEqual(extractGeminiToolArgs({ name: "submit_flow", args: { say: "Add a task", values: [{ name: "task", said: "water the plants", ask: "What is the task?" }] } }, "learn"),
    { say: "Add a task", values: { task: { said: "water the plants", ask: "What is the task?" } } });
  assert.deepEqual(extractGeminiToolArgs({ name: "submit_flow", args: { skip: true, say: "" } }, "learn"), { skip: true });
  assert.deepEqual(extractGeminiToolArgs({ name: "submit_export", args: { query: "origami", quantity: "ten" } }, "export"), { query: "origami", quantity: "ten" });
});

test("an answer that Gemini begins to say aloud is cut off and asked for in the form", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { googleRealtimeAnswer } = await import("../src/bob-master/google-realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const asked: string[] = [];
  server.on("connection", client => {
    const tell = (...messages: object[]) => { for (const message of messages) client.send(JSON.stringify(message)); };
    const sound = { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AAAA" } }] } } };
    const cut = [sound, { serverContent: { interrupted: true } }, { serverContent: { turnComplete: true } }];
    const form = { toolCall: { functionCalls: [{ name: "submit_interact", args: { kind: "done", reply: "Selected." } }] } };
    client.on("message", data => {
      const msg = JSON.parse(data.toString());
      if (msg.setup) return tell({ setupComplete: {} });
      asked.push(msg.clientContent.turns[0].parts[0].text);
      const always = asked[0].includes("always");
      if (asked.length === 1) tell(sound);
      else if (asked.length < (always ? 4 : 3)) tell(...cut, sound);
      else tell(...cut, ...(always ? [sound, sound] : []), form);
    });
  });
  try {
    let others = 0;
    const answer = (prompt: string, form: "interact" | "moves" = "interact") => {
      [asked.length, others] = [0, 0];
      const socket = new WebSocket("ws://127.0.0.1:" + address.port, { headers: { "x-goog-api-key": "synthetic-key" } });
      return googleRealtimeAnswer(socket, "gemini-4-live", prompt, AbortSignal.timeout(2000), undefined, undefined, undefined, form, undefined, () => { others++; });
    };
    assert.deepEqual(await answer("twice"), { kind: "done", reply: "Selected." });
    assert.deepEqual([asked.length, others], [3, 0]);
    assert.match(asked[2], /Do not speak\. Call submit_interact once now/);
    // One that goes on speaking is heard out, since its form may come after the words, and the next model is asked beside it, once.
    assert.deepEqual(await answer("always"), { kind: "done", reply: "Selected." });
    assert.deepEqual([asked.length, others], [4, 1]);
    // About a picture the next one is asked at the first sound.
    await answer("twice", "moves");
    assert.deepEqual([asked.length, others], [3, 1]);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("an answer that Gemini wrote its thoughts into is none, and is asked for again", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { askTwice } = await import("../src/bob-master/output.js");
  const { googleRealtimeAnswer } = await import("../src/bob-master/google-realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const email = { subject: "Boats", text: "Two boats.", held: false, to: [] }, thought = { ...email, text: "<ctrl94>thought\nTwo links. Make it shorter?\n<ctrl95>Two boats." };
  let forms: (object | undefined)[] = [];
  server.on("connection", client => client.on("message", data => {
    const { setup } = JSON.parse(data.toString()), form = setup ? undefined : forms.shift();
    client.send(JSON.stringify(setup ? { setupComplete: {} } : form ? { toolCall: { functionCalls: [{ name: "submit_email", args: form }] } } : { serverContent: { turnComplete: true } }));
  }));
  const ask = () => askTwice(() => googleRealtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), "gemini-4-live", "Write it.", AbortSignal.timeout(2000), undefined, undefined, undefined, "email"));
  try {
    forms = [thought, email];
    assert.deepEqual(await ask(), email);
    forms = [thought, thought];
    await assert.rejects(ask(), /wrote what it thinks into its answer/);
    // Asked through all the models, the next one answers it, also where the first never fills in its form.
    const { withinLimits } = await import("../src/bob-master/google-realtime.js");
    for (const given of [[thought, email], [undefined, undefined, undefined, undefined, email]]) {
      const models: string[] = [];
      forms = given;
      assert.deepEqual(await withinLimits("gemini-4-live", "thinks", (model, over) => {
        models.push(model);
        return googleRealtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), model, "Write it.", AbortSignal.any([over, AbortSignal.timeout(2000)]), undefined, undefined, undefined, "email");
      }), email);
      assert.deepEqual(models, ["gemini-4-live", "gemini-3.8-live"]);
    }
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("another Gemini Live model goes on when one reaches its limit per minute", async () => {
  const { closeReason, withinLimits } = await import("../src/bob-master/google-realtime.js");
  const limit = () => closeReason(1011, Buffer.from("You exceeded your current quota, please check your plan and billing details."));
  const asked: string[] = [];
  const ask = (full: string[]) => (model: string) => {
    asked.push(model);
    return full.includes(model) ? Promise.reject(limit()) : Promise.resolve(model);
  };
  assert.equal(await withinLimits("gemini-3.8-live", "one", ask(["gemini-3.8-live"])), "gemini-4-live");
  // The one at its limit is left alone for a minute, and another key has a limit of its own.
  assert.equal(await withinLimits("gemini-3.8-live", "one", ask([])), "gemini-4-live");
  assert.equal(await withinLimits("gemini-3.8-live", "two", ask([])), "gemini-3.8-live");
  assert.deepEqual(asked.splice(0), ["gemini-3.8-live", "gemini-4-live", "gemini-4-live", "gemini-3.8-live"]);
  // With every model at its limit Bob waits, tells the person so and asks the chosen model again, for about a minute.
  const { onWait } = await import("../src/bob-master/output.js");
  const all = ["gemini-4-live", "gemini-3.8-live", "gemini-3.1-flash-live-preview", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"], waits: number[] = [];
  const unheard = onWait(ms => waits.push(ms));
  try {
    assert.equal(await withinLimits("gemini-4-live", "two", model => ask(asked.length < all.length + 1 ? all : [])(model), undefined, 10, 5_000), "gemini-4-live");
    assert.deepEqual([asked.splice(0), waits.splice(0)], [[...all, "gemini-4-live", "gemini-4-live"], [10, 10]]);
    await assert.rejects(withinLimits("gemini-4-live", "four", ask(all), undefined, 200, 300), /quota or billing.*ask again in a minute/i);
    assert.deepEqual([asked.splice(0), waits.splice(0)], [[...all, "gemini-4-live"], [200]]);
    // Words that take the request back end the wait too.
    await assert.rejects(withinLimits("gemini-4-live", "four", ask(all), AbortSignal.timeout(20), 5_000, 9_000), { name: "AbortError" });
    // About a picture the quicker text model is asked before the other.
    asked.length = 0;
    await assert.rejects(withinLimits("gemini-4-live", "five", ask(all), undefined, 200, 100, true), /quota or billing/);
    assert.deepEqual(asked.splice(0), [...all.slice(0, 3), ...all.slice(3).reverse()]);
  } finally { unheard(); }
  // Any other failure is none of its business.
  await assert.rejects(withinLimits("gemini-4-live", "three", () => Promise.reject(closeReason(1008, Buffer.from("")))), /rejected the key/);
});

test("a text model fills in the same form once the live ones are at their limit", async () => {
  const { closeReason, googleTextAnswer, withinLimits } = await import("../src/bob-master/google-realtime.js");
  const given: { url?: string; key: unknown; body: any }[] = [];
  let answers: { status?: number; body: unknown; after?: number }[] = [];
  const answer = (name: string, args: object) => ({ body: { candidates: [{ content: { parts: [{ text: "Here it is." }, { functionCall: { name, args } }] } }] } });
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    given.push({ url: request.url, key: request.headers["x-goog-api-key"], body: JSON.parse(Buffer.concat(parts).toString()) });
    const { status = 200, body, after = 0 } = answers.shift()!;
    setTimeout(() => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body)), after);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/models/";
  const ask = (silent?: () => void) => googleTextAnswer("gemini-3.5-flash-lite", "a-key", "Is it ready?", AbortSignal.timeout(9_000), undefined, "aGk=", "readWindow", silent, url);
  try {
    const told = { seen: "No problems found", answered: true, reply: "Yes, it is ready." };
    answers = [answer("submit_window", told)];
    assert.deepEqual(await ask(), told);
    const [{ url: path, key, body }] = given;
    assert.deepEqual([path, key], ["/models/gemini-3.5-flash-lite:generateContent", "a-key"]);
    assert.deepEqual(body.contents[0].parts, [{ text: "Is it ready?" }, { inlineData: { mimeType: "image/jpeg", data: "aGk=" } }]);
    assert.deepEqual([body.tools[0].functionDeclarations.map((form: { name: string }) => form.name), body.toolConfig.functionCallingConfig.mode], [["submit_window"], "ANY"]);
    // A slow one has the next asked beside it.
    let silent = 0;
    answers = [{ ...answer("submit_window", told), after: 2_800 }];
    assert.deepEqual(await ask(() => { silent++; }), told);
    assert.equal(silent, 1);
    // Google names the limit where it answers in writing: on its free tier the person can do something about it.
    const full = { status: 429, body: { error: { message: "You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 15" } } };
    answers = [full, { status: 503, body: { error: { message: "The model is overloaded." } } }, { body: { candidates: [] } }];
    await assert.rejects(ask(), /free tier.*Turn on billing/);
    await assert.rejects(ask(), /disconnected/);
    await assert.rejects(ask(), /no answer/);
    answers = [full, answer("submit_window", told)];
    assert.deepEqual(await withinLimits("gemini-4-live", "text", model => model.includes("live") ? Promise.reject(closeReason(1011, Buffer.from("You exceeded your current quota"))) : ask()), told);
  } finally { server.close(); }
});

test("another Gemini Live model is asked beside one that says nothing, and the first answer counts", async () => {
  const { WebSocket, WebSocketServer } = await import("ws");
  const { googleRealtimeAnswer, withinLimits } = await import("../src/bob-master/google-realtime.js");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const asked: string[] = [];
  // How long each model takes with its answer. One that is not listed says nothing at all.
  let takes: Record<string, number> = {}, heard = false;
  server.on("connection", client => {
    let model = "";
    client.on("message", data => {
      const { setup, clientContent } = JSON.parse(data.toString());
      if (setup) { model = setup.model.slice("models/".length); asked.push(model); client.send(JSON.stringify({ setupComplete: {} })); }
      else if (clientContent && model in takes) {
        const noise = heard ? setInterval(() => client.send(JSON.stringify({ serverContent: {} })), 100) : undefined;
        client.once("close", () => clearInterval(noise));
        setTimeout(() => client.send(JSON.stringify({ toolCall: { functionCalls: [{ name: "submit_decision", args: { kind: "press", index: asked.indexOf(model) } }] } })), takes[model]);
      }
    });
  });
  const ask = () => withinLimits("gemini-4-live", "silent", (model, over, silent) =>
    googleRealtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), model, "What now?", AbortSignal.any([over, AbortSignal.timeout(3000)]),
      undefined, undefined, undefined, "interact", 300, silent));
  try {
    // One that is only slow still answers first, and is asked first the next time too.
    takes = { "gemini-4-live": 500, "gemini-3.8-live": 1500 };
    assert.deepEqual(await ask(), { kind: "press", index: 0 });
    assert.deepEqual(asked.splice(0), ["gemini-4-live", "gemini-3.8-live"]);
    await delay(50);
    assert.equal(server.clients.size, 0, "the line that is not needed any more stays open");
    takes = { "gemini-3.8-live": 0 };
    assert.deepEqual(await ask(), { kind: "press", index: 1 });
    assert.deepEqual(asked.splice(0), ["gemini-4-live", "gemini-3.8-live"]);
    // The silent one is left alone for a minute.
    assert.deepEqual(await ask(), { kind: "press", index: 0 });
    assert.deepEqual(asked.splice(0), ["gemini-3.8-live"]);
    // About a picture the whole time counts, also where something comes all the time.
    [takes, heard] = [{ "gemini-4-live": 9_000, "gemini-3.8-live": 0 }, true];
    const from = Date.now();
    assert.deepEqual(await withinLimits("gemini-4-live", "slow", (model, over, silent) =>
      googleRealtimeAnswer(new WebSocket("ws://127.0.0.1:" + address.port), model, "What does it show?", AbortSignal.any([over, AbortSignal.timeout(5000)]),
        undefined, undefined, undefined, "readWindow", 300, silent)), { kind: "press", index: 1 });
    assert.deepEqual([asked.splice(0), Date.now() - from < 4_500], [["gemini-4-live", "gemini-3.8-live"], true]);
  } finally { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); }
});

test("a Gemini Live model that fails beside a silent one hands on, and the last failure is the one told", async () => {
  const { withinLimits } = await import("../src/bob-master/google-realtime.js");
  const asked: string[] = [];
  const ask = (last: () => Promise<string>) => withinLimits("gemini-4-live", "fails", (model, _over, silent) => {
    asked.push(model);
    if (model === "gemini-4-live") { silent(); return new Promise(() => undefined); }
    return model === "gemini-3.8-live" ? Promise.reject(new Error("disconnected")) : last();
  });
  assert.equal(await ask(() => Promise.resolve("done")), "done");
  assert.deepEqual(asked, ["gemini-4-live", "gemini-3.8-live", "gemini-3.1-flash-live-preview"]);
  // A text model whose answer never comes gets a second try once the others have refused, and is asked again the next time: slow is not at its limit.
  const { closeReason } = await import("../src/bob-master/google-realtime.js");
  const hung = () => withinLimits("gemini-4-live", "hangs", (model, _over, silent) => {
    asked.push(model);
    if (model !== "gemini-3.5-flash-lite") return Promise.reject(closeReason(1011, Buffer.from("You exceeded your current quota")));
    if (asked.filter(one => one === model).length > 1) return Promise.resolve("done");
    silent();
    return new Promise(() => undefined);
  });
  asked.length = 0;
  assert.equal(await hung(), "done");
  assert.deepEqual(asked.splice(0).slice(3), ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]);
  assert.equal(await hung(), "done");
  assert.deepEqual(asked, ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite"]);
  // With nobody left who may still answer, the request ends.
  await assert.rejects(withinLimits("gemini-4-live", "ends", (model, _over, silent) => {
    if (model !== "gemini-4-live") return Promise.reject(new Error("no answer from " + model));
    silent();
    return new Promise((_, reject) => setTimeout(() => reject(new Error("gave up")), 50));
  }), /gave up/);
});
