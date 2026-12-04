import assert from "node:assert/strict";
import test from "node:test";
import * as routing from "../src/routing-policy.js";

const choice = (harness: string, provider: string, id: string) => ({ harness, provider, id, label: id, thinkingLevels: ["low", "medium", "high", "max"] });
const current = { harness: "pi", provider: "openai-codex", modelId: "gpt-6.2-sol" };
const existing = choice("pi", "openai-codex", "gpt-6.2-sol");
const peer = choice("pi", "openai-codex", "gpt-6.2-astra");
const otherAgent = choice("claude", "claude", "sonnet");

function defaultsWithScores(peerScore: number, otherScore: number) {
  const defaults = routing.readRoutingDefaults();
  for (const [modelId, score] of [[existing.id, 70], [peer.id, peerScore], [otherAgent.id, otherScore]] as const) {
    const model = Object.values(defaults.models).flat().find((entry) => entry.modelId === modelId)!;
    model.levels["4"] = { score, thinkingLevel: "high" };
  }
  return defaults;
}

const rank = (models: typeof existing[], scores = defaultsWithScores(75, 80), keep: typeof current | null = current) =>
  routing.rankAutomaticModels(scores, "4", models, keep).map((entry) => entry.id);

test("Bob Auto keeps the current model on ties, but switches for a clear gain", () => {
  assert.deepEqual(rank([otherAgent, peer, existing]), [existing.id, peer.id, otherAgent.id]);
  assert.equal(rank([existing, peer, otherAgent], defaultsWithScores(86, 79))[0], peer.id);
  assert.equal(rank([existing, peer, otherAgent], defaultsWithScores(75, 81))[0], otherAgent.id);
});

test("Bob Auto only selects from the supplied authorized models", () => {
  assert.deepEqual(rank([peer], defaultsWithScores(75, 100)), [peer.id]);
  assert.deepEqual(rank([]), []);
});

test("a model without comparative evidence stays put until there is a demonstrated gain", () => {
  const unknown = choice("claude", "claude", "new-claude-model");
  assert.equal(rank([peer, unknown], undefined, { harness: "claude", provider: "claude", modelId: unknown.id })[0], unknown.id);
});

test("new GLM selections prefer catalogued 5.5 and fall back to 5.4, not older GLM releases", () => {
  const older = choice("pi", "zai", "glm-5.3");
  const fallback = choice("pi", "zai", "glm-5.4");
  const latest = choice("pi", "zai", "glm-5.5");
  assert.deepEqual(rank([older, fallback, latest], undefined, null), [latest.id, fallback.id]);
  assert.deepEqual(rank([older, fallback], undefined, null), [fallback.id]);
  assert.deepEqual(rank([older], undefined, null), []);
  assert.equal(rank([latest, fallback], undefined, { harness: "pi", provider: "zai", modelId: fallback.id })[0], fallback.id);
});
