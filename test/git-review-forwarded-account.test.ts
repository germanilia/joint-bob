import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("an AI git request forwarded to the owner node runs as the person who asked", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "git-forwarded-account-"));
  const servers: ChildProcess[] = [];
  try {
    const environment = await seedDevEnvironment(root, 2);
    const [local, peer] = environment.nodes;
    // The owner node's own Claude sign-in is signed out.
    const executable = path.join(root, "claude-signed-out.mjs");
    await writeFile(executable, "#!/usr/bin/env node\nconsole.log(JSON.stringify({ loggedIn: false }));\nprocess.exit(1);\n");
    await chmod(executable, 0o755);
    const settings = openNodeDatabase(path.join(peer.dataDir, "node.db"));
    try { settings.prepare("UPDATE node_settings SET value = ? WHERE key = 'claude.executable'").run(executable); }
    finally { settings.close(); }
    for (const node of environment.nodes) servers.push(await startDevNode(environment, node));
    await pairTwinNodes(environment);
    const session = await signIn(environment, local), peerSession = await signIn(environment, peer);
    const projectId = local.projects[0].id;
    const question = { harnessId: "claude", modelId: "sonnet", thinkingLevel: "medium", selection: { scope: "context" }, context: "a fixture log", question: "What failed?" };
    const ask = () => api<{ error: string }>(local, session, "POST", `/projects/${projectId}/git/ask?nodeId=${peer.nodeId}`, question);

    const profile = await api<{ profile: { id: string } }>(peer, peerSession, "POST", "/provider-profiles", { label: "Fixture subscription", provider: "claude" });
    assert.equal(profile.status, 201, JSON.stringify(profile.body));
    const selected = await api(peer, peerSession, "PUT", "/provider-profiles/selection", { provider: "claude", scope: "default", scopeId: "", profileId: profile.body.profile.id });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));

    const forwarded = await ask();
    assert.notEqual(forwarded.status, 200);
    assert.doesNotMatch(forwarded.body.error, /uses that machine's own sign-in/, "the asker's chosen profile must apply, not the machine's sign-in");
    assert.match(forwarded.body.error, /Fixture subscription|profile/i);

    const target = `/api/cluster/v2/runtime/git/ask?projectId=${projectId}&actingAccount=${"f".repeat(32)}`;
    const body = JSON.stringify(question);
    // Signed in a child process, which holds the sending node's key.
    const authorization = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { openNodeDatabase } from "./src/node-database.ts";
      import { signClusterRequest } from "./src/cluster-protocol.ts";
      const db = openNodeDatabase(process.env.JOINT_BOB_DATA_DIR + "/node.db");
      process.stdout.write(signClusterRequest(db, ${JSON.stringify(local.nodeId)}, ${JSON.stringify(peer.nodeId)}, "POST", ${JSON.stringify(target)}, Buffer.from(${JSON.stringify(body)})));
      db.close();
    `], { env: { ...process.env, HOME: environment.home, JOINT_BOB_DATA_DIR: local.dataDir }, encoding: "utf8" });
    const stranger = await fetch(`${peer.url}${target}`, { method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" }, body });
    assert.equal(stranger.status, 409);
    assert.match((await stranger.json() as { error: string }).error, /does not know your account/);
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
