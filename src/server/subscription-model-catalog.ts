import os from "node:os";
import { getHarness } from "../harnesses.js";
import { isRetiredModel } from "../retired-models.js";
import { claudeSubscriptionModels } from "../harnesses/claude/models.js";
import { kiroSubscriptionModels } from "../harnesses/kiro/models.js";
import { antigravityModelsFromOptions, probeAntigravity } from "../harnesses/antigravity/models.js";
import { prepareAntigravityProfile } from "../antigravity-profiles/native.js";
import { withClaudeProfile } from "../provider-profiles/execution.js";
import { profileLoginState, projectProviderProfile } from "../provider-profiles/service.js";
import { detectHarnessSubscription } from "../subscription-detection.js";

/** Query the same sign-in the queued turn will use, without offering signed-out picker placeholders. */
export async function nativeSubscriptionModels(engine: "claude" | "kiro" | "antigravity", projectId: string, conversationId: string) {
  const profile = await projectProviderProfile(projectId, conversationId, engine, engine);
  if (engine === "kiro") return (await kiroSubscriptionModels(profile)).filter((model) => !isRetiredModel(model.provider, model.id));
  if (engine === "antigravity") {
    const home = profile ? await prepareAntigravityProfile(profile) : undefined;
    return antigravityModelsFromOptions(await probeAntigravity(os.tmpdir(), process.env, home)).filter((model) => !isRetiredModel(model.provider, model.id));
  }
  const signedIn = profile ? (await profileLoginState(profile)).signedIn
    : (await detectHarnessSubscription(getHarness(engine))).status === "detected";
  return signedIn ? (await withClaudeProfile(projectId, conversationId, claudeSubscriptionModels)).filter((model) => !isRetiredModel(model.provider, model.id)) : [];
}
