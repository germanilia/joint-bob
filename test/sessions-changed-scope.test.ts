import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// 2026-12-10: conversations running on other machines sent "conversations changed" notices about 40 times a minute.
// They named no project, so every open page read its own project's conversation list again for each one.
test("a conversation notice tells each page only whether the project it shows changed", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-scoped-notices-"));
  const previous = process.env.PI_WEB_DATA_DIR;
  process.env.PI_WEB_DATA_DIR = path.join(root, "data");
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const { announceConversationsChanged, broadcastReplicationInvalidations } = await import("../src/server/realtime.js");
  const { watchClients } = await import("../src/server/state.js");
  const { placeConversationsWith } = await import("../src/session-listing-revisions.js");
  placeConversationsWith((_engine, sessionId) => sessionId === "in-a" ? ["project-a"] : sessionId === "in-b" ? ["project-b"] : [], () => []);
  t.after(() => placeConversationsWith(undefined));

  const page = (name: string) => {
    const received: Array<{ type: string; projectIds?: string[] }> = [];
    return { name, received, socket: { readyState: 1, OPEN: 1, send: (data: string) => received.push(JSON.parse(data)) } };
  };
  const onA = page("a"), onB = page("b");
  watchClients.set("project-a", new Set([onA.socket as never]));
  watchClients.set("project-b", new Set([onB.socket as never]));
  t.after(() => { watchClients.delete("project-a"); watchClients.delete("project-b"); });
  const take = () => [onA.received.splice(0), onB.received.splice(0)];

  announceConversationsChanged([{ engine: "claude", sessionId: "in-a" }]);
  assert.deepEqual(take(), [[{ type: "sessionsChanged", projectIds: ["project-a"] }], [{ type: "sessionsChanged", projectIds: [] }]],
    "the page showing project a reads its list; the other only hears that something changed, not where");

  announceConversationsChanged([{ engine: "claude", sessionId: "in-a" }, { engine: "pi", sessionId: "in-b" }]);
  assert.deepEqual(take(), [[{ type: "sessionsChanged", projectIds: ["project-a"] }], [{ type: "sessionsChanged", projectIds: ["project-b"] }]]);

  announceConversationsChanged([{ engine: "claude", sessionId: "nowhere" }]);
  assert.deepEqual(take(), [[{ type: "sessionsChanged" }], [{ type: "sessionsChanged" }]], "a conversation that cannot be placed concerns every page");

  const event = (entityType: string, payload: Record<string, unknown>) => ({ entityType, operation: "upsert", entityKey: "key", payload });
  broadcastReplicationInvalidations([event("conversation.queue", { projectId: "project-b", conversationId: "x" })] as never);
  assert.deepEqual(take(), [[{ type: "sessionsChanged", projectIds: [] }], [{ type: "sessionsChanged", projectIds: ["project-b"] }]], "replicated events are placed the same way");

  broadcastReplicationInvalidations([event("conversation.queue", { projectId: "project-b", conversationId: "x" }), event("control.reviewCheck", {})] as never);
  assert.deepEqual(take(), [[{ type: "sessionsChanged" }], [{ type: "sessionsChanged" }]], "a review check names no project, so every page hears it");
});
