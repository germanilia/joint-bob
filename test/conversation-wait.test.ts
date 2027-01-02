import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";
import WebSocket from "ws";
import { mintTaskToken, supervisorRequest } from "../scripts/supervisor-client.mjs";
import { api, projectNamed, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { openNodeDatabase } from "../src/node-database.js";
import { backgroundFixture, closeBackgroundFixture } from "./background-tasks-fixture.js";
import { waitFor } from "./queued-prompt-harness.js";

function openChat(base: string, cookie: string, projectId: string, sessionId: string) {
  const url = new URL("/ws", base);
  url.protocol = "ws:";
  url.search = new URLSearchParams({ projectId, sessionId, sessionPath: `draft:pi:${sessionId}` }).toString();
  const socket = new WebSocket(url, { origin: base, headers: { Cookie: cookie } });
  const messages: Array<Record<string, unknown>> = [];
  socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
  socket.on("close", (code, reason) => messages.push({ type: "closed", code, reason: reason.toString() }));
  return { socket, messages };
}

const execute = promisify(execFile);

test("explicit wait delivers one headless result, reports timeout, and can be cancelled from chat", { timeout: 60_000 }, async () => {
  const fixtureEnv = (root: string) => ({ JOINT_BOB_TEST_ENGINE_LOG: path.join(root, "engine.log"), JOINT_BOB_TEST_ENGINE_DETAIL_LOG: path.join(root, "turns.jsonl") });
  const f = await backgroundFixture(fixtureEnv);
  try {
    const person = await signIn(f.environment, f.node);
    const project = projectNamed(f.node, "Internal Assistant");
    const listed = await api<{ sessions: Array<{ id: string; harnessId: string }> }>(f.node, person, "GET", `/projects/${project.id}/sessions`);
    const target = listed.body.sessions.find(value => value.harnessId === "pi")!;
    const seed = openChat(f.node.url, person.cookie, project.id, target.id);
    try { await waitFor(seed.messages, () => seed.messages.some(frame => frame.type === "ready")); }
    finally { seed.socket.close(); }
    const conversationId = seed.messages.find(frame => frame.type === "ready")!.conversationId;
    const token = mintTaskToken(f.node.dataDir, JSON.stringify([project.id, conversationId]));
    const wait = async (name: string, seconds: number, script: string) => {
      const { stdout } = await execute(process.execPath, [path.resolve("bin/joint-bob-task.mjs"), "wait", "--name", name, "--timeout", String(seconds), "--", process.execPath, "-e", script], {
        cwd: f.root, env: { PATH: process.env.PATH, JOINT_BOB_TASK_TOKEN: token, JOINT_BOB_TASK_API: `${f.node.url}/api/background-tasks/agent` },
      });
      const result = JSON.parse(stdout) as { id: string; status: string };
      assert.equal(result.status, "waiting");
      return result.id;
    };
    const log = path.join(f.root, "turns.jsonl");
    const turns = async (): Promise<string[]> => {
      const text = await readFile(log, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
      return text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line).prompt);
    };
    const result = await wait("Checks", 10, "console.log('checks passed')");
    await until(turns, logs => logs.some(text => text.includes("checks passed")));
    assert.equal((await turns()).filter(text => text.includes(result)).length, 1);
    const timeout = await wait("Timeout fixture", 1, "setInterval(()=>{},1000)");
    await until(turns, logs => logs.some(text => text.includes(timeout) && text.includes("timed out") && text.includes("you may start the wait again")));
    const cancelled = await wait("Cancel fixture", 30, "setInterval(()=>{},1000)");
    const summary = async () => {
      const listing = await api<{ sessions: Array<{ id: string; turnRunning: boolean; reviewState: string }> }>(f.node, person, "GET", `/projects/${project.id}/sessions`);
      return listing.body.sessions.find(row => row.id === target.id)!;
    };
    assert.equal((await summary()).reviewState, "running", "the pipeline wait is unfinished work, not a request for review");
    assert.equal((await summary()).turnRunning, false, "waiting does not make the model busy");
    const chat = openChat(f.node.url, person.cookie, project.id, target.id);
    try {
      await waitFor(chat.messages, () => chat.messages.some(frame => frame.type === "ready"));
      chat.socket.send(JSON.stringify({ type: "cancelWait", waitId: cancelled }));
      await waitFor(chat.messages, () => chat.messages.some(frame => frame.type === "status" && (frame.status as { wait?: { id: string; status: string } }).wait?.status === "cancelled"));
    } finally { chat.socket.close(); }
    for (let i = 0; i < 100; i++) {
      if ((await supervisorRequest<{ status: string }>(f.node.dataDir, { action: "task", id: cancelled })).status === "stopped") break;
      await delay(50);
    }
    assert.equal((await supervisorRequest<{ status: string }>(f.node.dataDir, { action: "task", id: cancelled })).status, "stopped");
    const gate = path.join(f.root, "event-ready");
    const recovered = await wait("Restart fixture", 30, `const fs = require('node:fs'); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(gate)})) { clearInterval(t); console.log('finished while offline'); } }, 25);`);
    await stopDevNode(f.server);
    await writeFile(gate, "ready");
    await until(async () => (await supervisorRequest<{ status: string }>(f.node.dataDir, { action: "task", id: recovered })).status, status => status === "completed");
    f.server = await startDevNode(f.environment, f.node, fixtureEnv(f.root));
    await until(turns, logs => logs.some(text => text.includes(recovered) && text.includes("finished while offline")));

    const queueKey = `${project.id}:${conversationId}`;
    const db = openNodeDatabase(path.join(f.node.dataDir, "node.db"));
    try {
      // Hold delivery at the normal queue pause boundary while testing the cancel-versus-start race.
      db.prepare("INSERT INTO queued_prompt_control VALUES (?,1,1) ON CONFLICT(queue_key) DO UPDATE SET paused=1").run(queueKey);
      const queued = await wait("Queued fixture", 10, "console.log('should not be sent')");
      const view = openChat(f.node.url, person.cookie, project.id, target.id);
      try {
        const statusIs = (status: string) => view.messages.some(frame => (frame.status as { wait?: { id: string; status: string } } | undefined)?.wait?.id === queued && (frame.status as { wait: { status: string } }).wait.status === status);
        await waitFor(view.messages, () => statusIs("queued"));
        assert.equal((await summary()).reviewState, "running", "the result still awaits delivery");
        view.socket.send(JSON.stringify({ type: "cancelWait", waitId: queued }));
        await waitFor(view.messages, () => statusIs("cancelled"));
        assert.notEqual((await summary()).reviewState, "running", "cancel releases the review hold");

        const stuck = await wait("Undeliverable fixture", 10, "console.log('never delivered')");
        const stuckIs = (status: string) => view.messages.some(frame => { const held = (frame.status as { wait?: { id: string; status: string } } | undefined)?.wait; return held?.id === stuck && held.status === status; });
        await waitFor(view.messages, () => stuckIs("queued"));
        const saved = db.prepare("SELECT turnIdentity FROM conversation_waits WHERE id=?").get(stuck) as { turnIdentity: string };
        assert.ok(JSON.parse(saved.turnIdentity).author?.accountId, "a wait armed outside a known turn runs as the project's owner");
        db.prepare("UPDATE conversation_waits SET deadline=? WHERE id=?").run(Date.now() - 2 * 60 * 60_000, stuck);
        await waitFor(view.messages, () => stuckIs("expired"));
        assert.notEqual((await summary()).reviewState, "running", "an undeliverable result stops holding the conversation");
        assert.equal(db.prepare("SELECT id FROM queued_prompts WHERE id=?").get(stuck), undefined);
        await wait("Started again", 30, "setInterval(()=>{},1000)");
      } finally { view.socket.close(); }
      assert.equal(db.prepare("SELECT id FROM queued_prompts WHERE id=?").get(queued), undefined);
    } finally { db.close(); }
    assert.equal((await turns()).length, 3);
  } finally { await closeBackgroundFixture(f); }
});

async function until<T>(read: () => Promise<T>, predicate: (value: T) => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate(await read())) return;
    await delay(50);
  }
  assert.fail("Wait result did not resume the conversation");
}
