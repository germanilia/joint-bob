import os from "node:os";
import { getHarness, listHarnessModels } from "../harnesses.js";
import { claudeSubscriptionModels } from "../harnesses/claude/models.js";
import { kiroSubscriptionModels } from "../harnesses/kiro/models.js";
import { antigravityModelsFromOptions, probeAntigravity } from "../harnesses/antigravity/models.js";
import { prepareAntigravityProfile } from "../antigravity-profiles/native.js";
import { withClaudeProfile } from "../provider-profiles/execution.js";
import { profileLoginState, projectProviderProfile } from "../provider-profiles/service.js";
import { detectHarnessSubscription } from "../subscription-detection.js";

/** Query the same sign-in the queued turn will use, without offering signed-out picker placeholders. */
export async function nativeSubscriptionModels(engine: "codex" | "claude" | "kiro" | "antigravity", projectId: string, conversationId: string) {
  if (engine === "codex") {
    return (await listHarnessModels(engine)).map(model => ({ ...model, billing: "subscription" as const }));
  }
  const profile = await projectProviderProfile(projectId, conversationId, engine, engine);
  if (engine === "kiro") {
    const billing = profile?.kiro && "apiKey" in profile.kiro || !profile && process.env.KIRO_API_KEY ? "api" as const : "subscription" as const;
    return (await kiroSubscriptionModels(profile)).map(model => ({ ...model, billing }));
  }
  if (engine === "antigravity") {
    const home = profile ? await prepareAntigravityProfile(profile) : undefined;
    return antigravityModelsFromOptions(await probeAntigravity(os.tmpdir(), process.env, home)).map(model => ({ ...model, billing: "subscription" as const }));
  }
  const signedIn = profile ? (await profileLoginState(profile)).signedIn
    : (await detectHarnessSubscription(getHarness(engine))).status === "detected";
  return signedIn ? (await withClaudeProfile(projectId, conversationId, claudeSubscriptionModels)).map(model => ({ ...model, billing: "subscription" as const })) : [];
}
