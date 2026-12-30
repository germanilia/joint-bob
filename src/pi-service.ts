import { randomUUID } from "node:crypto";
import { REMOTE_ACCOUNT, remoteRunFor } from "./agentcore/runs.js";
import { isInternalSession } from "./internal-sessions.js";
import { piModelAllowed } from "./pi-model-policy.js";
import { isRetiredModel } from "./retired-models.js";
import { assertClusterResourcesPresent, clusterPolicySkillPaths, prepareClusterPolicySkills } from "./cluster-agent-resources.js";
import { withResourcePass } from "./resource-pass.js";
import { mapWithConcurrency } from "./concurrency.js";
import { jsonlLineSlices, parseJsonlLineSkippingDamage, parseJsonlSkippingDamage } from "./jsonl.js";
import { mkdtemp, open, readdir, rm, stat, symlink } from "node:fs/promises";
import { listingStat } from "./listing-facts.js";
import { tmpdir } from "node:os";
import path, { basename } from "node:path";
import type { AgentSession, Skill, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createAgentSession, DefaultResourceLoader, getAgentDir, readStoredCredential, ModelRuntime, SessionManager, SettingsManager, createBashTool, loadSkills } from "./pi-sdk.js";
import { agentCredentialContext, agentEnvironment, GithubAppTokenError, persistConversationSecretAccounts, type SecretConversation } from "./secrets.js";
import { agentCapabilityEnvironment, agentCapabilityInstructionFiles } from "./agent-capabilities.js";
import { getConversationRecord } from "./conversation-records.js";
import { stripHandoffEnvelope } from "./claude-service.js";
import { stripScheduledPromptMarker } from "./scheduled-prompt.js";
import { sessionCwds, type SessionProjectPaths } from "./harnesses/shared-paths.js";
import { canonicalPiTranscriptName, piSessionIdFromFileName } from "./harnesses/pi/paths.js";
import { createPiProviderCatalog, type PiProviderCatalog } from "./harnesses/pi/provider-catalog.js";
import { forgetTranscriptSummary, storeTranscriptSummary, storedTranscriptSummary } from "./transcript-summary-store.js";
import { getScopedResourcePaths, getSettings } from "./settings.js";
import { isTeamMemorySession } from './assistant-teams/runtime.js';
import { personalAssistantDatabase } from './personal-assistants.js';
import { listWebhookSkills } from './webhook-skills.js';
import { agentResourcePaths, piAgentResourcePaths } from "./agent-resources.js";
import { agentInstructionFiles } from "./agent-instructions.js";
import { prepareProjectMemory } from "./agent-memory.js";
import { withProjectFolderResources } from "./project-folder-resources.js";
import { activeSkillRoot, blockedSkillNames } from "./resource-activation.js";
import type { ChatMessage, ContextUsage, ModelSummary, SessionStatus, SessionSummary, ToolTarget } from "./types.js";
import { toolTarget } from "./tool-target.js";
import { createCoreSession, selectPiSessionModel, type PiCoreHooks, type PiCoreInputs, type PiCredentials, type PiSessionHandle } from "./pi-session-core.js";
import { currentRuntime, runInRuntime, serviceRuntime } from "./account-runtime.js";
import { managedMcpBridgeConfigs, nativeMcpServerConfigs } from "./mcp/agent.js";
import { actingAccount, runAsAccount } from "./account-context.js";
import { teamAssistantForConversation } from "./assistant-resources.js";
import { settingsDatabase } from "./settings-store.js";
import { listLocalUsers } from "./auth.js";
import { mcpAgentEnvironment } from './mcp/agent.js';
import type { ManagedMcpServer } from "./mcp/store.js";
import { activeMcpServers, activationDecision } from "./resource-activation.js";
import { createSessionModelRuntime } from "./provider-profiles/pi.js";
import { SUPPLEMENTAL_MODELS } from "./pi-supplemental-models.js";

export type { PiSessionHandle } from "./pi-session-core.js";

interface PiSessionOptions {
  cwd: string;
  projectId: string;
  sessionPath?: string;
  sessionId?: string;
  /** Known logical identity when a live switch has not persisted the new segment yet. */
  conversationId?: string;
  safeguardsEnabled?: boolean;
  /** Initial conversation selection; subsequent messages resolve persisted attachments. */
  conversation?: SecretConversation;
}

type UnknownRecord = Record<string, unknown>;

const PI_LIST_CONCURRENCY = 8;

// The module may first load inside a person's runtime (a lazy import from their project);
// the server's own Pi always starts from the service's settings.
const initialPiSettings = runInRuntime(serviceRuntime(), () => getSettings().pi);
if (initialPiSettings.configPath) process.env.PI_CODING_AGENT_DIR = initialPiSettings.configPath;
// This catalog has no account. Only an app profile pinned to a session may authenticate.
const modelRuntime = await createSessionModelRuntime(async () => undefined, async () => []);
let piProviderCatalog: Promise<PiProviderCatalog> | undefined;
type AvailableModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

function loadPiProviderCatalog(): Promise<PiProviderCatalog> {
  if (piProviderCatalog) return piProviderCatalog;
  const pending = createPiProviderCatalog(modelRuntime, {
    agentDir: getAgentDir(),
    strictResourceIsolation: getSettings().strictResourceIsolation,
    packagesFile: agentResourcePaths().piPackages,
    extensionPaths: piAgentResourcePaths().extensions,
  });
  piProviderCatalog = pending;
  void pending.catch(() => { if (piProviderCatalog === pending) piProviderCatalog = undefined; });
  return pending;
}

async function ensurePiProviderCatalog(): Promise<void> {
  await (await loadPiProviderCatalog()).refreshIfChanged();
}

function piSessionPath(): string | undefined {
  return getSettings().pi.sessionPath || undefined;
}

function asRecord(value: unknown): UnknownRecord {
  return typeof value === "object" && value !== null ? (value as UnknownRecord) : {};
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const item = asRecord(part);
      return typeof item.text === "string" ? item.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function textFromMessage(message: unknown): string {
  const record = asRecord(message);
  return textFromContent(record.content) || textFromContent(record.message) || "";
}

function serializeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value == null) return "";
  try {
    return `${JSON.stringify(value, null, 2)}\n`;
  } catch {
    return String(value);
  }
}

function textFromToolPayload(value: unknown): string {
  const record = asRecord(value);
  return (
    textFromContent(record.content) ||
    textFromContent(record.stdout) ||
    textFromContent(record.stderr) ||
    serializeValue(record.output) ||
    serializeValue(record.result) ||
    serializeValue(value)
  );
}

function roleFromMessage(message: unknown): string {
  const role = asRecord(message).role;
  return typeof role === "string" ? role : "assistant";
}

function modelLabel(model: AvailableModel): string {
  const record = asRecord(model);
  const name = typeof record.name === "string" ? record.name : "";
  const displayName = typeof record.displayName === "string" ? record.displayName : "";
  const id = typeof record.id === "string" ? record.id : "unknown";
  return displayName || name || id;
}

export function modelCostToPricing(provider: string, raw: Record<string, unknown>): import("./usage-types.js").UsagePricing {
  const tiers = Array.isArray(raw.tiers) ? raw.tiers : [];
  const anthropic = provider === "anthropic";
  const rates = {
    input: Number(raw.input),
    output: Number(raw.output),
    cacheRead: raw.cacheRead === undefined ? undefined : Number(raw.cacheRead),
    cacheWrite: raw.cacheWrite === undefined ? undefined : Number(raw.cacheWrite),
    cacheWrite5m: anthropic && raw.cacheWrite !== undefined ? Number(raw.cacheWrite) : undefined,
    cacheWrite1h: anthropic ? Number(raw.input) * 2 : undefined,
    inputTiers: tiers.map((value) => {
      const tier = value as Record<string, unknown>;
      return {
        threshold: Number(tier.inputTokensAbove), input: Number(tier.input),
        output: tier.output === undefined ? undefined : Number(tier.output),
        cacheRead: tier.cacheRead === undefined ? undefined : Number(tier.cacheRead),
        cacheWrite5m: tier.cacheWrite === undefined ? undefined : Number(tier.cacheWrite),
        cacheWrite1h: anthropic ? Number(tier.input) * 2 : undefined,
      };
    }),
  };
  return { source: "runtime-catalog", capturedAt: new Date().toISOString(), rates, provenance: "runtime model registry estimate" };
}

export function usageModelPricing(provider: string, modelId: string): import("./usage-types.js").UsagePricing | null {
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) return null;
  const cost = asRecord(model).cost;
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return null;
  return modelCostToPricing(provider, JSON.parse(JSON.stringify(cost)) as Record<string, unknown>);
}

export function summarizeModel(model: AvailableModel | undefined): ModelSummary | undefined {
  if (!model) return undefined;
  const pricing = model.cost ? modelCostToPricing(model.provider, model.cost) : usageModelPricing(model.provider, model.id);
  return {
    provider: String(model.provider),
    id: String(model.id),
    label: modelLabel(model),
    ...(pricing ? { pricing } : {}),
  };
}

// Pi reports null tokens until the next model reply lands (right after a compaction,
// for example), which is "not measurable yet" rather than "empty".
function piContextUsage(session: AgentSession): ContextUsage | undefined {
  const usage = session.getContextUsage();
  if (!usage || usage.tokens === null || !usage.contextWindow) return undefined;
  return { usedTokens: usage.tokens, contextWindow: usage.contextWindow, percent: Math.round((usage.tokens / usage.contextWindow) * 100) };
}

/** Any turn, queued-message drain, compaction, or retry in flight on this Pi session. */
export function sessionIsBusy(handle: PiSessionHandle): boolean {
  return Boolean(handle.reloadingSkills) || handle.session.isStreaming || handle.session.isBashRunning || handle.session.isCompacting || handle.session.isRetrying;
}

export async function reloadPiSkills(handle: PiSessionHandle): Promise<void> {
  if (sessionIsBusy(handle)) throw new Error("Pi session is busy");
  handle.reloadingSkills = true;
  const activeTools = handle.session.getActiveToolNames();
  try {
    await handle.refreshResources?.();
    await handle.session.reload();
    const available = new Set(handle.session.getAllTools().map((tool) => tool.name));
    handle.session.setActiveToolsByName(activeTools.filter((name) => available.has(name)));
  } finally { handle.reloadingSkills = false; }
}

/** Sends a prompt as its own turn once the session is idle. A task phase must run
    to completion before the phase is marked done, so unlike chat follow-ups the
    prompt is never queued behind user traffic: it waits for the turn in flight,
    and re-waits if a racing prompt steals the session in between. */
export async function promptIdlePiSession(handle: PiSessionHandle, prompt: string | (() => Promise<void>)): Promise<void> {
  const action = typeof prompt === "string" ? () => handle.session.prompt(prompt) : prompt;
  for (;;) {
    if (sessionIsBusy(handle)) await onceSessionIdle(handle);
    try {
      await action();
      return;
    } catch (error) {
      if (!(error instanceof Error) || !/already processing/i.test(error.message)) throw error;
    }
  }
}

function onceSessionIdle(handle: PiSessionHandle): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = handle.session.subscribe(() => {
      if (!sessionIsBusy(handle)) {
        unsubscribe();
        resolve();
      }
    });
  });
}

export function getSessionStatus(session: AgentSession, safeguardsEnabled: boolean): SessionStatus {
  return {
    sessionFile: session.sessionFile,
    sessionId: session.sessionId,
    sessionName: session.sessionName,
    model: summarizeModel(session.model),
    thinkingLevel: session.thinkingLevel,
    availableThinkingLevels: session.getAvailableThinkingLevels(),
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    isRetrying: session.isRetrying,
    isBashRunning: session.isBashRunning,
    pendingMessageCount: session.pendingMessageCount,
    messageCount: session.messages.length,
    activeTools: session.getActiveToolNames(),
    promptTemplates: session.promptTemplates.map((template) => template.name),
    safeguardsEnabled,
    contextUsage: piContextUsage(session),
  };
}

function isDeprecatedDefault(model: AvailableModel | undefined): boolean {
  if (!model) return true;
  return String(model.provider) === "google" && String(model.id).startsWith("gemini-2.0");
}

function isSupersededGlm(model: AvailableModel | undefined): boolean {
  return model?.provider === "zai" && model.id === "glm-5.2";
}

function configuredPreferredModel(): AvailableModel | undefined {
  const configured = (process.env.JOINT_BOB_MODEL ?? process.env.PI_MOBILE_WEB_MODEL)?.trim();
  if (!configured) return undefined;

  const [provider, ...modelParts] = configured.split("/");
  const modelId = modelParts.join("/");
  if (!provider || !modelId) return undefined;

  return modelRuntime.getModel(provider, modelId);
}

function preferredModel(available: readonly AvailableModel[]): AvailableModel | undefined {
  return (
    configuredPreferredModel() ??
    available.find((model) => model.provider === "openai-codex" && model.id === "gpt-6.2-sol") ??
    available.find((model) => model.provider === "openai-codex" && model.id === "gpt-6-luna") ??
    available.find((model) => model.provider === "zai" && model.id === "glm-5.5") ??
    available.find((model) => model.provider === "zai" && model.id === "glm-5.4") ??
    available.find((model) => model.provider === "google" && model.id === "gemini-4-neon") ??
    available.find((model) => !isDeprecatedDefault(model)) ??
    available[0]
  );
}

/** Models this particular Pi profile can run, without unioning other profiles' catalogs. */
export async function piProfileModelKeys(profile: import("./provider-profiles/store.js").ProviderProfile): Promise<Set<string>> {
  await ensurePiProviderCatalog();
  const { openAIAuthPath } = await import("./provider-profiles/service.js");
  if (profile.provider !== "pi") {
    if (profile.provider === "claude") return new Set();
    const provider = profile.provider;
    return new Set(readStoredCredential(provider, openAIAuthPath(profile))?.type === "oauth"
      ? modelRuntime.getModels(provider).map((model) => `${provider}/${model.id}`) : []);
  }
  return new Set((await availablePiProfileModels(profile)).map(({ provider, id }) => `${provider}/${id}`));
}

/** Bob Auto's live offers from this profile, with billing for the credential and endpoint actually used. */
export async function piProfileRoutingModels(profile: import("./provider-profiles/store.js").ProviderProfile, provider?: string) {
  await ensurePiProviderCatalog();
  if (profile.provider === "pi") {
    const { profileModelRuntime } = await import("./provider-profiles/service.js");
    const credentials = new Map((await (await profileModelRuntime(profile)).listCredentials()).map(entry => [entry.providerId, entry.type]));
    if (provider && !credentials.has(provider)) return [];
    const models = await availablePiProfileModels(profile, provider);
    return [...new Map(models.filter(model => credentials.has(model.provider) && (!provider || model.provider === provider)).map(model => {
      const subscription = credentials.get(model.provider) === "oauth" || (model.provider === "zai" && model.baseUrl === "https://api.z.ai/api/coding/paas/v4");
      return [`${model.provider}/${model.id}`, { ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model), billing: subscription ? "subscription" as const : "api" as const }];
    })).values()];
  }
  if (profile.provider !== "openai-codex" || provider && provider !== profile.provider) return [];
  const keys = await piProfileModelKeys(profile);
  return modelRuntime.getModels(profile.provider).filter(model => keys.has(`${model.provider}/${model.id}`))
    .map(model => ({ ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model), billing: "subscription" as const }));
}

/** The model picker for a named automation profile, including API-key providers. */
export async function piAutomationProfileModels(profile: import("./provider-profiles/store.js").ProviderProfile) {
  await ensurePiProviderCatalog();
  if (profile.provider !== "pi") {
    const keys = await piProfileModelKeys(profile);
    return (await catalogProviderModels(profile.provider)).filter(model => keys.has(`${model.provider}/${model.id}`));
  }
  const models = (await availablePiProfileModels(profile))
    .filter(model => !isDeprecatedDefault(model) && !isSupersededGlm(model) && !isRetiredModel(model.provider, model.id));
  return [...new Map(models.map(model => [`${model.provider}/${model.id}`, { ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) }])).values()];
}

async function availablePiProfileModels(profile: import("./provider-profiles/store.js").ProviderProfile, provider?: string) {
  const { profileModelRuntime } = await import("./provider-profiles/service.js");
  const models = [...await (await profileModelRuntime(profile)).getAvailable(provider)];
  const signedInProviders = new Set(models.map((model) => model.provider));
  for (const { provider, model } of SUPPLEMENTAL_MODELS) {
    if (!signedInProviders.has(provider)) continue;
    const configured = modelRuntime.getModel(provider, model.id);
    if (configured) models.push(configured);
  }
  return models.filter(model => piModelAllowed(model.provider, model.id));
}

async function availableModelsWithProfiles(target?: { provider: string; modelId: string }) {
  await ensurePiProviderCatalog();
  const available = (await modelRuntime.getAvailable(target?.provider)).filter(model => piModelAllowed(model.provider, model.id));
  const found = () => target && available.some((model) => model.provider === target.provider && model.id === target.modelId);
  if (found()) return available;
  const { actingAccount } = await import("./account-context.js");
  const { adminAccountId } = await import("./ownership.js");
  const owner = actingAccount()?.accountId ?? adminAccountId();
  if (!owner) return available;
  const { listProviderProfiles } = await import("./provider-profiles/store.js");
  const { openAIAuthPath } = await import("./provider-profiles/service.js");
  const profiles = listProviderProfiles(owner);
  // A signed-in subscription profile backs Pi models of its provider even when the node itself has no login.
  const codex = "openai-codex";
  if ((!target || target.provider === codex) && !available.some(model => model.provider === codex)
    && profiles.some(profile => profile.provider === codex && readStoredCredential(codex, openAIAuthPath(profile))?.type === "oauth")) {
    available.push(...modelRuntime.getModels(codex));
  }
  // A specific model that is already available must not wait for other Pi profiles to discover their catalogs.
  if (found()) return available;
  const seen = new Set(available.map((model) => `${model.provider}/${model.id}`));
  for (const profile of profiles.filter((item) => item.provider === "pi")) {
    for (const model of await availablePiProfileModels(profile, target?.provider)) {
      const key = `${model.provider}/${model.id}`;
      if (!seen.has(key)) { seen.add(key); available.push(model); }
    }
    if (found()) break;
  }
  return available;
}

export async function remotePoolPiModels(provider: "openai-codex" | "anthropic"): Promise<Array<ModelSummary & { thinkingLevels: string[] }>> {
  await ensurePiProviderCatalog();
  return modelRuntime.getModels(provider)
    .filter((model) => !isDeprecatedDefault(model) && !isSupersededGlm(model) && piModelAllowed(provider, model.id) && !isRetiredModel(model.provider, model.id))
    .map((model) => ({ ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) }));
}

export async function listAvailableModels(): Promise<Array<ModelSummary & { thinkingLevels: string[] }>> {
  const available = await availableModelsWithProfiles();
  const preferred = preferredModel(available);
  return available
    .filter((model) => !isDeprecatedDefault(model) && !isSupersededGlm(model) && !isRetiredModel(model.provider, model.id))
    .sort((left, right) => {
      if (preferred && left.provider === preferred.provider && left.id === preferred.id) return -1;
      if (preferred && right.provider === preferred.provider && right.id === preferred.id) return 1;
      return `${left.provider}/${left.id}`.localeCompare(`${right.provider}/${right.id}`);
    })
    .map((model) => ({ ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) }));
}

/** Whether settings may name this model: every model its provider can run here, including the
    families listAvailableModels keeps out of pickers. Settings saved before a family was retired
    still name them, and a turn interrupted by an update resumes on the model it was using. */
export async function modelIsRunnable(provider: string, modelId: string): Promise<boolean> {
  return Boolean(await runnablePiModel(provider, modelId));
}

export async function runnablePiModel(provider: string, modelId: string) {
  const model = (await availableModelsWithProfiles({ provider, modelId })).find((model) => model.provider === provider && model.id === modelId);
  return model && { ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) };
}

function thinkingLevels(model: AvailableModel): string[] {
  if (!model.reasoning) return ["off"];
  return ["off", "minimal", "low", "medium", "high", "xhigh", "max"].filter((level) => {
    const mapped = model.thinkingLevelMap?.[level as keyof NonNullable<typeof model.thinkingLevelMap>];
    return mapped !== null && (!["xhigh", "max"].includes(level) || mapped !== undefined);
  });
}

/** A model from the catalog a switch reads, signed in or not. */
export async function catalogModelSummary(provider: string, modelId: string) {
  if (!piModelAllowed(provider, modelId)) return undefined;
  await ensurePiProviderCatalog();
  if (modelRuntime.getRegisteredNativeProvider(provider)?.refreshModels) return runnablePiModel(provider, modelId);
  const model = modelRuntime.getModel(provider, modelId);
  return model && { ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) };
}

/** A provider's selectable models from the catalog a switch reads, signed in here or not, sorted by id as listAvailableModels sorts them. */
export async function catalogProviderModels(provider: string): Promise<Array<ModelSummary & { thinkingLevels: string[] }>> {
  await ensurePiProviderCatalog();
  return modelRuntime.getModels(provider)
    .filter((model) => piModelAllowed(provider, model.id) && !isDeprecatedDefault(model) && !isSupersededGlm(model) && !isRetiredModel(model.provider, model.id))
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((model) => ({ ...summarizeModel(model)!, thinkingLevels: thinkingLevels(model) }));
}

export async function setSessionModel(session: AgentSession, provider: string, modelId: string): Promise<ModelSummary> {
  if ("setModelById" in session && typeof session.setModelById === "function") await session.setModelById(provider, modelId);
  else await selectPiSessionModel(session, provider, modelId);
  const summary = summarizeModel(session.model);
  if (!summary) throw new Error("Model switch failed");
  return summary;
}

export function simplifyMessages(messages: unknown[]): ChatMessage[] {
  return messages
    .map((message, index) => {
      const record = asRecord(message);
      const toolName = record.toolName;
      const role = roleFromMessage(message);
      const rawText = textFromMessage(message);
      const time = typeof record.timestamp === "number" ? record.timestamp : Date.parse(String(record.timestamp ?? ""));
      return {
        id: `${index}`,
        role,
        text: role === "user" ? stripHandoffEnvelope(rawText) : rawText,
        toolName: typeof toolName === "string" ? toolName : undefined,
        ...(Number.isFinite(time) ? { timestamp: new Date(time).toISOString() } : {}),
      };
    })
    .filter((message) => message.text.trim().length > 0);
}

/** Converts Pi's branch records while carrying model and thinking changes onto each answer. */
export function simplifyTranscriptEntries(entries: unknown[], includeToolCalls = false): ChatMessage[] {
  let provider = "";
  let modelId = "";
  let reasoning = "";
  const messages: ChatMessage[] = [];
  const toolStarts = new Map<string, number>();
  const toolTargets = new Map<string, ToolTarget>();
  for (const [index, entry] of entries.entries()) {
    const record = asRecord(entry);
    if (record.type === "model_change") {
      provider = String(record.provider ?? "");
      modelId = String(record.modelId ?? "");
      continue;
    }
    if (record.type === "thinking_level_change") {
      reasoning = String(record.thinkingLevel ?? "");
      continue;
    }
    if (record.type !== "message") continue;
    const message = asRecord(record.message);
    const role = roleFromMessage(message);
    if (!["user", "assistant", "toolResult"].includes(role)) continue;
    const timestamp = typeof record.timestamp === "string" ? record.timestamp : undefined;
    const recordedAt = timestamp ? Date.parse(timestamp) : NaN;
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        const block = asRecord(part);
        if (block.type !== "toolCall" || typeof block.id !== "string") continue;
        if (Number.isFinite(recordedAt)) toolStarts.set(block.id, recordedAt);
        if (includeToolCalls) messages.push({ id: `${index}:${messages.length}`, role: "toolCall", text: "", toolName: String(block.name ?? "tool"), ...(timestamp ? { timestamp } : {}) });
        const target = toolTarget(String(block.name ?? ""), block.arguments);
        if (target) toolTargets.set(block.id, target);
      }
    }
    const text = role === "user" ? stripHandoffEnvelope(textFromMessage(message)) : textFromMessage(message);
    if (!text.trim()) continue;
    const answerProvider = String(message.provider ?? provider);
    const answerModel = String(message.model ?? modelId);
    const toolName = typeof message.toolName === "string" ? message.toolName : undefined;
    const toolCallId = String(message.toolCallId ?? "");
    const display: ChatMessage = {
      id: `${index}`,
      role,
      text,
      ...(toolName ? { toolName } : {}),
      ...(timestamp ? { timestamp } : {}),
      ...(role === "assistant" && answerProvider && answerModel && reasoning
        ? { attribution: { harnessId: "pi", provider: answerProvider, modelId: answerModel, reasoning } }
        : {}),
    };
    if (toolCallId && Number.isFinite(recordedAt) && role === "toolResult") {
      const startedAt = toolStarts.get(toolCallId);
      if (startedAt !== undefined) display.durationMs = Math.max(0, recordedAt - startedAt);
    }
    const target = toolCallId && role === "toolResult" ? toolTargets.get(toolCallId) : undefined;
    if (target) display.toolTarget = target;
    messages.push(display);
  }
  return messages;
}

/** Reads a Pi transcript file into chat messages without opening a live session. */
export async function loadPiMessages(sessionPath: string, includeToolCalls = false): Promise<ChatMessage[]> {
  const entries: unknown[] = [];
  // In slices: a large transcript is parsed with other work in between, not in one go.
  for await (const lines of jsonlLineSlices(sessionPath)) for (const line of lines) {
    const entry = parseJsonlLineSkippingDamage(line, sessionPath);
    if (entry !== undefined) entries.push(entry);
  }
  return simplifyTranscriptEntries(entries, includeToolCalls);
}

/** `root`: the configured session folder, or undefined for Pi's own per-folder layout. */
function piSessionDirectories(cwd: string, root = piSessionPath()): Array<string | undefined> {
  if (!root) return [undefined];
  const safeCwd = `--${path.resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return [root, path.join(root, safeCwd)];
}

export async function piSessionFiles(project: SessionProjectPaths): Promise<string[]> {
  // Read once per listing: the settings are built afresh on each read, and a project has a working folder per worktree.
  // Read once per folder, they took 0.5 s of every 30 s on the Mac's main thread on 2026-12-12.
  const root = piSessionPath();
  let agentSessions: string | undefined;
  const directories = sessionCwds(project).flatMap((cwd) => piSessionDirectories(cwd, root).map((directory) =>
    directory ?? path.join(agentSessions ??= path.join(getAgentDir(), "sessions"), `--${path.resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`)));
  const groups = await Promise.all([...new Set(directories)].map(async (directory) => {
    // A transcript's name has no folder in it, so resolving the folder once resolves every path in it.
    const resolved = path.resolve(directory);
    try {
      return (await readdir(directory))
        .filter((name) => name.endsWith(".jsonl") && canonicalPiTranscriptName(name) === name)
        .map((name) => path.join(resolved, name));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      console.warn(`Could not list Pi sessions for ${directory}:`, error);
      return [];
    }
  }));
  return [...new Set(groups.flat())];
}

/** `shared`: a whole listing, which may use the file facts every project's listing shares (listing-facts.ts). A refresh
    names transcripts reported changed, so it reads them afresh. */
async function piFilesInHistory(project: SessionProjectPaths & { historyDays?: number; includedSessionPaths?: string[]; includedSessionIds?: string[] }, files: string[], shared = false): Promise<string[]> {
  if (!project.historyDays) return files;
  const cutoff = Date.now() - project.historyDays * 86_400_000;
  const included = new Set((project.includedSessionPaths ?? []).map((filePath) => path.resolve(filePath)));
  const includedIds = new Set(project.includedSessionIds ?? []);
  const selected = await mapWithConcurrency(files, PI_LIST_CONCURRENCY, async (filePath) => {
    if (included.has(filePath) || includedIds.has(`pi:${piSessionIdFromFileName(path.basename(filePath))}`)) return filePath;
    try { return (await (shared ? listingStat : stat)(filePath)).mtimeMs >= cutoff ? filePath : null; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  });
  return selected.filter((filePath): filePath is string => filePath !== null);
}

/** What one listing checks every transcript against, worked out once for the whole listing. */
interface PiListingScope { cwds: Set<string>; recordSessionIds: Set<string>; includeUnstarted: boolean }

function piListingScope(project: SessionProjectPaths): PiListingScope {
  return { cwds: new Set(sessionCwds(project)), recordSessionIds: new Set(project.recordSessionIds ?? []), includeUnstarted: Boolean(project.includeUnstarted) };
}

/**
 * Whether a listing can leave a transcript out without opening it. All of a node's Pi
 * transcripts share one folder, so a project's listing would otherwise open every other
 * project's too. Background runs say so in their file name, and they are never listed. A
 * transcript's working folder is in its first line and never changes, so one read before
 * (kept in memory or in node.db) says which project it belongs to.
 */
function piTranscriptOutsideListing(filePath: string, scope: PiListingScope): boolean {
  if (isInternalSession(piSessionIdFromFileName(path.basename(filePath)))) return true;
  let known = piTranscriptSummaryCache.get(filePath);
  if (!known) {
    known = storedPiSummary(filePath);
    if (known) piTranscriptSummaryCache.set(filePath, known);
  }
  return Boolean(known && !scope.cwds.has(known.cwd) && !scope.recordSessionIds.has(`pi:${known.id}`));
}

export async function listPiSessions(project: SessionProjectPaths & { historyDays?: number; includedSessionPaths?: string[]; includedSessionIds?: string[] }): Promise<SessionSummary[]> {
  const scope = piListingScope(project);
  const candidates = (await piSessionFiles(project)).filter((filePath) => !piTranscriptOutsideListing(filePath, scope));
  const summaries = await mapWithConcurrency(await piFilesInHistory(project, candidates, true), PI_LIST_CONCURRENCY, (filePath) => summarizePiTranscript(filePath, scope, true));
  return summaries.filter((session): session is SessionSummary => session !== null);
}

function piMessageActivity(record: UnknownRecord): string | undefined {
  if (record.type !== "message") return undefined;
  const message = asRecord(record.message);
  if (!["user", "assistant"].includes(String(message.role))) return undefined;
  if (typeof message.timestamp === "number") return new Date(message.timestamp).toISOString();
  return typeof record.timestamp === "string" ? record.timestamp : undefined;
}

interface PiTranscriptSummaryState {
  identity: string;
  size: number;
  offset: number;
  tail: Buffer;
  id: string;
  cwd: string;
  name: string;
  firstMessage: string;
  createdAt: string;
  updatedAt: string;
  modifiedAt: string;
  parentSessionPath?: string;
}

const PI_SUMMARY_TAIL_BYTES = 512;
const piTranscriptSummaryCache = new Map<string, PiTranscriptSummaryState>();
/** The file as it was when its kept summary was read: identity, size, modification and status change times. */
const piTranscriptStamps = new Map<string, string>();
function piTranscriptStamp(info: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}

/** Bump when the summary fields or how they are derived change, so old stored ones are ignored. */
const PI_SUMMARY_KIND = "pi-summary-v1";
/** The stored summary for a file this process has not read yet, so a restart resumes from it. */
function storedPiSummary(file: string): PiTranscriptSummaryState | undefined {
  const stored = storedTranscriptSummary<Omit<PiTranscriptSummaryState, "tail"> & { tail: string }>(PI_SUMMARY_KIND, file);
  return stored ? { ...stored, tail: Buffer.from(stored.tail, "base64") } : undefined;
}

function isPiSetupPrompt(text: string): boolean {
  const startPrompt = getSettings().conversationCommands.start.prompt.trim();
  return Boolean(startPrompt) && text === startPrompt;
}

function applyPiSummaryRecords(state: PiTranscriptSummaryState, records: UnknownRecord[]): void {
  for (const record of records) {
    if (record.type === "session_info") state.name = typeof record.name === "string" ? record.name.trim() : "";
    if (!state.firstMessage && record.type === "message" && asRecord(record.message).role === "user") {
      const prompt = stripScheduledPromptMarker(textFromMessage(record.message)).trim();
      if (!isPiSetupPrompt(prompt)) state.firstMessage = prompt;
    }
    const activity = piMessageActivity(record);
    if (activity && activity > state.updatedAt) state.updatedAt = activity;
  }
}

async function readPiBytes(file: Awaited<ReturnType<typeof open>>, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(end - start);
  let total = 0;
  while (total < buffer.length) {
    const { bytesRead } = await file.read(buffer, total, buffer.length - total, start + total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

function completedPiBytes(buffer: Buffer): number {
  const lineEnd = buffer.lastIndexOf(10) + 1;
  const tail = buffer.toString("utf8", lineEnd);
  if (!tail.trim()) return lineEnd;
  try { JSON.parse(tail); return buffer.length; }
  catch (error) { if (error instanceof SyntaxError) return lineEnd; throw error; }
}

function newPiSummaryState(header: UnknownRecord, identity: string, birthtime: Date, mtime: Date): PiTranscriptSummaryState {
  return {
    identity, size: 0, offset: 0, tail: Buffer.alloc(0), id: header.id as string,
    cwd: path.resolve(header.cwd as string), name: "", firstMessage: "",
    createdAt: typeof header.timestamp === "string" ? header.timestamp : birthtime.toISOString(),
    updatedAt: typeof header.timestamp === "string" ? header.timestamp : "",
    modifiedAt: mtime.toISOString(),
    ...(typeof header.parentSession === "string" ? { parentSessionPath: header.parentSession } : {}),
  };
}

async function readPiSummaryState(filePath: string, shared = false): Promise<PiTranscriptSummaryState | null> {
  const resolved = path.resolve(filePath);
  // A transcript nothing has written to or touched since it was last read is not opened again: listings summarize
  // every transcript they keep, and a project's records can name a thousand written elsewhere. The status change
  // time is part of the check because a rewrite can keep the size and put the modification time back.
  const kept = piTranscriptSummaryCache.get(resolved);
  if (kept && piTranscriptStamps.get(resolved) === piTranscriptStamp(await (shared ? listingStat : stat)(resolved))) return kept;
  const file = await open(resolved, "r");
  try {
    const info = await file.stat();
    const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
    const cached = piTranscriptSummaryCache.get(resolved) ?? storedPiSummary(resolved);
    const appendCandidate = cached?.identity === identity && info.size >= cached.size;
    const verificationStart = appendCandidate ? cached.offset - cached.tail.length : 0;
    let buffer = await readPiBytes(file, verificationStart, info.size);
    const appended = Boolean(appendCandidate && buffer.subarray(0, cached!.tail.length).equals(cached!.tail));
    if (!appended && verificationStart) buffer = await readPiBytes(file, 0, info.size);
    const prefixBytes = appended ? cached!.tail.length : 0;
    const newBytes = buffer.subarray(prefixBytes);
    const completeBytes = completedPiBytes(newBytes);
    const records = completeBytes ? parseJsonlSkippingDamage(newBytes.toString("utf8", 0, completeBytes), resolved) as UnknownRecord[] : [];
    const header = appended ? undefined : records.shift();
    if (!appended && (header?.type !== "session" || typeof header.id !== "string" || typeof header.cwd !== "string")) return null;
    const state = appended ? { ...cached! } : newPiSummaryState(header!, identity, info.birthtime, info.mtime);
    const completedEnd = prefixBytes + completeBytes;
    state.identity = identity;
    state.size = (appended ? verificationStart : 0) + buffer.length;
    state.offset = (appended ? state.offset : 0) + completeBytes;
    state.modifiedAt = info.mtime.toISOString();
    if (completeBytes) state.tail = Buffer.from(buffer.subarray(Math.max(0, completedEnd - PI_SUMMARY_TAIL_BYTES), completedEnd));
    applyPiSummaryRecords(state, records);
    piTranscriptSummaryCache.set(resolved, state);
    piTranscriptStamps.set(resolved, piTranscriptStamp(info));
    if (!cached || cached.identity !== state.identity || cached.size !== state.size || cached.modifiedAt !== state.modifiedAt) {
      storeTranscriptSummary(PI_SUMMARY_KIND, resolved, { ...state, tail: state.tail.toString("base64") });
    }
    return state;
  } finally {
    await file.close();
  }
}

async function summarizePiTranscript(filePath: string, scope: PiListingScope, shared = false): Promise<SessionSummary | null> {
  let state: PiTranscriptSummaryState | null;
  try {
    state = await readPiSummaryState(filePath, shared);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      piTranscriptSummaryCache.delete(path.resolve(filePath));
      piTranscriptStamps.delete(path.resolve(filePath));
      forgetTranscriptSummary(PI_SUMMARY_KIND, path.resolve(filePath));
      return null;
    }
    throw error;
  }
  // Opening a new chat writes only the automatic setup command. It is not a
  // conversation until the user has supplied a real prompt, but it can still be opened.
  if (!state || (!state.firstMessage && !scope.includeUnstarted) || isInternalSession(state.id, state.firstMessage)
    || (!scope.cwds.has(state.cwd) && !scope.recordSessionIds.has(`pi:${state.id}`))) return null;
  return {
    id: state.id,
    path: filePath,
    harnessId: "pi",
    agentId: "pi",
    agentLabel: "Pi",
    title: state.name || state.firstMessage.slice(0, 80) || "Untitled Pi session",
    createdAt: state.createdAt,
    updatedAt: state.updatedAt || state.modifiedAt,
    firstMessage: state.firstMessage || undefined,
    parentSessionPath: state.parentSessionPath,
  };
}

export async function refreshPiSessions(project: SessionProjectPaths & { historyDays?: number; includedSessionPaths?: string[]; includedSessionIds?: string[] }, previous: SessionSummary[], changedFiles: string[]): Promise<SessionSummary[]> {
  if (!changedFiles.length) return listPiSessions(project);
  const changed = new Set(changedFiles.map((filePath) => path.resolve(filePath)));
  const retained = previous.filter((session) => !changed.has(path.resolve(session.path)));
  const scope = piListingScope(project);
  const selected = await piFilesInHistory(project, [...changed].filter((filePath) => !piTranscriptOutsideListing(filePath, scope)));
  const refreshed = await mapWithConcurrency(selected, PI_LIST_CONCURRENCY, (filePath) => summarizePiTranscript(filePath, scope));
  return [...retained, ...refreshed.filter((session): session is SessionSummary => Boolean(session))];
}

export { isPermissionSafeguardExtension, sessionSafeguardsEnabled, sessionToolSelection } from "./pi-session-core.js";

/** Unassigned worker catalogs have no sign-in. Native Pi auth is never app authority. */
export async function nodePiCredential(_providerId: string): Promise<ReturnType<typeof readStoredCredential>> {
  return undefined;
}

export async function nodePiCredentialList(): Promise<Array<{ providerId: string; type: string }>> {
  return [];
}

/**
 * Team work runs as the picked assistant's owner, so the owner's MCP servers, sign-ins and
 * credentials load exactly as in the assistant's own conversations.
 */
function asTeamMember<T>(projectId: string, conversationId: string | undefined, work: () => T): T {
  const assistantId = teamAssistantForConversation(projectId, conversationId);
  if (!assistantId || actingAccount()) return work();
  const owner = (settingsDatabase().prepare('SELECT account_id accountId FROM personal_assistants WHERE id=?').get(assistantId) as { accountId: string } | undefined)?.accountId;
  const user = owner && listLocalUsers().find(entry => entry.accountId === owner && !entry.disabled);
  if (!user) throw new Error("The team member's owner account is unavailable");
  return runAsAccount({ accountId: user.accountId, userId: user.userId, username: user.username, email: user.email, role: user.role, isRemoteLogin: false, homeNodeId: null }, work);
}

export function piSessionHooks(options: PiSessionOptions): PiCoreHooks {
  const conversation = (sessionId: string): SecretConversation => ({ engine: "pi", sessionId });
  const credentials = (sessionId: string, conversationId: string): PiCredentials => asTeamMember(options.projectId, conversationId, () => {
    try {
      if (isTeamMemorySession(options.projectId, conversationId)) return { environment: {}, capabilityEnvironment: {}, credentialContext: '' };
      return {
        environment: agentEnvironment(options.projectId, conversation(sessionId)),
        capabilityEnvironment: agentCapabilityEnvironment(options.projectId, "pi", conversationId, conversation(sessionId)),
        credentialContext: agentCredentialContext(options.projectId, conversation(sessionId)),
      };
    } catch (error) {
      // GitHub refusing or not answering is shown to the person in the failed turn; it is not a fault to report.
      if (error instanceof GithubAppTokenError) console.warn(`Pi credential refresh failed in ${sessionId}: ${error.message}`);
      // Pi turns this exception into an assistant message and drops its original stack.
      else console.error(`Pi credential refresh failed in ${sessionId}`, error);
      throw error;
    }
  });
  return {
    conversationId: async (sessionId) => options.conversationId
      ?? (await getConversationRecord(options.projectId, "pi", sessionId))?.conversationId
      ?? sessionId,
    persistAccounts: (sessionId) => persistConversationSecretAccounts("pi", sessionId, options.conversation?.accountIds ?? []),
    credentials: async (sessionId, conversationId) => {
      return credentials(sessionId, conversationId);
    },
    credentialsNow: credentials,
    resources: (conversationId) => asTeamMember(options.projectId, conversationId, async () => {
      if (isTeamMemorySession(options.projectId, conversationId)) return { isolatedTeam: true, strictResourceIsolation: true, managedMcpServers: [], packagesFile: '', extensions: [], prompts: [], themes: [], agentsFiles: [], skillRoots: [], managedSkillRoot: '', blockedSkillNames: [] };
      await prepareClusterPolicySkills(options.projectId, "pi");
      const strict = getSettings().strictResourceIsolation;
      const configured = withProjectFolderResources(getScopedResourcePaths(options.projectId, conversationId, "pi"), options.cwd);
      const memory = strict ? await prepareProjectMemory(options.projectId, conversationId) : undefined;
      const instructions = agentInstructionFiles(agentResourcePaths(), "pi", { cwd: options.cwd, rules: [...configured.global.rules, ...configured.project.rules], memory });
      const resources = piAgentResourcePaths(undefined, configured);
      const scope = { projectId: options.projectId, conversationId };
      const blocked = blockedSkillNames("pi", scope);
      const account = actingAccount();
      const policy = account ? await (await import("./personal-assistants.js")).personalAssistantSettings(account.accountId, options.projectId, "pi", conversationId) : undefined;
      // Everything below is synchronous: one pass reads the shared resource state once.
      return withResourcePass(() => {
      const native = Object.fromEntries(Object.entries(activeMcpServers("pi", nativeMcpServerConfigs(), options.projectId))
        .filter(([name]) => !policy || policy.mcpServerNames === null || policy.mcpServerNames.includes(name))) as Record<string, ManagedMcpServer>;
      const managed = activeMcpServers("pi", managedMcpBridgeConfigs(), options.projectId);
      assertClusterResourcesPresent(options.projectId, "pi", "mcp", [...Object.keys(native), ...Object.keys(managed)]);
      assertClusterResourcesPresent(options.projectId, "pi", "plugins", []);
      return {
        strictResourceIsolation: strict,
        managedMcpServers: Object.keys(managed),
        ...(account ? { nativeMcp: { accountId: account.accountId, servers: native } } : {}),
        packagesFile: agentResourcePaths().piPackages,
        extensions: resources.extensions,
        prompts: resources.prompts,
        themes: resources.themes,
        agentsFiles: [...instructions.map((file) => ({ path: file.path, content: file.content })), ...agentCapabilityInstructionFiles(options.projectId, conversationId)],
        // Strict isolation already brings `.pi/skills` in with the rest of the project folder.
        skillRoots: [...clusterPolicySkillPaths(options.projectId, "pi").map(root => activeSkillRoot("pi", root, scope)), activeSkillRoot("pi", undefined, scope), ...configured.global.skills.map((root) => activeSkillRoot("pi", root, scope)), ...(strict ? [] : [activeSkillRoot("pi", path.join(options.cwd, ".pi", "skills"), scope)]), ...configured.project.skills.map((root) => activeSkillRoot("pi", root, scope))],
        managedSkillRoot: agentResourcePaths().sharedSkills,
        blockedSkillNames: blocked,
      };
      });
    }),
    guardian: async (conversationId, request) => {
      const { checkGuardian } = await import("./guardian/check.js");
      const { guardianRequestSchema } = await import("./guardian/rules.js");
      return checkGuardian({ projectId: options.projectId, conversationId, harness: "pi", cwd: options.cwd, canReplaceTool: true }, guardianRequestSchema.parse(request));
    },
  };
}

export async function createPiSession(options: PiSessionOptions): Promise<PiSessionHandle> {
  await ensurePiProviderCatalog();
  const profiles = await import("./provider-profiles/service.js");
  const { useProviderProfile } = await import("./provider-profiles/execution.js");
  const hooks = piSessionHooks(options);
  let conversationId = options.conversationId ?? options.sessionId;
  const logicalId = hooks.conversationId;
  hooks.conversationId = async (id) => (conversationId = await logicalId(id));
  let selected: import("./provider-profiles/store.js").ProviderProfile | undefined;
  hooks.modelCredential = async (provider) => {
    if (!selected) return nodePiCredential(provider);
    if (selected.provider === "pi") return (await import("./provider-profiles/pi-credentials.js")).piProfileCredential(selected, provider);
    const providerId = selected.provider === "claude" ? "anthropic" : "openai-codex";
    if (provider !== providerId) throw new Error("Selected pool profile does not match the Pi model provider");
    return profiles.profileAccessCredential(selected);
  };
  hooks.modelProfileIsolated = async () => true;
  // A page on another machine opens a team conversation without an account; its turns run on the assistant owner's pool.
  hooks.modelFromPool = async () => asTeamMember(options.projectId, conversationId, () => profiles.piTurnsOnPool(options.projectId, conversationId));
  hooks.modelCredentialList = async () => {
    if (selected?.provider === "pi") return (await (await profiles.profileModelRuntime(selected)).listCredentials()).map(({ providerId, type }) => ({ providerId, type }));
    const entries = await nodePiCredentialList() as Array<{ providerId: string; type: "oauth" | "api_key" }>;
    if (!selected) return entries;
    const providerId = selected.provider === "claude" ? "anthropic" : "openai-codex";
    return [...entries.filter((entry) => entry.providerId !== providerId), { providerId, type: "oauth" }];
  };
  // Guardian's input check makes Pi drop a withheld message silently; the runtime turns the refusal recorded here into an error.
  // It runs only during a prompt, after `handle` below is set.
  const checkGuardian = hooks.guardian!;
  hooks.guardian = async (id, request) => {
    const message = request.kind === "outgoing" && request.source === "the user's message";
    try {
      const verdict = await checkGuardian(id, request);
      if (message && verdict.action === "block") handle.withheldMessage = verdict.reason;
      return verdict;
    } catch (error) {
      if (message) handle.withheldMessage = `Guardian could not check this, so it was withheld. ${(error as Error).message}`;
      throw error;
    }
  };
  selected = await profiles.bootstrapPiProfile(options.projectId, conversationId);
  // A profile's own sign-ins decide its models, and a transcript keeps its own.
  const defaults = selected || options.sessionPath ? piSessionDefaults() : await runnablePiDefault(piSessionDefaults());
  if (!selected && modelRuntime.getRegisteredProviderIds().some((id) => modelRuntime.getRegisteredNativeProvider(id)?.refreshModels)) {
    const initial = options.sessionPath ? SessionManager.open(options.sessionPath, piSessionPath(), options.cwd).buildSessionContext().model : defaults;
    if (initial && modelRuntime.getRegisteredNativeProvider(initial.provider)?.refreshModels && !await hooks.modelFromPool()) {
      selected = await profiles.projectProviderProfile(options.projectId, conversationId, initial.provider, "pi");
    }
  }
  const runtime = currentRuntime();
  // An automation on AgentCore runs the Pi worker in its microVM; the conversation, sign-ins and pools stay on this node.
  const agentcore = remoteRunFor(options.projectId, options.sessionId);
  const handle = agentcore
    ? await (await import("./harnesses/pi/remote.js")).createRemotePiSession(options, REMOTE_ACCOUNT, hooks, defaults, agentcore)
    : runtime.name
    ? await (await import("./harnesses/pi/remote.js")).createRemotePiSession(options, runtime, hooks, defaults)
    : await createCoreSession(await createSessionModelRuntime(hooks.modelCredential, hooks.modelCredentialList, hooks.modelProfileIsolated), {
      cwd: options.cwd, agentDir: getAgentDir(), sessionRoot: piSessionPath(), sessionPath: options.sessionPath,
      sessionId: options.sessionId, safeguardsEnabled: options.safeguardsEnabled, defaults,
    }, hooks);
  selected = undefined;
  handle.modelFromPool = hooks.modelFromPool;
  handle.withModelProfile = async (provider, work) => {
    const previous = selected;
    selected = await profiles.projectProviderProfile(options.projectId, conversationId, provider, "pi");
    try {
      if (selected?.provider === "pi") {
        if (!await (await import("./provider-profiles/pi-credentials.js")).piProfileCredential(selected, provider)) {
          throw new (await import("./provider-profiles/pool-execution.js")).PoolAttemptFailure("unavailable", false, `Configure ${provider} in Pi profile ${selected.label} on this node. No other account was used.`);
        }
      } else if (selected) await profiles.profileAccessCredential(selected);
      return await useProviderProfile(selected, work);
    } finally { selected = previous; }
  };
  return handle;
}

export function piSessionDefaults(): PiCoreInputs["defaults"] {
  const defaults = getSettings().conversationDefaults.pi;
  return { provider: defaults.provider, modelId: defaults.modelId, thinkingLevel: defaults.thinkingLevel as AgentSession["thinkingLevel"] };
}

/** The Pi default while it can run here, else Pi's best model that can: a new conversation never opens on an unavailable one. */
export async function runnablePiDefault<T extends { provider: string; modelId: string; thinkingLevel: string }>(saved: T): Promise<T> {
  if (await modelIsRunnable(saved.provider, saved.modelId)) return saved;
  const best = preferredModel(await availableModelsWithProfiles());
  if (!best) return saved;
  const levels = thinkingLevels(best);
  const thinkingLevel = levels.includes(saved.thinkingLevel) ? saved.thinkingLevel : levels.includes("medium") ? "medium" : levels[0];
  return { ...saved, provider: String(best.provider), modelId: best.id, thinkingLevel };
}

export async function reloadPiAuth(): Promise<void> {
  await ensurePiProviderCatalog();
  await modelRuntime.getAvailable();
}

export function eventPayload(event: AgentSessionEvent): UnknownRecord {
  const record = asRecord(event);
  if (event.type === "message_update") {
    const assistantEvent = asRecord(record.assistantMessageEvent);
    if (assistantEvent.type === "text_delta") {
      return { type: "textDelta", text: String(assistantEvent.delta ?? "") };
    }
    if (assistantEvent.type === "thinking_delta") {
      return { type: "thinkingDelta", text: String(assistantEvent.delta ?? "") };
    }
    if (assistantEvent.type === "thinking_start") {
      return { type: "thinkingStart" };
    }
    if (assistantEvent.type === "thinking_end") {
      return { type: "thinkingEnd" };
    }
  }

  if (event.type === "tool_execution_start") {
    const toolName = String(record.toolName ?? "tool");
    return {
      type: "toolStart",
      toolCallId: String(record.toolCallId ?? "tool"),
      toolName,
      args: record.args,
      toolTarget: toolTarget(toolName, record.args),
    };
  }

  if (event.type === "tool_execution_update") {
    return {
      type: "toolUpdate",
      toolCallId: String(record.toolCallId ?? "tool"),
      toolName: String(record.toolName ?? "tool"),
      text: textFromToolPayload(record.partialResult),
    };
  }

  if (event.type === "tool_execution_end") {
    return {
      type: "toolEnd",
      toolCallId: String(record.toolCallId ?? "tool"),
      toolName: String(record.toolName ?? "tool"),
      text: textFromToolPayload(record.result),
      isError: Boolean(record.isError),
    };
  }

  if (event.type === "message_end" || event.type === "turn_end") {
    const message = asRecord(record.message);
    if (typeof message.errorMessage === "string" && message.errorMessage) {
      return { type: "assistantError", error: message.errorMessage };
    }
    if (event.type === "message_end" && message.role === "assistant") {
      const text = textFromMessage(message);
      if (text) return { type: "assistantFinal", text };
    }
  }

  if (event.type === "agent_start" || event.type === "agent_end") {
    return { type: event.type };
  }

  if (event.type === "session_info_changed") {
    return { type: "sessionInfoChanged", name: record.name };
  }

  if (event.type === "thinking_level_changed") {
    return { type: "thinkingLevelChanged", level: record.level };
  }

  if (event.type === "queue_update") {
    const steering = Array.isArray(record.steering) ? record.steering.length : 0;
    const followUp = Array.isArray(record.followUp) ? record.followUp.length : 0;
    return { type: "queueUpdate", pending: steering + followUp };
  }

  return { type: event.type };
}
