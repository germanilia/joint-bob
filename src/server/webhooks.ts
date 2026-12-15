// Delivers a webhook call: a new conversation in the target project, or one more message in
// the target conversation. Runs through this node's own chat socket, like a scheduled task.
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { automationProfileContext, runWithAutomationProfile } from "./automation-profile.js";
import { getSubscriptionPool, poolCandidates } from "../provider-profiles/pools.js";
import { automationProfileCatalogues } from "./automation-model-catalog.js";
import { createAutomationExecution, transitionAutomationExecution } from "../automation-executions.js";
import { AutomationIncompleteError, completionCheckConfig } from "../automation-completion.js";
import { automationWorkspaceIdentity, automationWorkspaceKey, snapshotAutomationTags } from "../automation-tags.js";
import path from "node:path";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { getConversationOwnership } from "../conversation-ownership.js";
import { ensureConversationRecord, setWebhookConversationHistory } from "../conversation-records.js";
import { listDiscoveredHarnesses } from "../harnesses/registry.js";
import { backgroundAgent } from "../background-agent.js";
import { ensureSessionTitle } from "../names.js";
import { bindWebhookTitle, automationTitleInstruction } from "../webhook-title.js";
import { getPersonalAssistant } from "../personal-assistants.js";
import { getProjectLock } from "../project-locks.js";
import { getProject } from "../store.js";
import { recordTurnFailure } from "../turn-failures.js";
import { isHarnessId, type HarnessId } from "../types.js";
import { listHarnessModels } from "../harnesses.js";
import {
  MAX_PAYLOAD_CHARS, PAYLOAD_FILE_NAME, disableAutomation, getWebhook, recordWebhookDelivery, WebhookError, webhookMessage, type Webhook, type WebhookAttachment, type WebhookCall, type WebhookInput,
} from "../webhooks.js";
import { persistTaskAttachments } from "./chat.js";
import { markSilentWebhookRequest } from "./scheduled-review.js";
import { bindWebhookConversation } from "../webhook-agent.js";
import { attachAutomationSecrets, automationResourceContext } from "./automation-context.js";
import { automationGate, automationQueue } from "./automation-gate.js";
import { AutomationQueueFull, runsAtOnce, runsWaiting } from "../automation-concurrency.js";
import { createWebhookWorkspace, setWebhookConversationWorkspace } from "../webhook-workspaces.js";
import { queueConversationPrompt, type PromptAttachment, type PromptQueueSettings } from "./conversation-prompt.js";
import { broadcastToProject } from "./realtime.js";
import { runPersonalAssistantAutomationTurn } from "./routes/personal-assistants.js";
import { telegramChatId, telegramText } from "../webhook-telegram.js";
import { announceWebhookCall } from "../control-center/triggers-observe.js";
import type { ProjectWorktree } from "../project-worktrees.js";
import type { RemoteRun } from "../agentcore/runs.js";
import { agentcoreGitFor, runOnAgentcore } from "../agentcore/automation.js";
import { agentcoreGitInstruction } from "../agentcore/git.js";
import { automationCleanupInstruction, automationWorktreeInstruction, withAutomationWorktree } from "./automation-worktree.js";
import { AutomationCommandInterrupted, runAutomationCommandProcess } from "./automation-command.js";

/** What one chat-socket prompt may carry, as for a browser message (src/server/schemas.ts). */
const SOCKET_IMAGES = 4;
const SOCKET_FILES = 6;
const SOCKET_ATTACHMENT_BYTES = 4 * 1024 * 1024;

/** The harness a new conversation uses when the webhook names none: the first one this node can run. */
/** A webhook that names no agent runs on the background agent: one that is signed in here, not Pi by assumption. */
export function defaultAutomationEngine(): string {
  if (!listDiscoveredHarnesses().some((candidate) => candidate.runtime)) throw new WebhookError(503, "No harness is available on this machine");
  return backgroundAgent().harnessId;
}

/**
 * The harness an automation that names no agent runs on: the background agent, unless its chosen model
 * belongs to another harness. The background agent can change after the model was picked.
 */
export async function automationEngineFor(model: WebhookInput["model"]): Promise<string> {
  const background = defaultAutomationEngine();
  if (!model) return background;
  const runnable = listDiscoveredHarnesses().filter((candidate) => candidate.runtime && candidate.models).map((candidate) => candidate.id);
  const ordered = [background, ...runnable.filter((id) => id !== background)];
  for (const id of ordered) {
    if ((await listHarnessModels(id as HarnessId)).some((entry) => entry.provider === model.provider && entry.id === model.modelId)) return id;
  }
  throw new WebhookError(409, `The automation's model ${model.provider}/${model.modelId} is unavailable on this machine`);
}

/** The harness a scheduled automation is saved with: its assistant's own, the one its target names, or the one its model runs on. */
export async function scheduleEngine(input: Pick<WebhookInput, "target" | "creatorAccountId" | "model" | "routingScope" | "providerPoolId">): Promise<string> {
  if (input.target.kind !== "assistant") {
    if (input.routingScope === "all" && input.providerPoolId && input.creatorAccountId) {
      const pool = getSubscriptionPool(input.creatorAccountId, input.providerPoolId);
      const project = await getProject(input.target.projectId);
      const catalogues = await automationProfileCatalogues(poolCandidates(pool, "claude"), project?.path, true);
      const ready = catalogues.filter(entry => entry.models.length).map(entry => entry.harness.id);
      if (!ready.length) throw new WebhookError(409, "The selected pool has no signed-in, compatible model for Bob Auto");
      const preferred = input.target.engine ?? defaultAutomationEngine();
      return ready.find(id => id === preferred) ?? ready[0];
    }
    return input.target.engine ?? await automationEngineFor(input.model);
  }
  const assistant = input.creatorAccountId ? await getPersonalAssistant(input.creatorAccountId, input.target.assistantId) : undefined;
  return assistant?.executionSettings?.harnessId ?? defaultAutomationEngine();
}

/**
 * Splits a call's files between the prompt and the disk. Images and files that fit a chat
 * message travel with it, so the agent sees images as images and the transcript shows them.
 * The rest are saved to the project's attachments folder and listed by path in the message.
 */
async function placeAttachments(cwd: string, attachments: WebhookAttachment[]) {
  const images: PromptAttachment[] = [];
  const files: PromptAttachment[] = [];
  const spill: { images: PromptAttachment[]; files: PromptAttachment[] } = { images: [], files: [] };
  for (const attachment of attachments) {
    const encoded = { name: attachment.name, mimeType: attachment.mimeType, data: attachment.data.toString("base64") };
    const image = attachment.mimeType.startsWith("image/");
    const fits = attachment.data.byteLength > 0 && attachment.data.byteLength <= SOCKET_ATTACHMENT_BYTES;
    if (image && fits && images.length < SOCKET_IMAGES) images.push(encoded);
    else if (!image && fits && files.length < SOCKET_FILES) files.push(encoded);
    else (image ? spill.images : spill.files).push(encoded);
  }
  const saved = await persistTaskAttachments(cwd, spill.images, spill.files);
  const listed = saved.length
    ? `More files from this call, saved in the project:\n${saved.map((file) => `- ${file.name}: ${path.resolve(cwd, file.path)}`).join("\n")}\nOpen them from these paths when needed.`
    : "";
  return { images, files, listed };
}

/** Each chat or sender keeps its own conversations. The decision model reads their words, not this webhook's instructions. */
function assistantRouting(webhook: Webhook, call: WebhookCall): { scope: string | null; message: string } {
  if (call.telegram) return call.telegram.routing;
  const caller = telegramChatId(call.data) ?? call.sender?.value ?? "";
  const words = telegramText(call.data) ?? call.body.trim();
  return { scope: `webhook:${webhook.id}:${caller}`, message: (words || "(no text; the call carried only files)").slice(0, 8000) };
}

class WebhookPaused extends Error {}

function webhookForDelivery(db: DatabaseSync, id: string, call: WebhookCall): Webhook {
  const current = getWebhook(db, id);
  if (!current) throw new WebhookError(404, "Webhook was deleted before this conversation started");
  // Run now is explicit. Only automatic deliveries depend on the switch.
  if (!current.enabled && !call.manual) throw new WebhookPaused("Webhook was paused before delivery");
  return current;
}

async function deliverCommand(webhook: Webhook, call: WebhookCall): Promise<null> {
  return withAutomationWorktree({ ...webhook, projectId: webhook.target.projectId }, call.requestId!, async worktree => {
    const local = await getClusterNode();
    const project = await getProject(webhook.target.projectId);
    if (!project) throw new WebhookError(404, "The webhook's project no longer exists");
    const lock = await getProjectLock(project.id);
    if (lock && lock.nodeId !== local.id) throw new WebhookError(409, `Project is locked by ${lock.nodeName}`);
    const db = await clusterV2Database();
    webhookForDelivery(db, webhook.id, call);
    const result = await runAutomationCommandProcess({
      automationId: webhook.id,
      automationName: webhook.name,
      trigger: "webhook",
      requestId: call.requestId!,
      projectId: project.id,
      projectPath: project.path,
      cwd: worktree?.path ?? project.path,
      command: webhook.context,
      secretAccountIds: webhook.secretAccountIds,
      webhookCall: { method: call.method, query: call.query, headers: call.headers, body: call.body, sender: call.sender?.value },
      onStarted: () => {
        void clusterV2Database().then(database => transitionAutomationExecution(database, call.requestId!, "running"));
      },
    });
    call.started = true;
    recordWebhookDelivery(await clusterV2Database(), webhook.id, "delivered", result.summary, call.sender?.value ?? null, null);
    return null;
  });
}

/** Checks the target and queues the message (or executes the command). Throws when the target cannot take it. */
async function deliver(webhook: Webhook, call: WebhookCall): Promise<string | null> {
  if (webhook.executionMode === "command") return deliverCommand(webhook, call);
  return runWithAutomationProfile(webhook, () => withAutomationWorktree({ ...webhook, projectId: webhook.target.projectId }, call.requestId!, worktree => deliverWithProfile(webhook, call, worktree)));
}

async function deliverWithProfile(webhook: Webhook, call: WebhookCall, worktree?: ProjectWorktree): Promise<string> {
  if ((worktree || !webhook.preserveFiles) && webhook.target.kind === "conversation") {
    return deliverWithProfile({ ...webhook, target: { kind: "project", projectId: webhook.target.projectId, engine: webhook.target.engine } }, call, worktree);
  }
  const local = await getClusterNode();
  const project = await getProject(webhook.target.projectId);
  if (!project) throw new WebhookError(404, "The webhook's project no longer exists");
  const lock = await getProjectLock(project.id);
  if (lock && lock.nodeId !== local.id) throw new WebhookError(409, `Project is locked by ${lock.nodeName}`);
  const db = await clusterV2Database();
  const attachments = [...(call.attachments ?? [])];
  if (call.body.trim().length > MAX_PAYLOAD_CHARS) attachments.push({ name: PAYLOAD_FILE_NAME, mimeType: "text/plain", data: Buffer.from(call.body) });
  // Without isolation, assistant turns keep using the assistant's project.
  const workspacePath = worktree?.path ?? (webhook.target.kind === "assistant" || webhook.target.kind === "conversation" && webhook.preserveFiles ? project.path : await createWebhookWorkspace(webhook.id, webhook.preserveFiles));
  const placed = await placeAttachments(workspacePath, attachments);
  const titleTemplate = webhook.target.kind === "project" ? webhook.titleTemplate || webhook.name : "";
  const titleInstruction = automationTitleInstruction(titleTemplate);
  const buildMessage = async (remote?: RemoteRun) => {
    const resourceContext = await automationResourceContext(webhook.id, call.resourceSnapshot, remote);
    return [worktree ? automationWorktreeInstruction : "", webhook.cleanupAfterRun ? automationCleanupInstruction : "", ...(call.telegram ? [call.telegram.message, placed.listed] : [titleInstruction, webhookMessage(webhook, call), resourceContext, placed.listed])].filter(Boolean).join("\n\n");
  };
  if (webhook.target.kind === "assistant") {
    if (!webhook.creatorAccountId) throw new WebhookError(409, "Assistant webhook has no creator account");
    const message = await buildMessage();
    const assistantId = webhook.target.assistantId;
    let activeSessionId: string | null = null;
    webhookForDelivery(db, webhook.id, call);
    const turn = await runPersonalAssistantAutomationTurn(webhook.creatorAccountId, assistantId, call.requestId!, message, {
      bypassGuardian: webhook.bypassGuardian,
      worktreeId: worktree?.id, scheduledAutoRespond: webhook.autoRespond ?? undefined,
      label: "Webhook", origin: call.telegram && call.telegram.routing.scope === null ? "chat" : "webhook", automationProfile: automationProfileContext(webhook), images: placed.images, files: placed.files, routing: assistantRouting(webhook, call),
      prepare: async destination => {
        await attachAutomationSecrets(webhook, webhook.target.projectId, destination.engine, destination.sessionId);
        bindWebhookConversation(db, webhook.id, project.id, destination.sessionId, local.id, destination.isNew);
        if (destination.isNew) setWebhookConversationHistory(db, project.id, destination.sessionId, webhook.id, webhook.hideFromHistory, local.id, true);
      },
      onStarted: destination => {
        activeSessionId = destination.sessionId;
        call.started = true;
        const files = call.attachments?.length ? ` with ${call.attachments.length} file${call.attachments.length === 1 ? "" : "s"}` : "";
        void clusterV2Database().then(db => {
          transitionAutomationExecution(db, call.requestId!, "running", null, destination.sessionId, destination.engine);
          recordWebhookDelivery(db, webhook.id, "delivered", `Routed through assistant ${assistantId}${files}`, null, destination.sessionId);
        });
      },
    }).catch(async (error: unknown) => {
      await call.telegram?.failed();
      throw error;
    });
    const [engine, ...sessionParts] = turn.topicId.split(":");
    activeSessionId = sessionParts.join(":");
    if (!engine || !activeSessionId) throw new WebhookError(500, "Assistant webhook turn has no conversation target");
    await call.telegram?.answer(turn.response ?? "");
    return activeSessionId;
  }
  const engine = await scheduleEngine(webhook);
  let activeEngine = engine;
  let activeSessionId = webhook.target.kind === "conversation" ? webhook.target.sessionId : randomUUID();
  const trackDestination = (destination: { engine: string; sessionId: string }) => {
    activeSessionId = destination.sessionId;
    activeEngine = destination.engine;
    transitionAutomationExecution(db, call.requestId!, "running", null, destination.sessionId, destination.engine);
  };
  const prompt = {
    onDestinationChanged: trackDestination,
    bypassGuardian: webhook.bypassGuardian,
    automationProfile: automationProfileContext(webhook), worktreeId: worktree?.id,
    // A run that opens its own conversation and has no responder is still pushed until it is done.
    scheduledAutoRespond: webhook.autoRespond ?? (webhook.target.kind === "project" && !call.telegram ? completionCheckConfig(engine) : undefined),
    images: placed.images, files: placed.files, requestId: call.requestId!, label: "Webhook", until: "completed" as const,
    onStarted: (destination: { engine: string; sessionId: string }) => {
      call.started = true;
      trackDestination(destination);
      const files = call.attachments?.length ? ` with ${call.attachments.length} file${call.attachments.length === 1 ? "" : "s"}` : "";
      const detail = webhook.target.kind === "project" ? `Started conversation ${activeSessionId}${files}` : `Added to the conversation${files}`;
      recordWebhookDelivery(db, webhook.id, "delivered", detail, null, destination.sessionId);
    },
    // Apply settings when this turn starts, not while an existing conversation is busy.
    queueSettings: (status: { model: { provider: string; id: string }; thinkingLevel: string }): PromptQueueSettings | undefined => webhook.model || webhook.reasoning ? {
      harnessId: engine,
      provider: webhook.model?.provider ?? status.model.provider,
      modelId: webhook.model?.modelId ?? status.model.id,
      reasoning: webhook.reasoning ?? status.thinkingLevel,
    } : undefined,
  };
  if (!webhook.markForReview) markSilentWebhookRequest(prompt.requestId);
  if (webhook.target.kind === "conversation") {
    const { sessionId, engine } = webhook.target;
    if (!isHarnessId(engine)) throw new WebhookError(409, "The conversation's agent is not available");
    const ownership = await getConversationOwnership(engine, sessionId);
    if (ownership && ownership.ownerNodeId !== local.id) throw new WebhookError(409, "The conversation lives on another machine; create the webhook there");
    bindWebhookConversation(db, webhook.id, project.id, sessionId, local.id);
    await attachAutomationSecrets(webhook, webhook.target.projectId, engine, sessionId);
    webhookForDelivery(db, webhook.id, call);
    await queueConversationPrompt({ projectId: project.id, engine, sessionId, ...prompt, message: await buildMessage() });
    return activeSessionId;
  }
  if (!isHarnessId(engine) || !listDiscoveredHarnesses().some((adapter) => adapter.id === engine && adapter.runtime)) throw new WebhookError(409, "The webhook's agent is not available on this machine");
  const sessionId = activeSessionId;
  const current = webhookForDelivery(db, webhook.id, call);
  await ensureConversationRecord(project.id, engine, sessionId, local.id);
  if (!worktree) setWebhookConversationWorkspace(db, project.id, engine, sessionId, webhook.id, workspacePath);
  bindWebhookConversation(db, webhook.id, project.id, sessionId, local.id, true);
  setWebhookConversationHistory(db, project.id, sessionId, webhook.id, current.hideFromHistory, local.id);
  if (titleInstruction) bindWebhookTitle(project.id, sessionId, titleTemplate);
  await ensureSessionTitle(sessionId, titleTemplate || webhook.name);
  broadcastToProject(project.id, { type: "sessionsChanged" });
  try {
    await attachAutomationSecrets(webhook, webhook.target.projectId, engine, sessionId);
    // On AgentCore the agent runs in a microVM holding a git clone of the worktree; the conversation itself stays here.
    if (webhook.executionTarget === "agentcore" && worktree) {
      const git = await agentcoreGitFor(project.id, worktree);
      await runOnAgentcore({ projectId: project.id, sessionId, runId: call.requestId!, worktree, git }, async remote => queueConversationPrompt({ projectId: project.id, engine, sessionId, ...prompt, message: `${await buildMessage(remote)}\n\n${agentcoreGitInstruction(git)}` }));
    } else await queueConversationPrompt({ projectId: project.id, engine, sessionId, ...prompt, message: await buildMessage() });
  } catch (error) {
    // The conversation is already listed. It says why it is empty, instead of opening blank.
    recordTurnFailure(activeEngine, activeSessionId, `Webhook "${webhook.name}" could not start this conversation: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
  return activeSessionId;
}

const pendingWebhookDeliveries = new Map<string, number>();
// A redelivery can arrive while the original is still waiting for a slot. Allow a fresh attempt once it settles.
const pendingGithubDeliveries = new Set<string>();
/**
 * The reason a call is refused at the door when its automation's line is full, or null when it can be accepted.
 * A call accepted a moment ago may not have reached the gate yet, so the calls accepted and not finished are counted too.
 */
export function webhookLineFull(webhook: Webhook): string | null {
  const room = runsAtOnce(webhook.maxConcurrent) + runsWaiting(webhook.maxQueued);
  const full = automationGate.lineIsFull(webhook.id) || (pendingWebhookDeliveries.get(webhook.id) ?? 0) >= room;
  return full ? new AutomationQueueFull(runsWaiting(webhook.maxQueued)).message : null;
}

export const webhookDeliveryPending = (id: string): boolean => pendingWebhookDeliveries.has(id);

/** Accepts a call for delivery; the outcome lands in the webhook's call history. */
export function acceptWebhookCall(webhook: Webhook, call: WebhookCall): void {
  const requestId = randomUUID();
  call = { ...call, requestId };
  // Announced with its request, so the control center can follow the run it starts.
  announceWebhookCall(webhook, call);
  startWebhookRun(webhook, call, false);
}

/** What a waiting call needs to start again. A Telegram call keeps what it says and where it answers; its callbacks are built again on resume. */
const storableCall = (call: WebhookCall): string => JSON.stringify({
  ...call,
  attachments: call.attachments?.map(file => ({ ...file, data: file.data.toString("base64") })),
  telegram: call.telegram && { message: call.telegram.message, routing: call.telegram.routing, chat: call.telegram.chat },
});

async function callOf(webhook: Webhook, payload: string): Promise<WebhookCall | null> {
  const stored = JSON.parse(payload) as Omit<WebhookCall, "attachments" | "telegram"> & { attachments?: Array<Omit<WebhookAttachment, "data"> & { data: string }>; telegram?: Omit<NonNullable<WebhookCall["telegram"]>, "answer" | "failed"> };
  const attachments = stored.attachments?.map(file => ({ ...file, data: Buffer.from(file.data, "base64") }));
  if (!stored.telegram) return { ...stored, attachments, telegram: undefined };
  const replies = await (await import("./telegram.js")).rebuildTelegramReplies(webhook, stored.telegram.chat);
  return replies && { ...stored, attachments, telegram: { ...stored.telegram, ...replies } };
}

/** Starts the calls that were still waiting for a slot when the node stopped. */
export async function resumeQueuedWebhookRuns(): Promise<void> {
  const db = await clusterV2Database();
  for (const { requestId, automationId, payload } of automationQueue().list().filter(entry => entry.kind === "webhook")) {
    const webhook = getWebhook(db, automationId);
    const call = webhook && payload ? await callOf(webhook, payload) : null;
    if (!webhook || !call) {
      transitionAutomationExecution(db, requestId, "cancelled", "The automation or its Telegram connection was removed while this run waited for its turn.");
      automationQueue().remove(requestId);
      continue;
    }
    startWebhookRun(webhook, call, true);
  }
}

/** `resumed` marks a call picked up again after a restart: its run is already recorded. */
function startWebhookRun(webhook: Webhook, call: WebhookCall, resumed: boolean): void {
  const requestId = call.requestId!;
  const delivery = call.headers["x-github-delivery"];
  const key = delivery && JSON.stringify([webhook.id, delivery, createHash("sha256").update(call.body).digest("hex")]);
  const duplicate = Boolean(key && pendingGithubDeliveries.has(key));
  if (key && !duplicate) pendingGithubDeliveries.add(key);
  pendingWebhookDeliveries.set(webhook.id, (pendingWebhookDeliveries.get(webhook.id) ?? 0) + 1);
  void (async () => {
    const db = await clusterV2Database();
    const project = await getProject(webhook.target.projectId);
    const local = await getClusterNode();
    const workspace = project ? automationWorkspaceIdentity(db, local.id, project.type ?? "personal") : null;
    const tags = workspace ? snapshotAutomationTags(db, workspace.workspaceId, webhook.tags, workspace.ownerNodeId) : [];
    const targetEngine = webhook.executionMode === "command" ? "command" : webhook.target.kind === "assistant" ? null : webhook.target.engine ?? null;
    if (!resumed) createAutomationExecution(db, { id: requestId, sourceKind: "webhook", sourceId: webhook.id, sourceName: webhook.name, workspaceId: workspace ? automationWorkspaceKey(workspace) : null, projectId: webhook.target.projectId, ownerNodeId: local.id, engine: targetEngine, requestId, sessionId: webhook.target.kind === "conversation" ? webhook.target.sessionId : null, tags, status: "queued", error: null, acceptedAt: new Date().toISOString(), startedAt: null, finishedAt: null });
    if (duplicate) {
      transitionAutomationExecution(db, requestId, "cancelled", "Duplicate GitHub delivery already queued or running.");
      if (resumed) automationQueue().remove(requestId);
      return;
    }
    try {
      webhookForDelivery(db, webhook.id, call);
      // Over a limit, the call waits in line and is written down so a restart does not lose it.
      const sessionId = await automationGate.run({ requestId, automationId: webhook.id }, () => deliver(webhook, call), {
        onWait: () => automationQueue().add(requestId, "webhook", webhook.id, storableCall(call)),
        onStart: () => automationQueue().remove(requestId),
      });
      transitionAutomationExecution(db, requestId, "succeeded", null, sessionId);
      const files = call.attachments?.length ? ` with ${call.attachments.length} file${call.attachments.length === 1 ? "" : "s"}` : "";
      if (!call.started) recordWebhookDelivery(db, webhook.id, "delivered", webhook.target.kind === "project" ? `Started conversation ${sessionId}${files}` : `Added to the conversation${files}`, null, sessionId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (error instanceof AutomationQueueFull) {
        transitionAutomationExecution(db, requestId, "cancelled", detail);
        recordWebhookDelivery(db, webhook.id, "refused", detail);
        return;
      }
      if (error instanceof WebhookPaused) {
        transitionAutomationExecution(db, requestId, "cancelled", detail);
        recordWebhookDelivery(db, webhook.id, "refused", detail);
        return;
      }
      console.warn(`Webhook ${webhook.id} delivery failed: ${detail}`);
      try {
        const database = await clusterV2Database();
        transitionAutomationExecution(database, call.requestId!, error instanceof AutomationCommandInterrupted ? "interrupted" : "failed", detail);
        if (!call.started) recordWebhookDelivery(database, webhook.id, "failed", detail);
        // A used-up budget or an unfinished task is not a broken automation, so it stays on.
        if (webhook.pauseOnFailure && !(error instanceof AutomationIncompleteError) && !/Budget reached:/.test(detail)) disableAutomation(database, webhook.id);
      } catch { /* history is best effort */ }
    }
  })().catch(error => console.error(`Webhook ${webhook.id} execution setup failed`, error)).finally(() => {
    if (key && !duplicate) pendingGithubDeliveries.delete(key);
    const remaining = pendingWebhookDeliveries.get(webhook.id)! - 1;
    if (remaining) pendingWebhookDeliveries.set(webhook.id, remaining);
    else pendingWebhookDeliveries.delete(webhook.id);
  });
}
