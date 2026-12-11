import { DELEGATED_READY_VIA, personalContinuationAllowed, READY_FOR_REVIEW, readyForReview } from '../control-center/auto-respond.js';
import { actingAccountFromSession, runAsAccount, type ActingAccount } from "../account-context.js";
import { bobSays, registerBobAction } from "../control-center/bob-actions.js";
import { appendBobMessage, bobDatabase, listBobAccounts, onBobMessage, onBobTimelineChanged, readBobSettings } from "../control-center/bob-store.js";
import { disableAutoRespond, enableAutoRespond, getAutoRespond, onAutoRespondStopped, type AutoRespondState } from "../conversation-auto-respond.js";
import { allPendingGuardianReviews, decideGuardianReview, onGuardianEvent, type GuardianReview } from "../guardian/reviews.js";
import { isLeased } from "../control-center/leases.js";
import { isInternalSession } from "../internal-sessions.js";
import { privateConversationVisible } from "../conversation-privacy.js";
import { sessionTitleOverrides } from "../names.js";
import { getProject, projectVisible } from "../store.js";
import { titleOf } from "./control-center-start.js";
import { harnessSessions } from "./harness-sessions.js";
import { announceToAllClients, broadcastToAllClients } from "./realtime.js";

/** The conversation as this machine has it open; undefined when it has not opened it. */
function openConversation(projectId: string, conversationId: string) {
  return [...harnessSessions.values()].find((entry) => entry.projectId === projectId && entry.conversationId === conversationId);
}

/** The conversation's title, for saying which one a notice is about: its own title, or its first message. Null when this machine has not opened it. */
async function conversationTitle(projectId: string, conversationId: string): Promise<string | null> {
  const shared = openConversation(projectId, conversationId);
  if (!shared) return null;
  const first = shared.session.messages.find((message) => message.role === "user" && message.text?.trim())?.text;
  return (await sessionTitleOverrides())[shared.session.id] ?? (first ? titleOf(first) : null);
}

/** Who is told about something in a project: people who use Bob, can see the project, and have not paused Bob. */
async function watchers(projectId: string): Promise<ActingAccount[]> {
  const db = await bobDatabase();
  const found: ActingAccount[] = [];
  for (const actor of listBobAccounts(db)) {
    if (readBobSettings(db, actor.accountId).monitoring && await runAsAccount(actor, () => projectVisible(projectId))) found.push(actor);
  }
  return found;
}

/**
 * A conversation whose turn hung was stopped: Bob says he told it to go on, or, when it keeps getting stuck, that he left it to
 * the person.
 */
export async function announceStuckConversation(projectId: string, conversationId: string, restarted: boolean): Promise<void> {
  const project = await getProject(projectId);
  const title = await conversationTitle(projectId, conversationId);
  const name = title ? `"${title}"` : "A conversation";
  const db = await bobDatabase();
  for (const actor of await watchers(projectId)) {
    appendBobMessage(db, actor.accountId, {
      role: "system", importance: restarted ? "fyi" : "needs-you", projectId, projectName: project?.name ?? null,
      text: restarted
        ? `${name} was stuck: its turn had no input or output for 30 minutes. I stopped it and told it to check what it left hanging and carry on.`
        : `${name} keeps getting stuck: I restarted it 3 times in 6 hours and it hung again, so I left it for you.`,
      via: "Stuck conversation · Bob restarted it",
      actions: [{ id: "open", label: "Open the conversation", style: "primary", data: { open: { projectId, conversationId, ...(title ? { title } : {}) } } }],
    });
  }
}

// ── Guardian: a step that needs the person's OK shows in the chat with the buttons to answer it ──────────

async function announceReview(review: GuardianReview): Promise<void> {
  if (review.team) return; // Team review API authenticates a real current member, never a private-owner action.
  const project = await getProject(review.projectId);
  const title = await conversationTitle(review.projectId, review.conversationId);
  const db = await bobDatabase();
  for (const actor of await watchers(review.projectId)) {
    if (!privateConversationVisible(review.conversationId, actor)) continue;
    appendBobMessage(db, actor.accountId, {
      role: "system", importance: "needs-ok", projectId: review.projectId, projectName: project?.name ?? null,
      text: `${title ? `"${title}": ` : ""}${review.title}\n${review.subject}\n${review.detail}`,
      via: "Guardian · production or destructive steps always ask you. Bob never answers these for you.",
      actions: [
        { id: "guardian.allow", label: "Allow once", style: "warn", data: { projectId: review.projectId, conversationId: review.conversationId, reviewId: review.id } },
        ...(review.alwaysKey ? [{ id: "guardian.allow-always", label: "Allow always", style: "warn" as const, data: { projectId: review.projectId, conversationId: review.conversationId, reviewId: review.id } }] : []),
        { id: "guardian.block", label: "Block", data: { projectId: review.projectId, conversationId: review.conversationId, reviewId: review.id } },
        ...(!isInternalSession(review.conversationId) ? [{ id: "open", label: "Open conversation", style: "primary" as const, data: { open: { projectId: review.projectId, conversationId: review.conversationId, ...(title ? { title } : {}) } } }] : []),
      ],
    });
  }
}

function answerReview(decision: "allow" | "allow-always" | "block"): Parameters<typeof registerBobAction>[1] {
  return async ({ db, session, message, action }) => {
    const data = action.data as { projectId: string; conversationId: string; reviewId: string };
    // The person pressed the button, so the answer is theirs; Bob only carries it.
    const done = await runAsAccount(actingAccountFromSession(session), async () =>
      (await projectVisible(data.projectId)) && decideGuardianReview(data.projectId, data.conversationId, data.reviewId, decision));
    // The question leaves the chat once answered, so the answer names the step.
    const step = message.text.split("\n")[0];
    return [bobSays(db, session, done ? `${decision === "allow" ? "Allowed once" : decision === "allow-always" ? "Allowed always" : "Blocked"}: ${step}` : `That review was already answered, or it timed out and was blocked: ${step}`, { importance: "fyi", projectId: data.projectId })];
  };
}

// ── Auto respond: when it stops, Bob says why and what the person can do ─────────────────────────────────

const STOP_LABELS: Record<NonNullable<AutoRespondState["stopKind"]>, { importance: "needs-you" | "urgent" | "fyi"; text: string }> = {
  "stop-instruction": { importance: "needs-you", text: "Auto respond stopped because the agent needs you" },
  limit: { importance: "needs-you", text: "Auto respond reached its limit" },
  "turn-failed": { importance: "urgent", text: "The agent's turn failed, so auto respond stopped" },
  "responder-failed": { importance: "urgent", text: "The responder failed, so auto respond stopped" },
  budget: { importance: "needs-you", text: "Auto respond stopped: no budget is left" },
  "user-stopped": { importance: "fyi", text: "You stopped auto respond" },
};

const REPORT_CHARACTERS = 4000;

/**
 * Work handed over to Bob comes back when it is ready for review: what Bob checked, and the agent's review report (what changed,
 * how it was verified, what is left). Done closes it; a reply is the person's review, and Bob drives the work on with it.
 */
function readyForReviewMessage(state: AutoRespondState, projectName: string | null, title: string | null) {
  const shared = openConversation(state.projectId, state.conversationId);
  const report = [...shared?.session.messages ?? []].reverse().find((message) => message.role === "assistant" && message.text?.trim())?.text?.trim();
  const checked = state.stopReason!.slice(READY_FOR_REVIEW.length).replace(/^[:\s]+/, "");
  const name = title ?? "The conversation you handed me";
  const open = { projectId: state.projectId, conversationId: state.conversationId, ...(title ? { title } : {}) };
  return {
    role: "bob" as const, importance: "needs-you" as const, projectId: state.projectId, projectName,
    text: [`"${name}" is ready for review.`, checked && `What I checked: ${checked}`, report && `Its report:\n${report.length > REPORT_CHARACTERS ? `${report.slice(0, REPORT_CHARACTERS)}…` : report}`].filter(Boolean).join("\n\n"),
    via: DELEGATED_READY_VIA,
    actions: [
      { id: "open", label: "Open", style: "primary" as const, data: { open } },
      ...(shared ? [{ id: "conversation.done", label: "Done", data: { projectId: state.projectId, projectName: projectName ?? "", conversationId: state.conversationId, engine: shared.engine, sessionId: shared.session.id, title: name } }] : []),
    ],
  };
}

async function announceAutoRespondStopped(state: AutoRespondState): Promise<void> {
  if (!await personalContinuationAllowed(state.projectId, state.conversationId)) return;
  if (!state.stopKind || state.stopKind === "user-stopped") return;
  const project = await getProject(state.projectId);
  const title = await conversationTitle(state.projectId, state.conversationId);
  const db = await bobDatabase();
  if (state.stopKind === "stop-instruction" && readyForReview(state.stopReason)) {
    for (const actor of await watchers(state.projectId)) appendBobMessage(db, actor.accountId, readyForReviewMessage(state, project?.name ?? null, title));
    return;
  }
  const label = STOP_LABELS[state.stopKind];
  for (const actor of await watchers(state.projectId)) {
    appendBobMessage(db, actor.accountId, {
      role: "system", importance: label.importance, projectId: state.projectId, projectName: project?.name ?? null,
      text: `${title ? `"${title}": ` : ""}${label.text}.${state.stopReason ? `\n${state.stopReason}` : ""}`,
      via: "Auto respond ended · Bob was told",
      actions: [
        { id: "open", label: "Open the conversation", style: "primary", data: { open: { projectId: state.projectId, conversationId: state.conversationId, ...(title ? { title } : {}) } } },
        { id: "autorespond.resume", label: "Turn auto respond on again", data: { projectId: state.projectId, conversationId: state.conversationId } },
        { id: "autorespond.off", label: "Leave it to me", data: { projectId: state.projectId, conversationId: state.conversationId } },
      ],
    });
  }
}

/**
 * Whether auto respond must not answer for the agent right now: the person has taken control of the conversation, or Bob is
 * paused and Bob is the one that turned it on. A responder the person turned on themselves is theirs, and keeps running.
 */
export async function autoRespondHeldBack(state: AutoRespondState): Promise<boolean> {
  if (!await personalContinuationAllowed(state.projectId, state.conversationId)) return true;
  if (isLeased(state.projectId, state.conversationId)) return true;
  if (state.enabledBy !== null || !state.creatorAccountId) return false;
  return !readBobSettings(await bobDatabase(), state.creatorAccountId).monitoring;
}

let started = false;

/** Starts listening. Safe to call more than once. */
export function startControlCenterWatch(): void {
  if (started) return;
  started = true;
  // Open pages learn at once that Bob has something new, instead of asking on a timer. Bob's timeline is no part of a
  // conversation list (the board reads it on each load), so this marks no list: marking every project's here rebuilt about
  // 40 lists each time Bob settled a message, once or twice a minute on the Mac (2026-12-11). What Bob's buttons change is
  // marked where they run (bob-actions.ts), and what lists show of auto respond where it is written.
  onBobMessage((accountId) => announceToAllClients({ type: "controlCenterChanged" }, accountId));
  onBobTimelineChanged((accountId) => announceToAllClients({ type: "controlCenterChanged" }, accountId));
  // The board asks Guardian for its open reviews on every read, and the chat server marks the conversation's own project
  // changed for a review (harness-chat.ts), so a Guardian step tells pages without marking every project's list changed.
  onGuardianEvent((event) => {
    announceToAllClients({ type: "controlCenterChanged" });
    if (event.type !== "reviews" || !allPendingGuardianReviews().some((review) => review.id === event.review.id)) return;
    void announceReview(event.review).catch((error) => console.warn("Bob could not announce a Guardian review", error instanceof Error ? error.message : error));
  });
  onAutoRespondStopped((state) => {
    void announceAutoRespondStopped(state).catch((error) => console.warn("Bob could not announce an auto respond stop", error instanceof Error ? error.message : error));
  });
  registerBobAction("guardian.allow", answerReview("allow"));
  registerBobAction("guardian.allow-always", answerReview("allow-always"));
  registerBobAction("guardian.block", answerReview("block"));
  registerBobAction("autorespond.resume", async ({ db, session, action }) => {
    const data = action.data as { projectId: string; conversationId: string };
    const state = await getAutoRespond(data.projectId, data.conversationId);
    if (!state) return [bobSays(db, session, "That conversation has no auto respond to turn on again.", { projectId: data.projectId })];
    const { projectId: _p, conversationId: _c, status: _s, stopKind: _k, stopReason: _r, responses: _n, answeredKey: _a, enabledBy, revision: _v, updatedAt: _u, creatorAccountId, retry: _t, sourcePromptId: _sp, sourceRequestId: _sr, ...config } = state;
    await enableAutoRespond(data.projectId, data.conversationId, config, enabledBy, creatorAccountId ?? session.accountId);
    return [bobSays(db, session, "Auto respond is on again for that conversation.", { projectId: data.projectId })];
  });
  registerBobAction("autorespond.off", async ({ db, session, action }) => {
    const data = action.data as { projectId: string; conversationId: string };
    await disableAutoRespond(data.projectId, data.conversationId);
    return [bobSays(db, session, "Auto respond is off for that conversation. It is yours now.", { projectId: data.projectId })];
  });
}
