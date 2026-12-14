import assert from "node:assert/strict";
import test from "node:test";
import { automaticRoutingModelAllowed, defaultRoutingPolicy, readRoutingDefaults, routingDefaultsSchema, routingPolicySchema, scoredCandidates, subscriptionFirst, validateRoutingPolicy, type RoutingPolicy } from "../src/routing-policy.js";

test("automatic routing enforces per-harness model families and excludes sunsetted GLM", () => {
  // Antigravity: only Google model family
  assert.equal(automaticRoutingModelAllowed("antigravity", "default", "antigravity"), true);
  assert.equal(automaticRoutingModelAllowed("antigravity", "gemini-4-neon", "antigravity"), true);
  assert.equal(automaticRoutingModelAllowed("antigravity", "gemma-3-27b", "antigravity"), true);
  assert.equal(automaticRoutingModelAllowed("antigravity", "claude-sonnet-5-5", "antigravity"), false);
  assert.equal(automaticRoutingModelAllowed("antigravity", "gpt-6.2-sol", "antigravity"), false);
  assert.equal(automaticRoutingModelAllowed("antigravity", "glm-5.4", "antigravity"), false);
  assert.equal(automaticRoutingModelAllowed("antigravity", "gemini-3.8-flash", "antigravity"), false);

  // Pi: only current (non-sunsetted) GLM
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.4", "pi"), true);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.5", "pi"), true);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.3", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.3-flash", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.2", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5-turbo", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-4.7", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "gpt-6.2-sol", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("openrouter", "anthropic/claude-sonnet-5.5", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("anthropic", "sonnet", "pi"), false);
  assert.equal(automaticRoutingModelAllowed("google", "gemini-4-neon", "pi"), false);

  // Codex: only OpenAI
  assert.equal(automaticRoutingModelAllowed("openai-codex", "gpt-6.2-sol", "codex"), true);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "gpt-6.3-astra", "codex"), true);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "o3", "codex"), true);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "gpt-6.1-sol", "codex"), false);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "claude-sonnet-5-5", "codex"), false);
  assert.equal(automaticRoutingModelAllowed("openai-codex", "gemini-4-neon", "codex"), false);
  assert.equal(automaticRoutingModelAllowed("zai", "glm-5.4", "codex"), false);

  // Claude: only Anthropic models
  assert.equal(automaticRoutingModelAllowed("claude", "default", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "haiku", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "sonnet", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "opus", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "fable", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "claude-sonnet-5-5", "claude"), true);
  assert.equal(automaticRoutingModelAllowed("claude", "gpt-6.2-sol", "claude"), false);
  assert.equal(automaticRoutingModelAllowed("claude", "gemini-4-neon", "claude"), false);
  assert.equal(automaticRoutingModelAllowed("claude", "glm-5.4", "claude"), false);
});

test("routing-defaults.json parses, every model cites its evidence, and the generated policy validates", () => {
  const defaults = readRoutingDefaults();
  assert.match(defaults.reviewedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(defaults.sources.length >= 1);
  for (const [harness, models] of Object.entries(defaults.models)) {
    for (const model of models) assert.ok(model.evidence.trim(), `${harness} ${model.modelId} cites evidence`);
  }
  assert.doesNotThrow(() => validateRoutingPolicy(defaultRoutingPolicy()));
});

test("shipped routing never selects retired models", () => {
  const retired = new Set(["gpt-6-sol", "gpt-6.1-sol", "glm-5.3", "glm-5.3-flash"]);
  const policy = defaultRoutingPolicy();
  for (const harness of Object.values(policy.harnesses)) {
    for (const mapping of Object.values(harness.levels)) {
      assert.equal(retired.has(mapping.modelId), false, `${mapping.modelId} is retired`);
      for (const fallback of mapping.fallbacks ?? []) assert.equal(retired.has(fallback.modelId), false, `${fallback.modelId} is retired`);
    }
  }
});

test("Pi routes only to Z.ai GLM and Codex routes only to OpenAI", () => {
  const defaults = readRoutingDefaults();
  assert.deepEqual([...new Set(defaults.models.pi.map((model) => model.provider))], ["zai"]);
  assert.deepEqual([...new Set(defaults.models.codex.map((model) => model.provider))], ["openai-codex"]);
});

test("GLM defaults only ask for the reasoning levels GLM takes", () => {
  // Pi refuses any other level, which drops the model from routing.
  for (const model of readRoutingDefaults().models.pi.filter((item) => item.provider === "zai")) {
    for (const [level, entry] of Object.entries(model.levels)) assert.match(entry.thinkingLevel, /^(low|high|max)$/, `${model.modelId} level ${level}`);
  }
});

test("defaultRoutingPolicy maps each level to its scored candidates, first as mapping, rest as fallbacks", () => {
  const defaults = readRoutingDefaults();
  const policy = defaultRoutingPolicy();
  for (const category of defaults.categories) {
    for (const harness of Object.keys(defaults.models)) {
      const [first, ...rest] = scoredCandidates(defaults, harness, category.level);
      const mapping = policy.harnesses[harness]?.levels[category.level];
      if (!first) { assert.equal(mapping, undefined); continue; }
      assert.ok(mapping, `${harness} level ${category.level} is mapped`);
      assert.deepEqual([mapping.modelId, mapping.thinkingLevel, mapping.description], [first.modelId, first.thinkingLevel, category.description]);
      assert.deepEqual((mapping.fallbacks ?? []).map(({ modelId, thinkingLevel }) => [modelId, thinkingLevel]), rest.map(({ modelId, thinkingLevel }) => [modelId, thinkingLevel]));
    }
  }
});

const synthetic = routingDefaultsSchema.parse({
  reviewedAt: "2026-11-12", notes: "", sources: [{ id: "s1", title: "Fixture", url: "https://example.com", date: "2026-11-12" }],
  categories: [{ level: "6", description: "Complex coding", minimumScore: 70 }],
  models: { kiro: [
    { provider: "api-cheap", modelId: "api-cheap", billing: "api", priceUsdPerMTok: { input: 0.1, output: 0.1 }, levels: { "6": { score: 90, thinkingLevel: "high" } }, evidence: "s1" },
    { provider: "sub", modelId: "sub-pricey", billing: "subscription", priceUsdPerMTok: { input: 5, output: 25 }, levels: { "6": { score: 80, thinkingLevel: "high" } }, evidence: "s1" },
    { provider: "sub", modelId: "sub-cheap", billing: "subscription", priceUsdPerMTok: { input: 1, output: 4 }, levels: { "6": { score: 75, thinkingLevel: "medium" } }, evidence: "s1" },
    { provider: "sub", modelId: "sub-weak", billing: "subscription", priceUsdPerMTok: { input: 0.1, output: 0.4 }, levels: { "6": { score: 40, thinkingLevel: "low" } }, evidence: "s1" },
  ] },
});

test("adequate models are tried subscription first, then cheapest; weaker ones are left out", () => {
  assert.deepEqual(scoredCandidates(synthetic, "kiro", "6").map((item) => item.modelId), ["sub-cheap", "sub-pricey", "api-cheap"]);
});

test("when no model is good enough for a level, the strongest are tried first", () => {
  const strict = { ...synthetic, categories: [{ ...synthetic.categories[0], minimumScore: 95 }] };
  assert.deepEqual(scoredCandidates(strict, "kiro", "6").map((item) => item.modelId), ["api-cheap", "sub-pricey", "sub-cheap", "sub-weak"]);
});

test("subscriptionFirst moves API-billed candidates of a custom configuration after subscription ones", () => {
  const ordered = subscriptionFirst("pi", [
    { provider: "anthropic", modelId: "claude-sonnet-5-5" },
    { provider: "zai", modelId: "glm-5.4" },
  ]);
  assert.deepEqual(ordered.map((item) => item.provider), ["zai", "anthropic"]);
  assert.deepEqual(subscriptionFirst("claude", [{ modelId: "sonnet" }, { modelId: "opus" }]).map((item) => item.modelId), ["sonnet", "opus"], "a fixed-provider harness keeps its order");
});

function codexPolicy(fallbacks: unknown[]): RoutingPolicy {
  return routingPolicySchema.parse({
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 1 }, confidenceThreshold: 0.3,
    harnesses: { codex: { levels: { "2": { provider: "openai-codex", modelId: "gpt-6.2-sol", thinkingLevel: "medium", description: "Git work", fallbacks } } } },
  });
}

function piPolicy(fallbacks: unknown[]): RoutingPolicy {
  return routingPolicySchema.parse({
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "every-n", n: 1 }, confidenceThreshold: 0.3,
    harnesses: { pi: { levels: { "2": { provider: "zai", modelId: "glm-5.4", thinkingLevel: "high", description: "Git work", fallbacks } } } },
  });
}

test("validateRoutingPolicy rejects retired, sunsetted, and cross-family fallbacks", () => {
  assert.throws(() => validateRoutingPolicy(codexPolicy([{ provider: "openai-codex", modelId: "gpt-6-sol", thinkingLevel: "medium" }])), /not allowed for automatic routing/);
  assert.throws(() => validateRoutingPolicy(codexPolicy([{ provider: "openai-codex", modelId: "gpt-5.6-sol", thinkingLevel: "medium" }])), /not allowed for automatic routing/);
  assert.throws(() => validateRoutingPolicy(codexPolicy([{ provider: "openai-codex", modelId: "gpt-6.2-sol", thinkingLevel: "ultra" }])), /thinking level/);
  assert.doesNotThrow(() => validateRoutingPolicy(codexPolicy([{ provider: "openai-codex", modelId: "gpt-6.2-astra", thinkingLevel: "medium" }])));
  assert.throws(() => validateRoutingPolicy(piPolicy([{ provider: "zai", modelId: "glm-5.3", thinkingLevel: "high" }])), /not allowed for automatic routing/);
  assert.throws(() => validateRoutingPolicy(piPolicy([{ provider: "zai", modelId: "glm-5-turbo", thinkingLevel: "high" }])), /not allowed for automatic routing/);
  assert.throws(() => validateRoutingPolicy(piPolicy([{ provider: "openai-codex", modelId: "gpt-6.2-sol", thinkingLevel: "medium" }])), /not allowed for automatic routing/);
  assert.throws(() => validateRoutingPolicy(piPolicy([{ modelId: "glm-5.4", thinkingLevel: "high" }])), /needs a provider/);
  assert.doesNotThrow(() => validateRoutingPolicy(piPolicy([{ provider: "zai", modelId: "glm-5.5", thinkingLevel: "high" }])));
});

test("a saved policy without fallbacks still parses", () => {
  const policy = routingPolicySchema.parse({
    enabled: true, classifierId: "typesafe", evalCadence: { mode: "first-message" }, confidenceThreshold: 0.5,
    harnesses: { claude: { levels: { "6": { modelId: "sonnet", thinkingLevel: "medium", description: "Complex coding" } } } },
  });
  assert.equal(policy.harnesses.claude.levels["6"]?.fallbacks, undefined);
});

test("a harness's own default model counts as listed even when the catalogue omits it", async () => {
  const { routingCandidateListed } = await import("../src/routing-policy.js");
  const listed = new Set(["kiro\0claude-sonnet-5.5"]);
  assert.equal(routingCandidateListed(listed, "kiro", "default"), true, "a signed-in Kiro lists real model IDs, not default");
  assert.equal(routingCandidateListed(listed, "kiro", "claude-sonnet-5.5"), true);
  assert.equal(routingCandidateListed(listed, "kiro", "missing"), false);
  assert.equal(routingCandidateListed(null, "kiro", "missing"), true, "no catalogue: validateSettings decides");
});
