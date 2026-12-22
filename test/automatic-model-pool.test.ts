import assert from "node:assert/strict";
import test from "node:test";
import * as routing from "../src/routing-policy.js";

const choice = (harness: string, provider: string, id: string, billing: "subscription" | "api" = "api", resolvedModelId?: string) => ({
  harness, provider, id, label: id, billing, resolvedModelId, thinkingLevels: ["low", "medium", "high", "max"],
});
const current = { harness: "codex", provider: "openai-codex", modelId: "gpt-6.2-sol" };
const existing = choice("codex", "openai-codex", "gpt-6.2-sol");
const peer = choice("codex", "openai-codex", "gpt-6.2-astra");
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

test("new GLM selections prefer catalogued 5.5 and fall back to 5.4, not sunsetted GLM releases", () => {
  const older = choice("pi", "zai", "glm-5.3");
  const turbo = choice("pi", "zai", "glm-5-turbo");
  const fallback = choice("pi", "zai", "glm-5.4");
  const latest = choice("pi", "zai", "glm-5.5");
  assert.deepEqual(rank([older, turbo, fallback, latest], undefined, null), [latest.id]);
  assert.deepEqual(rank([older, turbo, fallback], undefined, null), [fallback.id]);
  assert.deepEqual(rank([older, turbo], undefined, null), []);
  assert.equal(rank([latest, fallback], undefined, { harness: "pi", provider: "zai", modelId: fallback.id })[0], latest.id);
});

test("Kiro Auto compares concrete current models, not provider Auto or older siblings", () => {
  const kiro = (id: string) => choice("kiro", "kiro", id, "subscription");
  const models = [kiro("auto"), kiro("claude-opus-4.8"), kiro("claude-opus-5.5"), kiro("claude-haiku-5.5"), kiro("claude-sonnet-5.5"), kiro("claude-haiku-4-5")];
  const easy = routing.rankAutomaticModels(routing.readRoutingDefaults(), "1", models, null).map(model => model.id);
  assert.deepEqual(new Set(easy), new Set(["claude-opus-5.5", "claude-haiku-5.5", "claude-sonnet-5.5", "auto"]));
  assert.equal(easy[0], "claude-haiku-5.5");
  assert.equal(easy.at(-1), "auto");
  assert.equal(rank([models[1]], undefined, null)[0], "claude-opus-4.8");
});

test("concrete Claude releases and their verified aliases share the evidence, not older releases", () => {
  const old = choice("claude", "claude", "claude-opus-4.8", "subscription");
  const pinned = choice("claude", "claude", "claude-opus-5-5[1m]", "subscription");
  const alias = choice("claude", "claude", "opus", "subscription", "claude-opus-5-5");
  const ranked = routing.rankAutomaticModels(routing.readRoutingDefaults(), "4", [old, pinned, alias], null);
  assert.deepEqual(ranked.map(model => model.id), [pinned.id, alias.id]);
  assert.equal(ranked[0].thinkingLevel, ranked[1].thinkingLevel);
  assert.ok(ranked[0].thinkingLevel);
});

test("subscription routes ignore API token prices, but an adequate metered model can beat an inadequate subscription", () => {
  const cheapSubscription = { ...existing, billing: "subscription" as const };
  const costlySubscription = { ...peer, billing: "subscription" as const };
  assert.equal(rank([otherAgent, costlySubscription], undefined, null)[0], costlySubscription.id);
  assert.equal(rank([costlySubscription, cheapSubscription], undefined, null)[0], cheapSubscription.id);
  assert.equal(rank([costlySubscription, cheapSubscription], defaultsWithScores(90, 70, 80), null)[0], costlySubscription.id);
  assert.equal(rank([otherAgent, costlySubscription], defaultsWithScores(70, 60, 80), null)[0], otherAgent.id);
});

test("new Codex tiers advertised by authorized credentials can enter Auto", () => {
  const newSol = choice("codex", "openai-codex", "gpt-6.3-sol", "subscription");
  assert.deepEqual(rank([existing, newSol]), [newSol.id]);
});

test("a conversation already on a stronger adequate model still moves to the cheapest adequate one", () => {
  const opus = choice("claude", "claude", "opus", "subscription", "claude-opus-5-5");
  const sonnet = choice("claude", "claude", "sonnet", "subscription", "claude-sonnet-5-5");
  const onOpus = { harness: "claude", provider: "claude", modelId: "opus" };
  const defaults = routing.readRoutingDefaults();
  assert.equal(routing.rankAutomaticModels(defaults, "2", [opus, sonnet], onOpus)[0].id, "sonnet");
  assert.equal(routing.rankAutomaticModels(defaults, "2", [opus, sonnet], null)[0].id, "sonnet");
});

test("a newer Claude release keeps its family's scores until it has its own", () => {
  const claude = (id: string, resolved: string) => choice("claude", "claude", id, "subscription", resolved);
  // Releases far ahead of the shipped defaults, so later score updates do not change what this tests.
  const models = [claude("fable", "claude-fable-5-2"), claude("opus", "claude-opus-5-99"), claude("sonnet", "claude-sonnet-5-99"), claude("haiku", "claude-haiku-5-5")];
  const defaults = routing.readRoutingDefaults();
  // fix: unscored Sonnet and Opus releases left only Fable adequate above level 1.
  for (const level of ["2", "4", "6", "8"]) assert.equal(routing.rankAutomaticModels(defaults, level, models, null)[0].id, "sonnet", `level ${level}`);
  assert.equal(routing.rankAutomaticModels(defaults, "10", models, null)[0].id, "opus");
});

test("a stronger Claude tier never outranks Sonnet at a level where Sonnet is adequate", () => {
  const claude = (id: string, resolved: string) => choice("claude", "claude", id, "subscription", resolved);
  const models = [claude("fable", "claude-fable-5-2"), claude("opus", "claude-opus-5-5"), claude("sonnet", "claude-sonnet-5-5"), claude("haiku", "claude-haiku-5-5")];
  const defaults = routing.readRoutingDefaults();
  const onFable = { harness: "claude", provider: "claude", modelId: "fable" };
  // Level 4: Fable and Opus once scored below Sonnet, so the lowest-adequate-score order picked the most expensive tier.
  for (const level of ["2", "4", "6", "8"]) {
    assert.equal(routing.rankAutomaticModels(defaults, level, models, null)[0].id, "sonnet", `level ${level}`);
    assert.equal(routing.rankAutomaticModels(defaults, level, models, onFable)[0].id, "sonnet", `level ${level} from fable`);
  }
  assert.equal(routing.rankAutomaticModels(defaults, "1", models, onFable)[0].id, "haiku");
  assert.equal(routing.rankAutomaticModels(defaults, "10", models, null)[0].id, "opus");
});

test("native Codex uses its OpenAI GPT scores and keeps its own catalogue IDs", () => {
  const defaults = routing.readRoutingDefaults();
  const native = choice("codex", "openai-codex", "native-sol", "subscription", "gpt-6.2-sol");
  const unknown = choice("codex", "openai-codex", "gpt-9-unscored", "subscription");
  const ranked = routing.rankAutomaticModels(defaults, "6", [unknown, native], null);
  assert.equal(ranked[0].id, "native-sol");
  assert.equal(ranked[0].thinkingLevel, "high");
  assert.equal(ranked[1].thinkingLevel, undefined);
  assert.deepEqual([...routing.subscriptionProviders("codex")], ["openai-codex"]);
  assert.ok(routing.defaultRoutingPolicy().harnesses.codex.levels["6"]);
});

test("Bob Auto restricts Antigravity to Google models, Pi to GLM, Codex to OpenAI, and Claude to Anthropic", () => {
  const defaults = routing.readRoutingDefaults();
  const pool = [
    choice("antigravity", "antigravity", "claude-sonnet-5-5", "subscription"),
    choice("antigravity", "antigravity", "claude-opus-4-8", "subscription"),
    choice("antigravity", "antigravity", "gpt-6.2-sol", "subscription"),
    choice("antigravity", "antigravity", "gemini-4-neon", "subscription"),
    choice("pi", "openai-codex", "gpt-6.2-sol", "subscription"),
    choice("pi", "zai", "glm-5-turbo", "subscription"),
    choice("pi", "zai", "glm-5.4", "subscription"),
    choice("codex", "openai-codex", "claude-sonnet-5-5", "subscription"),
    choice("codex", "openai-codex", "gpt-6.2-sol", "subscription"),
    choice("claude", "claude", "gpt-6.2-sol", "subscription"),
    choice("claude", "claude", "sonnet", "subscription", "claude-sonnet-5-5"),
  ];
  const ranked = routing.rankAutomaticModels(defaults, "10", pool, null);
  assert.deepEqual(new Set(ranked.map(m => `${m.harness}/${m.id}`)), new Set([
    "antigravity/gemini-4-neon",
    "pi/glm-5.4",
    "codex/gpt-6.2-sol",
    "claude/sonnet",
  ]));
});
