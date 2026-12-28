import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Express } from "express";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function listen(app: Express) {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error("Missing session cookie");
  return cookie.split(";", 1)[0];
}

const TOLD_PATH = "/api/cluster/v2/twins/credentials/conversation-attachment";
const scope = "codex:optimize-uploads";

test("a secret attached to a conversation another machine runs is given to that machine, and is not attached here when that machine refuses", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-secret-runner-api-"));
  const previousDataDir = process.env.PI_WEB_DATA_DIR;
  const previousUsername = process.env.MASTER_BOB_ADMIN_USERNAME;
  const previousPassword = process.env.MASTER_BOB_INITIAL_PASSWORD;
  let node: Awaited<ReturnType<typeof listen>> | undefined;
  let runner: ReturnType<typeof createServer> | undefined;
  try {
    process.env.PI_WEB_DATA_DIR = root;
    process.env.MASTER_BOB_ADMIN_USERNAME = "admin";
    process.env.MASTER_BOB_INITIAL_PASSWORD = "initial-password";
    // The machine that runs the conversation. It only records what it is asked to attach, and answers as told.
    const asked: Array<{ path: string; body: { accountId: string; attached: boolean } | null }> = [];
    let answer = { status: 200, body: { ok: true } };
    runner = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => { text += chunk; });
      request.on("end", () => {
        let body: { accountId: string; attached: boolean } | null = null;
        try { body = JSON.parse(text); } catch { body = null; }
        asked.push({ path: request.url ?? "", body });
        response.writeHead(answer.status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => runner!.listen(0, "127.0.0.1", resolve));
    const runnerUrl = `http://127.0.0.1:${(runner.address() as AddressInfo).port}`;

    const app = await import("../src/app.js");
    // Read after the app, so these are the instances the app itself uses, bound to this test's data directory.
    const { openNodeDatabase } = await import("../src/node-database.js");
    const { ensureResourceSharingSchema } = await import("../src/cluster-sharing.js");
    const { ensurePeerEndpointSchema } = await import("../src/cluster-peer-endpoints.js");
    const { claimConversationOwnership } = await import("../src/conversation-ownership.js");
    node = await listen(app.createApp());
    const login = await fetch(`${node.baseUrl}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "initial-password" }),
    });
    const loginText = await login.text();
    assert.equal(login.status, 200, `login: ${loginText}`);
    const cookie = sessionCookie(login);
    const { csrfToken } = JSON.parse(loginText) as { csrfToken: string };
    assert.equal((await fetch(`${node.baseUrl}/api/auth/change-password`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ currentPassword: "initial-password", newPassword: "replacement-password" }),
    })).status, 204);
    const headers = { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };

    // MacBookPro-2 runs the conversation; this machine reaches it through their cluster.
    const database = openNodeDatabase(path.join(root, "node.db"));
    database.exec("PRAGMA busy_timeout = 5000");
    const local = (database.prepare("SELECT id FROM cluster_node").get() as { id: string }).id;
    // A node signs peer requests with the identity it gets when it first joins a cluster or pairs as a twin. This one never did.
    (await import("../src/cluster-identity.js")).getOrCreateClusterIdentity(database, local);
    const runnerId = randomUUID(), clusterId = randomUUID(), relationship = randomUUID();
    ensureResourceSharingSchema(database);
    ensurePeerEndpointSchema(database);
    database.exec("BEGIN IMMEDIATE");
    try {
      database.prepare("INSERT INTO sharing_clusters (id, name, original_node_id, manager_node_id, manager_epoch, next_join_sequence, closed) VALUES (?, 'Contigos', ?, ?, 1, 3, 0)").run(clusterId, local, local);
      database.prepare("INSERT INTO sharing_memberships (cluster_id, node_id, auto_share_projects, join_sequence) VALUES (?, ?, 0, 1), (?, ?, 0, 2)").run(clusterId, local, clusterId, runnerId);
      database.prepare("INSERT INTO cluster_v2_peer_endpoints (context_kind, context_id, node_id, name, url) VALUES ('cluster', ?, ?, 'MacBookPro-2.lan', ?)").run(clusterId, runnerId, runnerUrl);
    } finally { database.exec("COMMIT"); }
    await claimConversationOwnership("codex", "optimize-uploads", runnerId);

    const save = async (label: string) => {
      const created = await fetch(`${node.baseUrl}/api/secrets/accounts`, { method: "POST", headers, body: JSON.stringify({ label, provider: "custom", variables: [{ name: "PROJECT_TOKEN", kind: "value", value: `synthetic-${label}` }] }) });
      assert.equal(created.status, 201);
      const { account } = await created.json() as { account: { id: string } };
      // A copy a cluster member shared: that member, not this machine, is where it was made.
      database.prepare("UPDATE secret_accounts SET origin_node_id = ? WHERE id = ?").run(randomUUID(), account.id);
      return account.id;
    };
    const url = `${node.baseUrl}/api/secrets/scopes/conversation/${encodeURIComponent(scope)}`;
    const attachedHere = async () => ((await (await fetch(url, { headers: { Cookie: cookie } })).json()) as { accountIds: string[] }).accountIds;
    const dev = await save("Contigos-Dev"), prod = await save("Contigos-Prod");

    const attached = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ accountIds: [dev] }) });
    assert.equal(attached.status, 200, await attached.text());
    assert.deepEqual(asked.filter((entry) => entry.path === TOLD_PATH).map((entry) => entry.body), [{ accountId: dev, scopeType: "conversation", scopeId: scope, attached: true }]);
    assert.deepEqual(await attachedHere(), [dev]);

    answer = { status: 422, body: { error: "This machine does not have that secret account" } };
    const refused = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ accountIds: [dev, prod] }) });
    assert.equal(refused.status, 409);
    const { error } = await refused.json() as { error: string };
    assert.match(error, /MacBookPro-2\.lan runs this conversation and did not take "Contigos-Prod": This machine does not have that secret account\. Nothing was changed\./);
    assert.deepEqual(await attachedHere(), [dev], "a change the other machine did not take is not kept here either");

    answer = { status: 200, body: { ok: true } };
    const removed = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ accountIds: [] }) });
    assert.equal(removed.status, 200, await removed.text());
    assert.deepEqual(asked.filter((entry) => entry.path === TOLD_PATH).map((entry) => entry.body).at(-1), { accountId: dev, scopeType: "conversation", scopeId: scope, attached: false }, "a removal is told too");
    assert.deepEqual(await attachedHere(), []);

    // An attachment made here before this version reached only this machine. It is given when the other machine is heard from again.
    (await import("../src/server/scoped-credentials.js")).ensureSecretSharingSchema(database);
    database.prepare("INSERT INTO cluster_v2_local_secret_assignments VALUES ('conversation', ?, ?)").run(scope, dev);
    const { catchUpConversationSecrets } = await import("../src/server/peer-return.js");
    asked.length = 0;
    await catchUpConversationSecrets(randomUUID());
    assert.deepEqual(asked, [], "another machine coming back tells it nothing");
    await catchUpConversationSecrets();
    assert.deepEqual(asked.map((entry) => [entry.path, entry.body]), [[TOLD_PATH, { accountId: dev, scopeType: "conversation", scopeId: scope, attached: true }]]);

    // A conversation that moves to the other machine takes its attachments with it, as soon as it runs there.
    (await import("../src/server/peer-return.js")).resumeDeliveriesOnReturn();
    const ownership = await import("../src/conversation-ownership.js");
    const runOn = async (from: { ownerNodeId: string; epoch: number }, ownerNodeId: string) => {
      const next = { ...from, ownerNodeId, epoch: from.epoch + 1 };
      assert.equal((await ownership.compareAndSetConversationOwnership(await ownership.getConversationOwnership("codex", "optimize-uploads"), next, local)).accepted, true);
      return next;
    };
    let current = await runOn((await ownership.getConversationOwnership("codex", "optimize-uploads"))!, local);
    asked.length = 0;
    current = await runOn(current, runnerId);
    const deadline = Date.now() + 10000;
    while (!asked.some((entry) => entry.path === TOLD_PATH) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(asked.filter((entry) => entry.path === TOLD_PATH).map((entry) => entry.body), [{ accountId: dev, scopeType: "conversation", scopeId: scope, attached: true }], "given as soon as the other machine runs it");
    database.close();
  } finally {
    await node?.close();
    await new Promise<void>((resolve) => runner?.close(() => resolve()));
    if (previousDataDir === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previousDataDir;
    if (previousUsername === undefined) delete process.env.MASTER_BOB_ADMIN_USERNAME; else process.env.MASTER_BOB_ADMIN_USERNAME = previousUsername;
    if (previousPassword === undefined) delete process.env.MASTER_BOB_INITIAL_PASSWORD; else process.env.MASTER_BOB_INITIAL_PASSWORD = previousPassword;
    await rm(root, { recursive: true, force: true });
  }
});
