import type { AuthSession } from "../auth.js";
import { automationOf, buildBoard, type BoardAutomation, type BoardCard, type BoardProject } from "../control-center/board.js";
import { otherPersonsMachine } from "../control-center/clusters-data.js";
import { bobStartedKeys } from "../control-center/started.js";
import { listAutoResponders } from "../conversation-auto-respond.js";
import { leaseHolder } from "../control-center/leases.js";
import { allPendingGuardianReviews } from "../guardian/reviews.js";
import { storedDigest } from "../conversation-digest.js";
import { bobDatabase } from "../control-center/bob-store.js";
import { listReviewChecks } from "../control-center/review-check.js";
import { listSnoozes } from "../control-center/snoozes.js";
import { getClusterNode } from "../cluster.js";
import { liveActivity } from "./control-center-live.js";
import { remoteLiveAtOnce } from "./control-center-live-remote.js";
import type { ProjectRecord, SessionSummary } from "../types.js";
import { projectsWithSharedNames } from "./projects.js";
import { noteUnannouncedRunChanges, sharedProjectSessions } from "./sessions-helpers.js";

export interface LoadedBoard { cards: BoardCard[]; projects: ProjectRecord[]; earlier?: EarlierConversation[] }

/** A conversation that is not on the board (nothing runs, nothing waits): the workspace's Earlier group lists them so nothing is left out of the Inbox. */
export interface EarlierConversation {
  projectId: string; projectName: string; conversationId: string; sessionId: string; path: string; harnessId: string;
  agentLabel: string; agentModel: string | null; title: string; updatedAt: string | null; done: boolean; executionNodeId: string | null;
  /** A run of a scheduled automation: the Inbox's Scheduled group. */
  scheduled: boolean;
  /** The automation that started it: the Inbox files it in that automation's folder. */
  automation: BoardAutomation | null;
  /** A copy this person can read but not write in. */
  readOnly: boolean;
  /** Nothing written in it yet. */
  fresh: boolean;
  worktree: { id: string; name: string; color: string } | null;
  pinEngine: string;
  engines: string[];
  parentPath: string | null;
  classification: string | null;
  authorIds: string[];
}

const FRESH_DRAFT_MS = 24 * 60 * 60 * 1000;

/**
 * A conversation another of the person's machines runs has its summary and its turn's activity there: each such machine is asked
 * once, for all its cards, so the board shows them wherever it is opened.
 */
async function fillFromOtherMachines(cards: BoardCard[]): Promise<void> {
  const here = (await getClusterNode()).id;
  const byMachine = new Map<string, BoardCard[]>();
  for (const card of cards) {
    if (!card.executionNodeId || card.executionNodeId === here) continue;
    byMachine.set(card.executionNodeId, [...byMachine.get(card.executionNodeId) ?? [], card]);
  }
  await Promise.all([...byMachine].map(async ([nodeId, theirs]) => {
    // As that machine said last; it is asked again behind this answer (control-center-live-remote.ts).
    const live = await remoteLiveAtOnce(nodeId, theirs.map(({ projectId, conversationId }) => ({ projectId, conversationId })));
    for (const card of theirs) {
      const found = live.get(`${card.projectId}:${card.conversationId}`);
      if (!found) continue;
      // The machine that runs it has the newest summary; one kept here is from before it moved.
      card.summary = found.summary ?? card.summary;
      if (card.column === "running") card.activity = found.activity;
    }
  }));
}

/** The board for one signed-in person: running and review-ready conversations across every project they can see. */
/**
 * `othersMachines`: the Inbox also lists conversations other people's machines run. They can be marked reviewed or done from
 * here, and are never under Needs you (nothing here can answer them). Bob, reports and the control center leave them to the Clusters tab.
 */
export async function loadBoard(session: AuthSession, options: { earlier?: boolean; othersMachines?: boolean } = {}): Promise<LoadedBoard> {
  const [projects, autoResponders, bobStarted] = await Promise.all([
    projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }),
    listAutoResponders(),
    bobStartedKeys(),
    noteUnannouncedRunChanges(),
  ]);
  const autoActive = new Set(autoResponders.filter((state) => state.status === "active").map((state) => `${state.projectId}:${state.conversationId}`));
  // Auto respond that stopped on something only the person can settle; stopping it themselves, or a failed turn nobody can fix by answering, is not one.
  const autoStopped = new Map(autoResponders.filter((state) => state.status === "stopped" && state.stopKind && !["user-stopped"].includes(state.stopKind)).map((state) => [`${state.projectId}:${state.conversationId}`, { kind: state.stopKind!, reason: state.stopReason ?? "" }]));
  const reviews = allPendingGuardianReviews();
  const db = await bobDatabase();
  const snoozes = new Map(listSnoozes(db, session.accountId).map((snooze) => [`${snooze.projectId}:${snooze.conversationId}`, snooze]));
  const checks = new Map(listReviewChecks(db).map(({ projectId, conversationId, verdict, reason, by, pushes, pushPending, needsYou, checkedAt }) => [`${projectId}:${conversationId}`, { verdict, reason, by, pushes, pushPending, needsYou, checkedAt }]));
  // Other people's agents have their own tab (Clusters); nothing on this board can answer or run them.
  const theirs = await otherPersonsMachine();
  const groups = await Promise.all(projects.map(async (project) => ({
    projectId: project.id,
    projectName: project.name,
    sessions: (await sharedProjectSessions(project, session.userId, session.accountId, false, Infinity, false)).filter((entry) => options.othersMachines || !theirs(entry.executionNodeId)),
  })));
  const cards = buildBoard(groups, {
    summaryOf: (projectId, conversationId) => storedDigest(projectId, conversationId)?.summary ?? null,
    autoRespondActive: (projectId, conversationId) => autoActive.has(`${projectId}:${conversationId}`),
    startedByBob: (projectId, sessionId) => bobStarted.has(`${projectId}:${sessionId}`),
    pendingReviews: (projectId, conversationId) => reviews.filter((review) => review.projectId === projectId && review.conversationId === conversationId).map(({ id, title, subject, detail, expiresAt }) => ({ id, title, subject, detail, expiresAt })),
    autoRespondStop: (projectId, conversationId) => autoStopped.get(`${projectId}:${conversationId}`) ?? null,
    controlledBy: (projectId, conversationId) => { const holder = leaseHolder(projectId, conversationId); return holder === null ? null : holder === session.accountId ? "you" : "someone-else"; },
    reviewCheck: (projectId, conversationId) => checks.get(`${projectId}:${conversationId}`) ?? null,
    activityOf: liveActivity,
    snoozeOf: (projectId, conversationId) => snoozes.get(`${projectId}:${conversationId}`) ?? null,
  });
  for (const card of cards) {
    if (!theirs(card.executionNodeId)) continue;
    card.othersMachine = true;
    if (card.column === "needs-you" || card.column === "snoozed") card.column = card.turnRunning ? "running" : "review";
  }
  await fillFromOtherMachines(cards.filter((card) => !card.othersMachine));
  return { cards, projects, earlier: options.earlier ? earlierConversations(groups, cards) : undefined };
}

/**
 * Every other conversation, newest first, so the Inbox leaves nothing out: finished scheduled runs, done ones and read-only copies
 * are listed and flagged. Only drafts nobody wrote in are left out, once they are a day old (they are what a cleaned-up transcript leaves).
 */
export function earlierConversations(groups: BoardProject[], cards: BoardCard[], now = Date.now()): EarlierConversation[] {
  const onBoard = new Set(cards.map((card) => `${card.projectId}:${card.conversationId}`));
  const written = (entry: SessionSummary): boolean => !entry.draft || Boolean(entry.segments?.some((segment) => !segment.draft));
  const justMade = (entry: SessionSummary): boolean => Boolean(entry.updatedAt) && now - Date.parse(entry.updatedAt!) < FRESH_DRAFT_MS;
  return groups.flatMap((group) => group.sessions
    .filter((entry) => (written(entry) || justMade(entry)) && !onBoard.has(`${group.projectId}:${entry.conversationId ?? entry.id}`))
    .map((entry): EarlierConversation => ({
      projectId: group.projectId, projectName: group.projectName, conversationId: entry.conversationId ?? entry.id, sessionId: entry.id, path: entry.path,
      harnessId: entry.harnessId, agentLabel: entry.agentLabel, agentModel: entry.agentModel ?? null, title: entry.title, updatedAt: entry.updatedAt ?? null, done: Boolean(entry.doneAt),
      executionNodeId: entry.executionNodeId ?? null, scheduled: Boolean(entry.cronTaskId), automation: automationOf(entry), readOnly: Boolean(entry.readOnly), fresh: !written(entry),
      pinEngine: entry.segments?.[0]?.engine ?? entry.harnessId,
      engines: entry.segments?.map(({ engine }) => engine) ?? [entry.harnessId],
      parentPath: entry.parentSessionPath ?? null,
      classification: entry.classification ?? null,
      authorIds: entry.authorIds ?? [],
      worktree: entry.worktree ? { id: entry.worktree.id, name: entry.worktree.name, color: entry.worktree.color } : null,
    })))
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/**
 * A conversation that is not on the board, as the list shows it: one marked done (Past), or an open one that was reviewed and
 * waits for nothing (`doneAt` null), which stays in the Inbox until it is marked done.
 */
export interface PastConversation {
  projectId: string; projectName: string; conversationId: string; sessionId: string; path: string; harnessId: string;
  agentLabel: string; agentModel: string | null; title: string; doneAt: string | null; updatedAt: string | null; executionNodeId: string | null;
  /** The agent of every segment, for the menu entries that copy all of its history. */
  engines: string[];
  /** The running summary, cut: the list searches it, the panel shows it. */
  summary: string | null;
}
const PAST_LIMIT = 300;
const PAST_SUMMARY_CHARACTERS = 800;

/**
 * The newest done and open conversations; omit scheduled runs, entirely empty drafts and read-only copies.
 * An empty newest segment after a harness switch does not erase earlier history. The open ones include the board: the list drops those.
 */
export function pastConversations(groups: BoardProject[], summaryOf: (projectId: string, conversationId: string) => string | null): PastConversation[] {
  const found = groups.flatMap((group) => group.sessions
    .filter((entry) => !entry.readOnly && !entry.cronTaskId && (!entry.draft || entry.segments?.some((segment) => !segment.draft)))
    .map((entry) => ({ group, entry })));
  const newest = (key: "doneAt" | "updatedAt") => (a: typeof found[number], b: typeof found[number]) => (b.entry[key] ?? "").localeCompare(a.entry[key] ?? "");
  const done = found.filter(({ entry }) => entry.doneAt).sort(newest("doneAt")).slice(0, PAST_LIMIT);
  const open = found.filter(({ entry }) => !entry.doneAt).sort(newest("updatedAt")).slice(0, PAST_LIMIT);
  return [...done, ...open].map(({ group, entry }): PastConversation => {
    const conversationId = entry.conversationId ?? entry.id;
    return {
      projectId: group.projectId, projectName: group.projectName, conversationId, sessionId: entry.id, path: entry.path, harnessId: entry.harnessId,
      agentLabel: entry.agentLabel, agentModel: entry.agentModel ?? null, title: entry.title, doneAt: entry.doneAt ?? null, updatedAt: entry.updatedAt ?? null,
      executionNodeId: entry.executionNodeId ?? null,
      engines: entry.segments?.map(({ engine }) => engine) ?? [entry.harnessId],
      summary: summaryOf(group.projectId, conversationId)?.slice(0, PAST_SUMMARY_CHARACTERS) ?? null,
    };
  });
}

/** What the list shows besides the board, across every project the person can see: the Past view, the reviewed ones of the Inbox, and the search over both. */
export async function loadPast(session: AuthSession): Promise<PastConversation[]> {
  const [projects, theirs] = await Promise.all([projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false }), otherPersonsMachine()]);
  const groups = await Promise.all(projects.map(async (project) => ({
    projectId: project.id,
    projectName: project.name,
    sessions: (await sharedProjectSessions(project, session.userId, session.accountId)).filter((entry) => !theirs(entry.executionNodeId)),
  })));
  return pastConversations(groups, (projectId, conversationId) => storedDigest(projectId, conversationId)?.summary ?? null);
}
