import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openNodeDatabase } from "../src/node-database.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { signedNodeRequest } from "./signed-node-request.js";

interface BoardRow { sessionId: string; team: { id: string; name: string; host: string } | null }
interface Board { cards: BoardRow[]; earlier: BoardRow[] }

test("the non-home twin classifies the same Inbox team conversations as the account home", { timeout: 120_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-twin-inbox-teams-"));
  const children: Awaited<ReturnType<typeof startDevNode>>[] = [];
  t.after(async () => {
    await Promise.all(children.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  });
  const environment = await seedDevEnvironment(root, 2);
  for (const node of environment.nodes) children.push(await startDevNode(environment, node));
  // Keep the seeded owner/mirror order for pairing. Account home is independent of project ownership.
  await pairTwinNodes(environment);
  const [home, twin] = [...environment.nodes].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const homeAuth = await signIn(environment, home), twinAuth = await signIn(environment, twin);
  const homeUser = (await api<{ accountId: string }>(home, homeAuth, "GET", "/auth/status")).body;
  const twinUser = (await api<{ accountId: string }>(twin, twinAuth, "GET", "/auth/status")).body;
  assert.ok(homeUser.accountId);
  assert.equal(homeUser.accountId, twinUser.accountId);

  const project = environment.nodes[0].projects[0];
  const team = { id: randomUUID(), name: "Reports", host: "Reporting host" };
  const now = new Date().toISOString();
  const homeDb = openNodeDatabase(path.join(home.dataDir, "node.db"));
  try {
    homeDb.exec("CREATE TABLE IF NOT EXISTS bob_team_hints (account_id TEXT PRIMARY KEY, teams TEXT NOT NULL, updated_at TEXT NOT NULL)");
    homeDb.prepare("INSERT OR REPLACE INTO bob_team_hints VALUES(?,?,?)")
      .run(homeUser.accountId, JSON.stringify([
        // Bob is not allowed to talk to this team; its conversations still belong in the Inbox's team folder.
        { ...team, projectId: project.id, roles: ["chief"], allowBob: false },
        { ...team, projectId: "not-a-shared-project", name: "Private team", roles: ["chief"], allowBob: true },
      ]), now);
  } finally { homeDb.close(); }

  const sessionId = randomUUID();
  const twinDb = openNodeDatabase(path.join(twin.dataDir, "node.db"));
  try {
    twinDb.prepare("INSERT INTO conversation_records (project_id,engine,session_id,created_at,updated_at,origin_node_id) VALUES (?, 'pi', ?, ?, ?, ?)")
      .run(project.id, sessionId, now, now, home.nodeId);
  } finally { twinDb.close(); }

  const endpoint = "/api/cluster/v2/twins/inbox-team-labels";
  const request = { accountId: homeUser.accountId };
  const rowOnTwin = async () => {
    const board = await api<Board>(twin, twinAuth, "GET", "/control-center/board?look=1&earlier=1");
    assert.equal(board.status, 200);
    return [...board.body.cards, ...board.body.earlier].find(card => card.sessionId === sessionId);
  };
  let row = await rowOnTwin();
  const signed = await signedNodeRequest(environment, twin, home, "POST", endpoint, request);
  assert.equal(signed.status, 200);
  assert.deepEqual(await signed.json(), [{ projectId: project.id, ...team }], "the twin receives only labels for shared projects, not roles");
  // The board gives a quick first answer if the account home takes longer; re-read it when the snapshot arrives.
  const deadline = Date.now() + 10_000;
  while (!row?.team && Date.now() < deadline) {
    await delay(100);
    row = await rowOnTwin();
  }
  assert.ok(row, "the conversation is visible on the twin");
  assert.deepEqual(row.team, team);
  const arbitraryAccount = await signedNodeRequest(environment, twin, home, "POST", endpoint, { accountId: randomUUID() });
  assert.equal(arbitraryAccount.status, 403);
  const unsigned = await api(home, homeAuth, "POST", endpoint.slice("/api".length), request);
  assert.equal(unsigned.status, 401, "a user session is not a signed twin request");
});
