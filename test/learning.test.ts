import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { api, seedDevEnvironment, signIn, startDevNode, stopDevNode } from "./dev-nodes.js";
import { runOnNode } from "./node-script.js";

type LearningView = {
  contributes: boolean;
  clusters: Array<{ id: string; projects: Array<{ id: string }> }>;
  lessons: Array<{ id: string; text: string; contributor: string; updatedAt: string }>;
};

test("a node with learning off receives cluster lessons and edits without needing a source checkout", { timeout: 90_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "learning-"));
  const servers: Awaited<ReturnType<typeof startDevNode>>[] = [];
  try {
    const [ea, eb] = await Promise.all(["a", "b"].map((name) => seedDevEnvironment(path.join(root, name), 1)));
    const [a, b] = [ea.nodes[0], eb.nodes[0]];
    servers.push(await startDevNode(ea, a), await startDevNode(eb, b));
    const [sa, sb] = await Promise.all([signIn(ea, a), signIn(eb, b)]);
    const view = (node = a, session = sa) => api<LearningView>(node, session, "GET", "/learning");
    const initial = await view();
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.contributes, false);
    const created = await api<{ snapshot: { body: { clusterId: string } } }>(a, sa, "POST", "/clusters", { name: "Learning test" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const clusterId = created.body.snapshot.body.clusterId;
    const earlier = await api<{ id: string }>(a, sa, "POST", "/learning/lessons", { scope: "general", clusterId, subject: "verification", text: "Keep a useful regression test.", evidence: "An earlier bug returned." });
    assert.equal(earlier.status, 201, JSON.stringify(earlier.body));
    const invite = await api<{ link: string }>(a, sa, "POST", `/clusters/${clusterId}/invitations`, { expectedEpoch: 1 });
    assert.equal((await api(b, sb, "POST", "/clusters/join", { link: invite.body.link, requestId: randomUUID() })).status, 201);
    const [project] = a.projects;
    assert.equal((await api(a, sa, "PUT", `/clusters/${clusterId}/sharing`, { projectIds: [project.id], workspaceIds: [], confirmOwnedData: true })).status, 200);
    assert.deepEqual((await view()).body.clusters[0].projects.map(({ id }) => id), [project.id]);
    await runOnNode(ea, a, `
      const { saveDifficulty } = await import("./src/usage-ledger.ts");
      for (const projectId of ${JSON.stringify(a.projects.map(({ id }) => id))}) saveDifficulty({
        turnId: projectId, projectId, conversationId: projectId, sessionId: projectId, engine: "pi", occurredAt: new Date().toISOString(),
        status: "evaluated", level: 4, confidence: 0.9, modelId: "fixture-model", reason: "first eligible candidate",
      }, ${JSON.stringify(a.nodeId)});
    `);
    const routing = await api<{ decisions: Array<{ projectId: string; modelId: string }> }>(a, sa, "GET", `/learning/routing?clusterId=${clusterId}`);
    assert.equal(routing.status, 200, JSON.stringify(routing.body));
    assert.deepEqual(routing.body.decisions.map(({ projectId, modelId }) => [projectId, modelId]), [[project.id, "fixture-model"]]);
    assert.equal((await api(a, sa, "PUT", "/learning/settings", { contributes: true })).status, 200);
    assert.equal((await view()).body.contributes, true);
    // Make the non-manager the contributor, then edit on the other node.
    const input = { scope: "general", subject: "verification", text: "Read the test output before reporting success.", evidence: "A failed test was missed." };
    assert.equal((await api(b, sb, "POST", "/learning/lessons", { ...input, clusterId: randomUUID() })).status, 404);
    const lesson = await api<{ id: string }>(b, sb, "POST", "/learning/lessons", { ...input, clusterId });
    assert.equal(lesson.status, 201, JSON.stringify(lesson.body));
    assert.equal((await api(a, sa, "PUT", "/learning/settings", { contributes: false })).status, 200);
    const find = async (text: string, node = a, session = sa) => {
      const deadline = Date.now() + 15_000;
      let current;
      do {
        const result = await view(node, session);
        assert.equal(result.body.contributes, false);
        current = result.body.lessons.find((item) => item.id === lesson.body.id);
        if (current?.text === text) return current;
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      assert.fail(`Expected synced lesson ${text}; received ${JSON.stringify(current)}`);
    };
    const first = await find(input.text);
    assert.equal(first.contributor, b.nodeId);
    const text = "Check the test exit code before reporting success.";
    const edit = { scope: "general", id: first.id, clusterId, updatedAt: first.updatedAt, text };
    assert.equal((await api(a, sa, "PUT", "/learning/lessons", edit)).status, 200);
    assert.equal((await api(a, sa, "PUT", "/learning/lessons", edit)).status, 409, "stale edits cannot overwrite a newer rule");
    const edited = await find(text, b, sb);
    assert.equal(edited.contributor, b.nodeId, "edits do not replace attribution");
    assert.ok((await view(b, sb)).body.lessons.some(({ id }) => id === earlier.body.id), "a joining member catches up to lessons written before it joined");
  } finally {
    await Promise.all(servers.map(stopDevNode));
    await rm(root, { recursive: true, force: true });
  }
});
