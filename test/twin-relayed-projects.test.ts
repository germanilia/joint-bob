// Twins are one person's machines and keep the same projects. A project that another machine
// owns and shares through a cluster reaches only the twin that is in that cluster; that twin
// passes it on to the other one, with its files, and withdraws it when the owner takes it back.
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, freePort, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { openNodeDatabase } from "../src/node-database.js";

interface Listed { id: string; name: string; path: string; type: string }

async function listed(node: SeededNode, session: SignedIn, projectId: string): Promise<Listed | undefined> {
  const answer = await api<{ projects: Listed[] }>(node, session, "GET", "/projects?syncStatus=false");
  return answer.body.projects.find((project) => project.id === projectId);
}

async function waitFor<T>(read: () => Promise<T | undefined | false>, message: string, timeoutMs = 90_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function relays(dataDir: string): Array<{ resource_id: string; holder_node_id: string; recipient_node_id: string }> {
  const db = openNodeDatabase(path.join(dataDir, "node.db"), { readOnly: true });
  try {
    return (db.prepare("SELECT resource_id,holder_node_id,recipient_node_id FROM sharing_twin_relays ORDER BY resource_id").all() as Array<Record<string, string>>)
      .map((row) => ({ resource_id: row.resource_id, holder_node_id: row.holder_node_id, recipient_node_id: row.recipient_node_id }));
  } finally {
    db.close();
  }
}

/** How many of `origin`'s events this node applied, and of which kinds. */
function eventsFrom(dataDir: string, origin: string): string[] {
  const db = openNodeDatabase(path.join(dataDir, "node.db"), { readOnly: true });
  try {
    return (db.prepare("SELECT event_id FROM replication_inbox WHERE origin_node_id=? ORDER BY event_id").all(origin) as Array<{ event_id: string }>).map((row) => row.event_id);
  } finally {
    db.close();
  }
}

test("a twin passes on the projects it holds from another machine's cluster, and withdraws them", { timeout: 600_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twin-relayed-projects-"));
  const servers: ChildProcess[] = [];
  try {
    const [o, h, t] = await Promise.all(["owner", "holder", "twin"].map((name) => seedDevEnvironment(path.join(root, name), 1, { appCredentials: false })));
    const owner = o.nodes[0], holder = h.nodes[0], twin = t.nodes[0];
    // The fixture generator reuses demo session ids across independent environments.
    for (const environment of [h, t]) for (const folder of [[".pi", "sessions"], [".claude", "projects"]]) await rm(path.join(environment.home, ...folder), { recursive: true, force: true });
    for (const [environment, node] of [[o, owner], [h, holder], [t, twin]] as const) {
      servers.push(await startDevNode(environment, node, { JOINT_BOB_FILE_SYNC: "1", JOINT_BOB_FILE_SYNC_SETTLE_MS: "1000", JOINT_BOB_FILE_SYNC_PORT: String(await freePort()), JOINT_BOB_FILE_SYNC_LISTEN: "127.0.0.1" }));
    }
    const [so, sh, st] = await Promise.all([signIn(o, owner), signIn(h, holder), signIn(t, twin)]);

    // The owner shares one project with a cluster that only the holder joins.
    const created = await api<{ snapshot: { body: { clusterId: string } } }>(owner, so, "POST", "/clusters", { name: "Someone else's" });
    const clusterId = created.body.snapshot.body.clusterId;
    const invitation = await api<{ link: string }>(owner, so, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
    assert.equal((await api(holder, sh, "POST", "/clusters/join", { link: invitation.body.link, requestId: randomUUID() })).status, 201);
    const project = owner.projects.find((candidate) => candidate.name === "Internal Assistant")!;
    await writeFile(path.join(project.path, "from-owner.txt"), "owner's file");
    assert.equal((await api(owner, so, "PUT", `/clusters/${clusterId}/sharing`, { projectIds: [project.id], workspaceIds: [], confirmOwnedData: true })).status, 200);
    const onHolder = await waitFor(() => listed(holder, sh, project.id), "the holder never received the project through the cluster");

    // The holder and the twin pair; the twin is in none of the owner's clusters.
    await pairTwinNodes({ ...h, nodes: [holder, twin] });
    const onTwin = await waitFor(() => listed(twin, st, project.id), "the twin never received the project its twin holds");
    assert.equal(onTwin.name, onHolder.name);
    assert.equal(onTwin.type, onHolder.type, "the twin files the project under the same workspace as the holder");
    assert.deepEqual(relays(twin.dataDir), [{ resource_id: project.id, holder_node_id: holder.nodeId, recipient_node_id: twin.nodeId }]);
    await waitFor(async () => relays(holder.dataDir).some((row) => row.resource_id === project.id && row.recipient_node_id === twin.nodeId), "the holder never recorded that its twin took the project");
    assert.equal(relays(owner.dataDir).length, 0, "the owner is not involved");

    // Files travel owner → holder → twin, and back from the twin to the owner.
    const read = (file: string) => readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    await waitFor(async () => await read(path.join(onTwin.path, "from-owner.txt")) === "owner's file", "the owner's file never reached the twin");
    // The twin sees its own new file through its folder watcher, which starts with the take-over: a file
    // written before that waits for the next full scan. It is written once the watcher runs, and again if it was missed.
    await waitFor(async () => (await api<{ shares: Array<{ projectId: string; kind: string; phase: string; watch: string }> }>(twin, st, "GET", "/file-sync/status")).body.shares
      .some((share) => share.projectId === project.id && share.kind === "project" && share.phase === "builtin" && share.watch === "watching"), "the twin never took the project over");
    let written = 0;
    await waitFor(async () => {
      if (Date.now() - written > 20_000) { await writeFile(path.join(onTwin.path, "from-twin.txt"), "twin's file"); written = Date.now(); }
      return await read(path.join(project.path, "from-twin.txt")) === "twin's file";
    }, "the twin's file never reached the owner", 150_000).catch(async (error) => {
      const seen: unknown[] = [];
      for (const [name, node, session] of [["owner", owner, so], ["holder", holder, sh], ["twin", twin, st]] as const) {
        const status = (await api<{ enabled: boolean; worker: unknown; shares: Array<{ share: string; projectId: string; kind: string; phase: string; state: unknown; peers: unknown }> }>(node, session, "GET", "/file-sync/status")).body;
        seen.push({ name, id: node.nodeId, enabled: status.enabled, worker: status.worker, shares: status.shares.filter((share) => share.projectId === project.id && share.kind === "project"),
          atHolder: await read(path.join(onHolder.path, "from-twin.txt")) });
      }
      throw new Error(`${(error as Error).message}: ${JSON.stringify(seen, null, 1)}`);
    });

    // So do the owner's conversations.
    const sessions = async (node: SeededNode, session: SignedIn) => (await api<{ sessions: Array<{ id: string; title?: string; draft?: boolean }> }>(node, session, "GET", `/projects/${project.id}/sessions`)).body.sessions ?? [];
    const source = await sessions(owner, so);
    assert.ok(source.length > 0, "the seeded owner has conversations");
    await waitFor(async () => { const mine = await sessions(twin, st); return source.every((one) => mine.some((other) => other.id === one.id && !other.draft)); },
      "the owner's conversations never reached the twin", 120_000).catch(async (error) => {
        throw new Error(`${(error as Error).message}: ${JSON.stringify(await Promise.all([["owner", owner, so], ["holder", holder, sh], ["twin", twin, st]].map(async ([name, node, session]) => [name, (await sessions(node as SeededNode, session as SignedIn)).map((one) => `${one.id}${one.draft ? " (draft)" : ""}`)])))}`);
      });

    // And what the owner recorded about them, which reached the holder through the cluster.
    const recorded = eventsFrom(holder.dataDir, owner.nodeId);
    assert.ok(recorded.length > 0, "the holder holds events of the owner");
    await waitFor(async () => { const mine = new Set(eventsFrom(twin.dataDir, owner.nodeId)); return recorded.every((id) => mine.has(id)); }, "the owner's events never reached the twin", 120_000)
      .catch((error) => { throw new Error(`${(error as Error).message}: holder ${recorded.length}, twin ${eventsFrom(twin.dataDir, owner.nodeId).length}`); });

    // The owner takes the project back: it leaves the holder, and with it the twin.
    assert.equal((await api(owner, so, "PUT", `/clusters/${clusterId}/sharing`, { projectIds: [], workspaceIds: [], confirmOwnedData: true })).status, 200);
    await waitFor(async () => !(await listed(holder, sh, project.id)), "the holder kept listing a project that was taken back");
    await waitFor(async () => !(await listed(twin, st, project.id)), "the twin kept listing a project that was taken back");
    assert.deepEqual(relays(twin.dataDir), []);
    assert.deepEqual(relays(holder.dataDir), []);
    await writeFile(path.join(project.path, "after-taking-back.txt"), "stays with the owner");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    assert.equal(await read(path.join(onTwin.path, "after-taking-back.txt")), undefined, "nothing reaches the twin after the project was taken back");
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});

// Three machines that are all twins of each other. Each knows only its own pairs, so the two that
// do not own a project could not tell that the other holds it too: what one of them did in it
// reached the owner and stopped there, and a conversation started on one could not be opened on the other.
test("two twins of a project's owner share that project with each other too", { timeout: 600_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twin-threesome-"));
  const servers: ChildProcess[] = [];
  try {
    const [o, l, r] = await Promise.all(["owner", "left", "right"].map((name) => seedDevEnvironment(path.join(root, name), 1, { appCredentials: false })));
    const owner = o.nodes[0], left = l.nodes[0], right = r.nodes[0];
    for (const environment of [l, r]) for (const folder of [[".pi", "sessions"], [".claude", "projects"]]) await rm(path.join(environment.home, ...folder), { recursive: true, force: true });
    for (const [environment, node] of [[o, owner], [l, left], [r, right]] as const) {
      servers.push(await startDevNode(environment, node, { JOINT_BOB_FILE_SYNC: "1", JOINT_BOB_FILE_SYNC_SETTLE_MS: "1000", JOINT_BOB_FILE_SYNC_PORT: String(await freePort()), JOINT_BOB_FILE_SYNC_LISTEN: "127.0.0.1" }));
    }
    const [sl, sr] = await Promise.all([signIn(l, left), signIn(r, right)]);
    await pairTwinNodes({ ...o, nodes: [owner, left] });
    await pairTwinNodes({ ...o, nodes: [owner, right] });
    const project = owner.projects.find((candidate) => candidate.name === "Internal Assistant")!;
    const placed = async () => Promise.all([listed(left, sl, project.id), listed(right, sr, project.id)].map(async (one) => { const { id, name, type, path: folder } = (await one)!; return { id, name, type, path: folder }; }));
    const [beforeLeft, beforeRight] = await placed();
    const before = { left: beforeLeft, right: beforeRight };
    await pairTwinNodes({ ...l, nodes: [left, right] });

    // Each of the two records that the other has the project from its owner; nothing is made for it.
    const both = [{ resource_id: project.id, holder_node_id: left.nodeId, recipient_node_id: right.nodeId }, { resource_id: project.id, holder_node_id: right.nodeId, recipient_node_id: left.nodeId }]
      .sort((a, b) => a.holder_node_id.localeCompare(b.holder_node_id));
    const mine = (dataDir: string) => relays(dataDir).filter((row) => row.resource_id === project.id).sort((a, b) => a.holder_node_id.localeCompare(b.holder_node_id));
    await waitFor(async () => JSON.stringify(mine(left.dataDir)) === JSON.stringify(both) && JSON.stringify(mine(right.dataDir)) === JSON.stringify(both),
      "the two twins never recorded that they hold the owner's project together").catch((error) => { throw new Error(`${(error as Error).message}: left ${JSON.stringify(relays(left.dataDir))}, right ${JSON.stringify(relays(right.dataDir))}`); });
    assert.deepEqual(await placed(), [before.left, before.right], "the project stays the one each has from the owner");
    // A project one of the two owns still reaches the other by twin sharing alone.
    assert.ok(relays(right.dataDir).every((row) => !left.projects.some((own) => own.id === row.resource_id)), "a twin's own project is not passed on to that twin's twin");

    const sessions = async (node: SeededNode, session: SignedIn) => (await api<{ sessions: Array<{ id: string; harnessId: string; title?: string; draft?: boolean }> }>(node, session, "GET", `/projects/${project.id}/sessions`)).body.sessions ?? [];
    const conversation = await waitFor(async () => { const [a, b] = await Promise.all([sessions(left, sl), sessions(right, sr)]); return a.find((one) => !one.draft && b.some((other) => other.id === one.id && !other.draft)); },
      "the owner's conversations never reached both twins", 120_000);

    // With the owner away, what one of them does in the project still reaches the other.
    await stopDevNode(servers[0]);
    assert.equal((await api(left, sl, "PUT", `/projects/${project.id}/sessions/title`, { sessionId: conversation.id, engine: conversation.harnessId, title: "Named on the left twin" })).status, 200);
    await waitFor(async () => (await sessions(right, sr)).some((one) => one.id === conversation.id && one.title === "Named on the left twin"), "a name given on one twin never reached the other while the owner was away", 120_000);
    const read = (file: string) => readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    let written = 0;
    await waitFor(async () => {
      if (Date.now() - written > 20_000) { await writeFile(path.join(before.left.path, "from-left.txt"), "left twin's file"); written = Date.now(); }
      return await read(path.join(before.right.path, "from-left.txt")) === "left twin's file";
    }, "a file written on one twin never reached the other while the owner was away", 150_000);
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
