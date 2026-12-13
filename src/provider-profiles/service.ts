import { EventEmitter } from "node:events";
import { chmod, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { ModelRuntime, readStoredCredential, getAgentDir } from "../pi-sdk.js";
import { actingAccount, asNode } from "../account-context.js";
import { authorizeClusterPoolUse } from "./pool-authorization.js";
import { automationProfileContext, poolProfileContext, type PoolProfileContext } from "./context.js";
import { resolveDataDirectory } from "../data-directory.js";
import { adminAccountId } from "../ownership.js";
import { getProject } from "../store.js";
import { LEARNING_AGENT_SCOPE } from "../internal-sessions.js";
import { profileLogins } from "./login.js";
import { PoolAttemptFailure } from "./pool-execution.js";
import { claudeOAuthIdentity } from "./claude-identity.js";
import { prepareClaudeProfile, readLegacyClaudeCredential, removeLegacyClaudeCredential } from "./claude.js";
import { withProfileAuthority } from "./broker.js";
import { borrowTwinCredential, MIN_TOKEN_VALIDITY_MS, turnTokenValidityMs, twinLoginHolder, type BorrowedCredential } from "./twin-login.js";
import { relayProxyCredential } from "./relay-proxy.js";
import { accessibleProviderProfile, listProviderProfiles, machineSignInChosen, providerProfile, resolveProviderProfile, localProviderProfile, subscriptionOwner, type ProfileProvider, type ProfileScope, type ProviderProfile } from "./store.js";

export { createSubscriptionPool, deleteSubscriptionPool, getSubscriptionPool, listSubscriptionPools, poolCandidates, resolveSubscriptionChoice, setSubscriptionPoolChoice, updateSubscriptionPool } from "./pools.js";

export type ProfileCredential = NonNullable<ReturnType<typeof readStoredCredential>>;
const runtimes = new Map<string, Promise<ModelRuntime>>();
const catalogs = new Map<string, import("../harnesses/pi/provider-catalog.js").PiProviderCatalog>();
export function openAIAuthPath(profile: ProviderProfile): string {
  return path.join(resolveDataDirectory(), "provider-profile-auth", profile.id, "auth.json");
}
export async function profileModelRuntime(profile: ProviderProfile): Promise<ModelRuntime> {
  let runtime = runtimes.get(profile.id);
  if (!runtime) {
    runtime = (async () => {
      await mkdir(path.dirname(openAIAuthPath(profile)), { recursive: true, mode: 0o700 });
      await chmod(path.dirname(openAIAuthPath(profile)), 0o700);
      const modelRuntime = await ModelRuntime.create({ authPath: openAIAuthPath(profile), modelsPath: null, refreshOnCreate: false });
      if (profile.provider === "pi") {
        const { createPiProviderCatalog } = await import("../harnesses/pi/provider-catalog.js");
        const { agentResourcePaths, piAgentResourcePaths } = await import("../agent-resources.js");
        const { getSettings } = await import("../settings.js");
        const { protectPiProfileRuntime } = await import("./pi-auth.js");
        const catalog = await createPiProviderCatalog(modelRuntime, { agentDir: getAgentDir(), strictResourceIsolation: getSettings().strictResourceIsolation,
          packagesFile: agentResourcePaths().piPackages, extensionPaths: piAgentResourcePaths().extensions });
        catalogs.set(profile.id, catalog);
        await protectPiProfileRuntime(modelRuntime, () => true, { authPath: openAIAuthPath(profile) });
      }
      return modelRuntime;
    })();
    runtimes.set(profile.id, runtime);
    runtime.catch(() => runtimes.delete(profile.id));
  }
  const models = await runtime;
  if (profile.provider === "pi") await catalogs.get(profile.id)!.refreshIfChanged();
  return models;
}

export async function bootstrapPiProfile(projectId: string, conversationId: string | undefined): Promise<ProviderProfile | undefined> {
  const pool = poolProfileContext();
  if (pool) return pool.provider === "pi" ? projectProviderProfile(projectId, conversationId, "", "pi") : undefined;
  if (await mandatoryClusterPool(projectId, "pi")) return undefined;
  const automation = automationProfileContext();
  if (automation?.profileId) {
    const profile = accessibleProviderProfile(automation.accountId, automation.profileId, "automation");
    return profile.provider === "pi" ? profile : undefined;
  }
  const accountId = automation?.accountId ?? actingAccount()?.accountId;
  if (!accountId) return undefined;
  const project = await asNode(() => getProject(projectId));
  if (!project && projectId !== LEARNING_AGENT_SCOPE) throw new Error("Project not found");
  const { resolveSubscriptionChoice } = await import("./pools.js");
  const scope = project ? await projectScope(project.id, project.type!, conversationId, "pi") : { projectId, workspaceId: "" };
  const choice = resolveSubscriptionChoice(accountId, "pi", scope, automation ? "automation" : "interactive");
  return choice?.kind === "profile" ? choice.profile : undefined;
}

/** Whether Pi turns of this conversation run on a subscription pool (chosen for its project, workspace, cluster or by default). */
export async function piTurnsOnPool(projectId: string, conversationId: string | undefined): Promise<boolean> {
  if (poolProfileContext()) return true;
  const project = await asNode(() => getProject(projectId));
  if (!project) return false;
  if (await mandatoryClusterPool(projectId, "pi")) return true;
  const automation = automationProfileContext();
  if (automation?.profileId) return false;
  const accountId = automation?.accountId ?? actingAccount()?.accountId;
  if (!accountId) return false;
  const { resolveSubscriptionChoice } = await import("./pools.js");
  const scope = await projectScope(project.id, project.type!, conversationId, "pi");
  // A pool chosen for Pi itself, or for one of the subscriptions a Pi turn can run on.
  return (["pi", "claude", "openai-codex"] as const).some((provider) => {
    try { return resolveSubscriptionChoice(accountId, provider, scope, automation ? "automation" : "interactive")?.kind === "pool"; }
    catch { return false; }
  });
}

export async function projectProviderProfile(projectId: string, conversationId: string | undefined, provider: string, engine: "claude" | "pi" | "kiro" | "antigravity" | "codex" = "claude", options?: { allowMissingSignIn: boolean }): Promise<ProviderProfile | undefined> {
  const targetProvider = engine === "codex" ? "codex" : provider === "anthropic" ? "claude" : provider;
  const poolProfile = poolProfileContext();
  if (poolProfile) {
    if ((poolProfile.provider === "pi" || poolProfile.provider === "kiro" || poolProfile.provider === "antigravity" || poolProfile.provider === "codex") && poolProfile.clusterId) {
      const { getClusterNode } = await import("../cluster.js");
      if (poolProfile.poolOwnerNodeId !== (await getClusterNode()).id) {
        const { PoolAttemptFailure } = await import("./pool-execution.js");
        const label = poolProfile.provider === "pi" ? "Pi" : poolProfile.provider === "kiro" ? "Kiro" : poolProfile.provider === "codex" ? "Codex" : "Antigravity";
        throw new PoolAttemptFailure("unavailable", false, `${label} profile credentials stay on their configured node; this pool member is unavailable here`);
      }
    }
    if (poolProfile.provider !== targetProvider && !(engine === "pi" && poolProfile.provider === "pi")) throw new Error("Selected pool profile does not match the turn's provider");
    return await authorizedLocalPoolProfile(poolProfile) ?? poolProfile.profile ?? { id: poolProfile.profileId, owner: "", label: poolProfile.label, provider: poolProfile.provider, createdAt: "", shared: false };
  }
  if (await mandatoryClusterPool(projectId, engine)) throw new Error("Selected cluster subscription pool requires pool-aware execution");
  const automation = automationProfileContext();
  const accountId = automation?.accountId ?? actingAccount()?.accountId;
  if (automation?.profileId) {
    const profile = accessibleProviderProfile(automation.accountId, automation.profileId, "automation");
    if (profile.provider !== targetProvider && !(engine === "pi" && profile.provider === "pi")) throw new Error("Selected automation profile does not match the turn's provider");
    return profile;
  }
  if (!accountId) return undefined;
  const project = await asNode(() => getProject(projectId));
  if (!project && projectId !== LEARNING_AGENT_SCOPE) throw new Error("Project not found");
  const owner = project ? subscriptionOwner(accountId, project.id) : accountId;
  const scope = project ? await projectScope(project.id, project.type!, conversationId, engine) : { projectId, workspaceId: "" };
  if (engine === "pi") {
    const selected = resolveProviderProfile(owner, "pi", scope, automation ? "automation" : "interactive");
    if (selected) return selected.profile;
  }
  const subscription = (targetProvider === "codex" && engine === "codex") || targetProvider === "claude" || targetProvider === "openai-codex" || (engine === "kiro" && targetProvider === "kiro") || (engine === "antigravity" && targetProvider === "antigravity");
  // This machine's own sign-in chosen for the provider means no profile at all, Pi profiles included.
  const machine = subscription && machineSignInChosen(owner, targetProvider as ProfileProvider, scope);
  const profile = machine ? undefined : (subscription ? resolveProviderProfile(owner, targetProvider, scope, automation ? "automation" : "interactive")?.profile : undefined)
    ?? (engine === "pi" ? onlyPiProfileHolding(owner, provider) : undefined);
  if (!subscription) return profile;
  if (!profile && owner !== adminAccountId() && !options?.allowMissingSignIn) throw new Error("Select your own subscription profile on this node. No other user's account was used.");
  return profile;
}
function clusterPoolSupportsEngine(assignment: { poolOwnerNodeId?: string; manifest?: { members: Array<{ provider: ProfileProvider }> } | null }, localNodeId: string, engine: "claude" | "pi" | "kiro" | "antigravity" | "codex"): boolean {
  if (!assignment.manifest) return engine === "claude" || engine === "pi";
  return assignment.manifest.members.some((member) => {
    if (engine === "claude") return member.provider === "claude";
    if (engine === "kiro") return member.provider === "kiro" && assignment.poolOwnerNodeId === localNodeId;
    if (engine === "antigravity" || engine === "codex") return member.provider === engine && assignment.poolOwnerNodeId === localNodeId;
    return member.provider === "pi" || member.provider === "claude" || member.provider === "openai-codex";
  });
}
async function mandatoryClusterPool(projectId: string, engine: "claude" | "pi" | "kiro" | "antigravity" | "codex" = "claude"): Promise<boolean> {
  const [{ clusterV2Database }, { getClusterNode }, { resolveClusterSubscriptionPools }] = await Promise.all([import("../cluster-v2-store.js"), import("../cluster.js"), import("./pool-sharing.js")]);
  const local = await getClusterNode();
  return resolveClusterSubscriptionPools(await clusterV2Database(), local.id, projectId)
    .some((assignment) => clusterPoolSupportsEngine(assignment, local.id, engine));
}
/** Where a turn runs, including the clusters its project is shared through for cluster choices. */
async function projectScope(projectId: string, workspaceId: string, conversationId: string | undefined, engine: "claude" | "pi" | "kiro" | "antigravity" | "codex" = "claude"): Promise<ProfileScope> {
  const [{ clusterV2Database }, { getClusterNode }, { projectClusterIds, resolveClusterSubscriptionPools }] = await Promise.all([import("../cluster-v2-store.js"), import("../cluster.js"), import("./pool-sharing.js")]);
  const db = await clusterV2Database(), local = await getClusterNode();
  const remotePoolClusters = engine === "codex" || engine === "antigravity" || engine === "kiro"
    ? new Set(resolveClusterSubscriptionPools(db, local.id, projectId).filter((assignment) => assignment.poolOwnerNodeId !== local.id).map((assignment) => assignment.clusterId))
    : undefined;
  return { projectId, workspaceId, conversationId, clusterIds: projectClusterIds(db, local.id, projectId).filter((id) => !remotePoolClusters?.has(id)) };
}
/** A single Pi profile serves a Pi turn whose provider it holds; it is never guessed for a provider it lacks. */
function onlyPiProfileHolding(owner: string, provider: string): ProviderProfile | undefined {
  const candidates = listProviderProfiles(owner).filter((profile) => profile.provider === "pi");
  return candidates.length === 1 && readStoredCredential(provider, openAIAuthPath(candidates[0])) ? candidates[0] : undefined;
}

export async function persistOpenAIProfileCredential(profile: ProviderProfile, credential: Extract<ProfileCredential, { type: "oauth" }>): Promise<void> {
  await persistProfileCredential(profile, credential);
}
async function persistProfileCredential(profile: ProviderProfile, credential: Extract<ProfileCredential, { type: "oauth" }>): Promise<void> {
  const providerId = profile.provider === "claude" ? "anthropic" : "openai-codex";
  await mkdir(path.dirname(openAIAuthPath(profile)), { recursive: true, mode: 0o700 });
  await chmod(path.dirname(openAIAuthPath(profile)), 0o700);
  const runtime = await ModelRuntime.create({ authPath: openAIAuthPath(profile), modelsPath: null, refreshOnCreate: false });
  const provider = runtime.getProvider(providerId);
  if (!provider?.auth?.oauth) throw new Error("Provider login unavailable");
  runtime.registerNativeProvider({ ...provider, auth: { ...provider.auth, oauth: { ...provider.auth.oauth, login: async () => credential } } });
  try {
    await runtime.login(providerId, "oauth", { signal: new AbortController().signal, notify: () => {}, prompt: async () => { throw new Error("Unexpected provider prompt"); } });
  } catch {
    const stored = readStoredCredential(providerId, openAIAuthPath(profile));
    if (stored?.type !== "oauth" || stored.access !== credential.access || stored.refresh !== credential.refresh) throw new Error("Could not save the profile on this node");
  }
  await chmod(openAIAuthPath(profile), 0o600);
}

// Called only under the authority gate. File existence (including a signed-out
// empty store) is authoritative; never resurrect a legacy refresh credential.
async function migrateClaudeProfile(profile: ProviderProfile): Promise<void> {
  let exists = false;
  try { await stat(openAIAuthPath(profile)); exists = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (!exists) {
    const native = await readLegacyClaudeCredential(profile);
    if (!native) return;
    if (typeof native.accessToken !== "string" || !native.accessToken || typeof native.refreshToken !== "string" || !native.refreshToken || !Number.isFinite(native.expiresAt)) throw new Error("Invalid legacy Claude credential");
    await persistProfileCredential(profile, { type: "oauth", access: native.accessToken, refresh: native.refreshToken, expires: native.expiresAt });
  }
  await chmod(openAIAuthPath(profile), 0o600);
  await removeLegacyClaudeCredential(profile);
}

/** Only the access token crosses into a turn's execution runtime, with the relay proxy's address when the relay keeps the sign-in. */
export async function claudeProfileAccess(profile: ProviderProfile): Promise<{ accessToken: string; baseUrl?: string }> {
  if (profile.provider !== "claude") throw new Error("Expected Claude profile");
  const credential = await profileAccessCredential(profile);
  return { accessToken: credential.access, ...(typeof credential.proxyBaseUrl === "string" ? { baseUrl: credential.proxyBaseUrl } : {}) };
}

/** The provider refused a profile's stored sign-in: only signing in again helps. */
export class ProfileSignInRejected extends Error {}

/** Whether a turn failed because the provider refused the profile's sign-in. The person signs in again; it is not a fault. */
export function profileSignInRejected(error: unknown): boolean {
  let cause = error;
  while (cause instanceof PoolAttemptFailure) cause = cause.cause;
  return cause instanceof ProfileSignInRejected;
}

type ClaudeReadiness = "ready" | "reauthenticate" | "unverified";
const claudeReadiness = new EventEmitter();
const claudeReadinessMessages: Record<ClaudeReadiness, string> = {
  ready: "This node has a Claude token ready for the next turn.",
  reauthenticate: "Claude rejected the saved sign-in. Sign in again on this node.",
  unverified: "Could not verify this Claude sign-in. Check status again before signing out.",
};
export function onClaudeReadiness(listener: (profile: ProviderProfile, status: { readiness: ClaudeReadiness; message: string }) => void): void {
  claudeReadiness.on("changed", listener);
}

function claudeRefreshRejected(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/\binvalid_grant\b/i.test(cause.message)) return true;
  }
  return false;
}

// Fixed labels for why a sign-in could not be refreshed. Error texts can quote the provider's
// answer, so they are only matched here and never logged.
const credentialFailureCategories: Array<[RegExp, string]> = [
  [/\bfetch failed\b|\bECONN[A-Z]*\b|\bETIMEDOUT\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bUND_ERR_[A-Z_]+\b/, "network"],
  [/expires too soon|No usable token after refresh/, "token-too-short"],
  [/Profile authority busy/, "authority-busy"],
  [/Profile authority unavailable/, "authority-unavailable"],
  [/Invalid legacy Claude credential/, "legacy-credential-invalid"],
  [/Credential store modify failed/, "store-write"],
  [/Credential store read failed/, "store-read"],
];
function credentialFailureCategory(error: unknown): string {
  const messages: string[] = [];
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.name === "AbortError" || cause.name === "TimeoutError") return "network";
    const status = /\bstatus=(\d{3})\b/.exec(cause.message);
    if (status) return `http-${status[1]}`;
    messages.push(cause.message);
  }
  for (const [pattern, category] of credentialFailureCategories) {
    if (messages.some(message => pattern.test(message))) return category;
  }
  return "unknown";
}

/**
 * This node's own sign-in, refreshed under its lock to last as long as a turn needs (see
 * turnTokenValidityMs), or undefined when the user never signed in here (or signed out).
 * Twins borrow from this.
 */
export async function localProfileCredential(profile: ProviderProfile, announce = true): Promise<ProfileOAuthCredential | undefined> {
  if (profile.provider === "kiro" || profile.provider === "codex" || profile.provider === "antigravity") throw new Error(`${profile.provider === "kiro" ? "Kiro" : profile.provider === "codex" ? "Codex" : "Antigravity"} profiles are standalone; their credentials never leave this node`);
  if (profile.provider === "pi") throw new Error("Pi profile credentials stay on this node; OAuth token borrowing is unavailable");
  const message = `Sign in to ${profile.label} again on this node. No other account was used.`;
  const providerId = profile.provider === "claude" ? "anthropic" : "openai-codex";
  const refresh = async () => {
    if (readStoredCredential(providerId, openAIAuthPath(profile))?.type !== "oauth") return undefined;
    try {
      const auth = await (await profileModelRuntime(profile)).getAuth(providerId, { minOAuthValidityMs: turnTokenValidityMs(profile), env: {} });
      const fresh = readStoredCredential(providerId, openAIAuthPath(profile));
      if (!auth || fresh?.type !== "oauth" || !fresh.access || fresh.expires < Date.now() + MIN_TOKEN_VALIDITY_MS) throw new Error("No usable token after refresh");
      return fresh;
    } catch (error) {
      // The provider's answer may quote the sign-in: only this code is read from it, and none of it is passed on.
      const rejected = claudeRefreshRejected(error);
      if (!rejected) console.warn(`Could not refresh ${profile.label} (${credentialFailureCategory(error)})`);
      if (profile.provider === "openai-codex") throw rejected ? new ProfileSignInRejected(message) : new Error(message);
      throw new PoolAttemptFailure(rejected ? "auth" : "unavailable", false, message, rejected ? { cause: new ProfileSignInRejected(message) } : undefined);
    }
  };
  if (profile.provider === "openai-codex") return refresh();
  const notify = (readiness: ClaudeReadiness) => {
    if (announce) claudeReadiness.emit("changed", profile, { readiness, message: claudeReadinessMessages[readiness] });
  };
  // fix: every Claude turn, summary and status check took the authority lock, even with a token valid for hours; on a
  // busy node the lock was held 96% of the time and waiters gave up after 15 s (Contigos, 2026-12-08). Reading a token
  // that already lasts the turn changes nothing, so it needs no lock; only migration and refresh do.
  const stored = readStoredCredential(providerId, openAIAuthPath(profile));
  if (stored?.type === "oauth" && stored.access && stored.expires >= Date.now() + turnTokenValidityMs(profile)) {
    notify("ready");
    return stored;
  }
  let credential: ProfileOAuthCredential | undefined;
  try {
    credential = await withProfileAuthority(openAIAuthPath(profile), async () => {
      await migrateClaudeProfile(profile);
      return refresh();
    });
  } catch (error) {
    const rejected = error instanceof PoolAttemptFailure && error.reason === "auth";
    notify(rejected ? "reauthenticate" : "unverified");
    if (rejected) throw error;
    if (!(error instanceof PoolAttemptFailure)) console.warn(`Could not prepare ${profile.label} (${credentialFailureCategory(error)})`);
    throw new PoolAttemptFailure("unavailable", false, `Could not verify ${profile.label} on this node. No other account was used.`);
  }
  if (credential) notify("ready");
  return credential;
}
type ProfileOAuthCredential = Extract<ProfileCredential, { type: "oauth" }>;

export async function startProfileLogin(owner: string, id: string) {
  const profile = providerProfile(owner, id);
  if (profile.provider === "kiro") return (await import("../kiro-profiles/native.js")).startKiroProfileLogin(profile);
  if (profile.provider === "codex") return (await import("../harnesses/codex/login.js")).codexLogins.start(owner, profile);
  if (profile.provider === "antigravity") return (await import("../harnesses/antigravity/login.js")).antigravityLogins.start(owner, profile);
  if (profile.provider === "pi") throw new Error("Choose a provider and login method for this Pi profile");
  if (profile.provider === "claude") {
    const current = await profileLoginState(profile);
    if (current.signedIn) throw new Error("Sign out before replacing this Claude profile login");
    if (current.message !== "Sign in on this node") throw new Error(current.message);
  }
  return profileLogins.start(owner, id, profile.provider, async (interaction) => {
    const runtime = await profileModelRuntime(profile);
    const provider = runtime.getProvider(profile.provider === "openai-codex" ? "openai-codex" : "anthropic");
    if (!provider?.auth?.oauth) throw new Error("Provider login unavailable");
    const credential = await provider.auth.oauth.login({ ...interaction, signal: interaction.signal! });
    if (profile.provider === "openai-codex") return credential;
    const identity = await claudeOAuthIdentity(credential.access, interaction.signal!);
    return { ...credential, claudeIdentity: identity };
  }, async (credential) => {
    if (credential.type !== "oauth") throw new Error("Expected subscription login");
    if (profile.provider === "openai-codex") {
      await persistOpenAIProfileCredential(profile, credential);
    } else {
      await withProfileAuthority(openAIAuthPath(profile), async () => {
        await persistProfileCredential(profile, credential);
        await removeLegacyClaudeCredential(profile);
        await prepareClaudeProfile(profile, credential.claudeIdentity as Awaited<ReturnType<typeof claudeOAuthIdentity>>);
      });
    }
  });
}

export async function authorizedLocalPoolProfile(pool: PoolProfileContext): Promise<ProviderProfile | undefined> {
  if (!pool.clusterId) return pool.profile;
  const [{ getClusterNode }, { clusterV2Database }, { clusterPoolGranted, clusterPoolProfileAuthorized }] = await Promise.all([import("../cluster.js"), import("../cluster-v2-store.js"), import("./pool-sharing.js")]);
  const local = await getClusterNode();
  if (pool.poolOwnerNodeId !== local.id) return undefined;
  const own = localProviderProfile(pool.profileId), db = await clusterV2Database();
  if (!own || !clusterPoolGranted(db, own.owner, pool.clusterId, pool.poolId) || !clusterPoolProfileAuthorized(db, pool.clusterId, local.id, local.id, pool.poolId, pool.profileId)) throw new Error("Cluster pool host has not authorized this profile");
  const { getSubscriptionPool } = await import("./pools.js");
  if (!getSubscriptionPool(own.owner, pool.poolId).members.some(member => member.profileId === pool.profileId)) throw new Error("Cluster pool host removed this profile from the pool");
  await authorizeClusterPoolUse(db, local.id, local.id, { clusterId: pool.clusterId, poolId: pool.poolId, profileId: pool.profileId });
  return own;
}

/** The SDK's file lock serializes renewal across sessions and processes. Never use ambient keys. */
export async function profileAccessCredential(profile: ProviderProfile): Promise<ProfileOAuthCredential | BorrowedCredential> {
  const pool = poolProfileContext();
  if (pool?.clusterId) {
    const own = await authorizedLocalPoolProfile(pool);
    if (!own) return relayProxyCredential(profile, pool);
    const credential = await localProfileCredential(own);
    if (!credential) throw new Error("Cluster pool profile is not signed in on its host");
    return credential;
  }
  return await localProfileCredential(profile) ?? borrowTwinCredential(profile);
}

export async function refreshedProfileCredential(profile: ProviderProfile): Promise<ProfileOAuthCredential | BorrowedCredential> {
  if (profile.provider !== "openai-codex") throw new Error("This profile is not an OpenAI profile");
  return profileAccessCredential(profile);
}

/** Where a turn on this node would get the profile's token: here, from a twin, or nowhere. */
export async function profileAvailability(profile: ProviderProfile, verifyClaude = true): Promise<{ signedIn: boolean; twin: string | null; message: string; readiness?: ClaudeReadiness }> {
  let local = await profileLoginState(profile);
  if (profile.provider === "claude" && local.signedIn) {
    if (!verifyClaude) return { ...local, twin: null, readiness: "unverified", message: "A sign-in is saved. Check status to verify it." };
    const readiness = await localProfileCredential(profile, false)
      .then((credential) => credential ? "ready" as const : undefined)
      .catch((error: unknown) => error instanceof PoolAttemptFailure && error.reason === "auth" ? "reauthenticate" as const : "unverified" as const);
    if (readiness) return { signedIn: true, twin: null, readiness, message: claudeReadinessMessages[readiness] };
    local = { signedIn: false, message: "Sign in on this node" };
  }
  if (profile.provider === "pi" || profile.provider === "kiro" || profile.provider === "codex" || profile.provider === "antigravity") return { ...local, twin: null };
  if (local.signedIn || local.message !== "Sign in on this node") return { ...local, twin: null };
  const { holder, unchecked } = await twinLoginHolder(profile);
  if (holder) return { signedIn: false, twin: holder, message: `Uses the sign-in on ${holder}. Turns here stop while it is offline; sign in here too so this machine works on its own.` };
  const note = unchecked.length ? ` ${unchecked.join(", ")} could not be checked.` : "";
  return { signedIn: false, twin: null, message: `Sign in on this node${note}` };
}

export async function profileLoginState(profile: ProviderProfile): Promise<{ signedIn: boolean; message: string }> {
  if (profile.provider === "kiro") return (await import("../kiro-profiles/native.js")).kiroProfileLoginState(profile);
  if (profile.provider === "codex") return (await import("../harnesses/codex/profile.js")).codexProfileLoginState(profile);
  if (profile.provider === "antigravity") return (await import("../antigravity-profiles/native.js")).antigravityProfileLoginState(profile);
  if (profile.provider === "pi") {
    const runtime = await profileModelRuntime(profile);
    const entries = await runtime.listCredentials();
    return { signedIn: entries.length > 0, message: entries.length ? `Configured on this node: ${entries.map((entry) => runtime.getProvider(entry.providerId)?.name ?? entry.providerId).join(", ")}` : "Sign in on this node" };
  }
  if (profile.provider === "openai-codex") {
    const credential = readStoredCredential("openai-codex", openAIAuthPath(profile));
    return { signedIn: credential?.type === "oauth", message: credential?.type === "oauth" ? "Signed in. Tokens refresh automatically on this node." : "Sign in on this node" };
  }
  // A saved sign-in is already migrated: reading it needs no lock (see localProfileCredential).
  if (readStoredCredential("anthropic", openAIAuthPath(profile))?.type === "oauth") return { signedIn: true, message: "Signed in. Tokens refresh automatically on this node." };
  try {
    return await withProfileAuthority(openAIAuthPath(profile), async () => {
      await migrateClaudeProfile(profile);
      const signedIn = readStoredCredential("anthropic", openAIAuthPath(profile))?.type === "oauth";
      return { signedIn, message: signedIn ? "Signed in. Tokens refresh automatically on this node." : "Sign in on this node" };
    });
  } catch { return { signedIn: false, message: "Claude login status unavailable on this node" }; }
}

export async function logoutProfile(profile: ProviderProfile): Promise<void> {
  if (profile.provider === "kiro") return (await import("../kiro-profiles/native.js")).logoutKiroProfile(profile);
  if (profile.provider === "codex") return (await import("../harnesses/codex/profile.js")).logoutCodexProfile(profile);
  if (profile.provider === "antigravity") return (await import("../antigravity-profiles/native.js")).logoutAntigravityProfile(profile);
  if (profile.provider === "claude") {
    await withProfileAuthority(openAIAuthPath(profile), async () => {
      await (await profileModelRuntime(profile)).logout("anthropic");
      // Keep the empty canonical file as a tombstone against legacy reseeding.
      await removeLegacyClaudeCredential(profile);
      await prepareClaudeProfile(profile);
      runtimes.delete(profile.id);
    });
  } else {
    const runtime = await profileModelRuntime(profile);
    const providers = profile.provider === "pi" ? (await runtime.listCredentials()).map((entry) => entry.providerId) : ["openai-codex"];
    for (const provider of providers) await runtime.logout(provider);
    await rm(path.dirname(openAIAuthPath(profile)), { recursive: true, force: true });
    catalogs.get(profile.id)?.dispose();
    catalogs.delete(profile.id);
    runtimes.delete(profile.id);
  }
}
