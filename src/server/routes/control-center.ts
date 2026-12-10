import { existsSync } from "node:fs";
import { z } from "zod";
import type { AuthSession } from "../../auth.js";
import { getGuardianSettings, productionGuardCoverage, updateGuardianSettings } from "../../guardian/settings.js";
import { productionGuardStatus, withProductionGuard } from "../../guardian/production-rule.js";
import { allPendingGuardianReviews, decideGuardianReview, pendingGuardianReviews } from "../../guardian/reviews.js";
import { privateConversationVisible } from "../../conversation-privacy.js";
import { isInternalSession } from "../../internal-sessions.js";
import { getProject, listProjects, projectVisible } from "../../store.js";
import { isKeptOut, keepBobOut, leaseHolder, loadKeptOut, releaseLease, takeLease } from "../../control-center/leases.js";
import { requireAdmin } from "../admin.js";
import { announceToAllClients, broadcastToAllClients } from "../realtime.js";
import { sendError } from "../http-auth.js";
import { actingAccountFromSession } from "../../account-context.js";
import { bobDatabase, countBobMessages, rememberBobAccount, type BobMessage } from "../../control-center/bob-store.js";
import { asideNow, conversationsOfMessage, listSnoozes, writeSnooze } from "../../control-center/snoozes.js";
import { overviewConversations } from "../../control-center/overview.js";
import { bobStartedKeys } from "../../control-center/started.js";
import type { BoardAutomation } from "../../control-center/board.js";
import { cardDetail } from "../../control-center/card-detail.js";
import { createMoveEnvironment } from "../../control-center/moves-runtime.js";
import { loadConversationMessages } from "../conversation-turns.js";
import { storedDigest } from "../../conversation-digest.js";
import { gitCommitHistory, gitStatus } from "../../git-review.js";
import { knowledgeDirectory, readSubjects } from "../../project-knowledge.js";
import { projectsWithSharedNames } from "../projects.js";
import { ConversationTransferError, sharedProjectSessions } from "../sessions-helpers.js";
import { startMemorySync } from "../../control-center/memory-sync.js";
import { loadBoard, loadPast } from "../control-center-board.js";
import { loadSystemMessages } from "../control-center-system.js";
import { startControlCenterWatch } from "../control-center-watch.js";
import { closeFromBoard, pushFromBoard, replyFromBoard, startReviewChecks } from "../control-center-review-check.js";
import { BobActionError } from "../../control-center/bob-actions.js";
import { NotFoundError } from "../../not-found.js";
import { closeoutFeedbackSchema } from "../../conversation-closeout.js";
import { startBobRecheck } from "../control-center-recheck.js";
import { startBobSync } from "../../control-center/bob-sync.js";
import { apiRateLimiter, app } from "../state.js";

/** What the control center board shows: running conversations and finished ones waiting for review, across every project the caller can see. */
startControlCenterWatch();
void bobDatabase().then(loadKeptOut);
startReviewChecks();
startBobSync();
startBobRecheck();
startMemorySync();

/** What waits for the person, for the badge on the control center's icon: open Guardian reviews and Bob's items with buttons still on them. */
app.get("/api/control-center/summary", async (_request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession;
    const db = await bobDatabase();
    // What the person put aside does not count: a review it already saw, and Bob's earlier items about it alone.
    const aside = asideNow(listSnoozes(db, session.accountId));
    const reviews = allPendingGuardianReviews().filter((review) => !aside.get(`${review.projectId}:${review.conversationId}`)?.reviewIds.includes(review.id));
    const visible = (await Promise.all(reviews.map((review) => projectVisible(review.projectId)))).filter(Boolean).length;
    const aboutAside = (message: Pick<BobMessage, "actions" | "createdAt">) => {
      const keys = conversationsOfMessage(message);
      return keys.length > 0 && keys.every((key) => { const snooze = aside.get(key); return snooze !== undefined && message.createdAt <= snooze.snoozedAt; });
    };
    // Team alerts as last seen: other machines are not waited for (team-hub.ts).
    const teamAlerts = (await (await import("../team-hub.js")).hubTeamsAtOnce(session).catch(() => []))
      .reduce((total, team) => total + (team.status?.alerts.length ?? 0), 0);
    response.json({ waiting: visible + countBobMessages(db, session.accountId, "important", aboutAside) + teamAlerts });
  } catch (error) { next(error); }
});

/** The names of the schedules and webhooks this machine keeps, by id. */
async function knownAutomationNames(): Promise<Map<string, string>> {
  const [{ cronStore }, { listWebhooks }, { clusterV2Database }] = await Promise.all([import("../../cron.js"), import("../../webhooks.js"), import("../../cluster-v2-store.js")]);
  return new Map([...cronStore().list().map((task) => [task.id, task.name] as const), ...listWebhooks(await clusterV2Database()).map((webhook) => [webhook.id, webhook.name] as const)]);
}

app.get("/api/control-center/board", async (request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession;
    // Opening the control center is how Bob learns who to tell about things that happen later. The workspace's left column
    // reads the same board for its three groups (`?look=1`); a glance at those is not opening the control center.
    if (request.query.look !== "1") rememberBobAccount(await bobDatabase(), actingAccountFromSession(session));
    // `?earlier=1` also lists every conversation that is not on the board, for the workspace's Earlier group.
    // The Inbox (`?look=1`) lists everything, other people's machines included; the control center leaves those to Clusters.
    const { cards, projects, earlier } = await loadBoard(session, { earlier: request.query.earlier === "1", othersMachines: request.query.look === "1" });
    // A conversation of an assistant team says so: the Inbox keeps those in the team's own folder.
    const teamOf = await (await import("../team-follows.js")).teamOfProjects(session, 1_000);
    // A run of an automation is filed in that automation's folder, under its name when this machine knows it.
    const automationNames = await knownAutomationNames();
    const withTeam = <T extends { projectId: string; automation: BoardAutomation | null }>(row: T) => ({
      ...row,
      team: teamOf.get(row.projectId) ?? null,
      automation: row.automation ? { ...row.automation, name: automationNames.get(row.automation.id) ?? null } : null,
    });
    // Pending team alerts (proposals, access requests, clarifications) show in Needs you so they are never missed.
    // As last seen, so the board never waits on another machine; the page is told when they change.
    const hub = await (await import("../team-hub.js")).hubTeamsAtOnce(session).catch(() => []);
    const teamAlertCards = hub.flatMap((team) => (team.status?.alerts ?? []).map((alert) => ({
      projectId: team.projectId,
      projectName: team.name,
      conversationId: `team-alert:${alert.id}`,
      sessionId: `team-alert:${alert.id}`,
      path: "",
      title: team.name,
      column: "needs-you" as const,
      harnessId: "team",
      agentId: "team",
      agentLabel: "Team",
      agentModel: null,
      executionNodeId: team.hostNodeId,
      updatedAt: alert.createdAt,
      turnRunning: false,
      backgroundRunning: false,
      summary: alert.title,
      activity: null,
      autoRespondActive: false,
      startedBy: "bob" as const,
      pendingReviews: [],
      autoRespondStop: null,
      controlledBy: null,
      reviewCheck: null,
      snooze: null,
      worktree: null,
      pinEngine: "team",
      engines: ["team"],
      scheduled: false,
      automation: null,
      parentPath: null,
      classification: null,
      participants: [],
      team: { id: team.id, name: team.name },
      teamAlert: { teamId: team.id, kind: alert.kind, alertId: alert.id },
    })));
    // The project's own color goes along: the board and Bob's chat draw each project in it.
    response.json({ cards: [...teamAlertCards, ...cards.map(withTeam)], earlier: earlier?.map(withTeam), projects: projects.map((project) => ({ id: project.id, name: project.name, color: project.color ?? null })) });
  } catch (error) {
    next(error);
  }
});

/** Conversations that are not on the board (marked done, or open and reviewed), for the list's Past view, its Inbox and its search. */
app.get("/api/control-center/past", async (_request, response, next) => {
  try { response.json({ conversations: await loadPast(response.locals.authSession as AuthSession) }); } catch (error) { next(error); }
});

/** What is wrong with this installation right now (a missing key, a harness nobody signed in, a machine that does not answer). */
app.get("/api/control-center/system", async (_request, response, next) => {
  try { response.json({ messages: await loadSystemMessages(response.locals.authSession as AuthSession) }); } catch (error) { next(error); }
});

const snoozeSchema = z.object({
  projectId: z.string().min(1).max(200),
  conversationId: z.string().min(1).max(200),
  action: z.enum(["snooze", "wake"]),
  /** When it comes back on its own; null keeps it aside until something new happens. Ignored when waking. */
  until: z.string().datetime({ offset: true }).nullable().default(null),
}).strict();

const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1_000;

/** Puts a Needs you card aside for now, or brings it back. Snoozes are the person's and follow them to their other machines. */
app.post("/api/control-center/snooze", async (request, response, next) => {
  try {
    const session = response.locals.authSession as AuthSession;
    const input = snoozeSchema.parse(request.body);
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    const now = new Date();
    if (input.action === "snooze" && input.until !== null) {
      const until = Date.parse(input.until);
      if (until <= now.getTime() || until - now.getTime() > MAX_SNOOZE_MS) { sendError(response, 400, "Choose a time within the next 30 days"); return; }
    }
    const reviewIds = allPendingGuardianReviews().filter((review) => review.projectId === input.projectId && review.conversationId === input.conversationId).map((review) => review.id);
    const at = now.toISOString();
    writeSnooze(await bobDatabase(), {
      accountId: session.accountId, projectId: input.projectId, conversationId: input.conversationId,
      // Waking ends it now; the moment kept as its end keeps a late copy from another machine from putting it aside again.
      until: input.action === "wake" ? at : input.until === null ? null : new Date(input.until).toISOString(),
      snoozedAt: at, reviewIds, updatedAt: at,
    });
    broadcastToAllClients({ type: "controlCenterChanged" }, session.accountId);
    response.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid snooze"); return; }
    next(error);
  }
});

const reviewTargetSchema = z.object({
  projectId: z.string().min(1).max(200),
  conversationId: z.string().min(1).max(200),
  reviewId: z.string().min(1).max(100),
}).strict();
const decisionSchema = reviewTargetSchema.extend({ decision: z.enum(["allow", "allow-always", "block"]) });
const reviewGone = "That review was already answered, or it timed out and was blocked";

/** Background runs have no chat. Fetch the pending step only when the person opens the notice. */
app.get("/api/control-center/guardian/background-review", async (request, response, next) => {
  try {
    const { projectId, conversationId, reviewId } = reviewTargetSchema.parse(request.query);
    if (!isInternalSession(conversationId) || !privateConversationVisible(conversationId) || !await projectVisible(projectId)) {
      sendError(response, 404, reviewGone);
      return;
    }
    const review = pendingGuardianReviews(projectId, conversationId).find((entry) => entry.id === reviewId && !entry.team);
    if (!review) { sendError(response, 404, reviewGone); return; }
    response.json({ title: review.title, subject: review.subject, detail: review.detail, allowAlways: Boolean(review.alwaysKey) });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid review"); return; }
    next(error);
  }
});

/** The person's answer to a Guardian review, from the board. Only a project they can see can be answered. */
app.post("/api/control-center/guardian/decide", async (request, response, next) => {
  try {
    const input = decisionSchema.parse(request.body);
    if (!privateConversationVisible(input.conversationId) || !await projectVisible(input.projectId) || !decideGuardianReview(input.projectId, input.conversationId, input.reviewId, input.decision)) {
      sendError(response, 404, reviewGone);
      return;
    }
    response.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid answer"); return; }
    next(error);
  }
});

/** Whether production and destructive steps ask first on this machine. */
app.get("/api/control-center/guardian", async (_request, response) => {
  response.json(await productionGuardCoverage((await listProjects()).map(({ id, name }) => ({ id, name }))));
});

/** Turns Guardian on with the production rule. Guardian is a machine setting, so only an administrator can. */
app.post("/api/control-center/guardian/protect", requireAdmin, (_request, response) => {
  response.json({ status: productionGuardStatus(updateGuardianSettings(withProductionGuard(getGuardianSettings()))) });
});

const leaseSchema = z.object({
  projectId: z.string().min(1).max(200),
  conversationId: z.string().min(1).max(200),
  action: z.enum(["take", "release", "keep-out", "let-in"]),
}).strict();

/**
 * Taking control of a conversation keeps Bob and auto respond out of it until it is given back. The page renews it while
 * the person stays in the conversation; a closed page lets it lapse after a minute. "keep-out" keeps Bob out for good, even
 * after the person closes it, until "let-in" or giving it back.
 */
app.post("/api/control-center/lease", async (request, response, next) => {
  try {
    const input = leaseSchema.parse(request.body);
    const session = response.locals.authSession as AuthSession;
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    // Who holds a conversation shows only on the board, which asks the leases on every read (control-center-board.ts), so
    // pages are told and no project's conversation list is marked changed. Marking them all made every open page rebuild
    // every project's list on each open and each renewal (2026-11-21). A renewal changes nothing and tells nobody.
    if (input.action === "keep-out" || input.action === "let-in") {
      if (!keepBobOut(await bobDatabase(), input.projectId, input.conversationId, session.accountId, input.action === "keep-out")) { sendError(response, 409, "Someone else is in control of this conversation"); return; }
      announceToAllClients({ type: "controlCenterChanged" });
      response.json({ leased: true, keptOut: input.action === "keep-out" });
      return;
    }
    if (input.action === "release") {
      if (isKeptOut(input.projectId, input.conversationId)) keepBobOut(await bobDatabase(), input.projectId, input.conversationId, session.accountId, false);
      releaseLease(input.projectId, input.conversationId, session.accountId);
      announceToAllClients({ type: "controlCenterChanged" });
      response.json({ leased: false });
      return;
    }
    const renewal = leaseHolder(input.projectId, input.conversationId) === session.accountId;
    if (!takeLease(input.projectId, input.conversationId, session.accountId)) { sendError(response, 409, "Someone else is in control of this conversation"); return; }
    if (!renewal) announceToAllClients({ type: "controlCenterChanged" });
    response.json({ leased: true, keptOut: isKeptOut(input.projectId, input.conversationId) });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    next(error);
  }
});

const cardDoneSchema = z.object({ projectId: z.string().min(1).max(200), conversationId: z.string().min(1).max(300), feedback: closeoutFeedbackSchema }).strict();

/** Done on a card: closes the conversation, stopping it first when it is working. */
app.post("/api/control-center/cards/done", async (request, response, next) => {
  try {
    const input = cardDoneSchema.parse(request.body);
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    await closeFromBoard(response.locals.authSession as AuthSession, input, input.feedback);
    response.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    next(error);
  }
});

const cardPushSchema = z.object({ projectId: z.string().min(1).max(200), conversationId: z.string().min(1).max(300), note: z.string().trim().max(4_000).optional() }).strict();

/** Push it on from a card (Home, the board): tells the conversation to go on, with the person's instructions when written. */
app.post("/api/control-center/cards/push", async (request, response, next) => {
  try {
    const input = cardPushSchema.parse(request.body);
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    await pushFromBoard(response.locals.authSession as AuthSession, input, input.note ?? "");
    response.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    if (error instanceof BobActionError) { sendError(response, error.status, error.message); return; }
    if (error instanceof NotFoundError) { sendError(response, 404, error.message); return; }
    if (error instanceof Error && /not writable on this node|Team continuation/.test(error.message)) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

const cardReplySchema = z.object({ projectId: z.string().min(1).max(200), conversationId: z.string().min(1).max(300), message: z.string().trim().min(1).max(8_000), offlineOwnerNodeId: z.uuid().optional() }).strict();

/** Answer on a card: the person's words go to the conversation as written, without opening it. */
app.post("/api/control-center/cards/reply", async (request, response, next) => {
  try {
    const input = cardReplySchema.parse(request.body);
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    await replyFromBoard(response.locals.authSession as AuthSession, input, input.message, input.offlineOwnerNodeId);
    response.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    if (error instanceof BobActionError) { response.status(error.status).json({ error: error.message, details: error.details }); return; }
    if (error instanceof ConversationTransferError) { sendError(response, 409, error.message); return; }
    if (error instanceof NotFoundError) { sendError(response, 404, error.message); return; }
    if (error instanceof Error && /not writable on this node|Team continuation/.test(error.message)) { sendError(response, 409, error.message); return; }
    next(error);
  }
});

const cardDetailSchema = z.object({ projectId: z.string().min(1).max(200), conversationId: z.string().min(1).max(300) }).strict();

/**
 * What a card on Home waits for, read without opening the conversation: what was asked, the agent's last message and its last
 * steps. Read-only; a project or conversation the caller cannot see is not found, exactly as for the card's other actions.
 */
app.get("/api/control-center/cards/detail", async (request, response, next) => {
  try {
    const input = cardDetailSchema.parse(request.query);
    if (!await projectVisible(input.projectId)) { sendError(response, 404, "Project not found"); return; }
    const project = await getProject(input.projectId);
    if (!project || !await createMoveEnvironment(response.locals.authSession as AuthSession).resolve(input)) { sendError(response, 404, "Conversation not found"); return; }
    // A transcript still on another machine cannot be read here: the card says so and keeps its other reasons.
    const loaded = await loadConversationMessages(project, input.conversationId).catch(() => null);
    response.json(loaded ? cardDetail(loaded.messages) : { ...cardDetail([]), unavailable: true });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid request"); return; }
    next(error);
  }
});

/** One project at a glance: its conversations as headlines, what changed recently, and what its knowledge holds. */
app.get("/api/control-center/overview", apiRateLimiter, async (request, response, next) => {
  try {
    const { project: projectId } = z.object({ project: z.string().min(1).max(200) }).strict().parse(request.query);
    const session = response.locals.authSession as AuthSession;
    const project = (await projectsWithSharedNames({ includeSyncStatus: false, includeUsage: false })).find((candidate) => candidate.id === projectId);
    if (!project) { sendError(response, 404, "Project not found"); return; }
    const [sessions, started] = await Promise.all([sharedProjectSessions(project, session.userId, session.accountId), bobStartedKeys()]);
    const conversations = overviewConversations(sessions, {
      summaryOf: (conversationId) => storedDigest(project.id, conversationId)?.summary ?? null,
      startedByBob: (sessionId, conversationId) => started.has(`${project.id}:${sessionId}`) || started.has(`${project.id}:${conversationId}`),
    });
    // A project that is not a git repository simply has no changes to show.
    const changes = await gitStatus(project.path).then(async (status) => ({
      branch: status.branch, ahead: status.ahead, behind: status.behind, uncommitted: status.staged.length + status.unstaged.length + status.untracked.length,
      commits: (await gitCommitHistory(project.path, 6)).map((commit) => ({ shortHash: commit.shortHash, subject: commit.subject, date: commit.date, author: commit.author })),
    }), () => null);
    const knowledge = existsSync(knowledgeDirectory(project.path)) ? readSubjects(project.path).map((subject) => ({ slug: subject.slug, description: subject.description, rules: subject.rules.length })) : [];
    response.json({ project: { id: project.id, name: project.name }, conversations, changes, knowledge });
  } catch (error) {
    if (error instanceof z.ZodError) { sendError(response, 400, "Invalid project"); return; }
    next(error);
  }
});
