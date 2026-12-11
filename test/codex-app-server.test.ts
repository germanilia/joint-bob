import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { connectCodex } from "../src/harnesses/codex/transport.js";
import { discoverCodexModels } from "../src/harnesses/codex/models.js";

test("Codex app server correlates replies, streams events and answers server requests without an ACP envelope", async () => {
  const child = spawn(process.execPath, ["-e", `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = value => console.log(JSON.stringify(value));
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if ('jsonrpc' in msg) process.exit(2);
      if (msg.method === 'initialize') send({id:msg.id, result:{}});
      if (msg.method === 'initialized') send({method:'ready', params:{}});
      if (msg.method === 'turn/start') {
        send({method:'item/agentMessage/delta', params:{delta:'hello'}});
        send({id:'approval', method:'item/commandExecution/requestApproval', params:{}});
      }
      if (msg.id === 'approval') send({id:2, result:msg.result});
      if (msg.method === 'account/read') send({id:msg.id,result:{account:{type:'chatgpt'},requiresOpenaiAuth:true}});
      if (msg.method === 'model/list') {
        if (msg.params.includeHidden !== false) process.exit(4);
        const id = msg.params.cursor ? 'gpt-test-two' : 'gpt-test-one';
        send({id:msg.id,result:{nextCursor:msg.params.cursor ? null : 'next',data:[{id,model:id,displayName:id,hidden:false,supportedReasoningEfforts:[{reasoningEffort:'high'},{reasoningEffort:'xhigh'}], inputModalities:['text','image']}]}});
      }
      if (msg.method === 'fail') process.exit(3);
    });
  `], { stdio: ["pipe", "pipe", "pipe"] });
  const exit = once(child, "close");
  const events: Array<[string, unknown]> = [];
  const rpc = connectCodex(child, (method, params) => events.push([method, params]), async () => ({ decision: "decline" }));
  try {
    await rpc.initialize();
    assert.deepEqual(await rpc.request("turn/start", {}), { decision: "decline" });
    assert.deepEqual(events, [["ready", {}], ["item/agentMessage/delta", { delta: "hello" }]]);
    const models = await discoverCodexModels(rpc);
    assert.deepEqual(models.map(({ id, provider, thinkingLevels }) => ({ id, provider, thinkingLevels })), [
      { id: "gpt-test-one", provider: "openai-codex", thinkingLevels: ["high", "xhigh"] },
      { id: "gpt-test-two", provider: "openai-codex", thinkingLevels: ["high", "xhigh"] },
    ]);
    await assert.rejects(rpc.request("fail", {}), /exited.*3/);
  } finally {
    child.kill();
    await exit;
  }
});

test("Codex's bundled offline models are not offered as subscription models when signed out", async () => {
  const methods: string[] = [];
  await assert.rejects(discoverCodexModels({ async request<T>(method: string) {
    methods.push(method);
    return { account: null, requiresOpenaiAuth: true } as T;
  } }), /Sign in to native Codex/);
  assert.deepEqual(methods, ["account/read"]);
});
