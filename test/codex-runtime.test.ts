import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nativeSubscriptionModels } from "../src/server/subscription-model-catalog.js";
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
    event("item/agentMessage/delta",{turnId:"native-turn",delta:"guarded shell completed"});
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
    fs.appendFileSync(native,text+"\\n");
    const turn = {id:"native-turn",status:"inProgress"};
    send({id:msg.id,result:{turn}});
    if (text === "tool-fixture") {
      send({id:"managed-shell",method:"item/tool/call",params:{threadId:thread.id,turnId:turn.id,tool:"joint_bob_bash",namespace:null,arguments:{command:"printf managed-shell-marker"}}});
      return;
    }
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
    const unsubscribe = conversation.subscribe((event) => { if (event.type === "textDelta") streamed.push(String(event.text)); });
    const callbacks: string[] = [];
    await conversation.prompt({ text: "first", images: [{ type: "image", mimeType: "image/png", data: "Zml4dHVyZQ==" }],
      beforeStart: async () => { callbacks.push("fence"); }, onProcess: (pid, group) => { assert.ok(pid > 0 && group); callbacks.push("process"); },
      onStarted: () => { callbacks.push("started"); } });
    assert.deepEqual(callbacks, ["fence", "process", "started"]);
    assert.deepEqual(streamed, ["reply: first"]);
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
    assert.deepEqual(branched.messages.map(({ text }) => text), ["first", "reply: first"]);
    branched.dispose();
    const resumed = await runtime.open({ ...options, sessionPath });
    try {
      assert.deepEqual(resumed.messages.map(({ text }) => text), ["first", "reply: first"]);
      await resumed.prompt({ text: "again" });
      let compactionFenced = false;
      await resumed.compact(undefined, async () => { compactionFenced = true; });
      assert.equal(compactionFenced, true);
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
      await resumed.prompt({ text: "tool-fixture" });
      assert.equal(resumed.messages.at(-1)?.text, "guarded shell completed");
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
  } finally {
    await supervisor.close();
    updateSettings(previous);
    await rm(root, { recursive: true, force: true });
  }
});
