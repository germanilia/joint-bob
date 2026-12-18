import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nativeSubscriptionModels } from "../src/server/subscription-model-catalog.js";
import { getClusterNode } from "../src/cluster.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { createSubscriptionPool, setSubscriptionPoolChoice } from "../src/provider-profiles/pools.js";
import { resolvePoolModelSettings } from "../src/provider-profiles/pool-execution.js";
import type { SharedHarnessSession } from "../src/server/harness-sessions.js";
import { autoCompactBetweenTurns, promptOnSubscriptionPool, resolveSubscriptionPool } from "../src/server/harness-chat.js";
import codex from "../src/harnesses/codex.harness.js";
import { getSettings, updateSettings } from "../src/settings.js";
import { addProject } from "../src/store.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import { writeManagedCodexFixture } from "./codex-managed-fixture.js";
import { startSupervisor } from "../scripts/joint-bob-supervisor.mjs";

const fixture = `#!/bin/sh
exec '${process.execPath}' -e '
const rl = require("node:readline").createInterface({input:process.stdin});
const fs = require("node:fs"), path = require("node:path");
const send = msg => console.log(JSON.stringify(msg));
const native = path.join(process.env.CODEX_HOME, "sessions", "native.jsonl");
const thread = {id:"native", path:native};
const event = (method, data) => send({method,params:{threadId:thread.id,...data}});
rl.on("line", line => {
  const msg = JSON.parse(line);
  if (msg.id === "managed-shell") {
    if (msg.result?.success !== true || !msg.result?.contentItems?.[0]?.text.includes("managed-shell-marker")) {
      event("turn/completed",{turn:{id:"native-turn",status:"failed",error:{message:JSON.stringify(msg)}}});
      return;
    }
    event("item/agentMessage/delta",{turnId:"native-turn",itemId:"update",delta:"Checked."});
    event("item/completed",{turnId:"native-turn",item:{type:"agentMessage",id:"update",phase:"commentary",text:"Checked."}});
    event("item/agentMessage/delta",{turnId:"native-turn",itemId:"answer",delta:"guarded shell completed"});
    event("item/completed",{turnId:"native-turn",item:{type:"agentMessage",id:"answer",phase:"final_answer",text:"guarded shell completed"}});
    event("turn/completed",{turn:{id:"native-turn",status:"completed"}});
    return;
  }
  if (!msg.id) return;
  const p = msg.params;
  let result;
  if (msg.method === "initialize") result = {};
  else if (msg.method === "account/read") result = {account:{type:"chatgpt"},requiresOpenaiAuth:true};
  else if (msg.method === "model/list") result = {data:[{id:"fixture",model:"fixture",displayName:"Fixture",hidden:false,supportedReasoningEfforts:[{reasoningEffort:"medium"}]}],nextCursor:null};
  else if (msg.method === "config/read") result = {config:{mcp_servers:{unmanaged:{command:"/usr/bin/false"}}}};
  else if (msg.method === "skills/list") result = {data:[{skills:[{path:"/native/AGENTS/unmanaged/SKILL.md"}]}]};
  else if (msg.method === "thread/start") {
    if (p.sandbox !== "read-only" || p.approvalPolicy !== "never") process.exit(10);
    if (p.config.include_permissions_instructions !== false || !p.developerInstructions.includes("This session is not read-only.")) process.exit(20);
    if (p.config["skills.config"]?.[0]?.enabled !== false || !p.developerInstructions.includes("managed-skill-marker")) process.exit(15);
    if (p.developerInstructions.includes("/native/AGENTS/unmanaged/")) process.exit(16);
    if (p.config.mcp_servers?.unmanaged?.enabled !== false) process.exit(17);
    if (p.environments?.length !== 0 || p.dynamicTools?.[0]?.name !== "joint_bob_bash") process.exit(19);
    result = {thread};
  } else if (msg.method === "thread/read" || msg.method === "thread/resume") {
    if (!fs.existsSync(native)) process.exit(11);
    result = {thread};
  } else if (msg.method === "turn/start") {
    const text = p.input[0].text;
    if (text === "first" && !p.input[1]?.url.startsWith("data:image/png;base64,")) process.exit(12);
    if (text === "again" && !fs.readFileSync(native,"utf8").includes("first")) process.exit(13);
    fs.mkdirSync(path.dirname(native), {recursive:true});
    fs.appendFileSync(native,text+"\\n");
    const turn = {id:"native-turn",status:"inProgress"};
    send({id:msg.id,result:{turn}});
    if (fs.existsSync(path.join(process.env.CODEX_HOME, "exhausted"))) {
      event("turn/completed",{turn:{id:turn.id,status:"failed",error:{message:"Usage limit reached"}}});
      return;
    }
    if (text === "tool-fixture") {
      event("item/agentMessage/delta",{turnId:turn.id,itemId:"progress",delta:"Check"});
      event("item/agentMessage/delta",{turnId:turn.id,itemId:"progress",delta:"ing."});
      event("item/completed",{turnId:turn.id,item:{type:"agentMessage",id:"progress",phase:"commentary",text:"Checking."}});
      send({id:"managed-shell",method:"item/tool/call",params:{threadId:thread.id,turnId:turn.id,tool:"joint_bob_bash",namespace:null,arguments:{command:"printf managed-shell-marker"}}});
      return;
    }
    const last = {totalTokens:75000,inputTokens:74000,cachedInputTokens:35000,cacheWriteInputTokens:0,outputTokens:1000,reasoningOutputTokens:500};
    const total = {...last,totalTokens:175000};
    event("thread/tokenUsage/updated", {turnId:turn.id,tokenUsage:{last,total,modelContextWindow:100000}});
    event("thread/tokenUsage/updated", {threadId:"other-thread",turnId:turn.id,tokenUsage:{last,total,modelContextWindow:null}});
    event("item/agentMessage/delta",{turnId:turn.id,delta:"reply: " + text});
    if (text !== "stop") event("turn/completed",{turn:{id:turn.id,status:"completed"}});
    return;
  } else if (msg.method === "thread/compact/start") {
    result = {};
    event("item/completed", { item: { type: "contextCompaction", id: "compact" } });
    event("turn/completed", { turn: { id: "compact", status: "completed" } });
  } else if (msg.method === "turn/interrupt") {
    result = {};
    event("turn/completed",{turn:{id:p.turnId,status:"interrupted"}});
  } else process.exit(14);
  send({id:msg.id,result});
});'
`;

test("native Codex opens, streams, takes images, persists, resumes and stops via the shared runtime", { timeout: 20_000 }, async () => {
  const previous = getSettings();
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-codex-runtime-"));
  const supervisor = await startSupervisor({ dataDirectory: resolveDataDirectory(), app: { executable: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], cwd: root, env: { HOME: root, PATH: process.env.PATH ?? "" } } });
  try {
    const configPath = path.join(root, "native");
    const skill = path.join(root, "approved-skill");
    await mkdir(skill);
    await writeFile(path.join(skill, "SKILL.md"), "---\nname: managed-fixture\ndescription: managed-skill-marker\n---\n");
    await mkdir(path.join(configPath, "sessions"), { recursive: true });
    await writeManagedCodexFixture(resolveDataDirectory(), fixture);
    updateSettings({ ...previous, resources: { ...previous.resources, skills: [skill] }, runtimes: { ...previous.runtimes, codex: { executable: path.join(root, "ignored-external-codex"), configPath, sessionPath: path.join(root, "joint-bob-sessions") } } });
    const runtime = await codex.runtime!();
    const project = await addProject("Codex runtime fixture", root, { writeInstructions: false });
    const options = { cwd: root, projectId: project.id, sessionId: randomUUID() };
    const models = await nativeSubscriptionModels("codex", project.id, options.sessionId);
    assert.deepEqual(models.map(model => [model.provider, model.id, model.billing]), [["openai-codex", "fixture", "subscription"]]);
    const conversation = await runtime.open(options);
    const streamed: string[] = [];
    const usage = { usedTokens: 75_000, contextWindow: 100_000, percent: 75 };
    let reportedStreamingUsage = false;
    const unsubscribe = conversation.subscribe((event) => {
      if (event.type === "textDelta") streamed.push(String(event.text));
      if (event.type === "status" && conversation.isBusy() && conversation.status().contextUsage) {
        assert.deepEqual(conversation.status().contextUsage, usage);
        reportedStreamingUsage = true;
      }
    });
    const callbacks: string[] = [];
    await conversation.prompt({ text: "first", images: [{ type: "image", mimeType: "image/png", data: "Zml4dHVyZQ==" }],
      beforeStart: async () => { callbacks.push("fence"); }, onProcess: (pid, group) => { assert.ok(pid > 0 && group); callbacks.push("process"); },
      onStarted: () => { callbacks.push("started"); } });
    assert.deepEqual(callbacks, ["fence", "process", "started"]);
    assert.deepEqual(streamed, ["reply: first"]);
    assert.equal(reportedStreamingUsage, true);
    assert.deepEqual(conversation.status().contextUsage, usage);
    unsubscribe();
    const sessionPath = conversation.file;
    assert.ok(sessionPath);
    conversation.dispose();
    const forkId = randomUUID();
    const fork = (await codex.fork!())({ project, sessionId: options.sessionId, sessionPath, newSessionId: forkId, title: "Codex fork", timestamp: new Date().toISOString(), draft: false });
    assert.equal(fork.files.length, 1);
    await writeFile(fork.files[0].destination, fork.files[0].contents);
    const branched = await runtime.open({ ...options, sessionId: forkId, sessionPath: fork.sessionPath });
    assert.equal(branched.status().sessionName, "Codex fork");
    assert.equal(branched.status().contextUsage, undefined);
    assert.deepEqual(branched.messages.map(({ text }) => text), ["first", "reply: first"]);
    branched.dispose();
    const resumed = await runtime.open({ ...options, sessionPath });
    try {
      assert.deepEqual(resumed.messages.map(({ text }) => text), ["first", "reply: first"]);
      assert.deepEqual(resumed.status().contextUsage, usage);
      await resumed.prompt({ text: "again" });
      let compactionFenced = false;
      const shared = { session: resumed, projectId: project.id, turnInFlight: 0, clients: new Set() } as SharedHarnessSession;
      assert.equal(await autoCompactBetweenTurns(shared, 76), false);
      assert.equal(await autoCompactBetweenTurns(shared, 75, () =>
        resumed.compact(undefined, async () => { compactionFenced = true; })), true);
      assert.equal(compactionFenced, true);
      assert.equal(resumed.status().contextUsage, undefined);
      const afterCompaction = await runtime.open({ ...options, sessionPath });
      assert.equal(afterCompaction.status().contextUsage, undefined);
      afterCompaction.dispose();
      assert.equal(resumed.messages.length, 4);
      await assert.rejects(resumed.prompt({ text: "stop", onStarted: () => {
        // The accepted turn's user message and native checkpoint must already survive a restart.
        assert.equal(resumed.messages.at(-1)?.text, "stop");
        const disk = readFileSync(sessionPath.slice("codex:".length), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
        assert.equal(disk.at(-2).message.text, "stop");
        assert.equal(disk.at(-1).type, "thread");
        void resumed.cancel();
      } }), /Codex turn interrupted/);
      assert.equal(resumed.isBusy(), false);
      assert.deepEqual(resumed.messages.map(({ text }) => text), ["first", "reply: first", "again", "reply: again", "stop", "reply: stop"]);
      const replies: string[] = [];
      const stopListening = resumed.subscribe(event => {
        if (event.type === "assistantFinal") replies.push(String(event.text));
      });
      await resumed.prompt({ text: "tool-fixture" });
      stopListening();
      assert.deepEqual(replies, ["Checking.", "Checked.", "guarded shell completed"]);
      const reopened = await runtime.open({ ...options, sessionPath });
      try {
        assert.deepEqual(reopened.messages.slice(-5).map(({ role, text }) => [role, text]), [
          ["user", "tool-fixture"],
          ["assistant", "Checking."],
          ["toolResult", "managed-shell-marker"],
          ["assistant", "Checked."],
          ["assistant", "guarded shell completed"],
        ]);
      } finally { reopened.dispose(); }
      // Each opening page restores the saved settings; unchanged, they must not touch the transcript, or the watcher
      // reads the write as an outside change and reopens the conversation for every page, in a loop.
      const transcript = sessionPath.slice("codex:".length);
      const before = readFileSync(transcript, "utf8");
      await resumed.configure(resumed.settings());
      await resumed.configure({ ...resumed.settings() });
      assert.equal(readFileSync(transcript, "utf8"), before);
      await resumed.configure({ ...resumed.settings(), enabledTools: ["joint_bob_bash"] });
      const settingsLines = readFileSync(transcript, "utf8").slice(before.length).trimEnd().split("\n").map((line) => JSON.parse(line));
      assert.deepEqual(settingsLines.map(({ type }) => type), ["settings"]);
    } finally { resumed.dispose(); }

    await getClusterNode();
    const owner = "codex-fixture";
    const profiles = ["Exhausted", "Backup"].map(label => createProviderProfile(owner, { label, provider: "codex" }));
    const pi = createProviderProfile(owner, { label: "Pi", provider: "openai-codex" });
    const pool = createSubscriptionPool(owner, { name: "Personal", profileIds: [pi.id, ...profiles.map(p => p.id)], fallbackModels: { codex: "fixture" } });
    setSubscriptionPoolChoice(owner, { scope: "default", scopeId: "", poolId: pool.id });
    const home = (index: number) => path.join(resolveDataDirectory(), "provider-profile-auth", profiles[index].id, "codex-home");
    await mkdir(home(0), { recursive: true });
    await writeFile(path.join(home(0), "exhausted"), "");
    const pooled = await runtime.open({ ...options, sessionId: randomUUID() });
    const initial = pooled.settings();
    const selected = await resolveSubscriptionPool({ engine: "codex", provider: initial.provider, projectId: project.id,
      workspaceId: project.type!, conversationId: pooled.id, accountId: owner, usage: "interactive", fixedProfile: false });
    assert.ok(selected);
    const attempts: string[] = [];
    await promptOnSubscriptionPool(pooled, selected, initial, candidate => resolvePoolModelSettings("codex", candidate.provider, initial),
      { text: "pooled" }, candidate => attempts.push(candidate.label));
    assert.deepEqual(attempts, ["Exhausted", "Backup"]);
    for (const index of [0, 1]) assert.equal(readFileSync(path.join(home(index), "sessions/native.jsonl"), "utf8").trim(), "pooled");
    const restored = await runtime.open({ ...options, sessionId: pooled.id, sessionPath: pooled.file });
    assert.deepEqual(restored.messages.map(message => message.text), ["pooled", "reply: pooled"]);
    restored.dispose();
    pooled.dispose();
  } finally {
    await supervisor.close();
    updateSettings(previous);
    await rm(root, { recursive: true, force: true });
  }
});
