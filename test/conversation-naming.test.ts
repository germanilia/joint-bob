import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as names from "../src/names.js";
import { nameConversationAfterTurn, namingPrompt, parseNaming } from "../src/server/conversation-naming.js";

const labels = ["Research", "Bug", "Feature"];

test("the agent's naming answer keeps only a bounded title and a label from the person's list", () => {
  assert.deepEqual(parseNaming('Sure: {"title": "Fix login timeout.", "classification": "bug"}', labels), { title: "Fix login timeout", classification: "Bug" });
  assert.deepEqual(parseNaming('{"title": "Plan", "classification": "Chore"}', labels), { title: "Plan" });
  assert.deepEqual(parseNaming('{"title": "' + "x".repeat(81) + '", "classification": null}', labels), {});
  assert.deepEqual(parseNaming("no json here", labels), {});
  assert.deepEqual(parseNaming("{not json}", labels), {});
});

test("the naming prompt asks only for what nobody chose", () => {
  const turn = { request: "Why does login time out?", answer: "The session cookie expires.", labels };
  const both = namingPrompt(turn, { title: true, classification: true });
  assert.match(both, /title:/);
  assert.match(both, /\["Research","Bug","Feature"\]/);
  const labelOnly = namingPrompt(turn, { title: false, classification: true });
  assert.doesNotMatch(labelOnly, /title:/);
  assert.match(labelOnly, /Why does login time out\?/);
});

test("a finished turn names an unnamed conversation once and never replaces the person's choices", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "joint-bob-conversation-naming-"));
  const previousAgent = process.env.JOINT_BOB_CONVERSATION_NAMING_AGENT;
  const agentPath = path.join(root, "agent.mjs");
  await writeFile(agentPath, `export default async (turn, prompt) => {
    (globalThis.namingCalls ??= []).push({ conversationId: turn.conversationId, harnessId: turn.harnessId, modelId: turn.modelId, prompt });
    return JSON.stringify({ title: "Login timeout fix", classification: "bug" });
  };`);
  process.env.JOINT_BOB_CONVERSATION_NAMING_AGENT = agentPath;
  const calls = () => (globalThis as { namingCalls?: Array<{ conversationId: string; harnessId: string; modelId: string; prompt: string }> }).namingCalls ?? [];
  try {
    const turn = (conversationId: string) => ({ projectId: "project", conversationId, cwd: root, harnessId: "claude", provider: "anthropic", modelId: "claude-opus-5-5", request: "Why does login time out?", answer: "The cookie expires.", labels });

    assert.equal(await nameConversationAfterTurn(turn("fresh")), true);
    assert.equal((await names.sessionTitleOverrides()).fresh, "Login timeout fix");
    assert.equal((await names.sessionClassificationOverrides()).fresh, "Bug");
    assert.deepEqual(calls().map(({ harnessId, modelId }) => [harnessId, modelId]), [["claude", "claude-opus-5-5"]], "the turn's own agent and model are asked");
    assert.equal(await nameConversationAfterTurn(turn("fresh")), false, "asked once per conversation");

    await names.setSessionTitle("renamed", "My own title");
    assert.equal(await nameConversationAfterTurn(turn("renamed")), true);
    assert.equal((await names.sessionTitleOverrides()).renamed, "My own title");
    assert.equal((await names.sessionClassificationOverrides()).renamed, "Bug");
    assert.doesNotMatch(calls().at(-1)!.prompt, /title:/);

    await names.setSessionTitle("chosen", "Chosen");
    await names.setSessionClassification("chosen", "Feature");
    await names.setSessionTitle("unclassified", "Kept unclassified");
    await names.setSessionClassification("unclassified", "Bug");
    await names.setSessionClassification("unclassified", null);
    const before = calls().length;
    assert.equal(await nameConversationAfterTurn(turn("chosen")), false);
    assert.equal(await nameConversationAfterTurn(turn("unclassified")), false, "Unclassified picked on purpose is a choice");
    assert.equal(calls().length, before, "the agent is not asked when everything was chosen");
    assert.equal((await names.sessionClassificationOverrides()).unclassified, undefined);
  } finally {
    if (previousAgent === undefined) delete process.env.JOINT_BOB_CONVERSATION_NAMING_AGENT;
    else process.env.JOINT_BOB_CONVERSATION_NAMING_AGENT = previousAgent;
    await rm(root, { recursive: true, force: true });
  }
});
