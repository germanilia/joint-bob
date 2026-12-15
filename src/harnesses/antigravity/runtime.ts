import { remoteRunFor } from "../../agentcore/runs.js";
import { isAntigravityGoogleModel } from "./model-policy.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { isInternalSession } from "../../internal-sessions.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { agentCapabilityEnvironment, agentCapabilityInstructionFiles } from "../../agent-capabilities.js";
import { agentEnvironment, persistConversationSecretAccounts } from "../../secrets.js";
import { buildHandoffContext, stripHandoffEnvelope } from "../../handoff-context.js";
import { getSettings } from "../../settings.js";
import type { ChatMessage, ModelSummary, SessionStatus } from "../../types.js";
import { antigravityPermission, guardAntigravityPrompt } from "../../guardian/antigravity.js";
import type { GuardianIdentity } from "../../guardian/check.js";
import { stopProcessGroup } from "../process-lifecycle.js";
import type { HarnessEvent, HarnessModelSettings, HarnessOpenOptions, HarnessPrompt, HarnessRuntime, HarnessSession, HarnessTool } from "../runtime.js";
import { antigravityConfigOptions, antigravityThinkingLevels, applyAntigravitySettings, checkAntigravityExecutable, probeAntigravity } from "./models.js";
import { appendAntigravityRecord, initializeAntigravitySession, readAntigravitySession } from "./storage.js";
import { AntigravityRpcError, createAntigravityConnection } from "./transport.js";
import { spawnAntigravity, antigravityEnvironment } from "./process.js";
import { antigravityLogins } from "./login.js";
import { antigravityResources, type AntigravityMcpServer } from "./resources.js";
import { assertClusterResourceSupport } from "../../cluster-agent-resources.js";
import { ProfileSignInRejected, projectProviderProfile } from "../../provider-profiles/service.js";
import { useProviderProfile } from "../../provider-profiles/execution.js";
import type { ProviderProfile } from "../../provider-profiles/store.js";
import { actingAccount } from "../../account-context.js";
import { adminAccountId } from "../../ownership.js";
import { listAccessibleProviderProfiles } from "../../provider-profiles/store.js";
import { antigravityProfileLoginState, prepareAntigravityProfile } from "../../antigravity-profiles/native.js";

type Listener = (event: HarnessEvent) => void;
type JsonObject = Record<string, unknown>;
type Connection = ReturnType<typeof createAntigravityConnection>;
type ToolCall = { title: string; toolName: string; rawInput: unknown; startedAt: number };
const toolCategories = ["commands", "file-changes", "other"];
// agy flattens ACP text blocks and clips at 192,000 bytes. Leave room for its own turn framing.
const promptTextBudget = 188_000;

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid Antigravity ACP ${label}`);
  return value as JsonObject;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid Antigravity ACP ${label}`);
  return value;
}

function validate(settings: HarnessModelSettings): void {
  if (settings.provider !== "antigravity") throw new Error("Provider must be antigravity");
  if (!settings.modelId.trim() || settings.modelId.length > 300) throw new Error("Google Antigravity model ID must be between 1 and 300 characters");
  if (settings.modelId !== "default" && !isAntigravityGoogleModel(settings.modelId)) throw new Error("Antigravity only supports Google models");
  if (!antigravityThinkingLevels.includes(settings.reasoning)) throw new Error("Google Antigravity thinking level is not supported");
  if (settings.enabledTools?.some((name) => !toolCategories.includes(name))) throw new Error("Unknown Google Antigravity tool category");
}

function defaultSettings(): HarnessModelSettings {
  const selected = getSettings().conversationDefaults.antigravity;
  return { provider: "antigravity", modelId: selected.modelId, reasoning: selected.thinkingLevel };
}

function loginProblem(error: unknown, profile?: ProviderProfile): string | undefined {
  if (!(error instanceof Error) || !error.message.includes("Authentication required")) return undefined;
  return profile
    ? `Google Antigravity profile ${profile.label} is not signed in on this node. Open Settings > Connections and sign in to that profile.`
    : "Google Antigravity is not signed in on this node. Open Settings > Harnesses > Google Antigravity and sign in with Google.";
}

const QUOTA_NOTICE = /(?:^|\n)[ \t]*(?:⚠️?[ \t]*)?((?:individual |team |project )?quota reached\b[^\n]*)\s*$/i;

/**
 * Antigravity answers a spent quota with a reply, not an error: "⚠ Individual quota reached. Please upgrade your
 * subscription to increase your limits. Resets in 2h55m21s." Taken as the answer, a pool counted it as a success
 * and stopped on Antigravity instead of moving on. This turns it into a usage-limit failure (pool-execution.ts)
 * with an absolute reset time, and returns any text the reply had before the notice.
 * fix: "whatever I select it switches back to Antigravity" (Personal pool, Mac, 2026-12-14).
 */
export function antigravityQuotaNotice(text: string, now = Date.now()): { before: string; message: string } | undefined {
  const match = QUOTA_NOTICE.exec(text);
  if (!match || match[1].length > 300) return undefined;
  const notice = match[1].trim();
  const reset = /resets in\s+(?=\d)(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i.exec(notice);
  const ms = reset ? ((Number(reset[1] ?? 0) * 60 + Number(reset[2] ?? 0)) * 60 + Number(reset[3] ?? 0)) * 1000 : 0;
  const until = ms ? ` Resets at ${new Date(now + ms).toISOString().replace(/\.\d{3}Z$/, "Z")}.` : "";
  const head = /^[^.]*quota reached/i.exec(notice)?.[0] ?? "Quota reached";
  return { before: text.slice(0, match.index).trimEnd(), message: `Google Antigravity usage limit reached (${head}).${until}` };
}

/** A missing sign-in is the person's to fix, so it is a warning, not a fault. */
function turnFailure(error: unknown, profile?: ProviderProfile): Error {
  const problem = loginProblem(error, profile);
  return problem ? new ProfileSignInRejected(problem) : new Error(error instanceof Error ? error.message : String(error));
}

function ownedAntigravityProfiles(): ProviderProfile[] {
  const owner = actingAccount()?.accountId ?? adminAccountId();
  return owner ? listAccessibleProviderProfiles(owner, "interactive").filter((profile) => profile.provider === "antigravity") : [];
}

class AntigravitySession implements HarnessSession {
  readonly id: string;
  private aliasFile: string | undefined;
  private nativeSessionId: string | null = null;
  private transcript: ChatMessage[] = [];
  private config: HarnessModelSettings;
  private title: string | undefined;
  private handoffPending = false;
  private enabledTools: string[] | undefined;
  private actualModel: ModelSummary | undefined;
  private availableThinking = [...antigravityThinkingLevels];
  private readonly listeners = new Set<Listener>();
  private readonly profileContext = new AsyncLocalStorage<ProviderProfile | undefined>();
  private get profile(): ProviderProfile | undefined { return this.profileContext.getStore(); }
  private nativeProfileId: string | null = null;
  private running = false;
  private replaying = false;
  private cancelRequested = false;
  private started = false;
  private replied = false;
  private assistant = "";
  private currentInput: HarnessPrompt | undefined;
  private child: ChildProcessWithoutNullStreams | undefined;
  private connection: Connection | undefined;
  private readonly toolCalls = new Map<string, ToolCall>();
  private writes: Promise<void> = Promise.resolve();
  private writeFailure: unknown;

  constructor(private readonly options: HarnessOpenOptions) {
    this.id = options.sessionId;
    this.aliasFile = options.sessionPath?.replace(/^antigravity:/, "");
    this.config = options.sessionPath ? { provider: "antigravity", modelId: "default", reasoning: "medium" } : defaultSettings();
  }

  async load(): Promise<void> {
    if (!this.aliasFile) return;
    const stored = await readAntigravitySession(this.aliasFile);
    this.transcript = stored.messages;
    this.nativeSessionId = stored.nativeSessionId;
    this.nativeProfileId = stored.nativeProfileId;
    this.title = stored.title;
    this.handoffPending = stored.handoffPending;
    this.config = { provider: "antigravity", modelId: stored.modelId, reasoning: antigravityThinkingLevels.includes(stored.reasoning) ? stored.reasoning : "high" };
    this.enabledTools = stored.enabledTools;
  }

  get file(): string | undefined { return this.aliasFile ? `antigravity:${this.aliasFile}` : undefined; }
  get messages(): ChatMessage[] { return this.transcript; }

  status(): SessionStatus {
    return {
      sessionFile: this.file, sessionId: this.id, sessionName: this.title,
      model: this.actualModel ?? { provider: "antigravity", id: this.config.modelId, label: this.config.modelId === "default" ? "Antigravity default" : this.config.modelId },
      thinkingLevel: this.config.reasoning, availableThinkingLevels: this.availableThinking,
      isStreaming: this.running, isCompacting: false, isRetrying: false, isBashRunning: false,
      pendingMessageCount: 0, messageCount: this.transcript.length,
      activeTools: this.enabledTools ?? toolCategories, promptTemplates: [],
    };
  }

  isBusy(): boolean { return this.running; }
  queuedPrompts(): string[] { return []; }
  settings(): HarnessModelSettings { return { ...this.config, ...(this.enabledTools === undefined ? {} : { enabledTools: [...this.enabledTools] }) }; }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: HarnessEvent): void { for (const listener of this.listeners) listener(event); }

  private identity(): GuardianIdentity {
    return { projectId: this.options.projectId, conversationId: isInternalSession(this.id) ? this.id : this.options.conversationId ?? this.id, harness: "antigravity", cwd: this.options.cwd, canReplaceTool: false };
  }

  private async withProfile<T>(work: () => Promise<T>): Promise<T> {
    const profile = await projectProviderProfile(this.options.projectId, this.options.conversationId ?? this.id, "antigravity", "antigravity");
    return useProviderProfile(profile, () => this.profileContext.run(profile, async () => {
      if (antigravityLogins.busy(profile)) throw new Error("Finish Google Antigravity sign-in before starting a turn");
      // fix: a signed-out profile is the person's to sign in again, not a fault, so it is a warning and no error report (Mac, 2026-12-08).
      if (profile && !(await antigravityProfileLoginState(profile)).signedIn) throw new ProfileSignInRejected(`Sign in to Antigravity profile ${profile.label} on this node. No other account was used.`);
      return work();
    }));
  }

  private async environment(): Promise<NodeJS.ProcessEnv> {
    const conversation = { engine: "antigravity", sessionId: this.id };
    const environment = {
      ...process.env,
      ...agentEnvironment(this.options.projectId, conversation),
      ...agentCapabilityEnvironment(this.options.projectId, "antigravity", this.options.conversationId ?? this.id, conversation),
    };
    return this.profile ? antigravityEnvironment(environment, await prepareAntigravityProfile(this.profile)) : environment;
  }

  async preflight(): Promise<void> { return this.withProfile(() => this.checkReady()); }

  async checkpointPoolAttempt(): Promise<unknown> {
    if (this.running) throw new Error("Cannot checkpoint a busy Google Antigravity session");
    await this.finishWrites();
    let aliasContents: Buffer | null = null;
    if (this.aliasFile) {
      try { aliasContents = await readFile(this.aliasFile); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return {
      aliasFile: this.aliasFile, aliasContents, nativeSessionId: this.nativeSessionId, nativeProfileId: this.nativeProfileId,
      transcript: structuredClone(this.transcript), title: this.title, handoffPending: this.handoffPending,
      config: structuredClone(this.config), enabledTools: this.enabledTools ? [...this.enabledTools] : undefined,
      actualModel: this.actualModel ? structuredClone(this.actualModel) : undefined, availableThinking: [...this.availableThinking],
    };
  }

  async restorePoolAttempt(checkpoint: unknown): Promise<void> {
    if (this.running) throw new Error("Cannot restore a busy Google Antigravity session");
    await this.finishWrites();
    const value = checkpoint as {
      aliasFile: string | undefined; aliasContents: Buffer | null; nativeSessionId: string | null; nativeProfileId: string | null;
      transcript: ChatMessage[]; title: string | undefined; handoffPending: boolean; config: HarnessModelSettings;
      enabledTools: string[] | undefined; actualModel: ModelSummary | undefined; availableThinking: string[];
    };
    if (!value.aliasFile) {
      if (this.aliasFile) await rm(this.aliasFile, { force: true });
    } else if (value.aliasContents) {
      await writeFile(value.aliasFile, value.aliasContents);
    } else {
      await rm(value.aliasFile, { force: true });
    }
    if (this.aliasFile && this.aliasFile !== value.aliasFile) await rm(this.aliasFile, { force: true });
    this.aliasFile = value.aliasFile;
    this.nativeSessionId = value.nativeSessionId;
    this.nativeProfileId = value.nativeProfileId;
    this.transcript = structuredClone(value.transcript);
    this.title = value.title;
    this.handoffPending = value.handoffPending;
    this.config = structuredClone(value.config);
    this.enabledTools = value.enabledTools ? [...value.enabledTools] : undefined;
    this.actualModel = value.actualModel ? structuredClone(value.actualModel) : undefined;
    this.availableThinking = [...value.availableThinking];
  }

  private async checkReady(): Promise<void> {
    assertClusterResourceSupport(this.options.projectId);
    const environment = await this.environment(), home = this.profile ? environment.HOME : undefined;
    await checkAntigravityExecutable(this.options.cwd, environment, home);
    try { await probeAntigravity(this.options.cwd, environment, home); }
    catch (error) { throw turnFailure(error, this.profile); }
  }

  async prompt(input: HarnessPrompt): Promise<void> { return this.withProfile(() => this.promptWithProfile(input)); }

  private async promptWithProfile(input: HarnessPrompt): Promise<void> {
    if (this.running) throw new Error("Google Antigravity session is busy");
    this.running = true;
    this.currentInput = input;
    this.started = false;
    this.replied = false;
    this.assistant = "";
    this.cancelRequested = false;
    this.toolCalls.clear();
    this.emit({ type: "agent_start" });
    let failure: unknown;
    let instructionDir: string | undefined;
    try {
      const resources = await antigravityResources(this.options);
      this.throwIfCancelled();
      await this.startProcess();
      await this.initializeNativeSession(resources.mcpServers);
      const text = await guardAntigravityPrompt(this.identity(), input.text);
      const expanded = this.handoffPending ? `${buildHandoffContext(this.transcript)}${text}` : text;
      const bytes = Buffer.byteLength(expanded);
      const tooLarge = () => new Error("Google Antigravity prompt is too large to send intact. Shorten it or attach the long text as a file.");
      if (bytes > promptTextBudget) throw tooLarge();
      const capabilities = agentCapabilityInstructionFiles(this.options.projectId, this.options.conversationId ?? this.id);
      let instructions = `${[...resources.instructions, ...capabilities.map((file) => file.content)].join("\n\n")}\n\n`;
      if (bytes + Buffer.byteLength(instructions) > promptTextBudget) {
        instructionDir = await mkdtemp(path.join(os.tmpdir(), "joint-bob-agy-"));
        const file = path.join(instructionDir, "instructions.md");
        await writeFile(file, instructions, { mode: 0o600 });
        await remoteRunFor(this.options.projectId, this.id)?.putMapped([{ local: file, remote: file }]);
        instructions = `Read the complete Joint Bob instructions from ${JSON.stringify(file)} before acting on the request below. Read in ranges if needed. If you cannot read the entire file, stop and report why.\n\n`;
        if (bytes + Buffer.byteLength(instructions) > promptTextBudget) throw tooLarge();
      }
      await input.beforeStart?.();
      this.throwIfCancelled();
      if (this.child?.pid) input.onProcess?.(this.child.pid);
      const response = object(await this.connection!.request("session/prompt", { sessionId: this.nativeSessionId, prompt: this.promptContent(expanded, input, instructions) }), "prompt response");
      await this.finishPrompt(response);
    } catch (error) {
      this.persistAssistant();
      failure = this.cancelRequested ? new Error("Google Antigravity turn cancelled") : turnFailure(error, this.profile);
    }
    const finishers = [() => this.finishWrites(), () => this.cleanup()];
    if (instructionDir) {
      const dir = instructionDir;
      finishers.push(() => rm(dir, { recursive: true, force: true }));
    }
    for (const finish of finishers) {
      try { await finish(); }
      catch (error) { failure = failure === undefined ? error : new AggregateError([failure, error], "Google Antigravity prompt and cleanup failed"); }
    }
    this.currentInput = undefined;
    this.running = false;
    this.emit({ type: "status", status: this.status() });
    this.emit({ type: "agent_end" });
    if (failure !== undefined) throw failure;
  }

  private promptContent(text: string, input: HarnessPrompt, instructions: string): JsonObject[] {
    const prompt: JsonObject[] = [{ type: "text", text: instructions }, { type: "text", text }];
    for (const image of input.images ?? []) prompt.push({ type: "image", data: image.data, mimeType: image.mimeType });
    return prompt;
  }

  private async startProcess(): Promise<void> {
    const env = await this.environment();
    const profileId = this.profile?.id ?? null;
    if (this.nativeProfileId !== profileId) {
      this.nativeSessionId = null;
      this.handoffPending = this.transcript.length > 0;
    }
    assertClusterResourceSupport(this.options.projectId);
    const args = getSettings().strictResourceIsolation ? ["acp", "--include-default-customizations=false"] : ["acp"];
    this.child = spawnAntigravity(this.options.cwd, args, env, this.profile ? env.HOME : undefined, { projectId: this.options.projectId, sessionId: this.id });
    this.connection = createAntigravityConnection(this.child, (method, params) => this.notification(method, params), (method, params) => this.serverRequest(method, params));
  }

  private async initializeNativeSession(mcpServers: AntigravityMcpServer[]): Promise<void> {
    const initialized = object(await this.connection!.request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "joint-bob", version: "1" },
    }), "initialize response");
    if (initialized.protocolVersion !== 1) throw new Error(`Unsupported Antigravity ACP protocol version: ${String(initialized.protocolVersion)}`);
    const params = { cwd: this.options.cwd, mcpServers };
    const savedId = this.nativeSessionId;
    let loaded: JsonObject | undefined;
    if (savedId) {
      this.replaying = true;
      try {
        loaded = object(await this.connection!.request("session/load", { ...params, sessionId: savedId }), "session response");
      } catch (error) {
        if (!(error instanceof AntigravityRpcError && error.code === -32002 && error.rpcMessage === `Session not found: ${savedId}`)) throw error;
        this.nativeSessionId = null;
        this.handoffPending = this.transcript.length > 0;
      } finally { this.replaying = false; }
    }
    this.throwIfCancelled();
    const response = loaded ?? object(await this.connection!.request("session/new", params), "session response");
    const nativeId = this.nativeSessionId ?? requiredString(response.sessionId, "session ID");
    const options = await applyAntigravitySettings(this.connection!, nativeId, response.configOptions, this.config);
    this.nativeSessionId = nativeId;
    this.applyConfiguration(options);
    if (!loaded) {
      if (!this.aliasFile) this.aliasFile = await initializeAntigravitySession(this.options, this.settings());
      this.nativeProfileId = this.profile?.id ?? null;
      this.queueRecord({ type: "native-session", id: this.nativeSessionId, profileId: this.nativeProfileId, handoffPending: this.handoffPending, timestamp: new Date().toISOString() });
      this.emit({ type: "sessionFile", sessionId: this.id, sessionFile: this.file });
    }
  }

  private applyConfiguration(options: ReturnType<typeof antigravityConfigOptions>): void {
    const model = options.find((option) => option.id === "model")!;
    const selected = model.options.find((choice) => choice.value === model.currentValue);
    this.actualModel = { provider: "antigravity", id: model.currentValue, label: selected?.name ?? model.currentValue };
    const effort = options.find((option) => /effort|reasoning|thinking/i.test(`${option.id} ${option.name}`));
    const levels = effort ? effort.options.map((choice) => choice.value.toLowerCase()).filter((item) => antigravityThinkingLevels.includes(item)) : [];
    this.availableThinking = levels.length ? levels : ["medium"];
    this.emit({ type: "status", status: this.status() });
  }

  private notification(method: string, params: unknown): void {
    if (method !== "session/update" || this.replaying) return;
    const envelope = object(params, "session update envelope");
    if (envelope.sessionId !== this.nativeSessionId) return;
    const update = object(envelope.update, "session update");
    const kind = requiredString(update.sessionUpdate, "session update type");
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const content = object(update.content, "content chunk");
      if (content.type !== "text" || typeof content.text !== "string") return;
      this.markStarted();
      if (kind === "agent_message_chunk") { this.assistant += content.text; this.replied ||= content.text.trim().length > 0; }
      this.emit({ type: kind === "agent_message_chunk" ? "textDelta" : "thinkingDelta", text: content.text });
      return;
    }
    if (kind === "tool_call") { this.handleToolStart(update); return; }
    if (kind === "tool_call_update") { this.handleToolUpdate(update); return; }
    if (["available_commands_update", "current_mode_update", "plan", "user_message_chunk", "config_option_update", "session_info_update"].includes(kind)) return;
  }

  private handleToolStart(update: JsonObject): void {
    const id = requiredString(update.toolCallId, "tool call ID"), title = requiredString(update.title, "tool title");
    const metadata = update._meta === undefined ? undefined : object(update._meta, "tool metadata");
    const toolName = typeof metadata?.toolName === "string" ? metadata.toolName : title;
    this.toolCalls.set(id, { title, toolName, rawInput: update.rawInput, startedAt: Date.now() });
    this.markStarted();
    this.persistAssistant();
    this.emit({ type: "toolStart", toolCallId: id, toolName, title, args: update.rawInput });
  }

  private handleToolUpdate(update: JsonObject): void {
    const id = requiredString(update.toolCallId, "tool call ID"), call = this.toolCalls.get(id);
    if (!call) throw new Error(`Antigravity ACP tool update references unknown call: ${id}`);
    const parts = Array.isArray(update.content) ? update.content.flatMap((value) => {
      const part = object(value, "tool content");
      if (part.type === "diff") return [`${requiredString(part.path, "diff path")}\n${requiredString(part.newText, "diff text")}`];
      if (part.type !== "content") return [];
      const content = object(part.content, "tool content value");
      return content.type === "text" && typeof content.text === "string" ? [content.text] : [];
    }) : [];
    const text = parts.length ? parts.join("\n") : update.rawOutput === undefined ? "" : typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput);
    if (update.status !== "completed" && update.status !== "failed") {
      if (text) this.emit({ type: "toolUpdate", toolCallId: id, toolName: call.toolName, title: call.title, text });
      return;
    }
    const finishedAt = Date.now(), isError = update.status === "failed", durationMs = Math.max(0, finishedAt - call.startedAt);
    this.emit({ type: "toolEnd", toolCallId: id, toolName: call.toolName, title: call.title, text, isError });
    if (!this.currentInput) return;
    const timestamp = new Date(finishedAt).toISOString();
    this.transcript.push({ id: `${this.id}:tool:${this.transcript.length}`, role: "toolResult", toolName: call.toolName, text, timestamp, durationMs, ...(isError ? { isError: true } : {}) });
    this.queueRecord({ type: "tool", toolName: call.toolName, text, durationMs, ...(isError ? { isError: true } : {}), timestamp });
  }

  private async serverRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new Error(`Unsupported Antigravity ACP request: ${method}`);
    const request = object(params, "permission request");
    if (request.sessionId !== this.nativeSessionId) return { outcome: { outcome: "cancelled" } };
    const call = request.toolCall === undefined ? undefined : object(request.toolCall, "permission tool call");
    const id = typeof call?.toolCallId === "string" ? call.toolCallId : undefined;
    return antigravityPermission(this.identity(), request, this.enabledTools, id ? this.toolCalls.get(id) : undefined);
  }

  private markStarted(): void {
    if (this.started) return;
    this.started = true;
    if (this.handoffPending) {
      this.queueRecord({ type: "handoff-completed", timestamp: new Date().toISOString() });
      this.handoffPending = false;
    }
    const text = stripHandoffEnvelope(this.currentInput!.text), timestamp = new Date().toISOString();
    this.transcript.push({ id: `${this.id}:user:${this.transcript.length}`, role: "user", text, timestamp });
    this.queueRecord({ type: "message", role: "user", text, timestamp });
    this.currentInput!.onStarted?.();
  }

  private persistAssistant(): void {
    if (!this.assistant) return;
    const timestamp = new Date().toISOString(), provider = "antigravity", modelId = this.actualModel?.id ?? this.config.modelId;
    this.transcript.push({ id: `${this.id}:assistant:${this.transcript.length}`, role: "assistant", text: this.assistant, timestamp,
      attribution: { harnessId: "antigravity", provider, modelId, reasoning: this.config.reasoning } });
    this.queueRecord({ type: "message", role: "assistant", text: this.assistant, provider, modelId, reasoning: this.config.reasoning, timestamp });
    this.assistant = "";
  }

  private async finishPrompt(response: JsonObject): Promise<void> {
    const reason = requiredString(response.stopReason, "stop reason");
    if (reason === "cancelled") throw new Error("Google Antigravity turn cancelled");
    if (reason !== "end_turn") throw new Error(`Google Antigravity turn failed with stop reason: ${reason}`);
    this.markStarted();
    if (!this.replied) throw new Error("Google Antigravity ended the turn without a reply");
    const quota = antigravityQuotaNotice(this.assistant);
    if (quota) {
      // The notice is not kept as the answer; text written before it is.
      this.assistant = quota.before;
      this.persistAssistant();
      throw new Error(quota.message);
    }
    this.persistAssistant();
    await this.finishWrites();
  }

  private queueRecord(value: JsonObject): void {
    if (!this.aliasFile) throw new Error("Google Antigravity transcript is not initialized");
    this.writes = this.writes.then(() => appendAntigravityRecord(this.aliasFile!, value)).catch((error) => { this.writeFailure = error; });
  }

  private async finishWrites(): Promise<void> {
    await this.writes;
    if (this.writeFailure) throw this.writeFailure;
  }

  private throwIfCancelled(): void { if (this.cancelRequested) throw new Error("Google Antigravity turn cancelled"); }

  private async cleanup(): Promise<void> {
    const child = this.child, connection = this.connection;
    this.child = undefined;
    this.connection = undefined;
    if (!child || !connection) return;
    child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([connection.closed, new Promise<void>((resolve) => { timer = setTimeout(resolve, 5_000); })]); }
    finally { clearTimeout(timer); if (child.pid) await stopProcessGroup(child, "Google Antigravity"); }
  }

  async configure(settings: HarnessModelSettings): Promise<void> {
    if (this.running) throw new Error("Google Antigravity session is busy");
    validate(settings);
    if (this.config.modelId === settings.modelId && this.config.reasoning === settings.reasoning && JSON.stringify(this.enabledTools) === JSON.stringify(settings.enabledTools)) return;
    this.config = { provider: "antigravity", modelId: settings.modelId, reasoning: settings.reasoning };
    this.actualModel = undefined;
    this.enabledTools = settings.enabledTools === undefined ? undefined : [...settings.enabledTools];
    if (this.aliasFile) {
      this.queueRecord({ type: "settings", modelId: settings.modelId, reasoning: settings.reasoning, enabledTools: this.enabledTools, timestamp: new Date().toISOString() });
      await this.finishWrites();
    }
  }

  tools(): HarnessTool[] {
    return toolCategories.map((name) => ({ name, description: name, active: this.enabledTools === undefined || this.enabledTools.includes(name) }));
  }

  async setTools(names: string[]): Promise<void> {
    if (this.running) throw new Error("Google Antigravity session is busy");
    if (names.some((name) => !toolCategories.includes(name))) throw new Error("Unknown Google Antigravity tool category");
    this.enabledTools = [...names];
    if (this.aliasFile) {
      this.queueRecord({ type: "settings", modelId: this.config.modelId, reasoning: this.config.reasoning, enabledTools: this.enabledTools, timestamp: new Date().toISOString() });
      await this.finishWrites();
    }
  }

  async compact(): Promise<void> { throw new Error("Google Antigravity ACP does not support compaction through Joint Bob"); }

  async rename(name: string): Promise<void> {
    if (!name.trim()) throw new Error("Google Antigravity title must not be empty");
    this.title = name.trim();
    if (this.aliasFile) {
      this.queueRecord({ type: "title", title: this.title, timestamp: new Date().toISOString() });
      await this.finishWrites();
    }
  }

  async reload(): Promise<void> {}
  async setSafeguards(): Promise<void> { throw new Error("Google Antigravity does not support Pi safeguards"); }

  async cancel(): Promise<void> {
    if (!this.running) throw new Error("Google Antigravity session is not running");
    this.cancelRequested = true;
    if (this.connection && this.nativeSessionId) this.connection.notify("session/cancel", { sessionId: this.nativeSessionId });
    if (this.child) await stopProcessGroup(this.child, "Google Antigravity");
  }

  async stopForUpdate(): Promise<void> { if (this.child) await stopProcessGroup(this.child, "Google Antigravity"); }
  dispose(): void { if (this.running) throw new Error("Cannot dispose a running Google Antigravity session"); this.listeners.clear(); }
}

const runtime: HarnessRuntime = {
  async open(options) {
    if (!options.sessionPath) await persistConversationSecretAccounts("antigravity", options.sessionId, options.accountIds ?? []);
    const session = new AntigravitySession(options);
    await session.load();
    return session;
  },

  async providers() { return [{ id: "antigravity", label: "Google Antigravity" }]; },
  async validateSettings(settings) { validate(settings); },
  async externalRunning() { return []; },

  async readiness(cwd, env) {
    try { await checkAntigravityExecutable(cwd, env ?? process.env); return []; }
    catch (error) { return [`Google Antigravity CLI unavailable: ${error instanceof Error ? error.message : String(error)}`]; }
  },

  async signInProblems() {
    try { await probeAntigravity(); return []; }
    catch (error) {
      const problems: string[] = [];
      for (const profile of ownedAntigravityProfiles()) {
        try { if ((await antigravityProfileLoginState(profile)).signedIn) return []; }
        catch { problems.push(`Google Antigravity profile ${profile.label} is unavailable on this node`); }
      }
      return problems.length ? problems : [loginProblem(error) ?? `Google Antigravity sign-in check failed: ${error instanceof Error ? error.message : String(error)}`];
    }
  },
};

export default runtime;
