import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAutomationExecution } from "../src/automation-executions.js";
import { openNodeDatabase } from "../src/node-database.js";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";

test("an external grant reads only its project and applies an audited edit once", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "external-operations-"));
  let child: Awaited<ReturnType<typeof startDevNode>> | undefined;
  try {
    const environment = await seedDevEnvironment(root, 1);
    const node = environment.nodes[0];
    const projectId = node.projects[0].id;
    const credential = "fixture_".repeat(6);
    const grants = path.join(root, "grants.json");
    await writeFile(grants, JSON.stringify([{
      id: "test-service", projectId,
      sha256: createHash("sha256").update(credential).digest("hex"),
      scopes: ["automations:read", "automations:toggle", "instructions:read", "instructions:write", "executions:read"],
    }]), { mode: 0o600 });
    child = await startDevNode(environment, node, { JOINT_BOB_EXTERNAL_API_GRANTS_FILE: grants });
    const session = await signIn(environment, node);
    const created = await api<{ automation: { id: string } }>(node, session, "POST", "/automations", {
      name: "Test command", target: { kind: "project", projectId }, executionMode: "command", context: "true",
      trigger: "schedule", schedule: { frequency: "daily", hour: 9, minute: 0, weekday: 0, timezone: "UTC" },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const base = node.url + "/api/external/v1/projects";
    const url = base + "/" + projectId;
    const headers = { Authorization: "Bearer " + credential };
    assert.equal((await fetch(url + "/automations", { headers: { Cookie: session.cookie } })).status, 401);
    assert.equal((await fetch(base + "/another-project/automations", { headers })).status, 404);
    const listed = await fetch(url + "/automations", { headers });
    assert.equal(listed.status, 200);
    const { automations: [automation] } = await listed.json();
    assert.equal(automation.name, "Test command");
    assert.equal(automation.instructions, undefined);
    assert.equal(automation.context, undefined);
    assert.equal(automation.secretAccountIds, undefined);

    const db = openNodeDatabase(path.join(node.dataDir, "node.db"));
    try {
      for (const runProject of [projectId, projectId, "another-project"]) {
        const id = randomUUID();
        createAutomationExecution(db, {
          id, sourceId: automation.id, sourceKind: "scheduled", sourceName: runProject, workspaceId: null,
          projectId: runProject, ownerNodeId: node.nodeId, engine: null, requestId: id, sessionId: null, tags: [],
          status: "succeeded", error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null,
        });
      }
    } finally { db.close(); }
    const firstPage = await (await fetch(url + "/executions?limit=1", { headers })).json();
    const secondPage = await (await fetch(url + "/executions?limit=1&cursor=" + firstPage.nextCursor, { headers })).json();
    assert.equal(firstPage.executions.length, 1);
    assert.equal(secondPage.executions.length, 1);
    assert.equal(secondPage.executions[0].automation, projectId);
    assert.notEqual(firstPage.executions[0].id, secondPage.executions[0].id);
    assert.equal(secondPage.nextCursor, null);

    const edit = (key: string, body: object) => fetch(url + "/automations/" + automation.id, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json", "If-Match": '"' + automation.revision + '"', "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    assert.equal((await edit("command-edit", { instructions: "false" })).status, 422);
    const saved = await edit("disable-command", { enabled: false });
    assert.equal(saved.status, 200, await saved.clone().text());
    const result = await saved.json();
    assert.equal(result.automation.enabled, false);
    assert.equal(result.change.status, "applied");
    const replay = await edit("disable-command", { enabled: false });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), result);
    assert.equal((await edit("disable-command", { enabled: true })).status, 409);
    assert.equal((await edit("stale-revision", { enabled: true })).status, 412);
    const audit = await (await fetch(url + "/automations", { headers })).json();
    assert.deepEqual(audit.automationChanges, [result.change]);
    await writeFile(grants, "[]");
    assert.equal((await fetch(url + "/automations", { headers })).status, 401);
  } finally {
    await stopDevNode(child);
    await rm(root, { recursive: true, force: true });
  }
});
