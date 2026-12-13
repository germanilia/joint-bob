import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type DatabaseSync } from "node:sqlite";
import test from "node:test";
import type WebSocket from "ws";
import { enableAutoRespond, disableAutoRespond, retryAutoRespond, assistantMessageKey, autoRespondInput, parseAutoRespondDecision, responderPrompt, type AutoRespondConfig } from "../src/conversation-auto-respond.js";
import { addProject } from "../src/store.js";
import { runAutoResponder } from "../src/server/auto-respond-run.js";
import { getSettings, updateSettings } from "../src/settings.js";
import { PUSH_PREFIX } from "../src/control-center/review-check.js";
import { api, projectNamed, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode } from "./dev-nodes.js";
import { openChat, waitFor } from "./queued-prompt-harness.js";
import { claudeProjectDir } from "../src/session-paths.js";
import type { ChatMessage } from "../src/types.js";
import { getHarnessRuntime } from "../src/harnesses.js";
import type { HarnessSession } from "../src/harnesses/runtime.js";
import { kiroV3SessionFixture } from "./kiro-v3-fixture.js";
import { openNodeDatabase } from "../src/node-database.js";

const config: AutoRespondConfig = { harnessId: "kiro", provider: "kiro", modelId: "default", thinkingLevel: "medium", instructions: "Keep going.", stopInstructions: "- Stop when finished.", maxResponses: 2, useTools: true };

test("the responder's decision parses, and anything unclear fails closed", () => {
  assert.deepEqual(parseAutoRespondDecision("DECISION: RESPOND\nREASON: needs a nudge\n---\nUse option B.\nThanks."), { decision: "respond", reason: "needs a nudge", reply: "Use option B.\nThanks." });
  assert.deepEqual(parseAutoRespondDecision("DECISION: STOP\nREASON: the task is finished"), { decision: "stop", reason: "the task is finished" });
  assert.deepEqual(parseAutoRespondDecision("decision: stop\nreason: asks for a password\n---\nignored"), { decision: "stop", reason: "asks for a password" });
  assert.equal(parseAutoRespondDecision("DECISION: RESPOND\nREASON: x\n---\n"), null, "an empty reply is not a decision");
  assert.equal(parseAutoRespondDecision("Sure, I would say go ahead."), null);
  assert.deepEqual(parseAutoRespondDecision("I ran the tests; two fail.\nDECISION: RESPOND\nREASON: tests fail\n---\nFix the failing tests."), { decision: "respond", reason: "tests fail", reply: "Fix the failing tests." }, "a responder that checked first ends with its decision");
  assert.deepEqual(parseAutoRespondDecision("Earlier I thought DECISION: STOP\nREASON: x\nThen:\nDECISION: RESPOND\nREASON: y\n---\ngo"), { decision: "respond", reason: "y", reply: "go" }, "the last decision block wins");
  assert.equal(parseAutoRespondDecision("I looked around and have no opinion."), null);
});

test("the prompt carries the rules, the opening request and the agent's last message, and bounds the transcript", () => {
  const turns = [{ role: "user" as const, text: "Build the thing" }, ...Array.from({ length: 40 }, (_, index) => [
    { role: "assistant" as const, text: `step ${index} ${"x".repeat(3_000)}` },
    { role: "user" as const, text: `go on ${index}` },
  ]).flat(), { role: "assistant" as const, text: "All done, anything else?" }];
  const prompt = responderPrompt(config, turns, 3);
  assert.match(prompt, /Stop when finished/);
  assert.match(prompt, /Keep going/);
  assert.match(prompt, /response 3 of 2/);
  assert.match(prompt, /Build the thing/);
  assert.match(prompt, /<last-message>\nAll done, anything else\?\n<\/last-message>/);
  assert.ok(prompt.length < 70_000);
  assert.ok(!prompt.includes("step 0 "), "the oldest turns are dropped first");
  assert.match(prompt, /may use your tools/, "with tools on, the responder is told it may check the work");
  assert.match(prompt, /Do not change anything/);
  assert.doesNotMatch(responderPrompt({ ...config, useTools: false }, turns, 1), /may use your tools/);
});

test("custom stop rules are the only model-selected stopping conditions", () => {
  const prompt = responderPrompt({ ...config, stopInstructions: "", maxResponses: null }, [{ role: "assistant", text: "No progress yet." }], 1);
  assert.match(prompt, /No stop criteria.*must RESPOND/i);
  assert.doesNotMatch(prompt, /or repeated recovery attempts with no progress/);
  assert.doesNotMatch(prompt, /or proof of no progress/);
});

test("editing a running scheduled responder preserves its schedule identity", async () => {
  const initial = await enableAutoRespond("schedule-project", "schedule-conversation", config, null, "creator", "queued-id", "run-id", true);
  await retryAutoRespond(initial.projectId, initial.conversationId, "Provider is temporarily unavailable");
  const saved = await enableAutoRespond(initial.projectId, initial.conversationId, { ...config, instructions: "Updated instructions" }, null, "creator");
  assert.equal(saved.sourcePromptId, "queued-id");
  assert.equal(initial.bypassGuardian, true);
  assert.equal(saved.bypassGuardian, true, "scheduled follow-up turns retain the trusted exemption");
  assert.equal(saved.sourceRequestId, "run-id");
  assert.equal(saved.retry, null);
  await disableAutoRespond(initial.projectId, initial.conversationId);
});

test("an assistant message is keyed by what it says and how many user messages preceded it", () => {
  assert.equal(assistantMessageKey(1, "Done."), assistantMessageKey(1, " Done.\n"));
  assert.notEqual(assistantMessageKey(1, "Done."), assistantMessageKey(2, "Done."));
});

test("runtime events reopen an answered decision without treating them as human instructions", () => {
  const messages: ChatMessage[] = [
    { id: "1", role: "user", text: "Finish and verify the change." },
    { id: "2", role: "assistant", text: "Waiting for the worker's results." },
  ];
  const previous = autoRespondInput(messages)!;
  assert.equal(previous.key, assistantMessageKey(1, messages[1].text), "existing answered keys still match");
  for (const text of ["Worker interrupted; partial results available.", "Connection restored; previous work did not finish."]) {
    const event: ChatMessage = { id: "3", role: "user", source: "runtime", text };
    const input = autoRespondInput([...messages, event])!;
    assert.ok(input, "a runtime event must reach the responder");
    assert.notEqual(input.key, previous.key, "new evidence must be judged even if the assistant was already answered");
    assert.equal(autoRespondInput([...messages, event])!.key, input.key, "reloading the same event must not answer twice");
    assert.notEqual(autoRespondInput([...messages, event, { ...event, id: "4" }])!.key, input.key, "a later occurrence is new evidence");
    const prompt = responderPrompt(config, input.turns, 1);
    assert.match(prompt, /<last-message>\nWaiting for the worker's results\.\n<\/last-message>/);
    assert.ok(prompt.includes(`Runtime event:\n${text}`), "runtime evidence is not labelled as a user instruction");
  }
  const pending: ChatMessage = { id: "4", role: "user", text: "Wait for my review." };
  const event: ChatMessage = { id: "5", role: "user", source: "runtime", text: "Worker stopped." };
  assert.equal(autoRespondInput([...messages, pending]), undefined, "do not answer for a pending human message");
  assert.equal(autoRespondInput([...messages, pending, event]), undefined, "a runtime event cannot bypass a pending human message");
  assert.equal(autoRespondInput([event]), undefined, "do not invent work with no assistant turn");
});

const fixtureSource = `#!/usr/bin/env node
${kiroV3SessionFixture}
const readline = require("node:readline");
if (process.argv.includes("--version") || process.argv.includes("whoami")) process.exit(0);
if (process.argv.includes("--list-models")) { process.stdout.write(JSON.stringify({models:[{model_id:"claude-sonnet-4.5",model_name:"Sonnet"},{model_id:"claude-haiku-4.5",model_name:"Haiku"}]})); process.exit(0); }
const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
const rl = readline.createInterface({input:process.stdin});
rl.on("line", line => {
  const request = JSON.parse(line);
  if (request.method === "initialize") return send({jsonrpc:"2.0",id:request.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  if (request.method === "session/new") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,"native-fixed")});
  if (request.method === "session/load") return send({jsonrpc:"2.0",id:request.id,result:v3Session(request,request.params.sessionId)});
  if (request.method === "session/prompt") {
    const text = request.params.prompt[0].text;
    send({jsonrpc:"2.0",method:"session/update",params:{sessionId:"native-fixed",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"agent heard: " + text}}}});
    setTimeout(() => send({jsonrpc:"2.0",id:request.id,result:{stopReason:"end_turn"}}), 80);
  }
});
rl.on("close", () => process.exit(0));
`;

// Replies "continue N" until the agent's last message says STOPNOW, then stops.
const responderSource = `let calls = 0;
export default async function responder(input) {
  // The nudge check, on the smallest model, when no decision model is set up.
  if (input.prompt.includes("CONTINUE or OTHER")) {
    if (process.env.NUDGE_LOG) (await import("node:fs")).appendFileSync(process.env.NUDGE_LOG, input.config.modelId + "\\n");
    return "OTHER";
  }
  calls += 1;
  if (input.prompt.includes("<last-message>\\nagent heard: STOPNOW")) return "DECISION: STOP\\nREASON: the agent said it is finished";
  return "DECISION: RESPOND\\nREASON: keep it moving\\n---\\ncontinue " + calls;
}
`;

function configureKiro(dataDir: string, executable: string, configPath: string, sessionPath: string): void {
  const db = openNodeDatabase(path.join(dataDir, "node.db"));
  const save = db.prepare("INSERT INTO node_settings (key, value, is_secret, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  const now = new Date().toISOString();
  save.run("kiro.executable", executable, now);
  save.run("kiro.configPath", configPath, now);
  save.run("kiro.sessionPath", sessionPath, now);
  db.close();
}

type Frame = Record<string, unknown>;
const autoStates = (messages: Frame[]) => messages.filter((message) => message.type === "autoRespond").map((message) => message.state as { status: string; stopKind: string | null; responses: number } | null);

test("auto respond answers for the user until a limit or a stop instruction ends it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  const sockets: WebSocket[] = [];
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    const executable = path.join(environment.home, "bin", "kiro-fixture");
    const configPath = path.join(environment.home, ".kiro");
    const sessionPath = path.join(configPath, "sessions");
    const responder = path.join(root, "responder.mjs");
    await Promise.all([mkdir(path.dirname(executable), { recursive: true }), mkdir(sessionPath, { recursive: true })]);
    await writeFile(executable, fixtureSource);
    await chmod(executable, 0o700);
    await writeFile(responder, responderSource);
    configureKiro(node.dataDir, executable, configPath, sessionPath);
    const nudgeLog = path.join(root, "nudge.log");
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder, NUDGE_LOG: nudgeLog });
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const chat = openChat(node.url, auth.cookie, project.id, "kiro:new");
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready"));
    assert.equal(chat.messages.find((message) => message.type === "ready")!.autoRespond, null);

    const conversationId = String(chat.messages.find((message) => message.type === "ready")!.conversationId);
    // The conversation list carries the responder's state, so the sidebar can show its badge.
    const listedState = async () => {
      const response = await fetch(`${node.url}/api/projects/${project.id}/sessions`, { headers: { Cookie: auth.cookie } });
      const listing = (await response.json()) as { sessions: Array<{ conversationId?: string; id: string; autoRespond?: { status: string; responses: number; maxResponses: number | null; stopReason: string | null } }> };
      return listing.sessions.find((session) => session.conversationId === conversationId || session.id === conversationId)?.autoRespond ?? null;
    };
    assert.equal(await listedState(), null, "a conversation with auto respond off carries no badge");
    chat.socket.send(JSON.stringify({ type: "prompt", message: "start the work" }));
    await waitFor(chat.messages, () => chat.messages.filter((message) => message.type === "agent_end").length === 1);

    // Turning it on while the agent is waiting answers at once, twice, then the limit ends it.
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some((state) => state?.stopKind === "limit"));
    const replies = chat.messages.filter((message) => message.type === "userMessage" && (message.auto as unknown));
    assert.deepEqual(replies.map((message) => message.text), ["continue 1", "continue 2"]);
    assert.equal(chat.messages.filter((message) => message.type === "agent_end").length, 3);
    assert.equal(chat.messages.some((message) => message.type === "textDelta" && message.text === "agent heard: continue 2"), true);
    assert.deepEqual(await listedState(), { status: "stopped", responses: 2, maxResponses: 2, stopReason: "Reached the limit of 2 responses" });

    // The badge outlives the live socket: a reopened conversation still marks what the responder wrote.
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "sessionFile"));
    const file = chat.messages.find((message) => message.type === "sessionFile")!;
    const reopened = openChat(node.url, auth.cookie, project.id, String(file.sessionFile));
    sockets.push(reopened.socket);
    await waitFor(reopened.messages, () => reopened.messages.some((message) => message.type === "ready"));
    const history = reopened.messages.find((message) => message.type === "ready")!.messages as Array<{ role: string; text: string; auto?: { modelId: string } }>;
    assert.deepEqual(history.filter((message) => message.auto).map((message) => message.text), ["continue 1", "continue 2"]);
    assert.equal(history.find((message) => message.text === "start the work")?.auto, undefined, "a person's message carries no badge");
    reopened.socket.close();

    // A person's message runs as usual, and Resume starts a fresh count that ends on the stop instruction.
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config: { ...config, maxResponses: null } } }));
    await waitFor(chat.messages, () => chat.messages.filter((message) => message.type === "userMessage" && message.auto).length === 3);
    chat.socket.send(JSON.stringify({ type: "prompt", message: "STOPNOW" }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some((state) => state?.stopKind === "stop-instruction"));
    const answered = chat.messages.filter((message) => message.type === "userMessage" && message.auto).length;

    // Off means off: nothing more is written for the user, and the badge goes.
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: false } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).at(-1)?.status === "off");
    assert.equal(await listedState(), null);
    chat.socket.send(JSON.stringify({ type: "prompt", message: "one more" }));
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "textDelta" && message.text === "agent heard: one more"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(chat.messages.filter((message) => message.type === "userMessage" && message.auto).length, answered);
    // Without a decision model, the smallest Kiro model judged each stop before the responder.
    const judged = (await readFile(nudgeLog, "utf8")).trim().split("\n");
    assert.ok(judged.length >= 3 && judged.every((model) => model === "claude-haiku-4.5"), judged.join(","));
  } finally {
    for (const socket of sockets) socket.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

async function prepareKiroNode(root: string, responder: string): Promise<{ environment: DevEnvironment; node: SeededNode }> {
  const environment = await seedDevEnvironment(root, 1);
  const node = environment.nodes[0];
  const executable = path.join(environment.home, "bin", "kiro-fixture");
  const configPath = path.join(environment.home, ".kiro");
  const sessionPath = path.join(configPath, "sessions");
  await Promise.all([mkdir(path.dirname(executable), { recursive: true }), mkdir(sessionPath, { recursive: true })]);
  await writeFile(executable, fixtureSource);
  await chmod(executable, 0o700);
  await writeFile(responder, responderSource);
  configureKiro(node.dataDir, executable, configPath, sessionPath);
  return { environment, node };
}

test("what Bob or the responder writes names no author, so it does not make the conversation the person's", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-authors-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  const sockets: WebSocket[] = [];
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const chat = openChat(node.url, auth.cookie, project.id, "kiro:new");
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready"));
    const conversationId = String(chat.messages.find((message) => message.type === "ready")!.conversationId);
    // What the "Mine" filter reads: the accounts recorded as having written in the conversation.
    const authorIds = async () => {
      const response = await fetch(`${node.url}/api/projects/${project.id}/sessions`, { headers: { Cookie: auth.cookie } });
      const listing = (await response.json()) as { sessions: Array<{ conversationId?: string; id: string; authorIds?: string[] }> };
      return listing.sessions.find((session) => session.conversationId === conversationId || session.id === conversationId)?.authorIds ?? [];
    };
    const sent = () => chat.messages.filter((message) => message.type === "userMessage") as Array<Frame & { text: string; author?: { username: string } }>;
    const turns = () => chat.messages.filter((message) => message.type === "agent_end").length;

    // Bob's push arrives as the person it acts for (their access), exactly as their own socket would send it.
    const push = `${PUSH_PREFIX} (nothing was verified). Keep going until it is done, then say what you did.`;
    chat.socket.send(JSON.stringify({ type: "prompt", message: push }));
    await waitFor(chat.messages, () => turns() === 1);
    assert.equal(sent()[0].text, push);
    assert.equal(sent()[0].author, undefined, "Bob's push is not shown as the person's");
    assert.deepEqual(await authorIds(), [], "Bob's push does not make the conversation the person's");

    // The responder the person turned on writes for them, twice, and names nobody either.
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some((state) => state?.stopKind === "limit"));
    const replies = sent().filter((message) => message.auto);
    assert.deepEqual(replies.map((message) => message.text), ["continue 1", "continue 2"]);
    assert.deepEqual(replies.map((message) => message.author), [undefined, undefined], "an automatic reply is not shown as the person's");
    assert.equal(turns(), 3, "the automatic replies still ran");
    assert.deepEqual(await authorIds(), [], "automatic replies do not make the conversation the person's");

    // The queue a browser reads when it connects while one of them still waits says the same: no name, and the reply's badge.
    const listed = chat.messages.filter((message) => message.type === "queuedPrompts").flatMap((message) => message.prompts as Array<{ text: string; author?: unknown; auto?: { modelId: string } }>);
    const listedReplies = listed.filter((prompt) => prompt.text.startsWith("continue "));
    assert.ok(listedReplies.length, "the queue listed a waiting automatic reply");
    assert.deepEqual(listedReplies.filter((prompt) => prompt.author || prompt.auto?.modelId !== config.modelId), []);
    assert.ok(listed.some((prompt) => prompt.text === push), "the queue listed Bob's waiting push");
    assert.deepEqual(listed.filter((prompt) => prompt.text === push && prompt.author), []);

    // Reopened, none of those messages has gained an author.
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "sessionFile"));
    const reopened = openChat(node.url, auth.cookie, project.id, String(chat.messages.find((message) => message.type === "sessionFile")!.sessionFile));
    sockets.push(reopened.socket);
    await waitFor(reopened.messages, () => reopened.messages.some((message) => message.type === "ready"));
    const history = reopened.messages.find((message) => message.type === "ready")!.messages as Array<{ role: string; text: string; author?: unknown }>;
    assert.deepEqual(history.filter((message) => message.role === "user").map((message) => message.author), [undefined, undefined, undefined]);
    reopened.socket.close();

    // The person's own words are theirs, and from then on the conversation is too.
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: false } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).at(-1)?.status === "off");
    chat.socket.send(JSON.stringify({ type: "prompt", message: "my own words" }));
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "textDelta" && message.text === "agent heard: my own words"));
    assert.equal(sent().at(-1)!.author?.username, environment.username);
    const author = sent().at(-1)!.author as unknown as { accountId: string; email: string | null };
    assert.deepEqual(await authorIds(), [author.accountId, ...(author.email ? [author.email.toLowerCase()] : [])]);
  } finally {
    for (const socket of sockets) socket.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("auto respond judges a native runtime event after the agent's last answer", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-runtime-event-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  let socket: WebSocket | undefined;
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    const project = projectNamed(node, "Joint Bob");
    const transcript = path.join(claudeProjectDir(project.path, path.join(environment.home, ".claude", "projects")), "b733c701-85cc-49ba-9cac-924400961df0.jsonl");
    await writeFile(transcript, [
      { type: "user", message: { role: "user", content: "Finish the requested work." } },
      { type: "assistant", message: { role: "assistant", content: "Waiting for verification." } },
      { type: "user", promptSource: "system", origin: { kind: "worker-status" }, message: { role: "user", content: "Worker interrupted; inspect partial results." } },
    ].map((record) => JSON.stringify({ ...record, cwd: project.path, timestamp: new Date().toISOString() })).join("\n") + "\n");
    await writeFile(responder, `export default async function(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
      if (!input.prompt.includes("Runtime event:\\nWorker interrupted; inspect partial results.") || !input.prompt.includes("<last-message>\\nWaiting for verification.")) throw new Error("Missing runtime context");
      return "DECISION: STOP\\nREASON: Runtime event reached the responder";
    }`);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const chat = openChat(node.url, auth.cookie, project.id, `claude:${transcript}`);
    socket = chat.socket;
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready"));
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some((state) => state?.status === "stopped"));
    const state = chat.messages.filter((message) => message.type === "autoRespond").at(-1)!.state as { stopKind: string; stopReason: string };
    assert.equal(state.stopKind, "stop-instruction");
    assert.equal(state.stopReason, "Runtime event reached the responder");
  } finally {
    socket?.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("an active auto respond resumes on its own after the node restarts", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-restart-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  const sockets: WebSocket[] = [];
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const chat = openChat(node.url, auth.cookie, project.id, "kiro:new");
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready"));
    chat.socket.send(JSON.stringify({ type: "prompt", message: "start the work" }));
    await waitFor(chat.messages, () => chat.messages.filter((message) => message.type === "agent_end").length === 1);
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config: { ...config, maxResponses: 5 } } }));
    // Stop once the agent has answered the second reply and the responder is between turns.
    await waitFor(chat.messages, () => autoStates(chat.messages).some((state) => state?.responses === 2) && chat.messages.filter((message) => message.type === "agent_end").length >= 3);
    const before = autoStates(chat.messages).at(-1)!.responses;
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "sessionFile"));
    const file = chat.messages.find((message) => message.type === "sessionFile")!;
    chat.socket.close();
    await stopDevNode(server);

    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const restarted = await signIn(environment, node);
    const reopened = openChat(node.url, restarted.cookie, project.id, String(file.sessionFile));
    sockets.push(reopened.socket);
    await waitFor(reopened.messages, () => reopened.messages.some((message) => message.type === "ready"));
    const ready = reopened.messages.find((message) => message.type === "ready")!;
    const restored = ready.autoRespond as { status: string; responses: number } | null;
    assert.equal(restored?.status, "active", "the responder is still on after the restart");
    assert.ok(restored.responses >= before, "the count survives the restart");
    await waitFor(reopened.messages, () => autoStates(reopened.messages).some((state) => state?.stopKind === "limit"));
    assert.equal(autoStates(reopened.messages).at(-1)?.responses, 5, "the responder keeps answering after the restart until its limit");
  } finally {
    for (const socket of sockets) socket.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("transient responder failures and malformed decisions retry without consuming turns", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-retry-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  let socket: WebSocket | undefined;
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    await writeFile(responder, `let attempts = 0;
      export default async function(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
        attempts++;
        if (attempts === 1) throw new Error("Temporary provider failure");
        if (attempts <= 3) return "not a decision";
        return "DECISION: RESPOND\\nREASON: recovered\\n---\\nContinue safely.";
      }`);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const chat = openChat(node.url, auth.cookie, projectNamed(node, "Joint Bob").id, "kiro:new");
    socket = chat.socket;
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
    socket.send(JSON.stringify({ type: "prompt", message: "Complete the work" }));
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "agent_end"));
    socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config: { ...config, maxResponses: 1 } } }));
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "autoRespond" && (message.state as { retry?: unknown })?.retry));
    socket.send(JSON.stringify({ type: "abort" }));
    await waitFor(chat.messages, () => autoStates(chat.messages).at(-1)?.stopKind === "user-stopped");
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.equal(chat.messages.filter(message => message.type === "userMessage" && message.auto).length, 0, "Stop cancels a pending retry");
    socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config: { ...config, maxResponses: 1 } } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some(state => state?.stopKind === "limit"), 60_000);
    assert.equal(chat.messages.filter(message => message.type === "userMessage" && message.auto).length, 1);
    assert.ok(chat.messages.some(message => message.type === "autoRespond" && (message.state as { retry?: unknown })?.retry));
    assert.equal(autoStates(chat.messages).some(state => state?.stopKind === "responder-failed"), false);
  } finally {
    socket?.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed agent turn is inspected and recovered rather than disabling auto reply", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-reply-turn-failed-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  let socket: WebSocket | undefined;
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    await writeFile(path.join(environment.home, "bin", "kiro-fixture"), fixtureSource.replace('const text = request.params.prompt[0].text;', 'const text = request.params.prompt[0].text; if (text === "retry-trigger") return send({jsonrpc:"2.0",id:request.id,error:{code:-32603,message:"Temporary agent turn failure"}});'));
    await writeFile(responder, `let attempts = 0;
      export default async function(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
        attempts++;
        if (attempts === 1) return "DECISION: RESPOND\\nREASON: continue\\n---\\nretry-trigger";
        if (!input.prompt.includes("Temporary agent turn failure")) throw new Error("Missing failed-turn evidence");
        return "DECISION: RESPOND\\nREASON: recover safely\\n---\\nInspect partial results before continuing.";
      }`);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const chat = openChat(node.url, auth.cookie, projectNamed(node, "Joint Bob").id, "kiro:new");
    socket = chat.socket;
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
    socket.send(JSON.stringify({ type: "prompt", message: "Finish work" }));
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "agent_end"));
    socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config } }));
    await waitFor(chat.messages, () => autoStates(chat.messages).some(state => state?.stopKind === "limit"), 40_000);
    assert.deepEqual(chat.messages.filter(message => message.type === "userMessage" && message.auto).map(message => message.text), ["retry-trigger", "Inspect partial results before continuing."]);
    assert.equal(autoStates(chat.messages).some(state => state?.stopKind === "turn-failed"), false);
  } finally {
    socket?.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("scheduled auto reply survives a restart without a browser and finishes its original run", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "scheduled-auto-reply-restart-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  let db: DatabaseSync | undefined;
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    await writeFile(responder, `export default async function(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
      await new Promise(resolve => setTimeout(resolve, 1000));
      return "DECISION: RESPOND\\nREASON: continue verification\\n---\\nInspect current state and continue.";
    }`);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    let auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const created = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
      trigger: "schedule", name: "Auto scheduled", context: "Complete and verify the work", target: { kind: "project", projectId: project.id, engine: "kiro" },
      enabled: false, autoRespond: { ...config, maxResponses: 3 },
      schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const taskId = created.body.automation.id;
    assert.equal((await api(node, auth, "POST", `/automations/${taskId}/run`, {})).status, 200);
    db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    const responderState = () => db!.prepare("SELECT status, stop_kind, responses FROM conversation_auto_responders WHERE project_id = ?").get(project.id) as { status: string; stop_kind: string; responses: number } | undefined;
    const history = () => db!.prepare("SELECT status, error FROM cron_runs WHERE task_id = ?").all(taskId) as Array<{ status: string; error: string | null }>;
    await waitFor([], () => responderState()?.responses === 1);
    assert.equal(history()[0].status, "running", "first assistant completion does not settle the scheduled run");
    await stopDevNode(server);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    await waitFor([], () => responderState()?.stop_kind === "limit", 60_000);
    assert.equal(responderState()?.responses, 3, "restart preserves the turn allowance without opening a browser");
    await waitFor([], () => history()[0].status === "succeeded");
    assert.equal(history().length, 1, "restart resumes the original run, not a duplicate dispatch");
  } finally {
    db?.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

test("scheduled auto-reply runs sharing a conversation do not replace each other's driver", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "scheduled-auto-reply-queue-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  let socket: WebSocket | undefined;
  let db: DatabaseSync | undefined;
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    await writeFile(responder, `let calls = 0; export default async function(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
      if (++calls === 1) throw new Error("Temporary responder outage");
      return "DECISION: RESPOND\\nREASON: continue\\n---\\nVerify and continue.";
    }`);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const chat = openChat(node.url, auth.cookie, project.id, "kiro:new");
    socket = chat.socket;
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
    const sessionId = String(chat.messages.find(message => message.type === "ready")!.sessionId);
    socket.send(JSON.stringify({ type: "prompt", message: "Prepare the conversation" }));
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "agent_end"));
    const taskIds: string[] = [];
    for (const name of ["First driver", "Second driver"]) {
      const created = await api<{ automation: { id: string } }>(node, auth, "POST", "/automations", {
        trigger: "schedule", name, context: name, target: { kind: "conversation", projectId: project.id, sessionId, engine: "kiro" }, runInWorktree: false, enabled: false,
        autoRespond: { ...config, maxResponses: 1 }, schedule: { frequency: "hourly", hour: 0, minute: 0, weekday: 0, timezone: "UTC" },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      taskIds.push(created.body.automation.id);
    }
    await api(node, auth, "POST", `/automations/${taskIds[0]}/run`, {});
    await waitFor(chat.messages, () => chat.messages.some(message => message.type === "autoRespond" && (message.state as { retry?: unknown })?.retry));
    await api(node, auth, "POST", `/automations/${taskIds[1]}/run`, {});
    db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    const completed = () => db!.prepare("SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'succeeded' AND task_id IN (?, ?)").get(...taskIds)!.count;
    await waitFor(chat.messages, () => completed() === 2, 40_000);
    assert.equal(chat.messages.filter(message => message.type === "userMessage" && message.auto).length, 2);
  } finally {
    db?.close(); socket?.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});

for (const stall of ["preflight", "prompt", "cancel"] as const) {
  test(`responder deadline releases the caller during a stalled ${stall}`, async context => {
    const runtime = await getHarnessRuntime("kiro");
    const pending = Promise.withResolvers<void>();
    const disposed = Promise.withResolvers<void>();
    let prompts = 0;
    let cancels = 0;
    context.mock.method(runtime, "open", async () => ({
      settings: () => ({ provider: config.provider, modelId: config.modelId, reasoning: config.thinkingLevel }),
      subscribe: () => () => {}, configure: async () => {},
      preflight: async () => { if (stall === "preflight") await pending.promise; },
      prompt: async ({ onStarted }: { onStarted?: () => void }) => { prompts++; onStarted?.(); await pending.promise; },
      cancel: async () => { cancels++; if (stall === "cancel") await pending.promise; },
      isBusy: () => stall === "cancel" && prompts > 0,
      dispose: () => disposed.resolve(), messages: [],
    }) as unknown as HarnessSession);
    context.mock.method(runtime, "validateSettings", async () => {});
    const nativeSetTimeout = globalThis.setTimeout;
    context.mock.method(globalThis, "setTimeout", ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const delay = ms === 2 * 60_000 ? 0 : ms === 20 * 60_000 && stall !== "preflight" ? 25 : ms;
      return nativeSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout);
    const outcome = runAutoResponder({ projectId: "timeout-project", conversationId: "timeout-conversation", cwd: process.cwd(), creatorAccountId: "creator", config, prompt: "Decide", signal: new AbortController().signal, onStep: () => {} }).then(() => "completed", error => (error as Error).message);
    try {
      const expected = stall === "preflight" ? "The auto responder did not start within 2 minutes" : "The auto responder timed out";
      assert.equal(await Promise.race([outcome, new Promise<string>(resolve => nativeSetTimeout(() => resolve(`still blocked on ${stall}`), 200))]), expected);
    } finally {
      pending.resolve();
    }
    await disposed.promise;
    assert.equal(prompts, stall === "preflight" ? 0 : 1, "expired preparation must never start a prompt");
    if (stall === "cancel") assert.equal(cancels, 1, "cleanup must cancel a busy responder only once");
  });
}

test("a responder cancelled before its turn starts never prompts its harness", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-cancel-"));
  const previousSettings = getSettings();
  try {
    const configPath = path.join(root, "kiro");
    const sessionPath = path.join(configPath, "sessions");
    const executable = path.join(root, "kiro-fixture");
    const wire = path.join(root, "wire.jsonl");
    await mkdir(sessionPath, { recursive: true });
    await writeFile(executable, fixtureSource.replace("const request = JSON.parse(line);", `const request = JSON.parse(line); require("node:fs").appendFileSync(${JSON.stringify(wire)}, request.method + "\\n");`));
    await chmod(executable, 0o700);
    updateSettings({ runtimes: { ...previousSettings.runtimes, kiro: { ...previousSettings.runtimes.kiro, executable, configPath, sessionPath } } });
    const project = await addProject("Auto respond cancel", root);
    // Stop pressed while the responder is still opening: a harness with no turn running
    // cannot be cancelled, so the run itself must not start the turn.
    const controller = new AbortController();
    controller.abort("user-stop");
    await assert.rejects(runAutoResponder({ creatorAccountId: "test-creator", projectId: project.id, conversationId: "cancelled-early", cwd: root, config, prompt: "Decide.", signal: controller.signal }), /cancelled/);
    const methods = (await readFile(wire, "utf8").catch(() => "")).trim().split("\n");
    assert.equal(methods.includes("session/prompt"), false, `the responder never prompted (${methods.join(", ")})`);
  } finally {
    updateSettings({ runtimes: previousSettings.runtimes });
    await rm(root, { recursive: true, force: true });
  }
});

const slowResponderSource = `export default async function responder(input) { if (input.prompt.includes("CONTINUE or OTHER")) return "OTHER";
  input.onStep("Bash · npm test");
  await new Promise(() => {});
}
`;

test("a stalled responder lets a human message through, and Stop clears it on all clients", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "auto-respond-deciding-"));
  let server: Awaited<ReturnType<typeof startDevNode>> | undefined;
  const sockets: WebSocket[] = [];
  try {
    const responder = path.join(root, "responder.mjs");
    const { environment, node } = await prepareKiroNode(root, responder);
    await writeFile(responder, slowResponderSource);
    server = await startDevNode(environment, node, { JOINT_BOB_AUTO_RESPONDER: responder });
    const auth = await signIn(environment, node);
    const project = projectNamed(node, "Joint Bob");
    const chat = openChat(node.url, auth.cookie, project.id, "kiro:new");
    sockets.push(chat.socket);
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "ready"));
    chat.socket.send(JSON.stringify({ type: "prompt", message: "start the work" }));
    await waitFor(chat.messages, () => chat.messages.filter((message) => message.type === "agent_end").length === 1);
    await waitFor(chat.messages, () => chat.messages.some((message) => message.type === "sessionFile"));
    chat.socket.send(JSON.stringify({ type: "autoRespond", autoRespond: { enabled: true, config: { ...config, maxResponses: null } } }));
    type Decision = { startedAt: string; step: string | null } | null;
    const decisions = (messages: Frame[]) => messages.filter((message) => message.type === "autoRespond").map((message) => message.decision as Decision);
    await waitFor(chat.messages, () => decisions(chat.messages).some((decision) => decision?.step === "Bash · npm test"));

    // A phone that reconnects mid-decision is told at once, not left with a silent running conversation.
    const file = chat.messages.find((message) => message.type === "sessionFile")!;
    const reopened = openChat(node.url, auth.cookie, project.id, String(file.sessionFile));
    sockets.push(reopened.socket);
    await waitFor(reopened.messages, () => reopened.messages.some((message) => message.type === "ready"));
    const decision = reopened.messages.find((message) => message.type === "ready")!.autoRespondDecision as Decision;
    assert.equal(decision?.step, "Bash · npm test");
    assert.ok(Number.isFinite(Date.parse(decision.startedAt)), "the decision says when it started");

    const resumedAt = reopened.messages.length;
    reopened.socket.send(JSON.stringify({ type: "prompt", message: "manual follow-up" }));
    await waitFor(reopened.messages, () => reopened.messages.slice(resumedAt).some(message => message.type === "textDelta" && String(message.text).includes("agent heard: manual follow-up")), 5_000);
    await waitFor(reopened.messages, () => decisions(reopened.messages.slice(resumedAt)).some(decision => decision?.step === "Bash · npm test"));
    assert.equal(reopened.messages.some(message => message.type === "userMessage" && message.auto), false);

    reopened.socket.send(JSON.stringify({ type: "abort" }));
    for (const client of [chat, reopened]) {
      await waitFor(client.messages, () => autoStates(client.messages).at(-1)?.stopKind === "user-stopped" && decisions(client.messages).at(-1) === null);
    }
  } finally {
    for (const socket of sockets) socket.close();
    if (server) await stopDevNode(server);
    await rm(root, { recursive: true, force: true });
  }
});
