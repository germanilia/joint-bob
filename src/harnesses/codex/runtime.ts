import { actingAccount } from "../../account-context.js";
import { adminAccountId } from "../../ownership.js";
import { poolProfileContext } from "../../provider-profiles/context.js";
import { useProviderProfile } from "../../provider-profiles/execution.js";
import { authorizedLocalPoolProfile, projectProviderProfile } from "../../provider-profiles/service.js";
import { listAccessibleProviderProfiles, type ProviderProfile } from "../../provider-profiles/store.js";
import { stat } from "node:fs/promises";
import path from "node:path";
import { runtimeHome } from "../../account-runtime.js";
import { codexNotInstalled, managedCodexInstalled } from "../../codex-install.js";
import { agentCapabilityEnvironment, agentCapabilityInstructionFiles } from "../../agent-capabilities.js";
import { agentInstructionFiles, renderInstructions } from "../../agent-instructions.js";
import { agentResourcePaths } from "../../agent-resources.js";
import { assertClusterResourceSupport, assertClusterResourcesPresent } from "../../cluster-agent-resources.js";
import { checkGuardian, guardianStartProblem } from "../../guardian/check.js";
import { GuardianRefusal } from "../../guardian/reviews.js";
import { withProjectFolderResources } from "../../project-folder-resources.js";
import { buildHandoffContext, stripHandoffEnvelope } from "../../handoff-context.js";
import { agentEnvironment, persistConversationSecretAccounts } from "../../secrets.js";
import { getScopedResourcePaths, getSettings } from "../../settings.js";
import type { ChatMessage, ContextUsage, SessionStatus } from "../../types.js";
import type { HarnessEvent, HarnessModelSettings, HarnessOpenOptions, HarnessPrompt, HarnessRuntime, HarnessSession } from "../runtime.js";
import { codexLogins } from "./login.js";
import { codexProvider, discoverCodexModels, keptCodexCatalogue } from "./models.js";
import { startCodex } from "./process.js";
import { remoteRunFor } from "../../agentcore/runs.js";
import { codexCheckpointSize, rollbackCodexTranscript, appendCodexEntry, createCodexTranscript, readCodexTranscript } from "./storage.js";
import { codexSkillInstructions } from "./skills.js";
import { codexMcpServers } from "./mcp.js";
import { callCodexShell, codexShellTool } from "./shell.js";
import { callCodexFile, codexFileTools } from "./files.js";

const codexTools = [codexShellTool, ...codexFileTools];
// Codex's own sandbox stays read-only because its native tools are off; workspace work goes through Joint Bob's tools.
// Its built-in permissions notice would tell the model the whole session is read-only, so it is replaced with this.
const workspaceAccess = "Your workspace tools (joint_bob_bash, joint_bob_read, joint_bob_write, joint_bob_edit) run through Joint Bob, outside Codex's built-in sandbox, "
  + "with write access to this project or worktree. Use them to change files and run commands. This session is not read-only.";
type Server = Awaited<ReturnType<typeof startCodex>>;
type Turn = { id: string; status: string; error?: { message: string } | null };
type Thread = { id: string; path: string | null; managedTools?: true };
type Completion = { threadId: string; turn: Turn };

export async function codexModels(strict = false, profile?: ProviderProfile) {
  const unavailable = !managedCodexInstalled() ? codexNotInstalled : codexLogins.busy(profile) ? "Finish the native Codex sign-in on this node first." : undefined;
  if (unavailable) {
    if (strict) throw new Error(unavailable);
    return [];
  }
  const kept = keptCodexCatalogue(), found = kept?.get(profile?.id ?? "");
  if (found) return found;
  let server: Server | undefined;
  try {
    server = await startCodex(runtimeHome(), process.env, () => {}, undefined, profile);
    await server.initialize();
    const models = await discoverCodexModels(server, strict);
    if (models.length) kept?.set(profile?.id ?? "", models);
    return models;
  } catch (error) {
    if (strict) throw error;
    // Codex's readiness and explicit selection still report its problem; one engine must not break the shared picker.
    console.warn("Codex catalog unavailable", error instanceof Error ? error.name : "unknown error");
    return [];
  } finally { await server?.stop(); }
}

/** The shared picker can show all local models. A pool switch must only see the destination account. */
export async function codexPickerModels() {
  const member = poolProfileContext();
  if (member?.provider === "codex") {
    const profile = await authorizedLocalPoolProfile(member);
    if (!profile) throw new Error("Missing local Codex pool member");
    return codexModels(true, profile);
  }
  const owner = actingAccount()?.accountId ?? adminAccountId();
  const profiles = owner ? listAccessibleProviderProfiles(owner, "interactive").filter(p => p.provider === "codex") : [];
  const groups = await Promise.all([codexModels(), ...profiles.map(profile => codexModels(false, profile))]);
  return [...new Map(groups.flat().map(model => [model.id, model])).values()];
}

function validateCodexSettings(settings: HarnessModelSettings) {
  if (!settings.modelId.trim()) throw new Error("Choose a Codex model.");
  if (settings.enabledTools?.some((name) => !codexTools.some((tool) => tool.name === name))) throw new Error("Unknown managed Codex tool.");
  if (settings.provider !== codexProvider.id) throw new Error("Provider must be openai-codex for native Codex.");
}

async function modelSettings(settings: HarnessModelSettings, profile?: ProviderProfile) {
  validateCodexSettings(settings);
  return offeredModel(settings, await codexModels(true, profile));
}

function offeredModel(settings: HarnessModelSettings, models: Awaited<ReturnType<typeof codexModels>>) {
  const model = settings.modelId === "default" ? models[0] : models.find(({ id }) => id === settings.modelId);
  if (!model) throw new Error(`Native Codex does not offer model ${settings.modelId}.`);
  if (settings.reasoning !== "off" && !model.thinkingLevels.includes(settings.reasoning)) throw new Error(`Unsupported reasoning level for ${model.id}: ${settings.reasoning}.`);
  return model;
}

class CodexSession implements HarnessSession {
  readonly id: string;
  readonly messages: ChatMessage[] = [];
  private transcript: string | undefined;
  private title: string | undefined;
  private config: HarnessModelSettings;
  private model: Awaited<ReturnType<typeof modelSettings>> | undefined;
  private thread: Thread | undefined;
  private contextUsage: ContextUsage | undefined;
  private server: Server | undefined;
  private turnId: string | undefined;
  private interrupting: Promise<unknown> | undefined;
  private toolAbort: AbortController | undefined;
  private cancelled = false;
  private busy = false;
  private compacting = false;
  private readonly listeners = new Set<(event: HarnessEvent) => void>();

  constructor(private readonly options: HarnessOpenOptions) {
    this.id = options.sessionId;
    const defaults = getSettings().conversationDefaults.codex;
    this.config = { provider: defaults.provider, modelId: defaults.modelId, reasoning: defaults.thinkingLevel };
  }

  async load() {
    if (!this.options.sessionPath) return;
    this.transcript = this.options.sessionPath.slice("codex:".length);
    const stored = await readCodexTranscript(this.transcript);
    this.messages.push(...stored.messages);
    this.title = stored.title;
    this.config = stored.settings;
    this.thread = stored.thread && { id: stored.thread.threadId, path: stored.thread.nativePath, managedTools: stored.thread.managedTools };
    this.contextUsage = stored.thread?.contextUsage;
  }

  get file() { return this.transcript && `codex:${this.transcript}`; }
  isBusy() { return this.busy; }
  queuedPrompts() { return []; }
  settings() { return { ...this.config }; }
  status(): SessionStatus {
    return { sessionId: this.id, sessionFile: this.file, sessionName: this.title,
      model: this.model ?? { provider: this.config.provider, id: this.config.modelId, label: this.config.modelId },
      thinkingLevel: this.config.reasoning, availableThinkingLevels: this.model?.thinkingLevels ?? [this.config.reasoning],
      isStreaming: this.busy && !this.compacting, isCompacting: this.compacting, isRetrying: false, isBashRunning: false, messageCount: this.messages.length,
      pendingMessageCount: 0, activeTools: this.tools().filter((tool) => tool.active).map((tool) => tool.name), promptTemplates: [], contextUsage: this.contextUsage };
  }

  subscribe(listener: (event: HarnessEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private emit(event: HarnessEvent) { for (const listener of this.listeners) listener(event); }

  private async withProfile<T>(work: (profile?: ProviderProfile) => Promise<T>) {
    const profile = await projectProviderProfile(this.options.projectId, this.options.conversationId ?? this.id, "codex", "codex");
    return useProviderProfile(profile, () => work(profile));
  }

  async checkpointPoolAttempt() {
    if (this.busy) throw new Error("Native Codex session is busy.");
    return { transcript: this.transcript, size: this.transcript ? await codexCheckpointSize(this.transcript) : undefined,
      count: this.messages.length, thread: this.thread, config: this.config, model: this.model, contextUsage: this.contextUsage };
  }

  async restorePoolAttempt(checkpoint: unknown) {
    if (this.busy) throw new Error("Native Codex session is busy.");
    const saved = checkpoint as Awaited<ReturnType<CodexSession["checkpointPoolAttempt"]>>;
    if (this.transcript) await rollbackCodexTranscript(this.transcript, saved.size);
    this.transcript = saved.transcript;
    this.messages.length = saved.count;
    this.thread = saved.thread;
    this.config = saved.config;
    this.model = saved.model;
    this.contextUsage = saved.contextUsage;
  }

  async preflight() { return this.withProfile(profile => this.checkReady(profile)); }

  private async checkReady(profile?: ProviderProfile) {
    const { projectId, conversationId = this.id } = this.options;
    assertClusterResourceSupport(projectId);
    assertClusterResourcesPresent(projectId, "codex", "plugins", []);
    const problem = await guardianStartProblem("codex", projectId, conversationId);
    if (problem) throw new GuardianRefusal(problem);
    this.model = await modelSettings(this.config, profile);
  }

  private async openThread(server: Server, model: string) {
    const { cwd, projectId, conversationId = this.id } = this.options;
    const { global, project } = withProjectFolderResources(getScopedResourcePaths(projectId, conversationId, "codex"), cwd);
    const resources = agentResourcePaths();
    const [skills, native, effective] = await Promise.all([
      codexSkillInstructions([resources.sharedSkills, ...global.skills, ...project.skills], { projectId, conversationId }),
      server.request<{ data: Array<{ skills: Array<{ path: string }> }> }>("skills/list", { cwds: [cwd], forceReload: true }),
      server.request<{ config: { mcp_servers?: Record<string, unknown> | null } }>("config/read", { cwd }),
    ]);
    const mcp = await codexMcpServers(this.options, effective.config.mcp_servers ?? {});
    const instructions = [workspaceAccess, renderInstructions(agentInstructionFiles(resources, "codex", { cwd, rules: [...global.rules, ...project.rules] })),
      skills, ...agentCapabilityInstructionFiles(projectId, conversationId).map(({ content }) => content)].filter(Boolean).join("\n\n");
    const disabledSkills = [...new Set(native.data.flatMap(({ skills }) => skills.map(({ path: file }) => file)))].map((file) => ({ path: file, enabled: false }));
    const safeThreadSettings = { cwd, developerInstructions: instructions, approvalPolicy: "never",
      // In an AgentCore microVM the microVM is the sandbox; Codex's own Linux sandbox would also cut the loopback tunnel to this machine.
      sandbox: remoteRunFor(projectId, this.id) ? "danger-full-access" : "read-only",
      config: { project_doc_max_bytes: 0, include_permissions_instructions: false, web_search: "disabled", "skills.config": disabledSkills, mcp_servers: mcp } };
    const previous = this.thread;
    if (previous?.path && previous.managedTools) {
      const relative = path.relative(path.join(server.home, "sessions"), previous.path);
      const confined = relative && !path.isAbsolute(relative) && !relative.startsWith("..");
      const exists = confined && await stat(previous.path).then((file) => file.isFile(), (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      if (exists) {
        this.thread = { ...(await server.request<{ thread: Thread }>("thread/resume", { threadId: previous.id, ...safeThreadSettings })).thread, managedTools: true };
        return false;
      }
    }
    this.thread = { ...(await server.request<{ thread: Thread }>("thread/start", { model, ...safeThreadSettings, environments: [], dynamicTools: codexTools })).thread, managedTools: true };
    this.contextUsage = undefined;
    return this.messages.length > 0;
  }

  private async saveThread() {
    const { id, path: nativePath, managedTools } = this.thread!;
    if (!nativePath) throw new Error("Codex did not persist the accepted turn's thread.");
    await appendCodexEntry(this.transcript!, { type: "thread", threadId: id, nativePath, managedTools, contextUsage: this.contextUsage });
  }

  private async recordMessage(role: "user" | "assistant", text: string) {
    const message: ChatMessage = { id: `${this.id}:${this.messages.length}`, role, text, timestamp: new Date().toISOString() };
    if (role === "assistant") message.attribution = { harnessId: "codex", provider: this.config.provider, modelId: this.model!.id, reasoning: this.config.reasoning };
    await appendCodexEntry(this.transcript!, { type: "message", message });
    this.messages.push(message);
  }

  private environment(): NodeJS.ProcessEnv {
    const scope = { engine: "codex", sessionId: this.id };
    return { ...process.env, ...agentEnvironment(this.options.projectId, scope),
      ...agentCapabilityEnvironment(this.options.projectId, "codex", this.options.conversationId ?? this.id, scope) };
  }

  private async callTool(raw: unknown, environment: NodeJS.ProcessEnv, signal: AbortSignal) {
    const request = raw as { threadId?: string; turnId?: string; callId?: string; tool?: string; namespace?: string | null; arguments?: unknown };
    const fileTool = codexFileTools.find((item) => item.name === request?.tool);
    const shell = request?.tool === codexShellTool.name;
    if (!this.turnId || request?.threadId !== this.thread?.id || request?.turnId !== this.turnId || (!shell && !fileTool)
        || (this.config.enabledTools && !this.config.enabledTools.includes(request.tool!))
        || (request.namespace !== undefined && request.namespace !== null && request.namespace !== "functions")) {
      return { success: false, contentItems: [{ type: "inputText", text: "This tool is not authorized for this Codex turn." }] };
    }
    const { cwd, projectId, conversationId = this.id } = this.options;
    const check: Parameters<typeof callCodexShell>[3] = (input) => checkGuardian({ projectId, conversationId, harness: "codex", cwd, canReplaceTool: true, signal }, input);
    const toolName = fileTool?.name ?? codexShellTool.name;
    const toolCallId = request.callId;
    const started = Date.now();
    this.emit({ type: "toolStart", toolName, toolCallId, args: request.arguments });
    const result = await (fileTool ? callCodexFile(fileTool.name, request.arguments, cwd, check, signal) : callCodexShell(request.arguments, cwd, environment, check, signal));
    const text = result.contentItems.map((item) => item.text).join("\n");
    const message: ChatMessage = { id: `${this.id}:${this.messages.length}`, role: "toolResult", text, timestamp: new Date().toISOString(), toolName, durationMs: Date.now() - started, isError: !result.success };
    await appendCodexEntry(this.transcript!, { type: "message", message });
    this.messages.push(message);
    this.emit({ type: "toolEnd", toolName, toolCallId, text, isError: !result.success });
    return result;
  }

  async prompt(input: HarnessPrompt) {
    return this.withProfile(profile => this.promptWithProfile(input, profile));
  }

  private async promptWithProfile(input: HarnessPrompt, profile?: ProviderProfile) {
    if (this.busy) throw new Error("Native Codex session is busy.");
    this.busy = true;
    this.cancelled = false;
    this.emit({ type: "agent_start" });
    let assistant = "";
    let assistantId: string | undefined;
    const pendingMessages: string[] = [];
    const finishMessage = (text = assistant) => {
      if (text) {
        pendingMessages.push(text);
        this.emit({ type: "assistantFinal", text });
      }
      assistant = "";
      assistantId = undefined;
    };
    let allowTools!: () => void;
    const toolsReady = new Promise<void>((resolve) => { allowTools = resolve; });
    let toolQueue = Promise.resolve();
    try {
      await this.checkReady(profile);
      const model = this.model!.resolvedModelId ?? this.model!.id;
      let complete!: (completion: Completion) => void;
      const completion = new Promise<Completion>((resolve) => { complete = resolve; });
      const environment = this.environment();
      const abort = this.toolAbort = new AbortController();
      const server = this.server = await startCodex(this.options.cwd, environment, (method, raw) => {
        const params = raw as { threadId?: string; itemId?: string; delta?: string; turn?: Turn;
          item?: { type: string; text?: string }; tokenUsage?: { last: { totalTokens: number }; modelContextWindow: number | null } };
        if (params.threadId !== this.thread?.id) return;
        if (method === "thread/tokenUsage/updated") {
          const usedTokens = params.tokenUsage?.last?.totalTokens;
          const contextWindow = params.tokenUsage?.modelContextWindow;
          this.contextUsage = typeof usedTokens === "number" && usedTokens >= 0 && typeof contextWindow === "number" && contextWindow > 0
            ? { usedTokens, contextWindow, percent: Math.round(100 * usedTokens / contextWindow) } : undefined;
          this.emit({ type: "status", status: this.status() });
        }
        if (method === "item/completed" && params.item?.type === "contextCompaction") this.contextUsage = undefined;
        if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
          if (assistantId && assistantId !== params.itemId) finishMessage();
          assistantId = params.itemId;
          assistant += params.delta;
          this.emit({ type: "textDelta", text: params.delta });
        }
        if (method === "item/completed" && params.item?.type === "agentMessage") finishMessage(params.item.text);
        if (method === "item/reasoning/summaryTextDelta" && typeof params.delta === "string") this.emit({ type: "thinkingDelta", text: params.delta });
        if (method === "turn/completed" && params.turn) complete(params as Completion);
      }, (params) => {
        // A tool request can arrive before the user message has been written.
        finishMessage();
        const preceding = pendingMessages.splice(0);
        const result = toolQueue.then(async () => {
          await toolsReady;
          if (abort.signal.aborted) return { success: false, contentItems: [{ type: "inputText", text: "This turn has stopped." }] };
          for (const text of preceding) await this.recordMessage("assistant", text);
          return this.callTool(params, environment, abort.signal);
        });
        toolQueue = result.then(() => undefined, () => undefined);
        return result;
      }, profile, { projectId: this.options.projectId, sessionId: this.id });
      await server.initialize(true);
      const handoff = await this.openThread(server, model);
      const threadId = this.thread!.id;
      const outgoing = handoff ? buildHandoffContext(this.messages) + input.text : input.text;
      const verdict = await checkGuardian({ projectId: this.options.projectId, conversationId: this.options.conversationId ?? this.id,
        harness: "codex", cwd: this.options.cwd, canReplaceTool: false }, { kind: "outgoing", source: "the user's message", text: outgoing });
      if (verdict.action === "block") throw new GuardianRefusal(verdict.reason);
      if (!this.transcript) {
        this.transcript = await createCodexTranscript(this.options, this.config);
        this.emit({ type: "sessionFile", sessionId: this.id, sessionFile: this.file });
      }
      const text = verdict.action === "replace" ? verdict.text ?? outgoing : outgoing;
      await input.beforeStart?.();
      if (this.cancelled) throw new Error("Codex turn interrupted.");
      if (server.child.pid) input.onProcess?.(server.child.pid, true);
      const { turn } = await server.request<{ turn: Turn }>("turn/start", { threadId, model, environments: [],
        effort: this.config.reasoning === "off" ? undefined : this.config.reasoning,
        input: [{ type: "text", text, text_elements: [] }, ...(input.images ?? []).map((image) => ({ type: "image", url: `data:${image.mimeType};base64,${image.data}` }))],
      });
      this.turnId = turn.id;
      await this.recordMessage("user", stripHandoffEnvelope(input.text));
      const native = this.thread?.path ? this.thread : (await server.request<{ thread: Thread }>("thread/read", { threadId })).thread;
      this.thread = { ...native, managedTools: true };
      const savedUsage = this.contextUsage;
      await this.saveThread();
      input.onStarted?.();
      allowTools();
      if (this.cancelled) await this.interrupt();
      const finished = await Promise.race([completion, server.closed.then(() => { throw new Error("Codex app server exited before the turn finished."); })]);
      if (finished.turn.id !== turn.id) throw new Error("Codex completed an unexpected turn.");
      finishMessage();
      for (const text of pendingMessages) await this.recordMessage("assistant", text);
      if (this.contextUsage !== savedUsage) await this.saveThread();
      if (finished.turn.status !== "completed") throw new Error(finished.turn.error?.message ?? `Codex turn ${finished.turn.status}.`);
    } finally {
      this.toolAbort?.abort();
      allowTools();
      this.toolAbort = undefined;
      try { await this.server?.stop(); }
      finally {
        this.server = undefined;
        this.turnId = undefined;
        this.interrupting = undefined;
        this.busy = false;
        this.emit({ type: "status", status: this.status() });
        this.emit({ type: "agent_end" });
      }
    }
  }

  private async interrupt() {
    if (this.server && this.thread && this.turnId) {
      this.interrupting ??= this.server.request("turn/interrupt", { threadId: this.thread.id, turnId: this.turnId });
      await this.interrupting;
    }
  }
  async cancel() { this.cancelled = true; this.toolAbort?.abort(); await this.interrupt(); }
  async stopForUpdate() { this.cancelled = true; this.toolAbort?.abort(); await this.server?.stop(); }
  async configure(settings: HarnessModelSettings) {
    if (this.busy) throw new Error("Native Codex session is busy.");
    validateCodexSettings(settings);
    this.model = undefined;
    // Every page that opens a conversation restores its saved settings through here. Written again each time, the
    // transcript changed on disk, the watcher took that for an outside change and reopened the conversation for every
    // open page, whose reconnect wrote it again: an idle conversation flickered every 2 s (2026-12-13).
    const unchanged = settings.provider === this.config.provider && settings.modelId === this.config.modelId
      && settings.reasoning === this.config.reasoning && JSON.stringify(settings.enabledTools) === JSON.stringify(this.config.enabledTools);
    if (this.transcript && !unchanged) await appendCodexEntry(this.transcript, { type: "settings", settings });
    this.config = { ...settings };
  }
  tools() { return codexTools.map(({ name, description }) => ({ name, description, active: !this.config.enabledTools || this.config.enabledTools.includes(name) })); }
  async setTools(names: string[]) { await this.configure({ ...this.config, enabledTools: names }); }
  async setSafeguards() { throw new Error("Native Codex cannot change sandbox safeguards in the preview."); }
  async compact(instructions?: string, beforeStart?: () => Promise<void>) {
    return this.withProfile(profile => this.compactWithProfile(profile, instructions, beforeStart));
  }

  private async compactWithProfile(profile?: ProviderProfile, instructions?: string, beforeStart?: () => Promise<void>) {
    if (instructions?.trim()) throw new Error("Native Codex compaction does not accept custom instructions.");
    if (this.busy) throw new Error("Native Codex session is busy.");
    if (!this.thread?.path) throw new Error("No native Codex thread to compact.");
    this.busy = this.compacting = true;
    this.emit({ type: "status", status: this.status() });
    let complete!: (turn: Turn) => void;
    const completion = new Promise<Turn>((resolve) => { complete = resolve; });
    let server: Server | undefined;
    try {
      await this.checkReady(profile);
      server = this.server = await startCodex(this.options.cwd, this.environment(), (method, raw) => {
        const params = raw as Completion;
        if (params.threadId !== this.thread?.id) return;
        if (method === "turn/completed") complete(params.turn);
      }, async () => { throw new Error("Codex compaction cannot run tools."); }, profile, { projectId: this.options.projectId, sessionId: this.id });
      await server.initialize(true);
      if (await this.openThread(server, this.model!.resolvedModelId ?? this.model!.id)) throw new Error("Resume this Codex conversation on this node before compacting it.");
      await beforeStart?.();
      await server.request("thread/compact/start", { threadId: this.thread!.id });
      const turn = await Promise.race([completion, server.closed.then(() => { throw new Error("Codex app server exited during compaction."); })]);
      if (turn.status !== "completed") throw new Error(turn.error?.message ?? `Codex compaction ${turn.status}.`);
      this.contextUsage = undefined;
      await this.saveThread();
    } finally {
      try { await server?.stop(); }
      finally {
        this.server = undefined;
        this.busy = this.compacting = false;
        this.emit({ type: "status", status: this.status() });
      }
    }
  }
  async rename(title: string) {
    if (!title.trim()) throw new Error("Codex title cannot be empty.");
    if (this.transcript) await appendCodexEntry(this.transcript, { type: "title", title });
    this.title = title;
  }
  async reload() { this.messages.length = 0; await this.load(); }
  dispose() { if (this.busy) throw new Error("Cannot dispose a busy Codex session."); this.listeners.clear(); }
}

const runtime: HarnessRuntime = {
  async open(options) {
    if (!options.sessionPath) await persistConversationSecretAccounts("codex", options.sessionId, options.accountIds ?? []);
    const session = new CodexSession(options);
    await session.load();
    return session;
  },
  async providers() { return (await codexPickerModels()).length ? [codexProvider] : []; },
  async validateSettings(settings) {
    validateCodexSettings(settings);
    offeredModel(settings, await codexPickerModels());
  },
  async readiness() {
    return managedCodexInstalled() ? [] : [codexNotInstalled];
  },
  async signInProblems() {
    try { return (await codexPickerModels()).length ? [] : ["Sign in to native Codex on this execution node in Settings → Connections → OpenAI Codex."]; }
    catch (error) { return [error instanceof Error ? error.message : String(error)]; }
  },
};
export default runtime;

