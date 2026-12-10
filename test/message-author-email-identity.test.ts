import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { projectConversationAuthors, recordMessageAuthor } from "../src/message-authors.js";

// The same email on another node is the same person, though that node derives another account id for them:
// a conversation's authors carry both, so "Only mine" can match by either.
test("a conversation's authors list each author's account id and lower-case email once", async () => {
  const node = await getClusterNode();
  const projectId = `author-email-${randomUUID()}`;
  const conversationId = randomUUID();
  const author = { accountId: "a".repeat(32), username: "ilia", email: "Ilia@Example.test", homeNodeId: null };
  recordMessageAuthor(projectId, conversationId, "first", author, node.id);
  recordMessageAuthor(projectId, conversationId, "second", author, node.id);
  recordMessageAuthor(projectId, conversationId, "third", { ...author, accountId: "b".repeat(32), username: "noemail", email: null }, node.id);
  assert.deepEqual(projectConversationAuthors(projectId).get(conversationId)?.sort(), ["a".repeat(32), "b".repeat(32), "ilia@example.test"]);
});
