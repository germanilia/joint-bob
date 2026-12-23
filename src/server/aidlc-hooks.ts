// Connects AI-DLC's webhook automations to GitHub and GitLab: creates the webhook that calls an automation's
// address, and removes it again. It only ever touches webhooks it created itself (`RegisteredHook`).
import { isIP } from "node:net";
import { connectPoints, setManagedHooks, type automationChanges, type AidlcAutomationCommands, type AidlcProjectBindings, type FailedJob, type ReconcileAidlcResult, type RegisteredHook } from "../aidlc/automations.js";
import { taskTracker, tasksShareCodeAccount } from "../aidlc/connectors.js";
import type { AidlcAutomationSlot, AidlcConfig } from "../aidlc/schema.js";
import { projectOrigin } from "../agentcore/git.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { githubAccountsForProject, gitlabApiAccount } from "../secrets.js";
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

/** `owner/repository` (or `group/sub/project`) of a Git address. */
export function repositoryOf(remote: string): string {
  return remote.replace(/^[a-z+]+:\/\/[^/]+\//i, "").replace(/^[^/:]+:/, "").replace(/\.git\/?$/, "").replace(/^\/+|\/+$/g, "");
}

const NO_PUBLIC_ADDRESS = "This machine has no public address. Join a relay in Settings, or let this automation start on a schedule";

/** The address outside senders can reach: a relay's, or this machine's own when it is a public name. */
async function publicBase(): Promise<string | null> {
  const bases = await urlBases();
  const relay = bases.find((base) => base.id !== "direct");
  if (relay) return relay.base;
  const direct = bases.find((base) => base.id === "direct");
  const host = direct ? new URL(direct.base).hostname : "";
  return direct && host.includes(".") && !isIP(host.replace(/^\[|\]$/g, "")) && !/\.(ts\.net|local|lan|internal|home)$/i.test(host) ? direct.base : null;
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
  if (!response.ok) throw new Error(`${github ? "GitHub" : "GitLab"} answered ${response.status} for ${target.repository}`);
  return method === "DELETE" ? 0 : (await response.json() as { id: number }).id;
}

function hookBody(target: HookTarget, address: string): object {
  if (target.provider === "github") return { name: "web", active: true, events: target.events, config: { url: address, content_type: "json", insecure_ssl: "0" } };
  return { url: address, push_events: false, enable_ssl_verification: true, ...Object.fromEntries(target.events.map((event) => [event, true])) };
}

interface Location { place: string; events: string[]; forTasks: boolean; provider: string; repository: string | null; accountId: string | null; supported: boolean }

/** Where each place of a job is: its tool, repository and account, and whether Joint Bob can create a webhook there. */
async function locations(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<Location[]> {
  const { connections } = config;
  const codeRepository = bindings.repoSlug ?? await projectOrigin(project.path).then(repositoryOf, () => null);
  return connectPoints(project, config, bindings, slotKey).map((point) => {
    const forTasks = point === taskTracker(connections).connect;
    const shared = forTasks && tasksShareCodeAccount(connections);
    const provider = forTasks ? connections.tasks.provider : connections.code.provider;
    return {
      ...point, forTasks, provider,
      repository: forTasks ? connections.tasks.location || (shared ? codeRepository : null) : codeRepository,
      accountId: forTasks && !shared ? bindings.tasksAccountId : bindings.implementerAccountId,
      supported: point.events.length > 0 && (provider === "github" || provider === "gitlab"),
    };
  });
}

/** What an address has to be given to. While this stays the same the address stays, also one the person added by hand. */
export async function connectionNeeds(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<string> {
  return (await locations(project, config, bindings, slotKey))
    .map((item) => item.supported ? `${item.provider}:${item.repository ?? ""}:${item.events.join("+")}` : item.forTasks ? `tasks:${item.provider}` : "by hand")
    .join(" ");
}

/** The webhooks one automation needs, one per repository, and the places Joint Bob cannot connect with the reason. */
async function hookTargets(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<{ targets: HookTarget[]; manual: PlaceResult[] }> {
  const targets: HookTarget[] = [];
  const manual: PlaceResult[] = [];
  for (const { place, events, provider, repository, accountId, supported } of await locations(project, config, bindings, slotKey)) {
    if (!supported) { manual.push({ place, connected: false, problem: null }); continue; }
    if (!accountId || !repository) {
      manual.push({ place, connected: false, problem: accountId ? "Fill in the repository in Code & tasks" : "To have this done for you, choose the account in Accounts & notifications" });
      continue;
    }
    const known = targets.find((target) => target.provider === provider && target.repository === repository);
    if (known) { known.events.push(...events); known.places.push(place); }
    else targets.push({ provider: provider as HookTarget["provider"], repository, accountId, events: [...events], places: [place] });
  }
  return { targets, manual };
}

/** Creates the webhooks that call this automation's new address. A place that cannot be connected is left to the person, with the address. */
export async function connectAutomation(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, automation: { slotKey: AidlcAutomationSlot; webhookId: string }, secret: string, create: boolean): Promise<ConnectionResult> {
  const { targets, manual } = await hookTargets(project, config, bindings, automation.slotKey);
  const [db, base] = await Promise.all([clusterV2Database(), publicBase()]);
  const places = [...manual];
  const hooks: RegisteredHook[] = [];
  for (const target of targets) {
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
  const fallback = base ?? (await urlBases())[0]?.base ?? null;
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

/** Why a webhook for this automation cannot be created, known before anything changes. Null when nothing stands in the way. */
export async function whyNotConnectable(project: ProjectRecord, config: AidlcConfig, bindings: AidlcProjectBindings, slotKey: AidlcAutomationSlot): Promise<string | null> {
  const { targets, manual } = await hookTargets(project, config, bindings, slotKey);
  if (!targets.length) return manual.find((place) => place.problem)?.problem ?? "Joint Bob cannot create a webhook for this tool";
  if (!await publicBase()) return NO_PUBLIC_ADDRESS;
  for (const target of targets) {
    const { allowed, reason } = await webhookPermission(providerAccess(target, project));
    if (allowed === false) return `${target.repository}: ${reason}`;
  }
  return null;
}

export interface PlannedHook { slotKey: AidlcAutomationSlot; repository: string; places: string[]; events: string[]; accountId: string; permission: Permission }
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
  const base = await publicBase();
  const checked = new Map<string, Promise<Permission>>();
  const permission = (target: HookTarget) => {
    const key = `${target.provider}:${target.repository}:${target.accountId}`;
    if (!checked.has(key)) checked.set(key, webhookPermission(providerAccess(target, project)));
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
      const problem = !connect ? "You chose to add webhooks yourself" : !base ? NO_PUBLIC_ADDRESS : null;
      if (problem) plan.manual.push(...target.places.map((place) => ({ slotKey, place, problem })));
      else plan.create.push({ slotKey, repository: target.repository, places: target.places, events: target.events, accountId: target.accountId, permission: await permission(target) });
    }
  }
  return plan;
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
