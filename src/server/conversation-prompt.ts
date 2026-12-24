import WebSocket from "ws";
import { actingAccount } from "../account-context.js";
import type { AutoRespondConfig } from "../conversation-auto-respond.js";
import { automationRunError } from "../automation-completion.js";
import { getClusterNode } from "../cluster.js";
import { getConversationRecord, listConversationSegments } from "../conversation-records.js";
import { getConversationOwnership } from "../conversation-ownership.js";
import { cancelQueuedPrompt, listQueuedPrompts, pendingQueueKeys, pendingRequestQueue, promptQueuePaused, setPromptQueuePaused } from "../prompt-queue.js";
import { recordTurnFailure } from "../turn-failures.js";
import { runtimeSocketHeaders } from "./runtime-peers.js";
import { encodeAuthor, type MessageAuthor } from "../message-authors.js";
import { findHarnessSession, harnessSessionBusy } from "./harness-sessions.js";
import { localPromptStartups, server, type LocalPromptStartup } from "./state.js";
import type { HarnessId } from "../types.js";

interface ReadyStatus { model: { provider: string; id: string }; thinkingLevel: string }
export interface PromptAttachment { name: string; mimeType: string; data: string }
export interface PromptQueueSettings { harnessId: string; provider: string; modelId: string; reasoning: string }

export interface ConversationPromptOptions {
  /** Trusted local automation only; never accepted in a browser prompt message. */
  bypassGuardian?: boolean;
  /** Trusted automation assignment, forwarded only over the signed local socket. */
  automationProfile?: import("../provider-profiles/context.js").AutomationProfileContext;
  projectId: string;
  scheduledAutoRespond?: AutoRespondConfig;
  author?: MessageAuthor;
  engine: string;
  sessionId: string;
  message: string;
  /** Sent with the prompt as a browser sends a pasted image or file: base64 bytes the chat socket stores as attachments. */
  images?: PromptAttachment[];
  files?: PromptAttachment[];
  requestId: string;
  /** Prefix for errors, naming who sent the prompt ("Scheduled", "Worktree"). */
  label: string;
  /** A new conversation starts inside this worktree. */
  worktreeId?: string;
  queueSettings?: (status: ReadyStatus) => PromptQueueSettings | undefined;
  /** "started" returns once the turn runs; the turn continues after the socket closes. */
  until: "started" | "completed";
  /** The conversation accepted the prompt into its queue; a busy one starts it after the current turn. */
  onQueued?: () => void;
  onStarted?: (destination: { engine: string; sessionId: string }) => void;
  onDestinationChanged?: (destination: { engine: string; sessionId: string }) => void;
  onCompleted?: () => void;
}

/** Queues a prompt in a local conversation through this node's own chat socket, as a browser would. */
/** This node's own chat socket for a local conversation, signed as the node, as a browser's would be. */
async function localChatSocket(options: Pick<ConversationPromptOptions, "projectId" | "engine" | "sessionId" | "label" | "worktreeId" | "author" | "automationProfile" | "bypassGuardian">): Promise<{ url: URL; headers: { Authorization: string } }> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error(`${options.label} executor server is not listening`);
  const url = new URL(`ws://127.0.0.1:${address.port}/ws`);
  // Account context does not cross a WebSocket. Bob's requests carry the person he acts for,
  // while scheduled/webhook assignments retain their separate automation ownership.
  const actor = actingAccount();
  const author = options.author ?? (!options.automationProfile && actor
    ? { accountId: actor.accountId, username: actor.username, email: actor.email ?? null, homeNodeId: actor.homeNodeId }
    : undefined);
  const parameters: Record<string, string> = { projectId: options.projectId, sessionId: options.sessionId, sessionPath: `draft:${options.engine}:${options.sessionId}`, nodeSession: "1", ...(options.worktreeId ? { worktreeId: options.worktreeId } : {}), ...(author ? { author: encodeAuthor(author) } : {}) };
  if (options.worktreeId) parameters.trackPromptStartup = "1";
  if (options.bypassGuardian) parameters.bypassGuardian = "1";
  if (options.automationProfile) parameters.automationProfile = JSON.stringify(options.automationProfile);
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  return { url, headers: await runtimeSocketHeaders((await getClusterNode()).id, url) };
}

const STOP_TIMEOUT_MS = 15_000;

/**
 * Stops a local conversation as its stop button does: its running turn, auto respond, and any step waiting for an answer.
 * Resolves once the conversation is no longer busy.
 */
export async function stopConversationTurn(options: { projectId: string; engine: string; sessionId: string; label: string }): Promise<void> {
  const { url, headers } = await localChatSocket(options);
  const busy = () => { const shared = findHarnessSession(options.projectId, options.engine as HarnessId, options.sessionId); return Boolean(shared && harnessSessionBusy(shared)); };
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    let settled = false;
    let poll: NodeJS.Timeout | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearInterval(poll); socket.close();
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`${options.label} could not stop the conversation within ${STOP_TIMEOUT_MS / 1000} seconds`)), STOP_TIMEOUT_MS);
    socket.on("error", finish);
    socket.on("close", () => finish(new Error(`${options.label} connection closed before the conversation stopped`)));
    socket.on("message", (raw) => {
      const event = JSON.parse(raw.toString()) as { type?: string; ownership?: unknown; readOnly?: unknown };
      if (event.type !== "ready" || poll) return;
      if (event.ownership || event.readOnly) { finish(new Error(`${options.label} conversation is not writable on this node`)); return; }
      socket.send(JSON.stringify({ type: "stop" }));
      poll = setInterval(() => { if (!busy()) finish(); }, 200);
    });
  });
}

const CONFIGURE_TIMEOUT_MS = 30_000;

/** What to change in a conversation: its agent, then the model and effort it uses with that agent. */
export interface ConversationChange { engine?: string; provider?: string; modelId?: string; level?: string }

interface SocketEvent { type?: string; ownership?: unknown; readOnly?: unknown; error?: unknown; nonFatal?: boolean; status?: ConversationModel }

/** The model and effort a conversation uses. */
export interface ConversationModel { model?: { id?: string; provider?: string }; thinkingLevel?: string }

/**
 * Changes a local conversation's agent, model or effort through this node's own chat socket, as the conversation's own controls
 * do: another agent goes on in the conversation's next segment, and a model or effort is kept for its next turns. Resolves
 * once the conversation shows the change, with what it used before.
 */
export async function configureConversation(options: { projectId: string; engine: string; sessionId: string; label: string }, change: ConversationChange): Promise<ConversationModel | undefined> {
  const steps: Array<{ send: Record<string, unknown>; done: (event: SocketEvent) => boolean }> = [];
  if (change.engine && change.engine !== options.engine) steps.push({ send: { type: "setEngine", engine: change.engine }, done: (event) => event.type === "engineChanged" });
  if (change.modelId) steps.push({ send: { type: "setModel", provider: change.provider, modelId: change.modelId, ...(change.level ? { level: change.level } : {}) }, done: (event) => event.type === "status" && event.status?.model?.id === change.modelId });
  else if (change.level) steps.push({ send: { type: "setThinking", level: change.level }, done: (event) => event.type === "status" && event.status?.thinkingLevel === change.level });
  const { url, headers } = await localChatSocket(options);
  let before: ConversationModel | undefined;
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    let settled = false;
    let step = -1;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); socket.close();
      if (error) reject(error); else resolve();
    };
    const next = () => {
      step += 1;
      if (step >= steps.length) finish(); else socket.send(JSON.stringify(steps[step].send));
    };
    const timer = setTimeout(() => finish(new Error(`${options.label} could not change the conversation within ${CONFIGURE_TIMEOUT_MS / 1000} seconds`)), CONFIGURE_TIMEOUT_MS);
    socket.on("error", finish);
    socket.on("close", () => finish(new Error(`${options.label} connection closed before the conversation changed`)));
    socket.on("message", (raw) => {
      // Frames already received keep arriving after the last step closed the socket; there is no step left to check them against.
      if (settled) return;
      const event = JSON.parse(raw.toString()) as SocketEvent;
      if (step < 0) {
        if (event.type !== "ready") return;
        if (event.ownership || event.readOnly) { finish(new Error(`${options.label} conversation is not writable on this node`)); return; }
        before = event.status;
        next();
        return;
      }
      if (event.type === "error" && !event.nonFatal) finish(new Error(String(event.error)));
      else if (steps[step].done(event)) next();
    });
  });
  return before;
}

const recoveringQueues = new Set<string>();

/** Reopen an existing dispatch queue, without creating or resending a prompt. */
export async function wakePersistedConversationQueue(projectId: string, conversationId: string): Promise<{ conversationId: string; sessionId: string; engine: HarnessId } | undefined> {
  const key = `${projectId}:${conversationId}`;
  const prompt = listQueuedPrompts(key)[0];
  if (prompt?.dispatchState !== "pending" || promptQueuePaused(key)) return undefined;
  const segment = (await listConversationSegments(projectId, conversationId)).at(-1);
  if (!segment) return undefined;
  const { id: local } = await getClusterNode();
  const owner = await getConversationOwnership(segment.engine, segment.sessionId);
  if (owner ? owner.status !== "owned" || owner.ownerNodeId !== local : segment.originNodeId !== local) return undefined;
  if (prompt.bypassGuardian) {
    setPromptQueuePaused(key, true,"Safety bypass needs review");
    recordTurnFailure(segment.engine as HarnessId, segment.sessionId, "The earlier safety bypass cannot be reused after a restart or handoff. Review the queued request before continuing.");
    return undefined;
  }
  if (prompt.automationProfile && prompt.automationProfile.nodeId !== local) return undefined;
  const target = { conversationId, sessionId: segment.sessionId, engine: segment.engine as HarnessId };
  if (recoveringQueues.has(key)) return target;
  recoveringQueues.add(key);
  try {
    const { url, headers } = await localChatSocket({ ...target, projectId, label: "Queue recovery", worktreeId: segment.worktree?.id, author: prompt.author, automationProfile: prompt.automationProfile });
    const socket = new WebSocket(url, { headers });
    const timer = setTimeout(() => socket.close(), 30_000).unref();
    socket.on("message", data => {
      const frame = JSON.parse(data.toString()) as { type?: string; readOnly?: boolean; ownership?: unknown; prompts?: unknown[] };
      if (frame.type === "ready") { clearTimeout(timer); if (frame.readOnly || frame.ownership) socket.close(); }
      if (frame.type === "queuedPrompts" && !frame.prompts?.length || frame.type === "promptFailed" || frame.type === "error" || frame.type === "stopped") socket.close();
    });
    socket.on("error", error => console.warn("Could not reopen the saved conversation queue", error.message));
    socket.once("close", () => { clearTimeout(timer); recoveringQueues.delete(key); });
    return target;
  } catch (error) { recoveringQueues.delete(key); throw error; }
}

export function wakePersistedRequestQueue(projectId: string, requestId: string): ReturnType<typeof wakePersistedConversationQueue> {
  const key = pendingRequestQueue(projectId, requestId);
  return key ? wakePersistedConversationQueue(projectId, key.slice(projectId.length + 1)) : Promise.resolve(undefined);
}

export async function wakePersistedQueues(): Promise<void> {
  for (const key of pendingQueueKeys()) {
    const separator = key.indexOf(":");
    await wakePersistedConversationQueue(key.slice(0, separator), key.slice(separator + 1)).catch(error => console.warn("Queue recovery failed", error));
  }
}

export async function queueConversationPrompt(options: ConversationPromptOptions): Promise<void> {
  const { label } = options;
  const { url, headers } = await localChatSocket(options);
  const record = await getConversationRecord(options.projectId, options.engine, options.sessionId);
  const queueKey = `${options.projectId}:${record?.conversationId ?? options.sessionId}`;
  const startup: LocalPromptStartup | undefined = options.worktreeId ? {} : undefined;
  if (startup) localPromptStartups.set(headers.Authorization, startup);
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    let queueId: string | undefined;
    let destination = { engine: options.engine, sessionId: options.sessionId };
    let settled = false;
    // A responder owns the run once it is on: turns end and fail while it carries on. A completion check
    // counts from when it is seen on, so a prompt that fails before that still fails the run.
    let checking = false;
    let started = false;
    const responding = () => Boolean(queueId && options.scheduledAutoRespond && (checking || !options.scheduledAutoRespond.completionCheck));
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); socket.close();
      if (error) {
        if (queueId) cancelQueuedPrompt(queueKey, queueId);
        reject(error);
      } else resolve();
    };
    // Opening an isolated worktree can take longer than acknowledging a prompt.
    // Once sent, wait for the original request only. Never replay on a lost acknowledgement.
    const readySeconds = options.worktreeId ? 120 : 30;
    let sent = false;
    let timer = setTimeout(() => finish(new Error(`${label} conversation did not become ready within ${readySeconds} seconds`)), readySeconds * 1000);
    socket.on("error", finish);
    socket.on("close", (_code, reason) => finish(new Error(`${label} connection closed before completion: ${reason}`)));
    socket.on("message", raw => {
      if (settled) return;
      const event = JSON.parse(raw.toString());
      if (event.type === "ready") {
        if (event.ownership || event.readOnly) { finish(new Error(`${label} conversation is not writable on this node`)); return; }
        if (sent) return;
        sent = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error(`${label} prompt was sent but the queue did not acknowledge it within 30 seconds. Check the run before retrying.`)), 30_000);
        const queueSettings = options.queueSettings?.(event.status);
        socket.send(JSON.stringify({
          type: "prompt", message: options.message, requestId: options.requestId, ...(queueSettings ? { queueSettings } : {}),
          ...(options.scheduledAutoRespond ? { scheduledAutoRespond: options.scheduledAutoRespond } : {}),
          ...(options.images?.length ? { images: options.images } : {}), ...(options.files?.length ? { files: options.files } : {}),
        }));
      }
      if (event.type === "userMessage" && event.queued && event.requestId === options.requestId) {
        queueId = event.queueId;
        clearTimeout(timer);
        options.onQueued?.();
      }
      if (event.type === "engineChanged") {
        destination = { engine: event.engine, sessionId: event.sessionId };
        // Before start the switch belongs to onStarted. Later switches must not announce a second delivery.
        if (started) options.onDestinationChanged?.(destination);
      }
      if (event.type === "promptStarted" && event.queueId === queueId) {
        started = true;
        options.onStarted?.(destination);
        if (options.until === "started") finish();
      }
      if (event.type === "promptCompleted" && event.queueId === queueId && !responding()) { options.onCompleted?.(); finish(); }
      if (options.scheduledAutoRespond && queueId && event.type === "autoRespond" && event.state?.sourcePromptId === queueId) {
        if (event.state.status === "active") checking = true;
        else {
          const error = automationRunError(event.state);
          if (!error) options.onCompleted?.();
          finish(error ?? undefined);
        }
      }
      if (event.type === "queuedPromptCancelled" && event.queueId === queueId) finish(new Error(`${label} prompt was cancelled`));
      if ((event.type === "promptFailed" && event.queueId === queueId || event.type === "error" && event.nonFatal !== true) && !responding()) finish(new Error(event.error));
    });
  }).finally(() => {
    if (startup) localPromptStartups.delete(headers.Authorization);
  }).catch(async error => {
    if (startup?.connection) {
      // Closing the client does not stop the server's async setup. Close its side now and let
      // it finish any in-flight writes before the caller can delete the worktree.
      startup.connection.socket.close();
      await startup.connection.opening;
    }
    throw error;
  });
}
