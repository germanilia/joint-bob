import { z } from "zod";
import { isTwinOrigin } from "../account-keys.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { storedDigest } from "../conversation-digest.js";
import { resolveProjectAlias } from "../replication.js";
import { liveActivity } from "./control-center-live.js";
import { sendError } from "./http-auth.js";
import { getRuntimePeer, runtimeFetch } from "./runtime-peers.js";
import { app } from "./state.js";

// A conversation's summary and what its turn does now are kept by the machine that runs it. The board on another of the person's
// machines asks that one, once per board and machine, so a card shows them wherever the board is opened. A machine that does not
// answer in time, or runs a version without this route, leaves those cards as they are, and is not asked again for a minute.

const ASK_TIMEOUT_MS = 1_500;
const QUIET_MS = 60_000;
const MAX_CONVERSATIONS = 300;

export interface RemoteLive { projectId: string; conversationId: string; summary: string | null; activity: string | null }

const askSchema = z.object({ conversations: z.array(z.object({ projectId: z.string().min(1).max(240), conversationId: z.string().min(1).max(240) }).strict()).max(MAX_CONVERSATIONS) }).strict();
const answerSchema = z.object({ conversations: z.array(z.object({ projectId: z.string(), conversationId: z.string(), summary: z.string().nullable(), activity: z.string().nullable() })) });

const quietUntil = new Map<string, number>();

/** What another machine knows about the conversations it runs, keyed `projectId:conversationId` in this machine's project ids. */
export async function askRemoteLive(nodeId: string, conversations: Array<{ projectId: string; conversationId: string }>): Promise<Map<string, RemoteLive>> {
  const found = new Map<string, RemoteLive>();
  if (!conversations.length || (quietUntil.get(nodeId) ?? 0) > Date.now()) return found;
  try {
    const peer = await getRuntimePeer(nodeId);
    if (!peer) throw new Error("not reachable");
    const reply = await runtimeFetch(`${peer.url}/api/cluster/control-center/live`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversations: conversations.slice(0, MAX_CONVERSATIONS) }), signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!reply.ok) throw new Error(`answered ${reply.status}`);
    for (const entry of answerSchema.parse(await reply.json()).conversations) found.set(`${entry.projectId}:${entry.conversationId}`, entry);
    quietUntil.delete(nodeId);
  } catch (error) {
    quietUntil.set(nodeId, Date.now() + QUIET_MS);
    console.warn(`Could not ask machine ${nodeId} what its conversations do`, error instanceof Error ? error.message : error);
  }
  return found;
}

/** How long a machine's answer stands before the board asks it again, behind the answer. */
const ANSWER_CURRENT_MS = 3_000;
/** An answer this old is not shown: the machine has not answered since, and what its turns did then is no longer news. */
const ANSWER_KEPT_MS = 2 * 60_000;
const answered = new Map<string, { at: number; found: Map<string, RemoteLive> }>();
const askingNow = new Map<string, Promise<Map<string, RemoteLive>>>();

function askAndKeep(nodeId: string, conversations: Array<{ projectId: string; conversationId: string }>): Promise<Map<string, RemoteLive>> {
  const pending = askingNow.get(nodeId);
  if (pending) return pending;
  const asking = askRemoteLive(nodeId, conversations).then((found) => {
    // A machine that did not answer keeps what it said last: it is shown until it answers again.
    if (found.size || !answered.has(nodeId)) answered.set(nodeId, { at: Date.now(), found });
    return found;
  }).finally(() => askingNow.delete(nodeId));
  askingNow.set(nodeId, asking);
  return asking;
}

/**
 * What another machine said about its conversations, without waiting for it: the board is read many times a minute and the
 * other machine answers through a relay. Only a machine never heard from is waited for, as long as `askRemoteLive` waits.
 */
export async function remoteLiveAtOnce(nodeId: string, conversations: Array<{ projectId: string; conversationId: string }>): Promise<Map<string, RemoteLive>> {
  if (!conversations.length) return new Map();
  const known = answered.get(nodeId);
  if (!known || Date.now() - known.at > ANSWER_KEPT_MS) return askAndKeep(nodeId, conversations);
  if (Date.now() - known.at >= ANSWER_CURRENT_MS) void askAndKeep(nodeId, conversations);
  return known.found;
}

/** One of the person's own machines asks about conversations this machine runs. It names projects by its own ids; the answer keeps them. */
app.post(["/api/cluster/control-center/live", "/api/cluster/v2/runtime/control-center/live"], async (request, response, next) => {
  try {
    if (!response.locals.machineAuth) { sendError(response, 401, "Unauthorized"); return; }
    const db = await clusterV2Database();
    if (!isTwinOrigin(db, response.locals.machineNodeId as string)) { sendError(response, 403, "Only the person's own machines can ask this"); return; }
    const { conversations } = askSchema.parse(request.body);
    response.json({
      conversations: conversations.map(({ projectId, conversationId }) => {
        const here = resolveProjectAlias(db, projectId);
        return { projectId, conversationId, summary: storedDigest(here, conversationId)?.summary ?? null, activity: liveActivity(here, conversationId) };
      }),
    });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    next(error);
  }
});
