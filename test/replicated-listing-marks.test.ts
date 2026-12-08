import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// 2026-12-08: a busy cluster member replicated ownership and name events for its conversations.
// They name a conversation, not a project, so each one marked every project's list: about 50 a
// minute, ~550 list rebuilds a minute on the homeserver, and every mark also asked every peer to
// pull every shared project's transcripts again.
test("replicated conversation events mark only their own projects, once per batch, as replicated", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-replicated-marks-"));
  const previous = process.env.PI_WEB_DATA_DIR;
  process.env.PI_WEB_DATA_DIR = path.join(root, "data");
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_WEB_DATA_DIR; else process.env.PI_WEB_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const { broadcastReplicationInvalidations, broadcastToAllClients } = await import("../src/server/realtime.js");
  const { onSessionListingChange, placeConversationsWith } = await import("../src/session-listing-revisions.js");
  placeConversationsWith(
    (engine, sessionId) => engine === "claude" && sessionId === "owned-in-b" ? ["b"] : [],
    (conversationId) => conversationId === "named-in-c" ? ["c"] : [],
  );
  t.after(() => placeConversationsWith(undefined));
  const heard: Array<[string | undefined, string]> = [];
  t.after(onSessionListingChange((projectId, cause) => heard.push([projectId, cause])));
  const event = (entityType: string, payload: Record<string, unknown>) => ({ entityType, operation: "upsert", entityKey: "key", payload });

  broadcastReplicationInvalidations([
    event("conversation.ownership", { engine: "claude", sessionId: "owned-in-b", ownerNodeId: "peer" }),
    event("name.override", { scope: "sessions", key: "named-in-c", name: "A title" }),
    event("name.override", { scope: "session_done", key: "named-in-c", name: "2026-12-08T20:00:00.000Z" }),
    event("name.override", { scope: "projects", key: "d", name: "A project" }),
    ...Array.from({ length: 30 }, () => event("conversation.queue", { projectId: "a", conversationId: "x" })),
    event("model.usage", { projectId: "e" }),
  ] as never);
  assert.deepEqual(heard.sort(), [["a", "replicated"], ["b", "replicated"], ["c", "replicated"], ["d", "replicated"]], "each placed project once; usage marks no list");

  heard.length = 0;
  broadcastReplicationInvalidations([
    event("conversation.ownership", { engine: "claude", sessionId: "unknown" }),
    event("conversation.record", { projectId: "a" }),
  ] as never);
  assert.deepEqual(heard, [[undefined, "replicated"]], "a conversation this machine cannot place still marks every list, once");

  heard.length = 0;
  broadcastToAllClients({ type: "controlCenterChanged" });
  broadcastToAllClients({ type: "sessionsChanged" });
  assert.deepEqual(heard, [[undefined, "notice"], [undefined, "local"]], "a board notice is not a change to this machine's transcripts");
});
