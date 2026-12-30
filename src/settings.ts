import { accessSync, constants as fsConstants, mkdirSync, readdirSync, statSync } from "node:fs";
import { DEFAULT_NODE_RUNS_AT_ONCE } from "./automation-concurrency.js";
import { runtimeHome, usingServiceRuntime } from "./account-runtime.js";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { appendAuditEvent } from "./audit.js";
import { resolveDataDirectory } from "./data-directory.js";
import { CONVERSATION_RETENTION_SCOPE_KEYS, defaultConversationRetentionScope, mergedConversationBackup, storedConversationBackup, type ConversationBackupInput, type ConversationBackupSettings, type ConversationRetentionScope } from "./conversation-retention.js";
import { conversationLabelIconsSchema, conversationLabelsSchema, DEFAULT_CONVERSATION_LABEL_ICONS, DEFAULT_CONVERSATION_LABELS, iconsForLabels, storedConversationLabelIconsSchema } from "./conversation-labels.js";
import { conversationDefaultsSchema, type ConversationDefault } from "./harnesses/defaults.js";
import { listDiscoveredHarnesses } from "./harnesses/registry.js";
import { configuredRuntime, detectExecutable, runtimeOverrides } from "./harnesses/runtime-configuration.js";
import type { HarnessAdapter } from "./harnesses/contract.js";
import type { HarnessId } from "./types.js";
import { decrypt, save, setting, settingsDatabase, value } from "./settings-store.js";
import { untilNextWrite } from "./sqlite-generation.js";
import { knownReadyHarnesses } from "./harness-readiness.js";
import { commandPresetSchema, identifyCommandPresets } from "./saved-commands.js";
import { defaultManagedHome, managedHomePaths } from "./managed-home.js";
import { applyTempDirectory } from "./temp-directory.js";
import { scopedSkillRoots } from "./scoped-skills.js";
import { DEFAULT_SUBPROCESS_MAX_LIFETIME_MINUTES, validSubprocessLifetime } from "../scripts/subprocess-lifetime.mjs";
import { validConversationCpuLimit, validConversationMemoryLimit } from "../scripts/conversation-limits.mjs";
import { actingAccount, type ActingAccount } from "./account-context.js";

export interface RuntimeSettings {
  executable: string;
  configPath: string;
  sessionPath: string;
}

export const RESOURCE_TYPES = ["skills", "prompts", "rules", "plugins"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];
export interface ResourcePaths { skills: string[]; prompts: string[]; rules: string[]; plugins: string[]; }
export interface ScopedResourcePaths { global: ResourcePaths; project: ResourcePaths; }

export const DEFAULT_START_CONVERSATION_PROMPT = "Make sure your latest code is from main.";
export const DEFAULT_END_CONVERSATION_PROMPT = "Make sure all your code is committed and pushed to main. If there is a CI process, monitor it until it passes. If it fails, you need to fix it.";

export interface ConversationCommandsSettings {
  start: { enabled: boolean; prompt: string };
  end: { enabled: boolean; prompt: string };
  presets: { id?: string; name: string; prompt: string }[];
}

export const DEFAULT_CONVERSATION_COMMANDS: ConversationCommandsSettings = {
  start: { enabled: false, prompt: DEFAULT_START_CONVERSATION_PROMPT },
  end: { enabled: false, prompt: DEFAULT_END_CONVERSATION_PROMPT },
  presets: [],
};

export interface RemoteTerminalSettings { twins: boolean; otherNodes: boolean }
/** Whether machines other than this node's twins may start conversations here (Runs on) and run automations here. Twins always may. */
export interface RunnerAccessSettings { conversations: boolean; automations: boolean }

/** The background check that finds conflict copies and file sync errors and fixes them quietly. */
export interface SyncCheckSettings extends ConversationDefault { enabled: boolean; harnessId: string }

export const syncCheckSchema = z.object({
  enabled: z.boolean(),
  harnessId: z.string().trim().min(1).max(100),
  provider: z.string().trim().min(1).max(200),
  modelId: z.string().trim().min(1).max(300),
  thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
}).strict();

/**
 * The agent, model and effort Joint Bob's own background work uses on this node: summaries'
 * fallback, Bob, titles, icons, the sync check and dashboards when they have no choice of
 * their own. An empty harness means automatic. The model and effort may be left empty for
 * the agent's default from Settings → Agents.
 */
export interface BackgroundAgentSettings { harnessId: string; provider: string; modelId: string; thinkingLevel: string }
export const backgroundAgentSchema = z.object({
  harnessId: z.string().trim().max(100),
  provider: z.string().trim().max(200),
  modelId: z.string().trim().max(300),
  thinkingLevel: z.union([z.literal(""), z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])]),
}).strict();
const AUTOMATIC_BACKGROUND_AGENT: BackgroundAgentSettings = { harnessId: "", provider: "", modelId: "", thinkingLevel: "" };

function backgroundAgentSetting(): BackgroundAgentSettings {
  const stored = setting("backgroundAgent");
  const parsed = stored ? backgroundAgentSchema.safeParse(JSON.parse(stored.value)) : undefined;
  return parsed?.success ? parsed.data : AUTOMATIC_BACKGROUND_AGENT;
}

/** The background agent as it runs now, with the model and effort filled in. */
export interface ResolvedBackgroundAgent extends ConversationDefault { harnessId: string; source: "setting" | "automatic" }

/**
 * Automatic picks the first agent, in Settings order (Pi, Claude, Kiro), that is installed and
 * signed in here, at its default model and effort. Until the first sign-in check has
 * answered, or when it found none, it falls back to the first agent that can run here.
 */
function resolveBackgroundAgent(choice: BackgroundAgentSettings, defaults: Record<string, ConversationDefault>): ResolvedBackgroundAgent {
  const runnable = listDiscoveredHarnesses().filter((adapter) => adapter.runtime && defaults[adapter.id]);
  const fill = (harnessId: string, source: ResolvedBackgroundAgent["source"], chosen?: BackgroundAgentSettings): ResolvedBackgroundAgent => {
    const fallback = defaults[harnessId] ?? { provider: "", modelId: "", thinkingLevel: "off" };
    const modelChosen = Boolean(chosen?.modelId);
    return {
      harnessId, source,
      provider: modelChosen ? chosen!.provider : fallback.provider,
      modelId: modelChosen ? chosen!.modelId : fallback.modelId,
      thinkingLevel: (chosen?.thinkingLevel || fallback.thinkingLevel) as ConversationDefault["thinkingLevel"],
    };
  };
  // Keep explicit twin choices visible even when this machine cannot execute them.
  if (choice.harnessId) return fill(choice.harnessId, "setting", choice);
  const known = knownReadyHarnesses();
  // Automatic is Full Auto: routing's pick, not the agent's saved default, which can go stale.
  const pick = known?.automatic;
  if (pick && defaults[pick.harnessId]) return { ...pick, thinkingLevel: pick.thinkingLevel as ConversationDefault["thinkingLevel"], source: "automatic" };
  const ready = known?.ready;
  const harnessId = runnable.find((adapter) => ready?.includes(adapter.id))?.id ?? runnable[0]?.id ?? "pi";
  return fill(harnessId, "automatic");
}

/** On by default, driven by the background agent. */
function defaultSyncCheck(defaults: Record<string, ConversationDefault>, choice: BackgroundAgentSettings): SyncCheckSettings {
  const { source: _source, ...agent } = resolveBackgroundAgent(choice, defaults);
  return { enabled: true, ...agent };
}

/** The saved sync check, or undefined when none is saved or it no longer passes: the default then follows the background agent. */
function storedSyncCheck(): SyncCheckSettings | undefined {
  const stored = setting("syncCheck");
  if (!stored) return undefined;
  const parsed = syncCheckSchema.safeParse(JSON.parse(stored.value));
  return parsed.success ? parsed.data : undefined;
}

function labelIcons(): Record<string, string> {
  const stored = setting("conversationLabelIcons");
  if (!stored) return { ...DEFAULT_CONVERSATION_LABEL_ICONS };
  const parsed = storedConversationLabelIconsSchema.safeParse(JSON.parse(stored.value));
  const icons = { ...DEFAULT_CONVERSATION_LABEL_ICONS, ...(parsed.success ? parsed.data : {}) };
  return iconsForLabels(Object.keys(icons), icons);
}

function assertRunnableHarness(label: string, input: { harnessId: string; provider: string }): void {
  const adapter = listDiscoveredHarnesses().find((candidate) => candidate.id === input.harnessId);
  if (!adapter?.runtime) throw new Error(`${label} harness ${input.harnessId} cannot run agents on this node`);
  if (adapter.configuration?.fixedProvider && input.provider !== adapter.configuration.fixedProvider) throw new Error(`${label} provider must be ${adapter.configuration.fixedProvider}`);
}

export function validateSyncCheck(input: SyncCheckSettings): SyncCheckSettings {
  const parsed = syncCheckSchema.parse(input);
  assertRunnableHarness("Sync check", parsed);
  return parsed;
}

/** The harness, model and effort the dashboard agent uses here: creating, editing and AI refreshes. */
export type DashboardAgentSettings = Omit<SyncCheckSettings, "enabled">;
export const dashboardAgentSchema = syncCheckSchema.omit({ enabled: true });

/** The saved dashboard agent, or undefined when the sync check's default applies. */
function storedDashboardAgent(): DashboardAgentSettings | undefined {
  const stored = setting("dashboards");
  const parsed = stored ? dashboardAgentSchema.safeParse(JSON.parse(stored.value)) : undefined;
  return parsed?.success ? parsed.data : undefined;
}

export function validateBackgroundAgent(input: BackgroundAgentSettings): BackgroundAgentSettings {
  const parsed = backgroundAgentSchema.parse(input);
  if (!parsed.harnessId) return AUTOMATIC_BACKGROUND_AGENT;
  if (parsed.modelId) assertRunnableHarness("Background agent", parsed);
  else if (!listDiscoveredHarnesses().some((adapter) => adapter.id === parsed.harnessId && adapter.runtime)) throw new Error(`Background agent harness ${parsed.harnessId} cannot run agents on this node`);
  return parsed.modelId ? parsed : { ...parsed, provider: "" };
}

/** The agent Joint Bob's background work runs with right now on this node. */
export function backgroundAgentNow(): ResolvedBackgroundAgent {
  const choice = backgroundAgentSetting(), defaults = getSettings().conversationDefaults;
  if (choice.harnessId) {
    const provider = choice.modelId ? choice.provider : defaults[choice.harnessId]?.provider ?? "";
    assertRunnableHarness("Background agent", { harnessId: choice.harnessId, provider });
    if (!defaults[choice.harnessId]) throw new Error(`Background agent harness ${choice.harnessId} has no defaults on this node`);
  }
  return resolveBackgroundAgent(choice, defaults);
}

export function validateDashboardAgent(input: DashboardAgentSettings): DashboardAgentSettings {
  const parsed = dashboardAgentSchema.parse(input);
  assertRunnableHarness("Dashboard agent", parsed);
  return parsed;
}

/** Twins may open a terminal here unless this node says otherwise; any other node may not. */
export function remoteTerminalSettings(): RemoteTerminalSettings {
  return {
    twins: value("remoteTerminal.twins", "true") === "true",
    otherNodes: value("remoteTerminal.otherNodes", "false") === "true",
  };
}

/**
 * Other machines may start conversations and run automations here until this node opts out. The old opt-in
 * "runnerAccess.otherNodes" is not read: the settings page saved it on every change, so its "false" was no one's choice.
 */
export function runnerAccessSettings(): RunnerAccessSettings {
  return {
    conversations: value("runnerAccess.conversations", "true") === "true",
    automations: value("runnerAccess.automations", "true") === "true",
  };
}

/** Most automation runs going at once on this node; 0 means no limit. Runs beyond it wait in line. */
export function maxConcurrentAutomations(): number {
  return Number(value("automations.maxConcurrent", String(DEFAULT_NODE_RUNS_AT_ONCE)));
}

export type TerminalAccessMode = "off" | "admin" | "everyone" | "selected";
export interface TerminalAccessSettings { mode: TerminalAccessMode; accounts: string[]; maxPerUser: number; idleMinutes: number; noticePending: boolean }
export const DEFAULT_TERMINAL_LIMITS = { maxPerUser: 2, idleMinutes: 30 } as const;

/** Off unless the admin turns it on. A node from before this setting also starts off, and
    its admin is told once (`noticePending`). */
export function terminalAccessSettings(): TerminalAccessSettings {
  const mode = value("terminalAccess.mode", "off");
  let accounts: string[] = [];
  try { const parsed: unknown = JSON.parse(value("terminalAccess.accounts", "[]")); if (Array.isArray(parsed)) accounts = parsed.filter((item): item is string => typeof item === "string"); } catch { accounts = []; }
  return {
    mode: (["off", "admin", "everyone", "selected"].includes(mode) ? mode : "off") as TerminalAccessMode,
    accounts,
    maxPerUser: Number(value("terminalAccess.maxPerUser", String(DEFAULT_TERMINAL_LIMITS.maxPerUser))),
    idleMinutes: Number(value("terminalAccess.idleMinutes", String(DEFAULT_TERMINAL_LIMITS.idleMinutes))),
    noticePending: value("terminalAccess.noticeDismissed", "false") !== "true" && !setting("terminalAccess.mode"),
  };
}

export function updateTerminalAccessSettings(input: Partial<Omit<TerminalAccessSettings, "noticePending">> & { dismissNotice?: boolean }, actorId?: string): TerminalAccessSettings {
  const previous = terminalAccessSettings();
  const mode = input.mode ?? previous.mode;
  const accounts = [...new Set(input.accounts ?? previous.accounts)];
  const maxPerUser = input.maxPerUser ?? previous.maxPerUser;
  const idleMinutes = input.idleMinutes ?? previous.idleMinutes;
  if (!["off", "admin", "everyone", "selected"].includes(mode)) throw new Error("Terminal access mode is invalid");
  if (!Number.isInteger(maxPerUser) || maxPerUser < 1 || maxPerUser > 20) throw new Error("Open terminals per user must be from 1 to 20");
  if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 1440) throw new Error("Idle timeout must be from 1 to 1440 minutes");
  const db = settingsDatabase();
  db.exec("BEGIN");
  try {
    if (input.mode !== undefined || input.accounts !== undefined || input.maxPerUser !== undefined || input.idleMinutes !== undefined) {
      save(db, "terminalAccess.mode", mode);
      save(db, "terminalAccess.accounts", JSON.stringify(accounts));
      save(db, "terminalAccess.maxPerUser", String(maxPerUser));
      save(db, "terminalAccess.idleMinutes", String(idleMinutes));
    }
    if (input.dismissNotice) save(db, "terminalAccess.noticeDismissed", "true");
    appendAuditEvent(db, { eventType: "settings.terminal_access.updated", actorType: actorId ? "user" : "system", actorId, entityType: "settings", details: { mode, selected: accounts.length, maxPerUser, idleMinutes } });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return terminalAccessSettings();
}

/** Whether this account may open a terminal on this node. Visitors from other nodes never may. */
export function terminalAllowedFor(account: Pick<ActingAccount, "accountId" | "role" | "isRemoteLogin"> | undefined, settings = terminalAccessSettings()): boolean {
  if (!account || account.isRemoteLogin) return false;
  if (settings.mode === "everyone") return true;
  if (settings.mode === "admin") return account.role === "admin";
  if (settings.mode === "selected") return settings.accounts.includes(account.accountId);
  return false;
}

/** A browser signed in to this node always gets its terminal; a peer node is decided by this node's settings. */
export function remoteTerminalAllowed(settings: RemoteTerminalSettings, peerIsTwin: boolean): boolean {
  return peerIsTwin ? settings.twins : settings.otherNodes;
}

/** A worktrees or temporary files folder that cannot be used: the person's to fix, so a bad request. */
export class MachineFolderSettingError extends Error {}

/**
 * A worktree is found only in the worktrees folder, and its conversations are matched by its path
 * there. Pointing the setting elsewhere while worktrees remain would hide them, so the change waits
 * until every project's worktrees are in the new folder.
 */
function assertWorktreesMoved(from: string, to: string): void {
  if (path.resolve(from) === path.resolve(to)) return;
  const projects = (folder: string): string[] => {
    try { return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name); } catch { return []; }
  };
  const holdsWorktrees = (folder: string): boolean => projects(folder).length > 0;
  const there = new Set(projects(to));
  const left = projects(from).filter((project) => holdsWorktrees(path.join(from, project)) && !there.has(project));
  if (left.length) throw new MachineFolderSettingError(`${left.length} project${left.length === 1 ? " has" : "s have"} worktrees in ${from}. Move them to ${to} first, or they will no longer be listed.`);
  try { mkdirSync(to, { recursive: true }); accessSync(to, fsConstants.W_OK | fsConstants.X_OK); } catch { throw new MachineFolderSettingError("Worktrees folder cannot be created or written to"); }
}

export interface SettingsInput {
  kiroEnabled?: boolean;
  pi?: RuntimeSettings;
  claude?: RuntimeSettings;
  runtimes?: Record<string, RuntimeSettings>;
  /** Absent keeps the configured endpoint and key. */
  /** `worktreesPath` and `tempPath` are this machine's own; empty means under the home folder and the system's temporary folder. */
  projects?: { homePath?: string; worktreesPath?: string; tempPath?: string; rootPath?: string; personalRootPath?: string; workRootPath?: string };
  resources?: ResourcePaths;
  conversationLabels?: string[];
  conversationLabelIcons?: Record<string, string>;
  conversationHistoryDays?: number;
  conversationRetentionDays?: number;
  /** Absent keeps what is saved; a box that is absent keeps its saved value. */
  conversationRetentionScope?: Partial<ConversationRetentionScope>;
  /** Absent keeps what is saved; a part that is absent keeps its saved value. The secret key is saved when given and never returned. */
  conversationBackup?: ConversationBackupInput;
  autoCompactThreshold?: number | null;
  /** Seconds a harness shell command may run before this node stops it; null means no limit. */
  shellCommandTimeoutSeconds?: number | null;
  /** Wall-clock maximum for owned subprocesses, in minutes. */
  subprocessMaxLifetimeMinutes?: number;
  /** CPU cores one conversation's commands may use together on this node; null means no limit. */
  conversationCpuLimitCores?: number | null;
  /** Memory one conversation's commands may use together on this node, in GB; null means no limit. */
  conversationMemoryLimitGb?: number | null;
  /** Describe images and inline text files for the agent instead of sending raw bytes. */
  digestAttachments?: boolean;
  /** Signed in on another node, see your unshared projects there through a live link home. */
  showProjectsOnOtherNodes?: boolean;
  /** Start each new conversation in a Joint Bob worktree of its own. */
  newConversationWorktree?: boolean;
  /** Only load Joint Bob-managed resources; exclude native harness configs and installations. */
  strictResourceIsolation?: boolean;
  autoActivateSharedSkills?: boolean;
  gitPullFileLimit?: number;
  /** How long a worktree command waits for the node before reporting that its outcome is unknown. */
  gitPullTimeoutSeconds?: number;
  syncCheck?: SyncCheckSettings;
  dashboards?: DashboardAgentSettings;
  backgroundAgent?: BackgroundAgentSettings;
  /** Which other nodes may open a terminal on this node through a signed peer socket. */
  remoteTerminal?: RemoteTerminalSettings;
  runnerAccess?: RunnerAccessSettings;
  maxConcurrentAutomations?: number;
  conversationCommands?: ConversationCommandsSettings;
  conversationDefaults?: Record<string, ConversationDefault>;
}

export interface SettingsResponse {
  kiroEnabled: boolean;
  /** @deprecated Use runtimes.pi. */ pi: RuntimeSettings;
  /** @deprecated Use runtimes.claude. */ claude: RuntimeSettings;
  runtimes: Record<string, RuntimeSettings>;
  runtimeOverrides: Record<string, RuntimeSettings>;
  projects: { homePath: string; worktreesPath: string; tempPath: string };
  resources: ResourcePaths;
  conversationLabels: string[];
  conversationLabelIcons: Record<string, string>;
  conversationHistoryDays: number;
  conversationRetentionDays: number;
  conversationRetentionScope: ConversationRetentionScope;
  conversationBackup: ConversationBackupView;
  autoCompactThreshold: number | null;
  shellCommandTimeoutSeconds: number | null;
  subprocessMaxLifetimeMinutes: number;
  conversationCpuLimitCores: number | null;
  conversationMemoryLimitGb: number | null;
  digestAttachments: boolean;
  showProjectsOnOtherNodes: boolean;
  newConversationWorktree: boolean;
  strictResourceIsolation: boolean;
  autoActivateSharedSkills: boolean;
  gitPullFileLimit: number;
  gitPullTimeoutSeconds: number;
  syncCheck: SyncCheckSettings;
  dashboards: DashboardAgentSettings;
  backgroundAgent: BackgroundAgentSettings;
  remoteTerminal: RemoteTerminalSettings;
  runnerAccess: RunnerAccessSettings;
  maxConcurrentAutomations: number;
  conversationCommands: ConversationCommandsSettings;
  conversationDefaults: ReturnType<typeof conversationDefaultsSchema.parse>;
  restartRequired: Record<string, boolean>;
}

const dataDir = resolveDataDirectory();

function loopbackEndpoint(endpoint: string): boolean {
  if (!endpoint) return true;
  try {
    const url = new URL(endpoint);
    return url.protocol === "http:" || url.protocol === "https:"
      ? ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)
      : false;
  } catch {
    return false;
  }
}

type RuntimeAdapter = HarnessAdapter & { configuration: NonNullable<HarnessAdapter["configuration"]> };
function runtimeAdapters(): RuntimeAdapter[] {
  return listDiscoveredHarnesses().filter((adapter): adapter is RuntimeAdapter => Boolean(adapter.configuration));
}
function runtimeRecord(read: (adapter: RuntimeAdapter) => RuntimeSettings): Record<string, RuntimeSettings> {
  return Object.fromEntries(runtimeAdapters().map((adapter) => [adapter.id, read(adapter)]));
}

function resolveRuntimeInput(
  id: string,
  canonical: RuntimeSettings | undefined,
  legacy: RuntimeSettings | undefined,
  previousResolved: RuntimeSettings,
  previousOverride: RuntimeSettings,
): RuntimeSettings {
  if (canonical && legacy && !isDeepStrictEqual(canonical, legacy)) {
    const canonicalChanged = !isDeepStrictEqual(canonical, previousResolved);
    const legacyChanged = !isDeepStrictEqual(legacy, previousResolved);
    if (canonicalChanged && legacyChanged) throw new Error(`Conflicting runtime settings for ${id}`);
    if (legacyChanged) return legacy;
  }
  return canonical ?? legacy ?? previousOverride;
}
export function getRuntimeDefaults(): Record<string, RuntimeSettings> & { pi: RuntimeSettings; claude: RuntimeSettings } {
  return runtimeRecord((adapter) => adapter.configuration.defaults(runtimeHome())) as Record<string, RuntimeSettings> & { pi: RuntimeSettings; claude: RuntimeSettings };
}

export function emptyResourcePaths(): ResourcePaths {
  return { skills: [], prompts: [], rules: [], plugins: [] };
}

/**
 * `unsaved` is set when saved commands could not be given their ids. The defaults returned
 * then stand in for a failed write, not for what is stored, so that answer must not be kept.
 */
function conversationCommands(): { commands: ConversationCommandsSettings; unsaved: boolean } {
  let unsaved = false;
  try {
    const stored = JSON.parse(value("conversationCommands", JSON.stringify(DEFAULT_CONVERSATION_COMMANDS))) as Partial<ConversationCommandsSettings>;
    const command = (name: "start" | "end") => ({
      enabled: stored[name]?.enabled === true,
      prompt: typeof stored[name]?.prompt === "string" && stored[name]!.prompt.trim()
        ? stored[name]!.prompt.trim()
        : DEFAULT_CONVERSATION_COMMANDS[name].prompt,
    });
    const presets = identifyCommandPresets(Array.isArray(stored.presets) ? stored.presets : []);
    if (JSON.stringify(presets) !== JSON.stringify(stored.presets ?? [])) {
      try { save(settingsDatabase(), "conversationCommands", JSON.stringify({ ...stored, presets })); }
      catch (error) { unsaved = true; throw error; }
    }
    return { commands: { start: command("start"), end: command("end"), presets }, unsaved };
  } catch {
    return { commands: structuredClone(DEFAULT_CONVERSATION_COMMANDS), unsaved };
  }
}

function readResourcePaths(prefix: string): ResourcePaths {
  const result = emptyResourcePaths();
  for (const type of RESOURCE_TYPES) {
    const stored = setting(`${prefix}${type}`);
    if (!stored) continue;
    const parsed: unknown = JSON.parse(stored.value);
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error(`Stored ${type} resource paths are invalid`);
    result[type] = parsed;
  }
  return normalizeResourcePaths(result);
}

function normalizeResourcePaths(input: ResourcePaths): ResourcePaths {
  const result = emptyResourcePaths();
  for (const type of RESOURCE_TYPES) {
    if (!Array.isArray(input[type]) || input[type].length > 20) throw new Error(`${type} resource paths must contain at most 20 entries`);
    for (const entry of input[type]) {
      if (typeof entry !== "string" || entry.length > 1000 || !path.isAbsolute(entry)) throw new Error("Resource paths must be absolute and at most 1000 characters");
      const resolved = path.resolve(entry);
      if (!result[type].includes(resolved)) result[type].push(resolved);
    }
  }
  return result;
}

export function getProjectResourcePaths(projectId: string): ResourcePaths {
  return readResourcePaths(`projects.${projectId}.resources.`);
}

/** Skills shared to this project's workspace or to this conversation load with the project's own. */
export function getScopedResourcePaths(projectId?: string, conversationId?: string, harness?: HarnessId): ScopedResourcePaths & { skillScope: { projectId?: string; conversationId?: string } } {
  const project = projectId ? getProjectResourcePaths(projectId) : emptyResourcePaths();
  const scoped = scopedSkillRoots(projectId, conversationId, harness);
  return { global: getSettings().resources, project: scoped.length ? { ...project, skills: [...project.skills, ...scoped] } : project, skillScope: { projectId, conversationId } };
}

export function getSettings(): SettingsResponse {
  const node = nodeSettings();
  const account = personalAccount();
  return account ? { ...node, ...personalOverlay(node, account) } : node;
}

/** Settings each person keeps for themselves. The admin's are the node's, so a node with
    one user behaves as before; members and visitors keep their own copy. */
export const PERSONAL_SETTING_KEYS = ["conversationLabels", "conversationHistoryDays", "autoCompactThreshold", "digestAttachments", "showProjectsOnOtherNodes", "conversationCommands", "conversationDefaults"] as const;
export type PersonalSettings = Pick<SettingsResponse, (typeof PERSONAL_SETTING_KEYS)[number]>;

const personalSchemas = {
  conversationLabels: conversationLabelsSchema,
  conversationHistoryDays: z.number().int().min(1).max(3650),
  autoCompactThreshold: z.number().int().min(1).max(100).nullable(),
  digestAttachments: z.boolean(),
  showProjectsOnOtherNodes: z.boolean(),
  conversationCommands: z.object({ start: z.object({ enabled: z.boolean(), prompt: z.string().trim().min(1).max(10_000) }).strict(), end: z.object({ enabled: z.boolean(), prompt: z.string().trim().min(1).max(10_000) }).strict(), presets: z.array(commandPresetSchema).max(50).refine((items) => new Set(items.flatMap((p) => p.id ? [p.id] : [])).size === items.filter((p) => p.id).length, "Duplicate command IDs").optional() }).strict(),
  conversationDefaults: conversationDefaultsSchema,
} satisfies Record<(typeof PERSONAL_SETTING_KEYS)[number], z.ZodTypeAny>;

function ensureAccountSettingsSchema(db: ReturnType<typeof settingsDatabase>): void {
  db.exec("CREATE TABLE IF NOT EXISTS account_settings (account_id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL)");
}

function personalAccount(account: ActingAccount | undefined = actingAccount()): string | undefined {
  if (!account || (account.role === "admin" && !account.isRemoteLogin)) return undefined;
  return account.accountId;
}

function storedPersonal(accountId: string): Record<string, unknown> {
  const db = settingsDatabase();
  ensureAccountSettingsSchema(db);
  const row = db.prepare("SELECT payload FROM account_settings WHERE account_id = ?").get(accountId) as { payload: string } | undefined;
  try { return row ? JSON.parse(row.payload) as Record<string, unknown> : {}; } catch { return {}; }
}

/** What one person saved for themselves and still passes its check, and their commands. Whatever is absent here is the node's value. */
type OwnPersonalSettings = Partial<PersonalSettings> & Pick<PersonalSettings, "conversationCommands">;

function readOwnPersonalSettings(accountId: string): OwnPersonalSettings {
  const stored = storedPersonal(accountId);
  const own: Record<string, unknown> = {};
  for (const key of PERSONAL_SETTING_KEYS) {
    if (!(key in stored)) continue;
    const parsed = personalSchemas[key].safeParse(stored[key]);
    if (parsed.success) own[key] = parsed.data;
  }
  // Missing personal commands must not expose another account's presets.
  const commands = (own.conversationCommands as ConversationCommandsSettings | undefined) ?? structuredClone(DEFAULT_CONVERSATION_COMMANDS);
  const presets = identifyCommandPresets(commands.presets ?? []);
  own.conversationCommands = { ...commands, presets };
  if (JSON.stringify(presets) !== JSON.stringify(commands.presets ?? [])) {
    const db = settingsDatabase();
    db.prepare("UPDATE account_settings SET payload=? WHERE account_id=?").run(JSON.stringify({ ...stored, conversationCommands: own.conversationCommands }), accountId);
  }
  return own as OwnPersonalSettings;
}

/** A person's own values are kept like the node's (see `storedSettings`), one answer per account. */
function personalOverlay(node: SettingsResponse, accountId: string): PersonalSettings {
  const own = untilNextWrite(settingsDatabase(), `settings.personal:${accountId}`, () => readOwnPersonalSettings(accountId));
  const result = Object.fromEntries(PERSONAL_SETTING_KEYS.map((key) => [key, node[key]])) as unknown as PersonalSettings;
  return Object.assign(result, ownCopy(own));
}

export function personalSettings(account: ActingAccount | undefined = actingAccount()): PersonalSettings {
  const settings = account ? (personalAccount(account) ? { ...nodeSettings(), ...personalOverlay(nodeSettings(), account.accountId) } : nodeSettings()) : nodeSettings();
  return Object.fromEntries(PERSONAL_SETTING_KEYS.map((key) => [key, settings[key]])) as unknown as PersonalSettings;
}

/** Saves the acting person's own settings. The admin's are the node's settings. */
export function updatePersonalSettings(input: Partial<PersonalSettings>, account: ActingAccount | undefined = actingAccount(), actorId?: string): PersonalSettings {
  const changes: Record<string, unknown> = {};
  for (const key of PERSONAL_SETTING_KEYS) if (input[key] !== undefined) changes[key] = personalSchemas[key].parse(input[key]);
  const db = settingsDatabase();
  ensureAccountSettingsSchema(db);
  const target = personalAccount(account);
  if (changes.conversationCommands) {
    const commands = changes.conversationCommands as ConversationCommandsSettings;
    changes.conversationCommands = { ...commands, presets: identifyCommandPresets(commands.presets ?? [], personalSettings(account).conversationCommands.presets) };
  }
  db.exec("BEGIN");
  try {
    if (target) {
      const merged = { ...storedPersonal(target), ...changes };
      db.prepare("INSERT INTO account_settings (account_id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at")
        .run(target, JSON.stringify(merged), new Date().toISOString());
    } else {
      if ("conversationLabels" in changes) save(db, "conversationLabels", JSON.stringify(changes.conversationLabels));
      if ("conversationHistoryDays" in changes) save(db, "conversationHistoryDays", String(changes.conversationHistoryDays));
      if ("autoCompactThreshold" in changes) save(db, "autoCompactThreshold", changes.autoCompactThreshold === null ? "disabled" : String(changes.autoCompactThreshold));
      if ("digestAttachments" in changes) save(db, "digestAttachments", String(changes.digestAttachments));
      if ("showProjectsOnOtherNodes" in changes) save(db, "showProjectsOnOtherNodes", String(changes.showProjectsOnOtherNodes));
      if ("conversationCommands" in changes) save(db, "conversationCommands", JSON.stringify(changes.conversationCommands));
      if ("conversationDefaults" in changes) save(db, "conversationDefaults", JSON.stringify(changes.conversationDefaults));
    }
    appendAuditEvent(db, { eventType: "settings.personal.updated", actorType: actorId ? "user" : "system", actorId, entityType: "settings", details: { fields: Object.keys(changes).join(",") } });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return personalSettings(account);
}

/** A new member starts from a copy of the node's current values, and is independent of them after. */
export function seedPersonalSettings(accountId: string): void {
  const db = settingsDatabase();
  ensureAccountSettingsSchema(db);
  const node = nodeSettings();
  const payload = Object.fromEntries(PERSONAL_SETTING_KEYS.map((key) => [key, node[key]]));
  // Personal prompts are not defaults for a newly created account.
  payload.conversationCommands = structuredClone(DEFAULT_CONVERSATION_COMMANDS);
  db.prepare("INSERT OR IGNORE INTO account_settings (account_id, payload, updated_at) VALUES (?, ?, ?)").run(accountId, JSON.stringify(payload), new Date().toISOString());
}

/** Replaces a visitor's settings here with the ones their home node sent; values this
    node can't read keep its defaults. */
export function replacePersonalSettings(accountId: string, input: Record<string, unknown>): void {
  const payload: Record<string, unknown> = {};
  for (const key of PERSONAL_SETTING_KEYS) {
    const parsed = personalSchemas[key].safeParse(input[key]);
    if (parsed.success) payload[key] = parsed.data;
  }
  const db = settingsDatabase();
  ensureAccountSettingsSchema(db);
  db.prepare("INSERT INTO account_settings (account_id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at")
    .run(accountId, JSON.stringify(payload), new Date().toISOString());
}

export function deletePersonalSettings(accountId: string): void {
  const db = settingsDatabase();
  ensureAccountSettingsSchema(db);
  db.prepare("DELETE FROM account_settings WHERE account_id = ?").run(accountId);
}

/**
 * What the database says about the node's settings, read and checked.
 *
 * `getSettings()` is asked on hot paths (where a transcript folder is, whether isolation is
 * on, how many days a list goes back), often once per listed conversation. Each call ran
 * some sixty queries and seven parses to build the whole answer: 0.2 ms, 3% of a busy Mac's
 * time. What the database alone decides is now read once and kept until the next write to
 * the database, by this connection or any other (sqlite-generation.ts). The database is
 * written many times a second, so an answer lives for tens of milliseconds. That is enough:
 * the calls come a dozen at a time, and all but the first of them find the answer kept.
 *
 * Nothing else is kept. Who is asking, the running account's home and whether it is the
 * service's, the harness defaults (they look at PATH and the data directory), which agents
 * are signed in and the default home folder are all read again on every call.
 */
interface StoredSettings {
  conversationDefaults: SettingsResponse["conversationDefaults"];
  runtimeOverrides: Record<string, RuntimeSettings>;
  kiroEnabled: boolean;
  /** Absent when no home folder is saved: the default depends on the account's home. */
  homePath: string | undefined;
  /** Empty when worktrees live under the home folder. */
  worktreesPath: string;
  /** Empty when temporary files use the system's folder. */
  tempPath: string;
  resources: ResourcePaths;
  conversationLabels: string[];
  conversationLabelIcons: Record<string, string>;
  conversationHistoryDays: number;
  conversationRetentionDays: number;
  conversationRetentionScope: ConversationRetentionScope;
  conversationBackup: ConversationBackupView;
  autoCompactThreshold: number | null;
  shellCommandTimeoutSeconds: number | null;
  subprocessMaxLifetimeMinutes: number;
  conversationCpuLimitCores: number | null;
  conversationMemoryLimitGb: number | null;
  digestAttachments: boolean;
  showProjectsOnOtherNodes: boolean;
  newConversationWorktree: boolean;
  strictResourceIsolation: boolean;
  autoActivateSharedSkills: boolean;
  gitPullFileLimit: number;
  gitPullTimeoutSeconds: number;
  /** Absent when none is saved: the default follows the background agent and which agents are signed in. */
  syncCheck: SyncCheckSettings | undefined;
  dashboards: DashboardAgentSettings | undefined;
  backgroundAgent: BackgroundAgentSettings;
  remoteTerminal: RemoteTerminalSettings;
  runnerAccess: RunnerAccessSettings;
  maxConcurrentAutomations: number;
  conversationCommands: ConversationCommandsSettings;
}

/** The backup setting as a settings page gets it: whether a secret key is saved (never the key), and the folder used when none is named. */
export type ConversationBackupView = ConversationBackupSettings & { hasSecretAccessKey: boolean; defaultFolder: string };

const BACKUP_SECRET_KEY = "conversationBackup.s3SecretAccessKey";

function storedBackup(): ConversationBackupView {
  let saved: unknown;
  try { saved = JSON.parse(value("conversationBackup", "{}")); } catch { saved = undefined; }
  return { ...storedConversationBackup(saved), hasSecretAccessKey: setting(BACKUP_SECRET_KEY) !== undefined, defaultFolder: path.join(resolveDataDirectory(), "conversation-backups") };
}

/** The secret key saved for backups to S3, for the code that uploads them. Undefined when none is saved or it cannot be read. */
export function conversationBackupSecretAccessKey(): string | undefined {
  const found = setting(BACKUP_SECRET_KEY);
  if (!found) return undefined;
  try { return found.isSecret ? decrypt(found.value) : found.value; } catch { return undefined; }
}

/** What the owner lets the retention sweep delete. Nothing saved, or a box an older release did not know, reads as off. */
function storedRetentionScope(): ConversationRetentionScope {
  const scope = defaultConversationRetentionScope();
  let saved: unknown;
  try { saved = JSON.parse(value("conversationRetentionScope", "{}")); } catch { return scope; }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return scope;
  for (const key of CONVERSATION_RETENTION_SCOPE_KEYS) scope[key] = (saved as Record<string, unknown>)[key] === true;
  return scope;
}

/** A stored setting as `value` gives it, or undefined when there is none. */
function storedValue(keyName: string): string | undefined {
  const found = setting(keyName);
  if (!found) return undefined;
  return found.isSecret ? decrypt(found.value) : found.value;
}

function readStoredSettings(): { settings: StoredSettings; unsaved: boolean } {
  const runtimeOverridesById = runtimeRecord((adapter) => runtimeOverrides(adapter.id));
  const defaults = Object.fromEntries(listDiscoveredHarnesses().map((adapter) => [adapter.id, adapter.defaults]));
  const conversationDefaults = conversationDefaultsSchema.parse(JSON.parse(value("conversationDefaults", JSON.stringify(defaults))));
  const settings: Omit<StoredSettings, "conversationCommands"> = {
    conversationDefaults,
    runtimeOverrides: runtimeOverridesById,
    kiroEnabled: value("kiro.enabled", "true") === "true",
    homePath: storedValue("projects.homePath"),
    worktreesPath: storedValue("projects.worktreesPath") ?? "",
    tempPath: storedValue("projects.tempPath") ?? "",
    resources: readResourcePaths("resources."),
    conversationLabels: conversationLabelsSchema.parse(JSON.parse(value("conversationLabels", JSON.stringify(DEFAULT_CONVERSATION_LABELS)))),
    conversationLabelIcons: labelIcons(),
    conversationHistoryDays: Number(value("conversationHistoryDays", "30")),
    conversationRetentionDays: Number(value("conversationRetentionDays", "40")),
    conversationRetentionScope: storedRetentionScope(),
    conversationBackup: storedBackup(),
    autoCompactThreshold: value("autoCompactThreshold", "70") === "disabled" ? null : Number(value("autoCompactThreshold", "70")),
    shellCommandTimeoutSeconds: value("shellCommandTimeoutSeconds", "unlimited") === "unlimited" ? null : Number(value("shellCommandTimeoutSeconds", "unlimited")),
    subprocessMaxLifetimeMinutes: Number(value("subprocessMaxLifetimeMinutes", String(DEFAULT_SUBPROCESS_MAX_LIFETIME_MINUTES))),
    conversationCpuLimitCores: value("conversationCpuLimitCores", "unlimited") === "unlimited" ? null : Number(value("conversationCpuLimitCores", "unlimited")),
    conversationMemoryLimitGb: value("conversationMemoryLimitGb", "unlimited") === "unlimited" ? null : Number(value("conversationMemoryLimitGb", "unlimited")),
    digestAttachments: value("digestAttachments", "false") === "true",
    showProjectsOnOtherNodes: value("showProjectsOnOtherNodes", "true") === "true",
    newConversationWorktree: value("newConversationWorktree", "true") === "true",
    strictResourceIsolation: value("strictResourceIsolation", "true") === "true",
    autoActivateSharedSkills: value("autoActivateSharedSkills", "true") === "true",
    gitPullFileLimit: Number(value("gitPullFileLimit", "1000")),
    gitPullTimeoutSeconds: Number(value("gitPullTimeoutSeconds", "360")),
    syncCheck: storedSyncCheck(),
    dashboards: storedDashboardAgent(),
    backgroundAgent: backgroundAgentSetting(),
    remoteTerminal: remoteTerminalSettings(),
    runnerAccess: runnerAccessSettings(),
    maxConcurrentAutomations: maxConcurrentAutomations(),
  };
  const { commands, unsaved } = conversationCommands();
  return { settings: { ...settings, conversationCommands: commands }, unsaved };
}

/** Carries an answer past `untilNextWrite` without it being kept. */
class Unkept { constructor(readonly settings: StoredSettings) {} }

function storedSettings(): StoredSettings {
  try {
    return untilNextWrite(settingsDatabase(), "settings.stored", () => {
      const { settings, unsaved } = readStoredSettings();
      // Its commands are the defaults only because a write failed. The next call must try that write again.
      if (unsaved) throw new Unkept(settings);
      return settings;
    });
  } catch (error) {
    if (error instanceof Unkept) return error.settings;
    throw error;
  }
}

/**
 * A copy the caller owns. Callers hand settings on (to responses, to harness arguments, back
 * into `updateSettings`) and always got an object of their own, so what is kept is never
 * given out. Settings are plain data: objects, arrays, strings, numbers, booleans and null.
 */
function ownCopy<T>(data: T): T {
  if (Array.isArray(data)) return data.map(ownCopy) as T;
  if (data !== null && typeof data === "object") {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(data)) copy[key] = ownCopy((data as Record<string, unknown>)[key]);
    return copy as T;
  }
  return data;
}

/** The node's own settings, without anyone's personal values. */
export function nodeSettings(): SettingsResponse {
  const adapters = runtimeAdapters();
  const runtimeDefaults = adapters.map((adapter) => adapter.configuration.defaults(runtimeHome()));
  const fallbackHome = defaultManagedHome();
  const stored = ownCopy(storedSettings());
  // The node's folder overrides apply to the service's own runtime as they are. A person's runtime
  // goes through configuredRuntime, which ignores them and keeps the folders inside that person's home.
  const service = usingServiceRuntime();
  const runtimes = Object.fromEntries(adapters.map((adapter, index) => {
    const overrides = stored.runtimeOverrides[adapter.id], defaults = runtimeDefaults[index];
    return [adapter.id, service
      ? { executable: overrides.executable || defaults.executable, configPath: overrides.configPath || defaults.configPath, sessionPath: overrides.sessionPath || defaults.sessionPath }
      : configuredRuntime(adapter.id, defaults)];
  }));
  const { conversationDefaults } = stored;
  const dashboardFallback = (): DashboardAgentSettings => {
    const { enabled: _enabled, ...fallback } = defaultSyncCheck(conversationDefaults, stored.backgroundAgent);
    return fallback;
  };
  return {
    conversationDefaults,
    ...runtimes,
    runtimes,
    runtimeOverrides: stored.runtimeOverrides,
    kiroEnabled: stored.kiroEnabled,
    projects: { homePath: stored.homePath ?? fallbackHome, worktreesPath: stored.worktreesPath, tempPath: stored.tempPath },
    resources: stored.resources,
    conversationLabels: stored.conversationLabels,
    conversationLabelIcons: stored.conversationLabelIcons,
    conversationHistoryDays: stored.conversationHistoryDays,
    conversationRetentionDays: stored.conversationRetentionDays,
    conversationRetentionScope: stored.conversationRetentionScope,
    conversationBackup: stored.conversationBackup,
    autoCompactThreshold: stored.autoCompactThreshold,
    shellCommandTimeoutSeconds: stored.shellCommandTimeoutSeconds,
    subprocessMaxLifetimeMinutes: stored.subprocessMaxLifetimeMinutes,
    conversationCpuLimitCores: stored.conversationCpuLimitCores,
    conversationMemoryLimitGb: stored.conversationMemoryLimitGb,
    digestAttachments: stored.digestAttachments,
    showProjectsOnOtherNodes: stored.showProjectsOnOtherNodes,
    newConversationWorktree: stored.newConversationWorktree,
    strictResourceIsolation: stored.strictResourceIsolation,
    autoActivateSharedSkills: stored.autoActivateSharedSkills,
    gitPullFileLimit: stored.gitPullFileLimit,
    gitPullTimeoutSeconds: stored.gitPullTimeoutSeconds,
    syncCheck: stored.syncCheck ?? defaultSyncCheck(conversationDefaults, stored.backgroundAgent),
    dashboards: stored.dashboards ?? dashboardFallback(),
    backgroundAgent: stored.backgroundAgent,
    remoteTerminal: stored.remoteTerminal,
    runnerAccess: stored.runnerAccess,
    maxConcurrentAutomations: stored.maxConcurrentAutomations,
    conversationCommands: stored.conversationCommands,
    restartRequired: Object.fromEntries(adapters.map((adapter) => [adapter.id, false])),
  } as SettingsResponse;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function isTemporaryPath(candidate: string): boolean {
  const roots = [os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp", "/private/tmp"])];
  return roots.some((root) => isInside(root, candidate));
}

function validateRuntimePath(label: string, field: "config" | "session", input: string, defaultPath: string): void {
  if (!input) return;
  if (!path.isAbsolute(input)) throw new Error(`${label} ${field} path must be blank or absolute`);
  const resolved = path.resolve(input);
  if (resolved !== path.resolve(defaultPath) && isTemporaryPath(resolved) && !isTemporaryPath(dataDir)) throw new Error(`${label} ${field} path must not be under the OS temporary directory`);
  if (/^\/(Users|home)\/[^/]+(?:\/|$)/.test(resolved) && !isInside(os.homedir(), resolved)) throw new Error(`${label} ${field} path must be under the current home directory`);
}

function validateRuntimeSettings(adapter: RuntimeAdapter, settings: RuntimeSettings): void {
  const defaults = adapter.configuration.defaults(runtimeHome());
  validateRuntimePath(adapter.label, "config", settings.configPath, defaults.configPath);
  validateRuntimePath(adapter.label, "session", settings.sessionPath, defaults.sessionPath);
  if (settings.executable && (settings.executable.includes("/") || settings.executable.includes("\\")) && !path.isAbsolute(settings.executable)) throw new Error(`${adapter.label} executable must be a command name or absolute path`);
}

function validateSessionRoots(runtimes: Record<string, RuntimeSettings>): void {
  const entries = runtimeAdapters().map((adapter) => [adapter, runtimes[adapter.id]] as const);
  for (let left = 0; left < entries.length; left += 1) for (let right = left + 1; right < entries.length; right += 1) {
    const [leftAdapter, leftRuntime] = entries[left];
    const [rightAdapter, rightRuntime] = entries[right];
    if (leftRuntime.sessionPath && rightRuntime.sessionPath && (isInside(leftRuntime.sessionPath, rightRuntime.sessionPath) || isInside(rightRuntime.sessionPath, leftRuntime.sessionPath))) throw new Error(`${leftAdapter.label} and ${rightAdapter.label} session paths must not overlap`);
  }
}

export interface RuntimeReadiness { executable: RuntimeFieldReadiness; configPath: RuntimeFieldReadiness; sessionPath: RuntimeFieldReadiness; }
export interface RuntimeFieldReadiness { ok: boolean; message: string; }

function unavailable(error: unknown): boolean { return ["EACCES", "ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""); }

function checkDirectory(value: string, writable: boolean): RuntimeFieldReadiness {
  if (!value) return { ok: true, message: "Blank (uses node default)" };
  try {
    if (!statSync(value).isDirectory()) return { ok: false, message: "Path is not a directory" };
    accessSync(value, fsConstants.R_OK | (writable ? fsConstants.W_OK : 0));
    return { ok: true, message: "Ready" };
  } catch (error) {
    if (unavailable(error)) return { ok: false, message: "Directory is unavailable" };
    throw error;
  }
}

function checkExecutable(value: string): RuntimeFieldReadiness {
  if (!value) return { ok: true, message: "Blank (uses node default)" };
  const executable = path.isAbsolute(value) ? value : detectExecutable(value);
  try { accessSync(executable, fsConstants.X_OK); return { ok: true, message: "Ready" }; } catch (error) {
    if (unavailable(error)) return { ok: false, message: "Executable is unavailable" };
    throw error;
  }
}

function checkRuntime(settings: RuntimeSettings): RuntimeReadiness {
  return { executable: checkExecutable(settings.executable), configPath: checkDirectory(settings.configPath, false), sessionPath: checkDirectory(settings.sessionPath, true) };
}

export function checkRuntimeSettings(input: Record<string, RuntimeSettings>): Record<string, RuntimeReadiness> & { pi: RuntimeReadiness; claude: RuntimeReadiness } {
  const configuredIds = new Set(runtimeAdapters().map((adapter) => adapter.id));
  for (const id of Object.keys(input)) if (!configuredIds.has(id)) throw new Error(`Unknown runtime: ${id}`);
  return Object.fromEntries(Object.entries(input).map(([id, settings]) => [id, checkRuntime(settings)])) as Record<string, RuntimeReadiness> & { pi: RuntimeReadiness; claude: RuntimeReadiness };
}

export function updateSettings(input: SettingsInput, actorId?: string): SettingsResponse {
  const previous = getSettings();
  const kiroEnabled = input.kiroEnabled === undefined ? previous.kiroEnabled : z.boolean().parse(input.kiroEnabled);
  const suppliedRuntimes = runtimeRecord((adapter) => resolveRuntimeInput(
    adapter.id,
    input.runtimes?.[adapter.id],
    (input as unknown as Record<string, RuntimeSettings | undefined>)[adapter.id],
    previous.runtimes[adapter.id],
    previous.runtimeOverrides[adapter.id],
  ));
  for (const adapter of runtimeAdapters()) validateRuntimeSettings(adapter, suppliedRuntimes[adapter.id]);
  validateSessionRoots(suppliedRuntimes);
  const db = settingsDatabase();
  const homePath = input.projects?.homePath ?? previous.projects.homePath;
  const worktreesPath = (input.projects?.worktreesPath ?? previous.projects.worktreesPath).trim();
  const tempPath = (input.projects?.tempPath ?? previous.projects.tempPath).trim();
  const resources = input.resources ? normalizeResourcePaths(input.resources) : previous.resources;
  const conversationLabels = conversationLabelsSchema.parse(input.conversationLabels ?? previous.conversationLabels);
  const conversationLabelIcons = iconsForLabels(conversationLabels, conversationLabelIconsSchema.parse(input.conversationLabelIcons ?? previous.conversationLabelIcons));
  // Only labels the caller could edit can have deliberately cleared icons. Built-ins
  // added to an older label list must still pick up their defaults on read.
  const editableLabels = input.conversationLabelIcons === undefined ? previous.conversationLabels : input.conversationLabels ?? previous.conversationLabels;
  const clearedIcons = Object.fromEntries(editableLabels.map((label) => [label.trim(), ""]));
  const conversationHistoryDays = input.conversationHistoryDays ?? previous.conversationHistoryDays;
  const conversationRetentionDays = input.conversationRetentionDays ?? previous.conversationRetentionDays;
  if (!Number.isInteger(conversationRetentionDays) || conversationRetentionDays < 1 || conversationRetentionDays > 3650) throw new Error("Conversation retention must be between 1 and 3650 days");
  const conversationRetentionScope = { ...previous.conversationRetentionScope };
  for (const [key, ticked] of Object.entries(input.conversationRetentionScope ?? {})) {
    if (!(CONVERSATION_RETENTION_SCOPE_KEYS as readonly string[]).includes(key) || typeof ticked !== "boolean") throw new Error("Conversation retention scope has an unknown or invalid box");
    conversationRetentionScope[key as keyof ConversationRetentionScope] = ticked;
  }
  const backupSecret = input.conversationBackup?.s3?.secretAccessKey || undefined;
  const { hasSecretAccessKey: hadBackupSecret, defaultFolder: _defaultFolder, ...previousBackup } = previous.conversationBackup;
  const conversationBackup = mergedConversationBackup(previousBackup, input.conversationBackup ?? {}, hadBackupSecret || backupSecret !== undefined, path.isAbsolute);
  const autoCompactThreshold = input.autoCompactThreshold === undefined ? previous.autoCompactThreshold : input.autoCompactThreshold;
  const shellCommandTimeoutSeconds = input.shellCommandTimeoutSeconds === undefined ? previous.shellCommandTimeoutSeconds : input.shellCommandTimeoutSeconds;
  const subprocessMaxLifetimeMinutes = input.subprocessMaxLifetimeMinutes === undefined ? previous.subprocessMaxLifetimeMinutes : input.subprocessMaxLifetimeMinutes;
  if (!validSubprocessLifetime(subprocessMaxLifetimeMinutes)) throw new Error("Subprocess maximum lifetime must be an integer from 1 to 10080 minutes");
  const conversationCpuLimitCores = input.conversationCpuLimitCores === undefined ? previous.conversationCpuLimitCores : input.conversationCpuLimitCores;
  if (!validConversationCpuLimit(conversationCpuLimitCores)) throw new Error("Conversation CPU limit must be from 0.1 to 1024 cores");
  const conversationMemoryLimitGb = input.conversationMemoryLimitGb === undefined ? previous.conversationMemoryLimitGb : input.conversationMemoryLimitGb;
  if (!validConversationMemoryLimit(conversationMemoryLimitGb)) throw new Error("Conversation memory limit must be from 0.1 to 4096 GB");
  const digestAttachments = input.digestAttachments ?? previous.digestAttachments;
  const showProjectsOnOtherNodes = input.showProjectsOnOtherNodes ?? previous.showProjectsOnOtherNodes;
  const newConversationWorktree = input.newConversationWorktree ?? previous.newConversationWorktree;
  const strictResourceIsolation = input.strictResourceIsolation === undefined ? previous.strictResourceIsolation : z.boolean().parse(input.strictResourceIsolation);
  const autoActivateSharedSkills = input.autoActivateSharedSkills === undefined ? previous.autoActivateSharedSkills : z.boolean().parse(input.autoActivateSharedSkills);
  const gitPullFileLimit = input.gitPullFileLimit ?? previous.gitPullFileLimit;
  if (!Number.isInteger(gitPullFileLimit) || gitPullFileLimit < 1 || gitPullFileLimit > 3000) throw new Error("Git PR file limit must be between 1 and 3000");
  const gitPullTimeoutSeconds = input.gitPullTimeoutSeconds ?? previous.gitPullTimeoutSeconds;
  if (!Number.isInteger(gitPullTimeoutSeconds) || gitPullTimeoutSeconds < 60 || gitPullTimeoutSeconds > 3600) throw new Error("Git PR timeout must be between 60 and 3600 seconds");
  const syncCheckSettings = input.syncCheck ? validateSyncCheck(input.syncCheck) : undefined;
  const dashboardAgentSettings = input.dashboards ? validateDashboardAgent(input.dashboards) : undefined;
  const backgroundAgentSettings = input.backgroundAgent ? validateBackgroundAgent(input.backgroundAgent) : undefined;
  const remoteTerminal = { ...previous.remoteTerminal, ...input.remoteTerminal };
  const commandInput = input.conversationCommands ?? previous.conversationCommands;
  const conversationCommands = { ...commandInput, presets: identifyCommandPresets(commandInput.presets ?? [], previous.conversationCommands.presets) };
  const conversationDefaults = conversationDefaultsSchema.parse(input.conversationDefaults ?? previous.conversationDefaults);
  if (!homePath.trim() || !path.isAbsolute(homePath)) throw new Error("Joint Bob home folder must be absolute");
  if (worktreesPath && !path.isAbsolute(worktreesPath)) throw new MachineFolderSettingError("Worktrees folder must be absolute");
  if (tempPath && !path.isAbsolute(tempPath)) throw new MachineFolderSettingError("Temporary files folder must be absolute");
  if (worktreesPath !== previous.projects.worktreesPath) assertWorktreesMoved(previous.projects.worktreesPath || managedHomePaths(previous.projects.homePath).worktrees, worktreesPath || managedHomePaths(homePath).worktrees);
  if (tempPath !== previous.projects.tempPath) {
    try { applyTempDirectory(tempPath); } catch { throw new MachineFolderSettingError("Temporary files folder cannot be created or written to"); }
  }
  db.exec("BEGIN");
  try {
    for (const [id, runtimeSettings] of Object.entries(suppliedRuntimes)) {
      save(db, `${id}.executable`, runtimeSettings.executable);
      save(db, `${id}.configPath`, runtimeSettings.configPath);
      save(db, `${id}.sessionPath`, runtimeSettings.sessionPath);
    }
    save(db, "kiro.enabled", String(kiroEnabled));
    save(db, "projects.homePath", path.resolve(homePath));
    save(db, "projects.worktreesPath", worktreesPath ? path.resolve(worktreesPath) : "");
    save(db, "projects.tempPath", tempPath ? path.resolve(tempPath) : "");
    save(db, "conversationLabels", JSON.stringify(conversationLabels));
    save(db, "conversationLabelIcons", JSON.stringify({ ...clearedIcons, ...conversationLabelIcons }));
    save(db, "conversationHistoryDays", String(conversationHistoryDays));
    save(db, "conversationRetentionDays", String(conversationRetentionDays));
    save(db, "conversationRetentionScope", JSON.stringify(conversationRetentionScope));
    save(db, "conversationBackup", JSON.stringify(conversationBackup));
    if (backupSecret !== undefined) save(db, BACKUP_SECRET_KEY, backupSecret, true);
    save(db, "autoCompactThreshold", autoCompactThreshold === null ? "disabled" : String(autoCompactThreshold));
    save(db, "shellCommandTimeoutSeconds", shellCommandTimeoutSeconds === null ? "unlimited" : String(shellCommandTimeoutSeconds));
    save(db, "subprocessMaxLifetimeMinutes", String(subprocessMaxLifetimeMinutes));
    save(db, "conversationCpuLimitCores", conversationCpuLimitCores === null ? "unlimited" : String(conversationCpuLimitCores));
    save(db, "conversationMemoryLimitGb", conversationMemoryLimitGb === null ? "unlimited" : String(conversationMemoryLimitGb));
    save(db, "digestAttachments", String(digestAttachments));
    save(db, "showProjectsOnOtherNodes", String(showProjectsOnOtherNodes));
    save(db, "newConversationWorktree", String(newConversationWorktree));
    save(db, "strictResourceIsolation", String(strictResourceIsolation));
    save(db, "autoActivateSharedSkills", String(autoActivateSharedSkills));
    save(db, "gitPullFileLimit", String(gitPullFileLimit));
    save(db, "gitPullTimeoutSeconds", String(gitPullTimeoutSeconds));
    if (syncCheckSettings) save(db, "syncCheck", JSON.stringify(syncCheckSettings));
    if (dashboardAgentSettings) save(db, "dashboards", JSON.stringify(dashboardAgentSettings));
    if (backgroundAgentSettings) save(db, "backgroundAgent", JSON.stringify(backgroundAgentSettings));
    save(db, "remoteTerminal.twins", String(remoteTerminal.twins));
    save(db, "remoteTerminal.otherNodes", String(remoteTerminal.otherNodes));
    if (input.runnerAccess) {
      save(db, "runnerAccess.conversations", String(input.runnerAccess.conversations));
      save(db, "runnerAccess.automations", String(input.runnerAccess.automations));
    }
    if (input.maxConcurrentAutomations !== undefined) save(db, "automations.maxConcurrent", String(input.maxConcurrentAutomations));
    save(db, "conversationCommands", JSON.stringify(conversationCommands));
    save(db, "conversationDefaults", JSON.stringify(conversationDefaults));
    for (const type of RESOURCE_TYPES) save(db, `resources.${type}`, JSON.stringify(resources[type]));
    const settings = getSettings();
    appendAuditEvent(db, {
      eventType: "settings.updated",
      actorType: actorId ? "user" : "system",
      actorId,
      entityType: "settings",
      details: {
        runtimesChanged: JSON.stringify(runtimeAdapters().filter((adapter) => JSON.stringify(previous.runtimes[adapter.id]) !== JSON.stringify(settings.runtimes[adapter.id])).map((adapter) => adapter.id)),
        kiroEnabledChanged: previous.kiroEnabled !== settings.kiroEnabled,
        projectHomeChanged: previous.projects.homePath !== settings.projects.homePath,
        worktreesFolderChanged: previous.projects.worktreesPath !== settings.projects.worktreesPath,
        tempFolderChanged: previous.projects.tempPath !== settings.projects.tempPath,
        resourcesChanged: JSON.stringify(previous.resources) !== JSON.stringify(settings.resources),
        strictResourceIsolationChanged: previous.strictResourceIsolation !== settings.strictResourceIsolation,
        conversationDefaultsChanged: JSON.stringify(previous.conversationDefaults) !== JSON.stringify(settings.conversationDefaults),
        conversationLabelsChanged: JSON.stringify(previous.conversationLabels) !== JSON.stringify(settings.conversationLabels),
        conversationHistoryDaysChanged: previous.conversationHistoryDays !== settings.conversationHistoryDays,
        conversationRetentionDaysChanged: previous.conversationRetentionDays !== settings.conversationRetentionDays,
        conversationRetentionScopeChanged: JSON.stringify(previous.conversationRetentionScope) !== JSON.stringify(settings.conversationRetentionScope),
        conversationBackupChanged: JSON.stringify(previous.conversationBackup) !== JSON.stringify(settings.conversationBackup) || backupSecret !== undefined,
        autoCompactThresholdChanged: previous.autoCompactThreshold !== settings.autoCompactThreshold,
        shellCommandTimeoutChanged: previous.shellCommandTimeoutSeconds !== settings.shellCommandTimeoutSeconds,
        subprocessMaxLifetimeChanged: previous.subprocessMaxLifetimeMinutes !== settings.subprocessMaxLifetimeMinutes,
        conversationLimitsChanged: previous.conversationCpuLimitCores !== settings.conversationCpuLimitCores || previous.conversationMemoryLimitGb !== settings.conversationMemoryLimitGb,
        gitPullFileLimitChanged: previous.gitPullFileLimit !== settings.gitPullFileLimit,
        gitPullTimeoutChanged: previous.gitPullTimeoutSeconds !== settings.gitPullTimeoutSeconds,
        digestAttachmentsChanged: previous.digestAttachments !== settings.digestAttachments,
        syncCheckChanged: JSON.stringify(previous.syncCheck) !== JSON.stringify(settings.syncCheck),
        remoteTerminalChanged: JSON.stringify(previous.remoteTerminal) !== JSON.stringify(settings.remoteTerminal),
        conversationCommandsChanged: JSON.stringify(previous.conversationCommands) !== JSON.stringify(settings.conversationCommands),
      },
    });
    db.exec("COMMIT");
    return {
      ...settings,
      restartRequired: Object.fromEntries(runtimeAdapters().map((adapter) => [adapter.id, adapter.configuration.restartFields.some((field) => previous.runtimes[adapter.id][field] !== settings.runtimes[adapter.id][field])])),
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateProjectResourcePaths(projectId: string, input: ResourcePaths, actorId?: string): ResourcePaths {
  const resources = normalizeResourcePaths(input);
  const db = settingsDatabase();
  db.exec("BEGIN");
  try {
    for (const type of RESOURCE_TYPES) save(db, `projects.${projectId}.resources.${type}`, JSON.stringify(resources[type]));
    appendAuditEvent(db, { eventType: "settings.updated", actorType: actorId ? "user" : "system", actorId, entityType: "project", entityId: projectId, details: { resourcesChanged: true } });
    db.exec("COMMIT");
    return resources;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
