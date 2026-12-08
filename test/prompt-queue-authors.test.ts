import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { cancelQueuedPrompt, enqueuePrompt, projectQueuedAuthors } from "../src/prompt-queue.js";

// "Only mine" reads a conversation's authors; a message still waiting to start already makes it the person's.
test("a project's waiting messages name their authors by conversation", async () => {
  await getClusterNode();
  const metadata = { messageText: "m", promptSuffix: "", displaySuffix: "", attachmentPaths: [], settings: null };
  const projectId = `queue-authors-${randomUUID()}`;
  const conversationId = randomUUID();
  const key = `${projectId}:${conversationId}`;
  const author = { accountId: "a".repeat(32), username: "a", email: "a@example.test", homeNodeId: null };

  const first = enqueuePrompt(key, "m", "m", { ...metadata, author });
  enqueuePrompt(key, "n", "n", { ...metadata, author });
  enqueuePrompt(key, "o", "o", metadata);
  enqueuePrompt(`${projectId}x:${randomUUID()}`, "m", "m", { ...metadata, author: { ...author, accountId: "b".repeat(32) } });
  assert.deepEqual([...projectQueuedAuthors(projectId)], [[conversationId, ["a".repeat(32)]]], "each author once, unauthored and other projects left out");

  cancelQueuedPrompt(key, first.id);
  assert.deepEqual(projectQueuedAuthors(projectId).get(conversationId), ["a".repeat(32)]);
});
