import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runAsAccount } from "../src/account-context.js";
import { getClusterNode } from "../src/cluster.js";
import { getSettings, updateSettings } from "../src/settings.js";
import { openAIAuthPath } from "../src/provider-profiles/service.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { createSessionModelRuntime } from "../src/provider-profiles/pi.js";
import { createPiProviderCatalog } from "../src/harnesses/pi/provider-catalog.js";

const provider = "fixture-dynamic";
const actor = (accountId: string) => ({ accountId, username: "fixture", role: "member" as const, isRemoteLogin: false, homeNodeId: null });

test("dynamic Pi models are listed and selectable using only the active profile's catalog", async (t) => {
  await getClusterNode();
  const previous = process.env.PI_DYNAMIC_FIXTURE_KEY;
  process.env.PI_DYNAMIC_FIXTURE_KEY = "ambient";
  t.after(() => { if (previous === undefined) delete process.env.PI_DYNAMIC_FIXTURE_KEY; else process.env.PI_DYNAMIC_FIXTURE_KEY = previous; });
  const pkg = await mkdtemp(path.join(os.tmpdir(), "pi-dynamic-provider-"));
  t.after(() => rm(pkg, { recursive: true, force: true }));
  await mkdir(path.join(pkg, "extensions"));
  await writeFile(path.join(pkg, "extensions/provider.ts"), `export default pi => {
    let models = [];
    const id = ${JSON.stringify(provider)};
    pi.registerProvider({
      id, name: "Dynamic fixture", baseUrl: "http://127.0.0.1:1",
      auth: { apiKey: { name: "Fixture key", resolve: async ({ credential, ctx }) => {
        const key = credential?.key ?? await ctx.env("PI_DYNAMIC_FIXTURE_KEY");
        return key && { auth: { apiKey: key }, source: "fixture" };
      } } },
      getModels: () => models,
      stream: () => { throw new Error("This fixture only tests discovery"); },
      streamSimple: () => { throw new Error("This fixture only tests discovery"); },
      refreshModels: async ({ credential, allowNetwork, publish }) => {
        if (!allowNetwork) return;
        if (credential.key === "unavailable") throw new Error("Fixture catalog unavailable");
        const model = { id: credential.key, name: "Discovered model", provider: id, api: "openai-completions",
          baseUrl: "http://127.0.0.1:1", reasoning: true, input: ["text"],
          cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
        await publish({ persist: { models: [model], checkedAt: Date.now() }, update: () => { models = [model]; } });
      },
    });
  };`);
  const agentDir = path.join(pkg, "agent");
  await mkdir(agentDir);
  updateSettings({ pi: { ...getSettings().pi, configPath: agentDir } });
  await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
  const { catalogModelSummary, listAvailableModels, modelIsRunnable } = await import("../src/pi-service.js");
  const configured = async (account: string, key: string) => {
    const profile = createProviderProfile(account, { provider: "pi", label: account });
    const file = openAIAuthPath(profile);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ [provider]: { type: "api_key", key } }));
    return profile;
  };
  const aliceProfile = await configured("fixture-alice", "model-a");
  await configured("fixture-bob", "model-b");
  const modelsFor = (account: string) => runAsAccount(actor(account), async () => (await listAvailableModels()).filter((model) => model.provider === provider));
  const [alice, bob, unauthenticated] = await Promise.all([modelsFor("fixture-alice"), modelsFor("fixture-bob"), modelsFor("fixture-unsigned")]);
  assert.deepEqual(alice.map((model) => model.id), ["model-a"]);
  assert.deepEqual(bob.map((model) => model.id), ["model-b"]);
  assert.deepEqual(unauthenticated, []);
  const { remotePoolPiModels } = await import("../src/pi-service.js");
  const remoteCatalog = await runAsAccount(actor("fixture-unsigned"), () => remotePoolPiModels("openai-codex"));
  assert.ok(remoteCatalog.some(model => model.provider === "openai-codex" && model.id), "remote pool models must not depend on local sign-in");
  assert.ok(alice[0].thinkingLevels.includes("high"));
  assert.equal(alice[0].pricing?.rates.input, 1);
  assert.equal(await runAsAccount(actor("fixture-bob"), () => modelIsRunnable(provider, "model-a")), false);
  assert.equal((await runAsAccount(actor("fixture-alice"), () => catalogModelSummary(provider, "model-a")))?.id, "model-a");

  const otherProfile = await configured("fixture-alice", "model-outside-pool");
  const { addProject } = await import("../src/store.js");
  const { createSubscriptionPool, setSubscriptionPoolChoice } = await import("../src/provider-profiles/pools.js");
  const { listConversationPiModels, promptOnSubscriptionPool } = await import("../src/server/harness-chat.js");
  const project = await addProject("Pool model fixture", path.join(pkg, "project"), { writeInstructions: false });
  const pool = createSubscriptionPool("fixture-alice", { name: "One Pi profile", profileIds: [aliceProfile.id], fallbackModels: {} });
  setSubscriptionPoolChoice("fixture-alice", { scope: "project", scopeId: project.id, poolId: pool.id });
  const forConversation = await runAsAccount(actor("fixture-alice"), () => listConversationPiModels({
    projectId: project.id, workspaceId: project.type!, conversationId: "fixture-conversation", accountId: "fixture-alice", usage: "interactive",
  }));
  assert.deepEqual(forConversation.filter((model) => model.provider === provider).map((model) => model.id), ["model-a"]);

  const { poolProfileContext } = await import("../src/provider-profiles/context.js");
  const { PoolAttemptFailure } = await import("../src/provider-profiles/pool-execution.js");
  const selected = { provider, modelId: "model-a", reasoning: "high" };
  const attempts: string[] = [];
  const session = {
    subscribe: () => () => {}, checkpointPoolAttempt: async () => null, restorePoolAttempt: async () => {},
    configure: async (settings: typeof selected) => {
      if (poolProfileContext()?.profileId !== aliceProfile.id) throw new PoolAttemptFailure("unavailable", false, "Model unavailable on this profile");
      assert.deepEqual(settings, selected);
    },
    preflight: async () => {}, prompt: async () => {}, status: () => ({}),
  } as unknown as import("../src/harnesses/runtime.js").HarnessSession;
  await runAsAccount(actor("fixture-alice"), () => promptOnSubscriptionPool(session, {
    id: pool.id, name: pool.name, harnessId: "pi", fallbackModels: {}, sameProviderOnly: false,
    candidates: [otherProfile, aliceProfile].map((profile) => ({ profileId: profile.id, provider: profile.provider, label: profile.label, profile, poolId: pool.id })),
  }, selected, () => selected, { text: "fixture" }, (candidate) => attempts.push(candidate.profileId)));
  assert.deepEqual(attempts, [aliceProfile.id], "a Pi profile offering another catalog must not take the selected model's turn");

  // fix: "Configure openai-codex in Pi profile zai on this node" (Mac, 2026-12-09): a Pi profile member got a model its sign-ins lack.
  const codexTurn = { provider: "openai-codex", modelId: "gpt-5.5", reasoning: "high" };
  const configuredModels: string[] = [];
  const piOnly = { ...session, configure: async (settings: typeof selected) => { configuredModels.push(`${settings.provider}/${settings.modelId}`); } } as typeof session;
  await runAsAccount(actor("fixture-alice"), () => promptOnSubscriptionPool(piOnly, {
    id: pool.id, name: pool.name, harnessId: "pi", fallbackModels: {}, sameProviderOnly: false,
    candidates: [{ profileId: aliceProfile.id, provider: aliceProfile.provider, label: aliceProfile.label, profile: aliceProfile, poolId: pool.id }],
  }, codexTurn, () => codexTurn, { text: "fixture" }, () => {}));
  assert.deepEqual(configuredModels, [`${provider}/model-a`], "a Pi profile member runs a model it is signed in to, not the turn's Codex model");

  let key: string | undefined;
  const runtime = await createSessionModelRuntime(async (id) => id === provider && key ? { type: "api_key", key } : undefined,
    async () => key ? [{ providerId: provider, type: "api_key" }] : []);
  const catalog = await createPiProviderCatalog(runtime, { agentDir, strictResourceIsolation: true, extensionPaths: [] });
  t.after(() => catalog.dispose());
  const ids = async () => (await runtime.getAvailable(provider)).map((model) => model.id);
  assert.deepEqual(await ids(), []);
  key = "model-a";
  assert.deepEqual(await ids(), ["model-a"]);
  key = "unavailable";
  assert.deepEqual(await ids(), [], "a failed catalog refresh must not reveal another profile's models");
  key = "model-b";
  assert.deepEqual(await ids(), ["model-b"]);
});
