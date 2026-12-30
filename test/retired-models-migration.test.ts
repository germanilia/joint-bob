import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { keepModelsCurrent } from "../src/harnesses/current-models.js";
import type { HarnessModelSettings, HarnessRuntime } from "../src/harnesses/runtime.js";
import { migrateRetiredModels } from "../src/model-migration.js";
import { currentModel, isRetiredModel } from "../src/retired-models.js";

test("a retired model always has a current replacement", () => {
  const cases: Array<[string, string, string, string]> = [
    ["openai-codex", "gpt-6-astra", "openai-codex", "gpt-6.3-astra"],
    ["openai-codex", "gpt-6.1-sol", "openai-codex", "gpt-6.2-sol"],
    ["openai-codex", "gpt-5.6-terra", "openai-codex", "gpt-6.1-terra"],
    ["openai-codex", "gpt-5.4-mini", "openai-codex", "gpt-6-luna"],
    ["claude", "claude-opus-5-5", "claude", "opus"],
    ["anthropic", "claude-opus-5-5", "anthropic", "claude-opus-5-6"],
    ["kiro", "claude-sonnet-5", "kiro", "default"],
    ["antigravity", "claude-sonnet-5-5", "antigravity", "default"],
    ["zai", "glm-5.3-flash", "zai", "glm-5.4"],
    ["google", "gemini-2.5-pro", "google", "gemini-4-neon"],
    ["xai", "grok-4.5", "zai", "glm-5.4"],
    ["kiro", "gpt-6-sol", "kiro", "default"],
  ];
  for (const [provider, modelId, nextProvider, nextModel] of cases) {
    assert.deepEqual(currentModel(provider, modelId), { provider: nextProvider, modelId: nextModel }, `${provider}/${modelId}`);
    assert.equal(isRetiredModel(nextProvider, nextModel), false, `${nextModel} is itself retired`);
  }
  assert.deepEqual(currentModel("xai", "grok-5"), { provider: "xai", modelId: "grok-5" }, "a model outside routing stays usable in Pi");
  assert.equal(isRetiredModel("kiro", "gpt-6.2-astra"), false);
});

test("startup moves every saved choice off retired models and leaves the rest", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE node_settings(key TEXT, value TEXT); CREATE TABLE queued_prompt_settings(settings TEXT);
    CREATE TABLE quick_notes(provider TEXT, model_id TEXT); CREATE TABLE subscription_pools(fallback_models TEXT, preferred_models TEXT);
    CREATE TABLE routing_configs(policy TEXT); CREATE TABLE turn_attempts(model TEXT);`);
  const defaults = { pi: { provider: "openai-codex", modelId: "gpt-6-astra", thinkingLevel: "medium" }, claude: { provider: "claude", modelId: "sonnet", thinkingLevel: "low" } };
  db.prepare("INSERT INTO node_settings VALUES ('conversationDefaults', ?), ('plain', 'modelId')").run(JSON.stringify(defaults));
  db.prepare("INSERT INTO queued_prompt_settings VALUES (?)").run(JSON.stringify({ provider: "openai-codex", modelId: "gpt-6.1-sol", reasoning: "medium" }));
  db.prepare("INSERT INTO quick_notes VALUES ('claude', 'claude-opus-5-5')").run();
  db.prepare("INSERT INTO subscription_pools VALUES (?, ?)").run(JSON.stringify({ claude: "claude-opus-5-5" }), JSON.stringify([{ provider: "claude", modelId: "claude-sonnet-5-5" }]));
  db.prepare("INSERT INTO routing_configs VALUES (?)").run(JSON.stringify({ harnesses: { kiro: { levels: { 1: { modelId: "gpt-6.2-astra" } } } } }));
  db.prepare("INSERT INTO turn_attempts VALUES ('gpt-6-astra')").run();

  const knows = (_provider: string, modelId: string) => modelId !== "gpt-6.3-astra";
  assert.equal(migrateRetiredModels(db, knows), 4, "a choice stays while this machine does not list its replacement");
  assert.match((db.prepare("SELECT value FROM node_settings WHERE key='conversationDefaults'").get() as { value: string }).value, /gpt-6-astra/);
  assert.equal(migrateRetiredModels(db, () => true), 1);
  const one = (sql: string) => Object.values(db.prepare(sql).get() as object)[0] as string;
  assert.deepEqual(JSON.parse(one("SELECT value FROM node_settings WHERE key='conversationDefaults'")),
    { pi: { provider: "openai-codex", modelId: "gpt-6.3-astra", thinkingLevel: "medium" }, claude: defaults.claude });
  assert.equal(JSON.parse(one("SELECT settings FROM queued_prompt_settings")).modelId, "gpt-6.2-sol");
  assert.equal(one("SELECT model_id FROM quick_notes"), "opus");
  assert.deepEqual(JSON.parse(one("SELECT fallback_models FROM subscription_pools")), { claude: "opus" });
  assert.equal(JSON.parse(one("SELECT preferred_models FROM subscription_pools"))[0].modelId, "sonnet");
  assert.match(one("SELECT policy FROM routing_configs"), /gpt-6\.2-astra/, "Kiro's own current model stays");
  assert.equal(one("SELECT model FROM turn_attempts"), "gpt-6-astra", "history keeps what ran");
  assert.equal(migrateRetiredModels(db, () => true), 0);
});

test("a run moves to the replacement only where it can run", async () => {
  const run = async (lists: string[]) => {
    let settings: HarnessModelSettings = { provider: "openai-codex", modelId: "gpt-6-astra", reasoning: "medium" };
    const ran: string[] = [];
    const validate = async (next: HarnessModelSettings) => { if (!lists.includes(next.modelId)) throw new Error("Model not found"); };
    const runtime = keepModelsCurrent({
      validateSettings: validate,
      open: async () => ({ settings: () => settings, configure: async (next: HarnessModelSettings) => { settings = next; }, prompt: async () => { ran.push(settings.modelId); } }),
    } as unknown as HarnessRuntime);
    const session = await runtime.open({ projectId: "p", cwd: "/", sessionId: "s" });
    assert.equal(session.settings().modelId, "gpt-6-astra", "opening a conversation changes nothing");
    await session.prompt({ text: "go" });
    return ran[0];
  };
  assert.equal(await run(["gpt-6-astra", "gpt-6.3-astra"]), "gpt-6.3-astra");
  assert.equal(await run(["gpt-6-astra"]), "gpt-6-astra");
});
