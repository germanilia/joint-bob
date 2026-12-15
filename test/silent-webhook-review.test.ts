import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getClusterNode } from "../src/cluster.js";
import { ensureConversationRecord, getConversationRecord } from "../src/conversation-records.js";
import { markSilentWebhookRequest, silentScheduledReview } from "../src/server/scheduled-review.js";
import { addProject } from "../src/store.js";

test("a webhook turn marked silent leaves a silent review boundary; an ordinary one does not", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-silent-webhook-"));
  try {
    const project = await addProject("Silent webhook", path.join(root, "project"), { writeInstructions: false });
    const node = await getClusterNode();
    const sessionId = randomUUID();
    await ensureConversationRecord(project.id, "pi", sessionId, node.id);

    assert.equal(await silentScheduledReview(project, "pi", sessionId, randomUUID()), undefined, "a prompt nobody marked stays reviewable");

    const requestId = randomUUID();
    markSilentWebhookRequest(requestId);
    const finish = await silentScheduledReview(project, "pi", sessionId, requestId);
    assert.ok(finish, "a marked webhook prompt is captured");
    await finish("pi", sessionId);
    const record = await getConversationRecord(project.id, "pi", sessionId);
    assert.ok(record?.silentReviewFrom && record.silentReviewUntil, "the run's activity is recorded as silent");
    assert.equal(await silentScheduledReview(project, "pi", sessionId, requestId), undefined, "a request is silent once");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a silent webhook keeps its review boundary on the segment that finished the turn", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-silent-switch-"));
  try {
    const project = await addProject("Silent switch", path.join(root, "project"), { writeInstructions: false });
    const node = await getClusterNode();
    const first = await ensureConversationRecord(project.id, "pi", randomUUID(), node.id);
    const requestId = randomUUID();
    markSilentWebhookRequest(requestId);
    const finish = await silentScheduledReview(project, "pi", first.sessionId, requestId);
    assert.ok(finish);
    const next = await ensureConversationRecord(project.id, "antigravity", randomUUID(), node.id, undefined,
      { conversationId: first.sessionId, segmentIndex: 1 });
    await finish(next.engine, next.sessionId);
    const record = await getConversationRecord(project.id, next.engine, next.sessionId);
    assert.equal(record?.silentReviewFrom, new Date(0).toISOString());
    assert.ok(record?.silentReviewUntil);
    assert.ok(!(await getConversationRecord(project.id, first.engine, first.sessionId))?.silentReviewUntil);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
