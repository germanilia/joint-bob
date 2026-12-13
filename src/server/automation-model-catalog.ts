import os from "node:os";
import { getHarnessRuntime, listHarnesses } from "../harnesses.js";
import { antigravityModelsFromOptions, probeAntigravity } from "../harnesses/antigravity/models.js";
import { claudeSubscriptionModels } from "../harnesses/claude/models.js";
import { kiroSubscriptionModels } from "../harnesses/kiro/models.js";
import { prepareAntigravityProfile } from "../antigravity-profiles/native.js";
import { piAutomationProfileModels } from "../pi-service.js";
import { withClaudeProviderProfile } from "../provider-profiles/execution.js";
import { profileLoginState } from "../provider-profiles/service.js";
import type { ProviderProfile } from "../provider-profiles/store.js";
import { isRetiredModel } from "../retired-models.js";
import type { HarnessId } from "../types.js";

function automationProfileHarness(provider: ProviderProfile["provider"]): HarnessId {
  return provider === "openai-codex" ? "pi" : provider;
}

export async function profileModels(profile: ProviderProfile) {
  switch (profile.provider) {
    case "pi": case "openai-codex": return piAutomationProfileModels(profile);
    case "codex": return (await import("../harnesses/codex/runtime.js")).codexModels(false, profile);
    case "kiro": return kiroSubscriptionModels(profile);
    case "claude": return (await profileLoginState(profile)).signedIn ? withClaudeProviderProfile(profile, claudeSubscriptionModels) : [];
    case "antigravity": {
      if (!(await profileLoginState(profile)).signedIn) return [];
      const home = await prepareAntigravityProfile(profile);
      return antigravityModelsFromOptions(await probeAntigravity(os.tmpdir(), process.env, home));
    }
  }
}

/** Each profile lists its own models, not the union of the machine's sign-ins. */
export async function automationProfileCatalogues(profiles: ProviderProfile[], cwd = process.cwd(), automatic = false) {
  const ids = new Set(profiles.map(profile => automationProfileHarness(profile.provider)));
  const installed = listHarnesses().filter(harness => harness.runtime && ids.has(harness.id));
  const ready = await Promise.all(installed.map(async harness => ({ harness, problems: await (await getHarnessRuntime(harness.id)).readiness(cwd) })));
  const harnesses = new Map(ready.filter(entry => !entry.problems.length).map(({ harness }) => [harness.id, harness]));
  return (await Promise.all(profiles.map(async profile => {
    const harness = harnesses.get(automationProfileHarness(profile.provider));
    if (!harness) return null;
    const models = await profileModels(profile).catch((error: unknown) => {
      console.warn(`Automation profile catalogue unavailable for ${profile.provider}`, error instanceof Error ? error.name : "unknown error");
      return [];
    });
    return {
      profileId: profile.id,
      harness: { id: harness.id, label: harness.label },
      models: automatic ? models : models.filter(model => !isRetiredModel(model.provider, model.id)),
    };
  }))).filter(entry => entry !== null);
}
