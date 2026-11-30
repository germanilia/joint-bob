import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AutomationItem, AutomationRow } from "../src/control-center/automations.js";
import { api, pairTwinNodes, seedDevEnvironment, signIn, stopDevNode, waitForDevNode, type DevEnvironment, type SeededNode, type SignedIn } from "./dev-nodes.js";
import { serverArgs } from "./server-entry.js";
import { openNodeDatabase } from "../src/node-database.js";

interface Listed { rows: AutomationRow[]; errors: string[]; notices: string[] }

async function startNode(environment: DevEnvironment, node: SeededNode, directory: string): Promise<ChildProcess> {
  const env: NodeJS.ProcessEnv = {
    ...process.env, PORT: String(node.port), NODE_ENV: "test", HOME: environment.home, JOINT_BOB_DATA_DIR: node.dataDir, JOINT_BOB_SESSION_COOKIE: node.cookieName,
    JOINT_BOB_INSECURE_COOKIE: "1", JOINT_BOB_RELEASE: "development", JOINT_BOB_TEST_ENGINE_LOG: path.join(directory, "engine.log"), JOINT_BOB_TEST_AUTOMATION_DIR: directory,
  };
  delete env.TYPESAFE_AI_API_KEY;
  const child = spawn(process.execPath, serverArgs(env, ["./test/stub-harness-bootstrap.ts", "./test/stub-automation-bootstrap.ts"]), { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
  return waitForDevNode(child, node.key, node.url);
}

async function eventually<T>(read: () => Promise<T | undefined | false>, label: string, seconds = 120): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Never happened: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const daily = { frequency: "daily", hour: 2, minute: 0, weekday: 1, timezone: "UTC", days: [0, 1, 2, 3, 4, 5, 6] };
const scheduled = (projectId: string, name: string) => ({ trigger: "schedule", name, target: { kind: "project", projectId, engine: "claude" }, context: "Report", schedule: daily, enabled: true });

test("a twin lists, changes and deletes the other twin's automations while it is away; the newer change wins", { timeout: 600_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "twin-automations-"));
  const children = new Map<string, ChildProcess>();
  try {
    const environment = await seedDevEnvironment(root, 2);
    // The first node shares its projects with its twin, so the automations live there.
    const [server, mac] = environment.nodes;
    const dirs = { [server.key]: path.join(root, "server"), [mac.key]: path.join(root, "mac") };
    for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
    const start = async (node: SeededNode) => children.set(node.key, await startNode(environment, node, dirs[node.key]));
    const stop = async (node: SeededNode) => { await stopDevNode(children.get(node.key)!); children.delete(node.key); };
    await start(server); await start(mac);
    await pairTwinNodes(environment);
    let onServer: SignedIn = await signIn(environment, server);
    const onMac = await signIn(environment, mac);
    const projectId = server.projects[0].id;
    const listOnMac = async () => (await api<Listed>(mac, onMac, "GET", "/control-center/automations")).body;
    const ownedByServer = async () => (await api<{ automations: AutomationItem[] }>(server, onServer, "GET", "/automations")).body.automations;

    const first = await api<{ automation: AutomationItem }>(server, onServer, "POST", "/automations", scheduled(projectId, "Nightly report"));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await api<{ automation: AutomationItem }>(server, onServer, "POST", "/automations", scheduled(projectId, "Weekly digest"));
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const [nightly, weekly] = [first.body.automation.id, second.body.automation.id];

    // The server pushes each change to its twin, so a rename made there is what the Mac shows once it is away.
    assert.equal((await api(server, onServer, "PUT", `/automations/${nightly}`, { ...scheduled(projectId, "Nightly report v2") })).status, 200);
    await stop(server);
    const away = await eventually(async () => {
      const listed = await listOnMac();
      return listed.rows.some((row) => row.id === nightly) && listed.errors.length > 0 && listed;
    }, "the Mac lists the server's automations while the server is away");
    const row = away.rows.find((candidate) => candidate.id === nightly)!;
    assert.equal(row.name, "Nightly report v2", "the pushed list is the one shown");
    assert.equal(row.nodeId, server.nodeId, "it still runs on the server");
    assert.ok(away.errors.some((error) => /Not answering; showing what it reported/.test(error)), JSON.stringify(away.errors));

    // Changed on the Mac while the server is away: the change waits and is shown as made.
    const paused = await api<{ row: AutomationRow }>(mac, onMac, "PUT", `/control-center/automations/schedule/${nightly}/enabled`, { enabled: false });
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    const deleted = await api(mac, onMac, "DELETE", `/control-center/automations/schedule/${weekly}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const waiting = await listOnMac();
    assert.equal(waiting.rows.find((candidate) => candidate.id === nightly)?.enabled, false);
    assert.equal(waiting.rows.some((candidate) => candidate.id === weekly), false);
    assert.deepEqual(waiting.notices, [`2 changes wait for ${server.name} to answer; it is sent when it does.`]);

    // Back: the waiting changes reach the server, which still runs the automation.
    await start(server);
    onServer = await signIn(environment, server);
    await eventually(async () => {
      const owned = await ownedByServer();
      return owned.find((item) => item.id === nightly)?.enabled === false && !owned.some((item) => item.id === weekly);
    }, "the waiting changes reached the server");
    assert.equal((await ownedByServer()).find((item) => item.id === nightly)?.ownerNodeId, server.nodeId);
    await eventually(async () => (await listOnMac()).notices.length === 0, "nothing waits any more");

    // A change made on the Mac while away loses to a later change made on the server.
    await stop(server);
    await eventually(async () => (await listOnMac()).errors.length > 0, "the Mac sees the server is away");
    const renamed = await api<{ automation: AutomationItem; queued: boolean }>(mac, onMac, "PUT", `/automations/${nightly}?nodeId=${server.nodeId}`, { ...scheduled(projectId, "Renamed on the Mac"), enabled: false });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.queued, true);
    const db = openNodeDatabase(path.join(server.dataDir, "node.db"));
    try { db.prepare("UPDATE webhooks SET updated_at=? WHERE id=?").run(new Date(Date.now() + 60_000).toISOString(), nightly); } finally { db.close(); }
    await start(server);
    onServer = await signIn(environment, server);
    const notices = await eventually(async () => {
      const listed = await listOnMac();
      return listed.notices.some((notice) => notice.startsWith("Your change to")) && listed.notices;
    }, "the Mac says its change was not applied");
    assert.match(notices[0], /^Your change to "Nightly report v2" was not applied on .+: "Nightly report v2" was changed on .+ after this change was made, so the newer change was kept$/);
    assert.equal((await ownedByServer()).find((item) => item.id === nightly)?.name, "Nightly report v2");
  } finally {
    for (const child of children.values()) await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});
