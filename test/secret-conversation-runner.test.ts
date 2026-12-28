import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// 2026-12-27: "Contigos-Dev" and "Contigos-Prod" were attached to a conversation that MacBookPro-2 runs, from Ilia's Macbook.
// The attachment stayed on the Mac that made it, and the agent on MacBookPro-2 answered "the Secrets list still shows only agentleauge".
// Every module reads its data directory once, at import, so they are all loaded after it is set and the whole file shares one.
const root = mkdtempSync(path.join(os.tmpdir(), "joint-bob-secret-conversation-runner-"));
process.env.PI_WEB_DATA_DIR = root;
const { ClusterV2HttpError } = await import("../src/cluster-v2-errors.js");
const { getClusterNode } = await import("../src/cluster.js");
const { ensureClusterSharingPolicySchema } = await import("../src/cluster-sharing-policy.js");
const ownership = await import("../src/conversation-ownership.js");
const { PeerUnreachableError } = await import("../src/peer-presence.js");
const secrets = await import("../src/secrets.js");
const replication = await import("../src/secret-replication.js");
const { openNodeDatabase } = await import("../src/node-database.js");
const database = openNodeDatabase(path.join(root, "node.db"));
test.after(() => { database.close(); rmSync(root, { recursive: true, force: true }); });

const local = (await getClusterNode()).id;
/** Another of the person's machines. Twins share every secret, so they are the ones that may speak for a conversation. */
function twin(): string {
  const nodeId = randomUUID();
  ensureClusterSharingPolicySchema(database);
  database.prepare("INSERT INTO sharing_twins VALUES (?, ?)").run(...[local, nodeId].sort());
  return nodeId;
}
const saveAccount = (label: string) => secrets.saveSecretAccount({ label, provider: "custom", variables: [{ name: "PROJECT_TOKEN", kind: "value", value: `synthetic-${label}` }] });
/** A copy a cluster member shared: that member, not this machine, is where it was made. */
const madeElsewhere = (accountId: string) => database.prepare("UPDATE secret_accounts SET origin_node_id = ? WHERE id = ?").run(randomUUID(), accountId);
/** A conversation another machine runs, with an account another machine made. */
async function remoteConversation(tag: string, label: string) {
  const runner = twin();
  await ownership.claimConversationOwnership("codex", tag, runner);
  const account = await saveAccount(label);
  madeElsewhere(account.id);
  return { runner, scope: `codex:${tag}`, account };
}
const refused = (pattern: RegExp) => (error: unknown) => error instanceof replication.SecretAttachmentRefused && error.status === 409 && error.expose === true && pattern.test(error.message);

test("nothing is given for attachments before any secret was shared", async () => {
  // This node has not even the table that keeps them yet.
  await replication.catchUpConversationRunnerAttachments({ peer: () => assert.fail("nobody to tell"), post: async () => assert.fail("nothing to send") });
});

test("a twin's attachment to a conversation this machine runs is kept here, and its removal too", async () => {
  const mate = twin();
  const account = await saveAccount("Contigos-Dev");
  await ownership.claimConversationOwnership("codex", "optimize-uploads", local);
  const change = { accountId: account.id, scopeType: "conversation" as const, scopeId: "codex:optimize-uploads" };

  await replication.applyConversationRunnerAttachment(mate, { ...change, attached: true });
  assert.deepEqual((await secrets.getScopeSecretAccounts("conversation", change.scopeId)).accountIds, [account.id], "the agent here reads this machine's attachments");

  await replication.applyConversationRunnerAttachment(mate, { ...change, attached: false });
  assert.deepEqual((await secrets.getScopeSecretAccounts("conversation", change.scopeId)).accountIds, []);
});

test("a machine that is not the person's twin cannot attach a secret to a conversation here", async () => {
  const account = await saveAccount("Contigos-Dev");
  await ownership.claimConversationOwnership("pi", "run-here", local);
  await assert.rejects(replication.applyConversationRunnerAttachment(randomUUID(), { accountId: account.id, scopeType: "conversation", scopeId: "pi:run-here", attached: true }), /Forbidden/);
  assert.deepEqual((await secrets.getScopeSecretAccounts("conversation", "pi:run-here")).accountIds, []);
});

test("only the machine that runs a conversation keeps its attachments", async () => {
  const mate = twin();
  const account = await saveAccount("Contigos-Dev");
  await ownership.claimConversationOwnership("pi", "run-there", mate);
  await assert.rejects(replication.applyConversationRunnerAttachment(mate, { accountId: account.id, scopeType: "conversation", scopeId: "pi:run-there", attached: true }), /does not run the conversation/);
  assert.deepEqual((await secrets.getScopeSecretAccounts("conversation", "pi:run-there")).accountIds, []);
});

test("an account this machine never received is refused, not recorded as attached", async () => {
  const mate = twin();
  await ownership.claimConversationOwnership("pi", "run-here", local);
  await assert.rejects(replication.applyConversationRunnerAttachment(mate, { accountId: randomUUID(), scopeType: "conversation", scopeId: "pi:run-here", attached: true }), /does not have that secret account/);
  assert.deepEqual((await secrets.getScopeSecretAccounts("conversation", "pi:run-here")).accountIds, []);
});

/** What the machine that runs the conversation was asked, in place of the signed request. */
function runnerTransport(runner: string, name: string, refuse?: () => never) {
  const peer = { nodeId: runner, name, url: "http://127.0.0.1:1" };
  const posted: Array<{ peer: unknown; target: string; payload: unknown }> = [];
  return {
    posted,
    transport: {
      peer: (nodeId: string) => (nodeId === runner ? peer : undefined),
      post: async (to: unknown, target: string, payload: unknown) => { posted.push({ peer: to, target, payload }); refuse?.(); },
    },
  };
}

/** An attachment made on this machine to a conversation another machine runs, as the secrets panel leaves it. */
async function attachmentLeftHere(tag: string, label: string) {
  const { runner, scope, account } = await remoteConversation(tag, label);
  (await import("../src/server/scoped-credentials.js")).ensureSecretSharingSchema(database);
  database.prepare("INSERT INTO cluster_v2_local_secret_assignments VALUES ('conversation', ?, ?)").run(scope, account.id);
  return { runner, scope, account };
}

test("attachments made here to conversations other machines run are given again when those machines are heard from", async () => {
  const { runner, scope, account } = await attachmentLeftHere("again", "Contigos-Dev");
  const { transport, posted } = runnerTransport(runner, "MacBookPro-2.lan");
  await replication.catchUpConversationRunnerAttachments(transport);
  assert.deepEqual(posted.map((entry) => entry.payload), [{ accountId: account.id, scopeType: "conversation", scopeId: scope, attached: true }]);
});

test("only the machine that came back is told when one machine returns", async () => {
  const { runner } = await attachmentLeftHere("one-return", "Contigos-Dev");
  const { transport, posted } = runnerTransport(runner, "MacBookPro-2.lan");
  await replication.catchUpConversationRunnerAttachments(transport, randomUUID());
  assert.deepEqual(posted, []);
  await replication.catchUpConversationRunnerAttachments(transport, runner);
  assert.equal(posted.length, 1, "the one that came back is told");
});

test("a machine that does not take its conversation's secrets again does not stop the next one being told", async () => {
  const first = await attachmentLeftHere("stays", "Contigos-Dev");
  const second = await attachmentLeftHere("told-next", "Contigos-Prod");
  const posted: string[] = [];
  const transport = {
    peer: (nodeId: string) => ({ nodeId, name: nodeId, url: "http://127.0.0.1:1" }),
    post: async (_peer: unknown, _target: string, payload: { accountId: string }) => {
      posted.push(payload.accountId);
      if (payload.accountId === first.account.id) throw new ClusterV2HttpError(422, "Peer returned 422: This machine does not have that secret account");
    },
  };
  await replication.catchUpConversationRunnerAttachments(transport);
  assert.ok(posted.indexOf(first.account.id) >= 0 && posted.indexOf(first.account.id) < posted.indexOf(second.account.id), `the first refused and the second was still told: ${posted.join(", ")}`);
});

test("a conversation handed to another machine is said so once it is saved, and is then given the attachments made here to it", async () => {
  const runner = twin();
  const account = await saveAccount("Contigos-Dev");
  madeElsewhere(account.id);
  (await import("../src/server/scoped-credentials.js")).ensureSecretSharingSchema(database);
  database.prepare("INSERT INTO cluster_v2_local_secret_assignments VALUES ('conversation', 'codex:handed-over', ?)").run(account.id);
  const { transport, posted } = runnerTransport(runner, "MacBookPro-2.lan");
  await ownership.claimConversationOwnership("codex", "handed-over", local);
  await replication.catchUpConversationRunnerAttachments(transport);
  assert.deepEqual(posted, [], "while this machine runs the conversation there is nobody to give anything to");

  const told: Array<{ sessionId: string; ownerNodeId: string }> = [];
  ownership.onConversationRunElsewhere((record) => told.push(record));
  const here = (await ownership.getConversationOwnership("codex", "handed-over"))!;
  const moved = { ...here, ownerNodeId: runner, epoch: here.epoch + 1 };
  assert.equal((await ownership.compareAndSetConversationOwnership(here, moved, local)).accepted, true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(told, [moved], "the machine that hands a conversation over says so once it is saved");
  await replication.catchUpConversationRunnerAttachments(transport, told[0].ownerNodeId);
  assert.deepEqual(posted.map((entry) => [entry.target, entry.payload.accountId, entry.payload.scopeId, entry.payload.attached]),
    [["/api/cluster/v2/twins/credentials/conversation-attachment", account.id, "codex:handed-over", true]]);
});

test("a conversation another machine takes over itself is said so too, and one that stays here is not", async () => {
  const runner = twin();
  const told: Array<{ sessionId: string; ownerNodeId: string }> = [];
  ownership.onConversationRunElsewhere((record) => told.push(record));
  await ownership.claimConversationOwnership("pi", "stays-here", local);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const before = told.length;
  await ownership.claimConversationOwnership("pi", "stays-here", local);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(told.length, before, "a claim that changes nothing is not told again");

  const event = { id: randomUUID(), originNodeId: runner, entityType: "conversation.ownership", entityKey: "pi:taken-over", operation: "upsert",
    payload: { engine: "pi", sessionId: "taken-over", ownerNodeId: runner, epoch: 2, status: "owned", transferToNodeId: null, originNodeId: runner },
    createdAt: new Date().toISOString() };
  assert.equal(ownership.applyConversationOwnershipEvent(database, event).accepted, true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(told.slice(before).map((record) => [record.sessionId, record.ownerNodeId]), [["taken-over", runner]]);
});

test("a conversation another machine runs is told of an attachment made here to an account another machine made", async () => {
  const { runner, scope, account } = await remoteConversation("told", "Contigos-Dev");
  const { transport, posted } = runnerTransport(runner, "MacBookPro-2.lan");

  await replication.mirrorOnConversationRunner("conversation", scope, [account.id], [], transport);
  assert.deepEqual(posted, [{ peer: transport.peer(runner), target: "/api/cluster/v2/twins/credentials/conversation-attachment",
    payload: { accountId: account.id, scopeType: "conversation", scopeId: scope, attached: true } }]);

  await replication.mirrorOnConversationRunner("conversation", scope, [], [account.id], transport);
  assert.equal(posted.length, 2, "a removal is told too");
  assert.equal((posted[1].payload as { attached: boolean }).attached, false);
});

test("the change is refused when the machine that runs the conversation did not answer", async () => {
  const { runner, scope, account } = await remoteConversation("away", "Contigos-Dev");
  const { transport } = runnerTransport(runner, "MacBookPro-2.lan", () => { throw new PeerUnreachableError(runner); });
  await assert.rejects(replication.mirrorOnConversationRunner("conversation", scope, [account.id], [], transport),
    refused(/MacBookPro-2\.lan runs this conversation and did not answer, so "Contigos-Dev" was not attached\. Try again when it is online\./));
});

test("the change is refused with that machine's reason when it would not take the secret", async () => {
  const { runner, scope, account } = await remoteConversation("would-not", "Contigos-Prod");
  const { transport } = runnerTransport(runner, "MacBookPro-2.lan", () => { throw new ClusterV2HttpError(422, "Peer returned 422: This machine does not have that secret account"); });
  await assert.rejects(replication.mirrorOnConversationRunner("conversation", scope, [], [account.id], transport),
    refused(/MacBookPro-2\.lan runs this conversation and did not take "Contigos-Prod": This machine does not have that secret account\. Nothing was changed\./));
});

test("the change is refused when this machine has no route to the one that runs the conversation", async () => {
  const { runner, scope, account } = await remoteConversation("no-route", "Contigos-Dev");
  await assert.rejects(replication.mirrorOnConversationRunner("conversation", scope, [account.id], [], { peer: () => undefined, post: async () => assert.fail("nothing is sent without a route") }),
    refused(new RegExp(`^${runner} runs this conversation and cannot be reached from this machine, so "Contigos-Dev" was not attached\\.$`)));
});

test("a change the machine already took is taken back when it refuses a later one", async () => {
  const runner = twin();
  await ownership.claimConversationOwnership("codex", "partial", runner);
  const dev = await saveAccount("Contigos-Dev"), prod = await saveAccount("Contigos-Prod");
  madeElsewhere(dev.id);
  madeElsewhere(prod.id);
  const posted: Array<{ target: string; payload: { accountId: string; attached: boolean } }> = [];
  const transport = {
    peer: () => ({ nodeId: runner, name: "MacBookPro-2.lan", url: "http://127.0.0.1:1" }),
    post: async (_peer: unknown, target: string, payload: unknown) => {
      const change = payload as { accountId: string; attached: boolean };
      posted.push({ target, payload: change });
      if (change.accountId === prod.id && change.attached) throw new ClusterV2HttpError(422, "Peer returned 422: This machine does not have that secret account");
    },
  };
  await assert.rejects(replication.mirrorOnConversationRunner("conversation", "codex:partial", [dev.id, prod.id], [], transport),
    refused(/did not take "Contigos-Prod": This machine does not have that secret account\. Nothing was changed\./));
  assert.deepEqual(posted.map((entry) => [entry.target, entry.payload.accountId, entry.payload.attached]), [
    ["/api/cluster/v2/twins/credentials/conversation-attachment", dev.id, true],
    ["/api/cluster/v2/twins/credentials/conversation-attachment", prod.id, true],
    ["/api/cluster/v2/twins/credentials/conversation-attachment", dev.id, false],
  ], "the attachment it did take is taken back there before the person is told");
});

test("the person is told what that machine kept when a change could not be taken back", async () => {
  const runner = twin();
  await ownership.claimConversationOwnership("codex", "kept", runner);
  const dev = await saveAccount("Contigos-Dev"), prod = await saveAccount("Contigos-Prod");
  madeElsewhere(dev.id);
  madeElsewhere(prod.id);
  const transport = {
    peer: () => ({ nodeId: runner, name: "MacBookPro-2.lan", url: "http://127.0.0.1:1" }),
    post: async (_peer: unknown, _target: string, payload: unknown) => {
      const change = payload as { accountId: string; attached: boolean };
      if (!change.attached) throw new PeerUnreachableError(runner);
      if (change.accountId === prod.id) throw new ClusterV2HttpError(422, "Peer returned 422: This machine does not have that secret account");
    },
  };
  await assert.rejects(replication.mirrorOnConversationRunner("conversation", "codex:kept", [dev.id, prod.id], [], transport),
    refused(/did not take "Contigos-Prod": This machine does not have that secret account\. "Contigos-Dev" was attached there and could not be taken back; remove it on that machine\./));
});

test("an account made here is not sent again to a twin that runs the conversation, and is sent to any other machine", async () => {
  const runner = twin();
  await ownership.claimConversationOwnership("codex", "twin-runs", runner);
  const member = randomUUID();
  await ownership.claimConversationOwnership("codex", "member-runs", member);
  const account = await saveAccount("Made here");
  const peers = new Map([[runner, "MacBookPro-2.lan"], [member, "Idos-MacBook-Pro-3.local"]]);
  const posted: Array<{ target: string; payload: { scopeId: string; accountId: string; attached: boolean } }> = [];
  const transport = {
    peer: (nodeId: string) => (peers.has(nodeId) ? { nodeId, name: peers.get(nodeId)!, url: "http://127.0.0.1:1" } : undefined),
    post: async (_peer: unknown, target: string, payload: { scopeId: string; accountId: string; attached: boolean }) => { posted.push({ target, payload }); },
  };

  await replication.mirrorOnConversationRunner("conversation", "codex:twin-runs", [account.id], [], transport);
  assert.deepEqual(posted, [], "a twin receives the account with its attachments");

  await replication.mirrorOnConversationRunner("conversation", "codex:member-runs", [account.id], [], transport);
  assert.deepEqual(posted.map((entry) => [entry.target, entry.payload.scopeId, entry.payload.accountId, entry.payload.attached]),
    [["/api/cluster/v2/twins/credentials/conversation-attachment", "codex:member-runs", account.id, true]], "another machine only hears of it when told");
});

test("nothing is told for a conversation run here, one nobody runs, another scope, or an unchanged list", async () => {
  const account = await saveAccount("Made here");
  madeElsewhere(account.id);
  const runner = twin();
  await ownership.claimConversationOwnership("pi", "run-here", local);
  await ownership.claimConversationOwnership("codex", "same-list", runner);
  const quiet = { peer: () => assert.fail("nobody to tell"), post: async () => assert.fail("nothing to send") };

  await replication.mirrorOnConversationRunner("conversation", "pi:run-here", [account.id], [], quiet);
  await replication.mirrorOnConversationRunner("conversation", "pi:nobody-runs", [account.id], [], quiet);
  await replication.mirrorOnConversationRunner("workspace", "personal", [account.id], [], quiet);
  await replication.mirrorOnConversationRunner("conversation", "codex:same-list", [account.id], [account.id], quiet);
});
