import path from "node:path";
import type { AuthSession } from "../auth.js";
import { getClusterNode } from "../cluster.js";
import { clusterV2Database } from "../cluster-v2-store.js";
import { getSettings } from "../settings.js";
import { systemControlConfig, type ConversationModel } from "./system-control.js";
import { bobAutoRespondConfig, bobDelegationConfig, DELEGATION_BRIEF } from "../control-center/auto-respond.js";
import type { BobSettings } from "../control-center/bob-store.js";
import { recordBobStart } from "../control-center/started.js";
import { enableAutoRespond } from "../conversation-auto-respond.js";
import { getConversationRecord } from "../conversation-records.js";
import { listDiscoveredHarnesses } from "../harnesses/registry.js";
import type { RoutingScope } from "../prompt-queue.js";
import { poolMemberCompatible, resolveClusterSubscriptionPools } from "../provider-profiles/pool-sharing.js";
import { getSubscriptionPool } from "../provider-profiles/pools.js";
import { accessibleProviderProfile, listSubscriptionSelections } from "../provider-profiles/store.js";
import { createQuickNote } from "../quick-notes.js";
import type { HarnessId, ProjectRecord } from "../types.js";
import { persistTaskAttachments, promptTextWithAttachments } from "./chat.js";
import type { PromptAttachment } from "./conversation-prompt.js";
import { iconHarnessId } from "./label-icon.js";
import { launchQuickNote } from "./quick-note-dispatch.js";

/** What the person attached to their message to Bob, as the conversation message box sends it. */
export interface BobAttachments { images: PromptAttachment[]; files: PromptAttachment[] }

/** Saves attachments into the project's attachments folder, where the agent reading the message can open them by path. */
export async function saveBobAttachments(project: ProjectRecord, attachments: BobAttachments): Promise<Array<{ kind: "image" | "file"; name: string; path: string }>> {
  const saved = await persistTaskAttachments(project.path, attachments.images, attachments.files);
  return saved.map((attachment) => ({ kind: attachment.kind, name: attachment.name, path: path.resolve(project.path, attachment.path) }));
}

async function turnOnAutoRespond(session: AuthSession, settings: BobSettings, projectId: string, harnessId: HarnessId, sessionId: string, nodeId: string | null, delegated: boolean): Promise<string> {
  if (nodeId && nodeId !== (await getClusterNode()).id) return " Auto respond stays off: it only runs on the machine that owns the conversation.";
  try {
    const record = await getConversationRecord(projectId, harnessId, sessionId);
    const controlled = !delegated && settings.systemControl;
    const config = delegated ? await bobDelegationConfig(settings, harnessId)
      : controlled ? systemControlConfig(settings.systemInstructions, "", startingModel(harnessId)) : await bobAutoRespondConfig(settings, harnessId);
    await enableAutoRespond(projectId, record?.conversationId ?? sessionId, config, null, session.accountId);
    if (controlled) return " It is under system control: I drive it with your standing instructions until it is ready for review.";
    return delegated
      ? " I'm driving it: I'll answer it, push it on and check its work end to end, and bring it back when it is ready for review, or when it needs something only you can give."
      : " I turned on auto respond for it: I'll answer its routine questions, and it stops for anything that needs you.";
  } catch (error) {
    return ` I could not turn on auto respond: ${error instanceof Error ? error.message : "unknown error"}.`;
  }
}

/** The person's instructions with the brief that tells the agent Bob drives the work and what Bob expects at its end. */
export function delegatedBrief(instructions: string): string {
  return `${instructions.trim()}\n\n---\n${DELEGATION_BRIEF}`;
}

/** The model a conversation Bob starts runs on: its agent's default here, so system control runs on the same pool. */
function startingModel(harnessId: string): ConversationModel {
  const model = getSettings().conversationDefaults[harnessId];
  if (!model) throw new Error(`No default model for ${harnessId} on this machine`);
  return { harnessId, provider: model.provider, modelId: model.modelId, reasoning: model.thinkingLevel };
}

export function titleOf(message: string): string {
  const line = message.split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

function harnessForPoolProvider(provider: string): HarnessId {
  if (provider === "claude" || provider === "anthropic") return "claude";
  if (provider === "codex") return "codex";
  if (provider === "kiro") return "kiro";
  if (provider === "antigravity") return "antigravity";
  return "pi";
}

/**
 * Picks the starting harness (and Full Auto routing scope for unordered/multi-agent pools) for a conversation
 * Bob creates in `project`, matching the subscription pool or sign-in assigned to that project
 * (mandatory cluster pool > project > workspace > default > icon fallback).
 */
export async function projectPoolLaunch(accountId: string, project: ProjectRecord): Promise<{ harnessId: HarnessId; routingScope?: RoutingScope }> {
  const configured = new Set(listDiscoveredHarnesses().filter((adapter) => adapter.runtime).map((adapter) => adapter.id));
  const usable = (id: HarnessId) => configured.has(id);

  try {
    const [local, db] = await Promise.all([getClusterNode(), clusterV2Database()]);
    const assignments = resolveClusterSubscriptionPools(db, local.id, project.id);
    if (assignments.length === 1 && assignments[0].manifest) {
      const { manifest, poolOwnerNodeId } = assignments[0];
      const ownedHere = poolOwnerNodeId === local.id;
      const ordered = Boolean(manifest.preferredModels?.length);
      for (const entry of manifest.preferredModels ?? []) {
        const engine = harnessForPoolProvider(entry.provider);
        if (usable(engine) && (ownedHere || !["kiro", "antigravity", "codex"].includes(entry.provider))) {
          return { harnessId: engine };
        }
      }
      const compatibleEngines: HarnessId[] = [];
      for (const member of manifest.members) {
        const engine = harnessForPoolProvider(member.provider);
        if (usable(engine) && poolMemberCompatible(engine, member.provider, ownedHere, ordered) && !compatibleEngines.includes(engine)) {
          compatibleEngines.push(engine);
        }
      }
      if (compatibleEngines.length) {
        // Unordered / multi-harness cluster pools run Full Auto ("all") so Bob Auto can route across every pool member.
        return { harnessId: compatibleEngines[0], routingScope: "all" };
      }
    }
  } catch { /* fall through to project/workspace/default selections */ }

  try {
    const selections = listSubscriptionSelections(accountId);
    const orderedScopes = [
      ...selections.filter((entry) => entry.scope === "project" && entry.scopeId === project.id),
      ...(project.type ? selections.filter((entry) => entry.scope === "workspace" && entry.scopeId === project.type) : []),
      ...selections.filter((entry) => entry.scope === "default"),
    ];
    for (const entry of orderedScopes) {
      if (entry.poolId) {
        try {
          const pool = getSubscriptionPool(accountId, entry.poolId);
          for (const pref of pool.preferredModels ?? []) {
            const engine = harnessForPoolProvider(pref.provider);
            if (usable(engine)) return { harnessId: engine };
          }
          const memberEngines: HarnessId[] = [];
          for (const member of pool.members) {
            try {
              const profile = accessibleProviderProfile(accountId, member.profileId, "interactive");
              const engine = harnessForPoolProvider(profile.provider);
              if (usable(engine) && !memberEngines.includes(engine)) memberEngines.push(engine);
            } catch { /* try next member */ }
          }
          if (memberEngines.length) {
            return { harnessId: memberEngines[0], routingScope: "all" };
          }
        } catch { /* try next selection */ }
      } else if (entry.profileId) {
        const engine = harnessForPoolProvider(entry.provider);
        if (usable(engine)) return { harnessId: engine };
      }
    }
  } catch { /* fall through */ }

  return { harnessId: iconHarnessId() as HarnessId, routingScope: "all" };
}

/**
 * Starts a conversation in a project the way Bob starts work: a quick note launched with the given agent, marked as started by
 * Bob, with auto respond turned on when asked. Delegated, the agent is told Bob drives it, and Bob's responder drives it to a
 * verified end (see bobDelegationConfig). The note to add to Bob's reply says what happened with auto respond.
 */
export async function startBobConversation(args: { session: AuthSession; settings: BobSettings; project: ProjectRecord; title: string; brief: string; harnessId: string; routingScope?: RoutingScope; autoRespond: boolean; delegated?: boolean; attachments?: BobAttachments; secretAccountIds?: string[] }): Promise<{ sessionId: string | null; autoRespondNote: string }> {
  // Images go with the note, as a pasted image goes with a message; files wait in the project, where the note runs, and the brief names them.
  const images = (args.attachments?.images ?? []).map(({ name, mimeType, data }) => ({ kind: "image" as const, name, mimeType, data }));
  const files = args.attachments?.files.length ? await saveBobAttachments(args.project, { images: [], files: args.attachments.files }) : [];
  const asked = args.delegated ? delegatedBrief(args.brief) : args.brief;
  const brief = files.length ? promptTextWithAttachments(asked, [], files) : asked;
  const note = createQuickNote({ projectId: args.project.id, title: args.title, content: brief, harnessId: args.harnessId, images, secretAccountIds: args.secretAccountIds });
  const started = await launchQuickNote(note.id, args.routingScope ? { routingScope: args.routingScope } : undefined);
  if (started.sessionId) await recordBobStart(args.project.id, started.sessionId, args.session.accountId);
  const autoRespondNote = started.sessionId && (args.autoRespond || args.delegated || args.settings.systemControl)
    ? await turnOnAutoRespond(args.session, args.settings, args.project.id, args.harnessId as HarnessId, started.sessionId, note.nodeId, Boolean(args.delegated))
    : "";
  return { sessionId: started.sessionId ?? null, autoRespondNote };
}
