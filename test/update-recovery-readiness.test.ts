import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { waitForAssertion } from "./async-assertion.js";
import { seedDevEnvironment, startDevNode, stopDevNode } from "./dev-nodes.js";

test("a node holds its interrupted turns while startup reconciliation fails", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-recovery-readiness-"));
  const previousDataDir = process.env.JOINT_BOB_DATA_DIR;
  let start: ReturnType<typeof startDevNode> | undefined;
  let blockedDirectory: string | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1, { appCredentials: false });
    const [node] = environment.nodes;
    process.env.JOINT_BOB_DATA_DIR = node.dataDir;
    const recovery = await import("../src/update-recovery.js");
    const record = {
      id: "interrupted", kind: "task" as const, engine: "claude" as const,
      projectId: node.projects[0].id, cwd: node.projects[0].path,
      sessionId: "interrupted", sessionPath: "/unused", queuedPrompts: [],
      model: null, effort: null, createdAt: new Date().toISOString(),
    };
    // A legacy task is retired as soon as the recovery runner sees it, without starting an agent.
    await recovery.saveUpdateRecoveries([record]);
    blockedDirectory = path.join(environment.home, "JointBob", ".agent-resources", "shared", "skills");
    await mkdir(path.dirname(blockedDirectory), { recursive: true });
    await writeFile(blockedDirectory, "Blocks startup reconciliation", { flag: "wx" });
    start = startDevNode(environment, node);
    void start.catch(() => undefined);
    await waitForAssertion(async () => {
      const health = await fetch(`${node.url}/api/health`, { signal: AbortSignal.timeout(1_000) });
      assert.equal(health.status, 503);
      assert.equal((await health.json()).status, "starting");
    }, 15_000);
    // Keep the node unhealthy long enough for the initial recovery pass to run on a broken build.
    await delay(500);
    assert.equal(await recovery.updateRecoveryPending(record.projectId, record.engine, record.sessionId), true);

    await rm(blockedDirectory);
    blockedDirectory = undefined;
    await start;
    await waitForAssertion(async () => {
      assert.equal(await recovery.updateRecoveryPending(record.projectId, record.engine, record.sessionId), false);
    });
  } finally {
    if (blockedDirectory) await rm(blockedDirectory, { force: true });
    const child = await start?.catch(() => undefined);
    if (child) await stopDevNode(child);
    if (previousDataDir === undefined) delete process.env.JOINT_BOB_DATA_DIR;
    else process.env.JOINT_BOB_DATA_DIR = previousDataDir;
    await rm(root, { recursive: true, force: true });
  }
});
