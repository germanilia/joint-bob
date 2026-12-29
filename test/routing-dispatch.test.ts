import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type WebSocket from "ws";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { openChat, waitFor } from "./queued-prompt-harness.js";
import { kiroV3SessionFixture } from "./kiro-v3-fixture.js";
import { openNodeDatabase } from "../src/node-database.js";

// Drives the full difficulty-routing path against a real server: the Kiro harness
// runs on a synthetic ACP fixture, the TypeSafe classifier against a local fake
// endpoint, and the API key comes from the System AI decision credential: the only
// admin-owned TypeSafe account, never the project's attachments.
const kiroFixture = `#!/usr/bin/env node
${kiroV3SessionFixture}
if (process.argv.includes("--version") || process.argv.includes("whoami")) process.exit(0);
if (process.argv.includes("--list-models")) {
  const fs = require("node:fs");
  if (fs.existsSync(require("node:path").join(process.env.KIRO_HOME || "", "fixture-no-models"))) process.exit(1);
  process.stdout.write(JSON.stringify({ models: [{ model_id: "default", model_name: "Fixture default" }, { model_id: "big", model_name: "Fixture big" }] }));
  process.exit(0);
}
const readline = require("node:readline");
const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
const notify = update => send({jsonrpc:"2.0",method:"session/update",params:{sessionId:"native-fixed",update}});
const rl = readline.createInterface({input:process.stdin});
rl.on("line", line => {
  const request = JSON.parse(line);
  if (request.method === "initialize") return send({jsonrpc:"2.0",id:request.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  if (request.method === "session/new") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,"native-fixed")});
  if (request.method === "session/load") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,request.params.sessionId)});
  if (request.method === "session/prompt") {
    notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"done\\nBOB_GOAL_COMPLETE"}});
    return send({jsonrpc:"2.0",id:request.id,result:{stopReason:"end_turn"}});
  }
});
rl.on("close", () => process.exit(0));
`;

let answer: { level: number; confidence: number } | { none: true; confidence: number } | { error: true } = { level: 7, confidence: 0.9 };
const classifierRequests: unknown[] = [];

function classifierResponse(request: unknown): Record<string, unknown> {
  if ("error" in answer) return {};
  const question = (request as { questions?: { complexity?: { type?: string } } })?.questions?.complexity;
  if ("none" in answer) return { answers: { complexity: { type: "choice", choice: "none", confidence: answer.confidence, probabilities: { none: 1 } } } };
  if (question?.type === "choice") return { answers: { complexity: { type: "choice", choice: `level_${answer.level}`, confidence: answer.confidence, probabilities: { [`level_${answer.level}`]: 1 } } } };
  const probabilities: Record<string, number> = {};
  for (let index = 0; index < 10; index += 1) probabilities[String(index)] = index + 1 === answer.level ? 1 : 0;
  return { answers: { complexity: { type: "score", score: answer.level - 1, confidence: answer.confidence, probabilities } }, usage: { input_tokens: 10, output_tokens: 1 } };
}

let root: string;
let environment: DevEnvironment;
let node: SeededNode;
let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
let session: SignedIn;
let classifierEndpoint: Server;
let sockets: WebSocket[] = [];
let projectId = "";
let secretAccountId = "";

async function installClaudeFixture(executable: string) {
  await writeFile(executable, `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const signedIn = fs.existsSync(${JSON.stringify(path.join(root, "claude-signed-in"))});
if (args[0] === "--version") { console.log("2.1.0 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: signedIn, subscriptionType: signedIn ? "max" : null })); process.exit(signedIn ? 0 : 1); }
let input = "";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  if (!signedIn) process.exit(1);
  const send = value => console.log(JSON.stringify(value));
  if (input.includes('"request_id":"models"')) {
    send({ type: "control_response", response: { request_id: "models", response: { models: [{ value: "opus", displayName: "Fixture Opus", supportsEffort: true, supportedEffortLevels: ["high", "xhigh", "max"] }, ...(fs.existsSync(${JSON.stringify(path.join(root, "claude-offer-sonnet"))}) ? [{ value: "sonnet", displayName: "Fixture Sonnet" }] : [])] } } });
    return;
  }
  fs.appendFileSync(${JSON.stringify(path.join(root, "claude-prompts"))}, input);
  const sessionId = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
  const model = args[args.indexOf("--model") + 1];
  if (fs.existsSync(${JSON.stringify(path.join(root, "claude-reject-opus"))})) {
    fs.appendFileSync(${JSON.stringify(path.join(root, "claude-model-attempts"))}, model + "\\n");
    if (model === "opus") {
      send({ type: "system", subtype: "init", session_id: sessionId });
      if (fs.existsSync(${JSON.stringify(path.join(root, "claude-partial-output"))})) {
        send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Already started" }] } });
      }
      send({ type: "result", subtype: "error_during_execution", session_id: sessionId, is_error: true, errors: ["Model not found: opus"] });
      process.exitCode = 1;
      return;
    }
  }
  const directory = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude"), "projects", process.cwd().replace(/[^a-zA-Z0-9-]/g, "-"));
  fs.mkdirSync(directory, { recursive: true });
  const record = (type, message) => fs.appendFileSync(path.join(directory, sessionId + ".jsonl"), JSON.stringify({ type, sessionId, cwd: process.cwd(), timestamp: new Date().toISOString(), message }) + "\\n");
  record("user", { role: "user", content: input });
  const message = { role: "assistant", content: [{ type: "text", text: "Claude done." }] };
  record("assistant", message);
  send({ type: "system", subtype: "init", session_id: sessionId });
  send({ type: "assistant", message });
  send({ type: "result", subtype: "success", session_id: sessionId, result: "Claude done.", is_error: false });
});
`);
  await chmod(executable, 0o700);
}

async function waitForRows<T>(read: () => T[], minimum = 2): Promise<T[]> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const rows = read();
    if (rows.length >= minimum) return rows;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return read();
}

function routingEvents(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return messages.filter((message) => message.type === "promptRouted");
}

/** Waits for the n-th dispatched user prompt to finish, successful or not. */
async function completed(messages: Array<Record<string, unknown>>, count: number): Promise<void> {
  await waitFor(messages, () => messages.filter((message) => message.type === "promptCompleted" || message.type === "promptFailed").length >= count);
  assert.ok(!messages.some((message) => message.type === "promptFailed"), `prompt failed: ${JSON.stringify(messages.filter((message) => message.type === "error" || message.type === "promptFailed"))}`);
}

let configId = "";

async function updateSelectedPolicy(policy: Record<string, unknown>): Promise<void> {
  const updated = await api(node, session, "PUT", `/routing-configs/${configId}`, { policy });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "routing-dispatch-"));
  environment = await seedDevEnvironment(root, 1);
  node = environment.nodes[0];
  const executable = path.join(environment.home, "bin", "kiro-fixture");
  const configPath = path.join(environment.home, ".kiro");
  const sessionPath = path.join(configPath, "sessions");
  await Promise.all([mkdir(path.dirname(executable), { recursive: true }), mkdir(sessionPath, { recursive: true })]);
  await writeFile(executable, kiroFixture);
  await chmod(executable, 0o700);
  classifierEndpoint = createServer((request, response) => {
    if ("error" in answer) { response.writeHead(500); response.end("{}"); return; }
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      let parsed: unknown = null;
      try { parsed = JSON.parse(body); } catch { /* malformed requests are recorded as null */ }
      classifierRequests.push(parsed);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(classifierResponse(parsed)));
    });
  });
  await new Promise<void>((resolve) => classifierEndpoint.listen(0, "127.0.0.1", resolve));
  const classifierPort = (classifierEndpoint.address() as { port: number }).port;
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  const now = new Date().toISOString();
  const save = db.prepare("INSERT INTO node_settings (key, value, is_secret, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  save.run("kiro.executable", executable, now);
  save.run("kiro.configPath", configPath, now);
  save.run("kiro.sessionPath", sessionPath, now);
  const claude = path.join(environment.home, "bin", "claude-fixture");
  await installClaudeFixture(claude);
  await mkdir(path.join(environment.home, ".claude"), { recursive: true });
  save.run("claude.executable", claude, now);
  save.run("claude.configPath", path.join(environment.home, ".claude"), now);
  db.close();
  server = await startDevNode(environment, node, { JOINT_BOB_TYPESAFE_ENDPOINT: `http://127.0.0.1:${classifierPort}/v1/systemone` });
  session = await signIn(environment, node);
  const project = projectNamed(node, "Joint Bob");
  projectId = project.id;
  const account = await api<{ account: { id: string } }>(node, session, "POST", "/secrets/accounts", { label: "routing-test", provider: "custom", variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: "test-key" }] });
  assert.equal(account.status, 201, JSON.stringify(account.body));
  secretAccountId = account.body.account.id;
  const savedPolicy = { enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 2 }, contextMessages: 3, confidenceThreshold: 0.3, harnesses: { kiro: { levels: { "1": { modelId: "default", thinkingLevel: "low", description: "Small obvious request" }, "8": { modelId: "big", thinkingLevel: "high", description: "Cross-component design or difficult debugging" } } } } };
  const created = await api<{ config: { id: string } }>(node, session, "POST", "/routing-configs", { name: "Dispatch routing", policy: savedPolicy });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  configId = created.body.config.id;
  const selected = await api(node, session, "PUT", "/routing-configs/selection", { configId });
  assert.equal(selected.status, 200, JSON.stringify(selected.body));
}, { timeout: 120_000 });

after(async () => {
  for (const socket of sockets) socket.close();
  if (server) await stopDevNode(server);
  await new Promise<void>((resolve) => classifierEndpoint.close(() => resolve()));
  if (root) await rm(root, { recursive: true, force: true });
});

test("difficulty routing maps a classified prompt to the policy model and honours cadence and manual picks", { timeout: 120_000 }, async () => {
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));

  answer = { level: 8, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "first prompt", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  let events = routingEvents(chat.messages);
  assert.equal(events.length, 1, "first prompt must be evaluated");
  assert.equal(events[0].level, 8);
  assert.equal(events[0].mapped, true);
  assert.equal(events[0].modelId, "big");
  assert.equal(events[0].thinkingLevel, "high");
  assert.ok(classifierRequests.some((request) => JSON.stringify((request as { questions?: { complexity?: { criteria?: Record<string, unknown> } } })?.questions?.complexity?.criteria) === JSON.stringify({ level_1: "Small obvious request", level_8: "Cross-component design or difficult debugging", none: "None of the configured options fits. Keep the conversation's current model and reasoning." })), "Jev must receive only the active harness's described options");

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "second prompt", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).length, 1, "second prompt is not an evaluation point with n=2");

  answer = { level: 1, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "third prompt", requestId: randomUUID() }));
  await completed(chat.messages, 3);
  events = routingEvents(chat.messages);
  assert.equal(events.length, 2, "third prompt is the next evaluation point");
  assert.equal(events[1].level, 1);
  assert.equal(events[1].mapped, true, "the classifier can select only a configured level");
  assert.equal(events[1].modelId, "default", "the selected configured level maps exactly");
  assert.equal(events[1].thinkingLevel, "low");
  const classifiedContext = String((classifierRequests.at(-1) as { state?: unknown })?.state ?? "");
  assert.doesNotMatch(classifiedContext, /first prompt/, "the configured context window drops older conversation messages");
  assert.match(classifiedContext, /User:\nsecond prompt/);
  assert.match(classifiedContext, /Assistant:\ndone/);
  assert.match(classifiedContext, /User:\nthird prompt/);

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "manual pick off cadence", requestId: randomUUID(), queueSettings: { harnessId: "kiro", provider: "kiro", modelId: "default", reasoning: "low" } }));
  await completed(chat.messages, 4);
  assert.equal(routingEvents(chat.messages).length, 2, "a manual per-prompt pick must not be routed");

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "manual pick on cadence", requestId: randomUUID(), queueSettings: { harnessId: "kiro", provider: "kiro", modelId: "default", reasoning: "low" } }));
  await completed(chat.messages, 5);
  assert.equal(routingEvents(chat.messages).length, 2, "manual wins at an evaluation point and consumes it");
  chat.socket.send(JSON.stringify({ type: "prompt", message: "after manual", requestId: randomUUID() }));
  await completed(chat.messages, 6);
  assert.equal(routingEvents(chat.messages).length, 2, "the next prompt after a consumed point is not due");

  answer = { level: 7, confidence: 0.05 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "unsure prompt", requestId: randomUUID() }));
  await completed(chat.messages, 7);
  events = routingEvents(chat.messages);
  assert.equal(events.length, 3, "ordinal 7 is due again");
  assert.equal(events[2].skipped, "low confidence", `expected a low-confidence skip, got ${JSON.stringify(events[2])}`);
  assert.equal(events[2].fallback, "harness default", "low confidence falls back to the harness default, not the previous pick");
  assert.equal(events[2].modelId, "default");
  assert.equal(events[2].thinkingLevel, "medium", "the previous per-prompt pick used low; the Kiro default is medium");

  answer = { none: true, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "not due before escape", requestId: randomUUID() }));
  await completed(chat.messages, 8);
  chat.socket.send(JSON.stringify({ type: "prompt", message: "none of the tiers fit", requestId: randomUUID() }));
  await completed(chat.messages, 9);
  events = routingEvents(chat.messages);
  assert.equal(events[3].skipped, "no suitable mapping");
  assert.equal(events[3].fallback, "harness default", "the classifier escape returns to the harness default, like low confidence");

  const unmapped = await api(node, session, "PUT", `/routing-configs/${configId}`, {
    policy: { enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 1 }, confidenceThreshold: 0.3, harnesses: {} },
  });
  assert.equal(unmapped.status, 200, JSON.stringify(unmapped.body));
  const fresh = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(fresh.socket);
  await waitFor(fresh.messages, () => fresh.messages.some((message) => message.type === "ready"));
  answer = { level: 5, confidence: 0.9 };
  fresh.socket.send(JSON.stringify({ type: "prompt", message: "nothing mapped", requestId: randomUUID() }));
  await completed(fresh.messages, 1);
  const unmappedEvents = routingEvents(fresh.messages);
  assert.equal(unmappedEvents.length, 1);
  assert.equal(unmappedEvents[0].mapped, false, "a harness with no mapped levels keeps the conversation model");
  const restored = await api(node, session, "PUT", `/routing-configs/${configId}`, {
    policy: { enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 2 }, confidenceThreshold: 0.3, harnesses: { kiro: { levels: { "1": { modelId: "default", thinkingLevel: "low", description: "Small obvious request" }, "8": { modelId: "big", thinkingLevel: "high", description: "Cross-component design or difficult debugging" } } } } },
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
});

test("a missing key or a failing classifier falls back to conversation settings", { timeout: 120_000 }, async () => {
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));

  answer = { error: true };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "classifier down", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  let events = routingEvents(chat.messages);
  assert.equal(events.length, 1);
  assert.equal(events[0].skipped, "classifier failed");

  const removed = await api(node, session, "DELETE", `/secrets/accounts/${secretAccountId}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "not due yet", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).length, 1, "ordinal 2 is not an evaluation point");
  chat.socket.send(JSON.stringify({ type: "prompt", message: "no key", requestId: randomUUID() }));
  await completed(chat.messages, 3);
  events = routingEvents(chat.messages);
  assert.equal(events.length, 2);
  assert.equal(events[1].skipped, "decision model unavailable", "no System AI key and no relay lending one");
});

test("bob-auto is the default and an explicit pick pauses classifier control until bob-auto returns", { timeout: 120_000 }, async () => {
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));
  const ready = chat.messages.find((message) => message.type === "ready") as { routing?: { active: boolean; mode: string } };
  assert.equal(ready.routing?.active, true, "the ready payload must report active routing");
  assert.equal(ready.routing?.mode, "auto", "new conversations start under Bob auto");

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "auto prompt", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  assert.equal(routingEvents(chat.messages).length, 1, "auto mode routes the first prompt");

  chat.socket.send(JSON.stringify({ type: "setModel", provider: "kiro", modelId: "default" }));
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "routingMode"));
  const manual = chat.messages.find((message) => message.type === "routingMode") as { mode: string; active: boolean };
  assert.equal(manual.mode, "manual", "an explicit model pick switches the conversation to manual");

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "manual prompt", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).length, 1, "manual mode must not route, even at a due ordinal");
  chat.socket.send(JSON.stringify({ type: "prompt", message: "still manual", requestId: randomUUID() }));
  await completed(chat.messages, 3);
  assert.equal(routingEvents(chat.messages).length, 1, "manual mode keeps holding");

  chat.socket.send(JSON.stringify({ type: "setModel", modelId: "bob-auto" }));
  await waitFor(chat.messages, () => chat.messages.filter((message) => message.type === "routingMode").length >= 2);
  const back = chat.messages.filter((message) => message.type === "routingMode").at(-1) as { mode: string };
  assert.equal(back.mode, "auto", "bob-auto returns the conversation to classifier control");

  answer = { level: 7, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "auto again", requestId: randomUUID() }));
  await completed(chat.messages, 4);
  assert.equal(routingEvents(chat.messages).length, 2, "auto mode resumes routing");
});

test("switching the active configuration re-evaluates on the next turn even after a first-message evaluation", { timeout: 120_000 }, async () => {
  // The earlier test deleted the only system TypeSafe account; add a fresh one (attached to nothing).
  const account = await api<{ account: { id: string } }>(node, session, "POST", "/secrets/accounts", { label: "routing-switch", provider: "custom", variables: [{ name: "TYPESAFE_AI_API_KEY", kind: "value", value: "test-key" }] });
  assert.equal(account.status, 201, JSON.stringify(account.body));
  // A first-message configuration has already consumed its evaluation point on the
  // conversation above; switching to another named configuration must take effect on
  // the very next user turn instead of waiting for a cadence point that never comes.
  const firstMessagePolicy = {
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "first-message" }, contextMessages: 3, confidenceThreshold: 0.3,
    harnesses: { kiro: { levels: { "8": { modelId: "big", thinkingLevel: "high", description: "Cross-component design or difficult debugging" } } } },
  };
  const switcherPolicy = {
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "first-message" }, contextMessages: 3, confidenceThreshold: 0.3,
    harnesses: { kiro: { levels: { "1": { modelId: "default", thinkingLevel: "low", description: "Small obvious request" } } } },
  };
  const first = await api<{ config: { id: string } }>(node, session, "POST", "/routing-configs", { name: "First message A", policy: firstMessagePolicy });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const switcher = await api<{ config: { id: string } }>(node, session, "POST", "/routing-configs", { name: "First message B", policy: switcherPolicy });
  assert.equal(switcher.status, 201, JSON.stringify(switcher.body));
  const previousConfigId = configId;
  configId = first.body.config.id;
  await updateSelectedPolicy(firstMessagePolicy);
  await api(node, session, "PUT", "/routing-configs/selection", { configId: first.body.config.id });

  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));

  answer = { level: 8, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "first under config A", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  assert.equal(routingEvents(chat.messages).length, 1, "the first prompt evaluates under configuration A");
  assert.equal(routingEvents(chat.messages)[0].modelId, "big");

  chat.socket.send(JSON.stringify({ type: "prompt", message: "second under config A", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).length, 1, "first-message cadence does not re-evaluate under the same configuration");

  // Switch the node's active configuration; the next turn must evaluate again.
  configId = switcher.body.config.id;
  await updateSelectedPolicy(switcherPolicy);
  const switched = await api(node, session, "PUT", "/routing-configs/selection", { configId: switcher.body.config.id });
  assert.equal(switched.status, 200);

  answer = { level: 1, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "first under config B", requestId: randomUUID() }));
  await completed(chat.messages, 3);
  const afterSwitch = routingEvents(chat.messages);
  assert.equal(afterSwitch.length, 2, "a configuration switch re-evaluates on the next turn");
  assert.equal(afterSwitch[1].modelId, "default", "the new configuration's mapping applies");

  chat.socket.send(JSON.stringify({ type: "prompt", message: "second under config B", requestId: randomUUID() }));
  await completed(chat.messages, 4);
  assert.equal(routingEvents(chat.messages).length, 2, "the same configuration keeps its cadence afterwards");

  // An owner edit of the active configuration is a content change: the next turn re-evaluates.
  configId = switcher.body.config.id;
  await updateSelectedPolicy({ ...switcherPolicy, harnesses: { kiro: { levels: { "8": { modelId: "big", thinkingLevel: "max", description: "Cross-component design or difficult debugging" } } } } });
  answer = { level: 8, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "after edit", requestId: randomUUID() }));
  await completed(chat.messages, 5);
  const afterEdit = routingEvents(chat.messages);
  assert.equal(afterEdit.length, 3, "an edited configuration re-evaluates on the next turn");
  assert.equal(afterEdit[2].thinkingLevel, "max", "the edited mapping applies");

  await api(node, session, "PUT", "/routing-configs/selection", { configId: previousConfigId });
  await api(node, session, "DELETE", `/routing-configs/${first.body.config.id}`);
  await api(node, session, "DELETE", `/routing-configs/${switcher.body.config.id}`);
});

test("routing tries fallback models in order and records why nothing was routed", { timeout: 120_000 }, async () => {
  const fallbackPolicy = {
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 1 }, contextMessages: 3, confidenceThreshold: 0.3,
    harnesses: { kiro: { levels: {
      "6": { modelId: "not-installed", thinkingLevel: "high", description: "Complex coding", fallbacks: [{ modelId: "big", thinkingLevel: "medium" }] },
      "8": { modelId: "missing-a", thinkingLevel: "high", description: "Difficult debugging", fallbacks: [{ modelId: "missing-b", thinkingLevel: "high" }] },
    } } },
  };
  const created = await api<{ config: { id: string } }>(node, session, "POST", "/routing-configs", { name: "Fallbacks", policy: fallbackPolicy });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const previous = configId;
  await api(node, session, "PUT", "/routing-configs/selection", { configId: created.body.config.id });
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));

  answer = { level: 6, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "primary is not on this machine", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  let events = routingEvents(chat.messages);
  assert.equal(events[0].modelId, "big", "the first listed fallback runs");
  assert.equal(events[0].candidateIndex, 1);

  answer = { level: 8, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "nothing on this machine", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  events = routingEvents(chat.messages);
  assert.equal(events[1].skipped, "no candidate available");

  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  const reasons = await waitForRows(() => (db.prepare("SELECT payload FROM usage_difficulty WHERE conversation_id IN (SELECT conversation_id FROM usage_difficulty) ORDER BY occurred_at").all() as Array<{ payload: string }>)
    .map(({ payload }) => JSON.parse(payload) as { reason?: string; candidateIndex?: number; modelId?: string; decisionSource?: string })
    .filter((record) => record.reason === "no candidate available" || record.candidateIndex === 1));
  db.close();
  assert.ok(reasons.some((record) => record.reason === "no candidate available"), "the ledger stores why nothing was routed");
  const fellBack = reasons.find((record) => record.candidateIndex === 1);
  assert.equal(fellBack?.modelId, "big");
  assert.equal(fellBack?.decisionSource, "local");
  await api(node, session, "PUT", "/routing-configs/selection", { configId: previous });
  await api(node, session, "DELETE", `/routing-configs/${created.body.config.id}`);
});

test("the System AI switch turns off only the Joint Bob default", { timeout: 120_000 }, async () => {
  const named = await api<{ config: { id: string } }>(node, session, "POST", "/routing-configs", { name: "Named after switch", policy: {
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 1 }, contextMessages: 3, confidenceThreshold: 0.3,
    harnesses: { kiro: { levels: { "8": { modelId: "big", thinkingLevel: "high", description: "Difficult debugging" } } } } } });
  assert.equal(named.status, 201, JSON.stringify(named.body));
  const previous = named.body.config.id;
  const current = await api<{ system: Record<string, unknown> }>(node, session, "GET", "/system-ai");
  assert.equal(current.status, 200, JSON.stringify(current.body));
  const off = await api(node, session, "PUT", "/system-ai", { system: { ...current.body.system, routing: { enabled: false, shareWithRelay: false } } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  await api(node, session, "PUT", "/routing-configs/selection", { configId: "00000000-0000-4000-8000-000000000001" });
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new");
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));
  answer = { level: 8, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "default switched off", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  assert.equal(routingEvents(chat.messages).length, 0, "the default does not route while switched off");

  await api(node, session, "PUT", "/routing-configs/selection", { configId: previous });
  chat.socket.send(JSON.stringify({ type: "prompt", message: "named config still routes", requestId: randomUUID() }));
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).length, 1, "a named configuration is unaffected by the switch");
  await api(node, session, "PUT", "/system-ai", { system: { ...current.body.system, routing: { enabled: true, shareWithRelay: false } } });
});

test("Full Auto starts cross-agent, an explicit harness locks routing, and Full Auto can be restored", { timeout: 120_000 }, async () => {
  const selected = await api(node, session, "PUT", "/routing-configs/selection", { configId: "" });
  assert.equal(selected.status, 200);
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new", { routingScope: "all" });
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready" && message.engine === "kiro"));
  const ready = chat.messages.find((message) => message.type === "ready");
  assert.equal((ready?.routing as { scope?: string })?.scope, "all");
  const send = (message: string) => chat.socket.send(JSON.stringify({ type: "prompt", message, requestId: randomUUID() }));

  answer = { level: 8, confidence: 0.9 };
  send("Remember the project marker apple-orchard.");
  await completed(chat.messages, 1);
  assert.ok(!chat.messages.some((message) => message.type === "engineChanged"), "signed-out Claude is not a candidate");

  await writeFile(path.join(root, "claude-signed-in"), "fixture");
  chat.socket.send(JSON.stringify({ type: "setEngine", engine: "kiro" }));
  await waitFor(chat.messages, () => chat.messages.some(message => message.type === "routingMode" && message.scope === "harness" && message.mode === "auto"));
  // An old draft connection can reconnect while its original URL still asks for Full Auto.
  const reopened = openChat(node.url, session.cookie, projectId, "kiro:new", { sessionId: String(ready?.sessionId), routingScope: "all" });
  sockets.push(reopened.socket);
  await waitFor(reopened.messages, () => reopened.messages.some(message => message.type === "ready"));
  assert.equal((reopened.messages.find(message => message.type === "ready")?.routing as { scope?: string })?.scope, "harness");
  reopened.socket.close();
  send("Do the difficult task using Kiro only.");
  await completed(chat.messages, 2);
  assert.equal(routingEvents(chat.messages).at(-1)?.mapped, true, "the locked harness still chooses its model automatically");
  assert.ok(!chat.messages.some(message => message.type === "engineChanged"), "an explicit harness stays locked despite a much better model elsewhere");

  chat.socket.send(JSON.stringify({ type: "setRoutingScope", scope: "all" }));
  await waitFor(chat.messages, () => chat.messages.some(message => message.type === "routingMode" && message.scope === "all" && message.mode === "auto"));
  answer = { level: 4, confidence: 0.9 };
  send("Keep going on the same task.");
  await completed(chat.messages, 3);
  assert.ok(!chat.messages.some((message) => message.type === "engineChanged"), "an agent that still meets the level keeps the conversation");

  // Kiro meets level 8, so the conversation stays there; only a level its agent cannot meet moves it.
  answer = { level: 10, confidence: 0.9 };
  send("Now handle the difficult step.");
  await completed(chat.messages, 4);
  const change = chat.messages.find((message) => message.type === "engineChanged");
  assert.equal(change?.engine, "claude");
  assert.equal(change?.conversationId, chat.messages.find((message) => message.type === "ready")?.conversationId);
  assert.equal(routingEvents(chat.messages).at(-1)?.modelId, "opus");
  const handedOff = await readFile(path.join(root, "claude-prompts"), "utf8");
  assert.match(handedOff, /apple-orchard/);
  assert.match(handedOff, /Now handle the difficult step/);

  answer = { level: 4, confidence: 0.05 };
  send("Continue without changing models.");
  await completed(chat.messages, 5);
  assert.equal(routingEvents(chat.messages).at(-1)?.skipped, "low confidence");
  assert.equal(routingEvents(chat.messages).at(-1)?.fallback, undefined);
});

test("Bob Auto keeps an unrouteable Claude prompt queued and tries the next offered model after a model rejection", { timeout: 120_000 }, async () => {
  const selected = await api(node, session, "PUT", "/routing-configs/selection", { configId: "" });
  assert.equal(selected.status, 200);
  const signedIn = path.join(root, "claude-signed-in");
  const rejectOpus = path.join(root, "claude-reject-opus");
  await rm(signedIn, { force: true });
  const chat = openChat(node.url, session.cookie, projectId, "claude:new", { routingScope: "harness" });
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
  answer = { level: 10, confidence: 0.9 };
  chat.socket.send(JSON.stringify({ type: "prompt", message: "Handle the difficult task", requestId: randomUUID() }));
  await waitFor(chat.messages, () => chat.messages.some(message => message.type === "error"));
  assert.match(String(chat.messages.find(message => message.type === "error")?.error), /No authorized model is available for Bob Auto with Claude on this machine: no Claude account is signed in for this project/);
  const queued = (chat.messages.filter(message => message.type === "queuedPrompts").at(-1)?.prompts as { id: string; revision: number }[])[0];
  assert.ok(queued, "the unsent prompt stays queued");

  await writeFile(signedIn, "fixture");
  const offerSonnet = path.join(root, "claude-offer-sonnet");
  await writeFile(offerSonnet, "fixture");
  await writeFile(rejectOpus, "fixture");
  try {
    chat.socket.send(JSON.stringify({ type: "forceStartQueuedPrompt", queueId: queued.id, queueRevision: queued.revision }));
    await completed(chat.messages, 1);
    assert.deepEqual((await readFile(path.join(root, "claude-model-attempts"), "utf8")).trim().split("\n"), ["opus", "sonnet"]);
    assert.equal(routingEvents(chat.messages).at(-1)?.modelId, "sonnet");
    assert.equal(chat.messages.filter(message => message.type === "promptStarted").length, 1);
  } finally {
    await rm(offerSonnet, { force: true });
    await rm(rejectOpus, { force: true });
  }
});

test("Full Auto tries another authorized harness after a pre-output model rejection", { timeout: 120_000 }, async () => {
  await api(node, session, "PUT", "/routing-configs/selection", { configId: "" });
  await writeFile(path.join(root, "claude-signed-in"), "fixture");
  const rejectOpus = path.join(root, "claude-reject-opus");
  await writeFile(rejectOpus, "fixture");
  try {
    const chat = openChat(node.url, session.cookie, projectId, "claude:new", { routingScope: "all" });
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
    answer = { error: true };
    chat.socket.send(JSON.stringify({ type: "prompt", message: "Handle this on another available harness if needed", requestId: randomUUID() }));
    await completed(chat.messages, 1);
    assert.deepEqual(routingEvents(chat.messages).map(event => event.engine), ["claude", "kiro"]);
    assert.equal(chat.messages.filter(message => message.type === "promptStarted").length, 1);
  } finally {
    await rm(rejectOpus, { force: true });
  }
});

test("Bob Auto never replays a model rejection after the model has produced output", { timeout: 120_000 }, async () => {
  await api(node, session, "PUT", "/routing-configs/selection", { configId: "" });
  await writeFile(path.join(root, "claude-signed-in"), "fixture");
  const flags = ["claude-reject-opus", "claude-offer-sonnet", "claude-partial-output"].map(name => path.join(root, name));
  await Promise.all(flags.map(file => writeFile(file, "fixture")));
  try {
    const chat = openChat(node.url, session.cookie, projectId, "claude:new", { routingScope: "harness" });
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
    answer = { level: 10, confidence: 0.9 };
    chat.socket.send(JSON.stringify({ type: "prompt", message: "Expect a failure after the first response", requestId: randomUUID() }));
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "promptFailed"));
    assert.deepEqual(routingEvents(chat.messages).map(event => event.modelId), ["opus"]);
    assert.equal(chat.messages.filter(message => message.type === "promptStarted").length, 1);
  } finally {
    await Promise.all(flags.map(file => rm(file, { force: true })));
  }
});

test("schedules and webhooks use a Kiro-only Auto pool even when Claude is the preferred harness", { timeout: 120_000 }, async () => {
  const profile = await api<{ profile: { id: string } }>(node, session, "POST", "/provider-profiles", {
    provider: "kiro", label: "Pool Kiro", kiro: { startUrl: "https://fixture.awsapps.com/start", region: "us-east-1" },
  });
  assert.equal(profile.status, 201, JSON.stringify(profile.body));
  const pool = await api<{ pool: { id: string } }>(node, session, "POST", "/provider-profiles/pools", { name: "Kiro only", profileIds: [profile.body.profile.id], fallbackModels: {} });
  assert.equal(pool.status, 201, JSON.stringify(pool.body));
  const marked = await api<{ pool: { automation: boolean } }>(node, session, "PUT", `/provider-profiles/pools/${pool.body.pool.id}/automation`, { automation: true });
  assert.equal(marked.body.pool.automation, true, JSON.stringify(marked.body));
  const base = { target: { kind: "project", projectId, engine: "claude" }, context: "Verify the chosen pool", routingScope: "all", providerPoolId: pool.body.pool.id, runInWorktree: false };
  const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
  try {
    let webhookSecret = "";
    let webhookId = "";
    for (const trigger of ["schedule", "webhook"]) {
      answer = trigger === "schedule" ? { level: 8, confidence: 0.9 } : { error: true };
      const created = await api<{ automation: { id: string; routingScope: string }; secret: string }>(node, session, "POST", "/automations", {
        ...base, name: `Auto Kiro ${trigger}`, trigger,
        ...(trigger === "schedule" ? { schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" } } : {}),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.automation.routingScope, "all");
      const id = created.body.automation.id;
      if (trigger === "schedule") assert.equal((await api(node, session, "POST", `/automations/${id}/run`, {})).status, 200);
      else {
        webhookSecret = created.body.secret;
        webhookId = id;
        assert.equal((await fetch(`${node.url}/hooks/${webhookSecret}`, { method: "POST", body: "fixture" })).status, 202);
      }
      const [run] = await waitForRows(() => db.prepare("SELECT 1 FROM sqlite_master WHERE name='automation_executions'").get()
        ? db.prepare("SELECT engine,session_id,status,error FROM automation_executions WHERE source_id=? AND status IN ('succeeded','failed')").all(id) : [], 1);
      assert.equal(run?.status, "succeeded", JSON.stringify(run));
      assert.equal(run.engine, "kiro");
      const routed = db.prepare("SELECT payload FROM usage_difficulty WHERE session_id=?").all(run.session_id as string).map(row => JSON.parse(row.payload as string));
      assert.ok(routed.some(entry => entry.engine === "kiro" && entry.mapped === true), JSON.stringify(routed));
    }
    // The machine's own Kiro sign-in and Claude still work, but the explicitly chosen pool does not.
    await writeFile(path.join(node.dataDir, "kiro-profile-auth", profile.body.profile.id, "kiro", "fixture-no-models"), "");
    assert.equal((await fetch(`${node.url}/hooks/${webhookSecret}`, { method: "POST", body: "pool unavailable" })).status, 202);
    const [refused] = await waitForRows(() => db.prepare("SELECT error FROM automation_executions WHERE source_id=? AND status='failed'").all(webhookId), 1);
    assert.match(String(refused?.error), /selected pool has no signed-in, compatible model/);
  } finally { db.close(); }
});

test("Bob Auto logs which pool sign-in could not list its models", { timeout: 120_000 }, async () => {
  const add = async (label: string) => (await api<{ profile: { id: string } }>(node, session, "POST", "/provider-profiles", {
    provider: "kiro", label, kiro: { startUrl: "https://fixture.awsapps.com/start", region: "us-east-1" },
  })).body.profile.id;
  const broken = await add("Broken Kiro"), working = await add("Working Kiro");
  const pool = await api<{ pool: { id: string } }>(node, session, "POST", "/provider-profiles/pools", { name: "Half broken", profileIds: [broken, working], fallbackModels: {} });
  const chosen = await api(node, session, "PUT", "/provider-profiles/pool-selection", { scope: "default", scopeId: "", poolId: pool.body.pool.id });
  assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
  const brokenHome = path.join(node.dataDir, "kiro-profile-auth", broken, "kiro");
  await mkdir(brokenHome, { recursive: true });
  await writeFile(path.join(brokenHome, "fixture-no-models"), "");

  let serverLog = "";
  server!.stderr!.on("data", (chunk) => { serverLog += String(chunk); });
  answer = { level: 8, confidence: 0.9 };
  const chat = openChat(node.url, session.cookie, projectId, "kiro:new", { routingScope: "harness" });
  sockets.push(chat.socket);
  await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
  chat.socket.send(JSON.stringify({ type: "prompt", message: "Answer from the sign-in that still works", requestId: randomUUID() }));
  await completed(chat.messages, 1);
  assert.match(serverLog, new RegExp(`Routing catalogue unavailable for kiro pool member ${broken}`));
});
