// Connects AI-DLC's webhook automations to GitHub and GitLab: creates the webhook that calls an automation's
// address, and removes it again. It only ever touches webhooks it created itself (`RegisteredHook`).
import { isIP } from "node:net";
import { connectPoints, setManagedHooks, sourceAccount, type automationChanges, type AidlcAutomationCommands, type AidlcProjectBindings, type FailedJob, type ReconcileAidlcResult, type RegisteredHook } from "../aidlc/automations.js";
import { sharesCode, SOURCE_IDS, sourceProvider, type SourceId } from "../aidlc/connectors.js";
import type { AidlcAutomationSlot, AidlcConfig } from "../aidlc/schema.js";
import { projectOrigin } from "../agentcore/git.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { githubAccountsForProject, gitlabApiAccount, listSecretAccounts } from "../secrets.js";
import type { ProjectRecord } from "../types.js";
import { webhookPermission, type Permission, type ProviderAccess } from "./aidlc-permissions.js";
import { urlBases } from "./routes/webhooks.js";

export interface PlaceResult { place: string; connected: boolean; problem: string | null }
export interface ConnectionResult {
  slotKey: string;
  places: PlaceResult[];
  /** Given only while a place is left for the person to connect: the secret part cannot be read again. */
  address: string | null;
}

interface HookTarget { provider: "github" | "gitlab"; repository: string; accountId: string; events: string[]; places: string[] }

/** `owner/repository` (or `group/sub/project`) of a Git address, without the path a GitLab server itself sits under. */
export function repositoryOf(remote: string, server: string | null = null): string {
  const repository = remote.replace(/^[a-z+]+:\/\/[^/]+\//i, "").replace(/^[^/:]+:/, "").replace(/\.git\/?$/, "").replace(/^\/+|\/+$/g, "");
  // Only a web address carries that path; an SSH one does not.
  const under = server && /^https?:\/\//i.test(remote) ? new URL(server).pathname.replace(/^\/+|\/+$/g, "") : "";
  return under && repository.startsWith(`${under}/`) ? repository.slice(under.length + 1) : repository;
}

/** The server a GitLab account signs in to. Null when the account does not name a usable one; the check says why. */
export function gitlabServer(accountId: string | null): string | null {
  if (!accountId) return null;
  try { return gitlabApiAccount(accountId).url; }
  catch { return null; }
}

/** Where the project's remote is: at GitLab when its host is gitlab.com or a saved account's server, else at GitHub. */
export async function suggestedCodeHost(project: ProjectRecord): Promise<"github" | "gitlab"> {
  const remote = await projectOrigin(project.path).catch(() => null);
  if (!remote) return "github";
  const { hostname } = new URL(remote);
  const servers = (await listSecretAccounts()).filter((account) => account.provider === "gitlab").flatMap((account) => gitlabServer(account.id) ?? []);
  return ["https://gitlab.com", ...servers].some((server) => new URL(server).hostname === hostname) ? "gitlab" : "github";
}

/** A GitLab that is not gitlab.com may share a network with this machine, so a private address can reach it. */
function isOwnServer(target: Pick<HookTarget, "provider" | "accountId">): boolean {
  const server = target.provider === "gitlab" ? gitlabServer(target.accountId) : null;
  return server !== null && new URL(server).hostname !== "gitlab.com";
}

const NO_PUBLIC_ADDRESS = "This machine has no public address. Join a relay in Settings, or let this automation start on a schedule";

interface Bases {
  /** Reachable from the internet: a relay's address, or this machine's own when it is a public name. */
  anywhere: string | null;
  /** This machine's own address, which may be reachable only on its network. */
  network: string | null;
}

async function reachableBases(): Promise<Bases> {
  const bases = await urlBases();
  const relay = bases.find((base) => base.id !== "direct");
  const direct = bases.find((base) => base.id === "direct");
  const host = direct ? new URL(direct.base).hostname : "";
  const isPublic = host.includes(".") && !isIP(host.replace(/^\[|\]$/g, "")) && !/\.(ts\.net|local|lan|internal|home)$/i.test(host);
  return { anywhere: relay?.base ?? (isPublic ? direct!.base : null), network: direct?.base ?? null };
}

/** The address a provider is given to call. */
function baseFor(bases: Bases, target: HookTarget): string | null {
  return bases.anywhere ?? (isOwnServer(target) ? bases.network : null);
}

function providerAccess(target: Pick<HookTarget, "provider" | "accountId" | "repository">, project: ProjectRecord): ProviderAccess {
  const { provider, repository, accountId } = target;
  if (provider === "github") {
    const [account] = githubAccountsForProject(project.id, undefined, accountId);
    return { provider, repository, url: `https://api.github.com/repos/${repository.split("/").map(encodeURIComponent).join("/")}`, headers: { Authorization: `Bearer ${account.token}`, Accept: "application/vnd.github+json" } };
  }
  const account = gitlabApiAccount(accountId);
  return { provider, repository, url: `${account.url}/api/v4/projects/${encodeURIComponent(repository)}`, headers: { "PRIVATE-TOKEN": account.token } };
}

async function call(target: Pick<HookTarget, "provider" | "accountId" | "repository">, project: ProjectRecord, method: "POST" | "DELETE", id?: number, body?: object): Promise<number> {
  const github = target.provider === "github";
  const { url, headers } = providerAccess(target, project);
  const response = await fetch(id === undefined ? `${url}/hooks` : `${url}/hooks/${id}`, {
    method, redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { ...headers, "Content-Type": "application/json", "User-Agent": "joint-bob" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (method === "DELETE" && response.status === 404) return 0;
  if ([401, 403, 404].includes(response.status)) {
    throw new Error(`This account may not manage webhooks of ${target.repository}. It needs ${github ? "admin access to the repository, and a classic token with repo or a fine-grained token with Webhooks: write" : "the api scope and the Maintainer role"}.`);
  }
  if (!response.ok) {
    const local = response.status === 422 && isOwnServer(target) ? ". If it refuses the address, a GitLab administrator must allow webhooks to the local network (Admin → Settings → Network → Outbound requests)" : "";
    throw new Error(`${github ? "GitHub" : "GitLab"} answered ${response.status} for ${target.repository}: ${(await response.text()).slice(0, 200)}${local}`);
  }
  return method === "DELETE" ? 0 : (await response.json() as { id: number }).id;
}

function hookBody(target: HookTarget, address: string): object {
  if (target.provider === "github") return { name: "web", active: true, events: target.events, config: { url: address, content_type: "json", insecure_ssl: "0" } };
  return { url: address, push_events: false, enable_ssl_verification: true, ...Object.fromEntries(target.events.map((event) => [event, true])) };
}

/** The address of a source as the project names it: its own, or the code's when it shares that. */
async function sourceAddress(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, source: SourceId): Promise<string | null> {
  if (source !== "code") {
    const { location } = config.connections[source];
    if (location) return location;
    if (!sharesCode(config.connections, source)) return null;
  }
  return bindings.repoSlug ?? await projectOrigin(project.path).catch(() => null);
}

interface Location { place: string; events: string[]; source: SourceId | null; provider: string; repository: string | null; accountId: string | null; supported: boolean }

/** Where each place of a job is: its tool, repository and account, and whether Joint Bob can create a webhook there. */
async function locations(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<Location[]> {
  return Promise.all(connectPoints(project, config, bindings, slotKey).map(async (point) => {
    const { source } = point;
    if (source === null) return { ...point, provider: "any", repository: null, accountId: null, supported: false };
    const provider = sourceProvider(config.connections, source);
    const supported = point.events.length > 0 && (provider === "github" || provider === "gitlab");
    const accountId = sourceAccount(config, bindings, source);
    const address = supported ? await sourceAddress(project, config, bindings, source) : null;
    return { ...point, provider, accountId, supported, repository: address && repositoryOf(address, provider === "gitlab" ? gitlabServer(accountId) : null) };
  }));
}

/** What an address has to be given to. While this stays the same the address stays, also one the person added by hand. */
export async function connectionNeeds(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<string> {
  // A source nothing was chosen for reads "by hand", as it did before it could be chosen, so those addresses stay.
  const chosen = ({ source }: Location) => source !== null && source !== "code" && !["code", "any"].includes(config.connections[source].provider);
  return (await locations(project, config, bindings, slotKey))
    .map((item) => item.supported ? `${item.provider}:${item.repository ?? ""}:${item.events.join("+")}` : chosen(item) ? `${item.source}:${item.provider}` : "by hand")
    .join(" ");
}

/** The webhooks one automation needs, one per repository, and the places Joint Bob cannot connect with the reason. */
async function hookTargets(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<{ targets: HookTarget[]; manual: PlaceResult[] }> {
  const targets: HookTarget[] = [];
  const manual: PlaceResult[] = [];
  for (const { place, events, provider, repository, accountId, supported } of await locations(project, config, bindings, slotKey)) {
    if (!supported) { manual.push({ place, connected: false, problem: null }); continue; }
    if (!accountId || !repository) {
      manual.push({ place, connected: false, problem: accountId ? "Fill in the repository in Tools & accounts" : "To have this done for you, choose the account in Tools & accounts" });
      continue;
    }
    // Two GitLab servers can each have a project of the same name.
    const server = (id: string) => provider === "gitlab" ? gitlabServer(id) : null;
    const known = targets.find((target) => target.provider === provider && target.repository === repository && server(target.accountId) === server(accountId));
    if (known) { known.events.push(...events); known.places.push(place); }
    else targets.push({ provider: provider as HookTarget["provider"], repository, accountId, events: [...events], places: [place] });
  }
  return { targets, manual };
}

/** Creates the webhooks that call this automation's new address. A place that cannot be connected is left to the person, with the address. */
export async function connectAutomation(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, automation: { slotKey: AidlcAutomationSlot; webhookId: string }, secret: string, create: boolean): Promise<ConnectionResult> {
  const { targets, manual } = await hookTargets(project, config, bindings, automation.slotKey);
  const [db, bases] = await Promise.all([clusterV2Database(), reachableBases()]);
  const places = [...manual];
  const hooks: RegisteredHook[] = [];
  for (const target of targets) {
    const base = baseFor(bases, target);
    let problem: string | null = null;
    if (create && !base) problem = NO_PUBLIC_ADDRESS;
    else if (create) {
      try {
        const id = await call(target, project, "POST", undefined, hookBody(target, `${base}/${secret}`));
        hooks.push({ provider: target.provider, repository: target.repository, id, accountId: target.accountId });
        setManagedHooks(db, automation.webhookId, hooks, "");
      } catch (error) { problem = error instanceof Error ? error.message : String(error); }
    }
    places.push(...target.places.map((place) => ({ place, connected: create && !problem, problem })));
  }
  setManagedHooks(db, automation.webhookId, hooks, await connectionNeeds(project, config, bindings, automation.slotKey));
  const fallback = bases.anywhere ?? (await urlBases())[0]?.base ?? null;
  return { slotKey: automation.slotKey, places, address: places.some((place) => !place.connected) && fallback ? `${fallback}/${secret}` : null };
}

/** After a save: connects each automation with a new address, and gives a new one when it has to listen somewhere else. */
export async function connectSavedAutomations(
  project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, saved: ReconcileAidlcResult, create: boolean,
  commands: { disconnect: AidlcAutomationCommands["disconnect"]; regenerate(id: string): Promise<string> },
): Promise<{ connections: ConnectionResult[]; failed: FailedJob[] }> {
  const db = await clusterV2Database();
  const connections: ConnectionResult[] = [];
  const failed: FailedJob[] = [];
  for (const { slotKey, webhookId, webhook, hooks, connected } of saved.automations) {
    if (webhook.trigger !== "webhook") continue;
    try {
      let secret = saved.secrets.get(webhookId);
      if (!secret) {
        const needs = await connectionNeeds(project, config, bindings, slotKey as AidlcAutomationSlot);
        // From before this was recorded: the person added the address by hand, so it stays.
        if (connected === null) setManagedHooks(db, webhookId, hooks, needs);
        if (connected === null || connected === needs) continue;
        await commands.disconnect(hooks);
        setManagedHooks(db, webhookId, [], "");
        secret = await commands.regenerate(webhookId);
      }
      connections.push(await connectAutomation(project, config, bindings, { slotKey: slotKey as AidlcAutomationSlot, webhookId }, secret, create));
    } catch (error) { failed.push({ slotKey, error: error instanceof Error ? error.message : String(error) }); }
  }
  return { connections, failed };
}

/** Whether the target's account may create its webhook. An account that cannot sign in at all may not. */
async function checkTarget(target: HookTarget, project: ProjectRecord): Promise<Permission> {
  try { return await webhookPermission(providerAccess(target, project)); }
  catch (error) { return { allowed: false, reason: error instanceof Error ? error.message : String(error) }; }
}

/** Why a webhook for this automation cannot be created, known before anything changes. Null when nothing stands in the way. */
export async function whyNotConnectable(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<string | null> {
  const { targets, manual } = await hookTargets(project, config, bindings, slotKey);
  if (!targets.length) return manual.find((place) => place.problem)?.problem ?? "Joint Bob cannot create a webhook for this tool";
  const bases = await reachableBases();
  for (const target of targets) {
    if (!baseFor(bases, target)) return NO_PUBLIC_ADDRESS;
    const { allowed, reason } = await checkTarget(target, project);
    if (allowed === false) return `${target.repository}: ${reason}`;
  }
  return null;
}

export interface PlannedHook {
  slotKey: AidlcAutomationSlot; repository: string; places: string[]; events: string[]; accountId: string; permission: Permission;
  /** The GitLab server it is created on, when it is one of the person's own. */
  server: string | null;
  /** The origin the provider will call, and whether only its own network can reach it. */
  calls: string; privately: boolean;
}
export interface WebhookPlan {
  create: PlannedHook[];
  /** Places the person adds the address to, with why Joint Bob does not. */
  manual: Array<{ slotKey: AidlcAutomationSlot; place: string; problem: string | null }>;
  remove: Array<{ slotKey: string; repository: string }>;
  keep: Array<{ slotKey: string; repository: string }>;
}

/** The webhooks a save would create, remove and leave, with each new one's right checked. Nothing is changed. */
export async function planWebhooks(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, changes: ReturnType<typeof automationChanges>, connect: boolean): Promise<WebhookPlan> {
  const plan: WebhookPlan = { create: [], manual: [], remove: [], keep: [] };
  for (const { slotKey, old } of changes.remove) plan.remove.push(...old.hooks.map((hook) => ({ slotKey, repository: hook.repository })));
  const bases = await reachableBases();
  const checked = new Map<string, Promise<Permission>>();
  const permission = (target: HookTarget) => {
    const key = `${target.provider}:${target.repository}:${target.accountId}`;
    if (!checked.has(key)) checked.set(key, checkTarget(target, project));
    return checked.get(key)!;
  };
  for (const { spec, old, existing, input } of changes.save) {
    const { slotKey } = spec;
    const listens = input.trigger === "webhook";
    // The same test the save makes: a new address comes with a new automation, a return to webhooks, or a new place to listen.
    const newAddress = listens && (!existing || existing.trigger !== "webhook" || old!.connected !== null && old!.connected !== await connectionNeeds(project, config, bindings, slotKey));
    const hooks = old?.hooks ?? [];
    if (!listens || newAddress) plan.remove.push(...hooks.map((hook) => ({ slotKey, repository: hook.repository })));
    else plan.keep.push(...hooks.map((hook) => ({ slotKey, repository: hook.repository })));
    if (!newAddress) continue;
    const { targets, manual } = await hookTargets(project, config, bindings, slotKey);
    plan.manual.push(...manual.map(({ place, problem }) => ({ slotKey, place, problem })));
    for (const target of targets) {
      const base = baseFor(bases, target);
      if (!connect || !base) {
        const problem = !connect ? "You chose to add webhooks yourself" : NO_PUBLIC_ADDRESS;
        plan.manual.push(...target.places.map((place) => ({ slotKey, place, problem })));
      } else plan.create.push({
        slotKey, repository: target.repository, places: target.places, events: target.events, accountId: target.accountId, permission: await permission(target),
        server: isOwnServer(target) ? gitlabServer(target.accountId) : null, calls: new URL(base).origin, privately: base !== bases.anywhere,
      });
    }
  }
  return plan;
}

/** Where a chosen GitLab account and the project's own address disagree, or the account cannot be used at all. */
export async function serverProblems(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings): Promise<string[]> {
  const chosen: Array<[string | null, string | null]> = [];
  for (const source of SOURCE_IDS) {
    // One that shares the code's place and account is covered by the code itself.
    const own = source === "code" || !sharesCode(config.connections, source) || config.connections[source].location || bindings[`${source}AccountId`];
    if (own && sourceProvider(config.connections, source) === "gitlab") chosen.push([sourceAccount(config, bindings, source), await sourceAddress(project, config, bindings, source)]);
  }
  const problems: string[] = [];
  for (const [accountId, address] of chosen) {
    if (!accountId) continue;
    let server: URL;
    try { server = new URL(gitlabApiAccount(accountId).url); }
    catch (error) { problems.push(error instanceof Error ? error.message : String(error)); continue; }
    // A bare `group/project` names no server, so it cannot disagree.
    const named = address && /^https?:\/\//i.test(address) ? URL.parse(address) : null;
    if (named && named.hostname !== server.hostname) problems.push(`${named.origin}${named.pathname} is on another server: the GitLab account chosen for it signs in to ${server.origin}. Choose an account for that server`);
  }
  return [...new Set(problems)];
}

/** Removes webhooks Joint Bob created. Returns what the person has to remove by hand. */
export async function removeHooks(project: ProjectRecord, hooks: RegisteredHook[]): Promise<string[]> {
  const left: string[] = [];
  for (const hook of hooks) {
    try { await call(hook, project, "DELETE", hook.id); }
    catch (error) { left.push(`Remove webhook ${hook.id} of ${hook.repository} yourself: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return left;
}
