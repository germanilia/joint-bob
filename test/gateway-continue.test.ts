import assert from "node:assert/strict";
import { chmod, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import path from "node:path";
import test from "node:test";

import { gatewayContinueDelaysForTests } from "../src/server/gateway-continue.js";
import { configure, environment, invocations, openChat, startServer, stopServer, temporaryRoot, waitFor } from "./queued-prompt-harness.js";

const failure = "API Error: 502 status code (no body). This is a server-side issue, usually temporary.";

/** Answers every prompt with a gateway error until the gate file exists, and "done" after that. */
async function failingClaude(root: string): Promise<string> {
  const executable = path.join(root, "failing-claude.mjs");
  await writeFile(executable, `#!/usr/bin/env node
import { appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
if (process.argv.includes('--version')) { console.log('2.0.0'); process.exit(0); }
if (process.argv[2] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const args = process.argv.slice(2);
const supplied = args.indexOf('--session-id');
const sessionId = args[(supplied >= 0 ? supplied : args.indexOf('--resume')) + 1];
await appendFile(process.env.JOINT_BOB_FAKE_INVOCATIONS, prompt.trim().split('\\n')[0] + '\\n');
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId }));
const directory = path.join(process.env.JOINT_BOB_FAKE_PROJECTS_ROOT, process.cwd().replace(/^\\//, '-').replace(/[\\s_.\\/]+/g, '-'));
await mkdir(directory, { recursive: true });
await appendFile(path.join(directory, sessionId + '.jsonl'), JSON.stringify({ type: 'user', sessionId, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: 'user', content: prompt.trim() } }) + '\\n');
if (existsSync(process.env.JOINT_BOB_FAKE_GATE)) {
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }));
  console.log(JSON.stringify({ type: 'result', is_error: false }));
  process.exit(0);
}
// A turn that had started answered something before the connection failed.
if (!prompt.startsWith('silent')) console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'working' } } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 502, result: ${JSON.stringify(failure)} }));
process.exit(1);
`);
  await chmod(executable, 0o755);
  return executable;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function turns(count: number): Promise<string[]> {
  for (const started = Date.now(); Date.now() - started < 15_000; await pause(20)) if ((await invocations()).length >= count) break;
  return invocations();
}

test("a turn cut short by a gateway error is continued at most twice, until the person writes again", async () => {
  const root = await temporaryRoot("joint-bob-gateway-continue-");
  const previous = { ...process.env };
  Object.assign(process.env, environment(root));
  const restore = gatewayContinueDelaysForTests([100, 100]);
  let server: Server | undefined;
  try {
    const executable = await failingClaude(root);
    const started = await startServer();
    server = started.server;
    const fixture = await configure(started.baseUrl, root, executable);
    const { socket, messages } = openChat(started.baseUrl, fixture.cookie, fixture.projectId, "claude:new");
    try {
      await waitFor(messages, () => messages.some(message => message.type === "ready"));
      socket.send(JSON.stringify({ type: "prompt", message: "first" }));
      const seen = await turns(3);
      assert.equal(seen[0], "first");
      assert.match(seen[1]!, /^The model connection failed with HTTP 502 .*Continue where you left off/);
      assert.equal(seen[2], seen[1]);
      await pause(800);
      assert.equal((await invocations()).length, 3, "no third continue");

      await writeFile(process.env.JOINT_BOB_FAKE_GATE!, "");
      socket.send(JSON.stringify({ type: "prompt", message: "second" }));
      assert.equal((await turns(4))[3], "second");
      await pause(500);
      assert.equal((await invocations()).length, 4, "a completed turn is not continued");

      // Nothing ran: the same message is sent again instead of "continue".
      await rm(process.env.JOINT_BOB_FAKE_GATE!);
      socket.send(JSON.stringify({ type: "prompt", message: "silent" }));
      assert.deepEqual((await turns(7)).slice(4), ["silent", "silent", "silent"]);
      await pause(800);
      assert.equal((await invocations()).length, 7, "no third resend");
    } finally { socket.terminate(); }
  } finally {
    restore();
    await stopServer(server);
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  }
});
