// An account deleted on the machine that made it stayed on its twins with its old attachments, and one attached on a twin
// reached no other machine, so an agent running elsewhere never received it.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

async function eventually(check: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 40_000;
  while (true) {
    try { await check(); return; } catch (error) { if (Date.now() >= deadline) throw error; }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

test("an attachment made on a twin reaches the owner, and a deleted account leaves both", { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twin-secret-attachments-"));
  const children: Awaited<ReturnType<typeof startDevNode>>[] = [];
  try {
    const [a, b] = await Promise.all(["a", "b"].map((name) => seedDevEnvironment(path.join(root, name), 1)));
    const left = a.nodes[0], right = b.nodes[0];
    children.push(...await Promise.all([startDevNode(a, left), startDevNode(b, right)]));
    const sa = await signIn(a, left), sb = await signIn(b, right);
    const invitation = await api<{ link: string }>(left, sa, "POST", "/twins/invitations", { confirmOwnedData: true });
    assert.equal((await api(right, sb, "POST", "/twins/accept", { link: invitation.body.link, confirmOwnedData: true })).status, 201);
    const created = await api<{ account: { id: string } }>(left, sa, "POST", "/secrets/accounts", { label: "Twin account", provider: "custom", variables: [{ name: "TWIN_ACCOUNT", kind: "value", value: "synthetic" }] });
    const id = created.body.account.id;
    const listed = async (node: typeof left, session: typeof sa) => (await api<{ accounts: Array<{ id: string; attached: boolean }> }>(node, session, "GET", "/secrets")).body.accounts.find((account) => account.id === id);
    await eventually(async () => assert.equal((await listed(right, sb))?.attached, false));

    const scope = "/secrets/scopes/conversation/claude:twin-attached";
    assert.deepEqual((await api<{ accountIds: string[] }>(right, sb, "PUT", scope, { accountIds: [id] })).body.accountIds, [id]);
    assert.deepEqual((await api<{ accountIds: string[] }>(left, sa, "GET", scope)).body.accountIds, [id], "the owner has it as soon as the twin's save is answered");
    assert.deepEqual((await api<{ accountIds: string[] }>(right, sb, "PUT", scope, { accountIds: [] })).body.accountIds, []);
    assert.deepEqual((await api<{ accountIds: string[] }>(left, sa, "GET", scope)).body.accountIds, [], "detaching follows the same way");

    await api(right, sb, "PUT", scope, { accountIds: [id] });
    assert.equal((await api(left, sa, "DELETE", `/secrets/accounts/${id}`)).status, 200);
    await eventually(async () => {
      assert.equal(await listed(right, sb), undefined);
      assert.deepEqual((await api<{ accountIds: string[] }>(right, sb, "GET", scope)).body.accountIds, []);
    });
  } finally {
    await Promise.all(children.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
