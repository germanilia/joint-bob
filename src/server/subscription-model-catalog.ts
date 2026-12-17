import os from "node:os";
import { isRetiredModel } from "../retired-models.js";
import { getHarness } from "../harnesses.js";
import { claudeSubscriptionModels } from "../harnesses/claude/models.js";
import { kiroSubscriptionModels } from "../harnesses/kiro/models.js";
import { antigravityModelsFromOptions, probeAntigravity } from "../harnesses/antigravity/models.js";
import { prepareAntigravityProfile } from "../antigravity-profiles/native.js";
import { poolProfileContext } from "../provider-profiles/context.js";
import { withClaudeProfile } from "../provider-profiles/execution.js";
import { profileLoginState, projectProviderProfile } from "../provider-profiles/service.js";
import { detectHarnessSubscription } from "../subscription-detection.js";

/** Query the same sign-in the queued turn will use, without offering signed-out picker placeholders. */
export async function nativeSubscriptionModels(engine: "claude" | "kiro" | "antigravity" | "codex", projectId: string, conversationId: string) {
  const profile = await projectProviderProfile(projectId, conversationId, engine, engine);
  if (engine === "codex") {
    const { codexModels } = await import("../harnesses/codex/runtime.js");
    return (await codexModels(false, profile)).filter(model => !isRetiredModel(model.provider, model.id)).map(model => ({ ...model, billing: "subscription" as const }));
  }
  if (engine === "kiro") {
    const billing = profile?.kiro && "apiKey" in profile.kiro || !profile && process.env.KIRO_API_KEY ? "api" as const : "subscription" as const;
    return (await kiroSubscriptionModels(profile)).map(model => ({ ...model, billing }));
  }
  if (engine === "antigravity") {
    const home = profile ? await prepareAntigravityProfile(profile) : undefined;
    return antigravityModelsFromOptions(await probeAntigravity(os.tmpdir(), process.env, home)).map(model => ({ ...model, billing: "subscription" as const }));
  }
  // The cluster pool broker checks the grant and sign-in on the credential host.
  if (!poolProfileContext()?.clusterId) {
    const signedIn = profile ? (await profileLoginState(profile)).signedIn
      : (await detectHarnessSubscription(getHarness(engine))).status === "detected";
    if (!signedIn) return [];
  }
  return (await withClaudeProfile(projectId, conversationId, claudeSubscriptionModels)).map(model => ({ ...model, billing: "subscription" as const }));
}
