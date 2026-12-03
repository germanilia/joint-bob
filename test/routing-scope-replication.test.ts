import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { applyConversationRoutingEvent } from "../src/prompt-queue.js";

test("conversation routing scope follows the latest replicated choice", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const apply = (ordinal: number, scope?: "all" | "harness") => {
      const stamp = `2026-12-03T00:00:0${ordinal}.000Z`;
      applyConversationRoutingEvent(db, {
        id: `routing-${ordinal}`, originNodeId: "source", entityType: "conversation.routing", entityKey: "project:conversation", operation: "upsert", createdAt: stamp,
        payload: { projectId: "project", conversationId: "conversation", promptCount: 0, lastEvalOrdinal: null, mode: "auto", updatedAt: stamp, originNodeId: "source", ...(scope ? { scope } : {}) },
      });
    };
    const scope = () => db.prepare("SELECT scope FROM conversation_routing_state WHERE queue_key = ?").get("project:conversation")?.scope;
    apply(1);
    assert.equal(scope(), null, "older events keep their original harness-scoped behavior");
    apply(2, "all");
    assert.equal(scope(), "all");
    apply(4, "harness");
    apply(3, "all");
    assert.equal(scope(), "harness", "a delayed event cannot undo a harness lock");
  } finally { db.close(); }
});
