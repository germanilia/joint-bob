import type { SessionSummary } from "../types.js";
import { snoozeHolds, type Snooze } from "./snoozes.js";

/** "snoozed": it would be under Needs you, but the person put it aside for now (snoozes.ts). */
export type BoardColumn = "needs-you" | "snoozed" | "running" | "review";

/** A Guardian review waiting on the person: what the agent wants to do. */
export interface BoardReview { id: string; title: string; subject: string; detail: string; expiresAt: string }
/** Why auto respond stopped, when it stopped on something the person has to look at. */
export interface BoardAutoRespondStop { kind: string; reason: string }
/** What Bob found when the conversation stopped for review: done, pushed on, or waiting for the person. */
export interface BoardReviewCheck { verdict: "done" | "continue" | "needs-user"; reason: string; by: string; pushes: number; pushPending: boolean; needsYou: boolean; checkedAt: string }

export interface BoardCard {
  projectId: string;
  projectName: string;
  /** Conversation identity; falls back to the session id for single-segment conversations. */
  conversationId: string;
  sessionId: string;
  path: string;
  title: string;
  column: BoardColumn;
  /** The conversation's own agent, which its project's routes name it by; `agentId` is the one that last drove it. */
  harnessId: string;
  agentId: string;
  agentLabel: string;
  agentModel: string | null;
  executionNodeId: string | null;
  updatedAt: string | null;
  turnRunning: boolean;
  backgroundRunning: boolean;
  /** The conversation's running summary, the card's live line. */
  summary: string | null;
  /** What a turn running on this machine is doing now: its tool and what it runs on, or the last line it wrote. */
  activity: string | null;
  autoRespondActive: boolean;
  /** Who started the conversation. */
  startedBy: "you" | "bob";
  pendingReviews: BoardReview[];
  autoRespondStop: BoardAutoRespondStop | null;
  /** Someone has taken control: Bob and auto respond leave the conversation alone. */
  controlledBy: "you" | "someone-else" | null;
  reviewCheck: BoardReviewCheck | null;
  /** Set while it is put aside: when it comes back on its own (null: once something new happens) and since when. */
  snooze: { until: string | null; snoozedAt: string } | null;
  /** It runs on another person's machine: the Inbox lists it so nothing is missing. It can be marked reviewed or done from here, nothing else. */
  othersMachine?: boolean;
  /** The Joint Bob worktree it runs in, for the row's badge. */
  worktree: { id: string; name: string; color: string } | null;
  /** The engine the conversation's pin names: its first segment's, which never changes, so a pin survives a switch of agent. */
  pinEngine: string;
  /** The agent of every segment of the conversation, for the menu entries that copy all of its history (Fork, Move or copy). */
  engines: string[];
  /** A run of a scheduled automation, for the Inbox's Hide automations switch. */
  scheduled: boolean;
  /** The automation that started it, if one did: the Inbox files it in that automation's folder, out of the person's groups. */
  automation: BoardAutomation | null;
  /** The transcript of the conversation that started this one (a sub-agent's parent), so the Inbox can fold it under the parent. */
  parentPath: string | null;
  /** The conversation's label, for the Inbox's label filter. */
  classification: string | null;
  /** Everyone who has written in it, for the Inbox's "Mine" filter. */
  authorIds: string[];
}

export interface BoardProject {
  projectId: string;
  projectName: string;
  sessions: SessionSummary[];
}

export interface BoardSources {
  summaryOf(projectId: string, conversationId: string): string | null;
  autoRespondActive(projectId: string, conversationId: string): boolean;
  startedByBob(projectId: string, sessionId: string): boolean;
  pendingReviews(projectId: string, conversationId: string): BoardReview[];
  autoRespondStop(projectId: string, conversationId: string): BoardAutoRespondStop | null;
  controlledBy(projectId: string, conversationId: string): "you" | "someone-else" | null;
  reviewCheck(projectId: string, conversationId: string): BoardReviewCheck | null;
  activityOf(projectId: string, conversationId: string): string | null;
  snoozeOf(projectId: string, conversationId: string): Snooze | null;
}

/** The conversation has activity after the moment given: someone wrote to it, or it ran. */
const movedOnSince = (updatedAt: string | undefined, since: string): boolean => Boolean(updatedAt) && Date.parse(updatedAt!) > Date.parse(since);

/** A schedule or a webhook that started a conversation; the name is added where the automations are known. */
export interface BoardAutomation { kind: "schedule" | "webhook"; id: string; name?: string | null }

/** Started by a schedule or a webhook, not by a person. A webhook to an assistant is its chat with a person, so it is not one. */
export function automationOf(session: Pick<SessionSummary, "cronTaskId" | "webhookHistory">): BoardAutomation | null {
  if (session.cronTaskId) return { kind: "schedule", id: session.cronTaskId };
  if (session.webhookHistory && !session.webhookHistory.assistant) return { kind: "webhook", id: session.webhookHistory.webhookId };
  return null;
}

/** Running conversations and finished ones waiting for review, newest activity first. */
export function buildBoard(projects: BoardProject[], sources: BoardSources, now = Date.now()): BoardCard[] {
  const cards: BoardCard[] = [];
  for (const project of projects) {
    for (const session of project.sessions) {
      const running = Boolean(session.running);
      // Background tasks left after the answer keep it alive but not working: it waits for the person like any finished turn.
      const working = Boolean(session.turnRunning || session.waitActive);
      const conversationId = session.conversationId ?? session.id;
      const pendingReviews = sources.pendingReviews(project.projectId, conversationId);
      const needsReview = session.reviewState === "needs_review";
      const waitingToStart = !working && Boolean(session.pendingPromptCount);
      const autoRespondStop = needsReview && !working ? sources.autoRespondStop(project.projectId, conversationId) : null;
      const reviewCheck = sources.reviewCheck(project.projectId, conversationId);
      // Bob checked it and found it waits for the person: it stays under Needs you until they answer it (it moves on after the
      // check), close it, or tell Bob to leave it. Opening it to look is not answering it.
      const checkedForYou = !working && Boolean(reviewCheck?.needsYou) && !movedOnSince(session.updatedAt, reviewCheck!.checkedAt);
      if (!running && !needsReview && !pendingReviews.length && !checkedForYou && !waitingToStart) continue;
      // Marked done: leftover background tasks do not bring it back, but a Guardian decision still needs a person.
      if (session.doneAt && !working && !pendingReviews.length) continue;
      const needsYou = Boolean(pendingReviews.length || autoRespondStop || checkedForYou || waitingToStart);
      const snooze = needsYou ? sources.snoozeOf(project.projectId, conversationId) : null;
      const snoozed = snooze !== null && snoozeHolds(snooze, { running, updatedAt: session.updatedAt, reviewIds: pendingReviews.map((review) => review.id) }, now);
      cards.push({
        projectId: project.projectId,
        projectName: project.projectName,
        conversationId,
        sessionId: session.id,
        path: session.path,
        title: session.title,
        column: needsYou ? (snoozed ? "snoozed" : "needs-you") : working || (running && !needsReview) ? "running" : "review",
        harnessId: session.harnessId,
        agentId: session.agentId,
        agentLabel: session.agentLabel,
        agentModel: session.agentModel ?? null,
        executionNodeId: session.executionNodeId ?? null,
        updatedAt: session.updatedAt ?? null,
        turnRunning: Boolean(session.turnRunning),
        backgroundRunning: Boolean(session.backgroundRunning),
        summary: waitingToStart ? session.promptStartError ?? "Message queued; waiting to start." : sources.summaryOf(project.projectId, conversationId),
        activity: running && !pendingReviews.length ? sources.activityOf(project.projectId, conversationId) : null,
        autoRespondActive: sources.autoRespondActive(project.projectId, conversationId),
        startedBy: sources.startedByBob(project.projectId, session.id) || sources.startedByBob(project.projectId, conversationId) ? "bob" : "you",
        pendingReviews,
        autoRespondStop,
        controlledBy: sources.controlledBy(project.projectId, conversationId),
        reviewCheck,
        snooze: snoozed && snooze ? { until: snooze.until, snoozedAt: snooze.snoozedAt } : null,
        pinEngine: session.segments?.[0]?.engine ?? session.harnessId,
        engines: session.segments?.map(({ engine }) => engine) ?? [session.harnessId],
        scheduled: Boolean(session.cronTaskId),
        automation: automationOf(session),
        parentPath: session.parentSessionPath ?? null,
        classification: session.classification ?? null,
        authorIds: session.authorIds ?? [],
        worktree: session.worktree ? { id: session.worktree.id, name: session.worktree.name, color: session.worktree.color } : null,
      });
    }
  }
  return cards.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}
