import assert from "node:assert/strict";
import test from "node:test";
import * as routing from "../src/routing-policy.js";

const choice = (harness: string, provider: string, id: string) => ({ harness, provider, id, label: id, thinkingLevels: ["low", "medium", "high", "max"] });
const current = { harness: "pi", provider: "openai-codex", modelId: "gpt-6.2-sol" };
const existing = choice("pi", "openai-codex", "gpt-6.2-sol");
const peer = choice("pi", "openai-codex", "gpt-6.2-astra");
const otherAgent = choice("claude", "claude", "sonnet");

const prices = { [existing.id]: { input: 1, output: 5 }, [peer.id]: { input: 8, output: 40 }, [otherAgent.id]: { input: 0.5, output: 2 } };

function defaultsWithScores(existingScore: number, peerScore: number, otherScore: number) {
  const defaults = routing.readRoutingDefaults();
  for (const [modelId, score] of [[existing.id, existingScore], [peer.id, peerScore], [otherAgent.id, otherScore]] as const) {
    const model = Object.values(defaults.models).flat().find((entry) => entry.modelId === modelId)!;
    model.levels["4"] = { score, thinkingLevel: "high" };
    model.priceUsdPerMTok = prices[modelId];
  }
  return defaults;
}

const rank = (models: typeof existing[], scores = defaultsWithScores(70, 90, 80), keep: typeof current | null = current) =>
  routing.rankAutomaticModels(scores, "4", models, keep).map((entry) => entry.id);

test("Bob Auto picks the cheapest model that meets the level, staying on the current agent", () => {
  // All three meet level 4 (minimum 65): the current agent first, cheapest within it, then the other agent.
  assert.deepEqual(rank([otherAgent, peer, existing]), [existing.id, peer.id, otherAgent.id]);
  // A new conversation has no agent to stay on, so the cheapest model overall leads.
  assert.deepEqual(rank([peer, existing, otherAgent], undefined, null), [otherAgent.id, existing.id, peer.id]);
  // The current model falls below the minimum: the next cheapest adequate model on the same agent leads.
  assert.deepEqual(rank([existing, peer, otherAgent], defaultsWithScores(60, 90, 80)), [peer.id, otherAgent.id, existing.id]);
});

test("Bob Auto leads with the highest score when no model meets the level", () => {
  assert.deepEqual(rank([existing, peer, otherAgent], defaultsWithScores(50, 60, 55)), [peer.id, otherAgent.id, existing.id]);
});

test("Bob Auto only selects from the supplied authorized models", () => {
  assert.deepEqual(rank([peer]), [peer.id]);
  assert.deepEqual(rank([]), []);
});

test("a model without evidence for the level only leads when nothing else meets it", () => {
  const unknown = choice("claude", "claude", "new-claude-model");
  const incumbent = { harness: "claude", provider: "claude", modelId: unknown.id };
  assert.equal(rank([peer, unknown], undefined, incumbent)[0], peer.id);
  assert.equal(rank([unknown, peer], defaultsWithScores(50, 60, 55), incumbent)[0], peer.id);
  assert.equal(rank([unknown], undefined, incumbent)[0], unknown.id);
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
