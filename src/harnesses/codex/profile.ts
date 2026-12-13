import { chmod, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { currentRuntime, grantProjectFolder } from "../../account-runtime.js";
import { resolveDataDirectory } from "../../data-directory.js";
import type { ProviderProfile } from "../../provider-profiles/store.js";

function profileRoot(profile: ProviderProfile) {
  if (profile.provider !== "codex") throw new Error("Expected a native Codex profile");
  const runtime = currentRuntime();
  if (runtime.name && runtime.key !== profile.owner) throw new Error("Codex profiles must run in their owner's account");
  return path.join(resolveDataDirectory(), "provider-profile-auth", profile.id);
}

export async function prepareCodexProfile(profile: ProviderProfile) {
  const root = profileRoot(profile);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  await grantProjectFolder(currentRuntime(), root);
  return path.join(root, "codex-home");
}

export async function codexProfileLoginState(profile: ProviderProfile) {
  const { codexModels } = await import("./runtime.js");
  const signedIn = (await codexModels(false, profile)).length > 0;
  return { signedIn, message: signedIn ? "OpenAI Codex is signed in on this node" : "Sign in on this node" };
}

export async function logoutCodexProfile(profile: ProviderProfile) {
  await rm(profileRoot(profile), { recursive: true, force: true });
}
