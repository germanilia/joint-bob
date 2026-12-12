import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { cancelQueuedPrompt, enqueuePrompt, enqueueSystemPrompt, listQueuedPrompts, projectQueuedAuthors, queuedPromptTimes } from "../src/prompt-queue.js";
import { counting, touching } from "./perf-statement-counter.js";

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

// Every build of a project's conversation list asks for these. On 2026-12-12 the Mac's busiest project had 56 waiting
// messages, 4.9 MB of JSON, and each build parsed and validated all of them to read their authors, and then each
// listed conversation's messages again to count them.
test("a project's waiting messages are counted and their authors named without parsing the messages", async () => {
  await getClusterNode();
  const metadata = { messageText: "m", promptSuffix: "", displaySuffix: "", attachmentPaths: [], settings: null };
  const projectId = `queue-authors-light-${randomUUID()}`;
  const conversationId = randomUUID();
  const key = `${projectId}:${conversationId}`;
  const author = { accountId: "c".repeat(32), username: "c", email: "c@example.test", homeNodeId: null };
  const large = "x".repeat(200_000);
  enqueuePrompt(key, large, large, { ...metadata, author });
  enqueuePrompt(key, "n", "n", metadata);
  enqueueSystemPrompt(key, randomUUID(), "event");

  const first = counting(() => projectQueuedAuthors(projectId));
  assert.deepEqual([...first.result], [[conversationId, ["c".repeat(32)]]]);
  assert.equal(first.parses, 0, "no message is parsed to read its author");
  const again = counting(() => projectQueuedAuthors(projectId));
  assert.equal(again.result, first.result, "kept while nothing waiting changes");
  assert.equal(touching(again, "queued_prompts"), 0);

  enqueuePrompt(key, "o", "o", { ...metadata, author: { ...author, accountId: "d".repeat(32) } });
  assert.deepEqual(projectQueuedAuthors(projectId).get(conversationId), ["c".repeat(32), "d".repeat(32)], "a new message is seen at once");

  const times = counting(() => queuedPromptTimes(key));
  assert.equal(times.parses, 0);
  const full = listQueuedPrompts(key);
  assert.deepEqual(times.result, full.map((prompt) => ({ createdAt: prompt.createdAt, systemEvent: Boolean(prompt.systemEventId) })), "the same messages, order and times as reading them");
  assert.equal(times.result.filter((prompt) => !prompt.systemEvent).length, 3);
});
