import { getConversationRecord } from "../conversation-records.js";
import type { ConversationEngine } from "../conversation-ownership.js";
import { markWorktreeConversation, peekProjectWorktree, type ProjectWorktree } from "../project-worktrees.js";

/**
 * The worktree a conversation's record names, when this node has a copy of it. A harness switch saves the old
 * segment's worktree on the new segment's record; until 2.378.9 it wrote no worktree marker for the new segment, so
 * that segment reopened in the project folder and its own worktree refused to merge it.
 * fix: "Only this worktree's conversation or creator may integrate it" for a conversation switched from Antigravity to Codex (Mac, 2026-12-15).
 */
export async function savedConversationWorktree(projectId: string, engine: ConversationEngine, sessionId: string): Promise<ProjectWorktree | undefined> {
  const saved = (await getConversationRecord(projectId, engine, sessionId))?.worktree;
  return saved ? peekProjectWorktree(projectId, saved.id) : undefined;
}

/**
 * A segment a harness switch makes runs in the old segment's worktree. Its marker makes it that worktree's conversation:
 * it may merge the worktree, and the worktree is not merged or deleted by another conversation while it runs. Without
 * the marker the record above still finds the worktree, so a failure here does not stop the switch.
 */
export async function markSwitchedSegmentWorktree(projectId: string, worktreeId: string, engine: ConversationEngine, sessionId: string): Promise<void> {
  try {
    if (await peekProjectWorktree(projectId, worktreeId)) await markWorktreeConversation(projectId, worktreeId, engine, sessionId);
  } catch (error) { console.warn("Could not mark the switched conversation's worktree", error); }
}
