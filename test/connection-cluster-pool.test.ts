import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { signedNodeRequest } from "./signed-node-request.js";
import WebSocket from "ws";
import { openChat, waitFor } from "./queued-prompt-harness.js";

test("Connections cluster pool assignments publish a shared rule, not a personal exception", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-connection-cluster-pool-"));
  const environment = await seedDevEnvironment(root, 2);
  const [manager, member] = environment.nodes;
  const servers = await Promise.all(environment.nodes.map(node => startDevNode(environment, node)));
  try {
    const [managerSession, memberSession] = await Promise.all(environment.nodes.map(node => signIn(environment, node)));
    const created = await api<{ snapshot: { body: { clusterId: string } } }>(manager, managerSession, "POST", "/clusters", { name: "Contigos fixture" });
    assert.equal(created.status, 201);
    const clusterId = created.body.snapshot.body.clusterId;
    const invitation = await api<{ link: string }>(manager, managerSession, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
    assert.equal(invitation.status, 201);
    assert.equal((await api(member, memberSession, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() })).status, 201);
    const profile = await api<{ profile: { id: string } }>(manager, managerSession, "POST", "/provider-profiles", { provider: "openai-codex", label: "Hosted Codex" });
    assert.equal(profile.status, 201);
    const claudeProfile = await api<{ profile: { id: string } }>(manager, managerSession, "POST", "/provider-profiles", { provider: "claude", label: "Hosted Claude" });
    assert.equal(claudeProfile.status, 201);
    const pool = await api<{ pool: { id: string } }>(manager, managerSession, "POST", "/provider-profiles/pools", { name: "Contigos shared", profileIds: [profile.body.profile.id, claudeProfile.body.profile.id], fallbackModels: {} });
    assert.equal(pool.status, 201);
    const choice = { scope: "cluster", scopeId: clusterId, poolId: pool.body.pool.id };
    const saved = await api(manager, managerSession, "PUT", "/provider-profiles/pool-selection", choice);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const rule = await api<{ assignment: { poolId: string; poolOwnerNodeId: string } | null }>(manager, managerSession, "GET", `/clusters/${clusterId}/subscription-pool`);
    assert.equal(rule.body.assignment?.poolId, pool.body.pool.id, "the Connections save must publish the mandatory pool for the actual cluster");
    assert.equal(rule.body.assignment?.poolOwnerNodeId, manager.nodeId);
    const grants = await api<{ pools: Array<{ poolId: string; enabled: boolean }> }>(manager, managerSession, "GET", `/clusters/${clusterId}/pool-grants`);
    assert.ok(grants.body.pools.some(item => item.poolId === pool.body.pool.id && item.enabled));
    const inherited = await api<{ rules: Array<{ clusterId: string; poolId: string; providers: string[] }> }>(member, memberSession, "GET", "/provider-profiles/relay-rules");
    assert.ok(inherited.body.rules.some(item => item.clusterId === clusterId && item.poolId === pool.body.pool.id && item.providers.includes("openai-codex")), JSON.stringify(inherited.body));
    // fix: a member with no sign-in of its own was told "No agent is installed and signed in on this node" though the cluster's pool could run its agents.
    const signedOut = path.join(root, "signed-out-cli");
    await writeFile(signedOut, `#!/bin/sh\ncase "$1" in\n  --version) echo "1.0.0" ;;\n  *) echo "Not logged in"; exit 1 ;;\nesac\n`);
    await chmod(signedOut, 0o755);
    const memberSettings = (await api<{ runtimes: Record<string, Record<string, unknown>> }>(member, memberSession, "GET", "/settings")).body;
    const signOut = await api(member, memberSession, "PUT", "/settings", { runtimes: { ...memberSettings.runtimes,
      claude: { ...memberSettings.runtimes.claude, executable: signedOut }, kiro: { ...memberSettings.runtimes.kiro, executable: signedOut } } });
    assert.equal(signOut.status, 200, JSON.stringify(signOut.body));
    const harnesses = Object.fromEntries((await api<{ harnesses: Array<{ id: string; ready: boolean }> }>(member, memberSession, "GET", "/harnesses")).body.harnesses.map(item => [item.id, item.ready]));
    assert.equal(harnesses.claude, true, "Claude runs on the cluster pool's Claude member without a sign-in here");
    assert.equal(harnesses.kiro, false, "a pool never runs Kiro, so Kiro still needs a sign-in here");
    const memberProfiles = await api<{ profiles: Array<{ id: string }> }>(member, memberSession, "GET", "/provider-profiles");
    assert.equal(memberProfiles.body.profiles.some(item => item.id === profile.body.profile.id), false, "cluster access must not copy the owner's profiles or credentials");
    const createdProject = await api<{ project: { id: string } }>(member, memberSession, "POST", "/projects", { name: "Pool models", path: path.join(root, "pool-models"), synced: false });
    assert.equal(createdProject.status, 201, JSON.stringify(createdProject.body));
    const project = createdProject.body.project;
    const projectPolicy = await api<{ generation: number }>(member, memberSession, "GET", `/sharing/project/${project.id}`);
    assert.equal(projectPolicy.status, 200, JSON.stringify(projectPolicy.body));
    const projectShare = await api(member, memberSession, "PUT", `/sharing/project/${project.id}`, { expectedGeneration: projectPolicy.body.generation, shares: [{ clusterId, projectId: null }] });
    assert.equal(projectShare.status, 200, JSON.stringify(projectShare.body));
    const sharedProject = await api<{ shares: Array<{ clusterId: string }> }>(member, memberSession, "GET", `/sharing/project/${project.id}`);
    assert.ok(sharedProject.body.shares?.some(share => share.clusterId === clusterId), JSON.stringify(sharedProject.body));
    const socket = new WebSocket(`${member.url.replace("http:", "ws:")}/ws?projectId=${project.id}&sessionPath=new`, { headers: { Cookie: memberSession.cookie, Origin: member.url } });
    try {
      const listed = await new Promise<Array<{ provider: string; id: string }>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for pool-backed model choices")), 15_000);
        socket.on("error", reject);
        socket.on("message", raw => {
          const event = JSON.parse(raw.toString());
          if (event.type === "ready") socket.send(JSON.stringify({ type: "models" }));
          if (event.type === "error") { clearTimeout(timer); reject(new Error(event.error)); }
          if (event.type === "models") { clearTimeout(timer); resolve(event.models); }
        });
      });
      const selected = listed.find(model => model.provider === "openai-codex");
      assert.ok(selected, `a remote cluster pool must offer Codex models without a local sign-in: ${JSON.stringify(listed.map(({ provider, id }) => [provider, id]))}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out selecting a pool-backed model")), 15_000);
        socket.on("message", raw => {
          const event = JSON.parse(raw.toString());
          if (event.type === "error") { clearTimeout(timer); reject(new Error(event.error)); }
          if (event.type === "status" && event.status?.model?.provider === selected.provider && event.status?.model?.id === selected.id) { clearTimeout(timer); resolve(); }
        });
        socket.send(JSON.stringify({ type: "setModel", provider: selected.provider, modelId: selected.id }));
      });
    } finally { socket.terminate(); }
    assert.equal((await api(manager, managerSession, "PUT", `/provider-profiles/${profile.body.profile.id}/sharing`, { shared: true })).status, 200);
    const probe = await signedNodeRequest(environment, member, manager, "POST", "/api/cluster/v2/subscription-pools/proxy", { clusterId, poolId: pool.body.pool.id, profileId: profile.body.profile.id });
    assert.equal(probe.status, 409, "a granted pool authorizes even a shared profile; the synthetic profile has no login, not a permission denial");
    await probe.arrayBuffer();

    const credentials = path.join(manager.dataDir, "provider-profile-auth", claudeProfile.body.profile.id);
    await mkdir(credentials, { recursive: true });
    await writeFile(path.join(credentials, "auth.json"), JSON.stringify({
      anthropic: { type: "oauth", access: "fixture-host-access", refresh: "fixture-host-refresh", expires: Date.now() + 86_400_000 },
    }));
    const claude = path.join(root, "claude-fixture");
    await writeFile(claude, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.1"); process.exit(0); }
const usingPool = process.env.ANTHROPIC_BASE_URL?.startsWith("http://127.0.0.1:") &&
  Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN) && process.env.CLAUDE_CODE_OAUTH_TOKEN !== "fixture-host-access";
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: Boolean(usingPool) })); process.exit(usingPool ? 0 : 1); }
if (!usingPool) process.exit(1);
let input = "";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  const send = value => console.log(JSON.stringify(value));
  if (input.includes('"request_id":"models"')) {
    send({ type: "control_response", response: { request_id: "models", response: {
      models: [{ value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Fixture Opus" }]
    } } });
    return;
  }
  const session_id = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
  send({ type: "system", subtype: "init", session_id });
  send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Cluster Claude answered." }] } });
  send({ type: "result", subtype: "success", session_id, result: "Cluster Claude answered.", is_error: false });
});
`);
    await chmod(claude, 0o700);
    assert.equal((await api(member, memberSession, "PUT", "/settings", { runtimes: { ...memberSettings.runtimes,
      claude: { ...memberSettings.runtimes.claude, executable: claude }, kiro: { ...memberSettings.runtimes.kiro, executable: signedOut } } })).status, 200);
    const policy = await api(manager, managerSession, "PUT", `/clusters/${clusterId}/agent-policy`, {
      expectedEpoch: 1, sourceRelayNodeId: null, policy: { guardian: null },
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const chat = openChat(member.url, memberSession.cookie, project.id, "claude:new", { routingScope: "harness" });
    try {
      await waitFor(chat.messages, () => chat.messages.some(message => message.type === "ready"));
      chat.socket.send(JSON.stringify({ type: "prompt", message: "Use the cluster's Claude subscription", requestId: randomUUID() }));
      await waitFor(chat.messages, () => chat.messages.some(message => ["promptCompleted", "promptFailed", "error"].includes(String(message.type))));
      assert.ok(chat.messages.some(message => message.type === "promptCompleted"), JSON.stringify(chat.messages.filter(message => message.type === "error" || message.type === "promptFailed")));
      assert.equal(chat.messages.find(message => message.type === "promptRouted" && message.mapped)?.modelId, "opus");
      assert.equal((chat.messages.find(message => message.type === "turnConnection")?.pool as { nodeName?: string } | undefined)?.nodeName, manager.name);
    } finally { chat.socket.terminate(); }
    assert.equal((await api(member, memberSession, "PUT", "/provider-profiles/pool-selection", { ...choice, poolId: null })).status, 403, "a member cannot clear the shared cluster assignment");
    const removed = await api(manager, managerSession, "PUT", "/provider-profiles/pool-selection", { ...choice, poolId: null });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const cleared = await api<{ assignment: unknown }>(manager, managerSession, "GET", `/clusters/${clusterId}/subscription-pool`);
    assert.equal(cleared.body.assignment, null);
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
