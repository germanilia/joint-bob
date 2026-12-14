import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { getSettings } from "../src/settings.js";
import { antigravityConfigOptions, antigravityModelsFromOptions, applyAntigravitySettings } from "../src/harnesses/antigravity/models.js";
import { antigravityEnvironment } from "../src/harnesses/antigravity/process.js";

const config = [
  { id: "model", name: "Model", type: "select", currentValue: "gemini-3.1-pro-medium", options: [
    { value: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
    { value: "gemini-3.1-pro-medium", name: "Gemini 3.1 Pro (Medium)" },
  ] },
  { id: "thought_level", name: "Thinking Level", type: "select", currentValue: "medium", options: [
    { value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" },
  ] },
];

test("Antigravity ACP model choices and thinking levels map into harness settings", () => {
  assert.deepEqual(antigravityModelsFromOptions(config), [
    { provider: "antigravity", id: "default", label: "Antigravity default", thinkingLevels: ["low", "medium", "high"] },
    { provider: "antigravity", id: "gemini-3.1-pro-low", label: "Gemini 3.1 Pro (Low)", thinkingLevels: ["low", "medium", "high"] },
    { provider: "antigravity", id: "gemini-3.1-pro-medium", label: "Gemini 3.1 Pro (Medium)", thinkingLevels: ["low", "medium", "high"] },
  ]);
});

test("Antigravity applies ACP model and reasoning options using native values", async () => {
  let current = structuredClone(config);
  const calls: unknown[] = [];
  const connection = { request: async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    const option = current.find((candidate) => candidate.id === params.configId)!;
    option.currentValue = String(params.value);
    return { configOptions: current };
  } } as never;
  const updated = await applyAntigravitySettings(connection, "native-1", current, {
    provider: "antigravity", modelId: "gemini-3.1-pro-low", reasoning: "high",
  });

  assert.deepEqual(calls, [
    { method: "session/set_config_option", params: { sessionId: "native-1", configId: "model", value: "gemini-3.1-pro-low" } },
    { method: "session/set_config_option", params: { sessionId: "native-1", configId: "thought_level", value: "high" } },
  ]);
  assert.deepEqual(updated.map(({ currentValue }) => currentValue), ["gemini-3.1-pro-low", "high"]);
  await assert.rejects(applyAntigravitySettings(connection, "native-1", current, {
    provider: "antigravity", modelId: "gemini-3.1-pro-low", reasoning: "xhigh",
  }), /Antigravity does not support thinking level xhigh/);
});

test("Antigravity environment excludes API keys and ADC and bypasses the OS keyring so it uses per-home CLI login files", () => {
  const environment = antigravityEnvironment({
    HOME: "/tmp/test-home",
    AGY_ADC_AUTH: "true",
    GEMINI_API_KEY: "test-key",
    GOOGLE_API_KEY: "test-key",
    GOOGLE_APPLICATION_CREDENTIALS: "/tmp/test-credentials.json",
    GOOGLE_CLOUD_PROJECT: "test-project",
    KEEP_ME: "present",
  });

  assert.equal(environment.HOME, path.dirname(getSettings().runtimes.antigravity.configPath));
  assert.ok(environment.SSH_CONNECTION);
  assert.notEqual(environment.SSH_CONNECTION, process.env.SSH_CONNECTION);
  for (const name of ["AGY_ADC_AUTH", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"]) {
    assert.equal(environment[name], undefined);
  }
  assert.equal(environment.KEEP_ME, "present");
});

test("Antigravity lists only Gemini IDs and rejects saved third-party selections", async () => {
  const mixed = structuredClone(config);
  mixed[0].options.push({ value: "claude-opus-5-5", name: "Claude Opus" }, { value: "gemini-pro-orchestrator", name: "Orchestrator" });
  assert.deepEqual(antigravityModelsFromOptions(mixed).map(model => model.id),
    ["default", "gemini-3.1-pro-low", "gemini-3.1-pro-medium", "gemini-pro-orchestrator"]);
  mixed[0].currentValue = "claude-opus-5-5";
  await assert.rejects(applyAntigravitySettings({} as never, "s", mixed, {
    provider: "antigravity", modelId: "claude-opus-5-5", reasoning: "medium",
  }), /does not offer model/);
});

test("Antigravity default switches off Claude and verifies the native selection", async () => {
  const mixed = structuredClone(config);
  mixed[0].currentValue = "claude-sonnet-5-5";
  mixed[0].options.unshift({ value: mixed[0].currentValue, name: "Claude Sonnet" });
  const settings = { provider: "antigravity", modelId: "default", reasoning: "medium" };
  const ignored = { request: async () => ({ configOptions: mixed }) } as never;
  await assert.rejects(applyAntigravitySettings(ignored, "s", mixed, settings), /did not select/);
  const connection = { request: async (_: string, params: { value: string }) => {
    mixed[0].currentValue = params.value;
    return { configOptions: mixed };
  } } as never;
  const updated = await applyAntigravitySettings(connection, "s", mixed, settings);
  assert.equal(updated[0].currentValue, "gemini-3.1-pro-low");
  mixed[0].options.splice(1);
  mixed[0].currentValue = "claude-sonnet-5-5";
  await assert.rejects(applyAntigravitySettings(connection, "s", mixed, settings), /no Google models/);
});
