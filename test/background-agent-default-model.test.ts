import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { runAsAccount } from "../src/account-context.js";
import { refreshHarnessReadiness } from "../src/background-agent.js";
import { getClusterNode } from "../src/cluster.js";
import { getHarnessRuntime } from "../src/harnesses.js";
import { openAIAuthPath } from "../src/provider-profiles/service.js";
import { createProviderProfile } from "../src/provider-profiles/store.js";
import { backgroundAgentNow, getSettings, updateSettings } from "../src/settings.js";

// Bob answered nothing on a Mac where Pi's OpenAI sign-in was removed and its Z.ai one stayed: Pi counted as signed in, so
// automatic kept it at its default from OpenAI, and each question ended with "Model not found: openai-codex/gpt-6-astra".
test("automatic passes over an agent that is signed in but cannot run its default model", async (context) => {
  await getClusterNode();
  const account = { accountId: "background-agent-owner", username: "fixture", role: "member" as const, isRemoteLogin: false, homeNodeId: null };
  const profile = createProviderProfile(account.accountId, { label: "Z.ai only", provider: "pi" });
  await mkdir(path.dirname(openAIAuthPath(profile)), { recursive: true, mode: 0o700 });
  await writeFile(openAIAuthPath(profile), JSON.stringify({ zai: { type: "api_key", key: "fixture-zai" } }), { mode: 0o600 });
  for (const id of ["claude", "kiro", "antigravity", "codex"] as const) {
    const runtime = await getHarnessRuntime(id);
    context.mock.method(runtime, "readiness", async () => id === "claude" ? [] : ["not installed"]);
    context.mock.method(runtime, "signInProblems", async () => []);
  }
  const pi = await getHarnessRuntime("pi");
  context.mock.method(pi, "readiness", async () => []);

  await runAsAccount(account, async () => {
    assert.deepEqual(await pi.signInProblems(), [], "Pi is signed in, through Z.ai");
    assert.equal(getSettings().conversationDefaults.pi.provider, "openai-codex", "its default model is OpenAI's");
    assert.deepEqual(await refreshHarnessReadiness(), ["claude"]);
    assert.equal(backgroundAgentNow().harnessId, "claude", "the next agent that can run its default model");

    updateSettings({ conversationDefaults: { ...getSettings().conversationDefaults, pi: { provider: "zai", modelId: "glm-5.4", thinkingLevel: "high" } } });
    assert.deepEqual(await refreshHarnessReadiness(), ["pi", "claude"]);
    assert.equal(backgroundAgentNow().harnessId, "pi", "Pi comes first again once its default is a model it can run");
  });
});
