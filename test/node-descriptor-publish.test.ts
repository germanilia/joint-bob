// A machine's saved name and URL go to every cluster it is in, through each cluster's manager.
// 2026-12-11: ai-kms-test had been off since the day before and its cluster sorted first, so
// saving this Mac's address failed there and never reached the Home or Contigos clusters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChildProcess } from "node:child_process";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";

async function eventually(check: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { await check(); return; } catch (error) { if (Date.now() > deadline) throw error; }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function createClusterWith(manager: SeededNode, managerSession: SignedIn, member: SeededNode, memberSession: SignedIn, name: string): Promise<string> {
  const created = await api<{ snapshot: { body: { clusterId: string } } }>(manager, managerSession, "POST", "/clusters", { name });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const clusterId = created.body.snapshot.body.clusterId;
  const invitation = await api<{ link: string }>(manager, managerSession, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
  assert.equal(invitation.status, 201, JSON.stringify(invitation.body));
  const joined = await api(member, memberSession, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() });
  assert.equal(joined.status, 201, JSON.stringify(joined.body));
  return clusterId;
}

/** The name `viewer`'s copy of the cluster's signed membership lists for `member`. */
async function listedName(viewer: SeededNode, session: SignedIn, clusterId: string, member: SeededNode): Promise<string | undefined> {
  const listed = await api<{ clusters: Array<{ id: string; members: Array<{ nodeId: string; name: string }> }> }>(viewer, session, "GET", "/clusters");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  return listed.body.clusters.find((cluster) => cluster.id === clusterId)?.members.find((entry) => entry.nodeId === member.nodeId)?.name;
}

test("a saved name reaches every cluster whose manager answers, and a manager that was off gets it when the machine starts again", { timeout: 180_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "node-descriptor-"));
  const environments: DevEnvironment[] = [];
  const running = new Map<string, ChildProcess>();
  try {
    for (const key of ["a", "b", "c"]) environments.push(await seedDevEnvironment(path.join(root, key), 1));
    const [a, b, c] = environments.map((environment) => environment.nodes[0]);
    const [envA, envB, envC] = environments;
    const start = async (environment: DevEnvironment, node: SeededNode) => { running.set(node.key + environment.root, await startDevNode(environment, node)); };
    const stop = async (environment: DevEnvironment, node: SeededNode) => {
      const child = running.get(node.key + environment.root);
      running.delete(node.key + environment.root);
      if (child) await stopDevNode(child);
    };
    for (const [environment, node] of [[envA, a], [envB, b], [envC, c]] as const) await start(environment, node);
    const [sa, sb, sc] = await Promise.all([signIn(envA, a), signIn(envB, b), signIn(envC, c)]);
    const managedByB = await createClusterWith(b, sb, a, sa, "Managed by B");
    const managedByC = await createClusterWith(c, sc, a, sa, "Managed by C");
    await stop(envB, b);

    const saved = await api<{ node: { name: string }; unreached: Array<{ kind: string; id: string; name: string }> }>(a, sa, "PUT", "/cluster/node", { name: "Alpha renamed", url: a.url });
    assert.equal(saved.status, 200, `the name is saved although one manager is off: ${JSON.stringify(saved.body)}`);
    assert.equal(saved.body.node.name, "Alpha renamed");
    assert.deepEqual(saved.body.unreached.map((target) => [target.kind, target.id, target.name]), [["cluster", managedByB, "Managed by B"]], "only the cluster whose manager is off is named");
    await eventually(async () => assert.equal(await listedName(c, sc, managedByC, a), "Alpha renamed", "the cluster whose manager answers lists the new name"));

    await start(envB, b);
    const sb2 = await signIn(envB, b);
    assert.notEqual(await listedName(b, sb2, managedByB, a), "Alpha renamed", "nothing has told the manager that was off yet");
    await stop(envA, a);
    await start(envA, a);
    await eventually(async () => assert.equal(await listedName(b, sb2, managedByB, a), "Alpha renamed", "the machine's next start sent it"));
  } finally {
    await Promise.all([...running.values()].map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
