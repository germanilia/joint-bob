import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { clusterV2Database } from "../src/cluster-v2-store.js";
import { conversationEventPrivacy } from "../src/conversation-privacy.js";
import { resolveDataDirectory } from "../src/data-directory.js";
import { openNodeDatabase } from "../src/node-database.js";

// Replication holds a write transaction on its own connection while it asks, on the cluster connection, whether each
// event is private. A first ask that had to create the table waited on this process's own lock and failed every time.
test("privacy can be read while another connection holds the write lock", async () => {
  const cluster = await clusterV2Database();
  const writer = openNodeDatabase(path.join(resolveDataDirectory(), "node.db"));
  writer.exec("BEGIN IMMEDIATE");
  try {
    assert.equal(conversationEventPrivacy(cluster, { entityType: "conversation.record", payload: { sessionId: "session" } }), undefined);
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
});
